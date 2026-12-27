import Decimal from 'decimal.js';
import { getCurrencyInfo, getEffectiveDecimalPlaces, roundCurrency, roundToStorageString } from './currency';
import type {
  CreditNote,
  CustomerOrderAdjustment,
  CustomerPayment,
  DerivedInvoiceBalance,
  DerivedInvoiceBalanceDetails,
  DerivedPaymentStatus,
  DerivedPurchaseBillBalance,
  DocumentTaxLine,
  Expense,
  ExpenseCategory,
  Invoice,
  Party,
  PaymentAllocation,
  PaymentRefund,
  Product,
  ProductItemType,
  Project,
  ProjectCost,
  ProjectExpenseLink,
  ProjectInvoiceLink,
  ProjectProfitabilitySummary,
  PurchaseBill,
  PurchaseBillLineItem,
  PurchaseBillLineItemInput,
  Quotation,
  ReportTransactionType,
  RoundingMode,
  SalesLineItem,
  SalesLineItemInput,
  SalesLineItemTax,
  SalesLineItemTaxInput,
  Salesperson,
  TaxCategory,
  TaxableBase,
  VendorPayment,
  VendorPaymentAllocation,
  VendorPaymentRefund,
  VendorReturn,
} from '../types/openbiz';

export interface CalculatedLineResult {
  discountAmount: string;
  lineSubtotal: string;
  additionalTaxAmount: string;
  withholdingAmount: string;
  lineTaxAmount: string;
  lineTotal: string;
  taxes: SalesLineItemTax[];
}

export interface CalculatedDocumentTotals {
  lines: Array<Omit<SalesLineItemInput, 'taxes'> & CalculatedLineResult>;
  taxLines: DocumentTaxLine[];
  subtotal: string;
  discountTotal: string;
  taxableAmount: string;
  additionalTaxTotal: string;
  grossTotal: string;
  withholdingTotal: string;
  taxTotal: string;
  grandTotal: string;
  baseGrandTotal: string;
}

function resolveEffectiveLineTaxes(item: SalesLineItemInput): SalesLineItemTaxInput[] {
  if (item.taxes && item.taxes.length > 0) {
    return item.taxes
      .map((t, idx) => ({ t, idx }))
      .sort((a, b) => (a.t.calculationOrder ?? (a.idx + 1) * 10) - (b.t.calculationOrder ?? (b.idx + 1) * 10) || a.idx - b.idx)
      .map(({ t, idx }) => ({
        ...t,
        calculationOrder: t.calculationOrder ?? (idx + 1) * 10,
        precedingTaxIds: t.precedingTaxIds ?? [],
        taxCategory: t.taxCategory ?? (t.isWithholding || t.taxType === 'withholding' ? 'withholding' : 'standard'),
        taxableBase: t.taxableBase ?? (t.isCompound ? 'gross_with_preceding' : 'line_net'),
        isCompound: Boolean(t.isCompound || t.taxableBase === 'gross_with_preceding'),
        isWithholding: Boolean(t.isWithholding || t.taxType === 'withholding' || t.taxCategory === 'withholding'),
      }));
  }

  const pct = new Decimal(item.taxRatePercent || 0);
  const hasExplicitLegacyTax =
    Boolean(item.taxRateId) ||
    pct.gt(0) ||
    item.taxType === 'withholding' ||
    Boolean(item.taxRateName && item.taxRateName.trim().length > 0);

  if (!hasExplicitLegacyTax) {
    return [];
  }

  const isWht = item.taxType === 'withholding';
  return [
    {
      taxRateId: item.taxRateId ?? null,
      taxName: item.taxRateName?.trim() || (isWht ? 'Withholding Tax' : 'Tax'),
      taxCode: null,
      taxCategory: isWht ? 'withholding' : 'standard',
      taxType: item.taxType,
      taxableBase: 'line_net',
      ratePercent: pct.toString(),
      calculationOrder: 10,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: isWht,
    },
  ];
}

/**
 * Deterministic multi-tax line calculation matching PostgreSQL rpc_issue_quotation / rpc_issue_invoice / rpc_issue_purchase_bill.
 * Supports 0, 1, 2, 3+ ordered taxes per line item, compound bases, zero-rated/exempt 0% preservation, and withholding deductions.
 */
export function calculateSalesLine(
  item: SalesLineItemInput,
  txDecimals: number,
  roundingMode: RoundingMode,
): CalculatedLineResult {
  const qty = new Decimal(item.quantity || 0);
  const price = new Decimal(item.unitPrice || 0);
  const discVal = new Decimal(item.discountValue || 0);

  if (qty.lte(0)) {
    throw new Error(`Quantity must be greater than zero for "${item.description}".`);
  }
  if (price.lt(0) || discVal.lt(0)) {
    throw new Error(`Invalid price or discount on "${item.description}".`);
  }

  const effectiveTaxes = resolveEffectiveLineTaxes(item);
  const byTaxRateId = new Map<string, SalesLineItemTaxInput>();
  for (const t of effectiveTaxes) {
    if (t.taxRateId) byTaxRateId.set(t.taxRateId, t);
  }
  for (const t of effectiveTaxes) {
    const pct = new Decimal(t.ratePercent || 0);
    if (pct.lt(0) || pct.gt(100)) {
      throw new Error(`Invalid tax rate (${t.ratePercent}%) on "${item.description}".`);
    }
    const isWht = Boolean(t.isWithholding || t.taxType === 'withholding' || t.taxCategory === 'withholding');
    const base = t.taxableBase ?? (t.isCompound ? 'gross_with_preceding' : 'line_net');
    const isCompound = Boolean(t.isCompound || base === 'gross_with_preceding');
    if (t.taxType === 'inclusive' && (isCompound || base !== 'line_net')) {
      throw new Error(`Inclusive tax "${t.taxName}" on "${item.description}" cannot be compound or use preceding taxes.`);
    }
    if (isWht && t.taxType === 'inclusive') {
      throw new Error(`Withholding tax "${t.taxName}" on "${item.description}" cannot be inclusive.`);
    }
    if (base === 'preceding_specific') {
      const currentOrder = t.calculationOrder ?? 10;
      for (const pid of t.precedingTaxIds ?? []) {
        if (t.taxRateId && pid === t.taxRateId) {
          throw new Error(`Tax "${t.taxName}" cannot reference itself as a preceding tax.`);
        }
        const ref = byTaxRateId.get(pid);
        if (ref) {
          const refWht = Boolean(ref.isWithholding || ref.taxType === 'withholding' || ref.taxCategory === 'withholding');
          if (refWht) {
            throw new Error(`Tax "${t.taxName}" cannot reference withholding tax "${ref.taxName}" in preceding_specific base.`);
          }
          if ((ref.calculationOrder ?? 10) >= currentOrder) {
            throw new Error(`Tax "${t.taxName}" must run at a higher calculation order than preceding tax "${ref.taxName}".`);
          }
        }
      }
    }
  }

  const gross = qty.times(price);
  let discDec = new Decimal(0);
  if (item.discountType === 'percent') {
    discDec = roundCurrency(gross.times(discVal.div(100)), txDecimals, roundingMode);
  } else if (item.discountType === 'fixed') {
    discDec = roundCurrency(Decimal.min(discVal, gross), txDecimals, roundingMode);
  }

  const net = gross.minus(discDec);

  // Sum inclusive non-withholding taxes on line_net so subtotal can be backed out cleanly.
  const inclNetIndices: number[] = [];
  let inclSumPct = new Decimal(0);
  effectiveTaxes.forEach((t, idx) => {
    const isZeroCat = t.taxCategory === 'zero_rated' || t.taxCategory === 'exempt';
    const isWht = Boolean(t.isWithholding || t.taxType === 'withholding' || t.taxCategory === 'withholding');
    const baseType = t.taxableBase ?? 'line_net';
    if (!isWht && t.taxType === 'inclusive' && baseType === 'line_net' && !isZeroCat) {
      const pct = new Decimal(t.ratePercent || 0);
      if (pct.gt(0)) {
        inclSumPct = inclSumPct.plus(pct);
        inclNetIndices.push(idx);
      }
    }
  });

  const inclTotalDec = roundCurrency(net, txDecimals, roundingMode);
  const subDec = inclSumPct.gt(0)
    ? roundCurrency(inclTotalDec.div(new Decimal(1).plus(inclSumPct.div(100))), txDecimals, roundingMode)
    : inclTotalDec;

  let runningExcl = subDec;
  let addTaxLine = new Decimal(0);
  let whtLine = new Decimal(0);
  const computedByTaxRateId = new Map<string, Decimal>();
  const computedTaxes: SalesLineItemTax[] = [];

  // Track inclusive tax residual when there are inclusive non-withholding taxes on line_net
  const inclTargetTotal = inclSumPct.gt(0) ? inclTotalDec.minus(subDec) : new Decimal(0);
  let inclAccumulated = new Decimal(0);
  const lastInclIdx = inclNetIndices.length > 0 ? inclNetIndices[inclNetIndices.length - 1] : -1;

  effectiveTaxes.forEach((t, idx) => {
    const isWht = Boolean(t.isWithholding || t.taxType === 'withholding' || t.taxCategory === 'withholding');
    const taxCategory: TaxCategory = t.taxCategory ?? (isWht ? 'withholding' : 'standard');
    const isZeroCat = taxCategory === 'zero_rated' || taxCategory === 'exempt';
    const effectiveRate = isZeroCat ? new Decimal(0) : new Decimal(t.ratePercent || 0);
    const taxableBase: TaxableBase = t.taxableBase ?? (t.isCompound ? 'gross_with_preceding' : 'line_net');

    let baseDec = subDec;
    if (taxableBase === 'gross_with_preceding' || (t.isCompound && taxableBase === 'line_net')) {
      baseDec = runningExcl;
    } else if (taxableBase === 'preceding_specific') {
      const precSum = (t.precedingTaxIds ?? []).reduce(
        (acc, pid) => acc.plus(computedByTaxRateId.get(pid) ?? 0),
        new Decimal(0),
      );
      baseDec = subDec.plus(precSum);
    }

    let taxAmtAbs: Decimal;
    if (!isWht && t.taxType === 'inclusive' && taxableBase === 'line_net' && !isZeroCat && effectiveRate.gt(0)) {
      if (idx === lastInclIdx) {
        taxAmtAbs = Decimal.max(0, inclTargetTotal.minus(inclAccumulated));
      } else {
        taxAmtAbs = roundCurrency(baseDec.times(effectiveRate.div(100)), txDecimals, roundingMode);
        inclAccumulated = inclAccumulated.plus(taxAmtAbs);
      }
    } else {
      taxAmtAbs = roundCurrency(baseDec.times(effectiveRate.div(100)), txDecimals, roundingMode);
    }

    const taxAmtSigned = isWht ? taxAmtAbs.negated() : taxAmtAbs;
    if (isWht) {
      whtLine = whtLine.plus(taxAmtAbs);
    } else {
      addTaxLine = addTaxLine.plus(taxAmtAbs);
      runningExcl = runningExcl.plus(taxAmtAbs);
      if (t.taxRateId) {
        computedByTaxRateId.set(
          t.taxRateId,
          (computedByTaxRateId.get(t.taxRateId) ?? new Decimal(0)).plus(taxAmtAbs),
        );
      }
    }

    computedTaxes.push({
      id: `line-tax-${idx}`,
      taxRateId: t.taxRateId ?? null,
      taxName: t.taxName,
      taxCode: t.taxCode ?? null,
      taxCategory,
      taxType: t.taxType,
      taxableBase,
      ratePercent: effectiveRate.toFixed(4),
      calculationOrder: t.calculationOrder ?? (idx + 1) * 10,
      precedingTaxIds: t.precedingTaxIds ?? [],
      isCompound: Boolean(t.isCompound || taxableBase === 'gross_with_preceding'),
      isWithholding: isWht,
      taxableAmount: baseDec.toFixed(txDecimals),
      taxAmount: taxAmtSigned.toFixed(txDecimals),
      sortOrder: idx,
    });
  });

  const netTaxDec = addTaxLine.minus(whtLine);
  const totalDec = subDec.plus(netTaxDec);

  return {
    discountAmount: discDec.toFixed(txDecimals),
    lineSubtotal: subDec.toFixed(txDecimals),
    additionalTaxAmount: addTaxLine.toFixed(txDecimals),
    withholdingAmount: whtLine.toFixed(txDecimals),
    lineTaxAmount: netTaxDec.toFixed(txDecimals),
    lineTotal: totalDec.toFixed(txDecimals),
    taxes: computedTaxes,
  };
}

