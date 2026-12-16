import 'fake-indexeddb/auto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../server';
import { renderSalesDocumentPdf } from '../server/pdfRenderer';
import { demoStore } from '../src/data/demoStore';
import { clearDemoIdbStorage, loadOrMigrateDemoState } from '../src/data/demoIdb';
import { calculateDocumentTotals, calculatePurchaseBillTotals } from '../src/lib/salesMath';
import {
  isValidEmail,
  validatePartyInput,
  validatePurchaseBillForm,
  validateSalesDocumentForm,
  validateTaxRateInput,
} from '../src/lib/validation';
import type { TaxRate } from '../src/types/openbiz';

function makeTaxRate(overrides: Partial<TaxRate> & Pick<TaxRate, 'id' | 'name' | 'code' | 'ratePercent'>): TaxRate {
  return {
    businessId: 'biz-test',
    taxCategory: 'standard',
    taxType: 'exclusive',
    taxableBase: 'line_net',
    calculationOrder: 10,
    precedingTaxIds: [],
    isCompound: false,
    isWithholding: false,
    isDefault: false,
    isActive: true,
    ...overrides,
  };
}

describe('Final Review & Reliability Upgrade — Acceptance Suite', () => {
  beforeEach(async () => {
    await clearDemoIdbStorage('openbiz_demo_v1');
    demoStore.reset();
    await demoStore.flushPersistence();
  });

  it('1. validates optional blank emails, rejects malformed emails, and enforces date & FX invariants', () => {
    expect(isValidEmail('')).toBe(true);
    expect(isValidEmail('   ')).toBe(true);
    expect(isValidEmail(null)).toBe(true);
    expect(isValidEmail('billing@sample-client.example')).toBe(true);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('bad@domain')).toBe(false);

    const blankOptionalRes = validateSalesDocumentForm({
      documentType: 'quotation',
      recipientMode: 'one_time',
      partyId: null,
      recipientSnapshot: {
        displayName: 'Alpha Walk-In Services',
        phone: '',
        email: '',
        billingAddress: '',
      },
      issueDate: '2026-12-16',
      secondaryDate: '2026-12-30',
      transactionCurrency: 'USD',
      baseCurrency: 'USD',
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'Site Survey',
          quantity: '1',
          unitPrice: '500',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
          taxes: [],
        },
      ],
    });
    expect(blankOptionalRes.isValid).toBe(true);

    const invalidRes = validateSalesDocumentForm({
      documentType: 'invoice',
      recipientMode: 'one_time',
      partyId: null,
      recipientSnapshot: {
        displayName: 'Beta Client',
        email: 'malformed-email',
      },
      issueDate: '2026-12-16',
      secondaryDate: '2026-12-10',
      transactionCurrency: 'EUR',
      baseCurrency: 'USD',
      exchangeRate: '0',
      items: [
        {
          itemType: 'product',
          description: '',
          quantity: '0',
          unitPrice: '-5',
          discountType: 'percent',
          discountValue: '120',
          taxType: 'exclusive',
          taxRatePercent: '0',
          taxes: [],
        },
      ],
    });
    expect(invalidRes.isValid).toBe(false);
    expect(invalidRes.fieldErrors.recipientEmail).toMatch(/valid email/i);
    expect(invalidRes.fieldErrors.secondaryDate).toMatch(/earlier than/i);
    expect(invalidRes.fieldErrors.exchangeRate).toMatch(/greater than zero/i);
    expect(invalidRes.fieldErrors.item_0_description).toBeTruthy();
    expect(invalidRes.fieldErrors.item_0_quantity).toBeTruthy();
    expect(invalidRes.fieldErrors.item_0_unitPrice).toBeTruthy();
    expect(invalidRes.fieldErrors.item_0_discountValue).toBeTruthy();

    const quoteInvalid = validateSalesDocumentForm({
      documentType: 'quotation',
      recipientMode: 'customer',
      partyId: 'cust-1',
      issueDate: '2026-12-16',
      secondaryDate: '2026-12-01',
      transactionCurrency: 'USD',
      baseCurrency: 'USD',
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'Audit',
          quantity: '1',
          unitPrice: '100',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
          taxes: [],
        },
      ],
    });
    expect(quoteInvalid.isValid).toBe(false);
    expect(quoteInvalid.fieldErrors.secondaryDate).toMatch(/Expiry Date/i);

    const pbInvalid = validatePurchaseBillForm({
      partyId: 'vendor-1',
      issueDate: '2026-12-16',
      dueDate: '2026-12-12',
      transactionCurrency: 'USD',
      baseCurrency: 'USD',
      exchangeRate: '1',
      items: [
        {
          itemType: 'product',
          description: 'Paper stock',
          quantity: '1',
          unitCost: '50',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    expect(pbInvalid.isValid).toBe(false);
    expect(pbInvalid.fieldErrors.dueDate).toMatch(/earlier than/i);

    expect(
      validatePartyInput({
        displayName: 'Gamma Traders',
        email: '',
        paymentTermsDays: 15,
        isActive: true,
        roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
      }).isValid,
    ).toBe(true);

    expect(
      validatePartyInput({
        displayName: 'Gamma Traders',
        email: 'not_valid',
        paymentTermsDays: 15,
        isActive: true,
        roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
      }).isValid,
    ).toBe(false);

    expect(
      validateTaxRateInput({
        name: 'Zero Rated Export',
        code: 'ZERO',
        ratePercent: '5',
        taxCategory: 'zero_rated',
        taxType: 'exclusive',
        taxableBase: 'line_net',
        calculationOrder: 10,
        precedingTaxIds: [],
        isCompound: false,
        isWithholding: false,
        isDefault: false,
        isActive: true,
      }).isValid,
    ).toBe(false);
  });

  it('2. calculates multi-tax stacks (100,000 + 18% GST - 5.5% WHT), compound/preceding_specific bases, zero-rated/exempt, inclusive taxes, and currency precisions accurately', () => {
    // 100,000 + 18% GST - 5.5% WHT -> Gross 118,000.00, WHT 5,500.00, Net Payable 112,500.00
    const doc1 = calculateDocumentTotals({
      items: [
        {
          itemType: 'service',
          description: 'Enterprise Implementation',
          quantity: '1',
          unitPrice: '100000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
          taxes: [
            {
              taxRateId: 't-gst',
              taxName: 'GST 18%',
              taxCode: 'GST18',
              taxCategory: 'standard',
              taxType: 'exclusive',
              taxableBase: 'line_net',
              ratePercent: '18',
              calculationOrder: 10,
              precedingTaxIds: [],
              isCompound: false,
              isWithholding: false,
            },
            {
              taxRateId: 't-wht',
              taxName: 'Withholding 5.5%',
              taxCode: 'WHT55',
              taxCategory: 'withholding',
              taxType: 'withholding',
              taxableBase: 'line_net',
              ratePercent: '5.5',
              calculationOrder: 20,
              precedingTaxIds: [],
              isCompound: false,
              isWithholding: true,
            },
          ],
        },
      ],
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1',
      roundingMode: 'half_up',
    });

    expect(doc1.subtotal).toBe('100000.00');
    expect(doc1.taxableAmount).toBe('100000.00');
    expect(doc1.additionalTaxTotal).toBe('18000.00');
    expect(doc1.grossTotal).toBe('118000.00');
    expect(doc1.withholdingTotal).toBe('5500.00');
    expect(doc1.taxTotal).toBe('12500.00');
    expect(doc1.grandTotal).toBe('112500.00');

    // Compound + preceding_specific + zero_rated preservation across 3+ taxes in KWD (3 decimals)
    const docCompound = calculateDocumentTotals({
      items: [
        {
          itemType: 'product',
          description: 'Precision Turbine',
          quantity: '1',
          unitPrice: '1000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
          taxes: [
            {
              taxRateId: 't1',
              taxName: 'Base Levy',
              taxCode: 'LEV10',
              taxCategory: 'standard',
              taxType: 'exclusive',
              taxableBase: 'line_net',
              ratePercent: '10',
              calculationOrder: 10,
              isCompound: false,
              isWithholding: false,
            },
            {
              taxRateId: 't2',
              taxName: 'Compound Surcharge',
              taxCode: 'SUR5',
              taxCategory: 'additional',
              taxType: 'exclusive',
              taxableBase: 'gross_with_preceding',
              ratePercent: '5',
              calculationOrder: 20,
              isCompound: true,
              isWithholding: false,
            },
            {
              taxRateId: 't3',
              taxName: 'Cess on Base Levy',
              taxCode: 'CESS10',
              taxCategory: 'additional',
              taxType: 'exclusive',
              taxableBase: 'preceding_specific',
              precedingTaxIds: ['t1'],
              ratePercent: '2',
              calculationOrder: 30,
              isCompound: false,
              isWithholding: false,
            },
            {
              taxRateId: 't4',
              taxName: 'Zero-Rated Export',
              taxCode: 'ZERO0',
              taxCategory: 'zero_rated',
              taxType: 'exclusive',
              taxableBase: 'line_net',
              ratePercent: '0',
              calculationOrder: 40,
              isCompound: false,
              isWithholding: false,
            },
          ],
        },
      ],
      transactionCurrency: 'KWD',
      baseCurrency: 'USD',
      exchangeRate: '3.25',
      roundingMode: 'half_up',
    });

    // t1 = 10% of 1000 = 100.000; runningExcl = 1100
    // t2 = 5% of 1100 = 55.000; runningExcl = 1155
    // t3 = 2% of (1000 + t1 100) = 2% of 1100 = 22.000
    // t4 = 0.000 preserved in taxLines
    expect(docCompound.additionalTaxTotal).toBe('177.000');
    expect(docCompound.grossTotal).toBe('1177.000');
    expect(docCompound.grandTotal).toBe('1177.000');
    expect(docCompound.baseGrandTotal).toBe('3825.25');
    expect(docCompound.taxLines).toHaveLength(4);
    expect(docCompound.taxLines.find((t) => t.taxCategory === 'zero_rated')?.taxAmount).toBe('0.000');

    // Inclusive tax backing out in JPY (0 decimals)
    const docIncl = calculateDocumentTotals({
      items: [
        {
          itemType: 'product',
          description: 'Hardware Module',
          quantity: '1',
          unitPrice: '11000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'inclusive',
          taxRatePercent: '10',
          taxes: [
            {
              taxName: 'Consumption Tax 10% (Incl)',
              taxCategory: 'standard',
              taxType: 'inclusive',
              taxableBase: 'line_net',
              ratePercent: '10',
              calculationOrder: 10,
              isCompound: false,
              isWithholding: false,
            },
          ],
        },
      ],
      transactionCurrency: 'JPY',
      baseCurrency: 'JPY',
      exchangeRate: '1',
      roundingMode: 'half_up',
    });
    expect(docIncl.subtotal).toBe('10000');
    expect(docIncl.additionalTaxTotal).toBe('1000');
    expect(docIncl.grossTotal).toBe('11000');
    expect(docIncl.grandTotal).toBe('11000');

    // Purchase bill multi-tax symmetry
    const pb = calculatePurchaseBillTotals({
      items: [
        {
          itemType: 'service',
          description: 'Subcontractor Retainer',
          quantity: '1',
          unitCost: '100000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
          taxes: doc1.lines[0].taxes,
        },
      ],
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1',
      roundingMode: 'half_up',
    });
    expect(pb.grossTotal).toBe('118000.00');
    expect(pb.withholdingTotal).toBe('5500.00');
    expect(pb.grandTotal).toBe('112500.00');
  });

  it('3. completes full One-Time Recipient E2E workflow (Quotation -> Invoice -> Direct Payments -> Credit Note -> Refund -> Optional Save Customer) with snapshot immutability', () => {
    const [biz1] = demoStore.listBusinesses();

    // Configure configurable multi-tax rates (18% GST + 5.5% WHT) without hardcoded country assumptions
    const gst = demoStore.upsertTaxRate(biz1.id, {
      name: 'Value Added Tax 18%',
      code: 'VAT18',
      ratePercent: '18',
      taxCategory: 'standard',
      taxType: 'exclusive',
      taxableBase: 'line_net',
      calculationOrder: 10,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: false,
      isDefault: true,
      isActive: true,
    });
    const wht = demoStore.upsertTaxRate(biz1.id, {
      name: 'Service Withholding 5.5%',
      code: 'SWHT55',
      ratePercent: '5.5',
      taxCategory: 'withholding',
      taxType: 'withholding',
      taxableBase: 'line_net',
      calculationOrder: 20,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: true,
      isDefault: false,
      isActive: true,
    });

    // Save a catalog item with multiple default taxes
    const svc = demoStore.saveProduct(biz1.id, {
      itemType: 'service',
      name: 'Turnkey Engineering Setup',
      sku: 'ENG-TURNKEY-01',
      defaultPrice: '100000',
      defaultCost: '0',
      defaultTaxRateId: gst.id,
      defaultTaxRateIds: [gst.id, wht.id],
      isActive: true,
    });
    expect(svc.defaultTaxRateIds).toEqual([gst.id, wht.id]);

    // 1. Create & Issue Quotation for unregistered One-Time Recipient
    const quoteDraft = demoStore.saveQuotationDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: {
        displayName: 'Crescent Field Logistics (Walk-In)',
        email: '',
        phone: '+92-300-5550199',
        billingAddress: 'Plot 14, Industrial Estate',
      },
      issueDate: '2026-12-16',
      expiryDate: '2026-12-30',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [
        {
          productId: svc.id,
          itemType: 'service',
          description: svc.name,
          quantity: '1',
          unitPrice: '100000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '18',
          taxes: [
            makeTaxRate(gst),
            makeTaxRate(wht),
          ].map((tr, idx) => ({
            taxRateId: tr.id,
            taxName: tr.name,
            taxCode: tr.code,
            taxCategory: tr.taxCategory,
            taxType: tr.taxType,
            taxableBase: tr.taxableBase,
            ratePercent: tr.ratePercent,
            calculationOrder: tr.calculationOrder,
            precedingTaxIds: tr.precedingTaxIds,
            isCompound: tr.isCompound,
            isWithholding: tr.isWithholding,
            sortOrder: idx,
          })),
        },
      ],
    });
    const issuedQuote = demoStore.issueQuotation(biz1.id, quoteDraft.id);
    expect(issuedQuote.partyId).toBeNull();
    expect(issuedQuote.recipientSnapshot?.displayName).toBe('Crescent Field Logistics (Walk-In)');
    expect(issuedQuote.grossTotal).toBe('118000.00');
    expect(issuedQuote.withholdingTotal).toBe('5500.00');
    expect(issuedQuote.grandTotal).toBe('112500.00');

    // Mutate tax rate later -> issued quotation snapshot remains completely immutable
    demoStore.upsertTaxRate(biz1.id, {
      id: gst.id,
      name: 'Value Added Tax 25%',
      code: 'VAT18',
      ratePercent: '25',
      taxCategory: 'standard',
      taxType: 'exclusive',
      taxableBase: 'line_net',
      calculationOrder: 10,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: false,
      isDefault: true,
      isActive: true,
    });

    // 2. Convert quotation to issued invoice
    const invoice = demoStore.convertQuotationToInvoice(biz1.id, issuedQuote.id, true);
    expect(invoice.partyId).toBeNull();
    expect(invoice.grandTotal).toBe('112500.00');
    expect(invoice.recipientSnapshot?.displayName).toBe('Crescent Field Logistics (Walk-In)');

    // 3. Direct partial payment on One-Time Invoice (no customer record yet!)
    const p1 = demoStore.recordCustomerPayment(biz1.id, {
      partyId: null,
      recipientLabel: 'Crescent Field Logistics (Walk-In)',
      paymentDate: '2026-12-16',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      amount: '50000',
      paymentMethod: 'bank_transfer',
      allocations: [{ invoiceId: invoice.id, allocatedAmount: '50000' }],
    });
    expect(p1.partyId).toBeNull();
    expect(p1.recipientLabel).toBe('Crescent Field Logistics (Walk-In)');

    let bal = demoStore.getInvoiceBalances(biz1.id, [invoice.id])[invoice.id];
    expect(bal.paymentStatus).toBe('partially_paid');
    expect(bal.balanceDue).toBe('62500.00');

    // 4. Credit Note + Second Partial Payment -> Paid
    const cn = demoStore.issueCreditNote(biz1.id, {
      partyId: null,
      invoiceId: invoice.id,
      issueDate: '2026-12-16',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      totalAmount: '12500',
      reason: 'Early settlement rebate',
    });
    expect(cn.partyId).toBeNull();
    expect(cn.recipientLabel).toBe('Crescent Field Logistics (Walk-In)');

    const p2 = demoStore.recordCustomerPayment(biz1.id, {
      partyId: null,
      paymentDate: '2026-12-17',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      amount: '50000',
      paymentMethod: 'cash',
      allocations: [{ invoiceId: invoice.id, allocatedAmount: '50000' }],
    });

    bal = demoStore.getInvoiceBalances(biz1.id, [invoice.id])[invoice.id];
    expect(bal.paymentStatus).toBe('paid');
    expect(bal.balanceDue).toBe('0.00');

    // 5. Partial Refund on p2 -> invoice returns to partially_paid cleanly
    const refund = demoStore.recordPaymentRefund(biz1.id, {
      paymentId: p2.id,
      refundType: 'refund',
      refundDate: '2026-12-18',
      amount: '10000',
      paymentMethod: 'bank_transfer',
      reason: 'Overpayment adjustment',
      refundAllocations: [{ originalAllocationId: p2.allocations[0].id, refundedAmount: '10000' }],
    });
    expect(refund.amount).toBe('10000.00');

    bal = demoStore.getInvoiceBalances(biz1.id, [invoice.id])[invoice.id];
    expect(bal.paymentStatus).toBe('partially_paid');
    expect(bal.balanceDue).toBe('10000.00');

    // 6. Optional Save as Customer promotes recipient and links existing payments & credit notes without altering locked totals
    const savedCustomer = demoStore.saveRecipientAsCustomer(biz1.id, 'invoice', invoice.id);
    expect(savedCustomer.displayName).toBe('Crescent Field Logistics (Walk-In)');
    const linkedInv = demoStore.getInvoice(biz1.id, invoice.id);
    expect(linkedInv.partyId).toBe(savedCustomer.id);
    expect(linkedInv.grandTotal).toBe('112500.00');
    expect(linkedInv.lockedAt).toBe(invoice.lockedAt);

    const linkedPayments = demoStore.queryCustomerPayments(biz1.id, { partyId: savedCustomer.id }).items;
    expect(linkedPayments.map((p) => p.id).sort()).toEqual([p1.id, p2.id].sort());
    const linkedCns = demoStore.queryCreditNotes(biz1.id, { partyId: savedCustomer.id }).items;
    expect(linkedCns.map((c) => c.id)).toEqual([cn.id]);
  });

  it('4. renders multi-tax & withholding PDF bytes via PDFKit and exposes /api/health + /api/demo/documents/:type/:id/pdf', async () => {
    const pdfBuf = await renderSalesDocumentPdf({
      documentType: 'invoice',
      documentNumber: 'INV-2026-0099',
      statusLabel: 'issued',
      issueDate: '2026-12-16',
      secondaryDateLabel: 'Due Date',
      secondaryDate: '2026-12-30',
      transactionCurrency: 'USD',
      baseCurrency: 'USD',
      exchangeRate: '1',
      decimalPlaces: 2,
      roundingMode: 'half_up',
      subtotal: '100000.00',
      discountTotal: '0.00',
      taxableAmount: '100000.00',
      additionalTaxTotal: '18000.00',
      grossTotal: '118000.00',
      withholdingTotal: '5500.00',
      taxTotal: '12500.00',
      grandTotal: '112500.00',
      baseGrandTotal: '112500.00',
      notes: null,
      terms: null,
      template: {
        layoutKey: 'classic_ledger',
        showLogo: false,
        showLetterhead: false,
        showStamp: false,
        showSignature: false,
        marginTopMm: 15,
        marginRightMm: 15,
        marginBottomMm: 15,
        marginLeftMm: 15,
      },
      business: {
        name: 'Fictional Test Studio',
        legalName: null,
        email: null,
        phone: null,
        website: null,
        taxRegistrationNo: null,
        addressLine1: null,
        city: null,
        postalCode: null,
        countryCode: 'US',
      },
      party: {
        displayName: 'Walk-In Client LLC',
        legalName: null,
        email: null,
        phone: null,
        taxId: null,
        billingAddress: null,
        isOneTimeRecipient: true,
      },
      items: [
        {
          description: 'Architecture Advisory',
          sku: null,
          quantity: '1',
          unitSymbol: null,
          unitPrice: '100000.00',
          discountAmount: '0.00',
          taxRateName: 'VAT 18% - WHT 5.5%',
          taxRatePercent: '18.0000',
          taxes: [
            {
              taxName: 'VAT 18%',
              taxCategory: 'standard',
              taxType: 'exclusive',
              ratePercent: '18.0000',
              isWithholding: false,
              taxAmount: '18000.00',
            },
            {
              taxName: 'WHT 5.5%',
              taxCategory: 'withholding',
              taxType: 'withholding',
              ratePercent: '5.5000',
              isWithholding: true,
              taxAmount: '-5500.00',
            },
          ],
          lineSubtotal: '100000.00',
          lineTaxAmount: '12500.00',
          lineTotal: '112500.00',
        },
      ],
      taxLines: [
        {
          taxName: 'VAT 18%',
          taxCategory: 'standard',
          taxType: 'exclusive',
          ratePercent: '18.0000',
          isWithholding: false,
          taxableAmount: '100000.00',
          taxAmount: '18000.00',
        },
        {
          taxName: 'WHT 5.5%',
          taxCategory: 'withholding',
          taxType: 'withholding',
          ratePercent: '5.5000',
          isWithholding: true,
          taxableAmount: '100000.00',
          taxAmount: '-5500.00',
        },
      ],
    });
    expect(pdfBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdfBuf.length).toBeGreaterThan(1000);

    const app = await createServer();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as { ok: boolean; stage: number };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.stage).toBe(6);

      const badJsonRes = await fetch(`${baseUrl}/api/demo/documents/invoice/test/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid json',
      });
      expect(badJsonRes.status).toBe(400);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('5. persists Demo state in IndexedDB, migrates localStorage one-time, and surfaces corruption with explicit recovery', async () => {
    // Seed legacy localStorage and confirm one-time atomic migration into IndexedDB
    demoStore.reset();
    const [biz1] = demoStore.listBusinesses();
    demoStore.saveParty(biz1.id, {
      displayName: 'Migrated Legacy Client',
      paymentTermsDays: 10,
      isActive: true,
      roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
    });
    await demoStore.flushPersistence();

    const snapshotState = await loadOrMigrateDemoState(
      'openbiz_demo_v1',
      () => {
        throw new Error('should not seed when idb has data');
      },
      (raw) => raw,
    );
    expect(snapshotState.health.backend).toBe('indexeddb');
    expect(snapshotState.health.status).toBe('ok');

    // Simulate legacy localStorage-only state after clearing IDB
    await clearDemoIdbStorage('openbiz_demo_v1');
    const storageMem = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => storageMem.get(k) ?? null,
          setItem: (k: string, v: string) => storageMem.set(k, v),
          removeItem: (k: string) => storageMem.delete(k),
        },
      },
    });

    storageMem.set('openbiz_demo_v1', JSON.stringify(snapshotState.state));
    const migratedHealth = await demoStore.init(true);
    expect(migratedHealth.backend).toBe('indexeddb');
    expect(migratedHealth.status).toBe('migrated');
    expect(migratedHealth.migratedFromLocalStorage).toBe(true);
    expect(storageMem.has('openbiz_demo_v1')).toBe(false);

    // Simulate explicit corruption detection & non-silent failure + recovery
    await clearDemoIdbStorage('openbiz_demo_v1');
    storageMem.set('openbiz_demo_v1', '{corrupt-demo-json');
    const corruptHealth = await demoStore.init(true);
    expect(corruptHealth.status).toBe('corrupted');
    expect(corruptHealth.corruptedRawPayload).toBe('{corrupt-demo-json');
    expect(() => demoStore.listBusinesses()).toThrow();

    const recoveredHealth = await demoStore.recoverFromCorruption('reset');
    expect(recoveredHealth.status).toBe('ok');
    expect(demoStore.listBusinesses().length).toBeGreaterThanOrEqual(2);
  });

  it('6. verifies forward-only migration 013 SQL integrity and security invariants', () => {
    const sqlPath = path.resolve('supabase/migrations/013_final_upgrade_multitax_and_onetime_payments.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);
    for (const table of [
      'product_default_taxes',
      'quotation_item_taxes',
      'invoice_item_taxes',
      'purchase_bill_item_taxes',
    ]) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`, 'i'));
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY`, 'i'));
    }

    const secDefBlocks = sql.split(/SECURITY DEFINER/gi);
    expect(secDefBlocks.length).toBeGreaterThan(1);
    for (let i = 1; i < secDefBlocks.length; i += 1) {
      expect(secDefBlocks[i].slice(0, 120)).toMatch(/SET search_path\s*=\s*''/i);
    }

    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.rpc_record_customer_payment/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.rpc_record_customer_payment[\s\S]*TO authenticated/i);
  });
});
