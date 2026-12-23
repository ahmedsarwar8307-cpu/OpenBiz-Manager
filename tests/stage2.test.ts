import fs from 'fs';
import http from 'http';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../server';
import { renderSalesDocumentPdf } from '../server/pdfRenderer';
import { demoStore } from '../src/data/demoStore';
import { calculateDocumentTotals, deriveInvoiceBalance } from '../src/lib/salesMath';

describe('Stage 2 — Deterministic Sales Math, Multi-Currency & Derived Invoice Balances', () => {
  it('computes exclusive, inclusive, and withholding taxes with currency-specific rounding', () => {
    const kwdCalc = calculateDocumentTotals({
      items: [
        {
          itemType: 'product',
          description: 'Precision Valve',
          quantity: '3',
          unitPrice: '12.345',
          discountType: 'percent',
          discountValue: '10',
          taxRateName: 'Service Tax',
          taxType: 'exclusive',
          taxRatePercent: '5',
        },
      ],
      transactionCurrency: 'KWD',
      baseCurrency: 'USD',
      exchangeRate: '3.25',
      roundingMode: 'half_up',
    });

    // gross = 37.035; 10% disc = 3.704 -> net = 33.331; 5% tax = 1.667 -> total = 34.998
    expect(kwdCalc.discountTotal).toBe('3.704');
    expect(kwdCalc.subtotal).toBe('33.331');
    expect(kwdCalc.taxTotal).toBe('1.667');
    expect(kwdCalc.grandTotal).toBe('34.998');
    // 34.998 * 3.25 = 113.7435 -> USD 2 decimals half_up = 113.74
    expect(kwdCalc.baseGrandTotal).toBe('113.74');

    const jpyInclusive = calculateDocumentTotals({
      items: [
        {
          itemType: 'service',
          description: 'Consulting Session',
          quantity: '1',
          unitPrice: '11000',
          discountType: 'none',
          discountValue: '0',
          taxRateName: 'Consumption Tax',
          taxType: 'inclusive',
          taxRatePercent: '10',
        },
      ],
      transactionCurrency: 'JPY',
      baseCurrency: 'JPY',
      exchangeRate: '1',
      roundingMode: 'half_even',
    });
    expect(jpyInclusive.subtotal).toBe('10000');
    expect(jpyInclusive.taxTotal).toBe('1000');
    expect(jpyInclusive.grandTotal).toBe('11000');

    const whtCalc = calculateDocumentTotals({
      items: [
        {
          itemType: 'service',
          description: 'Engineering Audit',
          quantity: '1',
          unitPrice: '1000',
          discountType: 'fixed',
          discountValue: '100',
          taxRateName: 'WHT',
          taxType: 'withholding',
          taxRatePercent: '4',
        },
      ],
      transactionCurrency: 'USD',
      baseCurrency: 'USD',
      exchangeRate: '1',
      roundingMode: 'half_up',
    });
    expect(whtCalc.subtotal).toBe('900.00');
    expect(whtCalc.taxTotal).toBe('-36.00');
    expect(whtCalc.grandTotal).toBe('864.00');
  });

  it('derives Stage 2 invoice payment statuses deterministically without mutable columns', () => {
    expect(
      deriveInvoiceBalance(
        { id: '1', status: 'draft', dueDate: '2026-01-01', grandTotal: '500.0000', transactionCurrency: 'USD' },
        '2026-12-13',
      ),
    ).toEqual({ invoiceId: '1', netAmountPaid: '0.00', balanceDue: '500.00', paymentStatus: 'draft' });

    expect(
      deriveInvoiceBalance(
        { id: '2', status: 'issued', dueDate: '2026-12-01', grandTotal: '500.0000', transactionCurrency: 'PKR' },
        '2026-12-13',
      ),
    ).toEqual({ invoiceId: '2', netAmountPaid: '0.00', balanceDue: '500.00', paymentStatus: 'overdue' });

    expect(
      deriveInvoiceBalance(
        { id: '3', status: 'issued', dueDate: '2026-12-30', grandTotal: '500.0000', transactionCurrency: 'KWD' },
        '2026-12-13',
      ),
    ).toEqual({ invoiceId: '3', netAmountPaid: '0.000', balanceDue: '500.000', paymentStatus: 'unpaid' });

    expect(
      deriveInvoiceBalance(
        { id: '4', status: 'cancelled', dueDate: '2026-12-01', grandTotal: '500.0000', transactionCurrency: 'USD' },
        '2026-12-13',
      ),
    ).toEqual({ invoiceId: '4', netAmountPaid: '0.00', balanceDue: '0.00', paymentStatus: 'cancelled' });
  });
});

