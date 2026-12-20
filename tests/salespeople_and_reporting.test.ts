import zlib from 'zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderSalesDocumentPdf } from '../server/pdfRenderer';
import { demoStore, hydrateStageDefaults } from '../src/data/demoStore';
import { buildReportTabExport } from '../src/lib/reportExport';
import { MODULE_DEFINITIONS } from '../src/types/openbiz';

function extractPdfText(pdfBuf: Buffer): string {
  const raw = pdfBuf.toString('latin1');
  const parts: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(raw)) !== null) {
    try {
      const inf = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
      const tjArrRe = /\[(.*?)\]\s*TJ/g;
      let am: RegExpExecArray | null;
      while ((am = tjArrRe.exec(inf)) !== null) {
        const segRe = /<([0-9a-fA-F]+)>|\(([^()]*)\)/g;
        let sm: RegExpExecArray | null;
        let line = '';
        while ((sm = segRe.exec(am[1])) !== null) {
          line += sm[1] ? Buffer.from(sm[1], 'hex').toString('latin1') : sm[2];
        }
        if (line) parts.push(line);
      }
      const hexRe = /<([0-9a-fA-F]+)>\s*Tj/g;
      let hm: RegExpExecArray | null;
      while ((hm = hexRe.exec(inf)) !== null) {
        parts.push(Buffer.from(hm[1], 'hex').toString('latin1'));
      }
    } catch {
      // Skip non-flate streams
    }
  }
  return parts.join('\n');
}