export function calculateDocumentTotals(params: {
  items: SalesLineItemInput[];
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  roundingMode: RoundingMode;
  decimalPlacesOverride?: number | null;
}): CalculatedDocumentTotals {
  const txDecimals = getEffectiveDecimalPlaces(params.transactionCurrency, params.decimalPlacesOverride);
  const baseDecimals = getCurrencyInfo(params.baseCurrency).decimalPlaces;
  const exRate = new Decimal(params.exchangeRate || 1);
  if (exRate.lte(0)) {
    throw new Error('Exchange rate must be greater than zero.');
  }

  let sumSub = new Decimal(0);
  let sumDisc = new Decimal(0);
  let sumAddTax = new Decimal(0);
  let sumWht = new Decimal(0);
  let sumTax = new Decimal(0);
  let sumTot = new Decimal(0);

  const taxMap = new Map<
    string,
    {
      taxRateId: string | null;
      taxName: string;
      taxCode: string | null;
      taxCategory: TaxCategory;
      taxType: SalesLineItemInput['taxType'];
      taxableBase: TaxableBase;
      ratePercent: string;
      calculationOrder: number;
      isCompound: boolean;
      isWithholding: boolean;
      taxable: Decimal;
      tax: Decimal;
    }
  >();

  const calculatedLines = params.items.map((item) => {
    const calc = calculateSalesLine(item, txDecimals, params.roundingMode);
    const subDec = new Decimal(calc.lineSubtotal);
    const discDec = new Decimal(calc.discountAmount);
    const addDec = new Decimal(calc.additionalTaxAmount);
    const whtDec = new Decimal(calc.withholdingAmount);
    const taxDec = new Decimal(calc.lineTaxAmount);
    const totDec = new Decimal(calc.lineTotal);

    sumSub = sumSub.plus(subDec);
    sumDisc = sumDisc.plus(discDec);
    sumAddTax = sumAddTax.plus(addDec);
    sumWht = sumWht.plus(whtDec);
    sumTax = sumTax.plus(taxDec);
    sumTot = sumTot.plus(totDec);

    for (const t of calc.taxes) {
      const pctDec = new Decimal(t.ratePercent || 0);
      const isZeroPreserved = t.taxCategory === 'zero_rated' || t.taxCategory === 'exempt';
      if (pctDec.gt(0) || isZeroPreserved || (item.taxes && item.taxes.length > 0)) {
        const key = `${t.taxRateId || 'custom'}|${t.taxName}|${t.taxCategory}|${t.taxType}|${t.taxableBase}|${pctDec.toFixed(4)}|${t.isWithholding ? 'wht' : 'add'}`;
        const existing = taxMap.get(key);
        if (existing) {
          existing.taxable = existing.taxable.plus(t.taxableAmount);
          existing.tax = existing.tax.plus(t.taxAmount);
        } else {
          taxMap.set(key, {
            taxRateId: t.taxRateId ?? null,
            taxName: t.taxName,
            taxCode: t.taxCode ?? null,
            taxCategory: t.taxCategory,
            taxType: t.taxType,
            taxableBase: t.taxableBase,
            ratePercent: pctDec.toFixed(4),
            calculationOrder: t.calculationOrder,
            isCompound: t.isCompound,
            isWithholding: t.isWithholding,
            taxable: new Decimal(t.taxableAmount),
            tax: new Decimal(t.taxAmount),
          });
        }
      }
    }

    return {
      ...item,
      ...calc,
    };
  });

  const subtotal = roundToStorageString(sumSub, txDecimals, params.roundingMode);
  const discountTotal = roundToStorageString(sumDisc, txDecimals, params.roundingMode);
  const additionalTaxTotal = roundToStorageString(sumAddTax, txDecimals, params.roundingMode);
  const withholdingTotal = roundToStorageString(sumWht, txDecimals, params.roundingMode);
  const grossTotal = roundToStorageString(sumSub.plus(sumAddTax), txDecimals, params.roundingMode);
  const taxTotal = roundToStorageString(sumTax, txDecimals, params.roundingMode);
  const grandTotal = roundToStorageString(sumTot, txDecimals, params.roundingMode);
  const baseGrandTotal = roundToStorageString(sumTot.times(exRate), baseDecimals, params.roundingMode);

  const taxLines: DocumentTaxLine[] = Array.from(taxMap.values())
    .sort((a, b) => a.calculationOrder - b.calculationOrder || a.taxName.localeCompare(b.taxName))
    .map((entry) => ({
      taxRateId: entry.taxRateId,
      taxName: entry.taxName,
      taxCode: entry.taxCode,
      taxCategory: entry.taxCategory,
      taxType: entry.taxType,
      taxableBase: entry.taxableBase,
      ratePercent: entry.ratePercent,
      calculationOrder: entry.calculationOrder,
      isCompound: entry.isCompound,
      isWithholding: entry.isWithholding,
      taxableAmount: roundToStorageString(entry.taxable, txDecimals, params.roundingMode),
      taxAmount: roundToStorageString(entry.tax, txDecimals, params.roundingMode),
      baseTaxableAmount: roundToStorageString(entry.taxable.times(exRate), baseDecimals, params.roundingMode),
      baseTaxAmount: roundToStorageString(entry.tax.times(exRate), baseDecimals, params.roundingMode),
    }));

  return {
    lines: calculatedLines,
    taxLines,
    subtotal,
    discountTotal,
    taxableAmount: subtotal,
    additionalTaxTotal,
    grossTotal,
    withholdingTotal,
    taxTotal,
    grandTotal,
    baseGrandTotal,
  };
}

export function calculatePurchaseBillTotals(params: {
  items: PurchaseBillLineItemInput[];
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  roundingMode: RoundingMode;
  decimalPlacesOverride?: number | null;
}): CalculatedDocumentTotals {
  return calculateDocumentTotals({
    items: params.items.map((item) => ({
      productId: item.productId,
      itemType: item.itemType,
      sku: item.sku,
      description: item.description,
      quantity: item.quantity,
      unitId: item.unitId,
      unitSymbol: item.unitSymbol,
      unitPrice: item.unitCost,
      discountType: item.discountType,
      discountValue: item.discountValue,
      taxRateId: item.taxRateId,
      taxRateName: item.taxRateName,
      taxType: item.taxType,
      taxRatePercent: item.taxRatePercent,
      taxes: item.taxes,
    })),
    transactionCurrency: params.transactionCurrency,
    baseCurrency: params.baseCurrency,
    exchangeRate: params.exchangeRate,
    roundingMode: params.roundingMode,
    decimalPlacesOverride: params.decimalPlacesOverride,
  });
}

export interface InvoiceLedgerInputs {
  payments?: CustomerPayment[];
  refunds?: PaymentRefund[];
  creditNotes?: CreditNote[];
  customerAdjustments?: CustomerOrderAdjustment[];
}

export interface PurchaseBillLedgerInputs {
  vendorPayments?: VendorPayment[];
  vendorRefunds?: VendorPaymentRefund[];
  vendorReturns?: VendorReturn[];
}

/**
 * Authoritative Stage 3 derived invoice balance helper (mirrors SQL v_invoice_balances).
 * Never stored mutably on Invoice rows; derives from payment_allocations, recorded refund_allocations, and issued credit_notes.
 */
export function deriveInvoiceBalanceDetails(
  invoice: Pick<Invoice, 'id' | 'status' | 'dueDate' | 'grandTotal' | 'transactionCurrency'>,
  ledger?: InvoiceLedgerInputs,
  asOfIsoDate?: string,
  decimalPlacesOverride?: number | null,
): DerivedInvoiceBalanceDetails {
  const decimals = getEffectiveDecimalPlaces(invoice.transactionCurrency, decimalPlacesOverride);
  const zero = new Decimal(0).toFixed(decimals);
  const grand = new Decimal(invoice.grandTotal || 0);
  const today = asOfIsoDate || new Date().toISOString().slice(0, 10);

  let grossPaidDec = new Decimal(0);
  for (const payment of ledger?.payments || []) {
    for (const alloc of payment.allocations) {
      if (alloc.invoiceId === invoice.id) {
        grossPaidDec = grossPaidDec.plus(alloc.allocatedAmount || 0);
      }
    }
  }

  let refundedAllocDec = new Decimal(0);
  for (const refund of ledger?.refunds || []) {
    if (refund.status !== 'recorded') continue;
    for (const ra of refund.allocations) {
      if (ra.invoiceId === invoice.id) {
        refundedAllocDec = refundedAllocDec.plus(ra.refundedAmount || 0);
      }
    }
  }

  const netPaidDec = Decimal.max(0, grossPaidDec.minus(refundedAllocDec));

  let creditAppliedDec = new Decimal(0);
  for (const cn of ledger?.creditNotes || []) {
    if (cn.status === 'issued' && cn.invoiceId === invoice.id) {
      creditAppliedDec = creditAppliedDec.plus(cn.totalAmount || 0);
    }
  }

  // Standalone customer adjustments (no linked credit note) directly reduce receivable balance.
  // Credit-note-backed adjustments (creditNoteId != null) are already counted in creditApplied above.
  let adjustmentAppliedDec = new Decimal(0);
  for (const adj of ledger?.customerAdjustments || []) {
    if (adj.status === 'recorded' && adj.invoiceId === invoice.id && !adj.creditNoteId) {
      adjustmentAppliedDec = adjustmentAppliedDec.plus(adj.adjustmentAmount || 0);
    }
  }

  if (invoice.status === 'cancelled') {
    return {
      invoiceId: invoice.id,
      grossPaid: grossPaidDec.toFixed(decimals),
      refundedAllocated: refundedAllocDec.toFixed(decimals),
      netAmountPaid: netPaidDec.toFixed(decimals),
      creditApplied: creditAppliedDec.toFixed(decimals),
      adjustmentApplied: adjustmentAppliedDec.toFixed(decimals),
      balanceDue: zero,
      paymentStatus: 'cancelled',
    };
  }
  if (invoice.status === 'draft') {
    return {
      invoiceId: invoice.id,
      grossPaid: zero,
      refundedAllocated: zero,
      netAmountPaid: zero,
      creditApplied: zero,
      adjustmentApplied: zero,
      balanceDue: grand.toFixed(decimals),
      paymentStatus: 'draft',
    };
  }

  const settledDec = netPaidDec.plus(creditAppliedDec).plus(adjustmentAppliedDec);
  const balanceDueDec = grand.minus(settledDec);
  let paymentStatus: DerivedPaymentStatus;
  if (balanceDueDec.lte(0)) {
    paymentStatus = 'paid';
  } else if (invoice.dueDate && invoice.dueDate < today) {
    paymentStatus = 'overdue';
  } else if (settledDec.gt(0)) {
    paymentStatus = 'partially_paid';
  } else {
    paymentStatus = 'unpaid';
  }

  return {
    invoiceId: invoice.id,
    grossPaid: grossPaidDec.toFixed(decimals),
    refundedAllocated: refundedAllocDec.toFixed(decimals),
    netAmountPaid: netPaidDec.toFixed(decimals),
    creditApplied: creditAppliedDec.toFixed(decimals),
    adjustmentApplied: adjustmentAppliedDec.toFixed(decimals),
    balanceDue: Decimal.max(0, balanceDueDec).toFixed(decimals),
    paymentStatus,
  };
}

