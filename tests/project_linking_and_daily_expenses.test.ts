import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { demoStore, hydrateStageDefaults } from '../src/data/demoStore';
import { deriveStage4BusinessReport } from '../src/lib/salesMath';

function getFirstBusinessId(): string {
  const list = demoStore.listBusinesses();
  expect(list.length).toBeGreaterThan(0);
  return list[0].id;
}

describe('Project Invoice Linking & Bidirectional Integrity', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('links and unlinks invoices without altering financials, snapshots, numbering, taxes, payments, or balances', () => {
    const bizId = getFirstBusinessId();
    const otherBizId = demoStore.listBusinesses()[1].id;
    const customer = demoStore.queryParties(bizId, { role: 'customer', pageSize: 10 }).items[0];
    const taxRate = demoStore.getWorkspaceSnapshot(bizId).taxRates.find((t) => t.isActive && !t.isWithholding);

    // Create a project with NO billing milestones
    const project = demoStore.saveProject(bizId, {
      name: 'Direct Invoice Project (No Milestones)',
      partyId: customer.id,
      status: 'active',
      currency: demoStore.getWorkspaceSnapshot(bizId).business.defaultCurrency,
      exchangeRate: '1',
      contractValue: '100000',
      estimatedRevenue: '100000',
      estimatedCost: '40000',
    });
    expect(demoStore.listProjectMilestones(bizId, project.id)).toHaveLength(0);

    // Create & issue an invoice with tax and partial payment
    const draft = demoStore.saveInvoiceDraft(bizId, {
      partyId: customer.id,
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      transactionCurrency: project.currency,
      exchangeRate: '1',
      notes: `Project Reference: ${project.projectCode}`,
      items: [
        {
          itemType: 'service',
          description: 'Turnkey Fabrication',
          quantity: '1',
          unitSymbol: 'lot',
          unitPrice: '50000',
          discountType: 'none',
          discountValue: '0',
          taxRateId: taxRate?.id ?? null,
          taxType: taxRate?.taxType ?? 'exclusive',
          taxRatePercent: taxRate?.ratePercent ?? '0',
          taxes: taxRate
            ? [
                {
                  taxRateId: taxRate.id,
                  taxName: taxRate.name,
                  taxCode: taxRate.code,
                  taxCategory: taxRate.taxCategory,
                  taxType: taxRate.taxType,
                  taxableBase: taxRate.taxableBase,
                  ratePercent: taxRate.ratePercent,
                  calculationOrder: taxRate.calculationOrder,
                  precedingTaxIds: taxRate.precedingTaxIds,
                  isCompound: taxRate.isCompound,
                  isWithholding: taxRate.isWithholding,
                },
              ]
            : [],
        },
      ],
    });
    const issued = demoStore.issueInvoice(bizId, draft.id);
    const payment = demoStore.recordCustomerPayment(bizId, {
      partyId: customer.id,
      paymentDate: '2026-12-02',
      paymentMethod: 'bank_transfer',
      transactionCurrency: issued.transactionCurrency,
      exchangeRate: '1',
      amount: '10000',
      allocations: [{ invoiceId: issued.id, allocatedAmount: '10000' }],
    });
    expect(payment.id).toBeTruthy();

    const beforeInv = demoStore.getInvoice(bizId, issued.id);
    const beforeBal = demoStore.getInvoiceBalances(bizId, [issued.id])[issued.id];

    // Link invoice directly to project
    const link = demoStore.linkProjectInvoice(bizId, project.id, issued.id, 'Direct link');
    expect(link.projectId).toBe(project.id);
    expect(link.invoiceId).toBe(issued.id);

    // Duplicate link rejected
    expect(() => demoStore.linkProjectInvoice(bizId, project.id, issued.id)).toThrow(/already linked/i);

    // Silent reassignment to another project rejected
    const project2 = demoStore.saveProject(bizId, {
      name: 'Second Project',
      status: 'active',
      currency: project.currency,
      exchangeRate: '1',
      estimatedRevenue: '0',
      estimatedCost: '0',
    });
    expect(() => demoStore.linkProjectInvoice(bizId, project2.id, issued.id)).toThrow(/already linked/i);

    // Cross-business link rejected
    const otherProj = demoStore.saveProject(otherBizId, {
      name: 'Other Tenant Project',
      status: 'active',
      currency: demoStore.getWorkspaceSnapshot(otherBizId).business.defaultCurrency,
      exchangeRate: '1',
      estimatedRevenue: '0',
      estimatedCost: '0',
    });
    expect(() => demoStore.linkProjectInvoice(otherBizId, otherProj.id, issued.id)).toThrow();

    // Invoice record, snapshot, numbering, totals, and balances unchanged after linking
    const afterLinkInv = demoStore.getInvoice(bizId, issued.id);
    const afterLinkBal = demoStore.getInvoiceBalances(bizId, [issued.id])[issued.id];
    expect(afterLinkInv.documentNumber).toBe(beforeInv.documentNumber);
    expect(afterLinkInv.grandTotal).toBe(beforeInv.grandTotal);
    expect(afterLinkInv.taxTotal).toBe(beforeInv.taxTotal);
    expect(afterLinkInv.partySnapshot).toEqual(beforeInv.partySnapshot);
    expect(afterLinkBal.netAmountPaid).toBe(beforeBal.netAmountPaid);
    expect(afterLinkBal.balanceDue).toBe(beforeBal.balanceDue);

    // Unlink is audited and leaves invoice intact
    demoStore.unlinkProjectInvoice(bizId, project.id, issued.id);
    expect(demoStore.listProjectInvoices(bizId, project.id)).toHaveLength(0);
    const afterUnlinkInv = demoStore.getInvoice(bizId, issued.id);
    expect(afterUnlinkInv.documentNumber).toBe(beforeInv.documentNumber);
    expect(afterUnlinkInv.grandTotal).toBe(beforeInv.grandTotal);
    expect(demoStore.getInvoiceBalances(bizId, [issued.id])[issued.id].balanceDue).toBe(beforeBal.balanceDue);

    const audit = demoStore.queryAuditLogs(bizId, { action: 'unlink_project_invoice' });
    expect(audit.total).toBeGreaterThanOrEqual(1);
  });
});

