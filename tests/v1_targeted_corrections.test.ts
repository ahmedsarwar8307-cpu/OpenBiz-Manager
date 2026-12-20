import zlib from 'zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderSalesDocumentPdf, type PdfRenderPayload } from '../server/pdfRenderer';
import { demoStore } from '../src/data/demoStore';
import { buildReportTabExport } from '../src/lib/reportExport';

function countPdfPages(pdfBuf: Buffer): number {
  const raw = pdfBuf.toString('latin1');
  const matches = raw.match(/\/Type\s*\/Page(?!s)\b/g);
  return matches ? matches.length : 0;
}

function extractPdfText(pdfBuf: Buffer): string {
  const raw = pdfBuf.toString('latin1');
  const parts: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(raw)) !== null) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
      const hexRe = /<([0-9a-fA-F]+)>\s*Tj/g;
      let hm: RegExpExecArray | null;
      while ((hm = hexRe.exec(inflated)) !== null) {
        parts.push(Buffer.from(hm[1], 'hex').toString('latin1'));
      }
      const litRe = /\(([^()]*)\)\s*Tj/g;
      let lm: RegExpExecArray | null;
      while ((lm = litRe.exec(inflated)) !== null) {
        parts.push(lm[1]);
      }
      const tjArrRe = /\[(.*?)\]\s*TJ/g;
      let am: RegExpExecArray | null;
      while ((am = tjArrRe.exec(inflated)) !== null) {
        const inner = am[1];
        const segRe = /<([0-9a-fA-F]+)>|\(([^()]*)\)/g;
        let sm: RegExpExecArray | null;
        let line = '';
        while ((sm = segRe.exec(inner)) !== null) {
          line += sm[1] ? Buffer.from(sm[1], 'hex').toString('latin1') : sm[2];
        }
        if (line) parts.push(line);
      }
    } catch {
      // Skip non-flate streams
    }
  }
  return parts.join('\n');
}

function makePdfPayload(overrides: Partial<PdfRenderPayload> = {}): PdfRenderPayload {
  return {
    documentType: 'invoice',
    documentNumber: 'INV-2026-0901',
    statusLabel: 'issued',
    issueDate: '2026-12-20',
    secondaryDateLabel: 'Due Date',
    secondaryDate: '2027-01-04',
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1',
    decimalPlaces: 2,
    roundingMode: 'half_up',
    subtotal: '10000.00',
    discountTotal: '0.00',
    taxableAmount: '10000.00',
    taxTotal: '0.00',
    grandTotal: '10000.00',
    baseGrandTotal: '10000.00',
    notes: null,
    terms: 'Net 15 days. Goods remain property of seller until paid.',
    template: {
      layoutKey: 'classic_ledger',
      showLogo: false,
      showLetterhead: false,
      showStamp: false,
      showSignature: false,
      headerConfig: { showCountry: false, showContact: true, showTaxId: true },
      footerConfig: { showPageNumbers: true },
    },
    business: {
      name: 'Steiner Design Interior',
      legalName: null,
      email: 'sales@steiner.example',
      phone: '+92-300-0000000',
      website: null,
      taxRegistrationNo: null,
      addressLine1: '12 Design Avenue',
      city: 'Lahore',
      postalCode: '54000',
      countryCode: 'PK',
    },
    party: {
      displayName: 'Mr. Touqeer',
      legalName: null,
      email: null,
      phone: '+92-321-5550199',
      taxId: null,
      billingAddress: 'Block C, Model Town, Lahore',
      isOneTimeRecipient: true,
    },
    items: [
      {
        description: 'Window Blinds\nLiving Room: 120 x 180 cm\nBedroom: 90 x 150 cm',
        sku: null,
        quantity: '2',
        unitSymbol: 'sets',
        unitPrice: '5000.00',
        discountAmount: '0.00',
        taxRatePercent: '0',
        lineSubtotal: '10000.00',
        lineTaxAmount: '0.00',
        lineTotal: '10000.00',
      },
    ],
    taxLines: [],
    ...overrides,
  };
}

