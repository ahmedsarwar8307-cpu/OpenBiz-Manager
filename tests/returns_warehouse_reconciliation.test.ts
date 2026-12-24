import { describe, expect, it } from 'vitest';
import {
  calculateWarehouseStock,
  createLinkedCashMovement,
  reconcileCashAccount,
  resolveVendorReturn,
} from '../src/lib/returnsAndCashBankIntegration';

describe('vendor returns and warehouse disposition', () => {
  it('receives refused goods into warehouse without changing vendor ledger', () => {
    expect(resolveVendorReturn({ decision: 'refused', quantity: '2.5', agreedVendorCredit: '1000' })).toEqual({
      vendorCreditAmount: '0.00', warehouseReceiptQuantity: '2.5000',
      vendorLedgerChanges: false, stockMovementRequired: true,
    });
  });
  it('records vendor credit only when accepted and does not add stock', () => {
    expect(resolveVendorReturn({ decision: 'accepted', quantity: '2', agreedVendorCredit: '1500' })).toEqual({
      vendorCreditAmount: '1500.00', warehouseReceiptQuantity: '0.0000',
      vendorLedgerChanges: true, stockMovementRequired: false,
    });
  });
  it('rejects malformed return dispositions', () => {
    expect(() => resolveVendorReturn({ decision: 'pending' as never, quantity: '1', agreedVendorCredit: '0' })).toThrow(/accepted or refused/);
  });
});

describe('warehouse stock ledger', () => {
  const base = { businessId: 'b1', warehouseId: 'w1', productId: 'p1' };
  it('calculates receipts, issues and voids from immutable movements', () => {
    expect(calculateWarehouseStock({ ...base, movements: [
      { ...base, id: '1', quantity: '10', kind: 'opening', status: 'posted' },
      { ...base, id: '2', quantity: '3', kind: 'issue', status: 'posted' },
      { ...base, id: '3', quantity: '5', kind: 'receipt', status: 'voided' },
    ] })).toBe('7.0000');
  });
  it('rejects negative stock and cross-tenant movements', () => {
    expect(() => calculateWarehouseStock({ ...base, movements: [
      { ...base, id: '1', quantity: '2', kind: 'issue', status: 'posted' },
    ] })).toThrow(/negative stock/);
    expect(() => calculateWarehouseStock({ ...base, movements: [
      { ...base, id: '1', businessId: 'b2', quantity: '2', kind: 'receipt', status: 'posted' },
    ] })).toThrow(/different business/);
  });
});

describe('automatic Cash & Bank source linking', () => {
  it('maps customer/vendor receipts and outflows with stable idempotency keys', () => {
    const receipt = createLinkedCashMovement({
      businessId: 'b1', sourceKind: 'customer_payment', sourceId: 'pay-1',
      accountId: 'bank-1', currency: 'PKR', amount: '1250', transactionDate: '2026-12-24',
    });
    expect(receipt.direction).toBe('in');
    expect(receipt.idempotencyKey).toBe('b1:customer_payment:pay-1');
    const refund = createLinkedCashMovement({
      businessId: 'b1', sourceKind: 'customer_refund', sourceId: 'refund-1',
      accountId: 'bank-1', currency: 'PKR', amount: '250', transactionDate: '2026-12-24',
    });
    expect(refund.direction).toBe('out');
  });
  it('rejects missing account, invalid currency and invalid date', () => {
    const base = { businessId: 'b1', sourceKind: 'expense' as const, sourceId: 'e1', accountId: 'a1', currency: 'PKR', amount: '1', transactionDate: '2026-12-24' };
    expect(() => createLinkedCashMovement({ ...base, accountId: '' })).toThrow(/IDs are required/);
    expect(() => createLinkedCashMovement({ ...base, currency: 'PK' })).toThrow(/currency/);
    expect(() => createLinkedCashMovement({ ...base, transactionDate: 'not-a-date' })).toThrow(/date/);
  });
});

describe('cash account reconciliation', () => {
  it('matches statement closing balance and all movements', () => {
    expect(reconcileCashAccount({
      openingBalance: '1000',
      movements: [
        { id: 'r1', signedAmount: '500', status: 'posted' },
        { id: 'e1', signedAmount: '-100', status: 'posted' },
      ],
      statementClosingBalance: '1400',
      statementMatchedMovementIds: ['r1', 'e1'],
    })).toMatchObject({ ledgerClosingBalance: '1400.00', difference: '0.00', reconciled: true, unmatchedMovementIds: [] });
  });
  it('does not mark a balance-matched account reconciled when movements remain unmatched', () => {
    expect(reconcileCashAccount({
      openingBalance: '0',
      movements: [{ id: 'r1', signedAmount: '100', status: 'posted' }],
      statementClosingBalance: '100',
      statementMatchedMovementIds: [],
    })).toMatchObject({ difference: '0.00', reconciled: false, unmatchedMovementIds: ['r1'] });
  });
  it('rejects matches for movements outside the account ledger', () => {
    expect(() => reconcileCashAccount({
      openingBalance: '0', movements: [], statementClosingBalance: '0',
      statementMatchedMovementIds: ['unknown'],
    })).toThrow(/unknown movement/);
  });
});