describe('Daily Expenses Register & Unified Accounting', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('saves multiple rows atomically into canonical expenses table, prevents duplicates on idempotent retry, and includes entries exactly once in reports', () => {
    const bizId = getFirstBusinessId();
    const cats = demoStore.listExpenseCategories(bizId);
    expect(cats.length).toBeGreaterThanOrEqual(2);
    const baseCur = demoStore.getWorkspaceSnapshot(bizId).business.defaultCurrency;

    const beforeDash = demoStore.getDashboardSummary(bizId);
    const reqId = 'req-daily-batch-001';

    const saveRes = demoStore.saveDailyExpenseRegister(bizId, {
      registerDate: '2026-12-18',
      notes: 'Morning petty cash',
      clientRequestId: reqId,
      rows: [
        {
          description: 'Courier dispatch',
          categoryId: cats[0].id,
          payeeName: 'TCS Express',
          amount: '1250.50',
          paymentMethod: 'cash',
          referenceNo: 'SLIP-101',
          notes: 'Urgent parcel',
        },
        {
          description: 'Team tea & water',
          categoryId: cats[1].id,
          payeeName: 'Corner Mart',
          amount: '749.50',
          paymentMethod: 'online',
        },
      ],
    });

    expect(saveRes.idempotentReplay).toBe(false);
    expect(saveRes.register.entryCount).toBe(2);
    expect(saveRes.register.currency).toBe(baseCur);
    expect(saveRes.expenses).toHaveLength(2);
    expect(saveRes.expenses.every((e) => e.source === 'daily_register')).toBe(true);
    expect(saveRes.expenses.every((e) => e.dailyRegisterId === saveRes.register.id)).toBe(true);

    // Idempotent retry with SAME clientRequestId does not duplicate expenses
    const retryRes = demoStore.saveDailyExpenseRegister(bizId, {
      registerDate: '2026-12-18',
      clientRequestId: reqId,
      rows: [
        {
          description: 'Courier dispatch',
          categoryId: cats[0].id,
          amount: '1250.50',
          paymentMethod: 'cash',
        },
      ],
    });
    expect(retryRes.idempotentReplay).toBe(true);
    expect(retryRes.register.id).toBe(saveRes.register.id);

    // Saved rows appear under queryExpenses with source='daily_register'
    const dailyRows = demoStore.queryExpenses(bizId, {
      source: 'daily_register',
      dateFrom: '2026-12-18',
      dateTo: '2026-12-18',
    });
    expect(dailyRows.total).toBe(2);

    // Search by payeeName finds the daily register row
    const payeeSearch = demoStore.queryExpenses(bizId, { search: 'TCS Express' });
    expect(payeeSearch.total).toBe(1);
    expect(payeeSearch.items[0].payeeName).toBe('TCS Express');

    // Dashboard includes the 2,000.00 daily expenses EXACTLY ONCE
    const afterDash = demoStore.getDashboardSummary(bizId);
    expect(Number(afterDash.expensesBaseTotal) - Number(beforeDash.expensesBaseTotal)).toBeCloseTo(2000, 2);

    // Reports include daily register entries once with General vs Daily Register breakdown
    const snap = demoStore.getWorkspaceSnapshot(bizId);
    const allExpenses = demoStore.queryExpenses(bizId, { pageSize: 500 }).items;
    const report = deriveStage4BusinessReport({
      baseCurrency: baseCur,
      roundingMode: snap.settings.roundingMode,
      decimalPlacesOverride: snap.settings.decimalPlacesOverride,
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
      parties: demoStore.queryParties(bizId, { role: 'all', status: 'all', pageSize: 200 }).items,
      expenseCategories: cats,
      invoices: demoStore.queryInvoices(bizId, { pageSize: 200 }).items,
      invoiceBalances: demoStore.getInvoiceBalances(bizId),
      customerPayments: demoStore.queryCustomerPayments(bizId, { pageSize: 200 }).items,
      paymentRefunds: demoStore.listPaymentRefunds(bizId),
      creditNotes: demoStore.queryCreditNotes(bizId, { pageSize: 200 }).items,
      purchaseBills: demoStore.queryPurchaseBills(bizId, { pageSize: 200 }).items,
      purchaseBillBalances: demoStore.getPurchaseBillBalances(bizId),
      vendorPayments: demoStore.queryVendorPayments(bizId, { pageSize: 200 }).items,
      expenses: allExpenses,
      projects: demoStore.queryProjects(bizId, { pageSize: 200 }).items,
      projectInvoiceLinks: demoStore.listProjectInvoices(bizId),
      projectExpenseLinks: demoStore.listProjectExpenses(bizId),
    });

    expect(report.expenses.dailyRegisterCount).toBe(2);
    expect(Number(report.expenses.dailyRegisterTotalBase)).toBeCloseTo(2000, 2);
    expect(Number(report.expenses.totalExpensesBase)).toBeCloseTo(
      Number(report.expenses.generalTotalBase) + Number(report.expenses.dailyRegisterTotalBase),
      2,
    );

    // Voiding one saved entry updates totals and keeps audit trail
    demoStore.voidExpense(bizId, saveRes.expenses[1].id, 'Duplicate tea slip');
    const afterVoidDash = demoStore.getDashboardSummary(bizId);
    expect(Number(afterVoidDash.expensesBaseTotal) - Number(beforeDash.expensesBaseTotal)).toBeCloseTo(1250.5, 2);

    // List saved register history
    const history = demoStore.listDailyExpenseRegisters(bizId, '2026-12-18');
    expect(history).toHaveLength(1);
    expect(history[0].createdByLabel).toBeTruthy();
  });

  it('rejects invalid rows atomically with zero partial writes or consumed document numbers', () => {
    const bizId = getFirstBusinessId();
    const cats = demoStore.listExpenseCategories(bizId);
    const beforeExpTotal = demoStore.queryExpenses(bizId, { pageSize: 500 }).total;
    const beforeSeq = demoStore
      .getWorkspaceSnapshot(bizId)
      .sequences.find((s) => s.documentType === 'expense')?.nextNumber;

    expect(() =>
      demoStore.saveDailyExpenseRegister(bizId, {
        registerDate: '2026-12-19',
        clientRequestId: 'req-atomic-fail',
        rows: [
          { description: 'Valid Row', categoryId: cats[0].id, amount: '500', paymentMethod: 'cash' },
          { description: 'Bad Amount Row', categoryId: cats[0].id, amount: '-10', paymentMethod: 'cash' },
        ],
      }),
    ).toThrow(/Row 2/i);

    expect(demoStore.queryExpenses(bizId, { pageSize: 500 }).total).toBe(beforeExpTotal);
    expect(demoStore.listDailyExpenseRegisters(bizId)).toHaveLength(0);
    const afterSeq = demoStore
      .getWorkspaceSnapshot(bizId)
      .sequences.find((s) => s.documentType === 'expense')?.nextNumber;
    expect(afterSeq).toBe(beforeSeq);
  });

  it('hydrates legacy Demo data without dailyExpenseRegisters or expense source cleanly and non-destructively', () => {
    const raw = {
      businesses: [{ id: 'legacy-biz', name: 'Legacy Co', createdAt: '2025-01-01T00:00:00.000Z', defaultCurrency: 'USD' }],
      settings: [],
      modules: [],
      expenses: [
        {
          id: 'exp-1',
          businessId: 'legacy-biz',
          documentNumber: 'EXP-2025-0001',
          categoryId: 'cat-1',
          partyId: null,
          expenseDate: '2025-03-10',
          paymentMethod: 'cash',
          referenceNo: null,
          transactionCurrency: 'USD',
          baseCurrency: 'USD',
          exchangeRate: '1',
          subtotal: '100.00',
          taxRateId: null,
          taxRateName: null,
          taxAmount: '0.00',
          totalAmount: '100.00',
          baseTotalAmount: '100.00',
          description: 'Legacy expense',
          receiptFileName: null,
          receiptStoragePath: null,
          status: 'recorded',
          voidedAt: null,
          voidReason: null,
          createdAt: '2025-03-10T00:00:00.000Z',
          updatedAt: '2025-03-10T00:00:00.000Z',
        },
      ],
    };
    const hydrated = hydrateStageDefaults(raw as never);
    expect(Array.isArray(hydrated.dailyExpenseRegisters)).toBe(true);
    expect(hydrated.expenses).toHaveLength(1);
    expect(hydrated.expenses[0].source).toBe('general');
    expect(hydrated.expenses[0].dailyRegisterId).toBeNull();
    expect(hydrated.expenses[0].description).toBe('Legacy expense');
    expect(hydrated.expenses[0].totalAmount).toBe('100.00');
  });

  it('enforces forced RLS, 4 policies, idempotency index, search_path lock, and zero floats in migration 018', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/018_daily_expense_registers.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/FORCE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/CREATE POLICY daily_expense_registers_select/i);
    expect(sql).toMatch(/CREATE POLICY daily_expense_registers_insert/i);
    expect(sql).toMatch(/CREATE POLICY daily_expense_registers_update/i);
    expect(sql).toMatch(/CREATE POLICY daily_expense_registers_delete/i);
    expect(sql).toMatch(/FOR DELETE[\s\S]*USING\s*\(FALSE\)/i);
    expect(sql).toMatch(/uq_daily_expense_registers_client_req/i);
    expect(sql).toMatch(/SET search_path = ''/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.rpc_save_daily_expense_register/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.rpc_save_daily_expense_register/i);
    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);
  });
});
