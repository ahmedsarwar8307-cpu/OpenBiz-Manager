import { describe, expect, it } from 'vitest';
import {
  calculateCashAccountBalance,
  calculateCustomerOrderAdjustment,
  createCashTransferMovements,
  resolveVendorReturnDisposition,
} from '../src/lib/returnsAndCashBank';

describe('customer and vendor returns remain independent', () => {
  it('calculates the customer credit and cash refund from the revised bill', () => {
    expect(calculateCustomerOrderAdjustment({
      originalInvoiceTotal: '100000',
      revisedInvoiceTotal: '70000',
      customerPaymentsReceived: '90000',
      previousCustomerRefunds: '5000',
    })).toEqual({
      customerCreditAmount: '30000.00',
      netCustomerPayments: '85000.00',
      cashRefundDue: '15000.00',
      remainingCustomerReceivable: '0.00',
    });
  });

  it('does not calculate a cash refund when revised bill still exceeds net payments', () => {
    expect(calculateCustomerOrderAdjustment({
      originalInvoiceTotal: '100000',
      revisedInvoiceTotal: '80000',
      customerPaymentsReceived: '30000',
    }).cashRefundDue).toBe('0.00');
  });

  it('routes vendor-refused goods into warehouse and leaves vendor ledger untouched', () => {
    expect(resolveVendorReturnDisposition({
      decision: 'refused',
      returnedQuantity: '2.5',
      agreedVendorCredit: '25000',
    })).toEqual({
      vendorCreditAmount: '0.00',
      warehouseReceiptQuantity: '2.5',
      vendorLedgerChanges: false,
    });
  });

  it('recognizes a vendor credit only when the vendor accepts the return', () => {
    expect(resolveVendorReturnDisposition({
      decision: 'accepted',
      returnedQuantity: '3',
      agreedVendorCredit: '12500',
    })).toEqual({
      vendorCreditAmount: '12500.00',
      warehouseReceiptQuantity: '0',
      vendorLedgerChanges: true,
    });
  });

  it('rejects unknown vendor decisions at runtime', () => {
    expect(() => resolveVendorReturnDisposition({
      decision: 'pending' as never,
      returnedQuantity: '1',
      agreedVendorCredit: '100',
    })).toThrow(/decision must be accepted or refused/i);
  });

  it('rejects invalid reductions and refunds greater than received payments', () => {
    expect(() => calculateCustomerOrderAdjustment({
      originalInvoiceTotal: '100',
      revisedInvoiceTotal: '120',
      customerPaymentsReceived: '50',
    })).toThrow(/cannot exceed/i);
    expect(() => calculateCustomerOrderAdjustment({
      originalInvoiceTotal: '100',
      revisedInvoiceTotal: '50',
      customerPaymentsReceived: '20',
      previousCustomerRefunds: '25',
    })).toThrow(/cannot exceed payments/i);
  });
});

describe('cash and bank account ledger calculations', () => {
  it('calculates posted account movements and ignores voided entries', () => {
    expect(calculateCashAccountBalance({
      accountId: 'bank-1',
      currency: 'PKR',
      openingBalance: '100000',
      movements: [
        { id: 'r1', accountId: 'bank-1', currency: 'PKR', type: 'customer_receipt', amount: '50000' },
        { id: 'e1', accountId: 'bank-1', currency: 'PKR', type: 'expense', amount: '12000' },
        { id: 'v1', accountId: 'bank-1', currency: 'PKR', type: 'withdrawal', amount: '8000', status: 'voided' },
      ],
    })).toBe('138000.00');
  });

  it('rejects duplicate movements, cross-account entries and currency mismatches', () => {
    const base = { id: 'm1', accountId: 'bank-1', currency: 'PKR', type: 'expense' as const, amount: '10' };
    expect(() => calculateCashAccountBalance({
      accountId: 'bank-1', currency: 'PKR', openingBalance: '0', movements: [base, base],
    })).toThrow(/unique/i);
    expect(() => calculateCashAccountBalance({
      accountId: 'bank-1', currency: 'PKR', openingBalance: '0',
      movements: [{ ...base, id: 'm2', accountId: 'bank-2' }],
    })).toThrow(/different account/i);
    expect(() => calculateCashAccountBalance({
      accountId: 'bank-1', currency: 'PKR', openingBalance: '0',
      movements: [{ ...base, id: 'm3', currency: 'USD' }],
    })).toThrow(/currency/i);
  });

  it('rejects unknown movement types and statuses at runtime', () => {
    const base = { id: 'm1', accountId: 'bank-1', currency: 'PKR', amount: '10' };
    expect(() => calculateCashAccountBalance({
      accountId: 'bank-1', currency: 'PKR', openingBalance: '0',
      movements: [{ ...base, type: 'unexpected' as never }],
    })).toThrow(/movement type is invalid/i);
    expect(() => calculateCashAccountBalance({
      accountId: 'bank-1', currency: 'PKR', openingBalance: '0',
      movements: [{ ...base, type: 'expense' as const, status: 'pending' as never }],
    })).toThrow(/status must be posted or voided/i);
  });

  it('creates equal and opposite transfer movements', () => {
    const [out, incoming] = createCashTransferMovements({
      transferId: 'TRF-001', fromAccountId: 'cash', toAccountId: 'bank',
      currency: 'PKR', amount: '25000',
    });
    expect(out.type).toBe('transfer_out');
    expect(incoming.type).toBe('transfer_in');
    expect(out.amount).toBe(incoming.amount);
    expect(out.transferId).toBe(incoming.transferId);
    expect(() => createCashTransferMovements({
      transferId: 'TRF-002', fromAccountId: 'cash', toAccountId: 'cash',
      currency: 'PKR', amount: '1',
    })).toThrow(/different accounts/i);
  });
});
