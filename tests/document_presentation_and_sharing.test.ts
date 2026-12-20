import zlib from 'zlib';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { renderSalesDocumentPdf, type PdfRenderPayload } from '../server/pdfRenderer';
import {
  buildSharePdfFileName,
  buildWhatsAppHref,
  resolveDiscountPresentation,
  resolvePaymentPresentation,
  resolveTaxPresentation,
  termsContainPaymentDueLanguage,
} from '../src/lib/documentPresentation';
import { shareDocumentPdfFile } from '../src/lib/pdfDownload';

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
      // Skip non-flate streams (e.g., images)
    }
  }
  return parts.join('\n');
}

function makeBasePayload(overrides: Partial<PdfRenderPayload> = {}): PdfRenderPayload {
  return {
    documentType: 'invoice',
    documentNumber: 'INV-2026-0001',
    statusLabel: 'issued',
    issueDate: '2026-12-17',
    secondaryDateLabel: 'Due Date',
    secondaryDate: '2026-12-31',
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1',
    decimalPlaces: 2,
    roundingMode: 'half_up',
    subtotal: '10000.00',
    discountTotal: '0.00',
    taxableAmount: '10000.00',
    additionalTaxTotal: '0.00',
    grossTotal: '10000.00',
    withholdingTotal: '0.00',
    taxTotal: '0.00',
    grandTotal: '10000.00',
    baseGrandTotal: '10000.00',
    notes: null,
    terms: null,
    template: {
      layoutKey: 'classic_ledger',
      showLogo: false,
      showLetterhead: false,
      showStamp: false,
      showSignature: false,
      headerConfig: {
        showTaxId: true,
        showContact: true,
        showCountry: true,
      },
      footerConfig: {
        footerText: 'Thank you for your business.',
        showPageNumbers: true,
      },
      marginTopMm: 14,
      marginRightMm: 14,
      marginBottomMm: 14,
      marginLeftMm: 14,
    },
    business: {
      name: 'Acme Studio',
      legalName: 'Acme Studio Pvt Ltd',
      email: 'billing@acme.example',
      phone: '+92-300-0000000',
      website: 'https://acme.example',
      taxRegistrationNo: 'NTN-1234567',
      addressLine1: '100 Clifton Block 4',
      city: 'Karachi',
      postalCode: '75500',
      countryCode: 'PK',
    },
    party: {
      displayName: 'Northwind Client',
      legalName: null,
      email: 'ap@northwind.example',
      phone: '+92-321-5550199',
      taxId: null,
      billingAddress: '200 Shahrah-e-Faisal, Karachi',
    },
    items: [
      {
        description: 'Interior Design Consultation',
        sku: null,
        quantity: '1',
        unitSymbol: null,
        unitPrice: '10000.00',
        discountType: 'none',
        discountValue: '0',
        discountAmount: '0.00',
        taxRateName: 'No Tax',
        taxRatePercent: '0',
        taxes: [],
        lineSubtotal: '10000.00',
        lineTaxAmount: '0.00',
        lineTotal: '10000.00',
      },
    ],
    taxLines: [],
    ...overrides,
  };
}