describe('Stage 2 — Demo Lifecycle, Snapshot Immutability, Quote-to-Invoice Conversion & Isolation', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('creates, edits, issues, and freezes snapshots so subsequent customer/product edits do not alter issued documents', () => {
    const biz = demoStore.listBusinesses()[0];
    const parties = demoStore.queryParties(biz.id, { role: 'customer' }).items;
    const products = demoStore.queryProducts(biz.id, { status: 'active' }).items;
    const customer = parties[0];
    const product = products[0];

    const draft = demoStore.saveQuotationDraft(biz.id, {
      partyId: customer.id,
      issueDate: '2026-12-13',
      expiryDate: '2026-12-28',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      notes: 'Initial draft',
      items: [
        {
          productId: product.id,
          itemType: product.itemType,
          sku: product.sku,
          description: product.name,
          quantity: '2',
          unitPrice: product.defaultPrice,
          discountType: 'none',
          discountValue: '0',
          taxRateName: 'GST',
          taxType: 'exclusive',
          taxRatePercent: '18',
        },
      ],
    });
    expect(draft.status).toBe('draft');
    expect(draft.documentNumber).toBeNull();
    expect(draft.lockedAt).toBeNull();

    const issued = demoStore.issueQuotation(biz.id, draft.id);
    expect(issued.status).toBe('issued');
    expect(issued.documentNumber).toMatch(/^QT-2026-\d{4}$/);
    expect(issued.lockedAt).not.toBeNull();
    const frozenName = issued.partySnapshot?.displayName;
    const frozenTotal = issued.grandTotal;

    // Editing or deleting an issued quotation must throw
    expect(() =>
      demoStore.saveQuotationDraft(
        biz.id,
        {
          partyId: customer.id,
          issueDate: '2026-12-13',
          transactionCurrency: biz.defaultCurrency,
          exchangeRate: '1',
          items: [
            {
              itemType: 'product',
              description: 'Tampered Line',
              quantity: '99',
              unitPrice: '1',
              discountType: 'none',
              discountValue: '0',
              taxType: 'exclusive',
              taxRatePercent: '0',
            },
          ],
        },
        issued.id,
      ),
    ).toThrow(/cannot be edited/i);
    expect(() => demoStore.deleteQuotationDraft(biz.id, issued.id)).toThrow(/cannot be deleted/i);

    // Mutate master customer & product afterward — frozen snapshot on issued quotation MUST NOT change
    demoStore.saveParty(
      biz.id,
      {
        displayName: 'Renamed Customer Co.',
        paymentTermsDays: customer.paymentTermsDays,
        isActive: true,
        roles: customer.roles.map((r) => ({ role: r.role, creditLimit: r.creditLimit, openingBalance: r.openingBalance })),
      },
      customer.id,
    );
    demoStore.saveProduct(
      biz.id,
      {
        itemType: product.itemType,
        name: 'Completely Changed Product Price',
        defaultPrice: '999999',
        defaultCost: '1',
        isActive: true,
      },
      product.id,
    );

    const reloaded = demoStore.getQuotation(biz.id, issued.id);
    expect(reloaded.partySnapshot?.displayName).toBe(frozenName);
    expect(reloaded.grandTotal).toBe(frozenTotal);
  });

  it('converts an issued quotation to an invoice without re-entry, blocks duplicate conversion, and supports controlled cancellation', () => {
    const biz = demoStore.listBusinesses()[0];
    const quotes = demoStore.queryQuotations(biz.id, { status: 'sent' }).items;
    expect(quotes.length).toBeGreaterThan(0);
    const sourceQuote = quotes[0];

    const convertedInvoice = demoStore.convertQuotationToInvoice(biz.id, sourceQuote.id, true);
    expect(convertedInvoice.sourceQuotationId).toBe(sourceQuote.id);
    expect(convertedInvoice.status).toBe('issued');
    expect(convertedInvoice.documentNumber).toMatch(/^INV-2026-\d{4}$/);
    expect(convertedInvoice.items.length).toBe(sourceQuote.items.length);
    expect(convertedInvoice.grandTotal).toBe(sourceQuote.grandTotal);

    // Duplicate conversion must fail
    expect(() => demoStore.convertQuotationToInvoice(biz.id, sourceQuote.id)).toThrow(/already been converted/i);

    // Cancel requires non-empty reason
    expect(() => demoStore.cancelInvoice(biz.id, convertedInvoice.id, '   ')).toThrow(/reason is required/i);
    const cancelled = demoStore.cancelInvoice(biz.id, convertedInvoice.id, 'Duplicate order entry');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelReason).toBe('Duplicate order entry');
    expect(deriveInvoiceBalance(cancelled).balanceDue).toBe('0.00');
  });

  it('enforces tenant isolation across businesses and sales_quotations module write-blocking', () => {
    const [bizA, bizB] = demoStore.listBusinesses();
    const bizBInvoices = demoStore.queryInvoices(bizB.id).items;
    const bizBQuotes = demoStore.queryQuotations(bizB.id).items;

    expect(bizBInvoices.length).toBeGreaterThan(0);
    expect(() => demoStore.getInvoice(bizA.id, bizBInvoices[0].id)).toThrow(/not found/i);
    expect(() => demoStore.cancelInvoice(bizA.id, bizBInvoices[0].id, 'Cross-tenant test')).toThrow(/not found/i);
    if (bizBQuotes.length > 0) {
      expect(() => demoStore.issueQuotation(bizA.id, bizBQuotes[0].id)).toThrow(/not found/i);
    }

    // Disabling sales_quotations blocks new writes while preserving historical reads
    const beforeCount = demoStore.queryQuotations(bizA.id).total;
    demoStore.setModuleEnabled(bizA.id, 'sales_quotations', false);
    const cust = demoStore.queryParties(bizA.id, { role: 'customer' }).items[0];

    expect(() =>
      demoStore.saveQuotationDraft(bizA.id, {
        partyId: cust.id,
        issueDate: '2026-12-13',
        transactionCurrency: bizA.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            itemType: 'service',
            description: 'Blocked quote',
            quantity: '1',
            unitPrice: '100',
            discountType: 'none',
            discountValue: '0',
            taxType: 'exclusive',
            taxRatePercent: '0',
          },
        ],
      }),
    ).toThrow(/disabled/i);
    expect(demoStore.queryQuotations(bizA.id).total).toBe(beforeCount);
  });
});