/**
 * Preserves Stage 2 4-field return shape while supporting optional Stage 3 ledger inputs.
 */
export function deriveInvoiceBalance(
  invoice: Pick<Invoice, 'id' | 'status' | 'dueDate' | 'grandTotal' | 'transactionCurrency'>,
  asOfOrLedger?: string | InvoiceLedgerInputs,
  asOfIsoDate?: string,
): DerivedInvoiceBalance {
  const ledger = typeof asOfOrLedger === 'object' ? asOfOrLedger : undefined;
  const resolvedDate = typeof asOfOrLedger === 'string' ? asOfOrLedger : asOfIsoDate;
  const details = deriveInvoiceBalanceDetails(invoice, ledger, resolvedDate);
  return {
    invoiceId: details.invoiceId,
    netAmountPaid: details.netAmountPaid,
    balanceDue: details.balanceDue,
    paymentStatus: details.paymentStatus,
  };
}

/**
 * Authoritative Stage 3 derived vendor purchase bill balance helper (mirrors SQL v_purchase_bill_balances).
 */
export function derivePurchaseBillBalance(
  bill: Pick<PurchaseBill, 'id' | 'status' | 'dueDate' | 'grandTotal' | 'transactionCurrency'>,
  ledger?: PurchaseBillLedgerInputs,
  asOfIsoDate?: string,
  decimalPlacesOverride?: number | null,
): DerivedPurchaseBillBalance {
  const decimals = getEffectiveDecimalPlaces(bill.transactionCurrency, decimalPlacesOverride);
  const zero = new Decimal(0).toFixed(decimals);
  const grand = new Decimal(bill.grandTotal || 0);
  const today = asOfIsoDate || new Date().toISOString().slice(0, 10);

  let grossPaidDec = new Decimal(0);
  for (const vp of ledger?.vendorPayments || []) {
    for (const alloc of vp.allocations) {
      if (alloc.purchaseBillId === bill.id) {
        grossPaidDec = grossPaidDec.plus(alloc.allocatedAmount || 0);
      }
    }
  }

  let refundedAllocDec = new Decimal(0);
  for (const vr of ledger?.vendorRefunds || []) {
    if (vr.status !== 'recorded') continue;
    for (const ra of vr.allocations) {
      if (ra.purchaseBillId === bill.id) {
        refundedAllocDec = refundedAllocDec.plus(ra.refundedAmount || 0);
      }
    }
  }

  let acceptedCreditDec = new Decimal(0);
  for (const vret of ledger?.vendorReturns || []) {
    if (vret.purchaseBillId !== bill.id || vret.status !== 'recorded') continue;
    if (vret.decision !== 'accepted' && vret.decision !== 'refused') {
      throw new Error(`Invalid vendor return decision: ${String(vret.decision)}`);
    }
    if (vret.decision === 'accepted') {
      acceptedCreditDec = acceptedCreditDec.plus(vret.agreedCreditAmount || 0);
    }
  }

  const netPaidDec = Decimal.max(0, grossPaidDec.minus(refundedAllocDec));

  if (bill.status === 'cancelled') {
    return {
      purchaseBillId: bill.id,
      grossPaid: grossPaidDec.toFixed(decimals),
      refundedAllocated: refundedAllocDec.toFixed(decimals),
      netAmountPaid: netPaidDec.toFixed(decimals),
      balanceDue: zero,
      paymentStatus: 'cancelled',
    };
  }
  if (bill.status === 'draft') {
    return {
      purchaseBillId: bill.id,
      grossPaid: zero,
      refundedAllocated: zero,
      netAmountPaid: zero,
      balanceDue: grand.toFixed(decimals),
      paymentStatus: 'draft',
    };
  }

  const balanceDueDec = grand.minus(netPaidDec).minus(acceptedCreditDec);
  let paymentStatus: DerivedPaymentStatus;
  if (balanceDueDec.lte(0)) {
    paymentStatus = 'paid';
  } else if (bill.dueDate && bill.dueDate < today) {
    paymentStatus = 'overdue';
  } else if (netPaidDec.gt(0) || acceptedCreditDec.gt(0)) {
    paymentStatus = 'partially_paid';
  } else {
    paymentStatus = 'unpaid';
  }

  return {
    purchaseBillId: bill.id,
    grossPaid: grossPaidDec.toFixed(decimals),
    refundedAllocated: refundedAllocDec.toFixed(decimals),
    netAmountPaid: netPaidDec.toFixed(decimals),
    balanceDue: Decimal.max(0, balanceDueDec).toFixed(decimals),
    paymentStatus,
  };
}

export function getCustomerPaymentMetrics(
  payment: CustomerPayment,
  refunds: PaymentRefund[],
  decimalPlacesOverride?: number | null,
) {
  const decimals = getEffectiveDecimalPlaces(payment.transactionCurrency, decimalPlacesOverride);
  const total = new Decimal(payment.amount || 0);
  const allocated = payment.allocations.reduce((acc, a) => acc.plus(a.allocatedAmount || 0), new Decimal(0));
  const activeRefunds = refunds.filter((r) => r.originalPaymentId === payment.id && r.status === 'recorded');
  const totalRefunded = activeRefunds.reduce((acc, r) => acc.plus(r.amount || 0), new Decimal(0));
  const unallocatedRefunded = activeRefunds.reduce(
    (acc, r) => acc.plus(r.unallocatedRefundAmount || 0),
    new Decimal(0),
  );
  const allocatedRefunded = totalRefunded.minus(unallocatedRefunded);
  const availableToAllocate = Decimal.max(0, total.minus(allocated).minus(unallocatedRefunded));
  const availableToRefund = Decimal.max(0, total.minus(totalRefunded));

  return {
    allocatedTotal: allocated.toFixed(decimals),
    totalRefunded: totalRefunded.toFixed(decimals),
    allocatedRefunded: allocatedRefunded.toFixed(decimals),
    unallocatedRefunded: unallocatedRefunded.toFixed(decimals),
    availableToAllocate: availableToAllocate.toFixed(decimals),
    availableToRefund: availableToRefund.toFixed(decimals),
  };
}

export function getAllocationRefundableRemaining(
  allocation: PaymentAllocation,
  refunds: PaymentRefund[],
  currencyCode: string,
  decimalPlacesOverride?: number | null,
): string {
  const decimals = getEffectiveDecimalPlaces(currencyCode, decimalPlacesOverride);
  const refunded = refunds
    .filter((r) => r.originalPaymentId === allocation.paymentId && r.status === 'recorded')
    .flatMap((r) => r.allocations)
    .filter((ra) => ra.originalPaymentAllocationId === allocation.id)
    .reduce((acc, ra) => acc.plus(ra.refundedAmount || 0), new Decimal(0));
  return Decimal.max(0, new Decimal(allocation.allocatedAmount || 0).minus(refunded)).toFixed(decimals);
}

export function getVendorPaymentMetrics(
  payment: VendorPayment,
  refunds: VendorPaymentRefund[],
  decimalPlacesOverride?: number | null,
) {
  const decimals = getEffectiveDecimalPlaces(payment.transactionCurrency, decimalPlacesOverride);
  const total = new Decimal(payment.amount || 0);
  const allocated = payment.allocations.reduce((acc, a) => acc.plus(a.allocatedAmount || 0), new Decimal(0));
  const activeRefunds = refunds.filter((r) => r.originalVendorPaymentId === payment.id && r.status === 'recorded');
  const totalRefunded = activeRefunds.reduce((acc, r) => acc.plus(r.amount || 0), new Decimal(0));
  const unallocatedRefunded = activeRefunds.reduce(
    (acc, r) => acc.plus(r.unallocatedRefundAmount || 0),
    new Decimal(0),
  );
  const allocatedRefunded = totalRefunded.minus(unallocatedRefunded);
  const availableToAllocate = Decimal.max(0, total.minus(allocated).minus(unallocatedRefunded));
  const availableToRefund = Decimal.max(0, total.minus(totalRefunded));

  return {
    allocatedTotal: allocated.toFixed(decimals),
    totalRefunded: totalRefunded.toFixed(decimals),
    allocatedRefunded: allocatedRefunded.toFixed(decimals),
    unallocatedRefunded: unallocatedRefunded.toFixed(decimals),
    availableToAllocate: availableToAllocate.toFixed(decimals),
    availableToRefund: availableToRefund.toFixed(decimals),
  };
}

export function getVendorAllocationRefundableRemaining(
  allocation: VendorPaymentAllocation,
  refunds: VendorPaymentRefund[],
  currencyCode: string,
  decimalPlacesOverride?: number | null,
): string {
  const decimals = getEffectiveDecimalPlaces(currencyCode, decimalPlacesOverride);
  const refunded = refunds
    .filter((r) => r.originalVendorPaymentId === allocation.vendorPaymentId && r.status === 'recorded')
    .flatMap((r) => r.allocations)
    .filter((ra) => ra.originalVendorPaymentAllocationId === allocation.id)
    .reduce((acc, ra) => acc.plus(ra.refundedAmount || 0), new Decimal(0));
  return Decimal.max(0, new Decimal(allocation.allocatedAmount || 0).minus(refunded)).toFixed(decimals);
}

export function buildSalesLineItemsFromInputs(
  businessId: string,
  calculated: CalculatedDocumentTotals,
  makeId: () => string,
): SalesLineItem[] {
  return calculated.lines.map((l, idx) => {
    const firstTax = l.taxes[0] ?? null;
    const taxNamesSummary = l.taxes.length > 1
      ? l.taxes.map((t) => `${t.taxName} (${Number(t.ratePercent)}%)`).join(' + ')
      : (l.taxRateName ?? firstTax?.taxName ?? null);
    return {
      id: makeId(),
      businessId,
      lineOrder: idx,
      productId: l.productId ?? null,
      itemType: l.itemType,
      sku: l.sku?.trim() || null,
      description: l.description.trim(),
      quantity: l.quantity,
      unitId: l.unitId ?? null,
      unitSymbol: l.unitSymbol ?? null,
      unitPrice: l.unitPrice,
      discountType: l.discountType,
      discountValue: l.discountValue || '0',
      discountAmount: l.discountAmount,
      taxRateId: l.taxRateId ?? firstTax?.taxRateId ?? null,
      taxRateName: taxNamesSummary,
      taxType: l.taxType ?? firstTax?.taxType ?? 'exclusive',
      taxRatePercent: l.taxRatePercent || firstTax?.ratePercent || '0',
      taxes: l.taxes.map((t, tIdx) => ({ ...t, id: makeId(), sortOrder: tIdx })),
      lineSubtotal: l.lineSubtotal,
      lineTaxAmount: l.lineTaxAmount,
      lineTotal: l.lineTotal,
    };
  });
}

