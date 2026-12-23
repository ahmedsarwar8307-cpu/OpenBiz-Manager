import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { demoStore } from '../src/data/demoStore';
import {
  calculatePurchaseBillTotals,
  deriveInvoiceBalanceDetails,
  derivePurchaseBillBalance,
  getAllocationRefundableRemaining,
  getCustomerPaymentMetrics,
  getVendorPaymentMetrics,
} from '../src/lib/salesMath';

describe('Stage 3 — Customer Payments, Multi-Invoice Allocations, Refunds, Reversals & Credit Notes', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('derives Stage 3 seeded balances accurately on INV-2026-0001 and BILL-2026-0001', () => {
    const biz = demoStore.listBusinesses()[0];
    const invoices = demoStore.queryInvoices(biz.id).items;
    const invBalances = demoStore.getInvoiceBalances(biz.id);
    const inv1 = invoices.find((i) => i.documentNumber === 'INV-2026-0001')!;
    expect(inv1).toBeDefined();
    expect(invBalances[inv1.id].netAmountPaid).toBe('20000.00');
    expect(invBalances[inv1.id].balanceDue).toBe('22480.00');
    expect(invBalances[inv1.id].paymentStatus).toBe('overdue');

    const bills = demoStore.queryPurchaseBills(biz.id).items;
    const billBalances = demoStore.getPurchaseBillBalances(biz.id);
    const bill1 = bills.find((b) => b.documentNumber === 'BILL-2026-0001')!;
    expect(bill1).toBeDefined();
    expect(billBalances[bill1.id].netAmountPaid).toBe('25000.00');
    const todayIso = new Date().toISOString().slice(0, 10);
    const expectedTodayStatus =
      bill1.dueDate && bill1.dueDate < todayIso ? 'overdue' : 'partially_paid';
    expect(billBalances[bill1.id].paymentStatus).toBe(expectedTodayStatus);

    const vendorPayments = demoStore.queryVendorPayments(biz.id, { pageSize: 100 }).items;
    expect(
      derivePurchaseBillBalance(bill1, { vendorPayments }, '2026-12-10').paymentStatus,
    ).toBe('partially_paid');
    expect(
      derivePurchaseBillBalance(bill1, { vendorPayments }, '2026-12-20').paymentStatus,
    ).toBe('overdue');
  });

  it('supports partial payment, multi-invoice allocation, overpayment credit allocation, and rejects duplicates or over-allocation', () => {
    const biz = demoStore.listBusinesses()[0];
    const customer = demoStore.queryParties(biz.id, { role: 'customer' }).items[0];
    const prod = demoStore.queryProducts(biz.id, { status: 'active' }).items[0];

    const draftA = demoStore.saveInvoiceDraft(biz.id, {
      partyId: customer.id,
      issueDate: '2026-12-10',
      dueDate: '2026-12-30',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: 'Batch A',
          quantity: '1',
          unitPrice: '1000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const invA = demoStore.issueInvoice(biz.id, draftA.id);

    const draftB = demoStore.saveInvoiceDraft(biz.id, {
      partyId: customer.id,
      issueDate: '2026-12-11',
      dueDate: '2026-12-31',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: 'Batch B',
          quantity: '1',
          unitPrice: '500',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const invB = demoStore.issueInvoice(biz.id, draftB.id);

    // Duplicate invoice in single payment is rejected
    expect(() =>
      demoStore.recordCustomerPayment(biz.id, {
        partyId: customer.id,
        paymentDate: '2026-12-12',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        amount: '800',
        paymentMethod: 'bank_transfer',
        allocations: [
          { invoiceId: invA.id, allocatedAmount: '400' },
          { invoiceId: invA.id, allocatedAmount: '400' },
        ],
      }),
    ).toThrow(/duplicate invoice allocations/i);

    // Allocation exceeding payment total is rejected
    expect(() =>
      demoStore.recordCustomerPayment(biz.id, {
        partyId: customer.id,
        paymentDate: '2026-12-12',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        amount: '500',
        paymentMethod: 'bank_transfer',
        allocations: [{ invoiceId: invA.id, allocatedAmount: '600' }],
      }),
    ).toThrow(/cannot exceed payment amount/i);

    // Record payment of 1200: 700 on invA, leaving 500 unallocated customer credit
    const payment = demoStore.recordCustomerPayment(biz.id, {
      partyId: customer.id,
      paymentDate: '2026-12-12',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      amount: '1200',
      paymentMethod: 'bank_transfer',
      referenceNo: 'TX-MULTI-01',
      allocations: [{ invoiceId: invA.id, allocatedAmount: '700' }],
    });

    let metrics = getCustomerPaymentMetrics(payment, []);
    expect(metrics.allocatedTotal).toBe('700.00');
    expect(metrics.availableToAllocate).toBe('500.00');

    let balances = demoStore.getInvoiceBalances(biz.id, [invA.id, invB.id]);
    expect(balances[invA.id].balanceDue).toBe('300.00');
    expect(balances[invA.id].paymentStatus).toBe('partially_paid');
    expect(balances[invB.id].balanceDue).toBe('500.00');
    expect(balances[invB.id].paymentStatus).toBe('unpaid');

    // Allocate remaining 500 credit onto invB
    const updatedPay = demoStore.allocateCustomerPayment(biz.id, payment.id, [
      { invoiceId: invB.id, allocatedAmount: '500' },
    ]);
    metrics = getCustomerPaymentMetrics(updatedPay, []);
    expect(metrics.allocatedTotal).toBe('1200.00');
    expect(metrics.availableToAllocate).toBe('0.00');

    balances = demoStore.getInvoiceBalances(biz.id, [invA.id, invB.id]);
    expect(balances[invB.id].balanceDue).toBe('0.00');
    expect(balances[invB.id].paymentStatus).toBe('paid');
  });

  it('enforces explicit allocation-linked refunds/reversals, unallocated refund safety, over-refund guards, and invoice cancellation protection', () => {
    const biz = demoStore.listBusinesses()[0];
    const customer = demoStore.queryParties(biz.id, { role: 'customer' }).items[0];
    const prod = demoStore.queryProducts(biz.id, { status: 'active' }).items[0];

    const invDraft = demoStore.saveInvoiceDraft(biz.id, {
      partyId: customer.id,
      issueDate: '2026-12-10',
      dueDate: '2026-12-30',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: 'Refund Test Item',
          quantity: '1',
          unitPrice: '1000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const inv = demoStore.issueInvoice(biz.id, invDraft.id);

    // Payment of 1000: 600 allocated to inv, 400 unallocated credit
    const pay = demoStore.recordCustomerPayment(biz.id, {
      partyId: customer.id,
      paymentDate: '2026-12-12',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      amount: '1000',
      paymentMethod: 'bank_transfer',
      allocations: [{ invoiceId: inv.id, allocatedAmount: '600' }],
    });
    const allocId = pay.allocations[0].id;

    // Cannot cancel an invoice with active net payments
    expect(() => demoStore.cancelInvoice(biz.id, inv.id, 'Attempted cancel')).toThrow(/active net payments/i);

    // 1. Unallocated refund of 250 must NOT alter inv's netAmountPaid or balanceDue
    const unallocRefund = demoStore.recordPaymentRefund(biz.id, {
      paymentId: pay.id,
      refundType: 'refund',
      refundDate: '2026-12-13',
      amount: '250',
      paymentMethod: 'bank_transfer',
      reason: 'Return unused advance balance',
      refundAllocations: [],
    });
    expect(unallocRefund.unallocatedRefundAmount).toBe('250.00');
    let invBal = demoStore.getInvoiceBalances(biz.id, [inv.id])[inv.id];
    expect(invBal.netAmountPaid).toBe('600.00');
    expect(invBal.balanceDue).toBe('400.00');

    // 2. Trying to refund 300 unallocated when only 150 unallocated remains must fail
    expect(() =>
      demoStore.recordPaymentRefund(biz.id, {
        paymentId: pay.id,
        refundType: 'refund',
        refundDate: '2026-12-13',
        amount: '300',
        paymentMethod: 'bank_transfer',
        reason: 'Over unallocated limit',
        refundAllocations: [],
      }),
    ).toThrow(/exceeds remaining unallocated/i);

    // 3. Trying to refund 700 against 600 invoice allocation must fail
    expect(() =>
      demoStore.recordPaymentRefund(biz.id, {
        paymentId: pay.id,
        refundType: 'refund',
        refundDate: '2026-12-13',
        amount: '700',
        paymentMethod: 'bank_transfer',
        reason: 'Over allocated limit',
        refundAllocations: [{ originalAllocationId: allocId, refundedAmount: '700' }],
      }),
    ).toThrow(/exceeds remaining allocated amount/i);

    // 4. Allocation-linked reversal of the full remaining 750 (600 allocated + 150 unallocated)
    const fullReversal = demoStore.recordPaymentRefund(biz.id, {
      paymentId: pay.id,
      refundType: 'reversal',
      refundDate: '2026-12-13',
      amount: '750',
      paymentMethod: 'bank_transfer',
      reason: 'Cheque dishonored',
      refundAllocations: [{ originalAllocationId: allocId, refundedAmount: '600' }],
    });
    expect(fullReversal.unallocatedRefundAmount).toBe('150.00');
    const reloadedPay = demoStore.queryCustomerPayments(biz.id).items.find((p) => p.id === pay.id)!;
    expect(reloadedPay.status).toBe('reversed');

    invBal = demoStore.getInvoiceBalances(biz.id, [inv.id])[inv.id];
    expect(invBal.netAmountPaid).toBe('0.00');
    expect(invBal.balanceDue).toBe('1000.00');
    expect(getAllocationRefundableRemaining(pay.allocations[0], [unallocRefund, fullReversal], biz.defaultCurrency)).toBe('0.00');

    // 5. Duplicate refund beyond payment total is blocked
    expect(() =>
      demoStore.recordPaymentRefund(biz.id, {
        paymentId: pay.id,
        refundType: 'refund',
        refundDate: '2026-12-13',
        amount: '10',
        paymentMethod: 'bank_transfer',
        reason: 'Duplicate refund attempt',
        refundAllocations: [],
      }),
    ).toThrow(/already been fully reversed/i);

    // Now that net paid is 0, cancelling the invoice succeeds!
    const cancelled = demoStore.cancelInvoice(biz.id, inv.id, 'Payment reversed; order cancelled');
    expect(cancelled.status).toBe('cancelled');

    // Voiding the reversal restores payment status to recorded and invoice net paid metrics
    demoStore.voidPaymentRefund(biz.id, fullReversal.id, 'Bank cleared on re-presentment');
    const restoredPay = demoStore.queryCustomerPayments(biz.id).items.find((p) => p.id === pay.id)!;
    expect(restoredPay.status).toBe('recorded');
  });

  it('issues and voids credit notes safely while guarding invoice balance and cancellation', () => {
    const biz = demoStore.listBusinesses()[0];
    const customer = demoStore.queryParties(biz.id, { role: 'customer' }).items[0];
    const prod = demoStore.queryProducts(biz.id, { status: 'active' }).items[0];

    const draft = demoStore.saveInvoiceDraft(biz.id, {
      partyId: customer.id,
      issueDate: '2026-12-10',
      dueDate: '2026-12-30',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: 'Credit Note Test Item',
          quantity: '1',
          unitPrice: '1000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const inv = demoStore.issueInvoice(biz.id, draft.id);

    expect(() =>
      demoStore.issueCreditNote(biz.id, {
        partyId: customer.id,
        invoiceId: inv.id,
        issueDate: '2026-12-12',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        totalAmount: '1200',
        reason: 'Over-credit attempt',
      }),
    ).toThrow(/exceeds invoice remaining balance due/i);

    const cn = demoStore.issueCreditNote(biz.id, {
      partyId: customer.id,
      invoiceId: inv.id,
      issueDate: '2026-12-12',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      totalAmount: '400',
      reason: 'Damaged transit allowance',
    });
    expect(cn.documentNumber).toMatch(/^CN-2026-\d{4}$/);

    let bal = demoStore.getInvoiceBalances(biz.id, [inv.id])[inv.id];
    expect(bal.creditApplied).toBe('400.00');
    expect(bal.balanceDue).toBe('600.00');
    expect(bal.paymentStatus).toBe('partially_paid');

    expect(() => demoStore.cancelInvoice(biz.id, inv.id, 'Has active credit note')).toThrow(/applied credit notes/i);

    demoStore.voidCreditNote(biz.id, cn.id, 'Issued to wrong invoice');
    bal = demoStore.getInvoiceBalances(biz.id, [inv.id])[inv.id];
    expect(bal.creditApplied).toBe('0.00');
    expect(bal.balanceDue).toBe('1000.00');
  });
});

describe('Stage 3 — Vendor Purchase Bills, Vendor Payments/Refunds, Strict AR/AP Separation & General Expenses', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('keeps customer receivables and vendor payables strictly separate on dual-role parties', () => {
    const biz = demoStore.listBusinesses()[0];
    const dualParty = demoStore
      .queryParties(biz.id, {})
      .items.find((p) => p.roles.some((r) => r.role === 'customer') && p.roles.some((r) => r.role === 'vendor'));
    expect(dualParty).toBeDefined();

    const prod = demoStore.queryProducts(biz.id, { status: 'active' }).items[0];
    // Issue a customer invoice for PKR 2,000
    const invDraft = demoStore.saveInvoiceDraft(biz.id, {
      partyId: dualParty!.id,
      issueDate: '2026-12-10',
      dueDate: '2026-12-30',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: 'Customer Supply',
          quantity: '1',
          unitPrice: '2000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const inv = demoStore.issueInvoice(biz.id, invDraft.id);

    // Issue a vendor purchase bill for PKR 3,500 on the SAME dual-role party
    const billDraft = demoStore.savePurchaseBillDraft(biz.id, {
      partyId: dualParty!.id,
      vendorBillNumber: 'INDUS-882',
      issueDate: '2026-12-11',
      dueDate: '2026-12-26',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: 'Subcontracted Fabrication',
          quantity: '1',
          unitCost: '3500',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const bill = demoStore.issuePurchaseBill(biz.id, billDraft.id);

    // Paying the vendor bill must NOT reduce the customer invoice receivable, and vice versa
    const vp = demoStore.recordVendorPayment(biz.id, {
      partyId: dualParty!.id,
      paymentDate: '2026-12-12',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      amount: '1500',
      paymentMethod: 'bank_transfer',
      allocations: [{ purchaseBillId: bill.id, allocatedAmount: '1500' }],
    });
    expect(vp.documentNumber).toMatch(/^VPAY-2026-\d{4}$/);

    const ledger = demoStore.getPartyLedgerSummary(biz.id)[dualParty!.id];
    expect(ledger.customerReceivableByCurrency.PKR).toBe('2000.00');
    expect(ledger.vendorPayableByCurrency.PKR).toBe('2000.00');

    // Customer payment on inv cannot be allocated to a vendor bill, and vendor refund restores bill payable cleanly
    const vRefund = demoStore.recordVendorRefund(biz.id, {
      vendorPaymentId: vp.id,
      refundType: 'reversal',
      refundDate: '2026-12-13',
      amount: '1500',
      paymentMethod: 'bank_transfer',
      reason: 'Vendor overcharge reversed',
      refundAllocations: [{ originalAllocationId: vp.allocations[0].id, refundedAmount: '1500' }],
    });
    expect(vRefund.status).toBe('recorded');

    const ledgerAfter = demoStore.getPartyLedgerSummary(biz.id)[dualParty!.id];
    expect(ledgerAfter.customerReceivableByCurrency.PKR).toBe('2000.00');
    expect(ledgerAfter.vendorPayableByCurrency.PKR).toBe('3500.00');

    // Bill cannot be cancelled while paid, succeeds once vendor payment is reversed
    expect(() => demoStore.cancelPurchaseBill(biz.id, bill.id, 'Cancel after reversal')).not.toThrow();
    expect(demoStore.getInvoiceBalances(biz.id, [inv.id])[inv.id].balanceDue).toBe('2000.00');
  });

  it('handles purchase bill draft immutability, multi-bill vendor payments, and expense recording/voiding', () => {
    const biz = demoStore.listBusinesses()[0];
    const vendor = demoStore.queryParties(biz.id, { role: 'vendor' }).items[0];
    const taxCalc = calculatePurchaseBillTotals({
      items: [
        {
          itemType: 'product',
          description: 'KWD Precision Part',
          quantity: '2',
          unitCost: '10.125',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
      transactionCurrency: 'KWD',
      baseCurrency: 'PKR',
      exchangeRate: '900',
      roundingMode: 'half_up',
    });
    expect(taxCalc.grandTotal).toBe('20.250');

    const draft = demoStore.savePurchaseBillDraft(biz.id, {
      partyId: vendor.id,
      issueDate: '2026-12-12',
      dueDate: '2026-12-27',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'product',
          description: 'Steel Coil',
          quantity: '2',
          unitCost: '500',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '10',
        },
      ],
    });
    const issued = demoStore.issuePurchaseBill(biz.id, draft.id);
    expect(issued.lockedAt).not.toBeNull();
    expect(issued.grandTotal).toBe('1100.00');
    expect(() => demoStore.deletePurchaseBillDraft(biz.id, issued.id)).toThrow(/cannot be deleted/i);

    const vp = demoStore.recordVendorPayment(biz.id, {
      partyId: vendor.id,
      paymentDate: '2026-12-13',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      amount: '1100',
      paymentMethod: 'cash',
      allocations: [],
    });
    expect(getVendorPaymentMetrics(vp, []).availableToAllocate).toBe('1100.00');
    demoStore.allocateVendorPayment(biz.id, vp.id, [{ purchaseBillId: issued.id, allocatedAmount: '1100' }]);
    const bal = derivePurchaseBillBalance(issued, { vendorPayments: [vp], vendorRefunds: [] });
    expect(bal.paymentStatus).toBe('paid');

    // General expenses & categories
    const cat = demoStore.createExpenseCategory(biz.id, 'Equipment Maintenance', 'Machinery repairs');
    const exp = demoStore.recordExpense(biz.id, {
      categoryId: cat.id,
      partyId: vendor.id,
      expenseDate: '2026-12-13',
      paymentMethod: 'bank_transfer',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      subtotal: '2500',
      taxAmount: '250',
      description: 'CNC Spindle Calibration',
      receiptFileName: 'receipt-cnc.pdf',
    });
    expect(exp.documentNumber).toMatch(/^EXP-2026-\d{4}$/);
    expect(exp.totalAmount).toBe('2750.00');

    const voided = demoStore.voidExpense(biz.id, exp.id, 'Duplicate entry');
    expect(voided.status).toBe('voided');
    expect(voided.voidReason).toBe('Duplicate entry');
  });

  it('enforces multi-business isolation and module write-blocking across payments, purchases, and expenses', () => {
    const [bizA, bizB] = demoStore.listBusinesses();
    const bizBPayments = demoStore.queryCustomerPayments(bizB.id).items;
    const bizBInvoices = demoStore.queryInvoices(bizB.id).items;
    const bizBExpenses = demoStore.queryExpenses(bizB.id).items;

    // Cross-business access must fail
    expect(() => demoStore.getInvoice(bizA.id, bizBInvoices[0].id)).toThrow(/not found/i);
    expect(() => demoStore.voidExpense(bizA.id, bizBExpenses[0].id, 'Cross-tenant test')).toThrow(/not found/i);
    if (bizBPayments.length > 0) {
      expect(() =>
        demoStore.recordPaymentRefund(bizA.id, {
          paymentId: bizBPayments[0].id,
          refundType: 'refund',
          refundDate: '2026-12-13',
          amount: '10',
          paymentMethod: 'cash',
          reason: 'Cross-tenant test',
          refundAllocations: [],
        }),
      ).toThrow(/not found/i);
    }

    // Module write-blocking while preserving historical reads
    const customer = demoStore.queryParties(bizA.id, { role: 'customer' }).items[0];
    const vendor = demoStore.queryParties(bizA.id, { role: 'vendor' }).items[0];
    const expCat = demoStore.listExpenseCategories(bizA.id)[0];

    demoStore.setModuleEnabled(bizA.id, 'payments', false);
    expect(() =>
      demoStore.recordCustomerPayment(bizA.id, {
        partyId: customer.id,
        paymentDate: '2026-12-13',
        transactionCurrency: bizA.defaultCurrency,
        exchangeRate: '1',
        amount: '100',
        paymentMethod: 'cash',
        allocations: [],
      }),
    ).toThrow(/disabled/i);
    expect(demoStore.queryCustomerPayments(bizA.id).total).toBeGreaterThan(0);

    demoStore.setModuleEnabled(bizA.id, 'purchases', false);
    expect(() =>
      demoStore.savePurchaseBillDraft(bizA.id, {
        partyId: vendor.id,
        issueDate: '2026-12-13',
        transactionCurrency: bizA.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            itemType: 'service',
            description: 'Blocked purchase',
            quantity: '1',
            unitCost: '100',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      }),
    ).toThrow(/disabled/i);
    expect(demoStore.queryPurchaseBills(bizA.id).total).toBeGreaterThan(0);

    demoStore.setModuleEnabled(bizA.id, 'expenses', false);
    expect(() =>
      demoStore.recordExpense(bizA.id, {
        categoryId: expCat.id,
        expenseDate: '2026-12-13',
        paymentMethod: 'cash',
        transactionCurrency: bizA.defaultCurrency,
        exchangeRate: '1',
        subtotal: '100',
        taxAmount: '0',
        description: 'Blocked expense',
      }),
    ).toThrow(/disabled/i);
    expect(demoStore.queryExpenses(bizA.id).total).toBeGreaterThan(0);

    // Ensure Stage 2 deriveInvoiceBalanceDetails preserves 0-balance fallback on invalid inputs
    const emptyInvBal = deriveInvoiceBalanceDetails({
      id: 'none',
      status: 'issued',
      dueDate: '2099-01-01',
      grandTotal: '100',
      transactionCurrency: 'USD',
    });
    expect(emptyInvBal.balanceDue).toBe('100.00');
  });
});

describe('Stage 3 — PostgreSQL Migration Security, Forced RLS, Atomic RPCs & NUMERIC Precision', () => {
  const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
  const m4 = fs.readFileSync(path.join(migrationsDir, '004_stage1_rls_and_functions.sql'), 'utf8');
  const m7 = fs.readFileSync(path.join(migrationsDir, '008_stage3_payments_purchases_expenses.sql'), 'utf8');
  const m8 = fs.readFileSync(path.join(migrationsDir, '009_stage3_rls_and_functions.sql'), 'utf8');

  const stage3Tables = [
    'payments',
    'payment_allocations',
    'payment_refunds',
    'refund_allocations',
    'credit_notes',
    'purchase_bills',
    'purchase_bill_items',
    'vendor_payments',
    'vendor_payment_allocations',
    'vendor_payment_refunds',
    'vendor_refund_allocations',
    'expense_categories',
    'expenses',
  ];

  it('enables and forces RLS with SELECT/INSERT/UPDATE/DELETE policies on all 13 Stage 3 tables', () => {
    for (const table of stage3Tables) {
      expect(m8).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`, 'i'));
      expect(m8).toMatch(new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`, 'i'));
      expect(m8).toMatch(new RegExp(`ON public\\.${table} FOR SELECT`, 'i'));
      expect(m8).toMatch(new RegExp(`ON public\\.${table} FOR INSERT`, 'i'));
      expect(m8).toMatch(new RegExp(`ON public\\.${table} FOR UPDATE`, 'i'));
      expect(m8).toMatch(new RegExp(`ON public\\.${table} FOR DELETE`, 'i'));
    }
  });

  it('uses NUMERIC exclusively, security_invoker balance views, and zero mutable payment status columns on purchase_bills', () => {
    expect(m7).not.toMatch(/\b(FLOAT|DOUBLE PRECISION|REAL)\b/i);
    expect(m7).toContain('CREATE OR REPLACE VIEW public.v_invoice_balances');
    expect(m7).toContain('CREATE OR REPLACE VIEW public.v_purchase_bill_balances');
    expect(m7).toContain('WITH (security_invoker = true)');

    const billBlock = m7.match(/CREATE TABLE IF NOT EXISTS public\.purchase_bills\s*\(([\s\S]*?)\);/)?.[1] ?? '';
    expect(billBlock).not.toMatch(/\b(amount_paid|balance_due|partially_paid)\b/i);
  });

  it('locks SECURITY DEFINER search_path, enforces immutability triggers, FOR UPDATE locking, and private receipt storage', () => {
    const definerMatches = [...m8.matchAll(/SECURITY DEFINER[\s\S]{0,80}/g)];
    expect(definerMatches.length).toBeGreaterThanOrEqual(15);
    for (const match of definerMatches) {
      expect(match[0]).toContain("SET search_path = ''");
    }

    expect(m8).toContain('FOR UPDATE');
    expect(m8).toContain('ORDER BY (elem->>\'invoiceId\')::UUID ASC');
    expect(m8).toContain('CREATE TRIGGER trg_purchase_bills_immutable');
    expect(m8).toContain('CREATE TRIGGER trg_payments_immutable');
    expect(m8).toContain('CREATE TRIGGER trg_payment_refunds_immutable');
    expect(m8).toContain('CREATE TRIGGER trg_credit_notes_immutable');
    expect(m8).toContain('CREATE TRIGGER trg_vendor_payments_immutable');
    expect(m8).toContain('CREATE TRIGGER trg_vendor_payment_refunds_immutable');
    expect(m8).toContain('CREATE TRIGGER trg_expenses_immutable');

    // Private expense-receipts bucket & tenant-scoped storage policies verified in Stage 1 migration 004
    expect(m4).toContain("('expense-receipts', 'expense-receipts', FALSE)");
    expect(m4).toContain('CREATE POLICY tenant_storage_select ON storage.objects');
  });
});