describe('Invoice & Quotation Presentation, Conditional Sections & PDF Pagination', () => {
  it('produces exactly 1 PDF page (no blank trailing pages!) for a 1-page invoice with footer and page numbers', async () => {
    const pdf = await renderSalesDocumentPdf(makeBasePayload());
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(countPdfPages(pdf)).toBe(1);
    const text = extractPdfText(pdf);
    expect(text).toContain('Page 1 of 1');
    expect(text).toContain('Thank you for your business.');
  });

  it('hides Tax column, Taxable Amount, No Tax (0%), and Discount rows when no tax or discount is applied', async () => {
    const payload = makeBasePayload();
    const taxPres = resolveTaxPresentation(payload.items, payload.taxLines, payload.taxTotal, payload.withholdingTotal);
    const discPres = resolveDiscountPresentation(payload.items, payload.discountTotal);
    expect(taxPres.showTaxColumn).toBe(false);
    expect(taxPres.showTaxSummary).toBe(false);
    expect(taxPres.showTaxableAmount).toBe(false);
    expect(discPres.hasDiscount).toBe(false);
    expect(discPres.showDiscountColumn).toBe(false);

    const text = extractPdfText(await renderSalesDocumentPdf(payload));
    expect(text).not.toContain('Taxable Amount');
    expect(text).not.toContain('No Tax');
    expect(text).not.toContain('Discount');
    expect(text).not.toContain('Withholding');
    expect(text).not.toContain('Total Additional Taxes');
    expect(text).toContain('Subtotal');
    expect(text).toContain('Final Amount Payable');
  });

  it('shows tax column and tax summary when tax is applied (including multi-tax + withholding)', async () => {
    const payload = makeBasePayload({
      subtotal: '100000.00',
      taxableAmount: '100000.00',
      additionalTaxTotal: '20000.00',
      grossTotal: '120000.00',
      withholdingTotal: '5000.00',
      taxTotal: '15000.00',
      grandTotal: '115000.00',
      baseGrandTotal: '115000.00',
      items: [
        {
          description: 'Turnkey Fit-Out',
          sku: 'FIT-01',
          quantity: '1',
          unitSymbol: 'job',
          unitPrice: '100000.00',
          discountType: 'none',
          discountValue: '0',
          discountAmount: '0.00',
          taxRateName: 'GST 18%',
          taxRatePercent: '18',
          taxes: [
            { taxName: 'GST', taxCategory: 'additional', taxType: 'exclusive', ratePercent: '18', isWithholding: false, taxAmount: '18000.00' },
            { taxName: 'City Cess', taxCategory: 'additional', taxType: 'exclusive', ratePercent: '2', isWithholding: false, taxAmount: '2000.00' },
            { taxName: 'WHT', taxCategory: 'withholding', taxType: 'withholding', ratePercent: '5', isWithholding: true, taxAmount: '-5000.00' },
          ],
          lineSubtotal: '100000.00',
          lineTaxAmount: '15000.00',
          lineTotal: '115000.00',
        },
      ],
      taxLines: [
        { taxName: 'GST', taxCategory: 'additional', taxType: 'exclusive', ratePercent: '18', isWithholding: false, taxableAmount: '100000.00', taxAmount: '18000.00' },
        { taxName: 'City Cess', taxCategory: 'additional', taxType: 'exclusive', ratePercent: '2', isWithholding: false, taxableAmount: '100000.00', taxAmount: '2000.00' },
        { taxName: 'WHT', taxCategory: 'withholding', taxType: 'withholding', ratePercent: '5', isWithholding: true, taxableAmount: '100000.00', taxAmount: '-5000.00' },
      ],
    });
    const pdf = await renderSalesDocumentPdf(payload);
    expect(countPdfPages(pdf)).toBe(1);
    const text = extractPdfText(pdf);
    expect(text).toContain('Taxable Amount');
    expect(text).toContain('GST (18%)');
    expect(text).toContain('City Cess (2%)');
    expect(text).toContain('Total Additional Taxes');
    expect(text).toContain('Gross Amount');
    expect(text).toContain('Withholding Deductions');
    expect(text).toContain('115,000.00');
  });

  it('preserves legitimate Zero-Rated tax treatment while omitting placeholder No Tax', async () => {
    const payload = makeBasePayload({
      items: [
        {
          description: 'Export Consulting Service',
          sku: null,
          quantity: '1',
          unitSymbol: null,
          unitPrice: '10000.00',
          discountAmount: '0.00',
          taxRateName: 'Export Zero-Rated',
          taxRatePercent: '0',
          taxes: [
            { taxName: 'Export Sales Tax', taxCategory: 'zero_rated', taxType: 'exclusive', ratePercent: '0', isWithholding: false, taxAmount: '0.00' },
          ],
          lineSubtotal: '10000.00',
          lineTaxAmount: '0.00',
          lineTotal: '10000.00',
        },
      ],
      taxLines: [
        { taxName: 'Export Sales Tax', taxCategory: 'zero_rated', taxType: 'exclusive', ratePercent: '0', isWithholding: false, taxableAmount: '10000.00', taxAmount: '0.00' },
        { taxName: 'No Tax', taxType: 'exclusive', ratePercent: '0', isWithholding: false, taxableAmount: '0.00', taxAmount: '0.00' },
      ],
    });

    const text = extractPdfText(await renderSalesDocumentPdf(payload));
    expect(text).toContain('Export Sales Tax (0% Zero-Rated)');
    expect(text).not.toContain('No Tax');
  });

  it('displays discount percentage and amount when a discount is applied', async () => {
    const payload = makeBasePayload({
      subtotal: '10000.00',
      discountTotal: '1000.00',
      taxableAmount: '9000.00',
      grandTotal: '9000.00',
      baseGrandTotal: '9000.00',
      items: [
        {
          description: 'Lighting Package',
          sku: null,
          quantity: '1',
          unitSymbol: null,
          unitPrice: '10000.00',
          discountType: 'percent',
          discountValue: '10',
          discountAmount: '1000.00',
          taxRateName: 'No Tax',
          taxRatePercent: '0',
          taxes: [],
          lineSubtotal: '9000.00',
          lineTaxAmount: '0.00',
          lineTotal: '9000.00',
        },
      ],
    });

    const text = extractPdfText(await renderSalesDocumentPdf(payload));
    expect(text).toContain('Discount (10%)');
    expect(text).toContain('-PKR 1,000.00');
    expect(text).not.toContain('Taxable Amount');
    expect(text).toContain('9,000.00');
  });

  it('handles Fully Paid invoice cleanly (no Advance row, no zero Outstanding Balance Due, keeps receipts and settled terms note)', async () => {
    const payload = makeBasePayload({
      terms: 'Payment due within 15 days of invoice date.',
      paymentSummary: {
        finalPayable: '10000.00',
        netAmountPaid: '10000.00',
        creditApplied: '0.00',
        balanceDue: '0.00',
        paymentStatus: 'paid',
        receipts: [
          {
            paymentNumber: 'RCP-2026-0001',
            paymentDate: '2026-12-18',
            paymentMethod: 'bank_transfer',
            referenceNo: 'TXN-901',
            allocatedAmount: '10000.00',
            netAllocatedAmount: '10000.00',
          },
        ],
      },
    });

    const pres = resolvePaymentPresentation(payload.paymentSummary!);
    expect(pres.mode).toBe('paid');
    expect(pres.showPaidToDateRow).toBe(false);
    expect(pres.showBalanceDueRow).toBe(false);
    expect(termsContainPaymentDueLanguage(payload.terms)).toBe(true);

    const pdf = await renderSalesDocumentPdf(payload);
    expect(countPdfPages(pdf)).toBe(1);
    const text = extractPdfText(pdf);
    expect(text).toContain('PAYMENT STATUS: PAID');
    expect(text).toContain('Paid in full');
    expect(text).toContain('RCP-2026-0001');
    expect(text).toContain('Original contractual terms preserved below');
    expect(text).toContain('Payment due within 15 days of invoice date.');
    expect(text).not.toContain('Outstanding Balance Due');
    expect(text).not.toContain('Advance Payment');
  });

  it('handles Partially Paid & Multiple Instalments accurately without Advance mislabeling', async () => {
    const payload = makeBasePayload({
      paymentSummary: {
        finalPayable: '10000.00',
        netAmountPaid: '6500.00',
        creditApplied: '0.00',
        balanceDue: '3500.00',
        paymentStatus: 'partially_paid',
        receipts: [
          { paymentNumber: 'RCP-001', paymentDate: '2026-12-10', paymentMethod: 'bank_transfer', allocatedAmount: '4000.00', netAllocatedAmount: '4000.00' },
          { paymentNumber: 'RCP-002', paymentDate: '2026-12-15', paymentMethod: 'cash', allocatedAmount: '2500.00', netAllocatedAmount: '2500.00' },
        ],
      },
    });

    const text = extractPdfText(await renderSalesDocumentPdf(payload));
    expect(text).toContain('Partially Paid');
    expect(text).toContain('Amount Received / Paid to Date');
    expect(text).toContain('6,500.00');
    expect(text).toContain('Outstanding Balance Due');
    expect(text).toContain('3,500.00');
    expect(text).toContain('RCP-001');
    expect(text).toContain('RCP-002');
    expect(text).not.toContain('Advance Payment');
  });

  it('handles Unpaid invoice cleanly without artificial zero Paid to Date row', async () => {
    const payload = makeBasePayload({
      paymentSummary: {
        finalPayable: '10000.00',
        netAmountPaid: '0.00',
        creditApplied: '0.00',
        balanceDue: '10000.00',
        paymentStatus: 'unpaid',
        receipts: [],
      },
    });

    const text = extractPdfText(await renderSalesDocumentPdf(payload));
    expect(text).toContain('Unpaid');
    expect(text).toContain('Outstanding Balance Due');
    expect(text).not.toContain('Amount Received / Paid to Date');
    expect(text).not.toContain('Advance Payment');
    expect(text).not.toContain('PAYMENTS RECEIVED');
  });

  it('renders clean 1-page Quotation without payment sections, tax, or discount clutter', async () => {
    const pdf = await renderSalesDocumentPdf(
      makeBasePayload({
        documentType: 'quotation',
        documentNumber: 'QUO-2026-0001',
        secondaryDateLabel: 'Valid Until',
        secondaryDate: '2027-01-15',
        // Even if accidentally provided, quotations must never print payment summaries
        paymentSummary: {
          finalPayable: '10000.00',
          netAmountPaid: '5000.00',
          creditApplied: '0.00',
          balanceDue: '5000.00',
          paymentStatus: 'partially_paid',
          receipts: [],
        },
      }),
    );

    expect(countPdfPages(pdf)).toBe(1);
    const text = extractPdfText(pdf);
    expect(text).toContain('QUOTATION');
    expect(text).toContain('Valid Until: 2027-01-15');
    expect(text).toContain('Total Amount');
    expect(text).not.toContain('PAYMENT SUMMARY');
    expect(text).not.toContain('Outstanding Balance Due');
    expect(text).not.toContain('Taxable Amount');
    expect(text).not.toContain('Discount');
    expect(text).not.toContain('No Tax');
  });

  it('paginates long invoices and quotations naturally with accurate Page X of Y and zero trailing blank pages', async () => {
    const manyItems = Array.from({ length: 42 }, (_, idx) => ({
      description: `Line item #${idx + 1} — Custom architectural millwork specification with extended installation details and finishing instructions for room zone ${idx + 1}.`,
      sku: `SKU-${String(idx + 1).padStart(3, '0')}`,
      quantity: '2',
      unitSymbol: 'pcs',
      unitPrice: '500.00',
      discountAmount: '0.00',
      taxRateName: 'No Tax',
      taxRatePercent: '0',
      taxes: [],
      lineSubtotal: '1000.00',
      lineTaxAmount: '0.00',
      lineTotal: '1000.00',
    }));

    const invPdf = await renderSalesDocumentPdf(
      makeBasePayload({
        subtotal: '42000.00',
        grandTotal: '42000.00',
        baseGrandTotal: '42000.00',
        items: manyItems,
      }),
    );
    const invPages = countPdfPages(invPdf);
    expect(invPages).toBeGreaterThan(1);
    const invText = extractPdfText(invPdf);
    for (let p = 1; p <= invPages; p++) {
      expect(invText).toContain(`Page ${p} of ${invPages}`);
    }
    expect(invText).toContain('Line item #1 ');
    expect(invText).toContain('Line item #42 ');

    const qtPdf = await renderSalesDocumentPdf(
      makeBasePayload({
        documentType: 'quotation',
        documentNumber: 'QUO-2026-0099',
        subtotal: '42000.00',
        grandTotal: '42000.00',
        baseGrandTotal: '42000.00',
        items: manyItems,
      }),
    );
    const qtPages = countPdfPages(qtPdf);
    expect(qtPages).toBeGreaterThan(1);
    const qtText = extractPdfText(qtPdf);
    for (let p = 1; p <= qtPages; p++) {
      expect(qtText).toContain(`Page ${p} of ${qtPages}`);
    }
    expect(qtText).toContain('Line item #42 ');
    expect(qtText).not.toContain('PAYMENT SUMMARY');
  });
});

