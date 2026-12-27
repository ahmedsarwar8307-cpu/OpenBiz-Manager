import Decimal from 'decimal.js';
import { getEffectiveDecimalPlaces } from '../lib/currency';
import { validateBackupBundle } from '../lib/backup';
import {
  calculateDocumentTotals,
  calculatePurchaseBillTotals,
  deriveStage4BusinessReport,
  type Stage4BusinessReport,
} from '../lib/salesMath';
import { deriveProjectActivityTimeline } from '../lib/projectMilestones';
import { buildSharePdfFileName } from '../lib/documentPresentation';
import { isValidEmail } from '../lib/validation';
import { getSupabaseClient } from '../lib/supabase';
import { demoStore } from './demoStore';
import type {
  AuditLogEntry,
  AuditLogQueryParams,
  BackupExportBundle,
  BackupRestoreResult,
  BackupValidationResult,
  Business,
  BusinessInvitationRecord,
  BusinessMemberRecord,
  BusinessSettings,
  BusinessWorkspaceSnapshot,
  CreateBusinessInput,
  CreditNote,
  CreditNoteInput,
  CreditNoteQueryParams,
  CustomerPayment,
  CustomerPaymentInput,
  CustomerPaymentQueryParams,
  DailyExpenseRegister,
  DashboardSummary,
  DashboardSummaryFilter,
  DerivedInvoiceBalanceDetails,
  DerivedPaymentStatus,
  DerivedPurchaseBillBalance,
  DocumentAsset,
  DocumentFileRecord,
  DocumentFooterConfig,
  DocumentHeaderConfig,
  DocumentSequence,
  DocumentTaxLine,
  DocumentTemplate,
  Expense,
  ExpenseCategory,
  ExpenseInput,
  ExpenseQueryParams,
  ExpenseSource,
  InitialPaymentInput,
  SaveDailyExpenseRegisterInput,
  SaveDailyExpenseRegisterResult,
  Invoice,
  InvoiceInput,
  InvoicePaymentReceiptItem,
  InvoicePaymentSummaryData,
  InvoiceQueryParams,
  IssueInvoiceWithPaymentResult,
  MemberStatus,
  ModuleKey,
  OneTimeRecipientSnapshot,
  PaginatedResult,
  Party,
  PartyInput,
  PartyLedgerSummary,
  PartyQueryParams,
  PaymentAllocation,
  PaymentAllocationInput,
  PaymentMethod,
  PaymentRefund,
  PaymentRefundInput,
  PermissionKey,
  Product,
  ProductCategory,
  ProductInput,
  ProductQueryParams,
  Project,
  ProjectActivityEvent,
  ProjectCost,
  ProjectCostCategory,
  ProjectCostInput,
  ProjectDocumentInput,
  ProjectDocumentRecord,
  ProjectDocumentType,
  ProjectExpenseLink,
  ProjectInput,
  ProjectInvoiceLink,
  ProjectMilestone,
  ProjectMilestoneInput,
  ProjectMilestoneInvoiceLink,
  ProjectProfitabilitySummary,
  ProjectQueryParams,
  ProjectStatus,
  PurchaseBill,
  PurchaseBillInput,
  PurchaseBillLineItem,
  PurchaseBillQueryParams,
  Quotation,
  QuotationInput,
  QuotationQueryParams,
  QuotationStatus,
  RefundAllocation,
  RefundType,
  RoleKey,
  RolePermissionRule,
  RoundingMode,
  SalesDocumentType,
  SalesLineItem,
  SalesLineItemTax,
  Salesperson,
  SalespersonInput,
  SalespersonQueryParams,
  SavedFilter,
  Stage5ReportFilters,
  StampSignaturePlacement,
  TaxCategory,
  TaxRate,
  TaxRateInput,
  TaxType,
  TaxableBase,
  Unit,
  VendorPayment,
  VendorPaymentAllocation,
  VendorPaymentAllocationInput,
  VendorPaymentInput,
  VendorPaymentQueryParams,
  VendorPaymentRefund,
  VendorPaymentRefundInput,
  VendorRefundAllocation,
  WorkspaceMode,
  BankReconciliationInput,
  BankReconciliationSession,
  CashBankAccount,
  CashBankAccountInput,
  CashBankMovement,
  CashBankMovementInput,
  CashBankTransferInput,
  CustomerOrderAdjustment,
  CustomerOrderAdjustmentInput,
  InventoryMovement,
  InventoryMovementInput,
  InventoryStockBalance,
  StockDispatch,
  StockDispatchInput,
  VendorReturn,
  VendorReturnInput,
  Warehouse,
  WarehouseInput,
  WarehouseTransferInput,
} from '../types/openbiz';

function requireSupabase() {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Supabase environment variables are not configured.');
  }
  return client;
}

async function fetchAllPages<T>(
  fetchSlice: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
): Promise<T[]> {
  const rows: T[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await fetchSlice(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}

function sanitizePostgrestSearch(raw: string): string {
  return raw.trim().replace(/[,()%*\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToPdfBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'application/pdf' });
}

function mapItemTaxRow(t: Record<string, unknown>): SalesLineItemTax {
  const taxType = (t.tax_type as TaxType) || 'exclusive';
  const ratePercent = String(t.rate_percent ?? '0');
  const isWithholding = Boolean(t.is_withholding ?? taxType === 'withholding');
  return {
    id: String(t.id),
    taxRateId: t.tax_rate_id ? String(t.tax_rate_id) : null,
    taxName: String(t.tax_name ?? 'Tax'),
    taxCode: t.tax_code ? String(t.tax_code) : null,
    taxCategory: (t.tax_category as TaxCategory) ?? (isWithholding ? 'withholding' : Number(ratePercent) === 0 ? 'zero_rated' : 'standard'),
    taxType,
    taxableBase: (t.taxable_base as TaxableBase) ?? (t.is_compound ? 'gross_with_preceding' : 'line_net'),
    ratePercent,
    calculationOrder: Number(t.calculation_order ?? 10),
    precedingTaxIds: Array.isArray(t.preceding_tax_ids) ? t.preceding_tax_ids.map(String) : [],
    isCompound: Boolean(t.is_compound),
    isWithholding,
    taxableAmount: String(t.taxable_amount ?? '0'),
    taxAmount: String(t.tax_amount ?? '0'),
    sortOrder: Number(t.sort_order ?? 0),
  };
}

function deriveDraftTaxLinesFromItems(items: Array<{ taxes?: SalesLineItemTax[]; lineSubtotal: string }>, exchangeRate: string): DocumentTaxLine[] {
  const map = new Map<string, DocumentTaxLine>();
  const fx = new Decimal(exchangeRate || 1);
  for (const it of items) {
    for (const t of it.taxes ?? []) {
      const key = `${t.taxRateId || t.taxName}|${t.ratePercent}|${t.taxType}|${t.isWithholding}`;
      const existing = map.get(key);
      if (existing) {
        existing.taxableAmount = new Decimal(existing.taxableAmount).plus(t.taxableAmount).toFixed(4);
        existing.taxAmount = new Decimal(existing.taxAmount).plus(t.taxAmount).toFixed(4);
        existing.baseTaxableAmount = new Decimal(existing.taxableAmount).times(fx).toFixed(4);
        existing.baseTaxAmount = new Decimal(existing.taxAmount).times(fx).toFixed(4);
      } else {
        const taxableAmt = new Decimal(t.taxableAmount || 0).toFixed(4);
        const taxAmt = new Decimal(t.taxAmount || 0).toFixed(4);
        map.set(key, {
          taxRateId: t.taxRateId ?? null,
          taxName: t.taxName,
          taxCode: t.taxCode ?? null,
          taxCategory: t.taxCategory,
          taxType: t.taxType,
          taxableBase: t.taxableBase,
          ratePercent: t.ratePercent,
          calculationOrder: t.calculationOrder,
          isCompound: t.isCompound,
          isWithholding: t.isWithholding,
          taxableAmount: taxableAmt,
          taxAmount: taxAmt,
          baseTaxableAmount: new Decimal(taxableAmt).times(fx).toFixed(4),
          baseTaxAmount: new Decimal(taxAmt).times(fx).toFixed(4),
        });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => (a.calculationOrder ?? 10) - (b.calculationOrder ?? 10));
}

function mapLineItemRow(row: Record<string, unknown>, itemTaxesKey?: string): SalesLineItem {
  const rawTaxes =
    itemTaxesKey && Array.isArray(row[itemTaxesKey])
      ? (row[itemTaxesKey] as Record<string, unknown>[]).map(mapItemTaxRow).sort((a, b) => a.sortOrder - b.sortOrder)
      : undefined;
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    lineOrder: Number(row.line_order ?? 0),
    productId: row.product_id ? String(row.product_id) : null,
    itemType: row.item_type as SalesLineItem['itemType'],
    sku: row.sku ? String(row.sku) : null,
    description: String(row.description),
    quantity: String(row.quantity),
    unitId: row.unit_id ? String(row.unit_id) : null,
    unitSymbol: row.unit_symbol ? String(row.unit_symbol) : null,
    unitPrice: String(row.unit_price),
    discountType: row.discount_type as SalesLineItem['discountType'],
    discountValue: String(row.discount_value ?? '0'),
    discountAmount: String(row.discount_amount ?? '0'),
    taxRateId: row.tax_rate_id ? String(row.tax_rate_id) : null,
    taxRateName: row.tax_rate_name ? String(row.tax_rate_name) : null,
    taxType: row.tax_type as TaxType,
    taxRatePercent: String(row.tax_rate_percent ?? '0'),
    taxes: rawTaxes && rawTaxes.length > 0 ? rawTaxes : undefined,
    lineSubtotal: String(row.line_subtotal ?? '0'),
    lineTaxAmount: String(row.line_tax_amount ?? '0'),
    lineTotal: String(row.line_total ?? '0'),
  };
}

function mapTaxLineRow(row: Record<string, unknown>): DocumentTaxLine {
  const taxType = row.tax_type as TaxType;
  const ratePercent = String(row.rate_percent ?? '0');
  const isWithholding = Boolean(row.is_withholding ?? taxType === 'withholding');
  return {
    taxRateId: row.tax_rate_id ? String(row.tax_rate_id) : null,
    taxName: String(row.tax_name),
    taxCode: row.tax_code ? String(row.tax_code) : null,
    taxCategory: (row.tax_category as TaxCategory) ?? (isWithholding ? 'withholding' : Number(ratePercent) === 0 ? 'zero_rated' : 'standard'),
    taxType,
    taxableBase: (row.taxable_base as TaxableBase) ?? (row.is_compound ? 'gross_with_preceding' : 'line_net'),
    ratePercent,
    calculationOrder: row.calculation_order != null ? Number(row.calculation_order) : 10,
    isCompound: Boolean(row.is_compound),
    isWithholding,
    taxableAmount: String(row.taxable_amount),
    taxAmount: String(row.tax_amount),
    baseTaxableAmount: row.base_taxable_amount != null ? String(row.base_taxable_amount) : undefined,
    baseTaxAmount: row.base_tax_amount != null ? String(row.base_tax_amount) : undefined,
  };
}

function mapTemplateRow(t: Record<string, unknown>): DocumentTemplate {
  const docType = (t.document_type as DocumentTemplate['documentType']) || 'invoice';
  const rawHeader = (t.header_config as Record<string, unknown> | null) ?? {};
  const rawFooter = (t.footer_config as Record<string, unknown> | null) ?? {};
  return {
    id: String(t.id),
    businessId: String(t.business_id),
    documentType: docType,
    name: String(t.name),
    layoutKey: (t.layout_key as DocumentTemplate['layoutKey']) || 'classic_ledger',
    showLogo: Boolean(t.show_logo ?? true),
    showLetterhead: Boolean(t.show_letterhead ?? false),
    showStamp: Boolean(t.show_stamp ?? false),
    showSignature: Boolean(t.show_signature ?? false),
    headerConfig: {
      customHeading: typeof rawHeader.customHeading === 'string' ? rawHeader.customHeading : '',
      subtitleText: typeof rawHeader.subtitleText === 'string' ? rawHeader.subtitleText : '',
      showTaxId: rawHeader.showTaxId !== false,
      showContact: rawHeader.showContact !== false,
      showCountry: rawHeader.showCountry !== false,
    },
    footerConfig: {
      footerText:
        typeof rawFooter.footerText === 'string'
          ? rawFooter.footerText
          : docType === 'quotation'
            ? 'Thank you for considering our quotation.'
            : 'Thank you for your business.',
      showPageNumbers: rawFooter.showPageNumbers !== false,
    },
    marginTopMm: Number(t.margin_top_mm ?? 15),
    marginRightMm: Number(t.margin_right_mm ?? 15),
    marginBottomMm: Number(t.margin_bottom_mm ?? 15),
    marginLeftMm: Number(t.margin_left_mm ?? 15),
    stampPlacement: (t.stamp_placement as StampSignaturePlacement) || 'totals_left',
    signaturePlacement: (t.signature_placement as StampSignaturePlacement) || 'totals_right',
    isDefault: Boolean(t.is_default),
  };
}

function normalizeRecipientInput(rec?: OneTimeRecipientSnapshot | null): OneTimeRecipientSnapshot {
  const displayName = rec?.displayName?.trim() || '';
  if (!displayName) {
    throw new Error('Recipient name is required when no existing customer is selected.');
  }
  return {
    displayName,
    legalName: rec?.legalName?.trim() || null,
    email: rec?.email?.trim() || null,
    phone: rec?.phone?.trim() || null,
    taxId: rec?.taxId?.trim() || null,
    billingAddress: rec?.billingAddress?.trim() || null,
  };
}

function mapQuotationRow(q: Record<string, unknown>, taxLines: DocumentTaxLine[] = []): Quotation {
  const rawItems = Array.isArray(q.quotation_items) ? (q.quotation_items as Record<string, unknown>[]) : [];
  rawItems.sort((a, b) => Number(a.line_order ?? 0) - Number(b.line_order ?? 0));
  const items = rawItems.map((r) => mapLineItemRow(r, 'quotation_item_taxes'));
  const resolvedTaxLines = taxLines.length > 0 ? taxLines : deriveDraftTaxLinesFromItems(items, String(q.exchange_rate ?? '1'));
  return {
    id: String(q.id),
    businessId: String(q.business_id),
    documentNumber: q.document_number ? String(q.document_number) : null,
    status: q.status as QuotationStatus,
    partyId: q.party_id ? String(q.party_id) : null,
    recipientSnapshot: (q.recipient_snapshot as OneTimeRecipientSnapshot | null) ?? null,
    salespersonId: q.salesperson_id ? String(q.salesperson_id) : null,
    templateId: q.template_id ? String(q.template_id) : null,
    issueDate: String(q.issue_date),
    expiryDate: q.expiry_date ? String(q.expiry_date) : null,
    transactionCurrency: String(q.transaction_currency),
    baseCurrency: String(q.base_currency),
    exchangeRate: String(q.exchange_rate),
    subtotal: String(q.subtotal),
    discountTotal: String(q.discount_total),
    taxableAmount: q.taxable_amount != null ? String(q.taxable_amount) : String(q.subtotal),
    additionalTaxTotal: q.additional_tax_total != null ? String(q.additional_tax_total) : undefined,
    grossTotal: q.gross_total != null ? String(q.gross_total) : undefined,
    withholdingTotal: q.withholding_total != null ? String(q.withholding_total) : undefined,
    taxTotal: String(q.tax_total),
    grandTotal: String(q.grand_total),
    baseGrandTotal: String(q.base_grand_total),
    notes: q.notes ? String(q.notes) : null,
    terms: q.terms ? String(q.terms) : null,
    businessSnapshot: (q.business_snapshot as Quotation['businessSnapshot']) ?? null,
    partySnapshot: (q.party_snapshot as Quotation['partySnapshot']) ?? null,
    convertedInvoiceId: q.converted_invoice_id ? String(q.converted_invoice_id) : null,
    lockedAt: q.locked_at ? String(q.locked_at) : null,
    cancelledAt: q.cancelled_at ? String(q.cancelled_at) : null,
    cancelReason: q.cancel_reason ? String(q.cancel_reason) : null,
    createdAt: String(q.created_at),
    updatedAt: String(q.updated_at),
    items,
    taxLines: resolvedTaxLines,
  };
}

function mapInvoiceRow(inv: Record<string, unknown>, taxLines: DocumentTaxLine[] = []): Invoice {
  const rawItems = Array.isArray(inv.invoice_items) ? (inv.invoice_items as Record<string, unknown>[]) : [];
  rawItems.sort((a, b) => Number(a.line_order ?? 0) - Number(b.line_order ?? 0));
  const items = rawItems.map((r) => mapLineItemRow(r, 'invoice_item_taxes'));
  const resolvedTaxLines = taxLines.length > 0 ? taxLines : deriveDraftTaxLinesFromItems(items, String(inv.exchange_rate ?? '1'));
  return {
    id: String(inv.id),
    businessId: String(inv.business_id),
    documentNumber: inv.document_number ? String(inv.document_number) : null,
    status: inv.status as Invoice['status'],
    partyId: inv.party_id ? String(inv.party_id) : null,
    recipientSnapshot: (inv.recipient_snapshot as OneTimeRecipientSnapshot | null) ?? null,
    salespersonId: inv.salesperson_id ? String(inv.salesperson_id) : null,
    sourceQuotationId: inv.source_quotation_id ? String(inv.source_quotation_id) : null,
    templateId: inv.template_id ? String(inv.template_id) : null,
    issueDate: String(inv.issue_date),
    dueDate: inv.due_date ? String(inv.due_date) : null,
    transactionCurrency: String(inv.transaction_currency),
    baseCurrency: String(inv.base_currency),
    exchangeRate: String(inv.exchange_rate),
    subtotal: String(inv.subtotal),
    discountTotal: String(inv.discount_total),
    taxableAmount: inv.taxable_amount != null ? String(inv.taxable_amount) : String(inv.subtotal),
    additionalTaxTotal: inv.additional_tax_total != null ? String(inv.additional_tax_total) : undefined,
    grossTotal: inv.gross_total != null ? String(inv.gross_total) : undefined,
    withholdingTotal: inv.withholding_total != null ? String(inv.withholding_total) : undefined,
    taxTotal: String(inv.tax_total),
    grandTotal: String(inv.grand_total),
    baseGrandTotal: String(inv.base_grand_total),
    notes: inv.notes ? String(inv.notes) : null,
    terms: inv.terms ? String(inv.terms) : null,
    businessSnapshot: (inv.business_snapshot as Invoice['businessSnapshot']) ?? null,
    partySnapshot: (inv.party_snapshot as Invoice['partySnapshot']) ?? null,
    lockedAt: inv.locked_at ? String(inv.locked_at) : null,
    cancelledAt: inv.cancelled_at ? String(inv.cancelled_at) : null,
    cancelReason: inv.cancel_reason ? String(inv.cancel_reason) : null,
    createdAt: String(inv.created_at),
    updatedAt: String(inv.updated_at),
    items,
    taxLines: resolvedTaxLines,
  };
}

function mapPurchaseBillItemRow(row: Record<string, unknown>): PurchaseBillLineItem {
  const rawTaxes = Array.isArray(row.purchase_bill_item_taxes)
    ? (row.purchase_bill_item_taxes as Record<string, unknown>[]).map(mapItemTaxRow).sort((a, b) => a.sortOrder - b.sortOrder)
    : undefined;
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    lineOrder: Number(row.line_order ?? 0),
    productId: row.product_id ? String(row.product_id) : null,
    itemType: row.item_type as PurchaseBillLineItem['itemType'],
    sku: row.sku ? String(row.sku) : null,
    description: String(row.description),
    quantity: String(row.quantity),
    unitId: row.unit_id ? String(row.unit_id) : null,
    unitSymbol: row.unit_symbol ? String(row.unit_symbol) : null,
    unitCost: String(row.unit_cost),
    discountType: row.discount_type as PurchaseBillLineItem['discountType'],
    discountValue: String(row.discount_value ?? '0'),
    discountAmount: String(row.discount_amount ?? '0'),
    taxRateId: row.tax_rate_id ? String(row.tax_rate_id) : null,
    taxRateName: row.tax_rate_name ? String(row.tax_rate_name) : null,
    taxType: row.tax_type as TaxType,
    taxRatePercent: String(row.tax_rate_percent ?? '0'),
    taxes: rawTaxes && rawTaxes.length > 0 ? rawTaxes : undefined,
    lineSubtotal: String(row.line_subtotal ?? '0'),
    lineTaxAmount: String(row.line_tax_amount ?? '0'),
    lineTotal: String(row.line_total ?? '0'),
  };
}

function mapPurchaseBillRow(pb: Record<string, unknown>, taxLines: DocumentTaxLine[] = []): PurchaseBill {
  const rawItems = Array.isArray(pb.purchase_bill_items) ? (pb.purchase_bill_items as Record<string, unknown>[]) : [];
  rawItems.sort((a, b) => Number(a.line_order ?? 0) - Number(b.line_order ?? 0));
  const items = rawItems.map(mapPurchaseBillItemRow);
  const resolvedTaxLines = taxLines.length > 0 ? taxLines : deriveDraftTaxLinesFromItems(items, String(pb.exchange_rate ?? '1'));
  return {
    id: String(pb.id),
    businessId: String(pb.business_id),
    documentNumber: pb.document_number ? String(pb.document_number) : null,
    vendorBillNumber: pb.vendor_bill_number ? String(pb.vendor_bill_number) : null,
    status: pb.status as PurchaseBill['status'],
    partyId: String(pb.party_id),
    issueDate: String(pb.issue_date),
    dueDate: pb.due_date ? String(pb.due_date) : null,
    transactionCurrency: String(pb.transaction_currency),
    baseCurrency: String(pb.base_currency),
    exchangeRate: String(pb.exchange_rate),
    subtotal: String(pb.subtotal),
    discountTotal: String(pb.discount_total),
    taxableAmount: pb.taxable_amount != null ? String(pb.taxable_amount) : String(pb.subtotal),
    additionalTaxTotal: pb.additional_tax_total != null ? String(pb.additional_tax_total) : undefined,
    grossTotal: pb.gross_total != null ? String(pb.gross_total) : undefined,
    withholdingTotal: pb.withholding_total != null ? String(pb.withholding_total) : undefined,
    taxTotal: String(pb.tax_total),
    grandTotal: String(pb.grand_total),
    baseGrandTotal: String(pb.base_grand_total),
    notes: pb.notes ? String(pb.notes) : null,
    terms: pb.terms ? String(pb.terms) : null,
    businessSnapshot: (pb.business_snapshot as PurchaseBill['businessSnapshot']) ?? null,
    partySnapshot: (pb.party_snapshot as PurchaseBill['partySnapshot']) ?? null,
    lockedAt: pb.locked_at ? String(pb.locked_at) : null,
    cancelledAt: pb.cancelled_at ? String(pb.cancelled_at) : null,
    cancelReason: pb.cancel_reason ? String(pb.cancel_reason) : null,
    createdAt: String(pb.created_at),
    updatedAt: String(pb.updated_at),
    items,
    taxLines: resolvedTaxLines,
  };
}

function mapCustomerPaymentRow(p: Record<string, unknown>): CustomerPayment {
  const rawAllocs = Array.isArray(p.payment_allocations) ? (p.payment_allocations as Record<string, unknown>[]) : [];
  return {
    id: String(p.id),
    businessId: String(p.business_id),
    documentNumber: String(p.document_number),
    partyId: p.party_id ? String(p.party_id) : null,
    recipientLabel: p.recipient_label ? String(p.recipient_label) : null,
    paymentDate: String(p.payment_date),
    transactionCurrency: String(p.transaction_currency),
    baseCurrency: String(p.base_currency),
    exchangeRate: String(p.exchange_rate),
    amount: String(p.amount),
    baseAmount: String(p.base_amount),
    paymentMethod: p.payment_method as PaymentMethod,
    referenceNo: p.reference_no ? String(p.reference_no) : null,
    notes: p.notes ? String(p.notes) : null,
    status: p.status as CustomerPayment['status'],
    createdAt: String(p.created_at),
    updatedAt: String(p.updated_at),
    allocations: rawAllocs.map((a): PaymentAllocation => ({
      id: String(a.id),
      businessId: String(a.business_id),
      paymentId: String(a.payment_id),
      invoiceId: String(a.invoice_id),
      allocatedAmount: String(a.allocated_amount),
      createdAt: String(a.created_at),
    })),
  };
}

function mapPaymentRefundRow(r: Record<string, unknown>): PaymentRefund {
  const rawAllocs = Array.isArray(r.refund_allocations) ? (r.refund_allocations as Record<string, unknown>[]) : [];
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    refundNumber: String(r.refund_number),
    originalPaymentId: String(r.original_payment_id),
    refundType: r.refund_type as RefundType,
    refundDate: String(r.refund_date),
    amount: String(r.amount),
    baseAmount: String(r.base_amount),
    unallocatedRefundAmount: String(r.unallocated_refund_amount ?? '0'),
    paymentMethod: r.payment_method as PaymentMethod,
    referenceNo: r.reference_no ? String(r.reference_no) : null,
    reason: String(r.reason),
    status: r.status as PaymentRefund['status'],
    voidedAt: r.voided_at ? String(r.voided_at) : null,
    voidReason: r.void_reason ? String(r.void_reason) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    allocations: rawAllocs.map((a): RefundAllocation => ({
      id: String(a.id),
      businessId: String(a.business_id),
      paymentRefundId: String(a.payment_refund_id),
      originalPaymentAllocationId: String(a.original_payment_allocation_id),
      invoiceId: String(a.invoice_id),
      refundedAmount: String(a.refunded_amount),
      createdAt: String(a.created_at),
    })),
  };
}

function mapCreditNoteRow(c: Record<string, unknown>): CreditNote {
  return {
    id: String(c.id),
    businessId: String(c.business_id),
    documentNumber: String(c.document_number),
    status: c.status as CreditNote['status'],
    partyId: c.party_id ? String(c.party_id) : null,
    recipientLabel: c.recipient_label ? String(c.recipient_label) : null,
    invoiceId: c.invoice_id ? String(c.invoice_id) : null,
    issueDate: String(c.issue_date),
    transactionCurrency: String(c.transaction_currency),
    baseCurrency: String(c.base_currency),
    exchangeRate: String(c.exchange_rate),
    totalAmount: String(c.total_amount),
    baseTotalAmount: String(c.base_total_amount),
    reason: String(c.reason),
    lockedAt: String(c.locked_at),
    voidedAt: c.voided_at ? String(c.voided_at) : null,
    voidReason: c.void_reason ? String(c.void_reason) : null,
    createdAt: String(c.created_at),
    updatedAt: String(c.updated_at),
  };
}

function mapVendorPaymentRow(p: Record<string, unknown>): VendorPayment {
  const rawAllocs = Array.isArray(p.vendor_payment_allocations)
    ? (p.vendor_payment_allocations as Record<string, unknown>[])
    : [];
  return {
    id: String(p.id),
    businessId: String(p.business_id),
    documentNumber: String(p.document_number),
    partyId: String(p.party_id),
    paymentDate: String(p.payment_date),
    transactionCurrency: String(p.transaction_currency),
    baseCurrency: String(p.base_currency),
    exchangeRate: String(p.exchange_rate),
    amount: String(p.amount),
    baseAmount: String(p.base_amount),
    paymentMethod: p.payment_method as PaymentMethod,
    referenceNo: p.reference_no ? String(p.reference_no) : null,
    notes: p.notes ? String(p.notes) : null,
    status: p.status as VendorPayment['status'],
    createdAt: String(p.created_at),
    updatedAt: String(p.updated_at),
    allocations: rawAllocs.map((a): VendorPaymentAllocation => ({
      id: String(a.id),
      businessId: String(a.business_id),
      vendorPaymentId: String(a.vendor_payment_id),
      purchaseBillId: String(a.purchase_bill_id),
      allocatedAmount: String(a.allocated_amount),
      createdAt: String(a.created_at),
    })),
  };
}

function mapVendorRefundRow(r: Record<string, unknown>): VendorPaymentRefund {
  const rawAllocs = Array.isArray(r.vendor_refund_allocations)
    ? (r.vendor_refund_allocations as Record<string, unknown>[])
    : [];
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    refundNumber: String(r.refund_number),
    originalVendorPaymentId: String(r.original_vendor_payment_id),
    refundType: r.refund_type as RefundType,
    refundDate: String(r.refund_date),
    amount: String(r.amount),
    baseAmount: String(r.base_amount),
    unallocatedRefundAmount: String(r.unallocated_refund_amount ?? '0'),
    paymentMethod: r.payment_method as PaymentMethod,
    referenceNo: r.reference_no ? String(r.reference_no) : null,
    reason: String(r.reason),
    status: r.status as VendorPaymentRefund['status'],
    voidedAt: r.voided_at ? String(r.voided_at) : null,
    voidReason: r.void_reason ? String(r.void_reason) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    allocations: rawAllocs.map((a): VendorRefundAllocation => ({
      id: String(a.id),
      businessId: String(a.business_id),
      vendorPaymentRefundId: String(a.vendor_payment_refund_id),
      originalVendorPaymentAllocationId: String(a.original_vendor_payment_allocation_id),
      purchaseBillId: String(a.purchase_bill_id),
      refundedAmount: String(a.refunded_amount),
      createdAt: String(a.created_at),
    })),
  };
}