export function buildPurchaseBillLineItemsFromInputs(
  businessId: string,
  calculated: CalculatedDocumentTotals,
  makeId: () => string,
): PurchaseBillLineItem[] {
  return calculated.lines.map((l, idx) => {
    const firstTax = l.taxes[0] ?? null;
    const taxNamesSummary = l.taxes.length > 1
      ? l.taxes.map((t) => `${t.taxName} (${Number(t.ratePercent)}%)`).join(' + ')
      : (l.taxRateName ?? firstTax?.taxName ?? null);
    return {
      id: makeId(),
      businessId,
      lineOrder: idx,
      productId: l.productId ?? null,
      itemType: l.itemType,
      sku: l.sku?.trim() || null,
      description: l.description.trim(),
      quantity: l.quantity,
      unitId: l.unitId ?? null,
      unitSymbol: l.unitSymbol ?? null,
      unitCost: l.unitPrice,
      discountType: l.discountType,
      discountValue: l.discountValue || '0',
      discountAmount: l.discountAmount,
      taxRateId: l.taxRateId ?? firstTax?.taxRateId ?? null,
      taxRateName: taxNamesSummary,
      taxType: l.taxType ?? firstTax?.taxType ?? 'exclusive',
      taxRatePercent: l.taxRatePercent || firstTax?.ratePercent || '0',
      taxes: l.taxes.map((t, tIdx) => ({ ...t, id: makeId(), sortOrder: tIdx })),
      lineSubtotal: l.lineSubtotal,
      lineTaxAmount: l.lineTaxAmount,
      lineTotal: l.lineTotal,
    };
  });
}

/**
 * Authoritative Stage 4 Project Profitability engine (mirrors SQL v_project_profitability).
 * Strictly separates ex-tax invoiced revenue from cash collected, and derives estimated vs. actual variance,
 * categorized costs, profit, and profit margin % in configured base currency precision.
 */
export function deriveProjectProfitability(params: {
  project: Project;
  baseCurrency: string;
  roundingMode: RoundingMode;
  decimalPlacesOverride?: number | null;
  invoiceLinks: ProjectInvoiceLink[];
  invoices: Invoice[];
  invoiceBalances: Record<string, DerivedInvoiceBalanceDetails>;
  projectCosts: ProjectCost[];
  expenseLinks: ProjectExpenseLink[];
  expenses: Expense[];
  milestones?: import('../types/openbiz').ProjectMilestone[];
  milestoneInvoiceLinks?: import('../types/openbiz').ProjectMilestoneInvoiceLink[];
  today?: string;
}): ProjectProfitabilitySummary {
  const decimals = getEffectiveDecimalPlaces(params.baseCurrency, params.decimalPlacesOverride);
  const { project, roundingMode } = params;
  const today = params.today || new Date().toISOString().slice(0, 10);

  const contractValBase = roundCurrency(
    new Decimal(project.contractValue || 0).times(project.exchangeRate || 1),
    decimals,
    roundingMode,
  );
  const estRevBase = roundCurrency(
    new Decimal(project.estimatedRevenue || 0).times(project.exchangeRate || 1),
    decimals,
    roundingMode,
  );
  const estCostBase = roundCurrency(
    new Decimal(project.estimatedCost || 0).times(project.exchangeRate || 1),
    decimals,
    roundingMode,
  );

  const invMap = new Map(params.invoices.map((i) => [i.id, i]));
  const expMap = new Map(params.expenses.map((e) => [e.id, e]));

  let linkedInvoiceCount = 0;
  let revenueExTax = new Decimal(0);
  let invoicedTaxTotal = new Decimal(0);
  let invoicedGrossTotal = new Decimal(0);
  let cashCollected = new Decimal(0);
  let receivableDue = new Decimal(0);

  for (const link of params.invoiceLinks) {
    if (link.projectId !== project.id) continue;
    const inv = invMap.get(link.invoiceId);
    if (!inv || inv.status !== 'issued') continue;
    linkedInvoiceCount += 1;
    const exRate = new Decimal(inv.exchangeRate || 1);
    const bal = params.invoiceBalances[inv.id];

    revenueExTax = revenueExTax.plus(roundCurrency(new Decimal(inv.subtotal || 0).times(exRate), decimals, roundingMode));
    invoicedTaxTotal = invoicedTaxTotal.plus(
      roundCurrency(new Decimal(inv.taxTotal || 0).times(exRate), decimals, roundingMode),
    );
    invoicedGrossTotal = invoicedGrossTotal.plus(new Decimal(inv.baseGrandTotal || 0));

    const netPaidTx = new Decimal(bal?.netAmountPaid ?? 0);
    const dueTx = new Decimal(bal?.balanceDue ?? inv.grandTotal ?? 0);
    cashCollected = cashCollected.plus(roundCurrency(netPaidTx.times(exRate), decimals, roundingMode));
    receivableDue = receivableDue.plus(roundCurrency(dueTx.times(exRate), decimals, roundingMode));
  }

  let materialsCost = new Decimal(0);
  let installationCost = new Decimal(0);
  let carriageCost = new Decimal(0);
  let labourCost = new Decimal(0);
  let otherCost = new Decimal(0);

  for (const cost of params.projectCosts) {
    if (cost.projectId !== project.id || cost.status !== 'recorded') continue;
    const amt = new Decimal(cost.baseAmount || 0);
    switch (cost.costCategory) {
      case 'materials':
        materialsCost = materialsCost.plus(amt);
        break;
      case 'installation':
        installationCost = installationCost.plus(amt);
        break;
      case 'carriage':
        carriageCost = carriageCost.plus(amt);
        break;
      case 'labour':
        labourCost = labourCost.plus(amt);
        break;
      default:
        otherCost = otherCost.plus(amt);
        break;
    }
  }

  const directCostsTotal = materialsCost
    .plus(installationCost)
    .plus(carriageCost)
    .plus(labourCost)
    .plus(otherCost);

  let linkedExpensesTotal = new Decimal(0);
  for (const link of params.expenseLinks) {
    if (link.projectId !== project.id) continue;
    const exp = expMap.get(link.expenseId);
    if (!exp || exp.status !== 'recorded') continue;
    linkedExpensesTotal = linkedExpensesTotal.plus(new Decimal(exp.baseTotalAmount || 0));
  }

  const actualCost = directCostsTotal.plus(linkedExpensesTotal);
  const costVariance = estCostBase.minus(actualCost);
  const profit = revenueExTax.minus(actualCost);
  const marginPct = revenueExTax.gt(0)
    ? roundCurrency(profit.div(revenueExTax).times(100), 2, roundingMode)
    : new Decimal(0);

  // Milestone rollups (base currency) — strictly separate from earned ex-tax revenue & profit
  const projMilestones = (params.milestones ?? []).filter((m) => m.projectId === project.id);
  const projMsLinks = (params.milestoneInvoiceLinks ?? []).filter((l) => l.projectId === project.id);
  let milestonePlannedTotal = new Decimal(0);
  for (const ms of projMilestones) {
    const rawPlanned =
      ms.amountType === 'percent' && ms.percentageValue && new Decimal(project.contractValue || 0).gt(0)
        ? new Decimal(project.contractValue || 0).times(new Decimal(ms.percentageValue)).div(100)
        : new Decimal(ms.plannedAmount || 0);
    milestonePlannedTotal = milestonePlannedTotal.plus(
      roundCurrency(rawPlanned.times(project.exchangeRate || 1), decimals, roundingMode),
    );
  }
  let milestoneInvoicedTotal = new Decimal(0);
  let milestoneCollectedTotal = new Decimal(0);
  let milestoneOverdueTotal = new Decimal(0);
  for (const ml of projMsLinks) {
    const inv = invMap.get(ml.invoiceId);
    if (!inv || inv.status !== 'issued') continue;
    const exRate = new Decimal(inv.exchangeRate || 1);
    const allocTx = new Decimal(ml.allocatedAmount || 0);
    const grandTx = new Decimal(inv.grandTotal || 0);
    const share = grandTx.gt(0) ? Decimal.min(1, allocTx.div(grandTx)) : new Decimal(0);
    const bal = params.invoiceBalances[inv.id];
    const netPaidTx = new Decimal(bal?.netAmountPaid ?? 0);
    const dueTx = new Decimal(bal?.balanceDue ?? inv.grandTotal ?? 0);

    milestoneInvoicedTotal = milestoneInvoicedTotal.plus(roundCurrency(allocTx.times(exRate), decimals, roundingMode));
    milestoneCollectedTotal = milestoneCollectedTotal.plus(
      roundCurrency(netPaidTx.times(share).times(exRate), decimals, roundingMode),
    );
    if (inv.dueDate && inv.dueDate < today && dueTx.gt(0)) {
      milestoneOverdueTotal = milestoneOverdueTotal.plus(
        roundCurrency(dueTx.times(share).times(exRate), decimals, roundingMode),
      );
    }
  }
  const unbilledContractValue = Decimal.max(0, contractValBase.minus(invoicedGrossTotal));

  return {
    projectId: project.id,
    baseCurrency: params.baseCurrency,
    estimatedRevenueBase: estRevBase.toFixed(decimals),
    estimatedCostBase: estCostBase.toFixed(decimals),
    linkedInvoiceCount,
    revenueExTax: roundToStorageString(revenueExTax, decimals, roundingMode),
    invoicedTaxTotal: roundToStorageString(invoicedTaxTotal, decimals, roundingMode),
    invoicedGrossTotal: roundToStorageString(invoicedGrossTotal, decimals, roundingMode),
    cashCollected: roundToStorageString(cashCollected, decimals, roundingMode),
    receivableDue: roundToStorageString(receivableDue, decimals, roundingMode),
    materialsCost: roundToStorageString(materialsCost, decimals, roundingMode),
    installationCost: roundToStorageString(installationCost, decimals, roundingMode),
    carriageCost: roundToStorageString(carriageCost, decimals, roundingMode),
    labourCost: roundToStorageString(labourCost, decimals, roundingMode),
    otherCost: roundToStorageString(otherCost, decimals, roundingMode),
    directCostsTotal: roundToStorageString(directCostsTotal, decimals, roundingMode),
    linkedExpensesTotal: roundToStorageString(linkedExpensesTotal, decimals, roundingMode),
    actualCost: roundToStorageString(actualCost, decimals, roundingMode),
    costVariance: roundToStorageString(costVariance, decimals, roundingMode),
    profit: roundToStorageString(profit, decimals, roundingMode),
    profitMarginPercent: marginPct.toFixed(2),
    contractValueBase: contractValBase.toFixed(decimals),
    unbilledContractValue: roundToStorageString(unbilledContractValue, decimals, roundingMode),
    milestoneCount: projMilestones.length,
    milestonePlannedTotal: roundToStorageString(milestonePlannedTotal, decimals, roundingMode),
    milestoneInvoicedTotal: roundToStorageString(milestoneInvoicedTotal, decimals, roundingMode),
    milestoneCollectedTotal: roundToStorageString(milestoneCollectedTotal, decimals, roundingMode),
    milestoneOverdueTotal: roundToStorageString(milestoneOverdueTotal, decimals, roundingMode),
  };
}