describe('Salespeople Module Availability & Complete Individual Performance Reporting', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('enables Salespeople by default in Demo while preserving Live defaultEnabled=false, Tariq Mahmood, and explicit opt-outs', () => {
    // Generic / Live default remains false
    expect(MODULE_DEFINITIONS.find((m) => m.key === 'salespeople')?.defaultEnabled).toBe(false);

    // Seeded Demo business has Salespeople enabled & Tariq Mahmood present exactly once
    const biz1 = demoStore.listBusinesses()[0];
    const snap1 = demoStore.getWorkspaceSnapshot(biz1.id);
    expect(snap1.modules.find((m) => m.moduleKey === 'salespeople')?.isEnabled).toBe(true);
    const spList = demoStore.querySalespeople(biz1.id, { status: 'all', pageSize: 50 });
    expect(spList.items.filter((s) => s.name === 'Tariq Mahmood')).toHaveLength(1);

    // Newly created Demo workspace gets Salespeople enabled by default
    const created = demoStore.createBusiness({
      name: 'Nova Demo Interiors',
      businessType: 'services',
      countryCode: 'PK',
      timezone: 'Asia/Karachi',
      defaultCurrency: 'PKR',
      roundingMode: 'half_up',
    });
    const createdSnap = demoStore.getWorkspaceSnapshot(created.id);
    expect(createdSnap.modules.find((m) => m.moduleKey === 'salespeople')?.isEnabled).toBe(true);
    expect(createdSnap.modules.find((m) => m.moduleKey === 'employee_rbac')?.isEnabled).toBe(false);

    // Hydration preserves explicit opt-outs (timestamp and audit log) and upgrades untouched old defaults
    const raw = {
      businesses: [
        { id: 'b-old', name: 'Old Default', createdAt: '2026-12-01T00:00:00.000Z', defaultCurrency: 'PKR' },
        { id: 'b-opt-ts', name: 'Opt Out TS', createdAt: '2026-12-01T00:00:00.000Z', defaultCurrency: 'PKR' },
        { id: 'b-opt-audit', name: 'Opt Out Audit', createdAt: '2026-12-01T00:00:00.000Z', defaultCurrency: 'PKR' },
      ],
      settings: [],
      modules: [
        { id: 'si-old', businessId: 'b-old', moduleKey: 'sales_invoices', isEnabled: true, enabledAt: '2026-12-01T00:00:00.000Z', disabledAt: null },
        { id: 'sp-old', businessId: 'b-old', moduleKey: 'salespeople', isEnabled: false, enabledAt: null, disabledAt: null },
        { id: 'si-opt', businessId: 'b-opt-ts', moduleKey: 'sales_invoices', isEnabled: true, enabledAt: '2026-12-01T00:00:00.000Z', disabledAt: null },
        { id: 'sp-opt-ts', businessId: 'b-opt-ts', moduleKey: 'salespeople', isEnabled: false, enabledAt: '2026-12-01T00:00:00.000Z', disabledAt: '2026-12-05T00:00:00.000Z' },
        { id: 'si-aud', businessId: 'b-opt-audit', moduleKey: 'sales_invoices', isEnabled: true, enabledAt: '2026-12-01T00:00:00.000Z', disabledAt: null },
        { id: 'sp-opt-aud', businessId: 'b-opt-audit', moduleKey: 'salespeople', isEnabled: false, enabledAt: null, disabledAt: null },
      ],
      auditLogs: [
        {
          id: 'aud-1',
          businessId: 'b-opt-audit',
          actorLabel: 'Demo Owner',
          actorUserId: 'demo-owner-user',
          action: 'toggle_module',
          entityType: 'business_modules',
          entityId: 'sp-opt-aud',
          summary: 'Disabled module Salespeople (historical records preserved).',
          beforeJson: null,
          afterJson: null,
          createdAt: '2026-12-06T00:00:00.000Z',
        },
      ],
      templates: [],
    } as unknown as Parameters<typeof hydrateStageDefaults>[0];

    const hydrated = hydrateStageDefaults(raw);
    expect(hydrated.modules.find((m) => m.id === 'sp-old')?.isEnabled).toBe(true);
    expect(hydrated.modules.find((m) => m.id === 'sp-opt-ts')?.isEnabled).toBe(false);
    expect(hydrated.modules.find((m) => m.id === 'sp-opt-ts')?.disabledAt).toBe('2026-12-05T00:00:00.000Z');
    expect(hydrated.modules.find((m) => m.id === 'sp-opt-aud')?.isEnabled).toBe(false);
  });

  it('persists salesperson assignment through draft save/reopen/issue for BOTH Quotations and Invoices and hides it from customer PDFs', async () => {
    const biz1 = demoStore.listBusinesses()[0];
    const biz2 = demoStore.listBusinesses()[1];
    const sp1 = demoStore.querySalespeople(biz1.id, { status: 'active', pageSize: 10 }).items[0];
    const spForeign = demoStore.saveSalesperson(biz2.id, {
      name: 'Foreign Rep',
      email: 'foreign@biz2.example',
      phone: null,
      commissionRate: '3',
      isActive: true,
    });

    // Cross-tenant rejection on quotation
    expect(() =>
      demoStore.saveQuotationDraft(biz1.id, {
        partyId: null,
        recipientSnapshot: { displayName: 'Tenant Quote Client' },
        salespersonId: spForeign.id,
        issueDate: '2026-12-20',
        expiryDate: '2027-01-05',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            productId: null,
            itemType: 'service',
            description: 'Site Survey',
            quantity: '1',
            unitPrice: '1500',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      }),
    ).toThrow(/Salesperson not found in active business/i);

    // Quotation draft -> reopen -> edit -> issue
    const qtDraft = demoStore.saveQuotationDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: { displayName: 'Quotation Client' },
      salespersonId: sp1.id,
      issueDate: '2026-12-20',
      expiryDate: '2027-01-05',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: null,
          itemType: 'product',
          description: 'Acoustic Panels',
          quantity: '10',
          unitPrice: '800',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    expect(qtDraft.salespersonId).toBe(sp1.id);
    const qtReopened = demoStore.getQuotation(biz1.id, qtDraft.id);
    expect(qtReopened.salespersonId).toBe(sp1.id);
    const qtEdited = demoStore.saveQuotationDraft(
      biz1.id,
      {
        partyId: null,
        recipientSnapshot: { displayName: 'Quotation Client' },
        salespersonId: sp1.id,
        issueDate: '2026-12-20',
        expiryDate: '2027-01-05',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            productId: null,
            itemType: 'product',
            description: 'Acoustic Panels (Updated)',
            quantity: '12',
            unitPrice: '800',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      },
      qtDraft.id,
    );
    expect(qtEdited.salespersonId).toBe(sp1.id);
    const qtIssued = demoStore.issueQuotation(biz1.id, qtEdited.id);
    expect(qtIssued.salespersonId).toBe(sp1.id);

    // Invoice draft -> reopen -> issue
    const invDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: { displayName: 'Invoice Client' },
      salespersonId: sp1.id,
      issueDate: '2026-12-20',
      dueDate: '2027-01-05',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: null,
          itemType: 'product',
          description: 'Acoustic Panels',
          quantity: '5',
          unitPrice: '800',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    expect(invDraft.salespersonId).toBe(sp1.id);
    const invReopened = demoStore.getInvoice(biz1.id, invDraft.id);
    expect(invReopened.salespersonId).toBe(sp1.id);
    const invIssued = demoStore.issueInvoice(biz1.id, invDraft.id);
    expect(invIssued.salespersonId).toBe(sp1.id);

    // Verify customer-facing PDFs never expose salesperson name or ID
    const qtPdfText = extractPdfText(
      await renderSalesDocumentPdf(demoStore.buildPdfPayloadForDemo(biz1.id, 'quotation', qtIssued.id)),
    );
    expect(qtPdfText).not.toContain(sp1.name);
    expect(qtPdfText).not.toContain(sp1.id);

    const invPdfText = extractPdfText(
      await renderSalesDocumentPdf(demoStore.buildPdfPayloadForDemo(biz1.id, 'invoice', invIssued.id)),
    );
    expect(invPdfText).not.toContain(sp1.name);
    expect(invPdfText).not.toContain(sp1.id);
  });

  it('delivers complete individual salesperson reporting with product breakdown, date filters, quotation separation, reconciliation, and scoped export', () => {
    // Use fresh clean Demo business so seeded invoices do not interfere with exact math assertions
    const biz = demoStore.createBusiness({
      name: 'Precision Interiors Lab',
      businessType: 'services',
      countryCode: 'PK',
      timezone: 'Asia/Karachi',
      defaultCurrency: 'PKR',
      roundingMode: 'half_up',
    });

    const spA = demoStore.saveSalesperson(biz.id, {
      name: 'Tariq Rep A',
      email: 'tariq.a@precision.example',
      phone: null,
      commissionRate: '5',
      isActive: true,
    });
    const spB = demoStore.saveSalesperson(biz.id, {
      name: 'Sara Rep B',
      email: 'sara.b@precision.example',
      phone: null,
      commissionRate: '4',
      isActive: true,
    });

    const unitSqft = demoStore.getWorkspaceSnapshot(biz.id).units[0];
    const prodFloor = demoStore.saveProduct(biz.id, {
      itemType: 'product',
      sku: 'FLR-OAK',
      name: 'Wooden Flooring',
      description: 'Solid oak flooring',
      unitId: unitSqft.id,
      defaultPrice: '500',
      defaultCost: '300',
      defaultTaxRateId: null,
      isActive: true,
    });
    const prodBlinds = demoStore.saveProduct(biz.id, {
      itemType: 'product',
      sku: 'BLD-BLK',
      name: 'Window Blinds',
      description: 'Blackout blinds',
      unitId: unitSqft.id,
      defaultPrice: '1000',
      defaultCost: '600',
      defaultTaxRateId: null,
      isActive: true,
    });

    // Helper to issue an invoice quickly
    const issueInv = (args: {
      spId: string | null;
      date: string;
      lines: Array<{ productId: string; description: string; sku: string; qty: string; price: string; taxPct: string }>;
      paid?: string;
    }) => {
      const draft = demoStore.saveInvoiceDraft(biz.id, {
        partyId: null,
        recipientSnapshot: { displayName: 'Project Client' },
        salespersonId: args.spId,
        issueDate: args.date,
        dueDate: args.date,
        transactionCurrency: 'PKR',
        exchangeRate: '1',
        items: args.lines.map((l) => ({
          productId: l.productId,
          itemType: 'product',
          sku: l.sku,
          description: l.description,
          quantity: l.qty,
          unitSymbol: 'sqft',
          unitPrice: l.price,
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: l.taxPct,
        })),
      });
      return demoStore.issueInvoiceWithPayment(
        biz.id,
        draft.id,
        args.paid
          ? { mode: 'partial', amount: args.paid, paymentDate: args.date, paymentMethod: 'bank_transfer' }
          : { mode: 'none' },
      ).invoice;
    };

    // Salesperson A — Dec 2026:
    // Inv 1: Wooden Flooring (100 sqft @ 500 = 50,000 + 10% tax = 55,000), Window Blinds (10 @ 1000 = 10,000 + 0% tax = 10,000) => Ex-tax 60,000, Tax 5,000, Gross 65,000, Paid 40,000
    issueInv({
      spId: spA.id,
      date: '2026-12-05',
      lines: [
        { productId: prodFloor.id, description: 'Wooden Flooring', sku: 'FLR-OAK', qty: '100', price: '500', taxPct: '10' },
        { productId: prodBlinds.id, description: 'Window Blinds', sku: 'BLD-BLK', qty: '10', price: '1000', taxPct: '0' },
      ],
      paid: '40000',
    });
    // Inv 2: Wooden Flooring (50 sqft @ 500 = 25,000 + 10% tax = 27,500) => Unpaid
    issueInv({
      spId: spA.id,
      date: '2026-12-20',
      lines: [
        { productId: prodFloor.id, description: 'Wooden Flooring', sku: 'FLR-OAK', qty: '50', price: '500', taxPct: '10' },
      ],
    });
    // Salesperson A — Nov 2026 (outside Dec filter, inside 2026 filter)
    issueInv({
      spId: spA.id,
      date: '2026-11-15',
      lines: [
        { productId: prodBlinds.id, description: 'Window Blinds', sku: 'BLD-BLK', qty: '5', price: '1000', taxPct: '0' },
      ],
    });
    // Salesperson A — Draft & Cancelled in Dec 2026 (must NOT count in realized sales)
    demoStore.saveInvoiceDraft(biz.id, {
      partyId: null,
      recipientSnapshot: { displayName: 'Draft Only' },
      salespersonId: spA.id,
      issueDate: '2026-12-22',
      dueDate: '2026-12-22',
      transactionCurrency: 'PKR',
      exchangeRate: '1',
      items: [
        { productId: prodFloor.id, itemType: 'product', description: 'Wooden Flooring', quantity: '999', unitPrice: '500', discountType: 'none', discountValue: '0', taxType: 'exclusive', taxRatePercent: '0' },
      ],
    });
    const toCancel = issueInv({
      spId: spA.id,
      date: '2026-12-12',
      lines: [
        { productId: prodBlinds.id, description: 'Window Blinds', sku: 'BLD-BLK', qty: '500', price: '1000', taxPct: '0' },
      ],
    });
    demoStore.cancelInvoice(biz.id, toCancel.id, 'Customer cancelled order');

    // Salesperson A — Issued Quotation in Dec 2026 (separate non-sale activity)
    const qtA = demoStore.saveQuotationDraft(biz.id, {
      partyId: null,
      recipientSnapshot: { displayName: 'Pending Quote' },
      salespersonId: spA.id,
      issueDate: '2026-12-10',
      expiryDate: '2026-12-30',
      transactionCurrency: 'PKR',
      exchangeRate: '1',
      items: [
        { productId: prodBlinds.id, itemType: 'product', description: 'Window Blinds', quantity: '20', unitPrice: '1000', discountType: 'none', discountValue: '0', taxType: 'exclusive', taxRatePercent: '0' },
      ],
    });
    demoStore.issueQuotation(biz.id, qtA.id);

    // Salesperson B — Dec 2026 (must be excluded when Salesperson A is selected)
    issueInv({
      spId: spB.id,
      date: '2026-12-18',
      lines: [
        { productId: prodFloor.id, description: 'Wooden Flooring', sku: 'FLR-OAK', qty: '200', price: '500', taxPct: '0' },
      ],
    });

    // Unassigned — Dec 2026 (must be excluded from individual A report, visible in aggregate reconciliation)
    issueInv({
      spId: null,
      date: '2026-12-19',
      lines: [
        { productId: prodBlinds.id, description: 'Window Blinds', sku: 'BLD-BLK', qty: '3', price: '1000', taxPct: '0' },
      ],
    });

    // --- Check Salesperson A, December 2026 ---
    const decFilters = { salespersonId: spA.id, dateFrom: '2026-12-01', dateTo: '2026-12-31' };
    const decReport = demoStore.getBusinessReport(biz.id, decFilters);
    const decSp = decReport.report.salespeople;
    expect(decSp.selectedSalespersonId).toBe(spA.id);
    expect(decSp.rows).toHaveLength(1);
    const rowA = decSp.rows[0];
    expect(rowA.invoiceCount).toBe(2);
    expect(rowA.revenueExTaxBase).toBe('85000.00');
    expect(rowA.taxTotalBase).toBe('7500.00');
    expect(rowA.grossInvoicedBase).toBe('92500.00');
    expect(rowA.collectedBase).toBe('40000.00');
    expect(rowA.outstandingBase).toBe('52500.00');
    expect(rowA.estimatedCommissionBase).toBe('4250.00'); // 5% of 85,000
    expect(rowA.distinctProductsCount).toBe(2);
    expect(rowA.totalUnitsSold).toBe('160'); // 100 + 10 + 50
    expect(rowA.quotationCount).toBe(1);
    expect(rowA.quotedValueBase).toBe('20000.00'); // separate from realized sales

    // Product-by-product checks (invoiceCount vs quantitySold)
    const floorRow = decSp.productRows.find((p) => p.productId === prodFloor.id)!;
    const blindsRow = decSp.productRows.find((p) => p.productId === prodBlinds.id)!;
    expect(floorRow.invoiceCount).toBe(2);
    expect(floorRow.quantitySold).toBe('150'); // 100 + 50
    expect(floorRow.exTaxBase).toBe('75000.00');
    expect(floorRow.taxBase).toBe('7500.00');
    expect(floorRow.grossBase).toBe('82500.00');
    expect(blindsRow.invoiceCount).toBe(1);
    expect(blindsRow.quantitySold).toBe('10');
    expect(blindsRow.exTaxBase).toBe('10000.00');
    expect(blindsRow.taxBase).toBe('0.00');
    expect(blindsRow.grossBase).toBe('10000.00');

    // Reconcile product sums against salesperson financial totals
    const prodExTaxSum = decSp.productRows.reduce((acc, p) => acc + Number(p.exTaxBase), 0);
    const prodTaxSum = decSp.productRows.reduce((acc, p) => acc + Number(p.taxBase), 0);
    const prodGrossSum = decSp.productRows.reduce((acc, p) => acc + Number(p.grossBase), 0);
    expect(prodExTaxSum).toBe(85000);
    expect(prodTaxSum).toBe(7500);
    expect(prodGrossSum).toBe(92500);
    expect(decSp.unassignedInvoicesCount).toBe(0);

    // Export respects individual salesperson & date filters
    const decExport = buildReportTabExport({
      activeTab: 'salespeople',
      businessName: biz.name,
      baseCurrency: 'PKR',
      filters: decFilters,
      report: decReport.report,
      projectSummaries: decReport.projectSummaries,
    });
    expect(decExport.headers).toContain('Product / Service');
    expect(decExport.csvRows).toHaveLength(2);
    expect(decExport.csvRows.every((r) => r[0] === spA.name)).toBe(true);
    expect(decExport.jsonPayload.summary).toMatchObject({
      salespersonId: spA.id,
      issuedInvoicesCount: 2,
      revenueExTaxBase: '85000.00',
      quotationCount: 1,
      quotedValueBase: '20000.00',
    });

    // --- Check Salesperson A, Full Year 2026 (includes Nov + Dec, excludes B & unassigned) ---
    const yrReport = demoStore.getBusinessReport(biz.id, {
      salespersonId: spA.id,
      dateFrom: '2026-01-01',
      dateTo: '2026-12-31',
    });
    const yrRowA = yrReport.report.salespeople.rows[0];
    expect(yrRowA.invoiceCount).toBe(3);
    expect(yrRowA.revenueExTaxBase).toBe('90000.00'); // 85k + 5k Nov
    expect(yrReport.report.salespeople.productRows.find((p) => p.productId === prodBlinds.id)?.invoiceCount).toBe(2);
    expect(yrReport.report.salespeople.productRows.find((p) => p.productId === prodBlinds.id)?.quantitySold).toBe('15');

    // --- Check Aggregate View (All Salespeople, Dec 2026) keeps unassigned reconciliation ---
    const aggReport = demoStore.getBusinessReport(biz.id, {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    });
    expect(aggReport.report.salespeople.selectedSalespersonId).toBeNull();
    expect(aggReport.report.salespeople.rows).toHaveLength(2);
    expect(aggReport.report.salespeople.attributedInvoicesCount).toBe(3); // 2 A + 1 B
    expect(aggReport.report.salespeople.unassignedInvoicesCount).toBe(1);
    expect(aggReport.report.salespeople.unassignedRevenueExTaxBase).toBe('3000.00');
  });
});
