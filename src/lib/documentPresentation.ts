import Decimal from 'decimal.js';

export interface PresentationTaxEntry {
  taxName: string;
  taxCode?: string | null;
  taxCategory?: string;
  taxType: string;
  ratePercent: string;
  isCompound?: boolean;
  isWithholding?: boolean;
  taxableAmount?: string;
  taxAmount: string;
}

export interface PresentationItemEntry {
  discountType?: 'none' | 'percent' | 'fixed';
  discountValue?: string;
  discountAmount: string;
  taxRateName?: string | null;
  taxRatePercent: string;
  lineTaxAmount?: string;
  taxes?: PresentationTaxEntry[];
}

export interface PresentationPaymentSummary {
  finalPayable: string;
  netAmountPaid: string;
  creditApplied: string;
  balanceDue: string;
  paymentStatus: string;
  receipts: Array<{
    paymentNumber: string;
    paymentDate: string;
    paymentMethod: string;
    referenceNo?: string | null;
    allocatedAmount: string;
    refundedAmount?: string;
    netAllocatedAmount: string;
  }>;
}

function safeDec(value: string | number | null | undefined): Decimal {
  try {
    return new Decimal(value || 0);
  } catch {
    return new Decimal(0);
  }
}

export function formatPercentClean(raw: string | number | null | undefined): string {
  return safeDec(raw).toFixed(2).replace(/\.?0+$/, '') || '0';
}

export function isPlaceholderNoTaxName(name?: string | null): boolean {
  if (!name) return true;
  const normalized = name.trim().toLowerCase();
  return normalized === '' || normalized === 'no tax' || normalized === 'none' || normalized === 'n/a';
}

export function isRealTaxEntry(tax: {
  taxName?: string | null;
  taxCategory?: string;
  isWithholding?: boolean;
  ratePercent?: string | number | null;
  taxAmount?: string | number | null;
}): boolean {
  if (tax.taxCategory === 'zero_rated' || tax.taxCategory === 'exempt') {
    return true;
  }
  if (tax.isWithholding) {
    return true;
  }
  if (safeDec(tax.ratePercent).gt(0)) {
    return true;
  }
  if (safeDec(tax.taxAmount).abs().gt(0)) {
    return true;
  }
  if (!isPlaceholderNoTaxName(tax.taxName)) {
    return true;
  }
  return false;
}

export function getRealItemTaxes(item: PresentationItemEntry): PresentationTaxEntry[] {
  if (!Array.isArray(item.taxes) || item.taxes.length === 0) return [];
  return item.taxes.filter((t) =>
    isRealTaxEntry({
      taxName: t.taxName,
      taxCategory: t.taxCategory,
      isWithholding: t.isWithholding,
      ratePercent: t.ratePercent,
      taxAmount: t.taxAmount,
    }),
  );
}

export function itemHasApplicableTax(item: PresentationItemEntry): boolean {
  if (Array.isArray(item.taxes) && item.taxes.length > 0) {
    return getRealItemTaxes(item).length > 0;
  }
  if (safeDec(item.taxRatePercent).gt(0)) return true;
  if (safeDec(item.lineTaxAmount).abs().gt(0)) return true;
  if (!isPlaceholderNoTaxName(item.taxRateName)) return true;
  return false;
}

export interface TaxPresentationResult<T extends PresentationTaxEntry> {
  showTaxColumn: boolean;
  visibleTaxLines: T[];
  positiveTaxLines: T[];
  withholdingTaxLines: T[];
  showTaxSummary: boolean;
  showTaxableAmount: boolean;
  hasWithholdingSection: boolean;
  showAdditionalTaxTotal: boolean;
  computedAdditionalTax: Decimal;
  computedWithholding: Decimal;
}

export function resolveTaxPresentation<T extends PresentationTaxEntry>(
  items: PresentationItemEntry[],
  taxLines: T[],
  taxTotal: string,
  withholdingTotal?: string,
  additionalTaxTotal?: string,
): TaxPresentationResult<T> {
  const visibleTaxLines = taxLines.filter((tl) =>
    isRealTaxEntry({
      taxName: tl.taxName,
      taxCategory: tl.taxCategory,
      isWithholding: tl.isWithholding || tl.taxType === 'withholding',
      ratePercent: tl.ratePercent,
      taxAmount: tl.taxAmount,
    }),
  );

  const withholdingTaxLines = visibleTaxLines.filter((tl) => Boolean(tl.isWithholding || tl.taxType === 'withholding'));
  const positiveTaxLines = visibleTaxLines.filter((tl) => !(tl.isWithholding || tl.taxType === 'withholding'));

  const computedWithholding =
    withholdingTotal !== undefined
      ? safeDec(withholdingTotal).abs()
      : withholdingTaxLines.reduce((acc, tl) => acc.plus(safeDec(tl.taxAmount).abs()), new Decimal(0));

  const computedAdditionalTax =
    additionalTaxTotal !== undefined
      ? safeDec(additionalTaxTotal)
      : positiveTaxLines.reduce((acc, tl) => acc.plus(safeDec(tl.taxAmount)), new Decimal(0));

  const hasWithholdingSection = computedWithholding.gt(0) || withholdingTaxLines.length > 0;
  const anyItemHasTax = items.some((it) => itemHasApplicableTax(it));
  const showTaxSummary =
    visibleTaxLines.length > 0 || safeDec(taxTotal).abs().gt(0) || hasWithholdingSection;
  const showTaxColumn = anyItemHasTax;
  const showTaxableAmount = showTaxSummary;
  const showAdditionalTaxTotal = positiveTaxLines.length > 1;

  return {
    showTaxColumn,
    visibleTaxLines,
    positiveTaxLines,
    withholdingTaxLines,
    showTaxSummary,
    showTaxableAmount,
    hasWithholdingSection,
    showAdditionalTaxTotal,
    computedAdditionalTax,
    computedWithholding,
  };
}