describe('Version 1 Targeted Corrections', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('1. Bill To / Prepared For omits One-Time labels on invoices and quotations', async () => {
    const invPdf = await renderSalesDocumentPdf(makePdfPayload());
    const invText = extractPdfText(invPdf);
    expect(invText).toContain('BILL TO');
    expect(invText).toContain('Mr. Touqeer');
    expect(invText).not.toMatch(/one[-\s]*time/i);

    const quotePdf = await renderSalesDocumentPdf(
      makePdfPayload({
        documentType: 'quotation',
        documentNumber: 'QUO-2026-0101',
        secondaryDateLabel: 'Valid Until',
      }),
    );
    const quoteText = extractPdfText(quotePdf);
    expect(quoteText).toContain('PREPARED FOR');
    expect(quoteText).toContain('Mr. Touqeer');
    expect(quoteText).not.toMatch(/one[-\s]*time/i);

    const savedCustPdf = await renderSalesDocumentPdf(
      makePdfPayload({
        party: {
          displayName: 'Alpha Architects',
          legalName: 'Alpha Architects (Pvt) Ltd',
          email: 'ap@alpha.example',
          phone: null,
          taxId: 'NTN-9988',
          billingAddress: 'Gulberg III, Lahore',
          isOneTimeRecipient: false,
        },
      }),
    );
    const savedText = extractPdfText(savedCustPdf);
    expect(savedText).toContain('BILL TO');
    expect(savedText).toContain('Alpha Architects');
    expect(savedText).not.toMatch(/saved\s*customer|one[-\s]*time/i);
  });

  it('2. Paid, partial, and unpaid invoices never inject automatic settled-terms sentence and hide empty terms', async () => {
    const paidPdf = await renderSalesDocumentPdf(
      makePdfPayload({
        terms: 'Payment due within 15 days of invoice date.',
        paymentSummary: {
          finalPayable: '10000.00',
          netAmountPaid: '10000.00',
          creditApplied: '0.00',
          balanceDue: '0.00',
          paymentStatus: 'paid',
          receipts: [
            {
              paymentNumber: 'RCP-2026-9901',
              paymentDate: '2026-12-20',
              paymentMethod: 'bank_transfer',
              allocatedAmount: '10000.00',
              netAllocatedAmount: '10000.00',
            },
          ],
        },
      }),
    );
    const paidText = extractPdfText(paidPdf);
    expect(paidText).toContain('PAYMENT STATUS: PAID');
    expect(paidText).toContain('Paid in full');
    expect(paidText).toContain('Payment due within 15 days of invoice date.');
    expect(paidText).not.toContain('Original contractual terms preserved below');
    expect(paidText).not.toContain('This invoice has been paid in full');

    const emptyTermsPdf = await renderSalesDocumentPdf(
      makePdfPayload({
        terms: '   ',
        paymentSummary: {
          finalPayable: '10000.00',
          netAmountPaid: '10000.00',
          creditApplied: '0.00',
          balanceDue: '0.00',
          paymentStatus: 'paid',
          receipts: [],
        },
      }),
    );
    const emptyTermsText = extractPdfText(emptyTermsPdf);
    expect(emptyTermsText).not.toContain('Terms & Conditions');
    expect(emptyTermsText).not.toContain('Original contractual terms preserved below');

    const partialPdf = await renderSalesDocumentPdf(
      makePdfPayload({
        terms: 'Balance due Net 30.',
        paymentSummary: {
          finalPayable: '10000.00',
          netAmountPaid: '4000.00',
          creditApplied: '0.00',
          balanceDue: '6000.00',
          paymentStatus: 'partially_paid',
          receipts: [],
        },
      }),
    );
    const partialText = extractPdfText(partialPdf);
    expect(partialText).toContain('Balance due Net 30.');
    expect(partialText).not.toContain('Original contractual terms preserved below');
  });

  it('3. Salesperson assignment persists, enforces tenant isolation, reconciles unassigned invoices, and stays internal-only', async () => {
    const businesses = demoStore.listBusinesses();
    const biz1 = businesses[0];
    const biz2 = businesses[1];
    demoStore.setModuleEnabled(biz1.id, 'salespeople', true);
    demoStore.setModuleEnabled(biz2.id, 'salespeople', true);

    const spBiz1 = demoStore.saveSalesperson(biz1.id, {
      name: 'Nadia Confidential Rep',
      email: 'nadia@biz1.example',
      phone: null,
      commissionRate: '5',
      isActive: true,
    });
    const spBiz2 = demoStore.saveSalesperson(biz2.id, {
      name: 'Foreign Biz2 Rep',
      email: 'foreign@biz2.example',
      phone: null,
      commissionRate: '8',
      isActive: true,
    });

    // Cross-tenant salesperson assignment must be rejected
    expect(() =>
      demoStore.saveInvoiceDraft(biz1.id, {
        partyId: null,
        recipientSnapshot: { displayName: 'Tenant Test Client' },
        salespersonId: spBiz2.id,
        issueDate: '2026-12-20',
        dueDate: '2027-01-04',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            productId: null,
            itemType: 'service',
            description: 'Interior Consultation',
            quantity: '1',
            unitPrice: '1000',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      }),
    ).toThrow(/Salesperson not found in active business/i);

    // Assigned draft -> save -> reopen -> edit -> issue
    const draftAssigned = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: { displayName: 'Attributed Client' },
      salespersonId: spBiz1.id,
      issueDate: '2026-12-20',
      dueDate: '2027-01-04',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: null,
          itemType: 'product',
          description: 'Custom Curtains',
          quantity: '1',
          unitPrice: '5000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    expect(draftAssigned.salespersonId).toBe(spBiz1.id);

    // Archive salesperson and verify unchanged existing draft keeps assignment while edited description saves
    demoStore.deleteSalesperson(biz1.id, spBiz1.id);
    const updatedDraft = demoStore.saveInvoiceDraft(
      biz1.id,
      {
        partyId: null,
        recipientSnapshot: { displayName: 'Attributed Client' },
        salespersonId: spBiz1.id,
        issueDate: '2026-12-20',
        dueDate: '2027-01-04',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            productId: null,
            itemType: 'product',
            description: 'Custom Curtains\nSheer lining included',
            quantity: '1',
            unitPrice: '5000',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      },
      draftAssigned.id,
    );
    expect(updatedDraft.salespersonId).toBe(spBiz1.id);

    const issuedAssigned = demoStore.issueInvoice(biz1.id, updatedDraft.id);
    expect(issuedAssigned.salespersonId).toBe(spBiz1.id);

    // Unassigned invoice preserved as unassigned (never auto-attributed)
    const draftUnassigned = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: { displayName: 'Walk-in Client' },
      salespersonId: null,
      issueDate: '2026-12-20',
      dueDate: '2027-01-04',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: null,
          itemType: 'service',
          description: 'Quick Repair',
          quantity: '1',
          unitPrice: '2000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const issuedUnassigned = demoStore.issueInvoice(biz1.id, draftUnassigned.id);
    expect(issuedUnassigned.salespersonId).toBeNull();

    // PDF never exposes salesperson name or ID
    const pdfPayload = demoStore.buildPdfPayloadForDemo(biz1.id, 'invoice', issuedAssigned.id);
    const pdfBuf = await renderSalesDocumentPdf(pdfPayload);
    const pdfText = extractPdfText(pdfBuf);
    expect(pdfText).not.toContain('Nadia Confidential Rep');
    expect(pdfText).not.toContain(spBiz1.id);
    expect(pdfText).not.toMatch(/One-Time/i);

    // Reports reconcile attributed + unassigned === total issued without double-counting
    const reportResult = demoStore.getBusinessReport(biz1.id, {});
    const { sales, salespeople } = reportResult.report;
    expect(salespeople.attributedInvoicesCount + salespeople.unassignedInvoicesCount).toBe(sales.issuedCount);
    expect(salespeople.unassignedInvoicesCount).toBeGreaterThanOrEqual(1);

    const exported = buildReportTabExport({
      activeTab: 'salespeople',
      businessName: biz1.name,
      baseCurrency: biz1.defaultCurrency,
      filters: {},
      report: reportResult.report,
      projectSummaries: reportResult.projectSummaries,
    });
    expect(exported.jsonPayload.summary).toMatchObject({
      unassignedInvoicesCount: salespeople.unassignedInvoicesCount,
      unassignedRevenueExTaxBase: salespeople.unassignedRevenueExTaxBase,
    });
  });

  it('4. Multiline descriptions preserve line breaks, totals, and paginate ultra-tall single items across pages without clipping', async () => {
    const biz1 = demoStore.listBusinesses()[0];
    const multilineDesc =
      'Window Blinds\nLiving Room: 120 x 180 cm (Ivory)\nMaster Bedroom: 150 x 210 cm (Blackout)\nStudy: 90 x 140 cm';

    const saved = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: { displayName: 'Line Break Client' },
      issueDate: '2026-12-20',
      dueDate: '2027-01-04',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: null,
          itemType: 'product',
          description: multilineDesc,
          quantity: '3',
          unitPrice: '1000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    expect(saved.items).toHaveLength(1);
    expect(saved.items[0].description).toBe(multilineDesc);
    expect(saved.subtotal).toBe('3000.00');
    expect(saved.grandTotal).toBe('3000.00');

    const issued = demoStore.issueInvoice(biz1.id, saved.id);
    const standardPayload = demoStore.buildPdfPayloadForDemo(biz1.id, 'invoice', issued.id);
    const standardPdf = await renderSalesDocumentPdf(standardPayload);
    expect(countPdfPages(standardPdf)).toBe(1);
    const standardText = extractPdfText(standardPdf);
    expect(standardText).toContain('Window Blinds');
    expect(standardText).toContain('Living Room: 120 x 180 cm (Ivory)');
    expect(standardText).toContain('Master Bedroom: 150 x 210 cm (Blackout)');
    expect(standardText).toContain('Study: 90 x 140 cm');

    // Ultra-tall single line item spanning multiple A4 pages
    const tallLines = Array.from({ length: 120 }, (_, i) =>
      `Spec Line ${String(i + 1).padStart(3, '0')}: Custom motorized roller blind panel with anodized track and fabric guard`,
    );
    const tallPdf = await renderSalesDocumentPdf(
      makePdfPayload({
        items: [
          {
            description: tallLines.join('\n'),
            sku: 'BLIND-BULK-01',
            quantity: '1',
            unitSymbol: 'lot',
            unitPrice: '10000.00',
            discountAmount: '0.00',
            taxRatePercent: '0',
            lineSubtotal: '10000.00',
            lineTaxAmount: '0.00',
            lineTotal: '10000.00',
          },
        ],
      }),
    );

    const pages = countPdfPages(tallPdf);
    expect(pages).toBeGreaterThanOrEqual(2);
    const tallText = extractPdfText(tallPdf);
    expect(tallText).toContain('Spec Line 001:');
    expect(tallText).toContain('Spec Line 060:');
    expect(tallText).toContain('Spec Line 120:');
    expect(tallText).toContain('SKU: BLIND-BULK-01');
    expect(tallText).toContain(`Page 1 of ${pages}`);
    expect(tallText).toContain(`Page ${pages} of ${pages}`);
  });
});
