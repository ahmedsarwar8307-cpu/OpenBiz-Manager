import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { demoStore } from '../src/data/demoStore';
import { buildCsvContent, buildJsonExportContent } from '../src/lib/csvExport';
import { buildReportTabExport } from '../src/lib/reportExport';

describe('Stage 5 — Search, Extended Analytics, Saved Report Filters & Exports', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('identifies top-selling products/services from issued invoice lines and respects date-range & product filters (Acceptance #12)', () => {
    const biz1 = demoStore.listBusinesses()[0];
    const customer = demoStore.queryParties(biz1.id, { role: 'customer' }).items[0];
    const products = demoStore.queryProducts(biz1.id, { status: 'active' }).items;
    const prodA = products[0];
    const prodB = products[1] ?? products[0];

    // November invoice (must be excluded when filtering to December)
    const novDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-11-10',
      dueDate: '2026-11-25',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prodB.id,
          itemType: prodB.itemType,
          sku: prodB.sku,
          description: prodB.name,
          quantity: '10',
          unitPrice: '50000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
        },
      ],
    });
    demoStore.issueInvoice(biz1.id, novDraft.id);

    // December draft invoice (must NEVER appear in authoritative top-selling products)
    demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-12-14',
      dueDate: '2026-12-28',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prodB.id,
          itemType: prodB.itemType,
          sku: prodB.sku,
          description: prodB.name,
          quantity: '100',
          unitPrice: '99999',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });

    // December issued invoice with prodA as clear winner
    const decDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-12-15',
      dueDate: '2026-12-30',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prodA.id,
          itemType: prodA.itemType,
          sku: prodA.sku,
          description: prodA.name,
          quantity: '20',
          unitPrice: '40000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
        },
      ],
    });
    demoStore.issueInvoice(biz1.id, decDraft.id);

    const decReport = demoStore.getBusinessReport(biz1.id, {
      dateFrom: '2026-12-14',
      dateTo: '2026-12-31',
    });

    expect(decReport.report.topProducts.topProductName).toBe(prodA.name);
    expect(decReport.report.topProducts.rows[0].productId).toBe(prodA.id);
    expect(decReport.report.topProducts.rows[0].exTaxBase).toBe('800000.00');
    // November sale + unissued draft on prodB are excluded in Dec 14-31 filter
    expect(decReport.report.topProducts.rows.find((r) => r.productId === prodB.id && Number(r.quantitySold) >= 10)).toBeUndefined();

    // Filtering explicitly by productId narrows rows to that single product
    const prodOnly = demoStore.getBusinessReport(biz1.id, { productId: prodA.id });
    expect(prodOnly.report.topProducts.rows.every((r) => r.productId === prodA.id)).toBe(true);
  });

  it('derives salesperson performance, revenue ex-tax, cash collected, and commission estimates accurately', () => {
    const biz1 = demoStore.listBusinesses()[0];
    demoStore.setModuleEnabled(biz1.id, 'salespeople', true);
    const sp = demoStore.saveSalesperson(biz1.id, {
      name: 'Nadia Qureshi',
      email: 'nadia@example.com',
      phone: '+92-300-1112233',
      commissionRate: '7.5',
      isActive: true,
    });
    const customer = demoStore.queryParties(biz1.id, { role: 'customer' }).items[0];
    const prod = demoStore.queryProducts(biz1.id, { status: 'active' }).items[0];

    const draft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      salespersonId: sp.id,
      issueDate: '2026-12-15',
      dueDate: '2026-12-30',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: prod.id,
          itemType: prod.itemType,
          description: prod.name,
          quantity: '1',
          unitPrice: '20000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
        },
      ],
    });
    const issued = demoStore.issueInvoice(biz1.id, draft.id);

    // Partial collection of 10000 against 23600 gross
    demoStore.recordCustomerPayment(biz1.id, {
      partyId: customer.id,
      paymentDate: '2026-12-15',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      amount: '10000',
      paymentMethod: 'bank_transfer',
      allocations: [{ invoiceId: issued.id, allocatedAmount: '10000' }],
    });

    const res = demoStore.getBusinessReport(biz1.id, { salespersonId: sp.id });
    expect(res.report.salespeople.rows.length).toBe(1);
    const row = res.report.salespeople.rows[0];
    expect(row.name).toBe('Nadia Qureshi');
    expect(row.invoiceCount).toBe(1);
    expect(row.revenueExTaxBase).toBe('20000.00');
    expect(row.taxTotalBase).toBe('3600.00');
    expect(row.grossInvoicedBase).toBe('23600.00');
    expect(row.collectedBase).toBe('10000.00');
    expect(row.outstandingBase).toBe('13600.00');
    // 7.5% of 20000 ex-tax = 1500.00
    expect(row.estimatedCommissionBase).toBe('1500.00');
  });

  it('filters customers with outstanding receivables and vendors with outstanding payables while keeping AR & AP strictly separate (Acceptance #13 & #14)', () => {
    const biz1 = demoStore.listBusinesses()[0];
    const dual = demoStore.saveParty(biz1.id, {
      displayName: 'Alpha Dual Partner',
      email: 'alpha@example.com',
      paymentTermsDays: 10,
      isActive: true,
      roles: [
        { role: 'customer', creditLimit: '100000', openingBalance: '0' },
        { role: 'vendor', creditLimit: '100000', openingBalance: '0' },
      ],
    });

    // Overdue customer invoice (due in past)
    const invDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: dual.id,
      issueDate: '2026-01-01',
      dueDate: '2026-01-15',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'Consulting retainer',
          quantity: '1',
          unitPrice: '12000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    demoStore.issueInvoice(biz1.id, invDraft.id);

    // Non-overdue vendor bill (due far in future)
    const billDraft = demoStore.savePurchaseBillDraft(biz1.id, {
      partyId: dual.id,
      issueDate: '2026-12-01',
      dueDate: '2099-12-31',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'product',
          description: 'Vendor materials',
          quantity: '1',
          unitCost: '4500',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    demoStore.issuePurchaseBill(biz1.id, billDraft.id);

    const searchDual = demoStore.getBusinessReport(biz1.id, { search: 'Alpha Dual Partner' });
    expect(searchDual.report.receivables.rows.length).toBe(1);
    expect(searchDual.report.receivables.rows[0].balanceDueBase).toBe('12000.00');
    expect(searchDual.report.payables.rows.length).toBe(1);
    expect(searchDual.report.payables.rows[0].balanceDueBase).toBe('4500.00');

    // Overdue-only filter keeps overdue AR, excludes non-overdue AP for Alpha Dual Partner
    const overdueOnly = demoStore.getBusinessReport(biz1.id, {
      partyId: dual.id,
      overdueOnly: true,
    });
    expect(overdueOnly.report.receivables.rows.length).toBe(1);
    expect(overdueOnly.report.payables.rows.length).toBe(0);
  });

  it('supports cross-module transaction filtering, saved report presets, and tenant isolation', () => {
    const [biz1, biz2] = demoStore.listBusinesses();

    // Seed check: cross-module ledger includes multiple document/financial types
    const allBiz1 = demoStore.getBusinessReport(biz1.id);
    const typesPresent = new Set(allBiz1.report.transactions.rows.map((r) => r.transactionType));
    expect(typesPresent.has('invoice')).toBe(true);
    expect(typesPresent.has('quotation')).toBe(true);
    expect(typesPresent.has('purchase_bill')).toBe(true);
    expect(typesPresent.has('expense')).toBe(true);
    expect(typesPresent.has('project_cost')).toBe(true);

    // Filter by transactionType = 'expense' and minAmount
    const expOnly = demoStore.getBusinessReport(biz1.id, {
      transactionType: 'expense',
      minAmount: '1',
    });
    expect(expOnly.report.transactions.rows.length).toBeGreaterThan(0);
    expect(expOnly.report.transactions.rows.every((r) => r.transactionType === 'expense')).toBe(true);

    // Filter by projectId keeps only invoices/expenses/costs linked to that project
    const prj1 = demoStore.queryProjects(biz1.id).items[0];
    const projTx = demoStore.getBusinessReport(biz1.id, { projectId: prj1.id });
    expect(projTx.report.transactions.rows.length).toBeGreaterThan(0);
    expect(projTx.report.transactions.rows.every((r) => r.projectId === prj1.id)).toBe(true);

    // Saved Filter Presets on 'reports' + tenant isolation
    const saved = demoStore.saveFilterPreset(biz1.id, 'reports', 'Q4 Open Receivables', {
      tab: 'receivables',
      dateFrom: '2026-10-01',
      dateTo: '2026-12-31',
      outstandingOnly: true,
    });
    expect(demoStore.listSavedFilters(biz1.id, 'reports').some((f) => f.id === saved.id)).toBe(true);
    expect(demoStore.listSavedFilters(biz2.id, 'reports').some((f) => f.id === saved.id)).toBe(false);

    // Biz2 cannot delete Biz1 saved filter
    demoStore.deleteSavedFilter(biz2.id, saved.id);
    expect(demoStore.listSavedFilters(biz1.id, 'reports').some((f) => f.id === saved.id)).toBe(true);

    demoStore.deleteSavedFilter(biz1.id, saved.id);
    expect(demoStore.listSavedFilters(biz1.id, 'reports').some((f) => f.id === saved.id)).toBe(false);
  });

  it('builds CSV and JSON exports matching active report filters cleanly (Acceptance #15)', () => {
    const biz1 = demoStore.listBusinesses()[0];
    const filters = {
      transactionType: 'invoice' as const,
      outstandingOnly: true,
    };
    const data = demoStore.getBusinessReport(biz1.id, filters);

    const txExport = buildReportTabExport({
      activeTab: 'transactions',
      businessName: biz1.name,
      baseCurrency: biz1.defaultCurrency,
      filters,
      report: data.report,
      projectSummaries: data.projectSummaries,
    });

    const csvText = buildCsvContent(txExport.headers, txExport.csvRows);
    const jsonText = buildJsonExportContent(txExport.jsonPayload);
    const parsedJson = JSON.parse(jsonText);

    expect(csvText.split('\n').length).toBe(data.report.transactions.rows.length + 1);
    expect(csvText).toContain('Sales Invoice');
    expect(parsedJson.reportTab).toBe('transactions');
    expect(parsedJson.filters).toEqual(filters);
    expect(parsedJson.rows.length).toBe(data.report.transactions.rows.length);

    const prodExport = buildReportTabExport({
      activeTab: 'top_products',
      businessName: biz1.name,
      baseCurrency: biz1.defaultCurrency,
      filters: {},
      report: data.report,
      projectSummaries: data.projectSummaries,
    });
    expect(prodExport.csvFileName).toMatch(/top-products-services\.csv$/);
    expect(prodExport.jsonFileName).toMatch(/top-products-services\.json$/);
    expect(prodExport.headers).toContain('Quantity Sold');
  });

  it('verifies Stage 5 migration security_invoker views, exclusive NUMERIC math, search indexes, and UI safety', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/011_stage5_search_and_reporting.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toMatch(/CREATE OR REPLACE VIEW public\.v_product_sales_lines\s+WITH\s*\(\s*security_invoker\s*=\s*true\s*\)/i);
    expect(sql).toMatch(/CREATE OR REPLACE VIEW public\.v_product_sales_summary\s+WITH\s*\(\s*security_invoker\s*=\s*true\s*\)/i);
    expect(sql).toMatch(/CREATE OR REPLACE VIEW public\.v_salesperson_performance\s+WITH\s*\(\s*security_invoker\s*=\s*true\s*\)/i);

    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);
    expect(sql).toContain('USING gin (document_number gin_trgm_ops)');
    expect(sql).toContain('idx_invoices_business_salesperson_date');
    expect(sql).toContain('idx_invoice_items_business_product_invoice');
    expect(sql).toContain('idx_payments_business_party_date');
    expect(sql).toContain('idx_expenses_business_cat_date');

    const reportsViewCode = fs.readFileSync(path.resolve(process.cwd(), 'src/views/ReportsView.tsx'), 'utf8');
    const appShellCode = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AppShell.tsx'), 'utf8');
    const exportCode = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/reportExport.ts'), 'utf8');

    for (const code of [reportsViewCode, appShellCode, exportCode]) {
      expect(code).not.toMatch(/window\.(alert|open|prompt|confirm)/);
      expect(code).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    }
  });
});
