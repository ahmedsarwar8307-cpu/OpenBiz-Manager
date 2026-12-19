import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { demoStore } from '../src/data/demoStore';
import { deriveProjectProfitability, deriveStage4BusinessReport } from '../src/lib/salesMath';
import type {
  DerivedInvoiceBalanceDetails,
  Expense,
  Invoice,
  Project,
  ProjectCost,
  ProjectExpenseLink,
  ProjectInvoiceLink,
} from '../src/types/openbiz';

describe('Stage 4 — Projects, Job Costing, Profitability & Financial Reports', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('derives project profitability in base currency precision and separates ex-tax revenue from cash collected', () => {
    const project: Project = {
      id: 'proj-kwd',
      businessId: 'biz-kwd',
      projectCode: 'PRJ-KWD-01',
      name: 'Kuwait Showroom Fit-Out',
      description: null,
      partyId: 'cust-1',
      recipientSnapshot: null,
      status: 'active',
      startDate: '2026-12-01',
      targetEndDate: '2026-12-31',
      actualEndDate: null,
      currency: 'KWD',
      exchangeRate: '1',
      contractValue: '0.000',
      contractDate: null,
      estimatedRevenue: '5000.000',
      estimatedCost: '3000.000',
      notes: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      deletedAt: null,
    };

    const invoices: Invoice[] = [
      {
        id: 'inv-issued',
        businessId: 'biz-kwd',
        documentNumber: 'INV-001',
        status: 'issued',
        partyId: 'cust-1',
        recipientSnapshot: null,
        salespersonId: null,
        sourceQuotationId: null,
        templateId: null,
        issueDate: '2026-12-05',
        dueDate: '2026-12-20',
        transactionCurrency: 'USD',
        baseCurrency: 'KWD',
        exchangeRate: '0.30750000',
        subtotal: '10000.00',
        discountTotal: '0.00',
        taxTotal: '500.00',
        grandTotal: '10500.00',
        baseGrandTotal: '3228.750',
        notes: null,
        terms: null,
        businessSnapshot: null,
        partySnapshot: null,
        lockedAt: '2026-12-05T00:00:00.000Z',
        cancelledAt: null,
        cancelReason: null,
        createdAt: '2026-12-05T00:00:00.000Z',
        updatedAt: '2026-12-05T00:00:00.000Z',
        items: [],
        taxLines: [],
      },
      {
        id: 'inv-draft',
        businessId: 'biz-kwd',
        documentNumber: null,
        status: 'draft',
        partyId: 'cust-1',
        recipientSnapshot: null,
        salespersonId: null,
        sourceQuotationId: null,
        templateId: null,
        issueDate: '2026-12-06',
        dueDate: null,
        transactionCurrency: 'KWD',
        baseCurrency: 'KWD',
        exchangeRate: '1',
        subtotal: '999.000',
        discountTotal: '0.000',
        taxTotal: '0.000',
        grandTotal: '999.000',
        baseGrandTotal: '999.000',
        notes: null,
        terms: null,
        businessSnapshot: null,
        partySnapshot: null,
        lockedAt: null,
        cancelledAt: null,
        cancelReason: null,
        createdAt: '2026-12-06T00:00:00.000Z',
        updatedAt: '2026-12-06T00:00:00.000Z',
        items: [],
        taxLines: [],
      },
    ];

    const invoiceLinks: ProjectInvoiceLink[] = [
      { id: 'l1', businessId: 'biz-kwd', projectId: 'proj-kwd', invoiceId: 'inv-issued', notes: null, createdAt: '2026-12-05T00:00:00Z' },
      { id: 'l2', businessId: 'biz-kwd', projectId: 'proj-kwd', invoiceId: 'inv-draft', notes: null, createdAt: '2026-12-06T00:00:00Z' },
    ];

    const invoiceBalances: Record<string, DerivedInvoiceBalanceDetails> = {
      'inv-issued': {
        invoiceId: 'inv-issued',
        grossPaid: '4000.00',
        refundedAllocated: '0.00',
        netAmountPaid: '4000.00',
        creditApplied: '0.00',
        balanceDue: '6500.00',
        paymentStatus: 'partially_paid',
      },
    };

    const projectCosts: ProjectCost[] = [
      {
        id: 'c1',
        businessId: 'biz-kwd',
        projectId: 'proj-kwd',
        costCategory: 'materials',
        costDate: '2026-12-04',
        description: 'Steel profiles',
        partyId: null,
        purchaseBillId: null,
        referenceNo: null,
        transactionCurrency: 'KWD',
        baseCurrency: 'KWD',
        exchangeRate: '1',
        amount: '1200.125',
        baseAmount: '1200.125',
        status: 'recorded',
        voidedAt: null,
        voidReason: null,
        createdAt: '2026-12-04T00:00:00Z',
        updatedAt: '2026-12-04T00:00:00Z',
      },
      {
        id: 'c2',
        businessId: 'biz-kwd',
        projectId: 'proj-kwd',
        costCategory: 'labour',
        costDate: '2026-12-05',
        description: 'Voided duplicate labour',
        partyId: null,
        purchaseBillId: null,
        referenceNo: null,
        transactionCurrency: 'KWD',
        baseCurrency: 'KWD',
        exchangeRate: '1',
        amount: '500.000',
        baseAmount: '500.000',
        status: 'voided',
        voidedAt: '2026-12-05T01:00:00Z',
        voidReason: 'Duplicate entry',
        createdAt: '2026-12-05T00:00:00Z',
        updatedAt: '2026-12-05T01:00:00Z',
      },
    ];

    const expenses: Expense[] = [
      {
        id: 'e1',
        businessId: 'biz-kwd',
        documentNumber: 'EXP-1',
        categoryId: 'cat-1',
        partyId: null,
        expenseDate: '2026-12-05',
        paymentMethod: 'cash',
        referenceNo: null,
        transactionCurrency: 'KWD',
        baseCurrency: 'KWD',
        exchangeRate: '1',
        subtotal: '300.000',
        taxRateId: null,
        taxRateName: null,
        taxAmount: '0.000',
        totalAmount: '300.000',
        baseTotalAmount: '300.000',
        description: 'Site van rental',
        receiptFileName: null,
        receiptStoragePath: null,
        status: 'recorded',
        voidedAt: null,
        voidReason: null,
        createdAt: '2026-12-05T00:00:00Z',
        updatedAt: '2026-12-05T00:00:00Z',
      },
    ];

    const expenseLinks: ProjectExpenseLink[] = [
      { id: 'el1', businessId: 'biz-kwd', projectId: 'proj-kwd', expenseId: 'e1', notes: null, createdAt: '2026-12-05T00:00:00Z' },
    ];

    const summary = deriveProjectProfitability({
      project,
      baseCurrency: 'KWD',
      roundingMode: 'half_up',
      invoiceLinks,
      invoices,
      invoiceBalances,
      projectCosts,
      expenseLinks,
      expenses,
    });

    // Only issued invoice counts: 10000 * 0.3075 = 3075.000 ex-tax; 500 * 0.3075 = 153.750 tax
    expect(summary.linkedInvoiceCount).toBe(1);
    expect(summary.revenueExTax).toBe('3075.000');
    expect(summary.invoicedTaxTotal).toBe('153.750');
    expect(summary.invoicedGrossTotal).toBe('3228.750');
    // Cash collected: 4000 * 0.3075 = 1230.000 (strictly separate from revenueExTax)
    expect(summary.cashCollected).toBe('1230.000');
    expect(summary.receivableDue).toBe('1998.750');
    // Actual cost ignores voided c2: 1200.125 + 300.000 = 1500.125
    expect(summary.materialsCost).toBe('1200.125');
    expect(summary.linkedExpensesTotal).toBe('300.000');
    expect(summary.actualCost).toBe('1500.125');
    expect(summary.costVariance).toBe('1499.875'); // 3000 - 1500.125
    expect(summary.profit).toBe('1574.875'); // 3075.000 - 1500.125
    expect(summary.profitMarginPercent).toBe('51.22');
  });

  it('keeps JPY 0-decimal precision clean with zero division guard when no invoices are linked', () => {
    const project: Project = {
      id: 'proj-jpy',
      businessId: 'biz-jpy',
      projectCode: 'PRJ-JP-01',
      name: 'Tokyo Pop-up Booth',
      description: null,
      partyId: null,
      recipientSnapshot: null,
      status: 'planned',
      startDate: null,
      targetEndDate: null,
      actualEndDate: null,
      currency: 'JPY',
      exchangeRate: '1',
      contractValue: '0',
      contractDate: null,
      estimatedRevenue: '500000',
      estimatedCost: '320000',
      notes: null,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      deletedAt: null,
    };

    const summary = deriveProjectProfitability({
      project,
      baseCurrency: 'JPY',
      roundingMode: 'half_up',
      invoiceLinks: [],
      invoices: [],
      invoiceBalances: {},
      projectCosts: [],
      expenseLinks: [],
      expenses: [],
    });

    expect(summary.revenueExTax).toBe('0');
    expect(summary.actualCost).toBe('0');
    expect(summary.estimatedCostBase).toBe('320000');
    expect(summary.costVariance).toBe('320000');
    expect(summary.profitMarginPercent).toBe('0.00');
  });

  it('loads seeded PRJ-0001 with multi-invoice billing, categorized costs, linked expense, and documents', () => {
    const businesses = demoStore.listBusinesses();
    const biz1 = businesses[0];
    const biz2 = businesses[1];

    // Restored default: newly seeded businesses start with projects module enabled
    const biz2Snap = demoStore.getWorkspaceSnapshot(biz2.id);
    expect(biz2Snap.modules.find((m) => m.moduleKey === 'projects')?.isEnabled).toBe(true);

    const projects = demoStore.queryProjects(biz1.id);
    expect(projects.total).toBe(1);
    const prj1 = projects.items[0];
    expect(prj1.projectCode).toBe('PRJ-0001');

    const invLinks = demoStore.listProjectInvoices(biz1.id, prj1.id);
    expect(invLinks.length).toBe(2);

    const costs = demoStore.listProjectCosts(biz1.id, prj1.id);
    expect(costs.length).toBe(4);
    expect(costs.map((c) => c.costCategory).sort()).toEqual(['carriage', 'installation', 'labour', 'materials']);

    const expLinks = demoStore.listProjectExpenses(biz1.id, prj1.id);
    expect(expLinks.length).toBe(1);

    const docs = demoStore.listProjectDocuments(biz1.id, prj1.id);
    expect(docs.length).toBe(1);

    const prof = demoStore.getProjectProfitability(biz1.id, prj1.id)[prj1.id];
    expect(Number(prof.revenueExTax)).toBeGreaterThan(0);
    expect(Number(prof.actualCost)).toBeGreaterThan(0);
    expect(Number(prof.cashCollected)).toBeGreaterThan(0);
    expect(Number(prof.revenueExTax)).not.toBe(Number(prof.cashCollected));
  });

  it('supports creating projects, linking multiple invoices, recording/voiding costs, and rejects duplicate links or cross-tenant writes', () => {
    const [biz1, biz2] = demoStore.listBusinesses();
    const customer = demoStore.queryParties(biz1.id, { role: 'customer' }).items[0];
    const product = demoStore.queryProducts(biz1.id, { status: 'active' }).items[0];

    const newProj = demoStore.saveProject(biz1.id, {
      name: 'Multan Cold Storage Retrofit',
      partyId: customer.id,
      status: 'active',
      startDate: '2026-12-10',
      currency: biz1.defaultCurrency,
      exchangeRate: '1',
      estimatedRevenue: '250000',
      estimatedCost: '150000',
    });
    expect(newProj.projectCode).toMatch(/^PRJ-/);

    const inv1Draft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-12-10',
      dueDate: '2026-12-25',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: product.id,
          itemType: product.itemType,
          description: 'Insulated panels',
          quantity: '1',
          unitPrice: '100000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
        },
      ],
    });
    const inv1 = demoStore.issueInvoice(biz1.id, inv1Draft.id);

    const inv2Draft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-12-12',
      dueDate: '2026-12-27',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: product.id,
          itemType: product.itemType,
          description: 'Commissioning',
          quantity: '1',
          unitPrice: '50000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
        },
      ],
    });
    const inv2 = demoStore.issueInvoice(biz1.id, inv2Draft.id);

    demoStore.linkProjectInvoice(biz1.id, newProj.id, inv1.id);
    demoStore.linkProjectInvoice(biz1.id, newProj.id, inv2.id);

    // Duplicate invoice link to another project must throw
    const otherProj = demoStore.queryProjects(biz1.id).items.find((p) => p.id !== newProj.id)!;
    expect(() => demoStore.linkProjectInvoice(biz1.id, otherProj.id, inv1.id)).toThrow(/already linked/i);

    const cMat = demoStore.recordProjectCost(biz1.id, {
      projectId: newProj.id,
      costCategory: 'materials',
      costDate: '2026-12-11',
      description: 'Compressor unit',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      amount: '40000',
    });
    const cErr = demoStore.recordProjectCost(biz1.id, {
      projectId: newProj.id,
      costCategory: 'other',
      costDate: '2026-12-11',
      description: 'Accidental double charge',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      amount: '15000',
    });

    // Empty void reason rejected
    expect(() => demoStore.voidProjectCost(biz1.id, cErr.id, '   ')).toThrow(/reason is required/i);
    demoStore.voidProjectCost(biz1.id, cErr.id, 'Duplicate entry');

    const summary = demoStore.getProjectProfitability(biz1.id, newProj.id)[newProj.id];
    expect(summary.linkedInvoiceCount).toBe(2);
    expect(summary.revenueExTax).toBe('150000.00');
    expect(summary.actualCost).toBe('40000.00');
    expect(summary.profit).toBe('110000.00');

    // Cross-tenant isolation: Biz 2 (even if projects enabled) cannot read/link Biz 1 project or invoice
    demoStore.setModuleEnabled(biz2.id, 'projects', true);
    expect(demoStore.getProject(biz2.id, newProj.id)).toBeNull();
    expect(() => demoStore.linkProjectInvoice(biz2.id, newProj.id, inv1.id)).toThrow(/not found/i);
    expect(cMat.baseAmount).toBe('40000.00');
  });

  it('enforces projects module write-blocking while keeping historical project reads intact', () => {
    const biz1 = demoStore.listBusinesses()[0];
    const prj1 = demoStore.queryProjects(biz1.id).items[0];

    demoStore.setModuleEnabled(biz1.id, 'projects', false);

    // Reads continue working
    expect(demoStore.queryProjects(biz1.id).total).toBe(1);
    expect(demoStore.getProjectProfitability(biz1.id, prj1.id)[prj1.id]).toBeDefined();
    expect(demoStore.getBusinessReport(biz1.id).projectSummaries.length).toBe(1);

    // Writes are blocked
    expect(() =>
      demoStore.saveProject(biz1.id, {
        name: 'Blocked Project',
        status: 'planned',
        currency: biz1.defaultCurrency,
        exchangeRate: '1',
        estimatedRevenue: '100',
        estimatedCost: '50',
      }),
    ).toThrow(/disabled/i);
    expect(() =>
      demoStore.recordProjectCost(biz1.id, {
        projectId: prj1.id,
        costCategory: 'materials',
        costDate: '2026-12-12',
        description: 'Blocked Cost',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        amount: '100',
      }),
    ).toThrow(/disabled/i);
    expect(() =>
      demoStore.addProjectDocument(biz1.id, {
        projectId: prj1.id,
        title: 'Blocked Doc',
        documentType: 'general',
        fileName: 'blocked.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 100,
      }),
    ).toThrow(/disabled/i);
  });

  it('generates Stage 4 reports with strict Customer Receivables vs. Vendor Payables separation and date filtering', () => {
    const biz1 = demoStore.listBusinesses()[0];

    // Create a dual-role party (both customer & vendor) with an open invoice AND an open purchase bill
    const dualParty = demoStore.saveParty(biz1.id, {
      displayName: 'Dual Logistics & Hardware Ltd',
      email: 'dual@example.com',
      paymentTermsDays: 15,
      isActive: true,
      roles: [
        { role: 'customer', creditLimit: '500000', openingBalance: '0' },
        { role: 'vendor', creditLimit: '500000', openingBalance: '0' },
      ],
    });
    const prod = demoStore.queryProducts(biz1.id, { status: 'active' }).items[0];

    const invDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: dualParty.id,
      issueDate: '2026-11-15',
      dueDate: '2026-11-30',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: 'Customer Supply',
          quantity: '1',
          unitPrice: '8000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    demoStore.issueInvoice(biz1.id, invDraft.id);

    const billDraft = demoStore.savePurchaseBillDraft(biz1.id, {
      partyId: dualParty.id,
      issueDate: '2026-11-15',
      dueDate: '2026-11-30',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: 'Vendor Haulage',
          quantity: '1',
          unitCost: '3000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    demoStore.issuePurchaseBill(biz1.id, billDraft.id);

    // One-time recipient invoice with balance due
    const oneTimeDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: {
        displayName: 'Walk-in Buyer Co',
        email: 'walkin@example.com',
      },
      issueDate: '2026-12-14',
      dueDate: '2026-12-28',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'One-time audit',
          quantity: '1',
          unitPrice: '4500',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    demoStore.issueInvoice(biz1.id, oneTimeDraft.id);

    const fullReport = demoStore.getBusinessReport(biz1.id);
    const recDual = fullReport.report.receivables.rows.find((r) => r.partyId === dualParty.id);
    const payDual = fullReport.report.payables.rows.find((r) => r.partyId === dualParty.id);
    const oneTimeRow = fullReport.report.receivables.rows.find((r) => r.isOneTime && r.customerName.includes('Walk-in Buyer Co'));

    // Customer Receivable (8000) and Vendor Payable (3000) remain strictly separate, never netted to 5000
    expect(recDual?.balanceDueBase).toBe('8000.00');
    expect(payDual?.balanceDueBase).toBe('3000.00');
    expect(oneTimeRow?.balanceDueBase).toBe('4500.00');

    // Date range filter restricts sales & payables to Dec 2026
    const decReport = demoStore.getBusinessReport(biz1.id, { dateFrom: '2026-12-01', dateTo: '2026-12-31' });
    expect(decReport.report.receivables.rows.find((r) => r.partyId === dualParty.id)).toBeUndefined();
    expect(decReport.report.receivables.rows.find((r) => r.isOneTime)).toBeDefined();

    // Direct call smoke check on deriveStage4BusinessReport
    const direct = deriveStage4BusinessReport({
      baseCurrency: 'USD',
      roundingMode: 'half_up',
      parties: [],
      invoices: [],
      invoiceBalances: {},
      purchaseBills: [],
      purchaseBillBalances: {},
      expenses: [],
      expenseCategories: [],
    });
    expect(direct.sales.issuedCount).toBe(0);
    expect(direct.receivables.totalReceivableBase).toBe('0.00');
    expect(direct.payables.totalPayableBase).toBe('0.00');
  });

  it('enforces PostgreSQL RLS, module write-gating, NUMERIC types, security_invoker view, and safe SECURITY DEFINER RPCs in Stage 4 migration', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/010_stage4_projects_and_reports.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    const stage4Tables = [
      'projects',
      'project_invoices',
      'project_costs',
      'project_expenses',
      'project_documents',
    ];

    for (const table of stage4Tables) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`, 'i'));
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR SELECT`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR INSERT`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR UPDATE`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table} FOR DELETE`, 'i'));
      expect(sql).toMatch(new RegExp(`ON public\\.${table}[\\s\\S]*auth_is_module_enabled\\(business_id,\\s*'projects'\\)`, 'i'));
    }

    // No floating-point financial columns
    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);

    // Authoritative profitability view uses security_invoker = true
    expect(sql).toMatch(/CREATE OR REPLACE VIEW public\.v_project_profitability\s+WITH\s*\(\s*security_invoker\s*=\s*true\s*\)/i);

    // All Stage 4 SECURITY DEFINER RPCs enforce empty search_path & explicit REVOKE/GRANT
    const stage4Rpcs = [
      'rpc_create_project',
      'rpc_link_project_invoice',
      'rpc_unlink_project_invoice',
      'rpc_record_project_cost',
      'rpc_void_project_cost',
      'rpc_link_project_expense',
      'rpc_unlink_project_expense',
    ];
    for (const fn of stage4Rpcs) {
      expect(sql).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}[\\s\\S]*SECURITY DEFINER\\s+SET search_path = ''`, 'i'));
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}[\\s\\S]*FROM PUBLIC`, 'i'));
      expect(sql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}[\\s\\S]*TO authenticated`, 'i'));
    }

    // UI safety checks on new Stage 4 views
    const projectsViewCode = fs.readFileSync(path.resolve(process.cwd(), 'src/views/ProjectsView.tsx'), 'utf8');
    const reportsViewCode = fs.readFileSync(path.resolve(process.cwd(), 'src/views/ReportsView.tsx'), 'utf8');
    for (const code of [projectsViewCode, reportsViewCode]) {
      expect(code).not.toMatch(/window\.(alert|open|prompt|confirm)/);
      expect(code).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    }
  });
});