export interface SalesMonthlyRow {
  period: string;
  invoiceCount: number;
  exTaxBase: string;
  taxBase: string;
  grossBase: string;
  collectedBase: string;
  dueBase: string;
}

export interface ExpenseCategoryReportRow {
  categoryId: string;
  categoryName: string;
  entryCount: number;
  subtotalBase: string;
  taxBase: string;
  totalBase: string;
  sharePercent: string;
}

export interface CustomerReceivableReportRow {
  rowKey: string;
  partyId: string | null;
  customerName: string;
  isOneTime: boolean;
  openInvoiceCount: number;
  overdueInvoiceCount: number;
  totalBilledBase: string;
  totalPaidBase: string;
  balanceDueBase: string;
  overdueBalanceBase: string;
}

export interface VendorPayableReportRow {
  partyId: string;
  vendorName: string;
  openBillCount: number;
  overdueBillCount: number;
  totalBilledBase: string;
  totalPaidBase: string;
  balanceDueBase: string;
  overdueBalanceBase: string;
}

export interface ProductSalesReportRow {
  rowKey: string;
  productId: string | null;
  itemType: ProductItemType;
  sku: string;
  productName: string;
  invoiceCount: number;
  quantitySold: string;
  exTaxBase: string;
  taxBase: string;
  grossBase: string;
}

export interface SalespersonReportRow {
  salespersonId: string;
  name: string;
  email: string | null;
  isActive: boolean;
  commissionRate: string;
  invoiceCount: number;
  revenueExTaxBase: string;
  taxTotalBase: string;
  grossInvoicedBase: string;
  collectedBase: string;
  outstandingBase: string;
  estimatedCommissionBase: string;
  distinctProductsCount: number;
  totalUnitsSold: string;
  quotationCount: number;
  quotedValueBase: string;
}

export interface CrossModuleTransactionRow {
  id: string;
  transactionType: Exclude<ReportTransactionType, 'all'>;
  typeLabel: string;
  date: string;
  createdAt: string;
  documentNumber: string;
  partyId: string | null;
  partyName: string;
  salespersonId: string | null;
  projectId: string | null;
  projectCode: string | null;
  description: string;
  referenceNo: string | null;
  transactionCurrency: string;
  transactionAmount: string;
  baseAmount: string;
  balanceDueBase: string | null;
  direction: 'inflow' | 'outflow' | 'neutral';
  status: string;
}

export interface Stage4BusinessReport {
  baseCurrency: string;
  sales: {
    issuedCount: number;
    draftCount: number;
    cancelledCount: number;
    revenueExTaxBase: string;
    taxTotalBase: string;
    grossInvoicedBase: string;
    collectedBase: string;
    outstandingBase: string;
    monthlyRows: SalesMonthlyRow[];
  };
  expenses: {
    recordedCount: number;
    generalCount: number;
    generalTotalBase: string;
    dailyRegisterCount: number;
    dailyRegisterTotalBase: string;
    totalExpensesBase: string;
    totalPurchasesBilledBase: string;
    categoryRows: ExpenseCategoryReportRow[];
  };
  receivables: {
    totalReceivableBase: string;
    totalOverdueBase: string;
    rows: CustomerReceivableReportRow[];
  };
  payables: {
    totalPayableBase: string;
    totalOverdueBase: string;
    rows: VendorPayableReportRow[];
  };
  topProducts: {
    distinctCount: number;
    totalUnitsSold: string;
    totalExTaxBase: string;
    topProductName: string | null;
    rows: ProductSalesReportRow[];
  };
  salespeople: {
    activeCount: number;
    attributedInvoicesCount: number;
    revenueExTaxBase: string;
    taxTotalBase: string;
    grossInvoicedBase: string;
    collectedBase: string;
    outstandingBase: string;
    totalCommissionBase: string;
    unassignedInvoicesCount: number;
    unassignedRevenueExTaxBase: string;
    unassignedCollectedBase: string;
    selectedSalespersonId: string | null;
    productRows: ProductSalesReportRow[];
    rows: SalespersonReportRow[];
  };
  transactions: {
    totalCount: number;
    inflowBase: string;
    outflowBase: string;
    rows: CrossModuleTransactionRow[];
  };
}

/**
 * Derives Stage 4 & Stage 5 financial reports strictly from actual recorded transactions.
 * Keeps customer receivables and vendor payables completely separate (even for dual-role parties).
 */
