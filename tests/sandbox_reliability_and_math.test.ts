import 'fake-indexeddb/auto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NAV_ITEMS } from '../src/components/AppShell';
import {
  clearDemoFallbackLocalStorage,
  clearDemoIdbStorage,
  DEMO_FALLBACK_LOCALSTORAGE_KEY,
  loadOrMigrateDemoState,
  saveDemoStateToIdb,
  writeDemoFallbackLocalStorage,
} from '../src/data/demoIdb';
import { demoStore } from '../src/data/demoStore';
import { renderSalesDocumentPdf } from '../server/pdfRenderer';
import { calculateDocumentTotals } from '../src/lib/salesMath';
import { validateTaxRateInput } from '../src/lib/validation';
import type { Party, SalesLineItemInput, TaxRate, TaxRateInput } from '../src/types/openbiz';

function makeTaxInput(overrides: Partial<TaxRateInput> & Pick<TaxRateInput, 'name' | 'code' | 'ratePercent'>): TaxRateInput {
  return {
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

function makeTax(overrides: Partial<TaxRate> & Pick<TaxRate, 'id' | 'name' | 'code' | 'ratePercent'>): TaxRate {
  return {
    businessId: 'biz-tax-test',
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

function makeLine(
  description: string,
  unitPrice: string,
  taxes: TaxRate[],
  quantity = '1',
): SalesLineItemInput {
  return {
    itemType: 'service',
    description,
    quantity,
    unitPrice,
    discountType: 'none',
    discountValue: '0',
    taxType: taxes[0]?.taxType ?? 'exclusive',
    taxRatePercent: taxes[0]?.ratePercent ?? '0',
    taxes: taxes.map((t, idx) => ({
      taxRateId: t.id,
      taxName: t.name,
      taxCode: t.code,
      taxCategory: t.taxCategory,
      taxType: t.taxType,
      taxableBase: t.taxableBase,
      ratePercent: t.ratePercent,
      calculationOrder: t.calculationOrder,
      precedingTaxIds: t.precedingTaxIds,
      isCompound: t.isCompound,
      isWithholding: t.isWithholding,
      sortOrder: idx,
    })),
  };
}

describe('Sandbox Readiness, Tax Consistency, IDB Reliability & Full-Dataset Dashboard', () => {
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

  beforeEach(async () => {
    await clearDemoIdbStorage('openbiz_demo_v1');
    demoStore.reset();
    await demoStore.flushPersistence();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  it('1. aligns multi-tax validation: rejects inclusive compound/preceding, withholding-in-preceding, equal/higher order & cycles', () => {
    const gst = makeTax({
      id: 't-gst',
      name: 'GST 18%',
      code: 'GST18',
      ratePercent: '18',
      calculationOrder: 10,
    });
    const wht = makeTax({
      id: 't-wht',
      name: 'WHT 5%',
      code: 'WHT5',
      ratePercent: '5',
      taxCategory: 'withholding',
      taxType: 'withholding',
      isWithholding: true,
      calculationOrder: 20,
    });
    const cess = makeTax({
      id: 't-cess',
      name: 'Surcharge 10%',
      code: 'SUR10',
      ratePercent: '10',
      taxableBase: 'preceding_specific',
      precedingTaxIds: ['t-gst'],
      calculationOrder: 30,
    });
    const existing = [gst, wht, cess];

    // Inclusive cannot use gross_with_preceding or preceding_specific
    expect(
      validateTaxRateInput(
        makeTaxInput({
          name: 'Bad Inclusive',
          code: 'BINC',
          ratePercent: '10',
          taxType: 'inclusive',
          taxableBase: 'gross_with_preceding',
          isCompound: true,
        }),
        existing,
      ).isValid,
    ).toBe(false);

    expect(
      validateTaxRateInput(
        makeTaxInput({
          name: 'Bad Inclusive Preceding',
          code: 'BINCP',
          ratePercent: '10',
          taxType: 'inclusive',
          taxableBase: 'preceding_specific',
          precedingTaxIds: ['t-gst'],
          calculationOrder: 20,
        }),
        existing,
      ).isValid,
    ).toBe(false);

    // preceding_specific cannot reference withholding tax
    expect(
      validateTaxRateInput(
        makeTaxInput({
          name: 'Bad Ref WHT',
          code: 'BRW',
          ratePercent: '2',
          taxType: 'exclusive',
          taxableBase: 'preceding_specific',
          precedingTaxIds: ['t-wht'],
          calculationOrder: 30,
        }),
        existing,
      ).isValid,
    ).toBe(false);

    // preceding_specific cannot reference equal or higher calculationOrder
    expect(
      validateTaxRateInput(
        makeTaxInput({
          name: 'Bad Order',
          code: 'BORD',
          ratePercent: '2',
          taxType: 'exclusive',
          taxableBase: 'preceding_specific',
          precedingTaxIds: ['t-gst'],
          calculationOrder: 10,
        }),
        existing,
      ).isValid,
    ).toBe(false);

    // Self-reference rejected
    expect(
      validateTaxRateInput(
        makeTaxInput({
          id: 't-gst',
          name: 'Self Ref',
          code: 'GST18',
          ratePercent: '18',
          taxType: 'exclusive',
          taxableBase: 'preceding_specific',
          precedingTaxIds: ['t-gst'],
          calculationOrder: 20,
        }),
        existing,
      ).isValid,
    ).toBe(false);

    // Circular transitive dependency rejected: updating t-gst (order 50) to reference t-cess (which references t-gst)
    expect(
      validateTaxRateInput(
        makeTaxInput({
          id: 't-gst',
          name: 'Cyclic GST',
          code: 'GST18',
          ratePercent: '18',
          taxType: 'exclusive',
          taxableBase: 'preceding_specific',
          precedingTaxIds: ['t-cess'],
          calculationOrder: 50,
        }),
        existing,
      ).isValid,
    ).toBe(false);
  });

  it('2. computes exact cross-currency, rounding modes, preceding_specific multi-item, inclusive residual, and negative credit-note math', () => {
    const gst = makeTax({ id: 't1', name: 'GST', code: 'GST', ratePercent: '18', calculationOrder: 10 });
    const sur = makeTax({
      id: 't2',
      name: 'Surcharge',
      code: 'SUR',
      ratePercent: '10',
      taxableBase: 'preceding_specific',
      precedingTaxIds: ['t1'],
      calculationOrder: 20,
    });
    const wht = makeTax({
      id: 't3',
      name: 'WHT',
      code: 'WHT',
      ratePercent: '5',
      taxCategory: 'withholding',
      taxType: 'withholding',
      isWithholding: true,
      calculationOrder: 30,
    });

    // Multi-item preceding_specific + withholding in USD (2 decimals)
    // Line 1: 1000 -> GST 180, SUR 10% of (1000+180)=118, WHT 5% of 1000=50 => net 1248
    // Line 2: 500  -> GST 90, SUR 10% of (500+90)=59, WHT 5% of 500=25   => net 624
    const multiDoc = calculateDocumentTotals({
      items: [makeLine('Item 1', '1000', [gst, sur, wht]), makeLine('Item 2', '500', [gst, sur, wht])],
      transactionCurrency: 'USD',
      baseCurrency: 'USD',
      exchangeRate: '1',
      roundingMode: 'half_up',
    });
    expect(multiDoc.subtotal).toBe('1500.00');
    expect(multiDoc.additionalTaxTotal).toBe('447.00');
    expect(multiDoc.grossTotal).toBe('1947.00');
    expect(multiDoc.withholdingTotal).toBe('75.00');
    expect(multiDoc.grandTotal).toBe('1872.00');

    // Inclusive split with multiple inclusive taxes -> exact residual sum matches line net (JPY 0 dec)
    const incA = makeTax({
      id: 'ia',
      name: 'Incl A',
      code: 'IA',
      ratePercent: '7',
      taxType: 'inclusive',
      calculationOrder: 10,
    });
    const incB = makeTax({
      id: 'ib',
      name: 'Incl B',
      code: 'IB',
      ratePercent: '3',
      taxType: 'inclusive',
      calculationOrder: 20,
    });
    const jpyDoc = calculateDocumentTotals({
      items: [makeLine('Inclusive Service JPY', '1000', [incA, incB])],
      transactionCurrency: 'JPY',
      baseCurrency: 'USD',
      exchangeRate: '0.0067',
      roundingMode: 'half_even',
    });
    expect(jpyDoc.grandTotal).toBe('1000');
    expect(Number(jpyDoc.subtotal) + Number(jpyDoc.additionalTaxTotal)).toBe(1000);

    // KWD 3-decimal precision & rounding mode distinction (0.0025 half_up vs half_even vs half_down)
    const vat10 = makeTax({ id: 'tk', name: 'VAT 10%', code: 'VAT10', ratePercent: '10', calculationOrder: 10 });
    const kwdHalfUp = calculateDocumentTotals({
      items: [makeLine('KWD Precision Test', '1.025', [vat10])],
      transactionCurrency: 'KWD',
      baseCurrency: 'KWD',
      exchangeRate: '1',
      roundingMode: 'half_up',
    });
    const kwdHalfEven = calculateDocumentTotals({
      items: [makeLine('KWD Precision Test', '1.025', [vat10])],
      transactionCurrency: 'KWD',
      baseCurrency: 'KWD',
      exchangeRate: '1',
      roundingMode: 'half_even',
    });
    const kwdHalfDown = calculateDocumentTotals({
      items: [makeLine('KWD Precision Test', '1.025', [vat10])],
      transactionCurrency: 'KWD',
      baseCurrency: 'KWD',
      exchangeRate: '1',
      roundingMode: 'half_down',
    });
    expect(kwdHalfUp.additionalTaxTotal).toBe('0.103');
    expect(kwdHalfEven.additionalTaxTotal).toBe('0.102');
    expect(kwdHalfDown.additionalTaxTotal).toBe('0.102');

    // Negative quantities rejected; 100% discount / zero-net line produces zeroed tax lines without NaN
    expect(() =>
      calculateDocumentTotals({
        items: [makeLine('Credit Return', '1000', [gst, wht], '-1')],
        transactionCurrency: 'PKR',
        baseCurrency: 'PKR',
        exchangeRate: '1',
        roundingMode: 'half_up',
      }),
    ).toThrow(/greater than zero/i);

    const zeroNetLine = makeLine('Fully Discounted Service', '1000', [gst, wht], '1');
    zeroNetLine.discountType = 'percent';
    zeroNetLine.discountValue = '100';
    const zeroNetDoc = calculateDocumentTotals({
      items: [zeroNetLine],
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1',
      roundingMode: 'half_up',
    });
    expect(zeroNetDoc.subtotal).toBe('0.00');
    expect(zeroNetDoc.additionalTaxTotal).toBe('0.00');
    expect(zeroNetDoc.withholdingTotal).toBe('0.00');
    expect(zeroNetDoc.grandTotal).toBe('0.00');
  });

  it('3. verifies migration 014 SQL constraints, signed tax accumulation, dashboard RPC & security rules', () => {
    const sqlPath = path.resolve('supabase/migrations/014_sandbox_financial_consistency_and_dashboard.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);
    expect(sql).toMatch(/trg_validate_tax_rate_rules/i);
    expect(sql).toMatch(/Inclusive tax rates must apply to line_net/i);
    expect(sql).toMatch(/COALESCE\(\(v_computed_taxes->>v_tax_row\.tax_rate_id::TEXT\)::NUMERIC,\s*0\)\s*\+\s*v_tax_amt/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.rpc_get_dashboard_summary/i);

    const secDefBlocks = sql.split(/SECURITY DEFINER/gi);
    expect(secDefBlocks.length).toBeGreaterThan(1);
    for (let i = 1; i < secDefBlocks.length; i += 1) {
      expect(secDefBlocks[i].slice(0, 120)).toMatch(/SET search_path\s*=\s*''/i);
    }

    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.rpc_get_dashboard_summary/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.rpc_get_dashboard_summary[\s\S]*TO authenticated/i);
  });

  it('4. recovers Demo state from newer fallback localStorage over stale IndexedDB, syncs on retry, and exports backup JSON', async () => {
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

    await demoStore.init(true);
    const [biz1] = demoStore.listBusinesses();
    const olderState = JSON.parse(demoStore.exportActiveBackupJson()!) as {
      parties: Party[];
      [k: string]: unknown;
    };
    await saveDemoStateToIdb(olderState, '2026-12-10T00:00:00.000Z');

    // Simulate a newer edit that had to land in localStorage fallback while IDB was temporarily blocked
    demoStore.saveParty(biz1.id, {
      displayName: 'Fallback Newer Party',
      paymentTermsDays: 14,
      isActive: true,
      roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
    });
    const newerState = JSON.parse(demoStore.exportActiveBackupJson()!) as {
      parties: Party[];
      [k: string]: unknown;
    };
    writeDemoFallbackLocalStorage(newerState, '2026-12-15T12:00:00.000Z');

    const loaded = await loadOrMigrateDemoState<typeof olderState>(
      'openbiz_demo_v1',
      () => olderState,
      (raw) => raw,
    );
    expect(loaded.health.backend).toBe('indexeddb');
    expect(loaded.health.pendingIdbSync).toBe(false);
    expect(loaded.state?.parties.some((p) => p.displayName === 'Fallback Newer Party')).toBe(true);
    expect(storageMem.has(DEMO_FALLBACK_LOCALSTORAGE_KEY)).toBe(false);

    // Backup export always yields parseable JSON snapshot
    await demoStore.init(true);
    const backupJson = demoStore.exportActiveBackupJson();
    expect(backupJson).toBeTruthy();
    const parsedBackup = JSON.parse(backupJson!);
    expect(Array.isArray(parsedBackup.businesses)).toBe(true);

    // Retry sync returns clean indexeddb health & clears fallback
    writeDemoFallbackLocalStorage(newerState, '2026-12-16T00:00:00.000Z');
    const synced = await demoStore.retryIdbSync();
    expect(synced.backend).toBe('indexeddb');
    expect(synced.pendingIdbSync).toBe(false);
    clearDemoFallbackLocalStorage();

    // Non-silent fallback notice when IndexedDB throws during reset persistence
    const openSpy = vi.spyOn(globalThis.indexedDB, 'open').mockImplementation(() => {
      throw new Error('QuotaExceededError: simulated IDB failure');
    });
    const seenHealth: string[] = [];
    const unsub = demoStore.subscribeStorageHealth((h) => seenHealth.push(`${h.status}:${h.pendingIdbSync}`));
    demoStore.reset();
    await demoStore.flushPersistence();
    unsub();
    openSpy.mockRestore();

    const healthAfterFailure = demoStore.getStorageHealth();
    expect(healthAfterFailure.status).toBe('fallback');
    expect(healthAfterFailure.pendingIdbSync).toBe(true);
    expect(healthAfterFailure.lastWriteError).toContain('simulated IDB failure');
    expect(seenHealth.some((s) => s === 'fallback:true')).toBe(true);
  });

  it('5. includes multi-tax + withholding paid invoice in Demo seed and computes full-dataset Dashboard >500 records without truncation', () => {
    const [biz1] = demoStore.listBusinesses();

    // Seed check: INV-2026-0003 has multi-tax + withholding and is fully paid by PAY-2026-0002
    const inv3 = demoStore
      .queryInvoices(biz1.id, { search: 'INV-2026-0003', pageSize: 10 })
      .items.find((i) => i.documentNumber === 'INV-2026-0003');
    expect(inv3).toBeDefined();
    expect(inv3!.status).toBe('issued');
    expect(Number(inv3!.withholdingTotal)).toBeGreaterThan(0);
    expect(Number(inv3!.additionalTaxTotal)).toBeGreaterThan(0);

    const inv3Bal = demoStore.getInvoiceBalances(biz1.id, [inv3!.id])[inv3!.id];
    expect(inv3Bal.paymentStatus).toBe('paid');
    expect(inv3Bal.balanceDue).toBe('0.00');

    const baseline = demoStore.getDashboardSummary(biz1.id);

    // Insert 520 extra issued invoices (>500 old cap) to prove zero silent truncation
    const cust = demoStore.queryParties(biz1.id, { role: 'customer', pageSize: 5 }).items[0];
    for (let idx = 0; idx < 520; idx += 1) {
      const draft = demoStore.saveInvoiceDraft(biz1.id, {
        partyId: cust.id,
        issueDate: '2026-12-20',
        dueDate: '2027-01-20',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [
          {
            itemType: 'service',
            description: `Bulk Load Line ${idx}`,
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
      demoStore.issueInvoice(biz1.id, draft.id);
    }

    const afterBulk = demoStore.getDashboardSummary(biz1.id);
    expect(afterBulk.invoicesTotal).toBe(baseline.invoicesTotal + 520);
    expect(Number(afterBulk.salesExTaxBaseTotal)).toBeCloseTo(Number(baseline.salesExTaxBaseTotal) + 52_000, 2);
    expect(Number(afterBulk.receivablesBaseDue)).toBeCloseTo(Number(baseline.receivablesBaseDue) + 52_000, 2);

    // Period filtering isolates Dec 20 only (520 bulk invoices = 52,000.00)
    const dec20Only = demoStore.getDashboardSummary(biz1.id, { dateFrom: '2026-12-20', dateTo: '2026-12-20' });
    expect(dec20Only.invoicesTotal).toBe(520);
    expect(dec20Only.salesExTaxBaseTotal).toBe('52000.00');
  });

  it('6. verifies grouped sidebar routes preserve all modules and zero developer Stage jargon appears in UI copy', () => {
    const routeIds = NAV_ITEMS.map((i) => i.id);
    expect(routeIds).toEqual(
      expect.arrayContaining([
        'dashboard',
        'customers',
        'vendors',
        'products',
        'quotations',
        'invoices',
        'payments',
        'projects',
        'purchases',
        'expenses',
        'salespeople',
        'reports',
        'documents',
        'settings',
      ]),
    );
    expect(NAV_ITEMS.every((i) => Boolean(i.section))).toBe(true);

    const uiFiles = [
      'src/components/AppShell.tsx',
      'src/views/AuthEntryView.tsx',
      'src/views/DashboardView.tsx',
      'src/views/SettingsView.tsx',
      'src/views/StageRoadmapView.tsx',
    ];
    for (const relPath of uiFiles) {
      const content = fs.readFileSync(path.resolve(relPath), 'utf8');
      expect(content).not.toMatch(/Stage\s+[0-9]/);
      expect(content).not.toMatch(/S\{item\.stage\}/);
    }
  });

  it('7. records full, partial, WHT & one-time initial payments atomically via issueInvoiceWithPayment and rejects invalid or unauthorized payments without issuing', async () => {
    const [biz1] = demoStore.listBusinesses();
    const snap = demoStore.getWorkspaceSnapshot(biz1.id);
    const cust = demoStore.queryParties(biz1.id, { role: 'customer', pageSize: 5 }).items[0];
    const wht = snap.taxRates.find((t) => t.isWithholding);
    const gst = snap.taxRates.find((t) => !t.isWithholding && Number(t.ratePercent) > 0);
    expect(cust).toBeDefined();
    expect(wht).toBeDefined();
    expect(gst).toBeDefined();

    // 7a. Full payment on invoice with multi-tax + withholding uses grandTotal (net of WHT)
    const draftFull = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: cust.id,
      issueDate: '2026-12-18',
      dueDate: '2027-01-17',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [makeLine('Full Paid WHT Milestone', '1000', [gst!, wht!])],
    });
    const fullRes = demoStore.issueInvoiceWithPayment(biz1.id, draftFull.id, {
      mode: 'full',
      paymentDate: '2026-12-18',
      paymentMethod: 'cash',
      referenceNo: 'RCPT-FULL-1',
    });
    expect(fullRes.invoice.status).toBe('issued');
    expect(fullRes.payment).not.toBeNull();
    expect(fullRes.payment!.amount).toBe(fullRes.invoice.grandTotal);
    const fullBal = demoStore.getInvoiceBalances(biz1.id, [fullRes.invoice.id])[fullRes.invoice.id];
    expect(fullBal.paymentStatus).toBe('paid');
    expect(fullBal.balanceDue).toBe('0.00');

    const fullSummary = demoStore.getInvoicePaymentSummary(biz1.id, fullRes.invoice.id);
    expect(fullSummary.paymentStatus).toBe('paid');
    expect(fullSummary.receipts.length).toBe(1);
    expect(fullSummary.receipts[0].paymentNumber).toBe(fullRes.payment!.documentNumber);

    const pdfPayload = demoStore.buildPdfPayloadForDemo(biz1.id, 'invoice', fullRes.invoice.id);
    expect(pdfPayload.paymentSummary?.paymentStatus).toBe('paid');
    expect(pdfPayload.paymentSummary?.receipts[0].referenceNo).toBe('RCPT-FULL-1');
    const pdfBuf = await renderSalesDocumentPdf(pdfPayload);
    expect(pdfBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // 7b. Partial payment on one-time recipient invoice
    const draftPartial = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: null,
      recipientSnapshot: {
        displayName: 'Walk-in Buyer',
        phone: '+92-300-1112233',
      },
      issueDate: '2026-12-18',
      dueDate: '2026-12-31',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [makeLine('Walk-in Deposit Item', '1000', [])],
    });
    const partialRes = demoStore.issueInvoiceWithPayment(biz1.id, draftPartial.id, {
      mode: 'partial',
      amount: '350',
      paymentDate: '2026-12-18',
      paymentMethod: 'card',
      referenceNo: 'POS-350',
    });
    expect(partialRes.invoice.status).toBe('issued');
    expect(partialRes.invoice.partyId).toBeNull();
    expect(partialRes.payment!.partyId).toBeNull();
    expect(partialRes.payment!.recipientLabel).toBe('Walk-in Buyer');
    const partialBal = demoStore.getInvoiceBalances(biz1.id, [partialRes.invoice.id])[partialRes.invoice.id];
    expect(partialBal.paymentStatus).toBe('partially_paid');
    expect(partialBal.netAmountPaid).toBe('350.00');
    expect(partialBal.balanceDue).toBe('650.00');

    // 7c. Overpayment / zero / negative rejected atomically without issuing draft
    const draftBad = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: cust.id,
      issueDate: '2026-12-18',
      dueDate: '2026-12-31',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [makeLine('Atomic Guard Service', '500', [])],
    });
    expect(() =>
      demoStore.issueInvoiceWithPayment(biz1.id, draftBad.id, {
        mode: 'partial',
        amount: '600',
        paymentDate: '2026-12-18',
        paymentMethod: 'cash',
      }),
    ).toThrow(/exceed/i);
    expect(() =>
      demoStore.issueInvoiceWithPayment(biz1.id, draftBad.id, {
        mode: 'partial',
        amount: '0',
        paymentDate: '2026-12-18',
        paymentMethod: 'cash',
      }),
    ).toThrow(/greater than zero/i);
    const stillDraft = demoStore.getInvoice(biz1.id, draftBad.id);
    expect(stillDraft.status).toBe('draft');
    expect(stillDraft.documentNumber).toBeNull();

    // Double-issue guard
    expect(() =>
      demoStore.issueInvoiceWithPayment(biz1.id, fullRes.invoice.id, { mode: 'none' }),
    ).toThrow(/only draft invoices can be issued/i);

    // 7d. Report filterOptions.projects retains all projects even when filtering by a single projectId
    const projectsRes = demoStore.queryProjects(biz1.id, { pageSize: 20 });
    expect(projectsRes.items.length).toBeGreaterThan(0);
    const filteredReport = demoStore.getBusinessReport(biz1.id, { projectId: projectsRes.items[0].id });
    expect(filteredReport.filterOptions.projects.length).toBeGreaterThanOrEqual(projectsRes.items.length);

    // 7e. RBAC enforcement rejects salesperson role when attempting initial payment
    demoStore.setModuleEnabled(biz1.id, 'employee_rbac', true);
    demoStore.updateRolePermission(biz1.id, 'salesperson', 'payments.write', false);
    demoStore.setActiveDemoRole(biz1.id, 'salesperson');
    expect(() =>
      demoStore.issueInvoiceWithPayment(biz1.id, draftBad.id, {
        mode: 'full',
        paymentDate: '2026-12-18',
        paymentMethod: 'cash',
      }),
    ).toThrow(/permission/i);
    demoStore.setActiveDemoRole(biz1.id, 'owner');

    // 7f. Disabled payments module rejects initial payment while still allowing none
    demoStore.setModuleEnabled(biz1.id, 'payments', false);
    expect(() =>
      demoStore.issueInvoiceWithPayment(biz1.id, draftBad.id, {
        mode: 'full',
        paymentDate: '2026-12-18',
        paymentMethod: 'cash',
      }),
    ).toThrow(/disabled/i);
    expect(demoStore.getInvoice(biz1.id, draftBad.id).status).toBe('draft');
  });

  it('8. verifies migration 015 SQL atomic initial payment RPC security rules and NUMERIC compliance', () => {
    const sqlPath = path.resolve('supabase/migrations/015_invoice_initial_payment_and_atomic_issue.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).not.toMatch(/\b(FLOAT|REAL|DOUBLE PRECISION)\b/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.rpc_issue_invoice_with_payment/i);
    expect(sql).toMatch(/auth_has_permission\(p_business_id,\s*'sales\.write'\)/i);
    expect(sql).toMatch(/auth_has_permission\(p_business_id,\s*'payments\.write'\)/i);
    expect(sql).toMatch(/auth_is_module_enabled\(p_business_id,\s*'payments'\)/i);
    expect(sql).toMatch(/FOR UPDATE/i);

    const secDefBlocks = sql.split(/SECURITY DEFINER/gi);
    expect(secDefBlocks.length).toBeGreaterThan(1);
    for (let i = 1; i < secDefBlocks.length; i += 1) {
      expect(secDefBlocks[i].slice(0, 120)).toMatch(/SET search_path\s*=\s*''/i);
    }

    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.rpc_issue_invoice_with_payment/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.rpc_issue_invoice_with_payment[\s\S]*TO authenticated/i);
  });

  function extractPdfText(pdfBuffer: Buffer): string {
    const raw = pdfBuffer.toString('latin1');
    const chunks: string[] = [];
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match: RegExpExecArray | null;
    while ((match = streamRegex.exec(raw)) !== null) {
      const streamBytes = Buffer.from(match[1], 'latin1');
      let decoded: string;
      try {
        decoded = zlib.inflateSync(streamBytes).toString('latin1');
      } catch {
        decoded = match[1];
      }
      const opRegex = /\[([\s\S]*?)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj|\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
      let op: RegExpExecArray | null;
      while ((op = opRegex.exec(decoded)) !== null) {
        if (op[1] !== undefined) {
          const innerParts: string[] = [];
          const hexParts = op[1].match(/<([0-9a-fA-F]+)>/g) ?? [];
          for (const h of hexParts) {
            const hexBody = h.slice(1, -1);
            if (hexBody.length % 2 === 0 && hexBody.length > 0) {
              innerParts.push(Buffer.from(hexBody, 'hex').toString('latin1'));
            }
          }
          if (innerParts.length > 0) chunks.push(innerParts.join(''));
        } else if (op[2] !== undefined) {
          if (op[2].length % 2 === 0 && op[2].length > 0) {
            chunks.push(Buffer.from(op[2], 'hex').toString('latin1'));
          }
        } else if (op[3] !== undefined) {
          chunks.push(op[3].replace(/\\([()\\])/g, '$1'));
        }
      }
    }
    return chunks.join(' ');
  }

  it('9. supports independent per-template Show Country letterhead preference with backward-compatible default true while preserving business profile country', async () => {
    const [biz1] = demoStore.listBusinesses();
    // Switch to a non-default country code to ensure zero country-specific hardcoding
    demoStore.updateBusinessProfile(biz1.id, { countryCode: 'GB' }, {});
    const snap = demoStore.getWorkspaceSnapshot(biz1.id);

    const invTemplate = snap.templates.find((t) => t.documentType === 'invoice');
    const qtTemplate = snap.templates.find((t) => t.documentType === 'quotation');
    expect(invTemplate).toBeDefined();
    expect(qtTemplate).toBeDefined();
    expect(invTemplate!.headerConfig.showCountry).toBe(true);
    expect(qtTemplate!.headerConfig.showCountry).toBe(true);

    // Backward-compatible hydration when older saved template lacks headerConfig.showCountry
    const legacyState = JSON.parse(demoStore.exportActiveBackupJson()!) as {
      templates: Array<{ id: string; headerConfig: Record<string, unknown> }>;
      [k: string]: unknown;
    };
    legacyState.templates.forEach((t) => {
      delete t.headerConfig.showCountry;
    });
    await clearDemoIdbStorage('openbiz_demo_v1');
    await saveDemoStateToIdb(legacyState, '2026-12-18T00:00:00.000Z');
    await demoStore.init(true);
    const snapAfterLegacy = demoStore.getWorkspaceSnapshot(biz1.id);
    expect(snapAfterLegacy.templates.every((t) => t.headerConfig.showCountry === true)).toBe(true);

    const cust = demoStore.queryParties(biz1.id, { role: 'customer', pageSize: 5 }).items[0];
    const invDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: cust.id,
      templateId: invTemplate!.id,
      issueDate: '2026-12-18',
      dueDate: '2027-01-17',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [makeLine('Letterhead Country Toggle Item', '100', [])],
    });
    const issuedInv = demoStore.issueInvoice(biz1.id, invDraft.id);

    const qtDraft = demoStore.saveQuotationDraft(biz1.id, {
      partyId: cust.id,
      templateId: qtTemplate!.id,
      issueDate: '2026-12-18',
      expiryDate: '2027-01-02',
      transactionCurrency: biz1.defaultCurrency,
      exchangeRate: '1',
      items: [makeLine('Quotation Country Visible Item', '100', [])],
    });
    const issuedQt = demoStore.issueQuotation(biz1.id, qtDraft.id);

    // With default showCountry: true, both PDFs include countryCode 'GB'
    const invPdfWithCountry = extractPdfText(
      await renderSalesDocumentPdf(demoStore.buildPdfPayloadForDemo(biz1.id, 'invoice', issuedInv.id)),
    );
    const qtPdfWithCountry = extractPdfText(
      await renderSalesDocumentPdf(demoStore.buildPdfPayloadForDemo(biz1.id, 'quotation', issuedQt.id)),
    );
    expect(invPdfWithCountry).toContain(', GB');
    expect(qtPdfWithCountry).toContain(', GB');

    // Disable Show Country ONLY on the invoice template
    demoStore.saveDocumentTemplate(biz1.id, invTemplate!.id, {
      headerConfig: { ...invTemplate!.headerConfig, showCountry: false },
    });

    const updatedSnap = demoStore.getWorkspaceSnapshot(biz1.id);
    // Business profile country remains untouched
    expect(updatedSnap.business.countryCode).toBe('GB');
    // Quotation template stays independent (still true)
    expect(updatedSnap.templates.find((t) => t.id === qtTemplate!.id)?.headerConfig.showCountry).toBe(true);
    expect(updatedSnap.templates.find((t) => t.id === invTemplate!.id)?.headerConfig.showCountry).toBe(false);

    const invPdfHiddenCountry = extractPdfText(
      await renderSalesDocumentPdf(demoStore.buildPdfPayloadForDemo(biz1.id, 'invoice', issuedInv.id)),
    );
    const qtPdfStillVisible = extractPdfText(
      await renderSalesDocumentPdf(demoStore.buildPdfPayloadForDemo(biz1.id, 'quotation', issuedQt.id)),
    );

    expect(invPdfHiddenCountry).not.toContain(', GB');
    expect(invPdfHiddenCountry).toContain(updatedSnap.settings.city!);
    expect(invPdfHiddenCountry).toContain(updatedSnap.business.legalName!);
    expect(qtPdfStillVisible).toContain(', GB');
  });

  it('10. treats null, undefined, empty, and whitespace-only Notes as empty in PDF output while preserving populated notes', async () => {
    const [biz1] = demoStore.listBusinesses();
    const cust = demoStore.queryParties(biz1.id, { role: 'customer', pageSize: 5 }).items[0];
    const baseInv = demoStore.issueInvoice(
      biz1.id,
      demoStore.saveInvoiceDraft(biz1.id, {
        partyId: cust.id,
        issueDate: '2026-12-18',
        dueDate: '2027-01-17',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        notes: 'Deliver to loading bay before 4 PM',
        terms: '',
        items: [makeLine('Advisory Retainer Service', '250', [])],
      }).id,
    );

    const basePayload = demoStore.buildPdfPayloadForDemo(biz1.id, 'invoice', baseInv.id);
    const textWithNotes = extractPdfText(await renderSalesDocumentPdf(basePayload));
    expect(textWithNotes).toContain('Notes');
    expect(textWithNotes).toContain('Deliver to loading bay before 4 PM');

    for (const emptyNote of [null, undefined, '', '   \n\t   '] as Array<string | null | undefined>) {
      const textWithoutNotes = extractPdfText(
        await renderSalesDocumentPdf({
          ...basePayload,
          notes: (emptyNote ?? null) as string | null,
          terms: '   \n  ',
        }),
      );
      expect(textWithoutNotes).not.toContain('Notes');
      expect(textWithoutNotes).not.toContain('Terms & Conditions');
    }
  });

  it('11. verifies full custom tax workflow (Provincial Service Levy PSL-5): validation, persistence, calculation, PDF output, snapshot immutability, and SQL RLS', async () => {
    const [biz1] = demoStore.listBusinesses();
    const snapBefore = demoStore.getWorkspaceSnapshot(biz1.id);

    const customTaxInput = makeTaxInput({
      name: 'Provincial Service Levy',
      code: 'PSL-5',
      ratePercent: '5',
      taxCategory: 'additional',
      taxType: 'exclusive',
      taxableBase: 'line_net',
      calculationOrder: 30,
      isDefault: false,
      isActive: true,
    });
    const validation = validateTaxRateInput(customTaxInput, snapBefore.taxRates);
    expect(validation.isValid).toBe(true);

    const createdTax = demoStore.upsertTaxRate(biz1.id, customTaxInput);
    expect(createdTax.name).toBe('Provincial Service Levy');
    expect(createdTax.code).toBe('PSL-5');

    // Verify persistence across flush + IDB reload
    await demoStore.flushPersistence();
    await demoStore.init(true);
    const snapReloaded = demoStore.getWorkspaceSnapshot(biz1.id);
    const persistedTax = snapReloaded.taxRates.find((t) => t.id === createdTax.id);
    expect(persistedTax).toBeDefined();
    expect(Number(persistedTax!.ratePercent)).toBe(5);

    // Apply custom tax on Quotation and Invoice
    const cust = demoStore.queryParties(biz1.id, { role: 'customer', pageSize: 5 }).items[0];
    const qt = demoStore.issueQuotation(
      biz1.id,
      demoStore.saveQuotationDraft(biz1.id, {
        partyId: cust.id,
        issueDate: '2026-12-18',
        expiryDate: '2027-01-02',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [makeLine('Provincial Consulting Deliverable', '1000', [persistedTax!], '2')],
      }).id,
    );
    expect(qt.subtotal).toBe('2000.00');
    expect(qt.additionalTaxTotal).toBe('100.00');
    expect(qt.grandTotal).toBe('2100.00');
    const qtPdfText = extractPdfText(
      await renderSalesDocumentPdf(demoStore.buildPdfPayloadForDemo(biz1.id, 'quotation', qt.id)),
    );
    expect(qtPdfText).toContain('Provincial Service Levy');
    expect(qtPdfText).toContain('2,100.00');

    const inv = demoStore.issueInvoice(
      biz1.id,
      demoStore.saveInvoiceDraft(biz1.id, {
        partyId: cust.id,
        issueDate: '2026-12-18',
        dueDate: '2027-01-17',
        transactionCurrency: biz1.defaultCurrency,
        exchangeRate: '1',
        items: [makeLine('Provincial Implementation Fee', '1000', [persistedTax!], '1')],
      }).id,
    );
    expect(inv.additionalTaxTotal).toBe('50.00');
    expect(inv.grandTotal).toBe('1050.00');
    const invPdfText = extractPdfText(
      await renderSalesDocumentPdf(demoStore.buildPdfPayloadForDemo(biz1.id, 'invoice', inv.id)),
    );
    expect(invPdfText).toContain('Provincial Service Levy');
    expect(invPdfText).toContain('1,050.00');

    // Updating custom tax rate later does NOT mutate already-issued invoice snapshot
    const updatedTax = demoStore.upsertTaxRate(biz1.id, {
      ...customTaxInput,
      id: createdTax.id,
      ratePercent: '8',
    });
    expect(Number(updatedTax.ratePercent)).toBe(8);

    const historicalInv = demoStore.getInvoice(biz1.id, inv.id);
    expect(historicalInv.additionalTaxTotal).toBe('50.00');
    expect(historicalInv.grandTotal).toBe('1050.00');
    expect(Number(historicalInv.items[0].taxes?.[0]?.ratePercent)).toBe(5);

    // Verify Live Supabase SQL schema & RLS support arbitrary custom taxes + immutable line tax snapshots
    const sql002 = fs.readFileSync(path.resolve('supabase/migrations/002_stage1_business_and_config.sql'), 'utf8');
    const sql004 = fs.readFileSync(path.resolve('supabase/migrations/004_stage1_rls_and_functions.sql'), 'utf8');
    const sql013 = fs.readFileSync(path.resolve('supabase/migrations/013_final_upgrade_multitax_and_onetime_payments.sql'), 'utf8');
    expect(sql002).toMatch(/CREATE TABLE IF NOT EXISTS public\.tax_rates/i);
    expect(sql004).toMatch(/CREATE POLICY tax_rates_insert ON public\.tax_rates/i);
    expect(sql004).toMatch(/CREATE POLICY tax_rates_update ON public\.tax_rates/i);
    expect(sql013).toMatch(/CREATE TABLE IF NOT EXISTS public\.quotation_item_taxes/i);
    expect(sql013).toMatch(/CREATE TABLE IF NOT EXISTS public\.invoice_item_taxes/i);
    expect(sql013).toMatch(/'additional'/i);
  });
});