function mapExpenseRow(e: Record<string, unknown>): Expense {
  return {
    id: String(e.id),
    businessId: String(e.business_id),
    documentNumber: String(e.document_number),
    categoryId: String(e.category_id),
    partyId: e.party_id ? String(e.party_id) : null,
    expenseDate: String(e.expense_date),
    paymentMethod: e.payment_method as PaymentMethod,
    referenceNo: e.reference_no ? String(e.reference_no) : null,
    transactionCurrency: String(e.transaction_currency),
    baseCurrency: String(e.base_currency),
    exchangeRate: String(e.exchange_rate),
    subtotal: String(e.subtotal),
    taxRateId: e.tax_rate_id ? String(e.tax_rate_id) : null,
    taxRateName: e.tax_rate_name ? String(e.tax_rate_name) : null,
    taxAmount: String(e.tax_amount),
    totalAmount: String(e.total_amount),
    baseTotalAmount: String(e.base_total_amount),
    description: String(e.description),
    receiptFileName: e.receipt_file_name ? String(e.receipt_file_name) : null,
    receiptStoragePath: e.receipt_storage_path ? String(e.receipt_storage_path) : null,
    status: e.status as Expense['status'],
    source: (e.source as ExpenseSource) || 'general',
    dailyRegisterId: e.daily_register_id ? String(e.daily_register_id) : null,
    payeeName: e.payee_name ? String(e.payee_name) : null,
    notes: e.notes ? String(e.notes) : null,
    voidedAt: e.voided_at ? String(e.voided_at) : null,
    voidReason: e.void_reason ? String(e.void_reason) : null,
    createdAt: String(e.created_at),
    updatedAt: String(e.updated_at),
  };
}

function mapProjectRow(p: Record<string, unknown>): Project {
  return {
    id: String(p.id),
    businessId: String(p.business_id),
    projectCode: String(p.project_code),
    name: String(p.name),
    description: p.description ? String(p.description) : null,
    partyId: p.party_id ? String(p.party_id) : null,
    recipientSnapshot: (p.recipient_snapshot as OneTimeRecipientSnapshot | null) ?? null,
    status: p.status as ProjectStatus,
    startDate: p.start_date ? String(p.start_date) : null,
    targetEndDate: p.target_end_date ? String(p.target_end_date) : null,
    actualEndDate: p.actual_end_date ? String(p.actual_end_date) : null,
    currency: String(p.currency),
    exchangeRate: String(p.exchange_rate ?? '1'),
    contractValue: String(p.contract_value ?? '0'),
    contractDate: p.contract_date ? String(p.contract_date) : null,
    estimatedRevenue: String(p.estimated_revenue ?? '0'),
    estimatedCost: String(p.estimated_cost ?? '0'),
    notes: p.notes ? String(p.notes) : null,
    createdAt: String(p.created_at),
    updatedAt: String(p.updated_at),
    deletedAt: p.deleted_at ? String(p.deleted_at) : null,
  };
}

function mapProjectMilestoneRow(m: Record<string, unknown>): ProjectMilestone {
  return {
    id: String(m.id),
    businessId: String(m.business_id),
    projectId: String(m.project_id),
    name: String(m.name),
    description: m.description ? String(m.description) : null,
    amountType: m.amount_type === 'percent' ? 'percent' : 'fixed',
    percentageValue: m.percentage_value !== null && m.percentage_value !== undefined ? String(m.percentage_value) : null,
    fixedAmount: m.fixed_amount !== null && m.fixed_amount !== undefined ? String(m.fixed_amount) : null,
    plannedAmount: String(m.planned_amount ?? '0'),
    expectedInvoiceDate: m.expected_invoice_date ? String(m.expected_invoice_date) : null,
    expectedPaymentDate: m.expected_payment_date ? String(m.expected_payment_date) : null,
    displayOrder: Number(m.display_order ?? 0),
    notes: m.notes ? String(m.notes) : null,
    createdAt: String(m.created_at),
    updatedAt: String(m.updated_at),
  };
}

function mapProjectMilestoneInvoiceRow(r: Record<string, unknown>): ProjectMilestoneInvoiceLink {
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    projectId: String(r.project_id),
    milestoneId: String(r.milestone_id),
    invoiceId: String(r.invoice_id),
    allocatedAmount: String(r.allocated_amount ?? '0'),
    notes: r.notes ? String(r.notes) : null,
    createdAt: String(r.created_at),
  };
}

function mapProjectCostRow(c: Record<string, unknown>): ProjectCost {
  return {
    id: String(c.id),
    businessId: String(c.business_id),
    projectId: String(c.project_id),
    costCategory: c.cost_category as ProjectCostCategory,
    costDate: String(c.cost_date),
    description: String(c.description),
    partyId: c.party_id ? String(c.party_id) : null,
    purchaseBillId: c.purchase_bill_id ? String(c.purchase_bill_id) : null,
    referenceNo: c.reference_no ? String(c.reference_no) : null,
    transactionCurrency: String(c.transaction_currency),
    baseCurrency: String(c.base_currency),
    exchangeRate: String(c.exchange_rate ?? '1'),
    amount: String(c.amount),
    baseAmount: String(c.base_amount),
    status: c.status as ProjectCost['status'],
    voidedAt: c.voided_at ? String(c.voided_at) : null,
    voidReason: c.void_reason ? String(c.void_reason) : null,
    createdAt: String(c.created_at),
    updatedAt: String(c.updated_at),
  };
}

function mapProjectProfitabilityRow(row: Record<string, unknown>): ProjectProfitabilitySummary {
  return {
    projectId: String(row.project_id),
    baseCurrency: String(row.base_currency),
    estimatedRevenueBase: String(row.estimated_revenue_base ?? '0'),
    estimatedCostBase: String(row.estimated_cost_base ?? '0'),
    linkedInvoiceCount: Number(row.linked_invoice_count ?? 0),
    revenueExTax: String(row.revenue_ex_tax ?? '0'),
    invoicedTaxTotal: String(row.invoiced_tax_total ?? '0'),
    invoicedGrossTotal: String(row.invoiced_gross_total ?? '0'),
    cashCollected: String(row.cash_collected ?? '0'),
    receivableDue: String(row.receivable_due ?? '0'),
    materialsCost: String(row.materials_cost ?? '0'),
    installationCost: String(row.installation_cost ?? '0'),
    carriageCost: String(row.carriage_cost ?? '0'),
    labourCost: String(row.labour_cost ?? '0'),
    otherCost: String(row.other_cost ?? '0'),
    directCostsTotal: String(row.direct_costs_total ?? '0'),
    linkedExpensesTotal: String(row.linked_expenses_total ?? '0'),
    actualCost: String(row.actual_cost ?? '0'),
    costVariance: String(row.cost_variance ?? '0'),
    profit: String(row.profit ?? '0'),
    profitMarginPercent: String(row.profit_margin_percent ?? '0.00'),
    contractValueBase: row.contract_value_base !== undefined ? String(row.contract_value_base ?? '0') : undefined,
    unbilledContractValue: row.unbilled_contract_value !== undefined ? String(row.unbilled_contract_value ?? '0') : undefined,
    milestoneCount: row.milestone_count !== undefined ? Number(row.milestone_count ?? 0) : undefined,
    milestonePlannedTotal: row.milestone_planned_total !== undefined ? String(row.milestone_planned_total ?? '0') : undefined,
    milestoneInvoicedTotal: row.milestone_invoiced_total !== undefined ? String(row.milestone_invoiced_total ?? '0') : undefined,
    milestoneCollectedTotal: row.milestone_collected_total !== undefined ? String(row.milestone_collected_total ?? '0') : undefined,
    milestoneOverdueTotal: row.milestone_overdue_total !== undefined ? String(row.milestone_overdue_total ?? '0') : undefined,
  };
}

/**
 * Unified repository adapter.
 * Routes strictly by explicit WorkspaceMode ('demo' vs 'live').
 * Never silently falls back from Live Supabase mode to Demo Mode.
 */