export function deriveStage4BusinessReport(params: {
  baseCurrency: string;
  roundingMode: RoundingMode;
  decimalPlacesOverride?: number | null;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  partyId?: string;
  salespersonId?: string;
  productId?: string;
  projectId?: string;
  outstandingOnly?: boolean;
  overdueOnly?: boolean;
  transactionType?: ReportTransactionType;
  minAmount?: string;
  maxAmount?: string;
  parties: Party[];
  invoices: Invoice[];
  invoiceBalances: Record<string, DerivedInvoiceBalanceDetails>;
  purchaseBills: PurchaseBill[];
  purchaseBillBalances: Record<string, DerivedPurchaseBillBalance>;
  expenses: Expense[];
  expenseCategories: ExpenseCategory[];
  quotations?: Quotation[];
  customerPayments?: CustomerPayment[];
  paymentRefunds?: PaymentRefund[];
  creditNotes?: CreditNote[];
  vendorPayments?: VendorPayment[];
  projectCosts?: ProjectCost[];
  projects?: Project[];
  projectInvoiceLinks?: ProjectInvoiceLink[];
  projectExpenseLinks?: ProjectExpenseLink[];
  products?: Product[];
  salespeople?: Salesperson[];
}): Stage4BusinessReport {
  const decimals = getEffectiveDecimalPlaces(params.baseCurrency, params.decimalPlacesOverride);
  const { roundingMode, dateFrom, dateTo } = params;
  const searchLower = params.search?.trim().toLowerCase() || '';
  const filterPartyId = params.partyId && params.partyId !== 'all' ? params.partyId : '';
  const filterSalespersonId = params.salespersonId && params.salespersonId !== 'all' ? params.salespersonId : '';
  const filterProductId = params.productId && params.productId !== 'all' ? params.productId : '';
  const filterProjectId = params.projectId && params.projectId !== 'all' ? params.projectId : '';
  const minAmtDec = params.minAmount?.trim() ? new Decimal(params.minAmount.trim()) : null;
  const maxAmtDec = params.maxAmount?.trim() ? new Decimal(params.maxAmount.trim()) : null;

  const inRange = (isoDate: string) => {
    if (dateFrom && isoDate < dateFrom) return false;
    if (dateTo && isoDate > dateTo) return false;
    return true;
  };

  const partyMap = new Map(params.parties.map((p) => [p.id, p]));
  const expCatMap = new Map(params.expenseCategories.map((c) => [c.id, c]));
  const productMap = new Map((params.products ?? []).map((p) => [p.id, p]));
  const spMap = new Map((params.salespeople ?? []).map((s) => [s.id, s]));
  const projectMap = new Map((params.projects ?? []).map((p) => [p.id, p]));

  const invoiceProjectMap = new Map<string, string>();
  for (const l of params.projectInvoiceLinks ?? []) {
    invoiceProjectMap.set(l.invoiceId, l.projectId);
  }
  const expenseProjectMap = new Map<string, string>();
  for (const l of params.projectExpenseLinks ?? []) {
    expenseProjectMap.set(l.expenseId, l.projectId);
  }

  // 1. Sales Summary, Monthly Breakdown, Product/Service Sales & Salesperson Performance
  let issuedCount = 0;
  let draftCount = 0;
  let cancelledCount = 0;
  let salesExTax = new Decimal(0);
  let salesTax = new Decimal(0);
  let salesGross = new Decimal(0);
  let salesCollected = new Decimal(0);
  let salesDue = new Decimal(0);

  const monthMap = new Map<
    string,
    { count: number; exTax: Decimal; tax: Decimal; gross: Decimal; collected: Decimal; due: Decimal }
  >();

  const recMap = new Map<
    string,
    {
      partyId: string | null;
      customerName: string;
      isOneTime: boolean;
      openInvoiceCount: number;
      overdueInvoiceCount: number;
      totalBilled: Decimal;
      totalPaid: Decimal;
      balanceDue: Decimal;
      overdueBalance: Decimal;
    }
  >();

  const prodAggMap = new Map<
    string,
    {
      productId: string | null;
      itemType: ProductItemType;
      sku: string;
      productName: string;
      invoiceIds: Set<string>;
      quantity: Decimal;
      exTax: Decimal;
      tax: Decimal;
      gross: Decimal;
    }
  >();

  const spAggMap = new Map<
    string,
    {
      salespersonId: string;
      name: string;
      email: string | null;
      isActive: boolean;
      commissionRate: string;
      invoiceCount: number;
      exTax: Decimal;
      tax: Decimal;
      gross: Decimal;
      collected: Decimal;
      due: Decimal;
      productKeys: Set<string>;
      unitsSold: Decimal;
      quotationCount: number;
      quotedValue: Decimal;
    }
  >();

  for (const sp of params.salespeople ?? []) {
    if (filterSalespersonId && sp.id !== filterSalespersonId) continue;
    spAggMap.set(sp.id, {
      salespersonId: sp.id,
      name: sp.name,
      email: sp.email,
      isActive: sp.isActive,
      commissionRate: sp.commissionRate,
      invoiceCount: 0,
      exTax: new Decimal(0),
      tax: new Decimal(0),
      gross: new Decimal(0),
      collected: new Decimal(0),
      due: new Decimal(0),
      productKeys: new Set<string>(),
      unitsSold: new Decimal(0),
      quotationCount: 0,
      quotedValue: new Decimal(0),
    });
  }

  // Separate quotation activity (non-sale; NEVER added to invoice revenue, commissions, or product sales)
  for (const qt of params.quotations ?? []) {
    if (qt.status === 'draft' || qt.status === 'cancelled') continue;
    if (!qt.salespersonId) continue;
    if (!inRange(qt.issueDate)) continue;
    if (filterPartyId && qt.partyId !== filterPartyId) continue;
    if (filterSalespersonId && qt.salespersonId !== filterSalespersonId) continue;
    const sp = spMap.get(qt.salespersonId);
    const spEntry = spAggMap.get(qt.salespersonId) ?? {
      salespersonId: qt.salespersonId,
      name: sp?.name || 'Historical Salesperson',
      email: sp?.email ?? null,
      isActive: sp?.isActive ?? false,
      commissionRate: sp?.commissionRate ?? '0',
      invoiceCount: 0,
      exTax: new Decimal(0),
      tax: new Decimal(0),
      gross: new Decimal(0),
      collected: new Decimal(0),
      due: new Decimal(0),
      productKeys: new Set<string>(),
      unitsSold: new Decimal(0),
      quotationCount: 0,
      quotedValue: new Decimal(0),
    };
    spEntry.quotationCount += 1;
    spEntry.quotedValue = spEntry.quotedValue.plus(new Decimal(qt.baseGrandTotal || 0));
    spAggMap.set(qt.salespersonId, spEntry);
  }

  let unassignedInvoicesCount = 0;
  let unassignedRevExTax = new Decimal(0);
  let unassignedCollected = new Decimal(0);

  for (const inv of params.invoices) {
    if (!inRange(inv.issueDate)) continue;
    if (filterPartyId && inv.partyId !== filterPartyId) continue;
    if (filterSalespersonId && inv.salespersonId !== filterSalespersonId) continue;
    const linkedProjId = invoiceProjectMap.get(inv.id) ?? null;
    if (filterProjectId && linkedProjId !== filterProjectId) continue;

    if (inv.status === 'draft') {
      draftCount += 1;
      continue;
    }
    if (inv.status === 'cancelled') {
      cancelledCount += 1;
      continue;
    }

    issuedCount += 1;
    const exRate = new Decimal(inv.exchangeRate || 1);
    const invExTax = roundCurrency(new Decimal(inv.subtotal || 0).times(exRate), decimals, roundingMode);
    const invTax = roundCurrency(new Decimal(inv.taxTotal || 0).times(exRate), decimals, roundingMode);
    const invGross = new Decimal(inv.baseGrandTotal || 0);
    const bal = params.invoiceBalances[inv.id];
    const invCollected = roundCurrency(new Decimal(bal?.netAmountPaid ?? 0).times(exRate), decimals, roundingMode);
    const invDue = roundCurrency(new Decimal(bal?.balanceDue ?? inv.grandTotal ?? 0).times(exRate), decimals, roundingMode);

    salesExTax = salesExTax.plus(invExTax);
    salesTax = salesTax.plus(invTax);
    salesGross = salesGross.plus(invGross);
    salesCollected = salesCollected.plus(invCollected);
    salesDue = salesDue.plus(invDue);

    const ym = inv.issueDate.slice(0, 7);
    const mEntry = monthMap.get(ym) ?? {
      count: 0,
      exTax: new Decimal(0),
      tax: new Decimal(0),
      gross: new Decimal(0),
      collected: new Decimal(0),
      due: new Decimal(0),
    };
    mEntry.count += 1;
    mEntry.exTax = mEntry.exTax.plus(invExTax);
    mEntry.tax = mEntry.tax.plus(invTax);
    mEntry.gross = mEntry.gross.plus(invGross);
    mEntry.collected = mEntry.collected.plus(invCollected);
    mEntry.due = mEntry.due.plus(invDue);
    monthMap.set(ym, mEntry);

    // Product / service sales lines
    for (const li of inv.items ?? []) {
      if (filterProductId && li.productId !== filterProductId) continue;
      const catalogProd = li.productId ? productMap.get(li.productId) : null;
      const itemName = catalogProd?.name || li.description;
      const itemSku = li.sku || catalogProd?.sku || '';
      if (searchLower) {
        const hay = `${itemName} ${itemSku} ${li.description} ${inv.documentNumber || ''}`.toLowerCase();
        if (!hay.includes(searchLower)) continue;
      }

      const rowKey = li.productId
        ? `prod:${li.productId}`
        : `adhoc:${li.itemType}:${itemSku.toLowerCase()}:${itemName.trim().toLowerCase()}`;
      const existingProd = prodAggMap.get(rowKey) ?? {
        productId: li.productId ?? null,
        itemType: li.itemType,
        sku: itemSku,
        productName: itemName,
        invoiceIds: new Set<string>(),
        quantity: new Decimal(0),
        exTax: new Decimal(0),
        tax: new Decimal(0),
        gross: new Decimal(0),
      };
      existingProd.invoiceIds.add(inv.id);
      existingProd.quantity = existingProd.quantity.plus(li.quantity || 0);
      existingProd.exTax = existingProd.exTax.plus(
        roundCurrency(new Decimal(li.lineSubtotal || 0).times(exRate), decimals, roundingMode),
      );
      existingProd.tax = existingProd.tax.plus(
        roundCurrency(new Decimal(li.lineTaxAmount || 0).times(exRate), decimals, roundingMode),
      );
      existingProd.gross = existingProd.gross.plus(
        roundCurrency(new Decimal(li.lineTotal || 0).times(exRate), decimals, roundingMode),
      );
      prodAggMap.set(rowKey, existingProd);
    }

    // Salesperson attribution
    if (inv.salespersonId) {
      const sp = spMap.get(inv.salespersonId);
      const spEntry = spAggMap.get(inv.salespersonId) ?? {
        salespersonId: inv.salespersonId,
        name: sp?.name || 'Historical Salesperson',
        email: sp?.email ?? null,
        isActive: sp?.isActive ?? false,
        commissionRate: sp?.commissionRate ?? '0',
        invoiceCount: 0,
        exTax: new Decimal(0),
        tax: new Decimal(0),
        gross: new Decimal(0),
        collected: new Decimal(0),
        due: new Decimal(0),
        productKeys: new Set<string>(),
        unitsSold: new Decimal(0),
        quotationCount: 0,
        quotedValue: new Decimal(0),
      };
      spEntry.invoiceCount += 1;
      spEntry.exTax = spEntry.exTax.plus(invExTax);
      spEntry.tax = spEntry.tax.plus(invTax);
      spEntry.gross = spEntry.gross.plus(invGross);
      spEntry.collected = spEntry.collected.plus(invCollected);
      spEntry.due = spEntry.due.plus(invDue);
      for (const li of inv.items ?? []) {
        if (filterProductId && li.productId !== filterProductId) continue;
        const catalogProd = li.productId ? productMap.get(li.productId) : null;
        const itemName = catalogProd?.name || li.description;
        const itemSku = li.sku || catalogProd?.sku || '';
        const rowKey = li.productId
          ? `prod:${li.productId}`
          : `adhoc:${li.itemType}:${itemSku.toLowerCase()}:${itemName.trim().toLowerCase()}`;
        spEntry.productKeys.add(rowKey);
        spEntry.unitsSold = spEntry.unitsSold.plus(li.quantity || 0);
      }
      spAggMap.set(inv.salespersonId, spEntry);
    } else {
      unassignedInvoicesCount += 1;
      unassignedRevExTax = unassignedRevExTax.plus(invExTax);
      unassignedCollected = unassignedCollected.plus(invCollected);
    }

    // Customer Receivables (AR)
    if (invDue.gt(0)) {
      const isOverdue = bal?.paymentStatus === 'overdue';
      if (params.overdueOnly && !isOverdue) continue;

      const party = inv.partyId ? partyMap.get(inv.partyId) : null;
      const isOneTime = !inv.partyId;
      const recName =
        party?.displayName ||
        inv.partySnapshot?.displayName ||
        inv.recipientSnapshot?.displayName ||
        'One-Time Recipient';
      const displayLabel = isOneTime ? `${recName} (One-time · ${inv.documentNumber || 'Draft'})` : recName;

      if (searchLower && !displayLabel.toLowerCase().includes(searchLower)) {
        continue;
      }

      const rowKey = inv.partyId ? `party:${inv.partyId}` : `onetime:${inv.id}`;
      const existing = recMap.get(rowKey) ?? {
        partyId: inv.partyId,
        customerName: displayLabel,
        isOneTime,
        openInvoiceCount: 0,
        overdueInvoiceCount: 0,
        totalBilled: new Decimal(0),
        totalPaid: new Decimal(0),
        balanceDue: new Decimal(0),
        overdueBalance: new Decimal(0),
      };
      existing.openInvoiceCount += 1;
      if (isOverdue) {
        existing.overdueInvoiceCount += 1;
        existing.overdueBalance = existing.overdueBalance.plus(invDue);
      }
      existing.totalBilled = existing.totalBilled.plus(invGross);
      existing.totalPaid = existing.totalPaid.plus(invCollected);
      existing.balanceDue = existing.balanceDue.plus(invDue);
      recMap.set(rowKey, existing);
    }
  }

  const monthlyRows: SalesMonthlyRow[] = Array.from(monthMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([period, m]) => ({
      period,
      invoiceCount: m.count,
      exTaxBase: roundToStorageString(m.exTax, decimals, roundingMode),
      taxBase: roundToStorageString(m.tax, decimals, roundingMode),
      grossBase: roundToStorageString(m.gross, decimals, roundingMode),
      collectedBase: roundToStorageString(m.collected, decimals, roundingMode),
      dueBase: roundToStorageString(m.due, decimals, roundingMode),
    }));

  let totalProductUnits = new Decimal(0);
  let totalProductExTax = new Decimal(0);
  const topProductRows: ProductSalesReportRow[] = Array.from(prodAggMap.entries())
    .map(([rowKey, p]) => {
      totalProductUnits = totalProductUnits.plus(p.quantity);
      totalProductExTax = totalProductExTax.plus(p.exTax);
      return {
        rowKey,
        productId: p.productId,
        itemType: p.itemType,
        sku: p.sku,
        productName: p.productName,
        invoiceCount: p.invoiceIds.size,
        quantitySold: p.quantity.toDecimalPlaces(4).toString(),
        exTaxBase: roundToStorageString(p.exTax, decimals, roundingMode),
        taxBase: roundToStorageString(p.tax, decimals, roundingMode),
        grossBase: roundToStorageString(p.gross, decimals, roundingMode),
      };
    })
    .sort(
      (a, b) =>
        new Decimal(b.exTaxBase).comparedTo(a.exTaxBase) ||
        new Decimal(b.quantitySold).comparedTo(a.quantitySold),
    );

  let spAttributedInvoices = 0;
  let spRevExTax = new Decimal(0);
  let spTaxTotal = new Decimal(0);
  let spGrossTotal = new Decimal(0);
  let spCollected = new Decimal(0);
  let spOutstanding = new Decimal(0);
  let spCommissionTotal = new Decimal(0);
  const salespersonRows: SalespersonReportRow[] = Array.from(spAggMap.values())
    .filter((s) => {
      if (filterSalespersonId) return s.salespersonId === filterSalespersonId;
      if (searchLower) {
        const hay = `${s.name} ${s.email || ''}`.toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    })
    .map((s) => {
      const rateDec = new Decimal(s.commissionRate || 0);
      const commission = roundCurrency(s.exTax.times(rateDec.div(100)), decimals, roundingMode);
      spAttributedInvoices += s.invoiceCount;
      spRevExTax = spRevExTax.plus(s.exTax);
      spTaxTotal = spTaxTotal.plus(s.tax);
      spGrossTotal = spGrossTotal.plus(s.gross);
      spCollected = spCollected.plus(s.collected);
      spOutstanding = spOutstanding.plus(s.due);
      spCommissionTotal = spCommissionTotal.plus(commission);
      return {
        salespersonId: s.salespersonId,
        name: s.name,
        email: s.email,
        isActive: s.isActive,
        commissionRate: rateDec.toFixed(2),
        invoiceCount: s.invoiceCount,
        revenueExTaxBase: roundToStorageString(s.exTax, decimals, roundingMode),
        taxTotalBase: roundToStorageString(s.tax, decimals, roundingMode),
        grossInvoicedBase: roundToStorageString(s.gross, decimals, roundingMode),
        collectedBase: roundToStorageString(s.collected, decimals, roundingMode),
        outstandingBase: roundToStorageString(s.due, decimals, roundingMode),
        estimatedCommissionBase: roundToStorageString(commission, decimals, roundingMode),
        distinctProductsCount: s.productKeys.size,
        totalUnitsSold: s.unitsSold.toDecimalPlaces(4).toString(),
        quotationCount: s.quotationCount,
        quotedValueBase: roundToStorageString(s.quotedValue, decimals, roundingMode),
      };
    })
    .sort((a, b) => new Decimal(b.revenueExTaxBase).comparedTo(a.revenueExTaxBase));

  // 2. Operating Expenses & Category Breakdown
  let expCount = 0;
  let expGeneralCount = 0;
  let expGeneralTotalBase = new Decimal(0);
  let expDailyCount = 0;
  let expDailyTotalBase = new Decimal(0);
  let expTotalBase = new Decimal(0);
  const expGroupMap = new Map<string, { count: number; subtotal: Decimal; tax: Decimal; total: Decimal }>();

  for (const exp of params.expenses) {
    if (exp.status !== 'recorded' || !inRange(exp.expenseDate)) continue;
    if (filterPartyId && exp.partyId !== filterPartyId) continue;
    const expProjId = expenseProjectMap.get(exp.id) ?? null;
    if (filterProjectId && expProjId !== filterProjectId) continue;
    if (searchLower) {
      const catName = expCatMap.get(exp.categoryId)?.name || '';
      const vendorName = exp.partyId ? partyMap.get(exp.partyId)?.displayName || '' : '';
      const hay = `${exp.documentNumber} ${exp.description} ${exp.payeeName || ''} ${exp.notes || ''} ${catName} ${vendorName}`.toLowerCase();
      if (!hay.includes(searchLower)) continue;
    }

    expCount += 1;
    const exRate = new Decimal(exp.exchangeRate || 1);
    const subBase = roundCurrency(new Decimal(exp.subtotal || 0).times(exRate), decimals, roundingMode);
    const taxBase = roundCurrency(new Decimal(exp.taxAmount || 0).times(exRate), decimals, roundingMode);
    const totBase = new Decimal(exp.baseTotalAmount || 0);
    expTotalBase = expTotalBase.plus(totBase);
    if ((exp.source ?? 'general') === 'daily_register') {
      expDailyCount += 1;
      expDailyTotalBase = expDailyTotalBase.plus(totBase);
    } else {
      expGeneralCount += 1;
      expGeneralTotalBase = expGeneralTotalBase.plus(totBase);
    }

    const g = expGroupMap.get(exp.categoryId) ?? {
      count: 0,
      subtotal: new Decimal(0),
      tax: new Decimal(0),
      total: new Decimal(0),
    };
    g.count += 1;
    g.subtotal = g.subtotal.plus(subBase);
    g.tax = g.tax.plus(taxBase);
    g.total = g.total.plus(totBase);
    expGroupMap.set(exp.categoryId, g);
  }

  const categoryRows: ExpenseCategoryReportRow[] = Array.from(expGroupMap.entries())
    .map(([categoryId, g]) => {
      const share = expTotalBase.gt(0)
        ? roundCurrency(g.total.div(expTotalBase).times(100), 2, roundingMode)
        : new Decimal(0);
      return {
        categoryId,
        categoryName: expCatMap.get(categoryId)?.name || 'Uncategorized',
        entryCount: g.count,
        subtotalBase: roundToStorageString(g.subtotal, decimals, roundingMode),
        taxBase: roundToStorageString(g.tax, decimals, roundingMode),
        totalBase: roundToStorageString(g.total, decimals, roundingMode),
        sharePercent: share.toFixed(2),
      };
    })
    .sort((a, b) => new Decimal(b.totalBase).comparedTo(a.totalBase));

  // 3. Vendor Purchase Bills & Separate Vendor Payables
  let totalPurchasesBilled = new Decimal(0);
  const payMap = new Map<
    string,
    {
      partyId: string;
      vendorName: string;
      openBillCount: number;
      overdueBillCount: number;
      totalBilled: Decimal;
      totalPaid: Decimal;
      balanceDue: Decimal;
      overdueBalance: Decimal;
    }
  >();

  for (const bill of params.purchaseBills) {
    if (!inRange(bill.issueDate) || bill.status !== 'issued') continue;
    if (filterPartyId && bill.partyId !== filterPartyId) continue;

    const exRate = new Decimal(bill.exchangeRate || 1);
    const billGross = new Decimal(bill.baseGrandTotal || 0);
    totalPurchasesBilled = totalPurchasesBilled.plus(billGross);

    const bal = params.purchaseBillBalances[bill.id];
    const billPaid = roundCurrency(new Decimal(bal?.netAmountPaid ?? 0).times(exRate), decimals, roundingMode);
    const billDue = roundCurrency(new Decimal(bal?.balanceDue ?? bill.grandTotal ?? 0).times(exRate), decimals, roundingMode);

    if (billDue.gt(0)) {
      const isOverdue = bal?.paymentStatus === 'overdue';
      if (params.overdueOnly && !isOverdue) continue;

      const vendor = partyMap.get(bill.partyId);
      const vendorName = vendor?.displayName || bill.partySnapshot?.displayName || 'Vendor';
      if (searchLower && !vendorName.toLowerCase().includes(searchLower)) continue;

      const existing = payMap.get(bill.partyId) ?? {
        partyId: bill.partyId,
        vendorName,
        openBillCount: 0,
        overdueBillCount: 0,
        totalBilled: new Decimal(0),
        totalPaid: new Decimal(0),
        balanceDue: new Decimal(0),
        overdueBalance: new Decimal(0),
      };
      existing.openBillCount += 1;
      if (isOverdue) {
        existing.overdueBillCount += 1;
        existing.overdueBalance = existing.overdueBalance.plus(billDue);
      }
      existing.totalBilled = existing.totalBilled.plus(billGross);
      existing.totalPaid = existing.totalPaid.plus(billPaid);
      existing.balanceDue = existing.balanceDue.plus(billDue);
      payMap.set(bill.partyId, existing);
    }
  }

  let totalReceivable = new Decimal(0);
  let totalReceivableOverdue = new Decimal(0);
  const receivableRows: CustomerReceivableReportRow[] = Array.from(recMap.entries())
    .map(([rowKey, r]) => {
      totalReceivable = totalReceivable.plus(r.balanceDue);
      totalReceivableOverdue = totalReceivableOverdue.plus(r.overdueBalance);
      return {
        rowKey,
        partyId: r.partyId,
        customerName: r.customerName,
        isOneTime: r.isOneTime,
        openInvoiceCount: r.openInvoiceCount,
        overdueInvoiceCount: r.overdueInvoiceCount,
        totalBilledBase: roundToStorageString(r.totalBilled, decimals, roundingMode),
        totalPaidBase: roundToStorageString(r.totalPaid, decimals, roundingMode),
        balanceDueBase: roundToStorageString(r.balanceDue, decimals, roundingMode),
        overdueBalanceBase: roundToStorageString(r.overdueBalance, decimals, roundingMode),
      };
    })
    .sort((a, b) => new Decimal(b.balanceDueBase).comparedTo(a.balanceDueBase));

  let totalPayable = new Decimal(0);
  let totalPayableOverdue = new Decimal(0);
  const payableRows: VendorPayableReportRow[] = Array.from(payMap.values())
    .map((v) => {
      totalPayable = totalPayable.plus(v.balanceDue);
      totalPayableOverdue = totalPayableOverdue.plus(v.overdueBalance);
      return {
        partyId: v.partyId,
        vendorName: v.vendorName,
        openBillCount: v.openBillCount,
        overdueBillCount: v.overdueBillCount,
        totalBilledBase: roundToStorageString(v.totalBilled, decimals, roundingMode),
        totalPaidBase: roundToStorageString(v.totalPaid, decimals, roundingMode),
        balanceDueBase: roundToStorageString(v.balanceDue, decimals, roundingMode),
        overdueBalanceBase: roundToStorageString(v.overdueBalance, decimals, roundingMode),
      };
    })
    .sort((a, b) => new Decimal(b.balanceDueBase).comparedTo(a.balanceDueBase));

  // 4. Cross-Module Unified Transactions Ledger
  const allTx: CrossModuleTransactionRow[] = [];
  const paymentById = new Map((params.customerPayments ?? []).map((p) => [p.id, p]));

  for (const qt of params.quotations ?? []) {
    const partyName =
      (qt.partyId ? partyMap.get(qt.partyId)?.displayName : null) ||
      qt.partySnapshot?.displayName ||
      qt.recipientSnapshot?.displayName ||
      'One-Time Recipient';
    allTx.push({
      id: `qt:${qt.id}`,
      transactionType: 'quotation',
      typeLabel: 'Quotation',
      date: qt.issueDate,
      createdAt: qt.createdAt,
      documentNumber: qt.documentNumber || 'DRAFT',
      partyId: qt.partyId,
      partyName,
      salespersonId: qt.salespersonId,
      projectId: null,
      projectCode: null,
      description: qt.notes || `${qt.items.length} line items`,
      referenceNo: null,
      transactionCurrency: qt.transactionCurrency,
      transactionAmount: qt.grandTotal,
      baseAmount: qt.baseGrandTotal,
      balanceDueBase: null,
      direction: 'neutral',
      status: qt.status,
    });
  }

  for (const inv of params.invoices) {
    const partyName =
      (inv.partyId ? partyMap.get(inv.partyId)?.displayName : null) ||
      inv.partySnapshot?.displayName ||
      inv.recipientSnapshot?.displayName ||
      'One-Time Recipient';
    const linkedProjId = invoiceProjectMap.get(inv.id) ?? null;
    const proj = linkedProjId ? projectMap.get(linkedProjId) : null;
    const bal = params.invoiceBalances[inv.id];
    const exRate = new Decimal(inv.exchangeRate || 1);
    const balDueBase =
      inv.status === 'issued'
        ? roundToStorageString(new Decimal(bal?.balanceDue ?? inv.grandTotal).times(exRate), decimals, roundingMode)
        : null;
    allTx.push({
      id: `inv:${inv.id}`,
      transactionType: 'invoice',
      typeLabel: 'Sales Invoice',
      date: inv.issueDate,
      createdAt: inv.createdAt,
      documentNumber: inv.documentNumber || 'DRAFT',
      partyId: inv.partyId,
      partyName,
      salespersonId: inv.salespersonId,
      projectId: linkedProjId,
      projectCode: proj?.projectCode ?? null,
      description: inv.notes || `${inv.items.length} line items`,
      referenceNo: null,
      transactionCurrency: inv.transactionCurrency,
      transactionAmount: inv.grandTotal,
      baseAmount: inv.baseGrandTotal,
      balanceDueBase: balDueBase,
      direction: 'inflow',
      status: inv.status === 'issued' && bal ? `${inv.status} · ${bal.paymentStatus}` : inv.status,
    });
  }

  for (const pay of params.customerPayments ?? []) {
    const partyName =
      (pay.partyId ? partyMap.get(pay.partyId)?.displayName : null) ||
      pay.recipientLabel ||
      'One-Time Recipient';
    allTx.push({
      id: `pay:${pay.id}`,
      transactionType: 'customer_payment',
      typeLabel: 'Customer Payment',
      date: pay.paymentDate,
      createdAt: pay.createdAt,
      documentNumber: pay.documentNumber,
      partyId: pay.partyId,
      partyName,
      salespersonId: null,
      projectId: null,
      projectCode: null,
      description: `${pay.paymentMethod.replace(/_/g, ' ')}${pay.notes ? ` · ${pay.notes}` : ''}`,
      referenceNo: pay.referenceNo,
      transactionCurrency: pay.transactionCurrency,
      transactionAmount: pay.amount,
      baseAmount: pay.baseAmount,
      balanceDueBase: null,
      direction: 'inflow',
      status: pay.status,
    });
  }

  for (const ref of params.paymentRefunds ?? []) {
    const orig = paymentById.get(ref.originalPaymentId);
    const partyId = orig?.partyId ?? null;
    const partyName =
      (partyId ? partyMap.get(partyId)?.displayName : null) ||
      orig?.recipientLabel ||
      'One-Time Recipient';
    allTx.push({
      id: `ref:${ref.id}`,
      transactionType: 'payment_refund',
      typeLabel: ref.refundType === 'reversal' ? 'Payment Reversal' : 'Customer Refund',
      date: ref.refundDate,
      createdAt: ref.createdAt,
      documentNumber: ref.refundNumber,
      partyId,
      partyName,
      salespersonId: null,
      projectId: null,
      projectCode: null,
      description: ref.reason,
      referenceNo: ref.referenceNo,
      transactionCurrency: orig?.transactionCurrency || params.baseCurrency,
      transactionAmount: ref.amount,
      baseAmount: ref.baseAmount,
      balanceDueBase: null,
      direction: 'outflow',
      status: ref.status,
    });
  }

  for (const cn of params.creditNotes ?? []) {
    const partyName =
      (cn.partyId ? partyMap.get(cn.partyId)?.displayName : null) ||
      cn.recipientLabel ||
      'One-Time Recipient';
    allTx.push({
      id: `cn:${cn.id}`,
      transactionType: 'credit_note',
      typeLabel: 'Credit Note',
      date: cn.issueDate,
      createdAt: cn.createdAt,
      documentNumber: cn.documentNumber,
      partyId: cn.partyId,
      partyName,
      salespersonId: null,
      projectId: null,
      projectCode: null,
      description: cn.reason,
      referenceNo: null,
      transactionCurrency: cn.transactionCurrency,
      transactionAmount: cn.totalAmount,
      baseAmount: cn.baseTotalAmount,
      balanceDueBase: null,
      direction: 'outflow',
      status: cn.status,
    });
  }

  for (const bill of params.purchaseBills) {
    const partyName = partyMap.get(bill.partyId)?.displayName || bill.partySnapshot?.displayName || 'Vendor';
    const bal = params.purchaseBillBalances[bill.id];
    const exRate = new Decimal(bill.exchangeRate || 1);
    const balDueBase =
      bill.status === 'issued'
        ? roundToStorageString(new Decimal(bal?.balanceDue ?? bill.grandTotal).times(exRate), decimals, roundingMode)
        : null;
    allTx.push({
      id: `pb:${bill.id}`,
      transactionType: 'purchase_bill',
      typeLabel: 'Purchase Bill',
      date: bill.issueDate,
      createdAt: bill.createdAt,
      documentNumber: bill.documentNumber || 'DRAFT',
      partyId: bill.partyId,
      partyName,
      salespersonId: null,
      projectId: null,
      projectCode: null,
      description: bill.vendorBillNumber ? `Vendor Ref ${bill.vendorBillNumber}` : `${bill.items.length} line items`,
      referenceNo: bill.vendorBillNumber,
      transactionCurrency: bill.transactionCurrency,
      transactionAmount: bill.grandTotal,
      baseAmount: bill.baseGrandTotal,
      balanceDueBase: balDueBase,
      direction: 'outflow',
      status: bill.status === 'issued' && bal ? `${bill.status} · ${bal.paymentStatus}` : bill.status,
    });
  }

  for (const vp of params.vendorPayments ?? []) {
    const partyName = partyMap.get(vp.partyId)?.displayName || 'Vendor';
    allTx.push({
      id: `vp:${vp.id}`,
      transactionType: 'vendor_payment',
      typeLabel: 'Vendor Payment',
      date: vp.paymentDate,
      createdAt: vp.createdAt,
      documentNumber: vp.documentNumber,
      partyId: vp.partyId,
      partyName,
      salespersonId: null,
      projectId: null,
      projectCode: null,
      description: `${vp.paymentMethod.replace(/_/g, ' ')}${vp.notes ? ` · ${vp.notes}` : ''}`,
      referenceNo: vp.referenceNo,
      transactionCurrency: vp.transactionCurrency,
      transactionAmount: vp.amount,
      baseAmount: vp.baseAmount,
      balanceDueBase: null,
      direction: 'outflow',
      status: vp.status,
    });
  }

  for (const exp of params.expenses) {
    const catName = expCatMap.get(exp.categoryId)?.name || 'Expense';
    const partyName = exp.partyId ? partyMap.get(exp.partyId)?.displayName || 'Vendor' : 'Direct Spend';
    const linkedProjId = expenseProjectMap.get(exp.id) ?? null;
    const proj = linkedProjId ? projectMap.get(linkedProjId) : null;
    allTx.push({
      id: `exp:${exp.id}`,
      transactionType: 'expense',
      typeLabel: 'Expense',
      date: exp.expenseDate,
      createdAt: exp.createdAt,
      documentNumber: exp.documentNumber,
      partyId: exp.partyId,
      partyName,
      salespersonId: null,
      projectId: linkedProjId,
      projectCode: proj?.projectCode ?? null,
      description: `${catName} · ${exp.description}`,
      referenceNo: exp.referenceNo,
      transactionCurrency: exp.transactionCurrency,
      transactionAmount: exp.totalAmount,
      baseAmount: exp.baseTotalAmount,
      balanceDueBase: null,
      direction: 'outflow',
      status: exp.status,
    });
  }

  for (const pc of params.projectCosts ?? []) {
    const proj = projectMap.get(pc.projectId);
    const partyName = pc.partyId ? partyMap.get(pc.partyId)?.displayName || 'Vendor' : 'Project Direct';
    allTx.push({
      id: `pc:${pc.id}`,
      transactionType: 'project_cost',
      typeLabel: 'Project Cost',
      date: pc.costDate,
      createdAt: pc.createdAt,
      documentNumber: proj?.projectCode || 'PROJECT',
      partyId: pc.partyId,
      partyName,
      salespersonId: null,
      projectId: pc.projectId,
      projectCode: proj?.projectCode ?? null,
      description: `${pc.costCategory} · ${pc.description}`,
      referenceNo: pc.referenceNo,
      transactionCurrency: pc.transactionCurrency,
      transactionAmount: pc.amount,
      baseAmount: pc.baseAmount,
      balanceDueBase: null,
      direction: 'outflow',
      status: pc.status,
    });
  }

  const filteredTransactions = allTx
    .filter((tx) => {
      if (!inRange(tx.date)) return false;
      if (params.transactionType && params.transactionType !== 'all' && tx.transactionType !== params.transactionType) {
        return false;
      }
      if (filterPartyId && tx.partyId !== filterPartyId) return false;
      if (filterSalespersonId && tx.salespersonId !== filterSalespersonId) return false;
      if (filterProjectId && tx.projectId !== filterProjectId) return false;
      if (params.outstandingOnly && (!tx.balanceDueBase || new Decimal(tx.balanceDueBase).lte(0))) return false;
      if (params.overdueOnly && !tx.status.includes('overdue')) return false;

      const amtDec = new Decimal(tx.baseAmount || 0);
      if (minAmtDec && !minAmtDec.isNaN() && amtDec.lt(minAmtDec)) return false;
      if (maxAmtDec && !maxAmtDec.isNaN() && amtDec.gt(maxAmtDec)) return false;

      if (searchLower) {
        const hay = `${tx.documentNumber} ${tx.partyName} ${tx.description} ${tx.referenceNo || ''} ${tx.projectCode || ''} ${tx.typeLabel}`.toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));

  let txInflow = new Decimal(0);
  let txOutflow = new Decimal(0);
  for (const tx of filteredTransactions) {
    if (tx.status.startsWith('cancelled') || tx.status === 'voided' || tx.status === 'reversed' || tx.status === 'draft') {
      continue;
    }
    if (tx.direction === 'inflow') txInflow = txInflow.plus(tx.baseAmount || 0);
    if (tx.direction === 'outflow') txOutflow = txOutflow.plus(tx.baseAmount || 0);
  }

  return {
    baseCurrency: params.baseCurrency,
    sales: {
      issuedCount,
      draftCount,
      cancelledCount,
      revenueExTaxBase: roundToStorageString(salesExTax, decimals, roundingMode),
      taxTotalBase: roundToStorageString(salesTax, decimals, roundingMode),
      grossInvoicedBase: roundToStorageString(salesGross, decimals, roundingMode),
      collectedBase: roundToStorageString(salesCollected, decimals, roundingMode),
      outstandingBase: roundToStorageString(salesDue, decimals, roundingMode),
      monthlyRows,
    },
    expenses: {
      recordedCount: expCount,
      generalCount: expGeneralCount,
      generalTotalBase: roundToStorageString(expGeneralTotalBase, decimals, roundingMode),
      dailyRegisterCount: expDailyCount,
      dailyRegisterTotalBase: roundToStorageString(expDailyTotalBase, decimals, roundingMode),
      totalExpensesBase: roundToStorageString(expTotalBase, decimals, roundingMode),
      totalPurchasesBilledBase: roundToStorageString(totalPurchasesBilled, decimals, roundingMode),
      categoryRows,
    },
    receivables: {
      totalReceivableBase: roundToStorageString(totalReceivable, decimals, roundingMode),
      totalOverdueBase: roundToStorageString(totalReceivableOverdue, decimals, roundingMode),
      rows: receivableRows,
    },
    payables: {
      totalPayableBase: roundToStorageString(totalPayable, decimals, roundingMode),
      totalOverdueBase: roundToStorageString(totalPayableOverdue, decimals, roundingMode),
      rows: payableRows,
    },
    topProducts: {
      distinctCount: topProductRows.length,
      totalUnitsSold: totalProductUnits.toDecimalPlaces(4).toString(),
      totalExTaxBase: roundToStorageString(totalProductExTax, decimals, roundingMode),
      topProductName: topProductRows[0]?.productName ?? null,
      rows: topProductRows,
    },
    salespeople: {
      activeCount: (params.salespeople ?? []).filter((s) => s.isActive).length,
      attributedInvoicesCount: spAttributedInvoices,
      revenueExTaxBase: roundToStorageString(spRevExTax, decimals, roundingMode),
      taxTotalBase: roundToStorageString(spTaxTotal, decimals, roundingMode),
      grossInvoicedBase: roundToStorageString(spGrossTotal, decimals, roundingMode),
      collectedBase: roundToStorageString(spCollected, decimals, roundingMode),
      outstandingBase: roundToStorageString(spOutstanding, decimals, roundingMode),
      totalCommissionBase: roundToStorageString(spCommissionTotal, decimals, roundingMode),
      unassignedInvoicesCount,
      unassignedRevenueExTaxBase: roundToStorageString(unassignedRevExTax, decimals, roundingMode),
      unassignedCollectedBase: roundToStorageString(unassignedCollected, decimals, roundingMode),
      selectedSalespersonId: filterSalespersonId || null,
      productRows: filterSalespersonId ? topProductRows : [],
      rows: salespersonRows,
    },
    transactions: {
      totalCount: filteredTransactions.length,
      inflowBase: roundToStorageString(txInflow, decimals, roundingMode),
      outflowBase: roundToStorageString(txOutflow, decimals, roundingMode),
      rows: filteredTransactions,
    },
  };
}