export interface DiscountPresentationResult {
  hasDiscount: boolean;
  showDiscountColumn: boolean;
  summaryDiscountLabel: string;
}

export function resolveDiscountPresentation(
  items: PresentationItemEntry[],
  discountTotal: string,
): DiscountPresentationResult {
  const totalDisc = safeDec(discountTotal);
  const discountedItems = items.filter((it) => safeDec(it.discountAmount).gt(0));
  const hasDiscount = totalDisc.gt(0) || discountedItems.length > 0;

  let summaryDiscountLabel = 'Discount';
  if (hasDiscount && discountedItems.length > 0 && discountedItems.length === items.length) {
    const allPercent = discountedItems.every((it) => it.discountType === 'percent' && safeDec(it.discountValue).gt(0));
    if (allPercent) {
      const uniqueRates = new Set(discountedItems.map((it) => formatPercentClean(it.discountValue)));
      if (uniqueRates.size === 1) {
        const [rate] = Array.from(uniqueRates);
        summaryDiscountLabel = `Discount (${rate}%)`;
      }
    }
  } else if (hasDiscount && discountedItems.length === 1) {
    const single = discountedItems[0];
    if (single.discountType === 'percent' && safeDec(single.discountValue).gt(0)) {
      summaryDiscountLabel = `Discount (${formatPercentClean(single.discountValue)}%)`;
    }
  }

  return {
    hasDiscount,
    showDiscountColumn: discountedItems.length > 0,
    summaryDiscountLabel,
  };
}

export type PaymentPresentationMode = 'paid' | 'partial' | 'unpaid';

export interface PaymentPresentationResult {
  mode: PaymentPresentationMode;
  statusLabel: string;
  showPaidToDateRow: boolean;
  showCreditAppliedRow: boolean;
  showBalanceDueRow: boolean;
  showPaidInFullNotice: boolean;
  showReceiptsTable: boolean;
  headerStatusLabel: string;
}

export function resolvePaymentPresentation(
  paymentSummary: PresentationPaymentSummary,
): PaymentPresentationResult {
  const paid = safeDec(paymentSummary.netAmountPaid);
  const credit = safeDec(paymentSummary.creditApplied);
  const balance = safeDec(paymentSummary.balanceDue);
  const rawStatus = String(paymentSummary.paymentStatus || '').toLowerCase();
  const settledAmount = paid.plus(credit);
  const hasReceipts = paymentSummary.receipts.length > 0;

  if (balance.lte(0) && (rawStatus === 'paid' || settledAmount.gt(0))) {
    return {
      mode: 'paid',
      statusLabel: 'Paid',
      showPaidToDateRow: false,
      showCreditAppliedRow: credit.gt(0),
      showBalanceDueRow: false,
      showPaidInFullNotice: true,
      showReceiptsTable: hasReceipts,
      headerStatusLabel: 'Paid',
    };
  }

  if (balance.gt(0) && (paid.gt(0) || credit.gt(0) || rawStatus === 'partially_paid')) {
    const isOverdue = rawStatus === 'overdue';
    return {
      mode: 'partial',
      statusLabel: isOverdue ? 'Overdue' : 'Partially Paid',
      showPaidToDateRow: paid.gt(0),
      showCreditAppliedRow: credit.gt(0),
      showBalanceDueRow: true,
      showPaidInFullNotice: false,
      showReceiptsTable: hasReceipts,
      headerStatusLabel: isOverdue ? 'Overdue' : 'Partially Paid',
    };
  }

  const isOverdue = rawStatus === 'overdue';
  return {
    mode: 'unpaid',
    statusLabel: isOverdue ? 'Overdue' : 'Unpaid',
    showPaidToDateRow: false,
    showCreditAppliedRow: false,
    showBalanceDueRow: true,
    showPaidInFullNotice: false,
    showReceiptsTable: false,
    headerStatusLabel: isOverdue ? 'Overdue' : 'Unpaid',
  };
}

const PAYMENT_DUE_TERMS_RE =
  /\b(net\s*\d+|due\s+(within|on|upon|by|in)|payable\s+(within|on|upon|by|in)|balance\s+due|payment\s+due|days?\s+of\s+(invoice|issue|receipt)|before\s+due)\b/i;

export function termsContainPaymentDueLanguage(terms?: string | null): boolean {
  if (!terms || !terms.trim()) return false;
  return PAYMENT_DUE_TERMS_RE.test(terms);
}

export function buildSharePdfFileName(
  documentType: 'invoice' | 'quotation',
  documentNumber: string,
): string {
  const prefix = documentType === 'invoice' ? 'Invoice' : 'Quotation';
  const cleaned = (documentNumber || 'document')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'document';
  const lowerClean = cleaned.toLowerCase();
  if (lowerClean.startsWith(`${prefix.toLowerCase()}-`)) {
    return `${cleaned}.pdf`;
  }
  return `${prefix}-${cleaned}.pdf`;
}

export function formatWhatsAppPhoneDigits(phone?: string | null): string {
  if (!phone) return '';
  return phone.replace(/\D+/g, '');
}

export function buildWhatsAppHref(text: string, phone?: string | null): string {
  const digits = formatWhatsAppPhoneDigits(phone);
  const base = digits ? `https://wa.me/${digits}` : 'https://wa.me/';
  return `${base}?text=${encodeURIComponent(text)}`;
}