export function createRepository(mode: WorkspaceMode) {
  if (mode === 'demo') {
    return {
      mode: 'demo' as const,
      listBusinesses: async () => demoStore.listBusinesses(),
      getWorkspaceSnapshot: async (businessId: string) => demoStore.getWorkspaceSnapshot(businessId),
      createBusiness: async (input: CreateBusinessInput) => demoStore.createBusiness(input),
      updateBusinessProfile: async (
        businessId: string,
        patch: Partial<Pick<Business, 'name' | 'legalName' | 'businessType' | 'email' | 'phone' | 'website' | 'taxRegistrationNo' | 'countryCode' | 'timezone' | 'defaultCurrency'>>,
        settingsPatch: Partial<Omit<BusinessSettings, 'businessId'>>,
      ) => demoStore.updateBusinessProfile(businessId, patch, settingsPatch),
      setModuleEnabled: async (businessId: string, moduleKey: ModuleKey, enabled: boolean) =>
        demoStore.setModuleEnabled(businessId, moduleKey, enabled),
      upsertTaxRate: async (businessId: string, input: TaxRateInput) => demoStore.upsertTaxRate(businessId, input),
      updateSequence: async (
        businessId: string,
        sequenceId: string,
        patch: Pick<DocumentSequence, 'prefix' | 'nextNumber' | 'padding' | 'resetPolicy'>,
      ) => demoStore.updateSequence(businessId, sequenceId, patch),
      saveAsset: async (
        businessId: string,
        input: { assetType: DocumentAsset['assetType']; fileName: string; mimeType: string; fileSizeBytes: number; previewDataUrl: string },
      ) => demoStore.saveAsset(businessId, input),
      removeAsset: async (businessId: string, assetId: string) => demoStore.removeAsset(businessId, assetId),
      queryParties: async (businessId: string, params: PartyQueryParams) => demoStore.queryParties(businessId, params),
      saveParty: async (businessId: string, input: PartyInput, partyId?: string) => demoStore.saveParty(businessId, input, partyId),
      deleteParty: async (businessId: string, partyId: string) => demoStore.deleteParty(businessId, partyId),
      queryProducts: async (businessId: string, params: ProductQueryParams) => demoStore.queryProducts(businessId, params),
      findSimilarProducts: async (businessId: string, name: string, sku?: string | null, excludeId?: string) =>
        demoStore.findSimilarProducts(businessId, name, sku, excludeId),
      saveProduct: async (businessId: string, input: ProductInput, productId?: string) =>
        demoStore.saveProduct(businessId, input, productId),
      deleteProduct: async (businessId: string, productId: string) => demoStore.deleteProduct(businessId, productId),
      createCategory: async (businessId: string, name: string, description?: string) =>
        demoStore.createCategory(businessId, name, description),
      createUnit: async (businessId: string, name: string, symbol: string, precisionScale: number) =>
        demoStore.createUnit(businessId, name, symbol, precisionScale),
      querySalespeople: async (businessId: string, params: SalespersonQueryParams) =>
        demoStore.querySalespeople(businessId, params),
      saveSalesperson: async (businessId: string, input: SalespersonInput, salespersonId?: string) =>
        demoStore.saveSalesperson(businessId, input, salespersonId),
      deleteSalesperson: async (businessId: string, salespersonId: string) => demoStore.deleteSalesperson(businessId, salespersonId),
      listSavedFilters: async (businessId: string, moduleKey: string) => demoStore.listSavedFilters(businessId, moduleKey),
      saveFilterPreset: async (businessId: string, moduleKey: string, name: string, filterJson: SavedFilter['filterJson']) =>
        demoStore.saveFilterPreset(businessId, moduleKey, name, filterJson),
      deleteSavedFilter: async (businessId: string, filterId: string) => demoStore.deleteSavedFilter(businessId, filterId),
      markNotificationRead: async (businessId: string, notificationId: string) =>
        demoStore.markNotificationRead(businessId, notificationId),
      saveDocumentTemplate: async (
        businessId: string,
        templateId: string,
        patch: Partial<{
          name: string;
          layoutKey: DocumentTemplate['layoutKey'];
          showLogo: boolean;
          showLetterhead: boolean;
          showStamp: boolean;
          showSignature: boolean;
          headerConfig: Partial<DocumentHeaderConfig>;
          footerConfig: Partial<DocumentFooterConfig>;
          marginTopMm: number;
          marginRightMm: number;
          marginBottomMm: number;
          marginLeftMm: number;
          stampPlacement: StampSignaturePlacement;
          signaturePlacement: StampSignaturePlacement;
        }>,
      ) => demoStore.saveDocumentTemplate(businessId, templateId, patch),
      queryQuotations: async (businessId: string, params: QuotationQueryParams) =>
        demoStore.queryQuotations(businessId, params),
      getQuotation: async (businessId: string, quotationId: string) =>
        demoStore.getQuotation(businessId, quotationId),
      saveQuotationDraft: async (businessId: string, input: QuotationInput, quotationId?: string) =>
        demoStore.saveQuotationDraft(businessId, input, quotationId),
      issueQuotation: async (businessId: string, quotationId: string) =>
        demoStore.issueQuotation(businessId, quotationId),
      updateQuotationStatus: async (businessId: string, quotationId: string, nextStatus: Exclude<QuotationStatus, 'draft'>) =>
        demoStore.updateQuotationStatus(businessId, quotationId, nextStatus),
      deleteQuotationDraft: async (businessId: string, quotationId: string) =>
        demoStore.deleteQuotationDraft(businessId, quotationId),
      convertQuotationToInvoice: async (businessId: string, quotationId: string, issueImmediately = false) =>
        demoStore.convertQuotationToInvoice(businessId, quotationId, issueImmediately),
      queryInvoices: async (businessId: string, params: InvoiceQueryParams) =>
        demoStore.queryInvoices(businessId, params),
      getInvoice: async (businessId: string, invoiceId: string) =>
        demoStore.getInvoice(businessId, invoiceId),
      saveInvoiceDraft: async (businessId: string, input: InvoiceInput, invoiceId?: string) =>
        demoStore.saveInvoiceDraft(businessId, input, invoiceId),
      issueInvoice: async (businessId: string, invoiceId: string) =>
        demoStore.issueInvoice(businessId, invoiceId),
      issueInvoiceWithPayment: async (
        businessId: string,
        invoiceId: string,
        initialPayment: InitialPaymentInput = { mode: 'none' },
      ): Promise<IssueInvoiceWithPaymentResult> =>
        demoStore.issueInvoiceWithPayment(businessId, invoiceId, initialPayment),
      getInvoicePaymentSummary: async (businessId: string, invoiceId: string): Promise<InvoicePaymentSummaryData> =>
        demoStore.getInvoicePaymentSummary(businessId, invoiceId),
      saveRecipientAsCustomer: async (businessId: string, documentType: SalesDocumentType, documentId: string) =>
        demoStore.saveRecipientAsCustomer(businessId, documentType, documentId),
      cancelInvoice: async (businessId: string, invoiceId: string, reason: string) =>
        demoStore.cancelInvoice(businessId, invoiceId, reason),
      deleteInvoiceDraft: async (businessId: string, invoiceId: string) =>
        demoStore.deleteInvoiceDraft(businessId, invoiceId),
      listDocumentFiles: async (businessId: string, docType?: SalesDocumentType, docId?: string) =>
        demoStore.listDocumentFiles(businessId, docType, docId),
      generateAndFetchDocumentPdf: async (
        businessId: string,
        docType: SalesDocumentType,
        docId: string,
      ): Promise<{ blob: Blob; fileName: string; sha256: string | null }> => {
        const payload = demoStore.buildPdfPayloadForDemo(businessId, docType, docId);
        const res = await fetch(`/api/demo/documents/${docType}/${docId}/pdf`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({ error: 'Failed to generate Demo PDF.' }));
          throw new Error(errBody.error || 'Failed to generate Demo PDF.');
        }
        const arrayBuf = await res.arrayBuffer();
        const sha256 = res.headers.get('X-Document-Sha256');
        const safeName = buildSharePdfFileName(docType, payload.documentNumber);
        demoStore.saveDemoDocumentFile(businessId, {
          documentType: docType,
          documentId: docId,
          documentNumber: payload.documentNumber,
          templateKey: payload.template.layoutKey,
          fileName: safeName,
          mimeType: 'application/pdf',
          fileSizeBytes: arrayBuf.byteLength,
          storagePath: `demo/${businessId}/${safeName}`,
          sha256Hex: sha256,
          demoPdfBase64: arrayBufferToBase64(arrayBuf),
        });
        return {
          blob: new Blob([arrayBuf], { type: 'application/pdf' }),
          fileName: safeName,
          sha256,
        };
      },
      downloadArchivedDocumentFile: async (_businessId: string, file: DocumentFileRecord): Promise<Blob> => {
        if (!file.demoPdfBase64) throw new Error('Archived Demo PDF data is unavailable.');
        return base64ToPdfBlob(file.demoPdfBase64);
      },
      // Stage 3 Demo Adapter
      getInvoiceBalances: async (businessId: string, invoiceIds?: string[]) =>
        demoStore.getInvoiceBalances(businessId, invoiceIds),
      queryCustomerPayments: async (businessId: string, params: CustomerPaymentQueryParams) =>
        demoStore.queryCustomerPayments(businessId, params),
      listPaymentRefunds: async (businessId: string, paymentId?: string) =>
        demoStore.listPaymentRefunds(businessId, paymentId),
      recordCustomerPayment: async (businessId: string, input: CustomerPaymentInput) =>
        demoStore.recordCustomerPayment(businessId, input),
      allocateCustomerPayment: async (businessId: string, paymentId: string, allocations: PaymentAllocationInput[]) =>
        demoStore.allocateCustomerPayment(businessId, paymentId, allocations),
      recordPaymentRefund: async (businessId: string, input: PaymentRefundInput) =>
        demoStore.recordPaymentRefund(businessId, input),
      voidPaymentRefund: async (businessId: string, refundId: string, reason: string) =>
        demoStore.voidPaymentRefund(businessId, refundId, reason),
      queryCreditNotes: async (businessId: string, params: CreditNoteQueryParams) =>
        demoStore.queryCreditNotes(businessId, params),
      issueCreditNote: async (businessId: string, input: CreditNoteInput) =>
        demoStore.issueCreditNote(businessId, input),
      voidCreditNote: async (businessId: string, creditNoteId: string, reason: string) =>
        demoStore.voidCreditNote(businessId, creditNoteId, reason),
      queryPurchaseBills: async (businessId: string, params: PurchaseBillQueryParams) =>
        demoStore.queryPurchaseBills(businessId, params),
      getPurchaseBill: async (businessId: string, billId: string) =>
        demoStore.getPurchaseBill(businessId, billId),
      getPurchaseBillBalances: async (businessId: string, billIds?: string[]) =>
        demoStore.getPurchaseBillBalances(businessId, billIds),
      savePurchaseBillDraft: async (businessId: string, input: PurchaseBillInput, billId?: string) =>
        demoStore.savePurchaseBillDraft(businessId, input, billId),
      issuePurchaseBill: async (businessId: string, billId: string) =>
        demoStore.issuePurchaseBill(businessId, billId),
      cancelPurchaseBill: async (businessId: string, billId: string, reason: string) =>
        demoStore.cancelPurchaseBill(businessId, billId, reason),
      deletePurchaseBillDraft: async (businessId: string, billId: string) =>
        demoStore.deletePurchaseBillDraft(businessId, billId),
      queryVendorPayments: async (businessId: string, params: VendorPaymentQueryParams) =>
        demoStore.queryVendorPayments(businessId, params),
      listVendorPaymentRefunds: async (businessId: string, vendorPaymentId?: string) =>
        demoStore.listVendorPaymentRefunds(businessId, vendorPaymentId),
      recordVendorPayment: async (businessId: string, input: VendorPaymentInput) =>
        demoStore.recordVendorPayment(businessId, input),
      allocateVendorPayment: async (businessId: string, vendorPaymentId: string, allocations: VendorPaymentAllocationInput[]) =>
        demoStore.allocateVendorPayment(businessId, vendorPaymentId, allocations),
      recordVendorRefund: async (businessId: string, input: VendorPaymentRefundInput) =>
        demoStore.recordVendorRefund(businessId, input),
      voidVendorRefund: async (businessId: string, refundId: string, reason: string) =>
        demoStore.voidVendorRefund(businessId, refundId, reason),
      listExpenseCategories: async (businessId: string) => demoStore.listExpenseCategories(businessId),
      createExpenseCategory: async (businessId: string, name: string, description?: string) =>
        demoStore.createExpenseCategory(businessId, name, description),
      queryExpenses: async (businessId: string, params: ExpenseQueryParams) =>
        demoStore.queryExpenses(businessId, params),
      recordExpense: async (businessId: string, input: ExpenseInput) => demoStore.recordExpense(businessId, input),
      voidExpense: async (businessId: string, expenseId: string, reason: string) =>
        demoStore.voidExpense(businessId, expenseId, reason),
      listDailyExpenseRegisters: async (businessId: string, registerDate?: string) =>
        demoStore.listDailyExpenseRegisters(businessId, registerDate),
      saveDailyExpenseRegister: async (businessId: string, input: SaveDailyExpenseRegisterInput) =>
        demoStore.saveDailyExpenseRegister(businessId, input),
      getPartyLedgerSummary: async (businessId: string) => demoStore.getPartyLedgerSummary(businessId),
      // Stage 4 Demo Adapter
      queryProjects: async (businessId: string, params: ProjectQueryParams = {}) =>
        demoStore.queryProjects(businessId, params),
      getProject: async (businessId: string, projectId: string) => demoStore.getProject(businessId, projectId),
      saveProject: async (businessId: string, input: ProjectInput, projectId?: string) =>
        demoStore.saveProject(businessId, input, projectId),
      deleteProject: async (businessId: string, projectId: string) => demoStore.deleteProject(businessId, projectId),
      listProjectInvoices: async (businessId: string, projectId?: string) =>
        demoStore.listProjectInvoices(businessId, projectId),
      linkProjectInvoice: async (businessId: string, projectId: string, invoiceId: string, notes?: string) =>
        demoStore.linkProjectInvoice(businessId, projectId, invoiceId, notes),
      unlinkProjectInvoice: async (businessId: string, projectId: string, invoiceId: string) =>
        demoStore.unlinkProjectInvoice(businessId, projectId, invoiceId),
      listProjectCosts: async (businessId: string, projectId?: string) => demoStore.listProjectCosts(businessId, projectId),
      recordProjectCost: async (businessId: string, input: ProjectCostInput) =>
        demoStore.recordProjectCost(businessId, input),
      voidProjectCost: async (businessId: string, projectCostId: string, reason: string) =>
        demoStore.voidProjectCost(businessId, projectCostId, reason),
      listProjectExpenses: async (businessId: string, projectId?: string) =>
        demoStore.listProjectExpenses(businessId, projectId),
      linkProjectExpense: async (businessId: string, projectId: string, expenseId: string, notes?: string) =>
        demoStore.linkProjectExpense(businessId, projectId, expenseId, notes),
      unlinkProjectExpense: async (businessId: string, projectId: string, expenseId: string) =>
        demoStore.unlinkProjectExpense(businessId, projectId, expenseId),
      listProjectDocuments: async (businessId: string, projectId: string) =>
        demoStore.listProjectDocuments(businessId, projectId),
      addProjectDocument: async (businessId: string, input: ProjectDocumentInput) =>
        demoStore.addProjectDocument(businessId, input),
      deleteProjectDocument: async (businessId: string, documentId: string) =>
        demoStore.deleteProjectDocument(businessId, documentId),
      getProjectProfitability: async (businessId: string, projectId?: string) =>
        demoStore.getProjectProfitability(businessId, projectId),
      listProjectMilestones: async (businessId: string, projectId?: string) =>
        demoStore.listProjectMilestones(businessId, projectId),
      saveProjectMilestone: async (businessId: string, input: ProjectMilestoneInput, milestoneId?: string) =>
        demoStore.saveProjectMilestone(businessId, input, milestoneId),
      deleteProjectMilestone: async (businessId: string, projectId: string, milestoneId: string) =>
        demoStore.deleteProjectMilestone(businessId, projectId, milestoneId),
      reorderProjectMilestones: async (businessId: string, projectId: string, orderedMilestoneIds: string[]) =>
        demoStore.reorderProjectMilestones(businessId, projectId, orderedMilestoneIds),
      listProjectMilestoneInvoices: async (businessId: string, projectId?: string) =>
        demoStore.listProjectMilestoneInvoices(businessId, projectId),
      linkInvoiceToMilestone: async (
        businessId: string,
        projectId: string,
        milestoneId: string,
        invoiceId: string,
        allocatedAmount?: string | null,
        notes?: string | null,
      ) => demoStore.linkInvoiceToMilestone(businessId, projectId, milestoneId, invoiceId, allocatedAmount, notes),
      unlinkInvoiceFromMilestone: async (businessId: string, projectId: string, milestoneId: string, invoiceId: string) =>
        demoStore.unlinkInvoiceFromMilestone(businessId, projectId, milestoneId, invoiceId),
      getProjectActivity: async (businessId: string, projectId: string) =>
        demoStore.getProjectActivity(businessId, projectId),
      getBusinessReport: async (businessId: string, params: Stage5ReportFilters = {}) =>
        demoStore.getBusinessReport(businessId, params),
      getDashboardSummary: async (businessId: string, filter: DashboardSummaryFilter = {}) =>
        demoStore.getDashboardSummary(businessId, filter),
      // Stage 6 Demo Adapter
      getActiveDemoRole: async (businessId: string) => demoStore.getActiveDemoRole(businessId),
      setActiveDemoRole: async (businessId: string, roleKey: RoleKey) =>
        demoStore.setActiveDemoRole(businessId, roleKey),
      listTeamMembers: async (businessId: string) => demoStore.listTeamMembers(businessId),
      listTeamInvitations: async (businessId: string) => demoStore.listTeamInvitations(businessId),
      listRolePermissions: async (businessId: string) => demoStore.listRolePermissions(businessId),
      inviteTeamMember: async (businessId: string, invitedEmail: string, roleKey: Exclude<RoleKey, 'owner'>) =>
        demoStore.inviteTeamMember(businessId, invitedEmail, roleKey),
      revokeTeamInvitation: async (businessId: string, invitationId: string) =>
        demoStore.revokeTeamInvitation(businessId, invitationId),
      acceptInvitation: async (businessId: string, invitationId: string) =>
        demoStore.acceptDemoInvitation(businessId, invitationId),
      updateMemberRoleStatus: async (businessId: string, membershipId: string, roleKey: RoleKey, status: MemberStatus) =>
        demoStore.updateMemberRoleStatus(businessId, membershipId, roleKey, status),
      updateRolePermission: async (businessId: string, roleKey: RoleKey, permissionKey: PermissionKey, isAllowed: boolean) =>
        demoStore.updateRolePermission(businessId, roleKey, permissionKey, isAllowed),
      queryAuditLogs: async (businessId: string, params: AuditLogQueryParams = {}) =>
        demoStore.queryAuditLogs(businessId, params),
      exportBusinessBackup: async (businessId: string) => demoStore.exportBusinessBackup(businessId),
      verifyBusinessBackupBundle: async (bundle: BackupExportBundle) =>
        demoStore.verifyBusinessBackupBundle(bundle),
      restoreBusinessBackup: async (bundle: BackupExportBundle) =>
        demoStore.restoreBusinessBackup(bundle),
      // Phase 1–3 Demo delegation
      listCustomerAdjustments: async (businessId: string, invoiceId?: string) =>
        demoStore.listCustomerAdjustments(businessId, invoiceId),
      recordCustomerAdjustment: async (businessId: string, input: CustomerOrderAdjustmentInput) =>
        demoStore.recordCustomerAdjustment(businessId, input),
      voidCustomerAdjustment: async (businessId: string, adjustmentId: string, reason: string) =>
        demoStore.voidCustomerAdjustment(businessId, adjustmentId, reason),
      listWarehouses: async (businessId: string) => demoStore.listWarehouses(businessId),
      upsertWarehouse: async (businessId: string, input: WarehouseInput) =>
        demoStore.upsertWarehouse(businessId, input),
      listInventoryMovements: async (businessId: string, warehouseId?: string, productId?: string) =>
        demoStore.listInventoryMovements(businessId, warehouseId, productId),
      getInventoryStockBalances: async (businessId: string) =>
        demoStore.getInventoryStockBalances(businessId),
      recordInventoryMovement: async (businessId: string, input: InventoryMovementInput) =>
        demoStore.recordInventoryMovement(businessId, input),
      transferWarehouseStock: async (businessId: string, input: WarehouseTransferInput) =>
        demoStore.transferWarehouseStock(businessId, input),
      reverseInventoryMovement: async (businessId: string, movementId: string, reason: string) =>
        demoStore.reverseInventoryMovement(businessId, movementId, reason),
      listStockDispatches: async (businessId: string) => demoStore.listStockDispatches(businessId),
      createStockDispatch: async (businessId: string, input: StockDispatchInput) =>
        demoStore.createStockDispatch(businessId, input),
      reverseStockDispatch: async (businessId: string, dispatchId: string, reason: string) =>
        demoStore.reverseStockDispatch(businessId, dispatchId, reason),
      getCogsSummary: async (businessId: string, dateFrom?: string, dateTo?: string) =>
        demoStore.getCogsSummary(businessId, dateFrom, dateTo),
      listVendorReturns: async (businessId: string) => demoStore.listVendorReturns(businessId),
      recordVendorReturn: async (businessId: string, input: VendorReturnInput) =>
        demoStore.recordVendorReturn(businessId, input),
      reverseVendorReturn: async (businessId: string, vendorReturnId: string, reason: string) =>
        demoStore.reverseVendorReturn(businessId, vendorReturnId, reason),
      listCashBankAccounts: async (businessId: string) => demoStore.listCashBankAccounts(businessId),
      upsertCashBankAccount: async (businessId: string, input: CashBankAccountInput) =>
        demoStore.upsertCashBankAccount(businessId, input),
      listCashBankMovements: async (businessId: string, accountId?: string) =>
        demoStore.listCashBankMovements(businessId, accountId),
      recordCashBankMovement: async (businessId: string, input: CashBankMovementInput) =>
        demoStore.recordCashBankMovement(businessId, input),
      transferCashBank: async (businessId: string, input: CashBankTransferInput) =>
        demoStore.transferCashBank(businessId, input),
      voidCashBankMovement: async (businessId: string, movementId: string, reason: string) =>
        demoStore.voidCashBankMovement(businessId, movementId, reason),
      listBankReconciliations: async (businessId: string, accountId?: string) =>
        demoStore.listBankReconciliations(businessId, accountId),
      createBankReconciliation: async (businessId: string, input: BankReconciliationInput) =>
        demoStore.createBankReconciliation(businessId, input),
      matchStatementLine: async (businessId: string, sessionId: string, lineId: string, movementId: string | null) =>
        demoStore.matchStatementLine(businessId, sessionId, lineId, movementId),
      finalizeBankReconciliation: async (businessId: string, sessionId: string) =>
        demoStore.finalizeBankReconciliation(businessId, sessionId),
    };
  }

  // Live Supabase Mode — strictly uses authenticated user session + PostgreSQL RLS
  return {
    mode: 'live' as const,

    async listBusinesses(): Promise<Business[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('businesses')
        .select('*')
        .is('deleted_at', null)
        .order('created_at', { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []).map((b) => ({
        id: b.id,
        name: b.name,
        legalName: b.legal_name,
        businessType: b.business_type,
        email: b.email,
        phone: b.phone,
        website: b.website,
        taxRegistrationNo: b.tax_registration_no,
        countryCode: b.country_code,
        timezone: b.timezone,
        defaultCurrency: b.default_currency,
        status: b.status,
        createdAt: b.created_at,
        updatedAt: b.updated_at,
      }));
    },

    async getWorkspaceSnapshot(businessId: string): Promise<BusinessWorkspaceSnapshot> {
      const sb = requireSupabase();
      const { data: authUser } = await sb.auth.getUser();
      const [bizRes, setRes, modRes, taxRes, seqRes, assetRes, tmplRes, catRes, expCatRes, unitRes, notifRes, auditRes, memRes, permRes] = await Promise.all([
        sb.from('businesses').select('*').eq('id', businessId).single(),
        sb.from('business_settings').select('*').eq('business_id', businessId).single(),
        sb.from('business_modules').select('*').eq('business_id', businessId),
        sb.from('tax_rates').select('*').eq('business_id', businessId).is('deleted_at', null),
        sb.from('document_sequences').select('*').eq('business_id', businessId),
        sb.from('document_assets').select('*').eq('business_id', businessId).eq('is_active', true),
        sb.from('document_templates').select('*').eq('business_id', businessId),
        sb.from('product_categories').select('*').eq('business_id', businessId).order('name'),
        sb.from('expense_categories').select('*').eq('business_id', businessId).order('name'),
        sb.from('units').select('*').eq('business_id', businessId).order('name'),
        sb.from('notifications').select('*').eq('business_id', businessId).order('created_at', { ascending: false }).limit(20),
        sb.from('audit_logs').select('*').eq('business_id', businessId).order('created_at', { ascending: false }).limit(50),
        authUser.user
          ? sb.from('business_memberships').select('role_key').eq('business_id', businessId).eq('user_id', authUser.user.id).eq('status', 'active').maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        sb.from('role_permissions').select('*').eq('business_id', businessId),
      ]);

      if (bizRes.error) throw new Error(bizRes.error.message);
      if (setRes.error) throw new Error(setRes.error.message);

      const b = bizRes.data;
      const s = setRes.data;
      return {
        business: {
          id: b.id,
          name: b.name,
          legalName: b.legal_name,
          businessType: b.business_type,
          email: b.email,
          phone: b.phone,
          website: b.website,
          taxRegistrationNo: b.tax_registration_no,
          countryCode: b.country_code,
          timezone: b.timezone,
          defaultCurrency: b.default_currency,
          status: b.status,
          createdAt: b.created_at,
          updatedAt: b.updated_at,
        },
        settings: {
          businessId: s.business_id,
          dateFormat: s.date_format,
          numberFormat: s.number_format,
          roundingMode: s.rounding_mode,
          decimalPlacesOverride: s.decimal_places_override,
          fiscalYearStartMonth: s.fiscal_year_start_month,
          defaultQuotationTerms: s.default_quotation_terms,
          defaultInvoiceTerms: s.default_invoice_terms,
          allowOverpayment: s.allow_overpayment,
          addressLine1: s.address_line1,
          addressLine2: s.address_line2,
          city: s.city,
          state: s.state,
          postalCode: s.postal_code,
        },
        modules: (modRes.data ?? []).map((m) => ({
          id: m.id,
          businessId: m.business_id,
          moduleKey: m.module_key,
          isEnabled: m.is_enabled,
          enabledAt: m.enabled_at,
          disabledAt: m.disabled_at,
        })),
        taxRates: (taxRes.data ?? [])
          .map((t) => {
            const taxType = t.tax_type as TaxType;
            const isWithholding = Boolean(t.is_withholding ?? taxType === 'withholding');
            const isCompound = Boolean(t.is_compound);
            return {
              id: String(t.id),
              businessId: String(t.business_id),
              name: String(t.name),
              code: String(t.code),
              ratePercent: String(t.rate_percent),
              taxCategory: (t.tax_category as TaxCategory) ?? (isWithholding ? 'withholding' : 'standard'),
              taxType,
              taxableBase: (t.taxable_base as TaxableBase) ?? (isCompound ? 'gross_with_preceding' : 'line_net'),
              calculationOrder: Number(t.calculation_order ?? 10),
              precedingTaxIds: Array.isArray(t.preceding_tax_ids) ? t.preceding_tax_ids.map(String) : [],
              isCompound,
              isWithholding,
              isDefault: Boolean(t.is_default),
              isActive: Boolean(t.is_active),
            };
          })
          .sort((a, b) => a.calculationOrder - b.calculationOrder || a.name.localeCompare(b.name)),
        sequences: (seqRes.data ?? []).map((seq) => ({
          id: seq.id,
          businessId: seq.business_id,
          documentType: seq.document_type,
          prefix: seq.prefix,
          nextNumber: Number(seq.next_number),
          padding: seq.padding,
          resetPolicy: seq.reset_policy,
          lastResetPeriod: seq.last_reset_period ?? null,
        })),
        assets: await Promise.all(
          (assetRes.data ?? []).map(async (a) => {
            const { data: signed } = await sb.storage.from('business-assets').createSignedUrl(a.storage_path, 3600);
            return {
              id: a.id,
              businessId: a.business_id,
              assetType: a.asset_type,
              fileName: a.file_name,
              mimeType: a.mime_type,
              fileSizeBytes: Number(a.file_size_bytes),
              previewDataUrl: signed?.signedUrl ?? null,
              storagePath: a.storage_path,
              isActive: a.is_active,
              createdAt: a.created_at,
            };
          }),
        ),
        templates: (tmplRes.data ?? []).map((t) => mapTemplateRow(t as Record<string, unknown>)),
        categories: (catRes.data ?? []).map((c) => ({
          id: c.id,
          businessId: c.business_id,
          name: c.name,
          description: c.description,
        })),
        expenseCategories: (expCatRes.data ?? []).map((ec) => ({
          id: ec.id,
          businessId: ec.business_id,
          name: ec.name,
          description: ec.description,
          isActive: Boolean(ec.is_active),
        })),
        units: (unitRes.data ?? []).map((u) => ({
          id: u.id,
          businessId: u.business_id,
          name: u.name,
          symbol: u.symbol,
          precisionScale: u.precision_scale,
        })),
        notifications: (notifRes.data ?? []).map((n) => ({
          id: n.id,
          businessId: n.business_id,
          severity: n.severity,
          title: n.title,
          body: n.body,
          readAt: n.read_at,
          createdAt: n.created_at,
        })),
        auditLogs: auditRes.error
          ? []
          : (auditRes.data ?? []).map((l) => ({
              id: l.id,
              businessId: l.business_id,
              actorLabel: l.actor_user_id ? `User ${String(l.actor_user_id).slice(0, 8)}` : 'System',
              actorUserId: l.actor_user_id ?? null,
              action: l.action,
              entityType: l.entity_type,
              entityId: l.entity_id,
              summary: `${l.action} on ${l.entity_type}`,
              beforeJson: l.before_json ?? null,
              afterJson: l.after_json ?? null,
              createdAt: l.created_at,
            })),
        currentRole: (memRes.data?.role_key as RoleKey | undefined) ?? 'owner',
        rolePermissions: (permRes.data ?? []).map((r) => ({
          id: String(r.id),
          businessId: String(r.business_id),
          roleKey: r.role_key as RoleKey,
          permissionKey: r.permission_key as PermissionKey,
          isAllowed: Boolean(r.is_allowed),
        })),
      };
    },

    async createBusiness(input: CreateBusinessInput): Promise<Business> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_create_business', {
        p_name: input.name,
        p_business_type: input.businessType,
        p_country_code: input.countryCode,
        p_timezone: input.timezone,
        p_default_currency: input.defaultCurrency,
        p_rounding_mode: input.roundingMode,
      });
      if (error) throw new Error(error.message);
      const { data: biz, error: fetchErr } = await sb.from('businesses').select('*').eq('id', data).single();
      if (fetchErr) throw new Error(fetchErr.message);
      return {
        id: biz.id,
        name: biz.name,
        legalName: biz.legal_name,
        businessType: biz.business_type,
        email: biz.email,
        phone: biz.phone,
        website: biz.website,
        taxRegistrationNo: biz.tax_registration_no,
        countryCode: biz.country_code,
        timezone: biz.timezone,
        defaultCurrency: biz.default_currency,
        status: biz.status,
        createdAt: biz.created_at,
        updatedAt: biz.updated_at,
      };
    },

    async updateBusinessProfile(
      businessId: string,
      patch: Partial<Pick<Business, 'name' | 'legalName' | 'businessType' | 'email' | 'phone' | 'website' | 'taxRegistrationNo' | 'countryCode' | 'timezone' | 'defaultCurrency'>>,
      settingsPatch: Partial<Omit<BusinessSettings, 'businessId'>>,
    ): Promise<void> {
      const sb = requireSupabase();
      const { error: bErr } = await sb
        .from('businesses')
        .update({
          name: patch.name,
          legal_name: patch.legalName,
          business_type: patch.businessType,
          email: patch.email,
          phone: patch.phone,
          website: patch.website,
          tax_registration_no: patch.taxRegistrationNo,
          country_code: patch.countryCode,
          timezone: patch.timezone,
          default_currency: patch.defaultCurrency,
        })
        .eq('id', businessId);
      if (bErr) throw new Error(bErr.message);

      const { error: sErr } = await sb
        .from('business_settings')
        .update({
          date_format: settingsPatch.dateFormat,
          number_format: settingsPatch.numberFormat,
          rounding_mode: settingsPatch.roundingMode,
          decimal_places_override: settingsPatch.decimalPlacesOverride,
          fiscal_year_start_month: settingsPatch.fiscalYearStartMonth,
          default_quotation_terms: settingsPatch.defaultQuotationTerms,
          default_invoice_terms: settingsPatch.defaultInvoiceTerms,
          allow_overpayment: settingsPatch.allowOverpayment,
          address_line1: settingsPatch.addressLine1,
          address_line2: settingsPatch.addressLine2,
          city: settingsPatch.city,
          state: settingsPatch.state,
          postal_code: settingsPatch.postalCode,
        })
        .eq('business_id', businessId);
      if (sErr) throw new Error(sErr.message);
    },

    async setModuleEnabled(businessId: string, moduleKey: ModuleKey, enabled: boolean): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_set_module_enabled', {
        p_business_id: businessId,
        p_module_key: moduleKey,
        p_is_enabled: enabled,
      });
      if (error) throw new Error(error.message);
    },

    async upsertTaxRate(businessId: string, input: TaxRateInput): Promise<TaxRate> {
      const sb = requireSupabase();
      const isWithholding = Boolean(input.isWithholding ?? (input.taxType === 'withholding' || input.taxCategory === 'withholding'));
      const taxType: TaxType = isWithholding ? 'withholding' : input.taxType;
      const taxCategory: TaxCategory = input.taxCategory ?? (isWithholding ? 'withholding' : Number(input.ratePercent || 0) === 0 ? 'zero_rated' : 'standard');
      const taxableBase: TaxableBase = input.taxableBase ?? (input.isCompound ? 'gross_with_preceding' : 'line_net');
      const isCompound = Boolean(input.isCompound ?? taxableBase === 'gross_with_preceding');

      if (input.isDefault) {
        await sb.from('tax_rates').update({ is_default: false }).eq('business_id', businessId);
      }
      const payload = {
        business_id: businessId,
        name: input.name.trim(),
        code: input.code.trim().toUpperCase(),
        rate_percent: taxCategory === 'zero_rated' || taxCategory === 'exempt' ? '0' : input.ratePercent,
        tax_category: taxCategory,
        tax_type: taxType,
        taxable_base: taxableBase,
        calculation_order: Math.max(0, Math.round(Number(input.calculationOrder ?? 10))),
        preceding_tax_ids: input.precedingTaxIds ?? [],
        is_compound: isCompound,
        is_withholding: isWithholding,
        is_default: input.isDefault,
        is_active: input.isActive,
      };
      const query = input.id
        ? sb.from('tax_rates').update(payload).eq('id', input.id).eq('business_id', businessId).select('*').single()
        : sb.from('tax_rates').insert(payload).select('*').single();
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return {
        id: String(data.id),
        businessId: String(data.business_id),
        name: String(data.name),
        code: String(data.code),
        ratePercent: String(data.rate_percent),
        taxCategory: (data.tax_category as TaxCategory) ?? taxCategory,
        taxType: data.tax_type as TaxType,
        taxableBase: (data.taxable_base as TaxableBase) ?? taxableBase,
        calculationOrder: Number(data.calculation_order ?? 10),
        precedingTaxIds: Array.isArray(data.preceding_tax_ids) ? data.preceding_tax_ids.map(String) : [],
        isCompound: Boolean(data.is_compound),
        isWithholding: Boolean(data.is_withholding),
        isDefault: Boolean(data.is_default),
        isActive: Boolean(data.is_active),
      };
    },

    async updateSequence(
      businessId: string,
      sequenceId: string,
      patch: Pick<DocumentSequence, 'prefix' | 'nextNumber' | 'padding' | 'resetPolicy'>,
    ): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('document_sequences')
        .update({
          prefix: patch.prefix,
          next_number: patch.nextNumber,
          padding: patch.padding,
          reset_policy: patch.resetPolicy,
        })
        .eq('id', sequenceId)
        .eq('business_id', businessId);
      if (error) throw new Error(error.message);
    },

    async saveAsset(
      businessId: string,
      input: { assetType: DocumentAsset['assetType']; fileName: string; mimeType: string; fileSizeBytes: number; previewDataUrl: string },
    ): Promise<DocumentAsset> {
      const sb = requireSupabase();
      const storagePath = `${businessId}/${input.assetType}/${Date.now()}-${input.fileName}`;
      const res = await fetch(input.previewDataUrl);
      const blob = await res.blob();
      const { error: uploadErr } = await sb.storage.from('business-assets').upload(storagePath, blob, {
        contentType: input.mimeType,
        upsert: true,
      });
      if (uploadErr) throw new Error(uploadErr.message);

      await sb.from('document_assets').update({ is_active: false }).eq('business_id', businessId).eq('asset_type', input.assetType);
      const { data, error } = await sb
        .from('document_assets')
        .insert({
          business_id: businessId,
          asset_type: input.assetType,
          storage_path: storagePath,
          file_name: input.fileName,
          mime_type: input.mimeType,
          file_size_bytes: input.fileSizeBytes,
          is_active: true,
        })
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return {
        id: data.id,
        businessId: data.business_id,
        assetType: data.asset_type,
        fileName: data.file_name,
        mimeType: data.mime_type,
        fileSizeBytes: Number(data.file_size_bytes),
        previewDataUrl: input.previewDataUrl,
        storagePath: data.storage_path,
        isActive: data.is_active,
        createdAt: data.created_at,
      };
    },

    async removeAsset(businessId: string, assetId: string): Promise<void> {
      const sb = requireSupabase();
      const { data: assetRow } = await sb
        .from('document_assets')
        .select('storage_path')
        .eq('id', assetId)
        .eq('business_id', businessId)
        .maybeSingle();
      if (assetRow?.storage_path) {
        await sb.storage.from('business-assets').remove([String(assetRow.storage_path)]);
      }
      const { error } = await sb.from('document_assets').delete().eq('id', assetId).eq('business_id', businessId);
      if (error) throw new Error(error.message);
    },

    async queryParties(businessId: string, params: PartyQueryParams): Promise<PaginatedResult<Party>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      const selectClause =
        params.role && params.role !== 'all'
          ? '*, party_roles!inner(*), party_addresses(*)'
          : '*, party_roles(*), party_addresses(*)';

      let query = sb
        .from('parties')
        .select(selectClause, { count: 'exact' })
        .eq('business_id', businessId)
        .is('deleted_at', null);

      if (params.role && params.role !== 'all') query = query.eq('party_roles.role', params.role);
      if (params.status === 'active') query = query.eq('is_active', true);
      if (params.status === 'inactive') query = query.eq('is_active', false);
      if (params.currency && params.currency !== 'all') query = query.eq('default_currency', params.currency);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) {
          query = query.or(`display_name.ilike.%${q}%,email.ilike.%${q}%,phone.ilike.%${q}%,tax_id.ilike.%${q}%`);
        }
      }

      const sortColumn = params.sortBy === 'paymentTermsDays' ? 'payment_terms_days' : params.sortBy === 'createdAt' ? 'created_at' : 'display_name';
      query = query.order(sortColumn, { ascending: params.sortDir !== 'desc' }).range(from, to);

      const { data, error, count } = await query;
      if (error) throw new Error(error.message);

      const items: Party[] = (data ?? []).map((p) => ({
        id: p.id,
        businessId: p.business_id,
        displayName: p.display_name,
        legalName: p.legal_name,
        email: p.email,
        phone: p.phone,
        taxId: p.tax_id,
        defaultCurrency: p.default_currency,
        paymentTermsDays: p.payment_terms_days,
        notes: p.notes,
        isActive: p.is_active,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        deletedAt: p.deleted_at,
        roles: (p.party_roles ?? []).map((r: Record<string, unknown>) => ({
          id: String(r.id),
          businessId: String(r.business_id),
          partyId: String(r.party_id),
          role: r.role as 'customer' | 'vendor',
          creditLimit: String(r.credit_limit),
          openingBalance: String(r.opening_balance),
        })),
        addresses: (p.party_addresses ?? []).map((a: Record<string, unknown>) => ({
          id: String(a.id),
          businessId: String(a.business_id),
          partyId: String(a.party_id),
          addressType: a.address_type as 'billing' | 'shipping' | 'registered',
          line1: String(a.line1),
          line2: a.line2 ? String(a.line2) : null,
          city: a.city ? String(a.city) : null,
          state: a.state ? String(a.state) : null,
          postalCode: a.postal_code ? String(a.postal_code) : null,
          countryCode: String(a.country_code),
          isDefault: Boolean(a.is_default),
        })),
      }));

      const total = count ?? items.length;
      return {
        items,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    },

    async saveParty(businessId: string, input: PartyInput, partyId?: string): Promise<Party> {
      const sb = requireSupabase();
      const payload = {
        business_id: businessId,
        display_name: input.displayName.trim(),
        legal_name: input.legalName?.trim() || null,
        email: input.email?.trim() || null,
        phone: input.phone?.trim() || null,
        tax_id: input.taxId?.trim() || null,
        default_currency: input.defaultCurrency || null,
        payment_terms_days: input.paymentTermsDays,
        notes: input.notes?.trim() || null,
        is_active: input.isActive,
      };
      const partyQuery = partyId
        ? sb.from('parties').update(payload).eq('id', partyId).eq('business_id', businessId).select('*').single()
        : sb.from('parties').insert(payload).select('*').single();
      const { data: savedParty, error } = await partyQuery;
      if (error) throw new Error(error.message);

      if (partyId) {
        await sb.from('party_roles').delete().eq('business_id', businessId).eq('party_id', savedParty.id);
      }
      const { error: rolesErr } = await sb.from('party_roles').insert(
        input.roles.map((r) => ({
          business_id: businessId,
          party_id: savedParty.id,
          role: r.role,
          credit_limit: r.creditLimit || '0',
          opening_balance: r.openingBalance || '0',
        })),
      );
      if (rolesErr) throw new Error(rolesErr.message);

      if (input.primaryAddress && input.primaryAddress.line1.trim()) {
        if (partyId) {
          await sb.from('party_addresses').delete().eq('business_id', businessId).eq('party_id', savedParty.id);
        }
        await sb.from('party_addresses').insert({
          business_id: businessId,
          party_id: savedParty.id,
          address_type: input.primaryAddress.addressType,
          line1: input.primaryAddress.line1.trim(),
          line2: input.primaryAddress.line2?.trim() || null,
          city: input.primaryAddress.city?.trim() || null,
          state: input.primaryAddress.state?.trim() || null,
          postal_code: input.primaryAddress.postalCode?.trim() || null,
          country_code: input.primaryAddress.countryCode,
          is_default: true,
        });
      }

      const refreshed = await this.queryParties(businessId, { search: savedParty.display_name, pageSize: 5 });
      const found = refreshed.items.find((p) => p.id === savedParty.id);
      if (!found) throw new Error('Failed to reload saved party.');
      return found;
    },

    async deleteParty(businessId: string, partyId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('parties')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', partyId)
        .eq('business_id', businessId);
      if (error) throw new Error(error.message);
    },

    async queryProducts(businessId: string, params: ProductQueryParams): Promise<PaginatedResult<Product>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('products')
        .select('*, product_default_taxes(tax_rate_id, sort_order)', { count: 'exact' })
        .eq('business_id', businessId)
        .is('deleted_at', null);

      if (params.itemType && params.itemType !== 'all') query = query.eq('item_type', params.itemType);
      if (params.categoryId && params.categoryId !== 'all') query = query.eq('category_id', params.categoryId);
      if (params.status === 'active') query = query.eq('is_active', true);
      if (params.status === 'inactive') query = query.eq('is_active', false);
      if (params.minPrice?.trim()) query = query.gte('default_price', params.minPrice.trim());
      if (params.maxPrice?.trim()) query = query.lte('default_price', params.maxPrice.trim());
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) {
          query = query.or(`name.ilike.%${q}%,sku.ilike.%${q}%,description.ilike.%${q}%`);
        }
      }

      const sortColumn = params.sortBy === 'defaultPrice' ? 'default_price' : params.sortBy === 'createdAt' ? 'created_at' : 'name';
      query = query.order(sortColumn, { ascending: params.sortDir !== 'desc' }).range(from, to);

      const { data, error, count } = await query;
      if (error) throw new Error(error.message);

      const items: Product[] = (data ?? []).map((p) => {
        const rawJoin = Array.isArray((p as Record<string, unknown>).product_default_taxes)
          ? ((p as Record<string, unknown>).product_default_taxes as Array<{ tax_rate_id: string; sort_order: number }>)
          : [];
        rawJoin.sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
        const defaultTaxRateIds =
          rawJoin.length > 0
            ? rawJoin.map((j) => String(j.tax_rate_id))
            : p.default_tax_rate_id
              ? [String(p.default_tax_rate_id)]
              : [];
        return {
          id: p.id,
          businessId: p.business_id,
          itemType: p.item_type,
          sku: p.sku,
          name: p.name,
          description: p.description,
          categoryId: p.category_id,
          unitId: p.unit_id,
          defaultPrice: String(p.default_price),
          defaultCost: String(p.default_cost),
          defaultTaxRateId: p.default_tax_rate_id ?? defaultTaxRateIds[0] ?? null,
          defaultTaxRateIds,
          isActive: p.is_active,
          createdAt: p.created_at,
          updatedAt: p.updated_at,
          deletedAt: p.deleted_at,
        };
      });
      const total = count ?? items.length;
      return {
        items,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    },

    async findSimilarProducts(businessId: string, name: string, sku?: string | null, excludeId?: string): Promise<Product[]> {
      requireSupabase();
      const q = name.trim().split(/\s+/)[0] || '';
      if (!q && !sku?.trim()) return [];
      const res = await this.queryProducts(businessId, { search: q || sku || '', pageSize: 25 });
      return res.items.filter((p) => p.id !== excludeId);
    },

    async saveProduct(businessId: string, input: ProductInput, productId?: string): Promise<Product> {
      const sb = requireSupabase();
      const normalizedTaxIds = Array.from(
        new Set(
          (input.defaultTaxRateIds && input.defaultTaxRateIds.length > 0
            ? input.defaultTaxRateIds
            : input.defaultTaxRateId
              ? [input.defaultTaxRateId]
              : []
          ).filter((id): id is string => Boolean(id)),
        ),
      );
      const payload = {
        business_id: businessId,
        item_type: input.itemType,
        sku: input.sku?.trim() || null,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        category_id: input.categoryId || null,
        unit_id: input.unitId || null,
        default_price: input.defaultPrice || '0',
        default_cost: input.defaultCost || '0',
        default_tax_rate_id: normalizedTaxIds[0] || null,
        is_active: input.isActive,
      };
      const query = productId
        ? sb.from('products').update(payload).eq('id', productId).eq('business_id', businessId).select('*').single()
        : sb.from('products').insert(payload).select('*').single();
      const { data, error } = await query;
      if (error) throw new Error(error.message);

      if (productId) {
        await sb.from('product_default_taxes').delete().eq('business_id', businessId).eq('product_id', data.id);
      }
      if (normalizedTaxIds.length > 0) {
        const { error: pdtErr } = await sb.from('product_default_taxes').insert(
          normalizedTaxIds.map((taxId, idx) => ({
            business_id: businessId,
            product_id: data.id,
            tax_rate_id: taxId,
            sort_order: idx,
          })),
        );
        if (pdtErr) throw new Error(pdtErr.message);
      }

      return {
        id: data.id,
        businessId: data.business_id,
        itemType: data.item_type,
        sku: data.sku,
        name: data.name,
        description: data.description,
        categoryId: data.category_id,
        unitId: data.unit_id,
        defaultPrice: String(data.default_price),
        defaultCost: String(data.default_cost),
        defaultTaxRateId: data.default_tax_rate_id,
        defaultTaxRateIds: normalizedTaxIds,
        isActive: data.is_active,
        createdAt: data.created_at,
        updatedAt: data.updated_at,
        deletedAt: data.deleted_at,
      };
    },

    async deleteProduct(businessId: string, productId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('products')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', productId)
        .eq('business_id', businessId);
      if (error) throw new Error(error.message);
    },

    async createCategory(businessId: string, name: string, description?: string): Promise<ProductCategory> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('product_categories')
        .insert({ business_id: businessId, name: name.trim(), description: description?.trim() || null })
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return { id: data.id, businessId: data.business_id, name: data.name, description: data.description };
    },

    async createUnit(businessId: string, name: string, symbol: string, precisionScale: number): Promise<Unit> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('units')
        .insert({ business_id: businessId, name: name.trim(), symbol: symbol.trim(), precision_scale: precisionScale })
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return { id: data.id, businessId: data.business_id, name: data.name, symbol: data.symbol, precisionScale: data.precision_scale };
    },

    async querySalespeople(businessId: string, params: SalespersonQueryParams): Promise<PaginatedResult<Salesperson>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('salespeople')
        .select('*', { count: 'exact' })
        .eq('business_id', businessId)
        .is('deleted_at', null);

      if (params.status === 'active') query = query.eq('is_active', true);
      if (params.status === 'inactive') query = query.eq('is_active', false);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) {
          query = query.or(`name.ilike.%${q}%,email.ilike.%${q}%,phone.ilike.%${q}%`);
        }
      }
      const sortColumn = params.sortBy === 'commissionRate' ? 'commission_rate' : params.sortBy === 'createdAt' ? 'created_at' : 'name';
      query = query.order(sortColumn, { ascending: params.sortDir !== 'desc' }).range(from, to);

      const { data, error, count } = await query;
      if (error) throw new Error(error.message);

      const items: Salesperson[] = (data ?? []).map((s) => ({
        id: s.id,
        businessId: s.business_id,
        name: s.name,
        email: s.email,
        phone: s.phone,
        commissionRate: String(s.commission_rate),
        isActive: s.is_active,
        createdAt: s.created_at,
        updatedAt: s.updated_at,
        deletedAt: s.deleted_at,
      }));
      const total = count ?? items.length;
      return {
        items,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    },

    async saveSalesperson(businessId: string, input: SalespersonInput, salespersonId?: string): Promise<Salesperson> {
      const sb = requireSupabase();
      const payload = {
        business_id: businessId,
        name: input.name.trim(),
        email: input.email?.trim() || null,
        phone: input.phone?.trim() || null,
        commission_rate: input.commissionRate || '0',
        is_active: input.isActive,
      };
      const query = salespersonId
        ? sb.from('salespeople').update(payload).eq('id', salespersonId).eq('business_id', businessId).select('*').single()
        : sb.from('salespeople').insert(payload).select('*').single();
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return {
        id: data.id,
        businessId: data.business_id,
        name: data.name,
        email: data.email,
        phone: data.phone,
        commissionRate: String(data.commission_rate),
        isActive: data.is_active,
        createdAt: data.created_at,
        updatedAt: data.updated_at,
        deletedAt: data.deleted_at,
      };
    },

    async deleteSalesperson(businessId: string, salespersonId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('salespeople')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', salespersonId)
        .eq('business_id', businessId);
      if (error) throw new Error(error.message);
    },

    async listSavedFilters(businessId: string, moduleKey: string): Promise<SavedFilter[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('saved_filters')
        .select('*')
        .eq('business_id', businessId)
        .eq('module_key', moduleKey)
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((f) => ({
        id: f.id,
        businessId: f.business_id,
        moduleKey: f.module_key,
        name: f.name,
        filterJson: f.filter_json,
        createdAt: f.created_at,
      }));
    },

    async saveFilterPreset(businessId: string, moduleKey: string, name: string, filterJson: SavedFilter['filterJson']): Promise<SavedFilter> {
      const sb = requireSupabase();
      const { data: userData } = await sb.auth.getUser();
      if (!userData.user) throw new Error('Authenticated user required.');
      const { data, error } = await sb
        .from('saved_filters')
        .insert({
          business_id: businessId,
          user_id: userData.user.id,
          module_key: moduleKey,
          name: name.trim(),
          filter_json: filterJson,
        })
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return {
        id: data.id,
        businessId: data.business_id,
        moduleKey: data.module_key,
        name: data.name,
        filterJson: data.filter_json,
        createdAt: data.created_at,
      };
    },

    async deleteSavedFilter(businessId: string, filterId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb.from('saved_filters').delete().eq('id', filterId).eq('business_id', businessId);
      if (error) throw new Error(error.message);
    },

    async markNotificationRead(businessId: string, notificationId: string): Promise<void> {
      const sb = requireSupabase();
      await sb
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('id', notificationId)
        .eq('business_id', businessId);
    },

    async saveDocumentTemplate(
      businessId: string,
      templateId: string,
      patch: Partial<{
        name: string;
        layoutKey: DocumentTemplate['layoutKey'];
        showLogo: boolean;
        showLetterhead: boolean;
        showStamp: boolean;
        showSignature: boolean;
        headerConfig: Partial<DocumentHeaderConfig>;
        footerConfig: Partial<DocumentFooterConfig>;
        marginTopMm: number;
        marginRightMm: number;
        marginBottomMm: number;
        marginLeftMm: number;
        stampPlacement: StampSignaturePlacement;
        signaturePlacement: StampSignaturePlacement;
      }>,
    ): Promise<DocumentTemplate> {
      const sb = requireSupabase();
      const { data: existing, error: fetchErr } = await sb
        .from('document_templates')
        .select('*')
        .eq('id', templateId)
        .eq('business_id', businessId)
        .single();
      if (fetchErr || !existing) throw new Error(fetchErr?.message || 'Template not found.');

      const curr = mapTemplateRow(existing as Record<string, unknown>);
      const clampMargin = (val: number | undefined, fallback: number) =>
        typeof val === 'number' && Number.isFinite(val) ? Math.min(50, Math.max(5, Math.round(val))) : fallback;

      const { data, error } = await sb
        .from('document_templates')
        .update({
          name: patch.name !== undefined ? patch.name.trim() || curr.name : curr.name,
          layout_key: patch.layoutKey ?? curr.layoutKey,
          show_logo: patch.showLogo ?? curr.showLogo,
          show_letterhead: patch.showLetterhead ?? curr.showLetterhead,
          show_stamp: patch.showStamp ?? curr.showStamp,
          show_signature: patch.showSignature ?? curr.showSignature,
          header_config: patch.headerConfig ? { ...curr.headerConfig, ...patch.headerConfig } : curr.headerConfig,
          footer_config: patch.footerConfig ? { ...curr.footerConfig, ...patch.footerConfig } : curr.footerConfig,
          margin_top_mm: clampMargin(patch.marginTopMm, curr.marginTopMm),
          margin_right_mm: clampMargin(patch.marginRightMm, curr.marginRightMm),
          margin_bottom_mm: clampMargin(patch.marginBottomMm, curr.marginBottomMm),
          margin_left_mm: clampMargin(patch.marginLeftMm, curr.marginLeftMm),
          stamp_placement: patch.stampPlacement ?? curr.stampPlacement,
          signature_placement: patch.signaturePlacement ?? curr.signaturePlacement,
        })
        .eq('id', templateId)
        .eq('business_id', businessId)
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return mapTemplateRow(data as Record<string, unknown>);
    },

    async queryQuotations(businessId: string, params: QuotationQueryParams = {}): Promise<PaginatedResult<Quotation>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('quotations')
        .select('*, quotation_items(*, quotation_item_taxes(*))', { count: 'exact' })
        .eq('business_id', businessId);

      if (params.status && params.status !== 'all') query = query.eq('status', params.status);
      if (params.partyId && params.partyId !== 'all') query = query.eq('party_id', params.partyId);
      if (params.dateFrom) query = query.gte('issue_date', params.dateFrom);
      if (params.dateTo) query = query.lte('issue_date', params.dateTo);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) {
          query = query.or(
            `document_number.ilike.%${q}%,notes.ilike.%${q}%,party_snapshot->>displayName.ilike.%${q}%,recipient_snapshot->>displayName.ilike.%${q}%`,
          );
        }
      }

      const sortColumn =
        params.sortBy === 'grandTotal' ? 'grand_total' : params.sortBy === 'documentNumber' ? 'document_number' : 'issue_date';
      query = query.order(sortColumn, { ascending: params.sortDir === 'asc' }).range(from, to);

      const { data, error, count } = await query;
      if (error) throw new Error(error.message);

      const docIds = (data ?? []).map((r) => String(r.id));
      const taxMap = new Map<string, DocumentTaxLine[]>();
      if (docIds.length > 0) {
        const { data: taxRows } = await sb
          .from('document_tax_lines')
          .select('*')
          .eq('business_id', businessId)
          .eq('document_type', 'quotation')
          .in('document_id', docIds)
          .order('calculation_order', { ascending: true });
        for (const tr of taxRows ?? []) {
          const did = String(tr.document_id);
          const arr = taxMap.get(did) ?? [];
          arr.push(mapTaxLineRow(tr as Record<string, unknown>));
          taxMap.set(did, arr);
        }
      }

      const items = (data ?? []).map((row) =>
        mapQuotationRow(row as Record<string, unknown>, taxMap.get(String(row.id)) ?? []),
      );
      const total = count ?? items.length;
      return {
        items,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    },

    async getQuotation(businessId: string, quotationId: string): Promise<Quotation> {
      const sb = requireSupabase();
      const [{ data, error }, { data: taxRows }] = await Promise.all([
        sb
          .from('quotations')
          .select('*, quotation_items(*, quotation_item_taxes(*))')
          .eq('business_id', businessId)
          .eq('id', quotationId)
          .single(),
        sb
          .from('document_tax_lines')
          .select('*')
          .eq('business_id', businessId)
          .eq('document_type', 'quotation')
          .eq('document_id', quotationId)
          .order('calculation_order', { ascending: true }),
      ]);
      if (error) throw new Error(error.message);
      return mapQuotationRow(
        data as Record<string, unknown>,
        (taxRows ?? []).map((r) => mapTaxLineRow(r as Record<string, unknown>)),
      );
    },

    async saveQuotationDraft(businessId: string, input: QuotationInput, quotationId?: string): Promise<Quotation> {
      const sb = requireSupabase();
      if (!input.items.length) throw new Error('At least one line item is required.');
      const resolvedPartyId = input.partyId || null;
      const resolvedRecipientSnap = resolvedPartyId ? null : normalizeRecipientInput(input.recipientSnapshot);

      const [{ data: biz, error: bErr }, { data: set, error: sErr }] = await Promise.all([
        sb.from('businesses').select('default_currency').eq('id', businessId).single(),
        sb.from('business_settings').select('rounding_mode, decimal_places_override').eq('business_id', businessId).single(),
      ]);
      if (bErr || sErr || !biz || !set) throw new Error('Failed to load business currency configuration.');

      const calculated = calculateDocumentTotals({
        items: input.items,
        transactionCurrency: input.transactionCurrency || biz.default_currency,
        baseCurrency: biz.default_currency,
        exchangeRate: input.exchangeRate || '1',
        roundingMode: set.rounding_mode,
        decimalPlacesOverride: set.decimal_places_override,
      });

      const requestedSalespersonId = input.salespersonId ? input.salespersonId.trim() || null : null;
      if (requestedSalespersonId) {
        let keepExisting = false;
        if (quotationId) {
          const { data: existingQ } = await sb
            .from('quotations')
            .select('salesperson_id')
            .eq('id', quotationId)
            .eq('business_id', businessId)
            .maybeSingle();
          if (existingQ?.salesperson_id === requestedSalespersonId) {
            keepExisting = true;
          }
        }
        if (!keepExisting) {
          const { data: spRow, error: spErr } = await sb
            .from('salespeople')
            .select('id')
            .eq('id', requestedSalespersonId)
            .eq('business_id', businessId)
            .is('deleted_at', null)
            .maybeSingle();
          if (spErr) throw new Error(spErr.message);
          if (!spRow) throw new Error('Salesperson not found in active business.');
        }
      }

      const headerPayload = {
        business_id: businessId,
        party_id: resolvedPartyId,
        recipient_snapshot: resolvedRecipientSnap,
        salesperson_id: requestedSalespersonId,
        template_id: input.templateId || null,
        issue_date: input.issueDate,
        expiry_date: input.expiryDate || null,
        transaction_currency: input.transactionCurrency || biz.default_currency,
        base_currency: biz.default_currency,
        exchange_rate: input.exchangeRate || '1',
        subtotal: calculated.subtotal,
        discount_total: calculated.discountTotal,
        taxable_amount: calculated.taxableAmount,
        additional_tax_total: calculated.additionalTaxTotal,
        gross_total: calculated.grossTotal,
        withholding_total: calculated.withholdingTotal,
        tax_total: calculated.taxTotal,
        grand_total: calculated.grandTotal,
        base_grand_total: calculated.baseGrandTotal,
        notes: input.notes?.trim() || null,
        terms: input.terms?.trim() || null,
      };

      const { data: savedHeader, error: hErr } = quotationId
        ? await sb
            .from('quotations')
            .update(headerPayload)
            .eq('id', quotationId)
            .eq('business_id', businessId)
            .is('locked_at', null)
            .select('id')
            .single()
        : await sb.from('quotations').insert({ ...headerPayload, status: 'draft' }).select('id').single();

      if (hErr) throw new Error(hErr.message);

      if (quotationId) {
        const { error: delErr } = await sb
          .from('quotation_items')
          .delete()
          .eq('business_id', businessId)
          .eq('quotation_id', savedHeader.id);
        if (delErr) throw new Error(delErr.message);
      }

      const { data: insertedItems, error: itemsErr } = await sb
        .from('quotation_items')
        .insert(
          calculated.lines.map((l, idx) => ({
            business_id: businessId,
            quotation_id: savedHeader.id,
            line_order: idx,
            product_id: l.productId || null,
            item_type: l.itemType,
            sku: l.sku?.trim() || null,
            description: l.description.trim(),
            quantity: l.quantity,
            unit_id: l.unitId || null,
            unit_symbol: l.unitSymbol || null,
            unit_price: l.unitPrice,
            discount_type: l.discountType,
            discount_value: l.discountValue || '0',
            discount_amount: l.discountAmount,
            tax_rate_id: l.taxRateId || null,
            tax_rate_name: l.taxRateName || null,
            tax_type: l.taxType,
            tax_rate_percent: l.taxRatePercent || '0',
            line_subtotal: l.lineSubtotal,
            line_tax_amount: l.lineTaxAmount,
            line_total: l.lineTotal,
          })),
        )
        .select('id, line_order');
      if (itemsErr) throw new Error(itemsErr.message);

      const itemByOrder = new Map((insertedItems ?? []).map((row) => [Number(row.line_order), String(row.id)]));
      const itemTaxRows = calculated.lines.flatMap((l, idx) => {
        const itemId = itemByOrder.get(idx);
        if (!itemId) return [];
        return (l.taxes ?? []).map((t) => ({
          business_id: businessId,
          quotation_id: savedHeader.id,
          quotation_item_id: itemId,
          tax_rate_id: t.taxRateId || null,
          tax_name: t.taxName,
          tax_code: t.taxCode || null,
          tax_category: t.taxCategory,
          tax_type: t.taxType,
          taxable_base: t.taxableBase,
          rate_percent: t.ratePercent,
          calculation_order: t.calculationOrder,
          preceding_tax_ids: t.precedingTaxIds,
          is_compound: t.isCompound,
          is_withholding: t.isWithholding,
          taxable_amount: t.taxableAmount,
          tax_amount: t.taxAmount,
          sort_order: t.sortOrder,
        }));
      });
      if (itemTaxRows.length > 0) {
        const { error: qitErr } = await sb.from('quotation_item_taxes').insert(itemTaxRows);
        if (qitErr) throw new Error(qitErr.message);
      }

      return this.getQuotation(businessId, savedHeader.id);
    },

    async issueQuotation(businessId: string, quotationId: string): Promise<Quotation> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_issue_quotation', {
        p_business_id: businessId,
        p_quotation_id: quotationId,
      });
      if (error) throw new Error(error.message);
      return this.getQuotation(businessId, quotationId);
    },

    async updateQuotationStatus(
      businessId: string,
      quotationId: string,
      nextStatus: Exclude<QuotationStatus, 'draft'>,
    ): Promise<Quotation> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('quotations')
        .update({
          status: nextStatus,
          cancelled_at: nextStatus === 'cancelled' ? new Date().toISOString() : undefined,
        })
        .eq('id', quotationId)
        .eq('business_id', businessId);
      if (error) throw new Error(error.message);
      return this.getQuotation(businessId, quotationId);
    },

    async deleteQuotationDraft(businessId: string, quotationId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('quotations')
        .delete()
        .eq('id', quotationId)
        .eq('business_id', businessId)
        .is('locked_at', null);
      if (error) throw new Error(error.message);
    },

    async convertQuotationToInvoice(businessId: string, quotationId: string, issueImmediately = false): Promise<Invoice> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_convert_quotation_to_invoice', {
        p_business_id: businessId,
        p_quotation_id: quotationId,
        p_issue_immediately: issueImmediately,
      });
      if (error) throw new Error(error.message);
      return this.getInvoice(businessId, String((data as { id: string }).id));
    },

    async queryInvoices(businessId: string, params: InvoiceQueryParams = {}): Promise<PaginatedResult<Invoice>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('invoices')
        .select('*, invoice_items(*, invoice_item_taxes(*))', { count: 'exact' })
        .eq('business_id', businessId);

      if (params.status && params.status !== 'all') query = query.eq('status', params.status);
      if (params.partyId && params.partyId !== 'all') query = query.eq('party_id', params.partyId);
      if (params.dateFrom) query = query.gte('issue_date', params.dateFrom);
      if (params.dateTo) query = query.lte('issue_date', params.dateTo);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) {
          query = query.or(
            `document_number.ilike.%${q}%,notes.ilike.%${q}%,party_snapshot->>displayName.ilike.%${q}%,recipient_snapshot->>displayName.ilike.%${q}%`,
          );
        }
      }

      const sortColumn =
        params.sortBy === 'grandTotal'
          ? 'grand_total'
          : params.sortBy === 'dueDate'
            ? 'due_date'
            : params.sortBy === 'documentNumber'
              ? 'document_number'
              : 'issue_date';
      query = query.order(sortColumn, { ascending: params.sortDir === 'asc' }).range(from, to);

      const { data, error, count } = await query;
      if (error) throw new Error(error.message);

      const docIds = (data ?? []).map((r) => String(r.id));
      const taxMap = new Map<string, DocumentTaxLine[]>();
      if (docIds.length > 0) {
        const { data: taxRows } = await sb
          .from('document_tax_lines')
          .select('*')
          .eq('business_id', businessId)
          .eq('document_type', 'invoice')
          .in('document_id', docIds)
          .order('calculation_order', { ascending: true });
        for (const tr of taxRows ?? []) {
          const did = String(tr.document_id);
          const arr = taxMap.get(did) ?? [];
          arr.push(mapTaxLineRow(tr as Record<string, unknown>));
          taxMap.set(did, arr);
        }
      }

      const items = (data ?? []).map((row) =>
        mapInvoiceRow(row as Record<string, unknown>, taxMap.get(String(row.id)) ?? []),
      );
      const total = count ?? items.length;
      return {
        items,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    },

    async getInvoice(businessId: string, invoiceId: string): Promise<Invoice> {
      const sb = requireSupabase();
      const [{ data, error }, { data: taxRows }] = await Promise.all([
        sb
          .from('invoices')
          .select('*, invoice_items(*, invoice_item_taxes(*))')
          .eq('business_id', businessId)
          .eq('id', invoiceId)
          .single(),
        sb
          .from('document_tax_lines')
          .select('*')
          .eq('business_id', businessId)
          .eq('document_type', 'invoice')
          .eq('document_id', invoiceId)
          .order('calculation_order', { ascending: true }),
      ]);
      if (error) throw new Error(error.message);
      return mapInvoiceRow(
        data as Record<string, unknown>,
        (taxRows ?? []).map((r) => mapTaxLineRow(r as Record<string, unknown>)),
      );
    },

    async saveInvoiceDraft(businessId: string, input: InvoiceInput, invoiceId?: string): Promise<Invoice> {
      const sb = requireSupabase();
      if (!input.items.length) throw new Error('At least one line item is required.');
      const resolvedPartyId = input.partyId || null;
      const resolvedRecipientSnap = resolvedPartyId ? null : normalizeRecipientInput(input.recipientSnapshot);

      const [{ data: biz, error: bErr }, { data: set, error: sErr }] = await Promise.all([
        sb.from('businesses').select('default_currency').eq('id', businessId).single(),
        sb.from('business_settings').select('rounding_mode, decimal_places_override').eq('business_id', businessId).single(),
      ]);
      if (bErr || sErr || !biz || !set) throw new Error('Failed to load business currency configuration.');

      const calculated = calculateDocumentTotals({
        items: input.items,
        transactionCurrency: input.transactionCurrency || biz.default_currency,
        baseCurrency: biz.default_currency,
        exchangeRate: input.exchangeRate || '1',
        roundingMode: set.rounding_mode,
        decimalPlacesOverride: set.decimal_places_override,
      });

      const requestedSalespersonId = input.salespersonId ? input.salespersonId.trim() || null : null;
      if (requestedSalespersonId) {
        let keepExisting = false;
        if (invoiceId) {
          const { data: existingInv } = await sb
            .from('invoices')
            .select('salesperson_id')
            .eq('id', invoiceId)
            .eq('business_id', businessId)
            .maybeSingle();
          if (existingInv?.salesperson_id === requestedSalespersonId) {
            keepExisting = true;
          }
        }
        if (!keepExisting) {
          const { data: spRow, error: spErr } = await sb
            .from('salespeople')
            .select('id')
            .eq('id', requestedSalespersonId)
            .eq('business_id', businessId)
            .is('deleted_at', null)
            .maybeSingle();
          if (spErr) throw new Error(spErr.message);
          if (!spRow) throw new Error('Salesperson not found in active business.');
        }
      }

      const headerPayload = {
        business_id: businessId,
        party_id: resolvedPartyId,
        recipient_snapshot: resolvedRecipientSnap,
        salesperson_id: requestedSalespersonId,
        source_quotation_id: input.sourceQuotationId || null,
        template_id: input.templateId || null,
        issue_date: input.issueDate,
        due_date: input.dueDate || null,
        transaction_currency: input.transactionCurrency || biz.default_currency,
        base_currency: biz.default_currency,
        exchange_rate: input.exchangeRate || '1',
        subtotal: calculated.subtotal,
        discount_total: calculated.discountTotal,
        taxable_amount: calculated.taxableAmount,
        additional_tax_total: calculated.additionalTaxTotal,
        gross_total: calculated.grossTotal,
        withholding_total: calculated.withholdingTotal,
        tax_total: calculated.taxTotal,
        grand_total: calculated.grandTotal,
        base_grand_total: calculated.baseGrandTotal,
        notes: input.notes?.trim() || null,
        terms: input.terms?.trim() || null,
      };

      const { data: savedHeader, error: hErr } = invoiceId
        ? await sb
            .from('invoices')
            .update(headerPayload)
            .eq('id', invoiceId)
            .eq('business_id', businessId)
            .is('locked_at', null)
            .select('id')
            .single()
        : await sb.from('invoices').insert({ ...headerPayload, status: 'draft' }).select('id').single();

      if (hErr) throw new Error(hErr.message);

      if (invoiceId) {
        const { error: delErr } = await sb
          .from('invoice_items')
          .delete()
          .eq('business_id', businessId)
          .eq('invoice_id', savedHeader.id);
        if (delErr) throw new Error(delErr.message);
      }

      const { data: insertedItems, error: itemsErr } = await sb
        .from('invoice_items')
        .insert(
          calculated.lines.map((l, idx) => ({
            business_id: businessId,
            invoice_id: savedHeader.id,
            line_order: idx,
            product_id: l.productId || null,
            item_type: l.itemType,
            sku: l.sku?.trim() || null,
            description: l.description.trim(),
            quantity: l.quantity,
            unit_id: l.unitId || null,
            unit_symbol: l.unitSymbol || null,
            unit_price: l.unitPrice,
            discount_type: l.discountType,
            discount_value: l.discountValue || '0',
            discount_amount: l.discountAmount,
            tax_rate_id: l.taxRateId || null,
            tax_rate_name: l.taxRateName || null,
            tax_type: l.taxType,
            tax_rate_percent: l.taxRatePercent || '0',
            line_subtotal: l.lineSubtotal,
            line_tax_amount: l.lineTaxAmount,
            line_total: l.lineTotal,
          })),
        )
        .select('id, line_order');
      if (itemsErr) throw new Error(itemsErr.message);

      const itemByOrder = new Map((insertedItems ?? []).map((row) => [Number(row.line_order), String(row.id)]));
      const itemTaxRows = calculated.lines.flatMap((l, idx) => {
        const itemId = itemByOrder.get(idx);
        if (!itemId) return [];
        return (l.taxes ?? []).map((t) => ({
          business_id: businessId,
          invoice_id: savedHeader.id,
          invoice_item_id: itemId,
          tax_rate_id: t.taxRateId || null,
          tax_name: t.taxName,
          tax_code: t.taxCode || null,
          tax_category: t.taxCategory,
          tax_type: t.taxType,
          taxable_base: t.taxableBase,
          rate_percent: t.ratePercent,
          calculation_order: t.calculationOrder,
          preceding_tax_ids: t.precedingTaxIds,
          is_compound: t.isCompound,
          is_withholding: t.isWithholding,
          taxable_amount: t.taxableAmount,
          tax_amount: t.taxAmount,
          sort_order: t.sortOrder,
        }));
      });
      if (itemTaxRows.length > 0) {
        const { error: iitErr } = await sb.from('invoice_item_taxes').insert(itemTaxRows);
        if (iitErr) throw new Error(iitErr.message);
      }

      return this.getInvoice(businessId, savedHeader.id);
    },

    async issueInvoice(businessId: string, invoiceId: string): Promise<Invoice> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_issue_invoice', {
        p_business_id: businessId,
        p_invoice_id: invoiceId,
      });
      if (error) throw new Error(error.message);
      return this.getInvoice(businessId, invoiceId);
    },

    async issueInvoiceWithPayment(
      businessId: string,
      invoiceId: string,
      initialPayment: InitialPaymentInput = { mode: 'none' },
    ): Promise<IssueInvoiceWithPaymentResult> {
      const sb = requireSupabase();
      const mode = initialPayment?.mode ?? 'none';
      const { data, error } = await sb.rpc('rpc_issue_invoice_with_payment', {
        p_business_id: businessId,
        p_invoice_id: invoiceId,
        p_payment_mode: mode,
        p_payment_amount: mode === 'partial' ? initialPayment.amount ?? null : null,
        p_payment_date: mode !== 'none' ? initialPayment.paymentDate || null : null,
        p_payment_method: mode !== 'none' ? initialPayment.paymentMethod || 'bank_transfer' : 'bank_transfer',
        p_reference_no: mode !== 'none' ? initialPayment.referenceNo || null : null,
        p_notes: mode !== 'none' ? initialPayment.notes || null : null,
      });
      if (error) throw new Error(error.message);
      const resObj = (data ?? {}) as { invoiceId?: string; paymentId?: string | null };
      const issuedInv = await this.getInvoice(businessId, resObj.invoiceId || invoiceId);
      let recordedPayment: CustomerPayment | null = null;
      if (resObj.paymentId) {
        const { data: payRow, error: payErr } = await sb
          .from('payments')
          .select('*, payment_allocations(*)')
          .eq('business_id', businessId)
          .eq('id', resObj.paymentId)
          .single();
        if (payErr) throw new Error(payErr.message);
        recordedPayment = mapCustomerPaymentRow(payRow as Record<string, unknown>);
      }
      return { invoice: issuedInv, payment: recordedPayment };
    },

    async getInvoicePaymentSummary(businessId: string, invoiceId: string): Promise<InvoicePaymentSummaryData> {
      const sb = requireSupabase();
      const [invRes, balRes, allocRes, refundRes, setRes] = await Promise.all([
        sb
          .from('invoices')
          .select('id, status, transaction_currency, grand_total')
          .eq('business_id', businessId)
          .eq('id', invoiceId)
          .single(),
        sb
          .from('v_invoice_balances')
          .select('*')
          .eq('business_id', businessId)
          .eq('invoice_id', invoiceId)
          .maybeSingle(),
        sb
          .from('payment_allocations')
          .select('id, allocated_amount, payments!inner(document_number, payment_date, payment_method, reference_no, status)')
          .eq('business_id', businessId)
          .eq('invoice_id', invoiceId),
        sb
          .from('refund_allocations')
          .select('original_payment_allocation_id, refunded_amount, payment_refunds!inner(status)')
          .eq('business_id', businessId)
          .eq('invoice_id', invoiceId),
        sb
          .from('business_settings')
          .select('decimal_places_override')
          .eq('business_id', businessId)
          .maybeSingle(),
      ]);

      if (invRes.error) throw new Error(invRes.error.message);
      if (balRes.error) throw new Error(balRes.error.message);
      if (allocRes.error) throw new Error(allocRes.error.message);
      if (refundRes.error) throw new Error(refundRes.error.message);

      const decimals = getEffectiveDecimalPlaces(
        String(invRes.data.transaction_currency),
        (setRes.data?.decimal_places_override as number | null | undefined) ?? null,
      );

      const refundedByAllocId = new Map<string, Decimal>();
      for (const rr of refundRes.data ?? []) {
        const refHeader = (rr as { payment_refunds?: { status?: string } | Array<{ status?: string }> }).payment_refunds;
        const refStatus = Array.isArray(refHeader) ? refHeader[0]?.status : refHeader?.status;
        if (refStatus !== 'recorded') continue;
        const allocId = String((rr as { original_payment_allocation_id: string }).original_payment_allocation_id);
        refundedByAllocId.set(
          allocId,
          (refundedByAllocId.get(allocId) ?? new Decimal(0)).plus(String((rr as { refunded_amount: string }).refunded_amount || 0)),
        );
      }

      const receipts: InvoicePaymentReceiptItem[] = [];
      for (const ar of allocRes.data ?? []) {
        const rawPay = (ar as {
          payments?:
            | { document_number: string; payment_date: string; payment_method: PaymentMethod; reference_no: string | null; status: string }
            | Array<{ document_number: string; payment_date: string; payment_method: PaymentMethod; reference_no: string | null; status: string }>;
        }).payments;
        const pay = Array.isArray(rawPay) ? rawPay[0] : rawPay;
        if (!pay || pay.status !== 'recorded') continue;

        const allocDec = new Decimal(String((ar as { allocated_amount: string }).allocated_amount || 0));
        const refDec = refundedByAllocId.get(String((ar as { id: string }).id)) ?? new Decimal(0);
        const netDec = Decimal.max(0, allocDec.minus(refDec));
        receipts.push({
          paymentNumber: String(pay.document_number),
          paymentDate: String(pay.payment_date),
          paymentMethod: pay.payment_method,
          referenceNo: pay.reference_no ? String(pay.reference_no) : null,
          allocatedAmount: allocDec.toFixed(decimals),
          refundedAmount: refDec.toFixed(decimals),
          netAllocatedAmount: netDec.toFixed(decimals),
        });
      }

      receipts.sort((a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.paymentNumber.localeCompare(b.paymentNumber));

      const bal = balRes.data;
      const grandStr = new Decimal(String(invRes.data.grand_total || 0)).toFixed(decimals);
      return {
        invoiceId: String(invRes.data.id),
        transactionCurrency: String(invRes.data.transaction_currency),
        finalPayable: grandStr,
        netAmountPaid: new Decimal(String(bal?.net_amount_paid ?? 0)).toFixed(decimals),
        creditApplied: new Decimal(String(bal?.credit_applied ?? 0)).toFixed(decimals),
        balanceDue: bal ? new Decimal(String(bal.balance_due ?? 0)).toFixed(decimals) : grandStr,
        paymentStatus: (bal?.payment_status as DerivedPaymentStatus) ?? (invRes.data.status === 'cancelled' ? 'cancelled' : 'unpaid'),
        receipts,
      };
    },

    async saveRecipientAsCustomer(businessId: string, documentType: SalesDocumentType, documentId: string): Promise<Party> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_save_one_time_recipient_as_customer', {
        p_business_id: businessId,
        p_document_type: documentType,
        p_document_id: documentId,
      });
      if (error) throw new Error(error.message);
      const savedId = String((data as { id: string }).id);
      const { data: partyRow, error: pErr } = await sb
        .from('parties')
        .select('*, party_roles(*), party_addresses(*)')
        .eq('business_id', businessId)
        .eq('id', savedId)
        .single();
      if (pErr || !partyRow) throw new Error(pErr?.message || 'Failed to load created customer.');
      return {
        id: partyRow.id,
        businessId: partyRow.business_id,
        displayName: partyRow.display_name,
        legalName: partyRow.legal_name,
        email: partyRow.email,
        phone: partyRow.phone,
        taxId: partyRow.tax_id,
        defaultCurrency: partyRow.default_currency,
        paymentTermsDays: partyRow.payment_terms_days,
        notes: partyRow.notes,
        isActive: partyRow.is_active,
        createdAt: partyRow.created_at,
        updatedAt: partyRow.updated_at,
        deletedAt: partyRow.deleted_at,
        roles: (partyRow.party_roles ?? []).map((r: Record<string, unknown>) => ({
          id: String(r.id),
          businessId: String(r.business_id),
          partyId: String(r.party_id),
          role: r.role as 'customer' | 'vendor',
          creditLimit: String(r.credit_limit),
          openingBalance: String(r.opening_balance),
        })),
        addresses: (partyRow.party_addresses ?? []).map((a: Record<string, unknown>) => ({
          id: String(a.id),
          businessId: String(a.business_id),
          partyId: String(a.party_id),
          addressType: a.address_type as 'billing' | 'shipping' | 'registered',
          line1: String(a.line1),
          line2: a.line2 ? String(a.line2) : null,
          city: a.city ? String(a.city) : null,
          state: a.state ? String(a.state) : null,
          postalCode: a.postal_code ? String(a.postal_code) : null,
          countryCode: String(a.country_code),
          isDefault: Boolean(a.is_default),
        })),
      };
    },

    async cancelInvoice(businessId: string, invoiceId: string, reason: string): Promise<Invoice> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_cancel_invoice', {
        p_business_id: businessId,
        p_invoice_id: invoiceId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      return this.getInvoice(businessId, invoiceId);
    },

    async deleteInvoiceDraft(businessId: string, invoiceId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('invoices')
        .delete()
        .eq('id', invoiceId)
        .eq('business_id', businessId)
        .is('locked_at', null);
      if (error) throw new Error(error.message);
    },

    async listDocumentFiles(
      businessId: string,
      docType?: SalesDocumentType,
      docId?: string,
    ): Promise<DocumentFileRecord[]> {
      const sb = requireSupabase();
      let query = sb
        .from('document_files')
        .select('*')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false });
      if (docType) query = query.eq('document_type', docType);
      if (docId) query = query.eq('document_id', docId);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return (data ?? []).map((f) => ({
        id: f.id,
        businessId: f.business_id,
        documentType: f.document_type,
        documentId: f.document_id,
        documentNumber: f.document_number,
        templateKey: f.template_key,
        fileName: f.file_name,
        mimeType: 'application/pdf',
        fileSizeBytes: Number(f.file_size_bytes),
        storagePath: f.storage_path,
        sha256Hex: f.sha256_hex,
        demoPdfBase64: null,
        createdAt: f.created_at,
      }));
    },

    async generateAndFetchDocumentPdf(
      _businessId: string,
      docType: SalesDocumentType,
      docId: string,
    ): Promise<{ blob: Blob; fileName: string; sha256: string | null }> {
      const sb = requireSupabase();
      const { data } = await sb.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error('Authenticated session required to generate server PDF.');

      const res = await fetch(`/api/documents/${docType}/${docId}/pdf`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: 'Server PDF generation failed.' }));
        throw new Error(errBody.error || 'Server PDF generation failed.');
      }
      const blob = await res.blob();
      const sha256 = res.headers.get('X-Document-Sha256');
      const disp = res.headers.get('Content-Disposition') || '';
      const nameMatch = disp.match(/filename="([^"]+)"/);
      return {
        blob,
        fileName: nameMatch?.[1] || `${docType}-${docId.slice(0, 8)}.pdf`,
        sha256,
      };
    },

    async downloadArchivedDocumentFile(_businessId: string, file: DocumentFileRecord): Promise<Blob> {
      const sb = requireSupabase();
      const { data, error } = await sb.storage.from('document-pdfs').download(file.storagePath);
      if (error || !data) throw new Error(error?.message || 'Failed to download archived PDF.');
      return data;
    },

    // Stage 3 Live Supabase Adapter (strict user-session RLS + atomic PostgreSQL RPCs)
    async getInvoiceBalances(
      businessId: string,
      invoiceIds?: string[],
    ): Promise<Record<string, DerivedInvoiceBalanceDetails>> {
      const sb = requireSupabase();
      let query = sb.from('v_invoice_balances').select('*').eq('business_id', businessId);
      if (invoiceIds && invoiceIds.length > 0) {
        query = query.in('invoice_id', invoiceIds);
      }
      const { data, error } = await query;
      if (error) throw new Error(error.message);

      const map: Record<string, DerivedInvoiceBalanceDetails> = {};
      for (const row of data ?? []) {
        const decimals = getEffectiveDecimalPlaces(String(row.transaction_currency));
        map[String(row.invoice_id)] = {
          invoiceId: String(row.invoice_id),
          grossPaid: new Decimal(String(row.gross_paid ?? 0)).toFixed(decimals),
          refundedAllocated: new Decimal(String(row.refunded_allocated ?? 0)).toFixed(decimals),
          netAmountPaid: new Decimal(String(row.net_amount_paid ?? 0)).toFixed(decimals),
          creditApplied: new Decimal(String(row.credit_applied ?? 0)).toFixed(decimals),
          adjustmentApplied: new Decimal(String(row.adjustment_applied ?? 0)).toFixed(decimals),
          balanceDue: new Decimal(String(row.balance_due ?? 0)).toFixed(decimals),
          paymentStatus: row.payment_status as DerivedPaymentStatus,
        };
      }
      return map;
    },

    async queryCustomerPayments(
      businessId: string,
      params: CustomerPaymentQueryParams = {},
    ): Promise<PaginatedResult<CustomerPayment>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('payments')
        .select('*, payment_allocations(*)', { count: 'exact' })
        .eq('business_id', businessId);

      if (params.status && params.status !== 'all') query = query.eq('status', params.status);
      if (params.partyId && params.partyId !== 'all') {
        query =
          params.partyId === '__one_time__'
            ? query.is('party_id', null)
            : query.eq('party_id', params.partyId);
      }
      if (params.dateFrom) query = query.gte('payment_date', params.dateFrom);
      if (params.dateTo) query = query.lte('payment_date', params.dateTo);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) query = query.or(`document_number.ilike.%${q}%,reference_no.ilike.%${q}%`);
      }

      const { data, error, count } = await query
        .order('payment_date', { ascending: false })
        .order('created_at', { ascending: false })
        .range(from, to);
      if (error) throw new Error(error.message);

      const items = (data ?? []).map((row) => mapCustomerPaymentRow(row as Record<string, unknown>));
      const total = count ?? items.length;
      return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
    },

    async listPaymentRefunds(businessId: string, paymentId?: string): Promise<PaymentRefund[]> {
      const sb = requireSupabase();
      let query = sb
        .from('payment_refunds')
        .select('*, refund_allocations(*)')
        .eq('business_id', businessId)
        .order('refund_date', { ascending: false });
      if (paymentId) query = query.eq('original_payment_id', paymentId);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return (data ?? []).map((row) => mapPaymentRefundRow(row as Record<string, unknown>));
    },

    async recordCustomerPayment(businessId: string, input: CustomerPaymentInput): Promise<CustomerPayment> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_record_customer_payment', {
        p_business_id: businessId,
        p_party_id: input.partyId,
        p_payment_date: input.paymentDate,
        p_transaction_currency: input.transactionCurrency,
        p_exchange_rate: input.exchangeRate,
        p_amount: input.amount,
        p_payment_method: input.paymentMethod,
        p_reference_no: input.referenceNo || null,
        p_notes: input.notes || null,
        p_allocations: input.allocations,
      });
      if (error) throw new Error(error.message);
      const paymentId = String((data as { id: string }).id);
      const { data: row, error: fErr } = await sb
        .from('payments')
        .select('*, payment_allocations(*)')
        .eq('id', paymentId)
        .eq('business_id', businessId)
        .single();
      if (fErr) throw new Error(fErr.message);
      if (input.cashAccountId) {
        const { error: cbErr } = await sb.rpc('rpc_link_cash_bank_source', {
          p_business_id: businessId,
          p_source_type: 'customer_payment',
          p_source_id: paymentId,
          p_account_id: input.cashAccountId,
        });
        if (cbErr) throw new Error(cbErr.message);
      }
      return mapCustomerPaymentRow(row as Record<string, unknown>);
    },

    async allocateCustomerPayment(
      businessId: string,
      paymentId: string,
      allocations: PaymentAllocationInput[],
    ): Promise<CustomerPayment> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_allocate_customer_payment', {
        p_business_id: businessId,
        p_payment_id: paymentId,
        p_allocations: allocations,
      });
      if (error) throw new Error(error.message);
      const { data: row, error: fErr } = await sb
        .from('payments')
        .select('*, payment_allocations(*)')
        .eq('id', paymentId)
        .eq('business_id', businessId)
        .single();
      if (fErr) throw new Error(fErr.message);
      return mapCustomerPaymentRow(row as Record<string, unknown>);
    },

    async recordPaymentRefund(businessId: string, input: PaymentRefundInput): Promise<PaymentRefund> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_record_payment_refund', {
        p_business_id: businessId,
        p_payment_id: input.paymentId,
        p_refund_type: input.refundType,
        p_refund_date: input.refundDate,
        p_amount: input.amount,
        p_payment_method: input.paymentMethod,
        p_reference_no: input.referenceNo || null,
        p_reason: input.reason,
        p_refund_allocations: input.refundAllocations,
      });
      if (error) throw new Error(error.message);
      const refundId = String((data as { id: string }).id);
      const { data: row, error: fErr } = await sb
        .from('payment_refunds')
        .select('*, refund_allocations(*)')
        .eq('id', refundId)
        .eq('business_id', businessId)
        .single();
      if (fErr) throw new Error(fErr.message);
      if (input.cashAccountId) {
        const { error: cbErr } = await sb.rpc('rpc_link_cash_bank_source', {
          p_business_id: businessId,
          p_source_type: 'customer_refund',
          p_source_id: refundId,
          p_account_id: input.cashAccountId,
        });
        if (cbErr) throw new Error(cbErr.message);
      }
      return mapPaymentRefundRow(row as Record<string, unknown>);
    },

    async voidPaymentRefund(businessId: string, refundId: string, reason: string): Promise<PaymentRefund> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_void_payment_refund', {
        p_business_id: businessId,
        p_refund_id: refundId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      const { data: row, error: fErr } = await sb
        .from('payment_refunds')
        .select('*, refund_allocations(*)')
        .eq('id', refundId)
        .eq('business_id', businessId)
        .single();
      if (fErr) throw new Error(fErr.message);
      return mapPaymentRefundRow(row as Record<string, unknown>);
    },

    async queryCreditNotes(businessId: string, params: CreditNoteQueryParams = {}): Promise<PaginatedResult<CreditNote>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb.from('credit_notes').select('*', { count: 'exact' }).eq('business_id', businessId);
      if (params.status && params.status !== 'all') query = query.eq('status', params.status);
      if (params.partyId && params.partyId !== 'all') {
        query =
          params.partyId === '__one_time__'
            ? query.is('party_id', null)
            : query.eq('party_id', params.partyId);
      }
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) query = query.or(`document_number.ilike.%${q}%,reason.ilike.%${q}%`);
      }
      const { data, error, count } = await query.order('issue_date', { ascending: false }).range(from, to);
      if (error) throw new Error(error.message);
      const items = (data ?? []).map((row) => mapCreditNoteRow(row as Record<string, unknown>));
      const total = count ?? items.length;
      return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
    },

    async issueCreditNote(businessId: string, input: CreditNoteInput): Promise<CreditNote> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_issue_credit_note', {
        p_business_id: businessId,
        p_party_id: input.partyId,
        p_invoice_id: input.invoiceId || null,
        p_issue_date: input.issueDate,
        p_transaction_currency: input.transactionCurrency,
        p_exchange_rate: input.exchangeRate,
        p_total_amount: input.totalAmount,
        p_reason: input.reason,
      });
      if (error) throw new Error(error.message);
      return mapCreditNoteRow(data as Record<string, unknown>);
    },

    async voidCreditNote(businessId: string, creditNoteId: string, reason: string): Promise<CreditNote> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_void_credit_note', {
        p_business_id: businessId,
        p_credit_note_id: creditNoteId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      return mapCreditNoteRow(data as Record<string, unknown>);
    },

    async queryPurchaseBills(
      businessId: string,
      params: PurchaseBillQueryParams = {},
    ): Promise<PaginatedResult<PurchaseBill>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('purchase_bills')
        .select('*, purchase_bill_items(*, purchase_bill_item_taxes(*))', { count: 'exact' })
        .eq('business_id', businessId);

      if (params.status && params.status !== 'all') query = query.eq('status', params.status);
      if (params.partyId && params.partyId !== 'all') query = query.eq('party_id', params.partyId);
      if (params.dateFrom) query = query.gte('issue_date', params.dateFrom);
      if (params.dateTo) query = query.lte('issue_date', params.dateTo);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) query = query.or(`document_number.ilike.%${q}%,vendor_bill_number.ilike.%${q}%,notes.ilike.%${q}%`);
      }

      const sortColumn =
        params.sortBy === 'grandTotal'
          ? 'grand_total'
          : params.sortBy === 'dueDate'
            ? 'due_date'
            : params.sortBy === 'documentNumber'
              ? 'document_number'
              : 'issue_date';
      query = query.order(sortColumn, { ascending: params.sortDir === 'asc' }).range(from, to);

      const { data, error, count } = await query;
      if (error) throw new Error(error.message);

      const docIds = (data ?? []).map((r) => String(r.id));
      const taxMap = new Map<string, DocumentTaxLine[]>();
      if (docIds.length > 0) {
        const { data: taxRows } = await sb
          .from('document_tax_lines')
          .select('*')
          .eq('business_id', businessId)
          .eq('document_type', 'purchase_bill')
          .in('document_id', docIds)
          .order('calculation_order', { ascending: true });
        for (const tr of taxRows ?? []) {
          const did = String(tr.document_id);
          const arr = taxMap.get(did) ?? [];
          arr.push(mapTaxLineRow(tr as Record<string, unknown>));
          taxMap.set(did, arr);
        }
      }

      const items = (data ?? []).map((row) =>
        mapPurchaseBillRow(row as Record<string, unknown>, taxMap.get(String(row.id)) ?? []),
      );
      const total = count ?? items.length;
      return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
    },

    async getPurchaseBill(businessId: string, billId: string): Promise<PurchaseBill> {
      const sb = requireSupabase();
      const [{ data, error }, { data: taxRows }] = await Promise.all([
        sb
          .from('purchase_bills')
          .select('*, purchase_bill_items(*, purchase_bill_item_taxes(*))')
          .eq('business_id', businessId)
          .eq('id', billId)
          .single(),
        sb
          .from('document_tax_lines')
          .select('*')
          .eq('business_id', businessId)
          .eq('document_type', 'purchase_bill')
          .eq('document_id', billId)
          .order('calculation_order', { ascending: true }),
      ]);
      if (error) throw new Error(error.message);
      return mapPurchaseBillRow(
        data as Record<string, unknown>,
        (taxRows ?? []).map((r) => mapTaxLineRow(r as Record<string, unknown>)),
      );
    },

    async getPurchaseBillBalances(
      businessId: string,
      billIds?: string[],
    ): Promise<Record<string, DerivedPurchaseBillBalance>> {
      const sb = requireSupabase();
      let query = sb.from('v_purchase_bill_balances').select('*').eq('business_id', businessId);
      if (billIds && billIds.length > 0) {
        query = query.in('purchase_bill_id', billIds);
      }
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      const map: Record<string, DerivedPurchaseBillBalance> = {};
      for (const row of data ?? []) {
        const decimals = getEffectiveDecimalPlaces(String(row.transaction_currency));
        map[String(row.purchase_bill_id)] = {
          purchaseBillId: String(row.purchase_bill_id),
          grossPaid: new Decimal(String(row.gross_paid ?? 0)).toFixed(decimals),
          refundedAllocated: new Decimal(String(row.refunded_allocated ?? 0)).toFixed(decimals),
          netAmountPaid: new Decimal(String(row.net_amount_paid ?? 0)).toFixed(decimals),
          balanceDue: new Decimal(String(row.balance_due ?? 0)).toFixed(decimals),
          paymentStatus: row.payment_status as DerivedPaymentStatus,
        };
      }
      return map;
    },

    async savePurchaseBillDraft(
      businessId: string,
      input: PurchaseBillInput,
      billId?: string,
    ): Promise<PurchaseBill> {
      const sb = requireSupabase();
      if (!input.items.length) throw new Error('At least one line item is required.');

      const [{ data: biz, error: bErr }, { data: set, error: sErr }] = await Promise.all([
        sb.from('businesses').select('default_currency').eq('id', businessId).single(),
        sb.from('business_settings').select('rounding_mode, decimal_places_override').eq('business_id', businessId).single(),
      ]);
      if (bErr || sErr || !biz || !set) throw new Error('Failed to load business currency configuration.');

      const calculated = calculatePurchaseBillTotals({
        items: input.items,
        transactionCurrency: input.transactionCurrency || biz.default_currency,
        baseCurrency: biz.default_currency,
        exchangeRate: input.exchangeRate || '1',
        roundingMode: set.rounding_mode,
        decimalPlacesOverride: set.decimal_places_override,
      });

      const headerPayload = {
        business_id: businessId,
        party_id: input.partyId,
        vendor_bill_number: input.vendorBillNumber?.trim() || null,
        issue_date: input.issueDate,
        due_date: input.dueDate || null,
        transaction_currency: input.transactionCurrency || biz.default_currency,
        base_currency: biz.default_currency,
        exchange_rate: input.exchangeRate || '1',
        subtotal: calculated.subtotal,
        discount_total: calculated.discountTotal,
        taxable_amount: calculated.taxableAmount,
        additional_tax_total: calculated.additionalTaxTotal,
        gross_total: calculated.grossTotal,
        withholding_total: calculated.withholdingTotal,
        tax_total: calculated.taxTotal,
        grand_total: calculated.grandTotal,
        base_grand_total: calculated.baseGrandTotal,
        notes: input.notes?.trim() || null,
        terms: input.terms?.trim() || null,
      };

      const { data: savedHeader, error: hErr } = billId
        ? await sb
            .from('purchase_bills')
            .update(headerPayload)
            .eq('id', billId)
            .eq('business_id', businessId)
            .is('locked_at', null)
            .select('id')
            .single()
        : await sb.from('purchase_bills').insert({ ...headerPayload, status: 'draft' }).select('id').single();

      if (hErr) throw new Error(hErr.message);

      if (billId) {
        const { error: delErr } = await sb
          .from('purchase_bill_items')
          .delete()
          .eq('business_id', businessId)
          .eq('purchase_bill_id', savedHeader.id);
        if (delErr) throw new Error(delErr.message);
      }

      const { data: insertedItems, error: itemsErr } = await sb
        .from('purchase_bill_items')
        .insert(
          calculated.lines.map((l, idx) => ({
            business_id: businessId,
            purchase_bill_id: savedHeader.id,
            line_order: idx,
            product_id: l.productId || null,
            item_type: l.itemType,
            sku: l.sku?.trim() || null,
            description: l.description.trim(),
            quantity: l.quantity,
            unit_id: l.unitId || null,
            unit_symbol: l.unitSymbol || null,
            unit_cost: l.unitPrice,
            discount_type: l.discountType,
            discount_value: l.discountValue || '0',
            discount_amount: l.discountAmount,
            tax_rate_id: l.taxRateId || null,
            tax_rate_name: l.taxRateName || null,
            tax_type: l.taxType,
            tax_rate_percent: l.taxRatePercent || '0',
            line_subtotal: l.lineSubtotal,
            line_tax_amount: l.lineTaxAmount,
            line_total: l.lineTotal,
          })),
        )
        .select('id, line_order');
      if (itemsErr) throw new Error(itemsErr.message);

      const itemByOrder = new Map((insertedItems ?? []).map((row) => [Number(row.line_order), String(row.id)]));
      const itemTaxRows = calculated.lines.flatMap((l, idx) => {
        const itemId = itemByOrder.get(idx);
        if (!itemId) return [];
        return (l.taxes ?? []).map((t) => ({
          business_id: businessId,
          purchase_bill_id: savedHeader.id,
          purchase_bill_item_id: itemId,
          tax_rate_id: t.taxRateId || null,
          tax_name: t.taxName,
          tax_code: t.taxCode || null,
          tax_category: t.taxCategory,
          tax_type: t.taxType,
          taxable_base: t.taxableBase,
          rate_percent: t.ratePercent,
          calculation_order: t.calculationOrder,
          preceding_tax_ids: t.precedingTaxIds,
          is_compound: t.isCompound,
          is_withholding: t.isWithholding,
          taxable_amount: t.taxableAmount,
          tax_amount: t.taxAmount,
          sort_order: t.sortOrder,
        }));
      });
      if (itemTaxRows.length > 0) {
        const { error: pbitErr } = await sb.from('purchase_bill_item_taxes').insert(itemTaxRows);
        if (pbitErr) throw new Error(pbitErr.message);
      }

      return this.getPurchaseBill(businessId, savedHeader.id);
    },

    async issuePurchaseBill(businessId: string, billId: string): Promise<PurchaseBill> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_issue_purchase_bill', {
        p_business_id: businessId,
        p_bill_id: billId,
      });
      if (error) throw new Error(error.message);
      return this.getPurchaseBill(businessId, billId);
    },

    async cancelPurchaseBill(businessId: string, billId: string, reason: string): Promise<PurchaseBill> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_cancel_purchase_bill', {
        p_business_id: businessId,
        p_bill_id: billId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      return this.getPurchaseBill(businessId, billId);
    },

    async deletePurchaseBillDraft(businessId: string, billId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('purchase_bills')
        .delete()
        .eq('id', billId)
        .eq('business_id', businessId)
        .is('locked_at', null);
      if (error) throw new Error(error.message);
    },

    async queryVendorPayments(
      businessId: string,
      params: VendorPaymentQueryParams = {},
    ): Promise<PaginatedResult<VendorPayment>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('vendor_payments')
        .select('*, vendor_payment_allocations(*)', { count: 'exact' })
        .eq('business_id', businessId);

      if (params.status && params.status !== 'all') query = query.eq('status', params.status);
      if (params.partyId && params.partyId !== 'all') query = query.eq('party_id', params.partyId);
      if (params.dateFrom) query = query.gte('payment_date', params.dateFrom);
      if (params.dateTo) query = query.lte('payment_date', params.dateTo);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) query = query.or(`document_number.ilike.%${q}%,reference_no.ilike.%${q}%`);
      }

      const { data, error, count } = await query
        .order('payment_date', { ascending: false })
        .order('created_at', { ascending: false })
        .range(from, to);
      if (error) throw new Error(error.message);
      const items = (data ?? []).map((row) => mapVendorPaymentRow(row as Record<string, unknown>));
      const total = count ?? items.length;
      return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
    },

    async listVendorPaymentRefunds(businessId: string, vendorPaymentId?: string): Promise<VendorPaymentRefund[]> {
      const sb = requireSupabase();
      let query = sb
        .from('vendor_payment_refunds')
        .select('*, vendor_refund_allocations(*)')
        .eq('business_id', businessId)
        .order('refund_date', { ascending: false });
      if (vendorPaymentId) query = query.eq('original_vendor_payment_id', vendorPaymentId);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return (data ?? []).map((row) => mapVendorRefundRow(row as Record<string, unknown>));
    },

    async recordVendorPayment(businessId: string, input: VendorPaymentInput): Promise<VendorPayment> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_record_vendor_payment', {
        p_business_id: businessId,
        p_party_id: input.partyId,
        p_payment_date: input.paymentDate,
        p_transaction_currency: input.transactionCurrency,
        p_exchange_rate: input.exchangeRate,
        p_amount: input.amount,
        p_payment_method: input.paymentMethod,
        p_reference_no: input.referenceNo || null,
        p_notes: input.notes || null,
        p_allocations: input.allocations,
      });
      if (error) throw new Error(error.message);
      const vpId = String((data as { id: string }).id);
      const { data: row, error: fErr } = await sb
        .from('vendor_payments')
        .select('*, vendor_payment_allocations(*)')
        .eq('id', vpId)
        .eq('business_id', businessId)
        .single();
      if (fErr) throw new Error(fErr.message);
      if (input.cashAccountId) {
        const { error: cbErr } = await sb.rpc('rpc_link_cash_bank_source', {
          p_business_id: businessId,
          p_source_type: 'vendor_payment',
          p_source_id: vpId,
          p_account_id: input.cashAccountId,
        });
        if (cbErr) throw new Error(cbErr.message);
      }
      return mapVendorPaymentRow(row as Record<string, unknown>);
    },

    async allocateVendorPayment(
      businessId: string,
      vendorPaymentId: string,
      allocations: VendorPaymentAllocationInput[],
    ): Promise<VendorPayment> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_allocate_vendor_payment', {
        p_business_id: businessId,
        p_vendor_payment_id: vendorPaymentId,
        p_allocations: allocations,
      });
      if (error) throw new Error(error.message);
      const { data: row, error: fErr } = await sb
        .from('vendor_payments')
        .select('*, vendor_payment_allocations(*)')
        .eq('id', vendorPaymentId)
        .eq('business_id', businessId)
        .single();
      if (fErr) throw new Error(fErr.message);
      return mapVendorPaymentRow(row as Record<string, unknown>);
    },

    async recordVendorRefund(businessId: string, input: VendorPaymentRefundInput): Promise<VendorPaymentRefund> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_record_vendor_refund', {
        p_business_id: businessId,
        p_vendor_payment_id: input.vendorPaymentId,
        p_refund_type: input.refundType,
        p_refund_date: input.refundDate,
        p_amount: input.amount,
        p_payment_method: input.paymentMethod,
        p_reference_no: input.referenceNo || null,
        p_reason: input.reason,
        p_refund_allocations: input.refundAllocations,
      });
      if (error) throw new Error(error.message);
      const refundId = String((data as { id: string }).id);
      const { data: row, error: fErr } = await sb
        .from('vendor_payment_refunds')
        .select('*, vendor_refund_allocations(*)')
        .eq('id', refundId)
        .eq('business_id', businessId)
        .single();
      if (fErr) throw new Error(fErr.message);
      if (input.cashAccountId) {
        const { error: cbErr } = await sb.rpc('rpc_link_cash_bank_source', {
          p_business_id: businessId,
          p_source_type: 'vendor_refund',
          p_source_id: refundId,
          p_account_id: input.cashAccountId,
        });
        if (cbErr) throw new Error(cbErr.message);
      }
      return mapVendorRefundRow(row as Record<string, unknown>);
    },

    async voidVendorRefund(businessId: string, refundId: string, reason: string): Promise<VendorPaymentRefund> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_void_vendor_refund', {
        p_business_id: businessId,
        p_refund_id: refundId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      const { data: row, error: fErr } = await sb
        .from('vendor_payment_refunds')
        .select('*, vendor_refund_allocations(*)')
        .eq('id', refundId)
        .eq('business_id', businessId)
        .single();
      if (fErr) throw new Error(fErr.message);
      return mapVendorRefundRow(row as Record<string, unknown>);
    },

    async listExpenseCategories(businessId: string): Promise<ExpenseCategory[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('expense_categories')
        .select('*')
        .eq('business_id', businessId)
        .eq('is_active', true)
        .order('name');
      if (error) throw new Error(error.message);
      return (data ?? []).map((c) => ({
        id: c.id,
        businessId: c.business_id,
        name: c.name,
        description: c.description,
        isActive: Boolean(c.is_active),
      }));
    },

    async createExpenseCategory(businessId: string, name: string, description?: string): Promise<ExpenseCategory> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('expense_categories')
        .insert({ business_id: businessId, name: name.trim(), description: description?.trim() || null })
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return {
        id: data.id,
        businessId: data.business_id,
        name: data.name,
        description: data.description,
        isActive: Boolean(data.is_active),
      };
    },

    async queryExpenses(businessId: string, params: ExpenseQueryParams = {}): Promise<PaginatedResult<Expense>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 15;
      if (params.dailyRegisterIds !== undefined && params.dailyRegisterIds.length === 0) {
        return { items: [], total: 0, page, pageSize, totalPages: 1 };
      }
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb.from('expenses').select('*', { count: 'exact' }).eq('business_id', businessId);
      if (params.status && params.status !== 'all') query = query.eq('status', params.status);
      if (params.source && params.source !== 'all') query = query.eq('source', params.source);
      if (params.dailyRegisterId) query = query.eq('daily_register_id', params.dailyRegisterId);
      if (params.dailyRegisterIds && params.dailyRegisterIds.length > 0) {
        query = query.in('daily_register_id', params.dailyRegisterIds);
      }
      if (params.categoryId && params.categoryId !== 'all') query = query.eq('category_id', params.categoryId);
      if (params.partyId && params.partyId !== 'all') query = query.eq('party_id', params.partyId);
      if (params.dateFrom) query = query.gte('expense_date', params.dateFrom);
      if (params.dateTo) query = query.lte('expense_date', params.dateTo);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) {
          query = query.or(
            `document_number.ilike.%${q}%,description.ilike.%${q}%,reference_no.ilike.%${q}%,payee_name.ilike.%${q}%,notes.ilike.%${q}%`,
          );
        }
      }
      const { data, error, count } = await query
        .order('expense_date', { ascending: false })
        .order('created_at', { ascending: false })
        .range(from, to);
      if (error) throw new Error(error.message);
      const items = (data ?? []).map((row) => mapExpenseRow(row as Record<string, unknown>));
      const total = count ?? items.length;
      return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
    },

    async recordExpense(businessId: string, input: ExpenseInput): Promise<Expense> {
      const sb = requireSupabase();
      let receiptFileName = input.receiptFileName ?? null;
      let receiptStoragePath = input.receiptStoragePath ?? null;

      if (input.receiptFile) {
        const safeName = input.receiptFile.name.replace(/[^A-Za-z0-9._-]/g, '_');
        const pathKey = `${businessId}/expenses/${Date.now()}-${safeName}`;
        const { error: upErr } = await sb.storage.from('expense-receipts').upload(pathKey, input.receiptFile, {
          contentType: input.receiptFile.type || 'application/octet-stream',
          upsert: false,
        });
        if (upErr) throw new Error(upErr.message);
        receiptFileName = input.receiptFile.name;
        receiptStoragePath = pathKey;
      }

      const { data, error } = await sb.rpc('rpc_record_expense', {
        p_business_id: businessId,
        p_category_id: input.categoryId,
        p_party_id: input.partyId || null,
        p_expense_date: input.expenseDate,
        p_payment_method: input.paymentMethod,
        p_reference_no: input.referenceNo || null,
        p_transaction_currency: input.transactionCurrency,
        p_exchange_rate: input.exchangeRate,
        p_subtotal: input.subtotal,
        p_tax_rate_id: input.taxRateId || null,
        p_tax_amount: input.taxAmount,
        p_description: input.description,
        p_receipt_file_name: receiptFileName,
        p_receipt_storage_path: receiptStoragePath,
      });
      if (error) throw new Error(error.message);
      const expense = mapExpenseRow(data as Record<string, unknown>);
      if (input.cashAccountId) {
        const { error: cbErr } = await sb.rpc('rpc_link_cash_bank_source', {
          p_business_id: businessId,
          p_source_type: 'expense',
          p_source_id: expense.id,
          p_account_id: input.cashAccountId,
        });
        if (cbErr) throw new Error(cbErr.message);
      }
      return expense;
    },

    async voidExpense(businessId: string, expenseId: string, reason: string): Promise<Expense> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_void_expense', {
        p_business_id: businessId,
        p_expense_id: expenseId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      return mapExpenseRow(data as Record<string, unknown>);
    },

    async listDailyExpenseRegisters(businessId: string, registerDate?: string): Promise<DailyExpenseRegister[]> {
      const sb = requireSupabase();
      let query = sb
        .from('daily_expense_registers')
        .select('*')
        .eq('business_id', businessId);
      if (registerDate) query = query.eq('register_date', registerDate);
      const { data, error } = await query
        .order('register_date', { ascending: false })
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        registerDate: String(r.register_date),
        currency: String(r.currency),
        notes: r.notes ? String(r.notes) : null,
        status: 'saved' as const,
        clientRequestId: r.client_request_id ? String(r.client_request_id) : null,
        entryCount: Number(r.entry_count ?? 0),
        createdByLabel: null,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }));
    },

    async saveDailyExpenseRegister(
      businessId: string,
      input: SaveDailyExpenseRegisterInput,
    ): Promise<SaveDailyExpenseRegisterResult> {
      const sb = requireSupabase();
      const payloadRows = input.rows.map((r) => ({
        expenseDate: r.expenseDate || input.registerDate,
        description: r.description,
        categoryId: r.categoryId,
        payeeName: r.payeeName?.trim() || null,
        amount: r.amount,
        paymentMethod: r.paymentMethod,
        referenceNo: r.referenceNo?.trim() || null,
        notes: r.notes?.trim() || null,
      }));
      const { data, error } = await sb.rpc('rpc_save_daily_expense_register', {
        p_business_id: businessId,
        p_register_date: input.registerDate,
        p_rows: payloadRows,
        p_notes: input.notes?.trim() || null,
        p_client_request_id: input.clientRequestId?.trim() || null,
      });
      if (error) throw new Error(error.message);
      const res = data as {
        register: Record<string, unknown>;
        expenses: Array<Record<string, unknown>>;
        idempotent_replay?: boolean;
        idempotentReplay?: boolean;
      };
      const r = res.register;
      return {
        register: {
          id: String(r.id),
          businessId: String(r.business_id),
          registerDate: String(r.register_date),
          currency: String(r.currency),
          notes: r.notes ? String(r.notes) : null,
          status: 'saved',
          clientRequestId: r.client_request_id ? String(r.client_request_id) : null,
          entryCount: Number(r.entry_count ?? (res.expenses?.length ?? 0)),
          createdByLabel: null,
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at),
        },
        expenses: (res.expenses ?? []).map((row) => mapExpenseRow(row)),
        idempotentReplay: Boolean(res.idempotent_replay ?? res.idempotentReplay),
      };
    },

    async getPartyLedgerSummary(businessId: string): Promise<Record<string, PartyLedgerSummary>> {
      const sb = requireSupabase();
      const [invRes, billRes] = await Promise.all([
        sb
          .from('v_invoice_balances')
          .select('party_id, transaction_currency, balance_due, document_status')
          .eq('business_id', businessId)
          .eq('document_status', 'issued'),
        sb
          .from('v_purchase_bill_balances')
          .select('party_id, transaction_currency, balance_due, document_status')
          .eq('business_id', businessId)
          .eq('document_status', 'issued'),
      ]);
      if (invRes.error) throw new Error(invRes.error.message);
      if (billRes.error) throw new Error(billRes.error.message);

      const map: Record<string, PartyLedgerSummary> = {};
      const ensure = (partyId: string): PartyLedgerSummary => {
        if (!map[partyId]) {
          map[partyId] = { partyId, customerReceivableByCurrency: {}, vendorPayableByCurrency: {} };
        }
        return map[partyId];
      };

      for (const row of invRes.data ?? []) {
        if (!row.party_id) continue;
        const due = new Decimal(String(row.balance_due ?? 0));
        if (due.lte(0)) continue;
        const pid = String(row.party_id);
        const cur = String(row.transaction_currency);
        const dec = getEffectiveDecimalPlaces(cur);
        const entry = ensure(pid);
        const prev = new Decimal(entry.customerReceivableByCurrency[cur] || 0);
        entry.customerReceivableByCurrency[cur] = prev.plus(due).toFixed(dec);
      }

      for (const row of billRes.data ?? []) {
        const due = new Decimal(String(row.balance_due ?? 0));
        if (due.lte(0)) continue;
        const pid = String(row.party_id);
        const cur = String(row.transaction_currency);
        const dec = getEffectiveDecimalPlaces(cur);
        const entry = ensure(pid);
        const prev = new Decimal(entry.vendorPayableByCurrency[cur] || 0);
        entry.vendorPayableByCurrency[cur] = prev.plus(due).toFixed(dec);
      }

      return map;
    },

    // Stage 4 Live Supabase Adapter (RLS + Module Write-Gating + Authoritative v_project_profitability)
    async queryProjects(businessId: string, params: ProjectQueryParams = {}): Promise<PaginatedResult<Project>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 20;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('projects')
        .select('*', { count: 'exact' })
        .eq('business_id', businessId)
        .is('deleted_at', null);

      if (params.status && params.status !== 'all') query = query.eq('status', params.status);
      if (params.partyId && params.partyId !== 'all') query = query.eq('party_id', params.partyId);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) query = query.or(`project_code.ilike.%${q}%,name.ilike.%${q}%,description.ilike.%${q}%,recipient_snapshot->>displayName.ilike.%${q}%`);
      }

      const { data, error, count } = await query
        .order('updated_at', { ascending: false })
        .order('created_at', { ascending: false })
        .range(from, to);
      if (error) throw new Error(error.message);
      const items = (data ?? []).map((row) => mapProjectRow(row as Record<string, unknown>));
      const total = count ?? items.length;
      return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
    },

    async getProject(businessId: string, projectId: string): Promise<Project | null> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('projects')
        .select('*')
        .eq('business_id', businessId)
        .eq('id', projectId)
        .is('deleted_at', null)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? mapProjectRow(data as Record<string, unknown>) : null;
    },

    async saveProject(businessId: string, input: ProjectInput, projectId?: string): Promise<Project> {
      const sb = requireSupabase();
      const resolvedPartyId = input.partyId?.trim() || null;
      const hasRecipientInput = input.recipientSnapshot !== undefined && input.recipientSnapshot !== null;
      if (resolvedPartyId && hasRecipientInput) {
        throw new Error('Choose either a saved customer or a one-time customer, not both.');
      }
      let resolvedRecipient: OneTimeRecipientSnapshot | null = null;
      if (!resolvedPartyId && hasRecipientInput) {
        const normalized = normalizeRecipientInput(input.recipientSnapshot);
        if (normalized.email && !isValidEmail(normalized.email)) {
          throw new Error('Enter a valid email address or leave Email blank.');
        }
        resolvedRecipient = normalized;
      }

      if (!projectId) {
        const { data, error } = await sb.rpc('rpc_create_project', {
          p_business_id: businessId,
          p_name: input.name,
          p_project_code: input.projectCode?.trim() || null,
          p_party_id: resolvedPartyId,
          p_status: input.status,
          p_start_date: input.startDate || null,
          p_target_end_date: input.targetEndDate || null,
          p_currency: input.currency,
          p_exchange_rate: input.exchangeRate,
          p_estimated_revenue: input.estimatedRevenue,
          p_estimated_cost: input.estimatedCost,
          p_description: input.description || null,
          p_notes: input.notes || null,
          p_contract_value: input.contractValue ?? '0',
          p_contract_date: input.contractDate || null,
          p_recipient_snapshot: resolvedRecipient,
        });
        if (error) throw new Error(error.message);
        return mapProjectRow(data as Record<string, unknown>);
      }

      const { data, error } = await sb.rpc('rpc_update_project', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_name: input.name.trim(),
        p_project_code: input.projectCode?.trim() || null,
        p_party_id: resolvedPartyId,
        p_recipient_snapshot: resolvedRecipient,
        p_status: input.status,
        p_start_date: input.startDate || null,
        p_target_end_date: input.targetEndDate || null,
        p_actual_end_date: input.actualEndDate || null,
        p_currency: input.currency,
        p_exchange_rate: input.exchangeRate,
        p_contract_value: input.contractValue ?? '0',
        p_contract_date: input.contractDate || null,
        p_estimated_revenue: input.estimatedRevenue,
        p_estimated_cost: input.estimatedCost,
        p_description: input.description?.trim() || null,
        p_notes: input.notes?.trim() || null,
      });
      if (error) throw new Error(error.message);
      return mapProjectRow(data as Record<string, unknown>);
    },

    async deleteProject(businessId: string, projectId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('projects')
        .update({ deleted_at: new Date().toISOString() })
        .eq('business_id', businessId)
        .eq('id', projectId);
      if (error) throw new Error(error.message);
    },

    async listProjectInvoices(businessId: string, projectId?: string): Promise<ProjectInvoiceLink[]> {
      const sb = requireSupabase();
      let q = sb.from('project_invoices').select('*').eq('business_id', businessId);
      if (projectId) q = q.eq('project_id', projectId);
      const { data, error } = await q.order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        projectId: String(r.project_id),
        invoiceId: String(r.invoice_id),
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      }));
    },

    async linkProjectInvoice(businessId: string, projectId: string, invoiceId: string, notes?: string): Promise<ProjectInvoiceLink> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_link_project_invoice', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_invoice_id: invoiceId,
        p_notes: notes || null,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        projectId: String(r.project_id),
        invoiceId: String(r.invoice_id),
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      };
    },

    async unlinkProjectInvoice(businessId: string, projectId: string, invoiceId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_unlink_project_invoice', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_invoice_id: invoiceId,
      });
      if (error) throw new Error(error.message);
    },

    async listProjectCosts(businessId: string, projectId?: string): Promise<ProjectCost[]> {
      const sb = requireSupabase();
      let q = sb.from('project_costs').select('*').eq('business_id', businessId);
      if (projectId) q = q.eq('project_id', projectId);
      const { data, error } = await q.order('cost_date', { ascending: false }).order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => mapProjectCostRow(r as Record<string, unknown>));
    },

    async recordProjectCost(businessId: string, input: ProjectCostInput): Promise<ProjectCost> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_record_project_cost', {
        p_business_id: businessId,
        p_project_id: input.projectId,
        p_cost_category: input.costCategory,
        p_cost_date: input.costDate,
        p_description: input.description,
        p_transaction_currency: input.transactionCurrency,
        p_exchange_rate: input.exchangeRate,
        p_amount: input.amount,
        p_party_id: input.partyId || null,
        p_purchase_bill_id: input.purchaseBillId || null,
        p_reference_no: input.referenceNo || null,
      });
      if (error) throw new Error(error.message);
      return mapProjectCostRow(data as Record<string, unknown>);
    },

    async voidProjectCost(businessId: string, projectCostId: string, reason: string): Promise<ProjectCost> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_void_project_cost', {
        p_business_id: businessId,
        p_project_cost_id: projectCostId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      return mapProjectCostRow(data as Record<string, unknown>);
    },

    async listProjectExpenses(businessId: string, projectId?: string): Promise<ProjectExpenseLink[]> {
      const sb = requireSupabase();
      let q = sb.from('project_expenses').select('*').eq('business_id', businessId);
      if (projectId) q = q.eq('project_id', projectId);
      const { data, error } = await q.order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        projectId: String(r.project_id),
        expenseId: String(r.expense_id),
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      }));
    },

    async linkProjectExpense(businessId: string, projectId: string, expenseId: string, notes?: string): Promise<ProjectExpenseLink> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_link_project_expense', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_expense_id: expenseId,
        p_notes: notes || null,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        projectId: String(r.project_id),
        expenseId: String(r.expense_id),
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      };
    },

    async unlinkProjectExpense(businessId: string, projectId: string, expenseId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_unlink_project_expense', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_expense_id: expenseId,
      });
      if (error) throw new Error(error.message);
    },

    async listProjectDocuments(businessId: string, projectId: string): Promise<ProjectDocumentRecord[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('project_documents')
        .select('*')
        .eq('business_id', businessId)
        .eq('project_id', projectId)
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        projectId: String(r.project_id),
        title: String(r.title),
        documentType: r.document_type as ProjectDocumentType,
        fileName: String(r.file_name),
        mimeType: String(r.mime_type),
        fileSizeBytes: Number(r.file_size_bytes ?? 0),
        storagePath: r.storage_path ? String(r.storage_path) : null,
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      }));
    },

    async addProjectDocument(businessId: string, input: ProjectDocumentInput): Promise<ProjectDocumentRecord> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('project_documents')
        .insert({
          business_id: businessId,
          project_id: input.projectId,
          title: input.title.trim(),
          document_type: input.documentType,
          file_name: input.fileName.trim(),
          mime_type: input.mimeType || 'application/octet-stream',
          file_size_bytes: Math.max(0, Number(input.fileSizeBytes || 0)),
          notes: input.notes?.trim() || null,
        })
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        projectId: String(r.project_id),
        title: String(r.title),
        documentType: r.document_type as ProjectDocumentType,
        fileName: String(r.file_name),
        mimeType: String(r.mime_type),
        fileSizeBytes: Number(r.file_size_bytes ?? 0),
        storagePath: r.storage_path ? String(r.storage_path) : null,
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      };
    },

    async deleteProjectDocument(businessId: string, documentId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb
        .from('project_documents')
        .delete()
        .eq('business_id', businessId)
        .eq('id', documentId);
      if (error) throw new Error(error.message);
    },

    async getProjectProfitability(
      businessId: string,
      projectId?: string,
    ): Promise<Record<string, ProjectProfitabilitySummary>> {
      const sb = requireSupabase();
      let q = sb.from('v_project_profitability').select('*').eq('business_id', businessId);
      if (projectId) q = q.eq('project_id', projectId);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const map: Record<string, ProjectProfitabilitySummary> = {};
      for (const row of data ?? []) {
        const mapped = mapProjectProfitabilityRow(row as Record<string, unknown>);
        map[mapped.projectId] = mapped;
      }
      return map;
    },

    async listProjectMilestones(businessId: string, projectId?: string): Promise<ProjectMilestone[]> {
      const sb = requireSupabase();
      let q = sb.from('project_milestones').select('*').eq('business_id', businessId);
      if (projectId) q = q.eq('project_id', projectId);
      const { data, error } = await q.order('display_order', { ascending: true }).order('created_at', { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => mapProjectMilestoneRow(r as Record<string, unknown>));
    },

    async saveProjectMilestone(
      businessId: string,
      input: ProjectMilestoneInput,
      milestoneId?: string,
    ): Promise<ProjectMilestone> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_upsert_project_milestone', {
        p_business_id: businessId,
        p_project_id: input.projectId,
        p_milestone_id: milestoneId || null,
        p_name: input.name.trim(),
        p_description: input.description?.trim() || null,
        p_amount_type: input.amountType,
        p_percentage_value: input.amountType === 'percent' ? Number(input.percentageValue || 0) : null,
        p_fixed_amount: input.amountType === 'fixed' ? Number(input.fixedAmount || 0) : null,
        p_expected_invoice_date: input.expectedInvoiceDate || null,
        p_expected_payment_date: input.expectedPaymentDate || null,
        p_display_order: typeof input.displayOrder === 'number' ? input.displayOrder : null,
        p_notes: input.notes?.trim() || null,
      });
      if (error) throw new Error(error.message);
      return mapProjectMilestoneRow(data as Record<string, unknown>);
    },

    async deleteProjectMilestone(businessId: string, projectId: string, milestoneId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_delete_project_milestone', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_milestone_id: milestoneId,
      });
      if (error) throw new Error(error.message);
    },

    async reorderProjectMilestones(
      businessId: string,
      projectId: string,
      orderedMilestoneIds: string[],
    ): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_reorder_project_milestones', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_ordered_milestone_ids: orderedMilestoneIds,
      });
      if (error) throw new Error(error.message);
    },

    async listProjectMilestoneInvoices(
      businessId: string,
      projectId?: string,
    ): Promise<ProjectMilestoneInvoiceLink[]> {
      const sb = requireSupabase();
      let q = sb.from('project_milestone_invoices').select('*').eq('business_id', businessId);
      if (projectId) q = q.eq('project_id', projectId);
      const { data, error } = await q.order('created_at', { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => mapProjectMilestoneInvoiceRow(r as Record<string, unknown>));
    },

    async linkInvoiceToMilestone(
      businessId: string,
      projectId: string,
      milestoneId: string,
      invoiceId: string,
      allocatedAmount?: string | null,
      notes?: string | null,
    ): Promise<ProjectMilestoneInvoiceLink> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_link_invoice_to_milestone', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_milestone_id: milestoneId,
        p_invoice_id: invoiceId,
        p_allocated_amount:
          allocatedAmount !== undefined && allocatedAmount !== null && String(allocatedAmount).trim() !== ''
            ? Number(allocatedAmount)
            : null,
        p_notes: notes?.trim() || null,
      });
      if (error) throw new Error(error.message);
      return mapProjectMilestoneInvoiceRow(data as Record<string, unknown>);
    },

    async unlinkInvoiceFromMilestone(
      businessId: string,
      projectId: string,
      milestoneId: string,
      invoiceId: string,
    ): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_unlink_invoice_from_milestone', {
        p_business_id: businessId,
        p_project_id: projectId,
        p_milestone_id: milestoneId,
        p_invoice_id: invoiceId,
      });
      if (error) throw new Error(error.message);
    },

    async getProjectActivity(businessId: string, projectId: string): Promise<ProjectActivityEvent[]> {
      const sb = requireSupabase();
      const proj = await this.getProject(businessId, projectId);
      if (!proj) return [];
      const [milestones, invoiceLinks, projectCosts, expenseLinks, documents, invRes, paymentsRes, paymentRefunds, expRes, auditRes] =
        await Promise.all([
          this.listProjectMilestones(businessId, projectId),
          this.listProjectInvoices(businessId, projectId),
          this.listProjectCosts(businessId, projectId),
          this.listProjectExpenses(businessId, projectId),
          this.listProjectDocuments(businessId, projectId),
          sb.from('invoices').select('*').eq('business_id', businessId).order('issue_date', { ascending: false }).limit(500),
          this.queryCustomerPayments(businessId, { pageSize: 500 }),
          this.listPaymentRefunds(businessId),
          sb.from('expenses').select('*').eq('business_id', businessId).order('expense_date', { ascending: false }).limit(500),
          sb.from('audit_logs').select('*').eq('business_id', businessId).order('created_at', { ascending: false }).limit(200),
        ]);

      const invoices: Invoice[] = ((invRes.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        documentNumber: r.document_number ? String(r.document_number) : null,
        status: r.status as Invoice['status'],
        partyId: r.party_id ? String(r.party_id) : null,
        recipientSnapshot: (r.recipient_snapshot as OneTimeRecipientSnapshot | null) ?? null,
        salespersonId: r.salesperson_id ? String(r.salesperson_id) : null,
        sourceQuotationId: r.source_quotation_id ? String(r.source_quotation_id) : null,
        templateId: r.template_id ? String(r.template_id) : null,
        issueDate: String(r.issue_date),
        dueDate: r.due_date ? String(r.due_date) : null,
        transactionCurrency: String(r.transaction_currency),
        baseCurrency: String(r.base_currency),
        exchangeRate: String(r.exchange_rate ?? '1'),
        subtotal: String(r.subtotal ?? '0'),
        discountTotal: String(r.discount_total ?? '0'),
        taxTotal: String(r.tax_total ?? '0'),
        grandTotal: String(r.grand_total ?? '0'),
        baseGrandTotal: String(r.base_grand_total ?? '0'),
        notes: r.notes ? String(r.notes) : null,
        terms: r.terms ? String(r.terms) : null,
        businessSnapshot: null,
        partySnapshot: null,
        lockedAt: r.locked_at ? String(r.locked_at) : null,
        cancelledAt: r.cancelled_at ? String(r.cancelled_at) : null,
        cancelReason: r.cancel_reason ? String(r.cancel_reason) : null,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        items: [],
        taxLines: [],
      }));

      const payments: CustomerPayment[] = paymentsRes.items;

      const expenses: Expense[] = ((expRes.data ?? []) as Array<Record<string, unknown>>).map((e) => mapExpenseRow(e));
      const auditLogs: AuditLogEntry[] = ((auditRes.data ?? []) as Array<Record<string, unknown>>).map((l) => ({
        id: String(l.id),
        businessId: String(l.business_id),
        actorLabel: l.actor_user_id ? `User ${String(l.actor_user_id).slice(0, 8)}` : 'System',
        actorUserId: l.actor_user_id ? String(l.actor_user_id) : null,
        action: String(l.action),
        entityType: String(l.entity_type),
        entityId: l.entity_id ? String(l.entity_id) : null,
        summary: `${String(l.action)} on ${String(l.entity_type)}`,
        beforeJson: (l.before_json as Record<string, unknown> | null) ?? null,
        afterJson: (l.after_json as Record<string, unknown> | null) ?? null,
        createdAt: String(l.created_at),
      }));

      return deriveProjectActivityTimeline({
        project: proj,
        milestones,
        invoiceLinks,
        invoices,
        payments,
        paymentRefunds,
        projectCosts,
        expenseLinks,
        expenses,
        documents,
        auditLogs,
      });
    },

    async getBusinessReport(
      businessId: string,
      params: Stage5ReportFilters = {},
    ): Promise<{
      report: Stage4BusinessReport;
      projectSummaries: Array<{ project: Project; customerName: string | null; summary: ProjectProfitabilitySummary }>;
      filterOptions: {
        parties: Party[];
        products: Product[];
        salespeople: Salesperson[];
        projects: Project[];
      };
    }> {
      const sb = requireSupabase();
      const [
        bizRes,
        setRes,
        partiesRows,
        productsRows,
        salespeopleRows,
        quotRows,
        invRows,
        invBalRows,
        payRows,
        refRows,
        cnRows,
        billRows,
        billBalRows,
        vpRows,
        expRows,
        expCatRows,
        projRows,
        profRows,
        projInvRows,
        projExpRows,
        projCostRows,
      ] = await Promise.all([
        sb.from('businesses').select('default_currency').eq('id', businessId).single(),
        sb.from('business_settings').select('rounding_mode, decimal_places_override').eq('business_id', businessId).single(),
        fetchAllPages((from, to) =>
          sb.from('parties').select('*, party_roles(*), party_addresses(*)').eq('business_id', businessId).is('deleted_at', null).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('products').select('*, product_default_taxes(tax_rate_id, sort_order)').eq('business_id', businessId).is('deleted_at', null).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('salespeople').select('*').eq('business_id', businessId).is('deleted_at', null).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('quotations').select('*, quotation_items(*, quotation_item_taxes(*))').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('invoices').select('*, invoice_items(*, invoice_item_taxes(*))').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('v_invoice_balances').select('*').eq('business_id', businessId).order('invoice_id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('payments').select('*, payment_allocations(*)').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('payment_refunds').select('*, refund_allocations(*)').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('credit_notes').select('*').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('purchase_bills').select('*, purchase_bill_items(*, purchase_bill_item_taxes(*))').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('v_purchase_bill_balances').select('*').eq('business_id', businessId).order('purchase_bill_id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('vendor_payments').select('*, vendor_payment_allocations(*)').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('expenses').select('*').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('expense_categories').select('*').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('projects').select('*').eq('business_id', businessId).is('deleted_at', null).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('v_project_profitability').select('*').eq('business_id', businessId).order('project_id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('project_invoices').select('*').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('project_expenses').select('*').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
        fetchAllPages((from, to) =>
          sb.from('project_costs').select('*').eq('business_id', businessId).order('id', { ascending: true }).range(from, to),
        ),
      ]);

      if (bizRes.error) throw new Error(bizRes.error.message);
      if (setRes.error) throw new Error(setRes.error.message);

      const parties: Party[] = partiesRows.map((p) => ({
        id: String(p.id),
        businessId: String(p.business_id),
        displayName: String(p.display_name),
        legalName: p.legal_name ? String(p.legal_name) : null,
        email: p.email ? String(p.email) : null,
        phone: p.phone ? String(p.phone) : null,
        taxId: p.tax_id ? String(p.tax_id) : null,
        defaultCurrency: p.default_currency ? String(p.default_currency) : null,
        paymentTermsDays: Number(p.payment_terms_days ?? 0),
        notes: p.notes ? String(p.notes) : null,
        isActive: Boolean(p.is_active),
        createdAt: String(p.created_at),
        updatedAt: String(p.updated_at),
        deletedAt: p.deleted_at ? String(p.deleted_at) : null,
        roles: (p.party_roles ?? []).map((r: Record<string, unknown>) => ({
          id: String(r.id),
          businessId: String(r.business_id),
          partyId: String(r.party_id),
          role: r.role as 'customer' | 'vendor',
          creditLimit: String(r.credit_limit ?? '0'),
          openingBalance: String(r.opening_balance ?? '0'),
        })),
        addresses: [],
      }));

      const products: Product[] = productsRows.map((p) => {
        const rawJoin = Array.isArray((p as Record<string, unknown>).product_default_taxes)
          ? ((p as Record<string, unknown>).product_default_taxes as Array<{ tax_rate_id: string; sort_order: number }>)
          : [];
        rawJoin.sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
        const defaultTaxRateIds =
          rawJoin.length > 0
            ? rawJoin.map((j) => String(j.tax_rate_id))
            : p.default_tax_rate_id
              ? [String(p.default_tax_rate_id)]
              : [];
        return {
          id: String(p.id),
          businessId: String(p.business_id),
          itemType: p.item_type as Product['itemType'],
          sku: p.sku ? String(p.sku) : null,
          name: String(p.name),
          description: p.description ? String(p.description) : null,
          categoryId: p.category_id ? String(p.category_id) : null,
          unitId: p.unit_id ? String(p.unit_id) : null,
          defaultPrice: String(p.default_price ?? '0'),
          defaultCost: String(p.default_cost ?? '0'),
          defaultTaxRateId: p.default_tax_rate_id ? String(p.default_tax_rate_id) : defaultTaxRateIds[0] ?? null,
          defaultTaxRateIds,
          isActive: Boolean(p.is_active),
          createdAt: String(p.created_at),
          updatedAt: String(p.updated_at),
          deletedAt: p.deleted_at ? String(p.deleted_at) : null,
        };
      });

      const salespeople: Salesperson[] = salespeopleRows.map((s) => ({
        id: String(s.id),
        businessId: String(s.business_id),
        name: String(s.name),
        email: s.email ? String(s.email) : null,
        phone: s.phone ? String(s.phone) : null,
        commissionRate: String(s.commission_rate ?? '0'),
        isActive: Boolean(s.is_active),
        createdAt: String(s.created_at),
        updatedAt: String(s.updated_at),
        deletedAt: s.deleted_at ? String(s.deleted_at) : null,
      }));

      const quotations = quotRows.map((r) => mapQuotationRow(r as Record<string, unknown>, []));
      const invoices = invRows.map((r) => mapInvoiceRow(r as Record<string, unknown>, []));
      const invoiceBalances: Record<string, DerivedInvoiceBalanceDetails> = {};
      for (const r of invBalRows) {
        invoiceBalances[String(r.invoice_id)] = {
          invoiceId: String(r.invoice_id),
          grossPaid: String(r.gross_paid ?? '0'),
          refundedAllocated: String(r.refunded_allocated ?? '0'),
          netAmountPaid: String(r.net_amount_paid ?? '0'),
          creditApplied: String(r.credit_applied ?? '0'),
          balanceDue: String(r.balance_due ?? '0'),
          paymentStatus: r.payment_status as DerivedPaymentStatus,
        };
      }

      const customerPayments = payRows.map((r) => mapCustomerPaymentRow(r as Record<string, unknown>));
      const paymentRefunds = refRows.map((r) => mapPaymentRefundRow(r as Record<string, unknown>));
      const creditNotes = cnRows.map((r) => mapCreditNoteRow(r as Record<string, unknown>));
      const purchaseBills = billRows.map((r) => mapPurchaseBillRow(r as Record<string, unknown>, []));
      const purchaseBillBalances: Record<string, DerivedPurchaseBillBalance> = {};
      for (const r of billBalRows) {
        purchaseBillBalances[String(r.purchase_bill_id)] = {
          purchaseBillId: String(r.purchase_bill_id),
          grossPaid: String(r.gross_paid ?? '0'),
          refundedAllocated: String(r.refunded_allocated ?? '0'),
          netAmountPaid: String(r.net_amount_paid ?? '0'),
          balanceDue: String(r.balance_due ?? '0'),
          paymentStatus: r.payment_status as DerivedPaymentStatus,
        };
      }

      const vendorPayments = vpRows.map((r) => mapVendorPaymentRow(r as Record<string, unknown>));
      const expenses = expRows.map((r) => mapExpenseRow(r as Record<string, unknown>));
      const expenseCategories: ExpenseCategory[] = expCatRows.map((c) => ({
        id: String(c.id),
        businessId: String(c.business_id),
        name: String(c.name),
        description: c.description ? String(c.description) : null,
        isActive: Boolean(c.is_active),
      }));

      const projects = projRows.map((r) => mapProjectRow(r as Record<string, unknown>));
      const projectCosts = projCostRows.map((r) => mapProjectCostRow(r as Record<string, unknown>));
      const projectInvoiceLinks: ProjectInvoiceLink[] = projInvRows.map((r) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        projectId: String(r.project_id),
        invoiceId: String(r.invoice_id),
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      }));
      const projectExpenseLinks: ProjectExpenseLink[] = projExpRows.map((r) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        projectId: String(r.project_id),
        expenseId: String(r.expense_id),
        notes: r.notes ? String(r.notes) : null,
        createdAt: String(r.created_at),
      }));

      const report = deriveStage4BusinessReport({
        baseCurrency: String(bizRes.data.default_currency),
        roundingMode: setRes.data.rounding_mode as RoundingMode,
        decimalPlacesOverride: setRes.data.decimal_places_override,
        dateFrom: params.dateFrom,
        dateTo: params.dateTo,
        search: params.search,
        partyId: params.partyId,
        salespersonId: params.salespersonId,
        productId: params.productId,
        projectId: params.projectId,
        outstandingOnly: params.outstandingOnly,
        overdueOnly: params.overdueOnly,
        transactionType: params.transactionType,
        minAmount: params.minAmount,
        maxAmount: params.maxAmount,
        parties,
        invoices,
        invoiceBalances,
        purchaseBills,
        purchaseBillBalances,
        expenses,
        expenseCategories,
        quotations,
        customerPayments,
        paymentRefunds,
        creditNotes,
        vendorPayments,
        projectCosts,
        projects,
        projectInvoiceLinks,
        projectExpenseLinks,
        products,
        salespeople,
      });

      const partyMap = new Map(parties.map((p) => [p.id, p]));
      const profMap = new Map<string, ProjectProfitabilitySummary>();
      for (const r of profRows) {
        const m = mapProjectProfitabilityRow(r as Record<string, unknown>);
        profMap.set(m.projectId, m);
      }

      const searchLower = params.search?.trim().toLowerCase() || '';
      const projectSummaries = projects
        .filter((project) => {
          if (params.projectId && params.projectId !== 'all' && project.id !== params.projectId) return false;
          if (params.partyId && params.partyId !== 'all' && project.partyId !== params.partyId) return false;
          if (searchLower) {
            const cust = project.partyId ? partyMap.get(project.partyId)?.displayName || '' : '';
            const hay = `${project.projectCode} ${project.name} ${cust} ${project.status}`.toLowerCase();
            if (!hay.includes(searchLower)) return false;
          }
          return true;
        })
        .map((project) => ({
          project,
          customerName: project.partyId ? partyMap.get(project.partyId)?.displayName ?? null : null,
          summary: profMap.get(project.id)!,
        }))
        .filter((entry) => Boolean(entry.summary));

      return {
        report,
        projectSummaries,
        filterOptions: { parties, products, salespeople, projects },
      };
    },

    async getDashboardSummary(businessId: string, filter: DashboardSummaryFilter = {}): Promise<DashboardSummary> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_get_dashboard_summary', {
        p_business_id: businessId,
        p_date_from: filter.dateFrom?.trim() || null,
        p_date_to: filter.dateTo?.trim() || null,
      });
      if (error) throw new Error(error.message);
      const raw = (data ?? {}) as Record<string, unknown>;
      const rawLogs = Array.isArray(raw.recentAuditLogs) ? (raw.recentAuditLogs as Record<string, unknown>[]) : [];
      return {
        baseCurrency: String(raw.baseCurrency ?? ''),
        dateFrom: raw.dateFrom ? String(raw.dateFrom) : null,
        dateTo: raw.dateTo ? String(raw.dateTo) : null,
        customers: Number(raw.customers ?? 0),
        vendors: Number(raw.vendors ?? 0),
        dualRole: Number(raw.dualRole ?? 0),
        products: Number(raw.products ?? 0),
        services: Number(raw.services ?? 0),
        quotationsTotal: Number(raw.quotationsTotal ?? 0),
        quotationsOpen: Number(raw.quotationsOpen ?? 0),
        invoicesTotal: Number(raw.invoicesTotal ?? 0),
        invoicesDraft: Number(raw.invoicesDraft ?? 0),
        invoicesOverdue: Number(raw.invoicesOverdue ?? 0),
        salesExTaxBaseTotal: String(raw.salesExTaxBaseTotal ?? '0'),
        issuedBaseTotal: String(raw.issuedBaseTotal ?? '0'),
        cashReceivedBaseTotal: String(raw.cashReceivedBaseTotal ?? '0'),
        receivablesBaseDue: String(raw.receivablesBaseDue ?? '0'),
        billsTotal: Number(raw.billsTotal ?? 0),
        billsDraft: Number(raw.billsDraft ?? 0),
        billsOverdue: Number(raw.billsOverdue ?? 0),
        payablesBaseDue: String(raw.payablesBaseDue ?? '0'),
        purchasesExTaxBaseTotal: String(raw.purchasesExTaxBaseTotal ?? '0'),
        purchasesBaseTotal: String(raw.purchasesBaseTotal ?? '0'),
        expensesCount: Number(raw.expensesCount ?? 0),
        expensesExTaxBaseTotal: String(raw.expensesExTaxBaseTotal ?? '0'),
        expensesBaseTotal: String(raw.expensesBaseTotal ?? '0'),
        netOperatingProfitBase: String(raw.netOperatingProfitBase ?? '0'),
        projectsTotal: Number(raw.projectsTotal ?? 0),
        projectsActive: Number(raw.projectsActive ?? 0),
        recentAuditLogs: rawLogs.map((l) => ({
          id: String(l.id),
          businessId: String(l.businessId ?? businessId),
          actorLabel: String(l.actorLabel ?? 'User'),
          actorUserId: l.actorUserId ? String(l.actorUserId) : null,
          action: String(l.action ?? ''),
          entityType: String(l.entityType ?? ''),
          entityId: l.entityId ? String(l.entityId) : null,
          summary: String(l.summary ?? ''),
          afterJson: (l.afterJson as Record<string, unknown> | null) ?? null,
          createdAt: String(l.createdAt ?? ''),
        })),
      };
    },

    // Stage 6 Live Supabase Adapter
    async getActiveDemoRole(): Promise<RoleKey> {
      return 'owner';
    },

    async setActiveDemoRole(): Promise<void> {
      throw new Error('Role switching preview is only available in Demo Workspace. Live mode uses your authenticated Supabase account.');
    },

    async listTeamMembers(businessId: string): Promise<BusinessMemberRecord[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('business_memberships')
        .select('*')
        .eq('business_id', businessId)
        .order('created_at', { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []).map((m) => ({
        id: String(m.id),
        businessId: String(m.business_id),
        userId: String(m.user_id),
        displayName: m.invited_email ? String(m.invited_email).split('@')[0] : `Member ${String(m.user_id).slice(0, 8)}`,
        email: m.invited_email ? String(m.invited_email) : null,
        roleKey: m.role_key as RoleKey,
        status: m.status as MemberStatus,
        joinedAt: m.joined_at ? String(m.joined_at) : null,
        createdAt: String(m.created_at),
        updatedAt: String(m.updated_at),
      }));
    },

    async listTeamInvitations(businessId: string): Promise<BusinessInvitationRecord[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('business_invitations')
        .select('*')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((i) => ({
        id: String(i.id),
        businessId: String(i.business_id),
        invitedEmail: String(i.invited_email),
        roleKey: i.role_key as Exclude<RoleKey, 'owner'>,
        status: i.status as BusinessInvitationRecord['status'],
        invitedBy: String(i.invited_by),
        acceptedBy: i.accepted_by ? String(i.accepted_by) : null,
        acceptedAt: i.accepted_at ? String(i.accepted_at) : null,
        expiresAt: String(i.expires_at),
        createdAt: String(i.created_at),
      }));
    },

    async listRolePermissions(businessId: string): Promise<RolePermissionRule[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('role_permissions')
        .select('*')
        .eq('business_id', businessId);
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        roleKey: r.role_key as RoleKey,
        permissionKey: r.permission_key as PermissionKey,
        isAllowed: Boolean(r.is_allowed),
      }));
    },

    async inviteTeamMember(
      businessId: string,
      invitedEmail: string,
      roleKey: Exclude<RoleKey, 'owner'>,
    ): Promise<BusinessInvitationRecord> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_invite_business_member', {
        p_business_id: businessId,
        p_invited_email: invitedEmail,
        p_role_key: roleKey,
      });
      if (error) throw new Error(error.message);
      const { data: inv, error: fetchErr } = await sb
        .from('business_invitations')
        .select('*')
        .eq('id', data)
        .single();
      if (fetchErr) throw new Error(fetchErr.message);
      return {
        id: String(inv.id),
        businessId: String(inv.business_id),
        invitedEmail: String(inv.invited_email),
        roleKey: inv.role_key as Exclude<RoleKey, 'owner'>,
        status: inv.status as BusinessInvitationRecord['status'],
        invitedBy: String(inv.invited_by),
        acceptedBy: inv.accepted_by ? String(inv.accepted_by) : null,
        acceptedAt: inv.accepted_at ? String(inv.accepted_at) : null,
        expiresAt: String(inv.expires_at),
        createdAt: String(inv.created_at),
      };
    },

    async revokeTeamInvitation(businessId: string, invitationId: string): Promise<void> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_revoke_business_invitation', {
        p_business_id: businessId,
        p_invitation_id: invitationId,
      });
      if (error) throw new Error(error.message);
    },

    async acceptInvitation(_businessId: string, invitationId: string): Promise<BusinessMemberRecord> {
      const sb = requireSupabase();
      const { data: bizId, error } = await sb.rpc('rpc_accept_business_invitation', {
        p_invitation_id: invitationId,
      });
      if (error) throw new Error(error.message);
      const { data: userRes } = await sb.auth.getUser();
      const { data: mem, error: memErr } = await sb
        .from('business_memberships')
        .select('*')
        .eq('business_id', bizId)
        .eq('user_id', userRes.user!.id)
        .single();
      if (memErr) throw new Error(memErr.message);
      return {
        id: String(mem.id),
        businessId: String(mem.business_id),
        userId: String(mem.user_id),
        displayName: mem.invited_email ? String(mem.invited_email).split('@')[0] : 'Member',
        email: mem.invited_email ? String(mem.invited_email) : null,
        roleKey: mem.role_key as RoleKey,
        status: mem.status as MemberStatus,
        joinedAt: mem.joined_at ? String(mem.joined_at) : null,
        createdAt: String(mem.created_at),
        updatedAt: String(mem.updated_at),
      };
    },

    async updateMemberRoleStatus(
      businessId: string,
      membershipId: string,
      roleKey: RoleKey,
      status: MemberStatus,
    ): Promise<BusinessMemberRecord> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_update_member_role_status', {
        p_business_id: businessId,
        p_membership_id: membershipId,
        p_role_key: roleKey,
        p_status: status,
      });
      if (error) throw new Error(error.message);
      const { data: mem, error: memErr } = await sb
        .from('business_memberships')
        .select('*')
        .eq('id', membershipId)
        .eq('business_id', businessId)
        .single();
      if (memErr) throw new Error(memErr.message);
      return {
        id: String(mem.id),
        businessId: String(mem.business_id),
        userId: String(mem.user_id),
        displayName: mem.invited_email ? String(mem.invited_email).split('@')[0] : `Member ${String(mem.user_id).slice(0, 8)}`,
        email: mem.invited_email ? String(mem.invited_email) : null,
        roleKey: mem.role_key as RoleKey,
        status: mem.status as MemberStatus,
        joinedAt: mem.joined_at ? String(mem.joined_at) : null,
        createdAt: String(mem.created_at),
        updatedAt: String(mem.updated_at),
      };
    },

    async updateRolePermission(
      businessId: string,
      roleKey: RoleKey,
      permissionKey: PermissionKey,
      isAllowed: boolean,
    ): Promise<RolePermissionRule> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_update_role_permission', {
        p_business_id: businessId,
        p_role_key: roleKey,
        p_permission_key: permissionKey,
        p_is_allowed: isAllowed,
      });
      if (error) throw new Error(error.message);
      const { data: row, error: fetchErr } = await sb
        .from('role_permissions')
        .select('*')
        .eq('business_id', businessId)
        .eq('role_key', roleKey)
        .eq('permission_key', permissionKey)
        .single();
      if (fetchErr) throw new Error(fetchErr.message);
      return {
        id: String(row.id),
        businessId: String(row.business_id),
        roleKey: row.role_key as RoleKey,
        permissionKey: row.permission_key as PermissionKey,
        isAllowed: Boolean(row.is_allowed),
      };
    },

    async queryAuditLogs(businessId: string, params: AuditLogQueryParams = {}): Promise<PaginatedResult<AuditLogEntry>> {
      const sb = requireSupabase();
      const page = params.page ?? 1;
      const pageSize = params.pageSize ?? 25;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = sb
        .from('audit_logs')
        .select('*', { count: 'exact' })
        .eq('business_id', businessId);

      if (params.action && params.action !== 'all') query = query.eq('action', params.action);
      if (params.entityType && params.entityType !== 'all') query = query.eq('entity_type', params.entityType);
      if (params.dateFrom) query = query.gte('created_at', `${params.dateFrom}T00:00:00.000Z`);
      if (params.dateTo) query = query.lte('created_at', `${params.dateTo}T23:59:59.999Z`);
      if (params.search?.trim()) {
        const q = sanitizePostgrestSearch(params.search);
        if (q) {
          query = query.or(`action.ilike.%${q}%,entity_type.ilike.%${q}%`);
        }
      }

      const { data, error, count } = await query
        .order('created_at', { ascending: false })
        .range(from, to);
      if (error) throw new Error(error.message);

      const items: AuditLogEntry[] = (data ?? []).map((l) => ({
        id: String(l.id),
        businessId: String(l.business_id),
        actorLabel: l.actor_user_id ? `User ${String(l.actor_user_id).slice(0, 8)}` : 'System',
        actorUserId: l.actor_user_id ? String(l.actor_user_id) : null,
        action: String(l.action),
        entityType: String(l.entity_type),
        entityId: l.entity_id ? String(l.entity_id) : null,
        summary: `${l.action} on ${l.entity_type}`,
        beforeJson: (l.before_json as Record<string, unknown> | null) ?? null,
        afterJson: (l.after_json as Record<string, unknown> | null) ?? null,
        createdAt: String(l.created_at),
      }));

      const total = count ?? items.length;
      return {
        items,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    },

    async exportBusinessBackup(businessId: string): Promise<BackupExportBundle> {
      const sb = requireSupabase();
      const { data: sess } = await sb.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) throw new Error('Active Supabase session required to export business backup.');

      const res = await fetch(`/api/businesses/${businessId}/backup-export`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: 'Failed to export business backup.' }));
        throw new Error(errBody.error || 'Failed to export business backup.');
      }
      const bundle = (await res.json()) as BackupExportBundle;
      const validation = await validateBackupBundle(bundle, { requireMetadata: true });
      if (!validation.valid) {
        throw new Error(
          `Downloaded backup failed integrity validation: ${validation.errors.slice(0, 3).join(' | ')}`,
        );
      }
      return bundle;
    },

    async verifyBusinessBackupBundle(bundle: BackupExportBundle): Promise<BackupValidationResult> {
      return validateBackupBundle(bundle, { requireMetadata: false });
    },

    async restoreBusinessBackup(_bundle: BackupExportBundle): Promise<BackupRestoreResult> {
      throw new Error(
        'Live mode backups cannot be restored from the browser. Use scripts/restore_verify.sh, pg_restore, and scripts/backup_storage.mjs as documented in BACKUP_AND_RECOVERY.md.',
      );
    },

    // Phase 1–3 Live Supabase implementations aligned with production 019/020/021 + 20261226000400
    async listCustomerAdjustments(businessId: string, invoiceId?: string): Promise<CustomerOrderAdjustment[]> {
      const sb = requireSupabase();
      let q = sb.from('customer_order_adjustments').select('*').eq('business_id', businessId);
      if (invoiceId) q = q.eq('invoice_id', invoiceId);
      const { data, error } = await q.order('adjustment_date', { ascending: false }).order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      const mapRow = (r: Record<string, unknown>): CustomerOrderAdjustment => {
        const orig = new Decimal(String(r.original_total ?? 0));
        const rev = new Decimal(String(r.revised_total ?? 0));
        const paid = new Decimal(String(r.customer_payments_received ?? 0));
        const prevRef = new Decimal(String(r.previous_refunds ?? 0));
        const adjAmt = new Decimal(String(r.customer_credit_amount ?? orig.minus(rev)));
        const rawStatus = String(r.status ?? 'posted');
        return {
          id: String(r.id),
          businessId: String(r.business_id),
          documentNumber: String(r.adjustment_number),
          invoiceId: String(r.invoice_id),
          partyId: null,
          recipientLabel: null,
          adjustmentType: rev.lte(0) ? 'full_cancellation' : 'partial',
          adjustmentDate: String(r.adjustment_date),
          transactionCurrency: 'USD',
          baseCurrency: 'USD',
          exchangeRate: '1',
          originalInvoiceTotal: orig.toFixed(2),
          adjustmentAmount: adjAmt.toFixed(2),
          baseAdjustmentAmount: adjAmt.toFixed(2),
          revisedInvoiceTotal: rev.toFixed(2),
          netPaidAtAdjustment: Decimal.max(0, paid.minus(prevRef)).toFixed(2),
          excessPaidRefundDue: new Decimal(String(r.cash_refund_due ?? 0)).toFixed(2),
          creditNoteId: r.credit_note_id ? String(r.credit_note_id) : null,
          reason: String(r.reason),
          clientRequestId: r.client_request_id ? String(r.client_request_id) : null,
          status: rawStatus === 'voided' ? 'voided' : 'recorded',
          voidedAt: null,
          voidReason: null,
          createdAt: String(r.created_at),
          updatedAt: String(r.created_at),
        };
      };
      return (data ?? []).map((r) => mapRow(r as Record<string, unknown>));
    },

    async recordCustomerAdjustment(businessId: string, input: CustomerOrderAdjustmentInput): Promise<CustomerOrderAdjustment> {
      const sb = requireSupabase();
      const { data: inv, error: invErr } = await sb
        .from('invoices')
        .select('id, document_number, grand_total, transaction_currency, base_currency, exchange_rate, party_id')
        .eq('business_id', businessId)
        .eq('id', input.invoiceId)
        .single();
      if (invErr || !inv) throw new Error(invErr?.message || 'Issued invoice not found.');
      const balMap = await this.getInvoiceBalances(businessId, [input.invoiceId]);
      const bal = balMap[input.invoiceId];
      const originalTotal = new Decimal(String(inv.grand_total ?? 0));
      const priorAdj = new Decimal(bal?.adjustmentApplied ?? 0).plus(bal?.creditApplied ?? 0);
      const maxRemaining = Decimal.max(0, originalTotal.minus(priorAdj));
      const adjAmt = input.adjustmentType === 'full_cancellation' ? maxRemaining : new Decimal(input.adjustmentAmount || 0);
      const revisedTotal = Decimal.max(0, maxRemaining.minus(adjAmt));
      const adjNumber = `ADJ-${Date.now().toString(36).toUpperCase()}`;

      const { data, error } = await sb.rpc('rpc_record_customer_order_adjustment', {
        p_business_id: businessId,
        p_invoice_id: input.invoiceId,
        p_adjustment_number: adjNumber,
        p_adjustment_date: input.adjustmentDate,
        p_original_total: originalTotal.toFixed(4),
        p_revised_total: revisedTotal.toFixed(4),
        p_customer_payments_received: new Decimal(bal?.grossPaid ?? 0).toFixed(4),
        p_previous_refunds: new Decimal(bal?.refundedAllocated ?? 0).toFixed(4),
        p_reason: input.reason,
        p_client_request_id: input.clientRequestId || null,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        documentNumber: String(r.adjustment_number),
        invoiceId: String(r.invoice_id),
        partyId: inv.party_id ? String(inv.party_id) : null,
        recipientLabel: null,
        adjustmentType: revisedTotal.lte(0) ? 'full_cancellation' : 'partial',
        adjustmentDate: String(r.adjustment_date),
        transactionCurrency: String(inv.transaction_currency),
        baseCurrency: String(inv.base_currency),
        exchangeRate: String(inv.exchange_rate),
        originalInvoiceTotal: new Decimal(String(r.original_total ?? 0)).toFixed(2),
        adjustmentAmount: new Decimal(String(r.customer_credit_amount ?? adjAmt)).toFixed(2),
        baseAdjustmentAmount: new Decimal(String(r.customer_credit_amount ?? adjAmt)).times(String(inv.exchange_rate ?? 1)).toFixed(2),
        revisedInvoiceTotal: new Decimal(String(r.revised_total ?? 0)).toFixed(2),
        netPaidAtAdjustment: Decimal.max(0, new Decimal(String(r.customer_payments_received ?? 0)).minus(String(r.previous_refunds ?? 0))).toFixed(2),
        excessPaidRefundDue: new Decimal(String(r.cash_refund_due ?? 0)).toFixed(2),
        creditNoteId: r.credit_note_id ? String(r.credit_note_id) : null,
        reason: String(r.reason),
        clientRequestId: r.client_request_id ? String(r.client_request_id) : null,
        status: String(r.status) === 'voided' ? 'voided' : 'recorded',
        voidedAt: null,
        voidReason: null,
        createdAt: String(r.created_at),
        updatedAt: String(r.created_at),
      };
    },

    async voidCustomerAdjustment(businessId: string, adjustmentId: string, reason: string): Promise<CustomerOrderAdjustment> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_void_customer_order_adjustment', {
        p_business_id: businessId,
        p_adjustment_id: adjustmentId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      const rev = new Decimal(String(r.revised_total ?? 0));
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        documentNumber: String(r.adjustment_number),
        invoiceId: String(r.invoice_id),
        partyId: null,
        recipientLabel: null,
        adjustmentType: rev.lte(0) ? 'full_cancellation' : 'partial',
        adjustmentDate: String(r.adjustment_date),
        transactionCurrency: 'USD',
        baseCurrency: 'USD',
        exchangeRate: '1',
        originalInvoiceTotal: new Decimal(String(r.original_total ?? 0)).toFixed(2),
        adjustmentAmount: new Decimal(String(r.customer_credit_amount ?? 0)).toFixed(2),
        baseAdjustmentAmount: new Decimal(String(r.customer_credit_amount ?? 0)).toFixed(2),
        revisedInvoiceTotal: rev.toFixed(2),
        netPaidAtAdjustment: Decimal.max(0, new Decimal(String(r.customer_payments_received ?? 0)).minus(String(r.previous_refunds ?? 0))).toFixed(2),
        excessPaidRefundDue: new Decimal(String(r.cash_refund_due ?? 0)).toFixed(2),
        creditNoteId: r.credit_note_id ? String(r.credit_note_id) : null,
        reason: String(r.reason),
        clientRequestId: r.client_request_id ? String(r.client_request_id) : null,
        status: 'voided',
        voidedAt: new Date().toISOString(),
        voidReason: reason.trim(),
        createdAt: String(r.created_at),
        updatedAt: new Date().toISOString(),
      };
    },

    async listWarehouses(businessId: string): Promise<Warehouse[]> {
      const sb = requireSupabase();
      const { data, error } = await sb.from('warehouses').select('*').eq('business_id', businessId).order('is_default', { ascending: false }).order('name');
      if (error) throw new Error(error.message);
      return (data ?? []).map((r: Record<string, unknown>) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        code: r.code ? String(r.code) : String(r.name).slice(0, 8).toUpperCase().replace(/[^A-Z0-9]+/g, '-'),
        name: String(r.name),
        location: r.location ? String(r.location) : null,
        isDefault: Boolean(r.is_default),
        isActive: Boolean(r.is_active),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at ?? r.created_at),
      }));
    },

    async upsertWarehouse(businessId: string, input: WarehouseInput): Promise<Warehouse> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_create_warehouse', {
        p_business_id: businessId,
        p_name: input.name,
        p_location: input.location || null,
        p_is_default: input.isDefault ?? false,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        code: input.code.trim().toUpperCase() || String(r.name).slice(0, 8).toUpperCase(),
        name: String(r.name),
        location: r.location ? String(r.location) : null,
        isDefault: Boolean(r.is_default),
        isActive: Boolean(r.is_active),
        createdAt: String(r.created_at),
        updatedAt: String(r.created_at),
      };
    },

    async listInventoryMovements(businessId: string, warehouseId?: string, productId?: string): Promise<InventoryMovement[]> {
      const sb = requireSupabase();
      let q = sb.from('inventory_movements').select('*').eq('business_id', businessId);
      if (warehouseId) q = q.eq('warehouse_id', warehouseId);
      if (productId) q = q.eq('product_id', productId);
      const { data, error } = await q.order('movement_date', { ascending: false }).order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      const outbound = new Set(['issue', 'transfer_out', 'adjustment_out']);
      const mapMoveType = (t: string): InventoryMovement['movementType'] => {
        if (t === 'receipt') return 'purchase_receipt';
        if (t === 'issue') return 'sale_dispatch';
        if (t === 'transfer_in') return 'warehouse_transfer_in';
        if (t === 'transfer_out') return 'warehouse_transfer_out';
        if (t === 'adjustment_in' || t === 'adjustment_out') return t;
        return 'opening_stock';
      };
      return (data ?? []).map((r: Record<string, unknown>) => {
        const rawType = String(r.movement_type);
        const qty = new Decimal(String(r.quantity ?? 0));
        const unitCost = new Decimal(String(r.unit_cost ?? 0));
        const signedQty = outbound.has(rawType) ? qty.negated() : qty;
        return {
          id: String(r.id),
          businessId: String(r.business_id),
          warehouseId: String(r.warehouse_id),
          productId: String(r.product_id),
          movementDate: String(r.movement_date),
          movementType: mapMoveType(rawType),
          quantityDelta: signedQty.toFixed(4),
          unitCostBase: unitCost.toFixed(4),
          totalCostBase: signedQty.times(unitCost).toFixed(4),
          sourceType: r.source_type ? String(r.source_type) : null,
          sourceId: r.source_id ? String(r.source_id) : null,
          transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : null,
          reversedMovementId: null,
          idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
          notes: r.reason ? String(r.reason) : null,
          status: String(r.status) === 'voided' ? 'reversed' : 'posted',
          createdAt: String(r.created_at),
        };
      });
    },

    async getInventoryStockBalances(businessId: string): Promise<{
      rows: InventoryStockBalance[];
      totalValueBase: string;
      totalUnits: string;
    }> {
      const sb = requireSupabase();
      const { data, error } = await sb.from('v_warehouse_stock_balances').select('*').eq('business_id', businessId);
      if (error) throw new Error(error.message);
      let totalVal = new Decimal(0);
      let totalQty = new Decimal(0);
      const rows: InventoryStockBalance[] = (data ?? []).map((r: Record<string, unknown>) => {
        const val = String(r.inventory_value ?? r.inventory_value_base ?? 0);
        const avg = String(r.avg_unit_cost ?? r.avg_unit_cost_base ?? 0);
        totalVal = totalVal.plus(val);
        totalQty = totalQty.plus(String(r.quantity_on_hand ?? 0));
        return {
          warehouseId: String(r.warehouse_id),
          warehouseName: String(r.warehouse_name),
          productId: String(r.product_id),
          productName: String(r.product_name),
          sku: r.sku ? String(r.sku) : null,
          quantityOnHand: String(r.quantity_on_hand),
          avgUnitCostBase: avg,
          inventoryValueBase: val,
        };
      });
      return { rows, totalValueBase: totalVal.toFixed(2), totalUnits: totalQty.toFixed(4).replace(/\.?0+$/, '') || '0' };
    },

    async recordInventoryMovement(businessId: string, input: InventoryMovementInput): Promise<InventoryMovement> {
      const sb = requireSupabase();
      const typeMap: Record<string, string> = {
        opening_stock: 'opening',
        purchase_receipt: 'receipt',
        sale_dispatch: 'issue',
        warehouse_transfer_in: 'transfer_in',
        warehouse_transfer_out: 'transfer_out',
        vendor_refusal_receipt: 'receipt',
        vendor_accepted_return: 'issue',
        adjustment_in: 'adjustment_in',
        adjustment_out: 'adjustment_out',
      };
      const dbType = typeMap[input.movementType] ?? 'adjustment_in';
      const { data, error } = await sb.rpc('rpc_record_inventory_movement', {
        p_business_id: businessId,
        p_warehouse_id: input.warehouseId,
        p_product_id: input.productId,
        p_movement_type: dbType,
        p_quantity: input.quantity,
        p_movement_date: input.movementDate,
        p_reason: input.notes?.trim() || `Manual ${dbType}`,
        p_unit_cost: input.unitCostBase,
        p_client_request_id: input.idempotencyKey || null,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      const qty = new Decimal(String(r.quantity ?? 0));
      const cost = new Decimal(String(r.unit_cost ?? 0));
      const isOut = dbType === 'issue' || dbType === 'transfer_out' || dbType === 'adjustment_out';
      const signed = isOut ? qty.negated() : qty;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        warehouseId: String(r.warehouse_id),
        productId: String(r.product_id),
        movementDate: String(r.movement_date),
        movementType: input.movementType,
        quantityDelta: signed.toFixed(4),
        unitCostBase: cost.toFixed(4),
        totalCostBase: signed.times(cost).toFixed(4),
        sourceType: r.source_type ? String(r.source_type) : null,
        sourceId: r.source_id ? String(r.source_id) : null,
        transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : null,
        reversedMovementId: null,
        idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
        notes: r.reason ? String(r.reason) : null,
        status: String(r.status) === 'voided' ? 'reversed' : 'posted',
        createdAt: String(r.created_at),
      };
    },

    async transferWarehouseStock(businessId: string, input: WarehouseTransferInput): Promise<string> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_transfer_inventory_between_warehouses', {
        p_business_id: businessId,
        p_from_warehouse_id: input.fromWarehouseId,
        p_to_warehouse_id: input.toWarehouseId,
        p_product_id: input.productId,
        p_quantity: input.quantity,
        p_transfer_date: input.transferDate,
        p_reason: input.notes?.trim() || 'Warehouse transfer',
        p_unit_cost: 0,
        p_client_request_id: input.idempotencyKey || null,
      });
      if (error) throw new Error(error.message);
      const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
      return String(rows[0]?.transfer_group_id ?? '');
    },

    async reverseInventoryMovement(businessId: string, movementId: string, reason: string): Promise<InventoryMovement> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_void_inventory_movement', {
        p_business_id: businessId,
        p_movement_id: movementId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [data as Record<string, unknown>];
      const r = rows[0] ?? {};
      const qty = new Decimal(String(r.quantity ?? 0));
      const cost = new Decimal(String(r.unit_cost ?? 0));
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        warehouseId: String(r.warehouse_id),
        productId: String(r.product_id),
        movementDate: String(r.movement_date),
        movementType: 'adjustment_out',
        quantityDelta: qty.toFixed(4),
        unitCostBase: cost.toFixed(4),
        totalCostBase: qty.times(cost).toFixed(4),
        sourceType: r.source_type ? String(r.source_type) : null,
        sourceId: r.source_id ? String(r.source_id) : null,
        transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : null,
        reversedMovementId: movementId,
        idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
        notes: r.void_reason ? String(r.void_reason) : reason,
        status: 'reversed',
        createdAt: String(r.created_at),
      };
    },

    async listStockDispatches(businessId: string): Promise<StockDispatch[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('stock_dispatches')
        .select('*, stock_dispatch_items(*)')
        .eq('business_id', businessId)
        .order('dispatch_date', { ascending: false })
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r: Record<string, unknown>) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        documentNumber: String(r.document_number),
        invoiceId: String(r.invoice_id),
        warehouseId: String(r.warehouse_id),
        dispatchDate: String(r.dispatch_date),
        totalCogsBase: String(r.total_cogs_base),
        notes: r.notes ? String(r.notes) : null,
        idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
        status: String(r.status) === 'voided' ? 'reversed' : 'posted',
        reversedAt: r.voided_at ? String(r.voided_at) : null,
        reverseReason: r.void_reason ? String(r.void_reason) : null,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        items: (Array.isArray(r.stock_dispatch_items) ? (r.stock_dispatch_items as Record<string, unknown>[]) : []).map((i) => ({
          id: String(i.id),
          businessId: String(i.business_id),
          dispatchId: String(i.dispatch_id),
          invoiceItemId: String(i.invoice_item_id),
          productId: String(i.product_id),
          quantity: String(i.quantity),
          unitCostBase: String(i.unit_cost ?? i.unit_cost_base ?? 0),
          cogsTotalBase: String(i.cogs_total ?? i.cogs_total_base ?? 0),
          inventoryMovementId: i.inventory_movement_id ? String(i.inventory_movement_id) : null,
        })),
      }));
    },

    async createStockDispatch(businessId: string, input: StockDispatchInput): Promise<StockDispatch> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_create_stock_dispatch', {
        p_business_id: businessId,
        p_invoice_id: input.invoiceId,
        p_warehouse_id: input.warehouseId,
        p_dispatch_date: input.dispatchDate,
        p_items: input.items.map((it) => ({
          invoice_item_id: it.invoiceItemId,
          product_id: it.productId,
          quantity: it.quantity,
        })),
        p_notes: input.notes || null,
        p_client_request_id: input.idempotencyKey || null,
      });
      if (error) throw new Error(error.message);
      const id = String((data as Record<string, unknown>).id);
      const list = await this.listStockDispatches(businessId);
      const found = list.find((d) => d.id === id);
      if (!found) throw new Error('Stock dispatch created but could not be reloaded.');
      return found;
    },

    async reverseStockDispatch(businessId: string, dispatchId: string, reason: string): Promise<StockDispatch> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_void_stock_dispatch', {
        p_business_id: businessId,
        p_dispatch_id: dispatchId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      const list = await this.listStockDispatches(businessId);
      const found = list.find((d) => d.id === dispatchId);
      if (!found) throw new Error('Stock dispatch voided but could not be reloaded.');
      return found;
    },

    async getCogsSummary(businessId: string, dateFrom?: string, dateTo?: string): Promise<{ dispatchCount: number; totalCogsBase: string }> {
      const sb = requireSupabase();
      let q = sb.from('v_sales_cogs_summary').select('*').eq('business_id', businessId);
      if (dateFrom) q = q.gte('dispatch_date', dateFrom);
      if (dateTo) q = q.lte('dispatch_date', dateTo);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      let total = new Decimal(0);
      for (const row of data ?? []) {
        total = total.plus(String((row as Record<string, unknown>).total_cogs_base ?? 0));
      }
      return { dispatchCount: (data ?? []).length, totalCogsBase: total.toFixed(2) };
    },

    async listVendorReturns(businessId: string): Promise<VendorReturn[]> {
      const sb = requireSupabase();
      const { data, error } = await sb
        .from('vendor_return_cases')
        .select('*')
        .eq('business_id', businessId)
        .order('return_date', { ascending: false })
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r: Record<string, unknown>) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        documentNumber: String(r.return_number),
        purchaseBillId: String(r.purchase_bill_id ?? ''),
        purchaseBillItemId: '',
        partyId: String(r.vendor_id),
        productId: String(r.product_id),
        returnDate: String(r.return_date),
        decision: r.disposition as VendorReturn['decision'],
        quantity: String(r.quantity),
        transactionCurrency: 'USD',
        baseCurrency: 'USD',
        exchangeRate: '1',
        agreedCreditAmount: String(r.vendor_credit_amount ?? 0),
        baseCreditAmount: String(r.vendor_credit_amount ?? 0),
        unitCostBase: '0',
        warehouseId: r.warehouse_id ? String(r.warehouse_id) : null,
        inventoryMovementId: r.inventory_movement_id ? String(r.inventory_movement_id) : null,
        reason: String(r.reason),
        idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
        status: String(r.status) === 'voided' ? 'reversed' : 'recorded',
        reversedAt: null,
        reverseReason: null,
        createdAt: String(r.created_at),
        updatedAt: String(r.created_at),
      }));
    },

    async recordVendorReturn(businessId: string, input: VendorReturnInput): Promise<VendorReturn> {
      const sb = requireSupabase();
      const [{ data: bill, error: billErr }, { data: item, error: itemErr }] = await Promise.all([
        sb
          .from('purchase_bills')
          .select('id, party_id, transaction_currency, base_currency, exchange_rate')
          .eq('business_id', businessId)
          .eq('id', input.purchaseBillId)
          .single(),
        sb
          .from('purchase_bill_items')
          .select('id, product_id')
          .eq('business_id', businessId)
          .eq('id', input.purchaseBillItemId)
          .single(),
      ]);
      if (billErr || !bill) throw new Error(billErr?.message || 'Purchase bill not found.');
      if (itemErr || !item || !item.product_id) throw new Error(itemErr?.message || 'Purchase bill product item not found.');

      const { data, error } = await sb.rpc('rpc_record_vendor_return', {
        p_business_id: businessId,
        p_vendor_id: bill.party_id,
        p_product_id: item.product_id,
        p_quantity: input.quantity,
        p_disposition: input.decision,
        p_vendor_credit_amount: input.decision === 'accepted' ? input.agreedCreditAmount || 0 : 0,
        p_return_date: input.returnDate,
        p_reason: input.reason,
        p_warehouse_id: input.warehouseId || null,
        p_purchase_bill_id: input.purchaseBillId,
        p_client_request_id: input.idempotencyKey || null,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        documentNumber: String(r.return_number),
        purchaseBillId: String(r.purchase_bill_id ?? input.purchaseBillId),
        purchaseBillItemId: input.purchaseBillItemId,
        partyId: String(r.vendor_id),
        productId: String(r.product_id),
        returnDate: String(r.return_date),
        decision: r.disposition as VendorReturn['decision'],
        quantity: String(r.quantity),
        transactionCurrency: String(bill.transaction_currency),
        baseCurrency: String(bill.base_currency),
        exchangeRate: String(bill.exchange_rate),
        agreedCreditAmount: String(r.vendor_credit_amount ?? 0),
        baseCreditAmount: new Decimal(String(r.vendor_credit_amount ?? 0)).times(String(bill.exchange_rate ?? 1)).toFixed(2),
        unitCostBase: '0',
        warehouseId: r.warehouse_id ? String(r.warehouse_id) : null,
        inventoryMovementId: r.inventory_movement_id ? String(r.inventory_movement_id) : null,
        reason: String(r.reason),
        idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
        status: String(r.status) === 'voided' ? 'reversed' : 'recorded',
        reversedAt: null,
        reverseReason: null,
        createdAt: String(r.created_at),
        updatedAt: String(r.created_at),
      };
    },

    async reverseVendorReturn(businessId: string, vendorReturnId: string, reason: string): Promise<VendorReturn> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_void_vendor_return_case', {
        p_business_id: businessId,
        p_return_id: vendorReturnId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        documentNumber: String(r.return_number),
        purchaseBillId: String(r.purchase_bill_id ?? ''),
        purchaseBillItemId: '',
        partyId: String(r.vendor_id),
        productId: String(r.product_id),
        returnDate: String(r.return_date),
        decision: r.disposition as VendorReturn['decision'],
        quantity: String(r.quantity),
        transactionCurrency: 'USD',
        baseCurrency: 'USD',
        exchangeRate: '1',
        agreedCreditAmount: String(r.vendor_credit_amount ?? 0),
        baseCreditAmount: String(r.vendor_credit_amount ?? 0),
        unitCostBase: '0',
        warehouseId: r.warehouse_id ? String(r.warehouse_id) : null,
        inventoryMovementId: r.inventory_movement_id ? String(r.inventory_movement_id) : null,
        reason: String(r.reason),
        idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
        status: 'reversed',
        reversedAt: new Date().toISOString(),
        reverseReason: reason.trim(),
        createdAt: String(r.created_at),
        updatedAt: new Date().toISOString(),
      };
    },

    async listCashBankAccounts(businessId: string): Promise<Array<CashBankAccount & { movementNet: string; currentBalance: string }>> {
      const sb = requireSupabase();
      const [{ data: accs, error: aErr }, { data: bals, error: bErr }] = await Promise.all([
        sb.from('cash_bank_accounts').select('*').eq('business_id', businessId).order('account_type').order('name'),
        sb.from('v_cash_bank_account_balances').select('*').eq('business_id', businessId),
      ]);
      if (aErr) throw new Error(aErr.message);
      if (bErr) throw new Error(bErr.message);
      const balMap = new Map<string, Record<string, unknown>>(
        (bals ?? []).map((b: Record<string, unknown>) => [String(b.account_id), b]),
      );
      return (accs ?? []).map((r: Record<string, unknown>) => {
        const b = balMap.get(String(r.id));
        return {
          id: String(r.id),
          businessId: String(r.business_id),
          name: String(r.name),
          accountType: r.account_type as CashBankAccount['accountType'],
          currency: String(r.currency),
          institutionName: r.bank_name ? String(r.bank_name) : null,
          accountNumberLast4: r.account_number_masked ? String(r.account_number_masked) : null,
          openingBalance: String(r.opening_balance),
          openingBalanceDate: String(r.created_at).slice(0, 10),
          isActive: Boolean(r.is_active),
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at),
          movementNet: String(b?.movement_net ?? '0.00'),
          currentBalance: String(b?.current_balance ?? r.opening_balance),
        };
      });
    },

    async upsertCashBankAccount(businessId: string, input: CashBankAccountInput): Promise<CashBankAccount> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_create_cash_bank_account', {
        p_business_id: businessId,
        p_name: input.name,
        p_account_type: input.accountType,
        p_currency: input.currency,
        p_opening_balance: input.openingBalance,
        p_bank_name: input.institutionName || null,
        p_account_number_masked: input.accountNumberLast4 || null,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        name: String(r.name),
        accountType: r.account_type as CashBankAccount['accountType'],
        currency: String(r.currency),
        institutionName: r.bank_name ? String(r.bank_name) : null,
        accountNumberLast4: r.account_number_masked ? String(r.account_number_masked) : null,
        openingBalance: String(r.opening_balance),
        openingBalanceDate: String(r.created_at).slice(0, 10),
        isActive: Boolean(r.is_active),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
    },

    async listCashBankMovements(businessId: string, accountId?: string): Promise<CashBankMovement[]> {
      const sb = requireSupabase();
      let q = sb.from('cash_bank_movements').select('*').eq('business_id', businessId);
      if (accountId) q = q.eq('account_id', accountId);
      const { data, error } = await q.order('movement_date', { ascending: false }).order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      const outTypes = new Set(['customer_refund', 'vendor_payment', 'expense', 'withdrawal', 'transfer_out']);
      const mapType = (t: string): CashBankMovement['movementType'] => {
        if (t === 'customer_receipt') return 'receipt';
        if (t === 'customer_refund') return 'refund_out';
        if (t === 'vendor_refund') return 'vendor_refund_in';
        if (
          t === 'vendor_payment' ||
          t === 'expense' ||
          t === 'deposit' ||
          t === 'withdrawal' ||
          t === 'adjustment' ||
          t === 'transfer_in' ||
          t === 'transfer_out'
        ) {
          return t;
        }
        return 'adjustment';
      };
      return (data ?? []).map((r: Record<string, unknown>) => {
        const rawType = String(r.movement_type);
        const amt = new Decimal(String(r.amount ?? 0));
        const direction: CashBankMovement['direction'] = outTypes.has(rawType) ? 'out' : 'in';
        return {
          id: String(r.id),
          businessId: String(r.business_id),
          accountId: String(r.account_id),
          documentNumber: String(r.document_number),
          movementDate: String(r.movement_date),
          movementType: mapType(rawType),
          direction,
          currency: String(r.currency),
          amount: amt.toFixed(2),
          signedAmount: (direction === 'out' ? amt.negated() : amt).toFixed(2),
          description: String(r.description),
          referenceNo: r.reference_no ? String(r.reference_no) : null,
          sourceType: null,
          sourceId: null,
          transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : null,
          idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
          status: r.status as CashBankMovement['status'],
          voidedAt: r.voided_at ? String(r.voided_at) : null,
          voidReason: r.void_reason ? String(r.void_reason) : null,
          createdAt: String(r.created_at),
          updatedAt: String(r.created_at),
        };
      });
    },

    async recordCashBankMovement(businessId: string, input: CashBankMovementInput): Promise<CashBankMovement> {
      const sb = requireSupabase();
      const dbTypeMap: Record<string, string> = {
        opening_balance: 'deposit',
        receipt: 'customer_receipt',
        refund_out: 'customer_refund',
        vendor_payment: 'vendor_payment',
        vendor_refund_in: 'vendor_refund',
        expense: 'expense',
        deposit: 'deposit',
        withdrawal: 'withdrawal',
        adjustment: 'adjustment',
        transfer_in: 'transfer_in',
        transfer_out: 'transfer_out',
      };
      const dbType = dbTypeMap[input.movementType] ?? 'adjustment';
      const { data, error } = await sb.rpc('rpc_record_cash_bank_movement', {
        p_business_id: businessId,
        p_account_id: input.accountId,
        p_movement_type: dbType,
        p_movement_date: input.movementDate,
        p_amount: input.amount,
        p_description: input.description,
        p_reference_no: input.referenceNo || null,
        p_client_request_id: input.idempotencyKey || null,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      const amt = new Decimal(String(r.amount ?? 0));
      const outTypes = new Set(['customer_refund', 'vendor_payment', 'expense', 'withdrawal', 'transfer_out']);
      const direction: CashBankMovement['direction'] = outTypes.has(dbType) ? 'out' : 'in';
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        accountId: String(r.account_id),
        documentNumber: String(r.document_number),
        movementDate: String(r.movement_date),
        movementType: input.movementType,
        direction,
        currency: String(r.currency),
        amount: amt.toFixed(2),
        signedAmount: (direction === 'out' ? amt.negated() : amt).toFixed(2),
        description: String(r.description),
        referenceNo: r.reference_no ? String(r.reference_no) : null,
        sourceType: null,
        sourceId: null,
        transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : null,
        idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
        status: r.status as CashBankMovement['status'],
        voidedAt: r.voided_at ? String(r.voided_at) : null,
        voidReason: r.void_reason ? String(r.void_reason) : null,
        createdAt: String(r.created_at),
        updatedAt: String(r.created_at),
      };
    },

    async transferCashBank(businessId: string, input: CashBankTransferInput): Promise<string> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_transfer_cash_bank', {
        p_business_id: businessId,
        p_from_account_id: input.fromAccountId,
        p_to_account_id: input.toAccountId,
        p_transfer_date: input.transferDate,
        p_amount: input.amount,
        p_description: input.description,
        p_reference_no: input.referenceNo || null,
        p_client_request_id: input.idempotencyKey || null,
      });
      if (error) throw new Error(error.message);
      const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
      return String(rows[0]?.transfer_group_id ?? '');
    },

    async voidCashBankMovement(businessId: string, movementId: string, reason: string): Promise<CashBankMovement> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_void_cash_bank_movement', {
        p_business_id: businessId,
        p_movement_id: movementId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      const r = data as Record<string, unknown>;
      const amt = new Decimal(String(r.amount ?? 0));
      return {
        id: String(r.id),
        businessId: String(r.business_id),
        accountId: String(r.account_id),
        documentNumber: String(r.document_number),
        movementDate: String(r.movement_date),
        movementType: 'adjustment',
        direction: 'out',
        currency: String(r.currency),
        amount: amt.toFixed(2),
        signedAmount: amt.negated().toFixed(2),
        description: String(r.description),
        referenceNo: r.reference_no ? String(r.reference_no) : null,
        sourceType: null,
        sourceId: null,
        transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : null,
        idempotencyKey: r.client_request_id ? String(r.client_request_id) : null,
        status: 'voided',
        voidedAt: r.voided_at ? String(r.voided_at) : null,
        voidReason: r.void_reason ? String(r.void_reason) : reason,
        createdAt: String(r.created_at),
        updatedAt: String(r.created_at),
      };
    },

    async listBankReconciliations(businessId: string, accountId?: string): Promise<BankReconciliationSession[]> {
      const sb = requireSupabase();
      let q = sb
        .from('cash_bank_reconciliations')
        .select('*, cash_bank_reconciliation_items(*)')
        .eq('business_id', businessId);
      if (accountId) q = q.eq('account_id', accountId);
      const { data, error } = await q.order('statement_end', { ascending: false }).order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r: Record<string, unknown>) => {
        const items = Array.isArray(r.cash_bank_reconciliation_items)
          ? (r.cash_bank_reconciliation_items as Record<string, unknown>[])
          : [];
        return {
          id: String(r.id),
          businessId: String(r.business_id),
          accountId: String(r.account_id),
          statementDate: String(r.statement_end),
          statementClosingBalance: String(r.statement_closing_balance),
          bookBalance: String(r.ledger_closing_balance ?? r.opening_balance ?? 0),
          matchedBalance: String(r.ledger_closing_balance ?? 0),
          differenceAmount: String(r.difference ?? 0),
          notes: r.notes ? String(r.notes) : null,
          status: String(r.status) === 'reconciled' ? 'finalized' : 'draft',
          finalizedAt: r.reconciled_at ? String(r.reconciled_at) : null,
          createdAt: String(r.created_at),
          updatedAt: String(r.created_at),
          lines: items.map((l) => ({
            id: `${String(l.reconciliation_id)}:${String(l.movement_id)}`,
            businessId: String(l.business_id),
            sessionId: String(l.reconciliation_id),
            lineDate: String(r.statement_end),
            description: 'Matched cash/bank movement',
            referenceNo: null,
            signedAmount: '0.00',
            matchedMovementId: String(l.movement_id),
          })),
        };
      });
    },

    async createBankReconciliation(businessId: string, input: BankReconciliationInput): Promise<BankReconciliationSession> {
      const sb = requireSupabase();
      const { data, error } = await sb.rpc('rpc_create_cash_bank_reconciliation', {
        p_business_id: businessId,
        p_account_id: input.accountId,
        p_statement_start: input.statementDate,
        p_statement_end: input.statementDate,
        p_opening_balance: 0,
        p_statement_closing_balance: input.statementClosingBalance,
        p_notes: input.notes || null,
      });
      if (error) throw new Error(error.message);
      const id = String((data as Record<string, unknown>).id);
      const list = await this.listBankReconciliations(businessId, input.accountId);
      const found = list.find((s) => s.id === id);
      if (!found) throw new Error('Reconciliation created but could not be reloaded.');
      return found;
    },

    async matchStatementLine(
      businessId: string,
      sessionId: string,
      _lineId: string,
      movementId: string | null,
    ): Promise<BankReconciliationSession> {
      const sb = requireSupabase();
      if (movementId) {
        const { error } = await sb.rpc('rpc_match_cash_bank_reconciliation', {
          p_business_id: businessId,
          p_reconciliation_id: sessionId,
          p_movement_id: movementId,
        });
        if (error) throw new Error(error.message);
      }
      const list = await this.listBankReconciliations(businessId);
      const found = list.find((s) => s.id === sessionId);
      if (!found) throw new Error('Reconciliation updated but could not be reloaded.');
      return found;
    },

    async finalizeBankReconciliation(businessId: string, sessionId: string): Promise<BankReconciliationSession> {
      const sb = requireSupabase();
      const { error } = await sb.rpc('rpc_finalize_cash_bank_reconciliation', {
        p_business_id: businessId,
        p_reconciliation_id: sessionId,
      });
      if (error) throw new Error(error.message);
      const list = await this.listBankReconciliations(businessId);
      const found = list.find((s) => s.id === sessionId);
      if (!found) throw new Error('Reconciliation finalized but could not be reloaded.');
      return found;
    },
  };
}

export type OpenBizRepository = ReturnType<typeof createRepository>;