describe('Stage 2 — Server-Side PDF Generation & Express Endpoints', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    demoStore.reset();
    const app = await createServer();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('renders binary PDF buffers via pdfkit and safely skips unsupported image formats like SVG', async () => {
    const biz = demoStore.listBusinesses()[0];
    const inv = demoStore.queryInvoices(biz.id).items[0];
    const payload = demoStore.buildPdfPayloadForDemo(biz.id, 'invoice', inv.id);
    payload.assets = {
      logoDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
      letterheadDataUrl: 'not-a-valid-data-url',
      stampDataUrl: null,
      signatureDataUrl: null,
    };

    const buf = await renderSalesDocumentPdf(payload);
    expect(buf.length).toBeGreaterThan(500);
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('serves real PDF binaries from /api/demo/documents/:type/:id/pdf and protects live /api/documents/:type/:id/pdf', async () => {
    const biz = demoStore.listBusinesses()[0];
    const inv = demoStore.queryInvoices(biz.id).items[0];
    const payload = demoStore.buildPdfPayloadForDemo(biz.id, 'invoice', inv.id);

    const demoPdfRes = await fetch(`${baseUrl}/api/demo/documents/invoice/${inv.id}/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(demoPdfRes.status).toBe(200);
    expect(demoPdfRes.headers.get('content-type')).toContain('application/pdf');
    expect(demoPdfRes.headers.get('x-document-sha256')).toMatch(/^[a-f0-9]{64}$/);
    const pdfBytes = Buffer.from(await demoPdfRes.arrayBuffer());
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const badTypeRes = await fetch(`${baseUrl}/api/demo/documents/payment/${inv.id}/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(badTypeRes.status).toBe(400);

    const prevUrl = process.env.VITE_SUPABASE_URL;
    const prevKey = process.env.VITE_SUPABASE_ANON_KEY;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_ANON_KEY;
    try {
      const liveUnconfigured = await fetch(`${baseUrl}/api/documents/invoice/${inv.id}/pdf`, {
        method: 'POST',
      });
      expect(liveUnconfigured.status).toBe(503);
    } finally {
      if (prevUrl !== undefined) process.env.VITE_SUPABASE_URL = prevUrl;
      if (prevKey !== undefined) process.env.VITE_SUPABASE_ANON_KEY = prevKey;
    }
  });
});

describe('Stage 2 Addendum — Unregistered One-Time Recipients & Save-as-Customer Promotion', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('creates and issues quotations for unregistered clients without auto-creating customer records, carries recipient info on conversion, and promotes explicitly without mutating snapshots', () => {
    const biz = demoStore.listBusinesses()[0];
    const initialCustomerTotal = demoStore.queryParties(biz.id, { role: 'customer', status: 'all' }).total;

    const draftQuote = demoStore.saveQuotationDraft(biz.id, {
      partyId: null,
      recipientSnapshot: {
        displayName: 'Karachi Pop-Up Expo',
        phone: '+92 321 5550199',
        email: 'events@popupexpo.example',
        billingAddress: 'Booth 14, Expo Centre, Karachi',
        taxId: 'NTN-998877',
      },
      issueDate: '2026-12-13',
      expiryDate: '2026-12-27',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'Temporary Booth Rigging',
          quantity: '2',
          unitPrice: '15000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
        },
      ],
    });

    expect(draftQuote.partyId).toBeNull();
    expect(draftQuote.recipientSnapshot?.displayName).toBe('Karachi Pop-Up Expo');
    expect(demoStore.queryParties(biz.id, { role: 'customer', status: 'all' }).total).toBe(initialCustomerTotal);

    const issuedQuote = demoStore.issueQuotation(biz.id, draftQuote.id);
    expect(issuedQuote.partyId).toBeNull();
    expect(issuedQuote.partySnapshot?.displayName).toBe('Karachi Pop-Up Expo');
    expect(issuedQuote.partySnapshot?.phone).toBe('+92 321 5550199');
    expect(issuedQuote.partySnapshot?.email).toBe('events@popupexpo.example');
    expect(issuedQuote.partySnapshot?.billingAddress).toBe('Booth 14, Expo Centre, Karachi');
    expect(issuedQuote.partySnapshot?.isOneTimeRecipient).toBe(true);
    expect(demoStore.queryParties(biz.id, { role: 'customer', status: 'all' }).total).toBe(initialCustomerTotal);

    // Converting quotation to invoice carries complete one-time recipient details without creating a party
    const convertedInv = demoStore.convertQuotationToInvoice(biz.id, issuedQuote.id, true);
    expect(convertedInv.partyId).toBeNull();
    expect(convertedInv.recipientSnapshot?.displayName).toBe('Karachi Pop-Up Expo');
    expect(convertedInv.partySnapshot?.email).toBe('events@popupexpo.example');
    expect(convertedInv.partySnapshot?.billingAddress).toBe('Booth 14, Expo Centre, Karachi');
    expect(convertedInv.grandTotal).toBe(issuedQuote.grandTotal);
    expect(demoStore.queryParties(biz.id, { role: 'customer', status: 'all' }).total).toBe(initialCustomerTotal);

    // Attempting a Stage 3 customer payment directly before saving as customer is safely rejected
    expect(() =>
      demoStore.recordCustomerPayment(biz.id, {
        partyId: 'non-existent-id',
        paymentDate: '2026-12-13',
        transactionCurrency: biz.defaultCurrency,
        exchangeRate: '1',
        amount: '1000',
        paymentMethod: 'cash',
        allocations: [{ invoiceId: convertedInv.id, allocatedAmount: '1000' }],
      }),
    ).toThrow();

    // Explicit Save as Customer on the issued invoice links a permanent customer without altering frozen snapshot or totals
    const frozenTotal = convertedInv.grandTotal;
    const frozenSnapshotName = convertedInv.partySnapshot?.displayName;
    const promotedParty = demoStore.saveRecipientAsCustomer(biz.id, 'invoice', convertedInv.id);
    expect(promotedParty.displayName).toBe('Karachi Pop-Up Expo');
    expect(promotedParty.roles.some((r) => r.role === 'customer')).toBe(true);
    expect(promotedParty.addresses[0]?.line1).toBe('Booth 14, Expo Centre, Karachi');
    expect(demoStore.queryParties(biz.id, { role: 'customer', status: 'all' }).total).toBe(initialCustomerTotal + 1);

    const reloadedInv = demoStore.getInvoice(biz.id, convertedInv.id);
    expect(reloadedInv.partyId).toBe(promotedParty.id);
    expect(reloadedInv.grandTotal).toBe(frozenTotal);
    expect(reloadedInv.partySnapshot?.displayName).toBe(frozenSnapshotName);

    // Now payment can be recorded cleanly against the promoted customer
    const payment = demoStore.recordCustomerPayment(biz.id, {
      partyId: promotedParty.id,
      paymentDate: '2026-12-13',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      amount: reloadedInv.grandTotal,
      paymentMethod: 'bank_transfer',
      allocations: [{ invoiceId: reloadedInv.id, allocatedAmount: reloadedInv.grandTotal }],
    });
    expect(payment.allocations[0].allocatedAmount).toBe(reloadedInv.grandTotal);
  });

  it('supports direct invoices for one-time recipients and isolates party ledger queries cleanly', () => {
    const biz = demoStore.listBusinesses()[0];
    const initialCustomerTotal = demoStore.queryParties(biz.id, { role: 'customer', status: 'all' }).total;

    const draftInv = demoStore.saveInvoiceDraft(biz.id, {
      partyId: null,
      recipientSnapshot: {
        displayName: 'Walk-In Retail Client',
        phone: '+92 300 1122334',
        email: null,
        billingAddress: 'Counter Pickup',
      },
      issueDate: '2026-12-13',
      dueDate: '2026-12-20',
      transactionCurrency: biz.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          itemType: 'product',
          description: 'Walk-in Spare Kit',
          quantity: '1',
          unitPrice: '5000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const issuedInv = demoStore.issueInvoice(biz.id, draftInv.id);
    expect(issuedInv.partyId).toBeNull();
    expect(issuedInv.partySnapshot?.displayName).toBe('Walk-In Retail Client');
    expect(demoStore.queryParties(biz.id, { role: 'customer', status: 'all' }).total).toBe(initialCustomerTotal);

    const customer = demoStore.queryParties(biz.id, { role: 'customer' }).items[0];
    const ledgerMap = demoStore.getPartyLedgerSummary(biz.id);
    expect(ledgerMap[customer.id]).toBeDefined();
    expect(Number(ledgerMap[customer.id].customerReceivableByCurrency[biz.defaultCurrency] || '0')).toBeGreaterThanOrEqual(0);
  });
});

describe('Stage 2 Addendum — Business Branding Assets (Transparent PNG, Signature) & Separate Template Controls', () => {
  const TINY_TRANSPARENT_PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  beforeEach(() => {
    demoStore.reset();
  });

  it('uploads, replaces, and removes all 4 brand assets and configures separate quotation vs invoice templates and PDF rendering', async () => {
    const biz = demoStore.listBusinesses()[0];

    const logo = demoStore.saveAsset(biz.id, {
      assetType: 'logo',
      fileName: 'logo.png',
      mimeType: 'image/png',
      fileSizeBytes: 512,
      previewDataUrl: TINY_TRANSPARENT_PNG,
    });
    const letterhead = demoStore.saveAsset(biz.id, {
      assetType: 'letterhead',
      fileName: 'letterhead.png',
      mimeType: 'image/png',
      fileSizeBytes: 1024,
      previewDataUrl: TINY_TRANSPARENT_PNG,
    });
    const stamp = demoStore.saveAsset(biz.id, {
      assetType: 'e_stamp',
      fileName: 'transparent-stamp.png',
      mimeType: 'image/png',
      fileSizeBytes: 768,
      previewDataUrl: TINY_TRANSPARENT_PNG,
    });
    const sig = demoStore.saveAsset(biz.id, {
      assetType: 'signature',
      fileName: 'authorized-sig.png',
      mimeType: 'image/png',
      fileSizeBytes: 640,
      previewDataUrl: TINY_TRANSPARENT_PNG,
    });

    // Replace e-stamp & verify only one active e-stamp remains
    const replacedStamp = demoStore.saveAsset(biz.id, {
      assetType: 'e_stamp',
      fileName: 'transparent-stamp-v2.png',
      mimeType: 'image/png',
      fileSizeBytes: 800,
      previewDataUrl: TINY_TRANSPARENT_PNG,
    });
    expect(replacedStamp.id).not.toBe(stamp.id);

    let snap = demoStore.getWorkspaceSnapshot(biz.id);
    expect(snap.assets.filter((a) => a.isActive).map((a) => a.assetType).sort()).toEqual([
      'e_stamp',
      'letterhead',
      'logo',
      'signature',
    ]);

    const quoteTmpl = snap.templates.find((t) => t.documentType === 'quotation')!;
    const invTmpl = snap.templates.find((t) => t.documentType === 'invoice')!;

    // Update Quotation template independently from Invoice template
    demoStore.saveDocumentTemplate(biz.id, quoteTmpl.id, {
      layoutKey: 'modern_minimal',
      showLogo: true,
      showLetterhead: false,
      showStamp: true,
      showSignature: true,
      headerConfig: {
        customHeading: 'COMMERCIAL PROPOSAL',
        subtitleText: 'Valid for 15 business days',
        showTaxId: false,
        showContact: true,
      },
      footerConfig: {
        footerText: 'Prepared by Apex Trading Sales Team',
        showPageNumbers: true,
      },
      marginTopMm: 22,
      marginRightMm: 18,
      marginBottomMm: 24,
      marginLeftMm: 18,
      stampPlacement: 'footer_left',
      signaturePlacement: 'footer_right',
    });

    demoStore.saveDocumentTemplate(biz.id, invTmpl.id, {
      layoutKey: 'compact_receipt',
      showLogo: true,
      showLetterhead: true,
      showStamp: false,
      showSignature: true,
      marginTopMm: 10,
      marginLeftMm: 10,
      signaturePlacement: 'totals_right',
    });

    snap = demoStore.getWorkspaceSnapshot(biz.id);
    const updatedQuoteTmpl = snap.templates.find((t) => t.id === quoteTmpl.id)!;
    const updatedInvTmpl = snap.templates.find((t) => t.id === invTmpl.id)!;
    expect(updatedQuoteTmpl.showLetterhead).toBe(false);
    expect(updatedQuoteTmpl.showStamp).toBe(true);
    expect(updatedQuoteTmpl.marginTopMm).toBe(22);
    expect(updatedInvTmpl.showLetterhead).toBe(true);
    expect(updatedInvTmpl.showStamp).toBe(false);
    expect(updatedInvTmpl.marginTopMm).toBe(10);

    // Render PDFKit PDFs for both Quotation and Invoice using configured assets, margins, headers, footers, and placements
    const quote = demoStore.queryQuotations(biz.id).items[0];
    const inv = demoStore.queryInvoices(biz.id).items[0];
    const quotePayload = demoStore.buildPdfPayloadForDemo(biz.id, 'quotation', quote.id);
    expect(quotePayload.assets?.stampDataUrl).toBe(TINY_TRANSPARENT_PNG);
    expect(quotePayload.assets?.signatureDataUrl).toBe(TINY_TRANSPARENT_PNG);
    expect(quotePayload.template.marginTopMm).toBe(22);
    expect(quotePayload.template.headerConfig?.customHeading).toBe('COMMERCIAL PROPOSAL');

    const quotePdf = await renderSalesDocumentPdf(quotePayload);
    expect(quotePdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const invPayload = demoStore.buildPdfPayloadForDemo(biz.id, 'invoice', inv.id);
    const invPdf = await renderSalesDocumentPdf(invPayload);
    expect(invPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Remove active assets cleanly
    demoStore.removeAsset(biz.id, logo.id);
    demoStore.removeAsset(biz.id, letterhead.id);
    demoStore.removeAsset(biz.id, replacedStamp.id);
    demoStore.removeAsset(biz.id, sig.id);
    expect(demoStore.getWorkspaceSnapshot(biz.id).assets.filter((a) => a.isActive).length).toBe(0);
  });
});

describe('Stage 2 — PostgreSQL Migration Security, Immutability Triggers & Derived Balance View', () => {
  const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
  const m5 = fs.readFileSync(path.join(migrationsDir, '005_stage2_sales_documents.sql'), 'utf8');
  const m6 = fs.readFileSync(path.join(migrationsDir, '006_stage2_rls_and_functions.sql'), 'utf8');
  const m9 = fs.readFileSync(path.join(migrationsDir, '007_stage2_unregistered_clients_and_branding.sql'), 'utf8');

  const stage2Tables = [
    'quotations',
    'quotation_items',
    'invoices',
    'invoice_items',
    'document_tax_lines',
    'document_versions',
    'document_files',
  ];

  it('enables and forces RLS with SELECT/INSERT/UPDATE/DELETE policies on all 7 Stage 2 tables', () => {
    for (const table of stage2Tables) {
      expect(m6).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`, 'i'));
      expect(m6).toMatch(new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`, 'i'));
      expect(m6).toMatch(new RegExp(`ON public\\.${table} FOR SELECT`, 'i'));
      expect(m6).toMatch(new RegExp(`ON public\\.${table} FOR INSERT`, 'i'));
      expect(m6).toMatch(new RegExp(`ON public\\.${table} FOR UPDATE`, 'i'));
      expect(m6).toMatch(new RegExp(`ON public\\.${table} FOR DELETE`, 'i'));
    }
  });

  it('enforces immutable document triggers, security_invoker balance view, and zero mutable payment status columns on invoices', () => {
    expect(m5).toContain('CREATE OR REPLACE VIEW public.v_invoice_balances');
    expect(m5).toContain('WITH (security_invoker = true)');

    const invoiceTableBlock = m5.match(/CREATE TABLE IF NOT EXISTS public\.invoices\s*\(([\s\S]*?)\);/)?.[1] ?? '';
    expect(invoiceTableBlock).not.toMatch(/\b(amount_paid|balance_due|partially_paid)\b/i);

    expect(m6).toContain('CREATE TRIGGER trg_quotations_immutable');
    expect(m6).toContain('CREATE TRIGGER trg_invoices_immutable');
    expect(m6).toContain('CREATE TRIGGER trg_quotation_items_immutable');
    expect(m6).toContain('CREATE TRIGGER trg_invoice_items_immutable');
    expect(m6).toContain('CREATE TRIGGER trg_document_versions_immutable');
  });

  it('adds nullable party_id, recipient_snapshot constraints, one-time customer promotion RPC, and document_templates branding columns in 009', () => {
    expect(m9).toContain('ALTER COLUMN party_id DROP NOT NULL');
    expect(m9).toContain('chk_quotations_party_or_recipient');
    expect(m9).toContain('chk_invoices_party_or_recipient');
    expect(m9).toContain('CREATE OR REPLACE FUNCTION public.rpc_save_one_time_recipient_as_customer');
    expect(m9).toContain('SET search_path = \'\'');
    expect(m9).toContain('ADD COLUMN IF NOT EXISTS show_signature');
    expect(m9).toContain('ADD COLUMN IF NOT EXISTS margin_top_mm');
    expect(m9).toContain('ADD COLUMN IF NOT EXISTS stamp_placement');
    expect(m9).toContain('ADD COLUMN IF NOT EXISTS signature_placement');
  });
});