describe('Actual PDF File Sharing & Safe Fallbacks', () => {
  const originalNavigator = globalThis.navigator;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('generates canonical Invoice- and Quotation- PDF filenames and WhatsApp phone URLs', () => {
    expect(buildSharePdfFileName('invoice', 'INV-2026-0001')).toBe('Invoice-INV-2026-0001.pdf');
    expect(buildSharePdfFileName('quotation', 'QUO-2026-0001')).toBe('Quotation-QUO-2026-0001.pdf');
    expect(buildSharePdfFileName('invoice', 'INV/2026:0009')).toBe('Invoice-INV-2026-0009.pdf');
    expect(buildWhatsAppHref('Hello', '+92 300-1234567')).toBe('https://wa.me/923001234567?text=Hello');
    expect(buildWhatsAppHref('Hello', null)).toBe('https://wa.me/?text=Hello');
  });

  it('shares actual application/pdf File via native Web Share API when supported (for both Share and WhatsApp)', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    const canShareMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(globalThis, 'navigator', {
      value: { share: shareMock, canShare: canShareMock },
      configurable: true,
    });

    const blob = new Blob(['%PDF-1.4 sample'], { type: 'application/octet-stream' });
    const resNative = await shareDocumentPdfFile({
      blob,
      fileName: 'Invoice-INV-2026-0001.pdf',
      title: 'Invoice INV-2026-0001',
      text: 'Please find attached.',
      channel: 'native',
    });
    expect(resNative).toEqual({ status: 'shared', fileName: 'Invoice-INV-2026-0001.pdf' });
    expect(canShareMock).toHaveBeenCalledTimes(1);
    const sharedArg = shareMock.mock.calls[0][0];
    expect(sharedArg.files).toHaveLength(1);
    expect(sharedArg.files[0]).toBeInstanceOf(File);
    expect(sharedArg.files[0].name).toBe('Invoice-INV-2026-0001.pdf');
    expect(sharedArg.files[0].type).toBe('application/pdf');

    const resWa = await shareDocumentPdfFile({
      blob,
      fileName: 'Quotation-QUO-2026-0001.pdf',
      title: 'Quotation QUO-2026-0001',
      text: 'Quotation attached.',
      channel: 'whatsapp',
      phone: '+92-300-5551234',
    });
    expect(resWa).toEqual({ status: 'shared', fileName: 'Quotation-QUO-2026-0001.pdf' });
    expect(shareMock.mock.calls[1][0].files[0].name).toBe('Quotation-QUO-2026-0001.pdf');
  });

  it('returns cancelled (no false success) when user aborts native share dialog', async () => {
    const abortErr = new Error('Share canceled');
    abortErr.name = 'AbortError';
    Object.defineProperty(globalThis, 'navigator', {
      value: { share: vi.fn().mockRejectedValue(abortErr), canShare: vi.fn().mockReturnValue(true) },
      configurable: true,
    });

    const outcome = await shareDocumentPdfFile({
      blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
      fileName: 'Invoice-INV-2026-0001.pdf',
      title: 'Invoice',
      text: 'Summary',
      channel: 'native',
    });
    expect(outcome).toEqual({ status: 'cancelled', fileName: 'Invoice-INV-2026-0001.pdf' });
  });

  it('falls back to downloading the actual PDF and returning WhatsApp URL when file sharing is unsupported', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { canShare: vi.fn().mockReturnValue(false), share: vi.fn() },
      configurable: true,
    });
    URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-pdf-url');
    URL.revokeObjectURL = vi.fn();

    const clickSpy = vi.fn();
    const removeSpy = vi.fn();
    const fakeLink = { href: '', download: '', rel: '', click: clickSpy, remove: removeSpy } as unknown as HTMLAnchorElement;
    const origDoc = globalThis.document;
    Object.defineProperty(globalThis, 'document', {
      value: {
        createElement: vi.fn().mockReturnValue(fakeLink),
        body: { appendChild: vi.fn() },
      },
      configurable: true,
    });

    try {
      const outcome = await shareDocumentPdfFile({
        blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
        fileName: 'Invoice-INV-2026-0001.pdf',
        title: 'Invoice INV-2026-0001',
        text: 'Invoice total PKR 10,000.00',
        channel: 'whatsapp',
        phone: '+92 300 7778899',
      });

      expect(outcome.status).toBe('downloaded_fallback');
      expect(outcome.fileName).toBe('Invoice-INV-2026-0001.pdf');
      if (outcome.status === 'downloaded_fallback') {
        expect(outcome.whatsappUrl).toBe('https://wa.me/923007778899?text=Invoice%20total%20PKR%2010%2C000.00');
      }
      expect(fakeLink.download).toBe('Invoice-INV-2026-0001.pdf');
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(globalThis, 'document', { value: origDoc, configurable: true });
    }
  });
});
