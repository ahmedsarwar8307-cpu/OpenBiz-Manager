export type WorkspaceMode = 'demo' | 'live';

export type RoundingMode = 'half_up' | 'half_even' | 'half_down';

export type ModuleKey =
  | 'core_crm_catalog'
  | 'sales_invoices'
  | 'sales_quotations'
  | 'payments'
  | 'purchases'
  | 'expenses'
  | 'projects'
  | 'salespeople'
  | 'employee_rbac'
  | 'returns_warehouse'
  | 'cash_bank';

export type RoleKey = 'owner' | 'admin' | 'manager' | 'salesperson' | 'accountant' | 'viewer';

export type TaxType = 'exclusive' | 'inclusive' | 'withholding';

export type TaxCategory =
  | 'standard'
  | 'vat_gst'
  | 'service'
  | 'additional'
  | 'withholding'
  | 'zero_rated'
  | 'exempt';

export type TaxableBase = 'line_net' | 'gross_with_preceding' | 'preceding_specific';

export type DocumentType =
  | 'quotation'
  | 'invoice'
  | 'payment'
  | 'credit_note'
  | 'purchase_bill'
  | 'vendor_payment'
  | 'expense'
  | 'project'
  | 'customer_adjustment'
  | 'vendor_return'
  | 'stock_dispatch'
  | 'warehouse_transfer'
  | 'cash_movement';

export type SalesDocumentType = 'quotation' | 'invoice';

export type PartyRoleType = 'customer' | 'vendor';

export type ProductItemType = 'product' | 'service';

export interface CurrencyInfo {
  code: string;
  name: string;
  symbol: string;
  decimalPlaces: number;
}

export interface Business {
  id: string;
  name: string;
  legalName: string | null;
  businessType: string;
  email: string | null;
  phone: string | null;
  website: string | null;
  taxRegistrationNo: string | null;
  countryCode: string;
  timezone: string;
  defaultCurrency: string;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface BusinessSettings {
  businessId: string;
  dateFormat: string;
  numberFormat: string;
  roundingMode: RoundingMode;
  decimalPlacesOverride: number | null;
  fiscalYearStartMonth: number;
  defaultQuotationTerms: string;
  defaultInvoiceTerms: string;
  allowOverpayment: boolean;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
}

export interface BusinessModule {
  id: string;
  businessId: string;
  moduleKey: ModuleKey;
  isEnabled: boolean;
  enabledAt: string | null;
  disabledAt: string | null;
}

export interface ModuleDefinition {
  key: ModuleKey;
  label: string;
  description: string;
  isCore: boolean;
  defaultEnabled: boolean;
  dependsOn: ModuleKey[];
  stage: 1 | 2 | 3 | 4 | 6;
}

export const MODULE_DEFINITIONS: ModuleDefinition[] = [
  {
    key: 'core_crm_catalog',
    label: 'Customers, Vendors & Catalog',
    description: 'Core parties, addresses, products, services, units, and categories.',
    isCore: true,
    defaultEnabled: true,
    dependsOn: [],
    stage: 1,
  },
  {
    key: 'sales_invoices',
    label: 'Sales & Invoices',
    description: 'Core sales invoicing, immutable document snapshots, and billing.',
    isCore: true,
    defaultEnabled: true,
    dependsOn: ['core_crm_catalog'],
    stage: 2,
  },
  {
    key: 'sales_quotations',
    label: 'Quotations',
    description: 'Customer estimates and one-click conversion to invoices.',
    isCore: false,
    defaultEnabled: true,
    dependsOn: ['core_crm_catalog'],
    stage: 2,
  },
  {
    key: 'payments',
    label: 'Customer Payments',
    description: 'Partial and multi-invoice payment allocations, refunds, and receivables.',
    isCore: false,
    defaultEnabled: true,
    dependsOn: ['sales_invoices'],
    stage: 3,
  },
  {
    key: 'purchases',
    label: 'Purchases & Vendor Bills',
    description: 'Vendor bills, vendor payments, and payables tracking.',
    isCore: false,
    defaultEnabled: true,
    dependsOn: ['core_crm_catalog'],
    stage: 3,
  },
  {
    key: 'expenses',
    label: 'General Expenses',
    description: 'Operating expense categories, receipts, and spend reporting.',
    isCore: false,
    defaultEnabled: true,
    dependsOn: [],
    stage: 3,
  },
  {
    key: 'projects',
    label: 'Projects & Profitability',
    description: 'Track project contracts, billing milestones, invoices, material/labour/carriage costs, and ex-tax margins.',
    isCore: false,
    defaultEnabled: true,
    dependsOn: ['sales_invoices'],
    stage: 4,
  },
  {
    key: 'salespeople',
    label: 'Salespeople',
    description: 'Assign salespeople to documents and analyze sales performance.',
    isCore: false,
    defaultEnabled: false,
    dependsOn: ['sales_invoices'],
    stage: 1,
  },
  {
    key: 'employee_rbac',
    label: 'Employee Accounts & Permissions',
    description: 'Optional multi-user team invites and database-enforced role permissions.',
    isCore: false,
    defaultEnabled: false,
    dependsOn: [],
    stage: 6,
  },
  {
    key: 'returns_warehouse',
    label: 'Returns & Warehouse',
    description: 'Customer order adjustments, vendor accepted/refused returns, warehouse stock ledgers, dispatches, and COGS.',
    isCore: false,
    defaultEnabled: false,
    dependsOn: ['core_crm_catalog'],
    stage: 4,
  },
  {
    key: 'cash_bank',
    label: 'Cash & Bank',
    description: 'Cash/bank accounts, automatic transaction posting, internal transfers, and statement reconciliation.',
    isCore: false,
    defaultEnabled: false,
    dependsOn: ['payments'],
    stage: 3,
  },
];

export interface TaxRate {
  id: string;
  businessId: string;
  name: string;
  code: string;
  ratePercent: string;
  taxCategory: TaxCategory;
  taxType: TaxType;
  taxableBase: TaxableBase;
  calculationOrder: number;
  precedingTaxIds: string[];
  isCompound: boolean;
  isWithholding: boolean;
  isDefault: boolean;
  isActive: boolean;
}

export interface TaxRateInput {
  id?: string;
  name: string;
  code: string;
  ratePercent: string;
  taxCategory?: TaxCategory;
  taxType: TaxType;
  taxableBase?: TaxableBase;
  calculationOrder?: number;
  precedingTaxIds?: string[];
  isCompound?: boolean;
  isWithholding?: boolean;
  isDefault: boolean;
  isActive: boolean;
}

export interface DocumentSequence {
  id: string;
  businessId: string;
  documentType: DocumentType;
  prefix: string;
  nextNumber: number;
  padding: number;
  resetPolicy: 'never' | 'yearly' | 'monthly';
  lastResetPeriod?: string | null;
}

export interface DocumentAsset {
  id: string;
  businessId: string;
  assetType: 'logo' | 'letterhead' | 'e_stamp' | 'signature';
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  previewDataUrl: string | null;
  storagePath: string;
  isActive: boolean;
  createdAt: string;
}

export type StampSignaturePlacement = 'totals_left' | 'totals_right' | 'footer_left' | 'footer_right';

export interface DocumentHeaderConfig {
  customHeading: string;
  subtitleText: string;
  showTaxId: boolean;
  showContact: boolean;
  showCountry: boolean;
}

export interface DocumentFooterConfig {
  footerText: string;
  showPageNumbers: boolean;
}

export interface DocumentTemplate {
  id: string;
  businessId: string;
  documentType: 'quotation' | 'invoice' | 'credit_note' | 'receipt';
  name: string;
  layoutKey: 'classic_ledger' | 'modern_minimal' | 'compact_receipt';
  showLogo: boolean;
  showLetterhead: boolean;
  showStamp: boolean;
  showSignature: boolean;
  headerConfig: DocumentHeaderConfig;
  footerConfig: DocumentFooterConfig;
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  stampPlacement: StampSignaturePlacement;
  signaturePlacement: StampSignaturePlacement;
  isDefault: boolean;
}

export interface PartyRole {
  id: string;
  businessId: string;
  partyId: string;
  role: PartyRoleType;
  creditLimit: string;
  openingBalance: string;
}

export interface PartyAddress {
  id: string;
  businessId: string;
  partyId: string;
  addressType: 'billing' | 'shipping' | 'registered';
  line1: string;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  countryCode: string;
  isDefault: boolean;
}

export interface Party {
  id: string;
  businessId: string;
  displayName: string;
  legalName: string | null;
  email: string | null;
  phone: string | null;
  taxId: string | null;
  defaultCurrency: string | null;
  paymentTermsDays: number;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  roles: PartyRole[];
  addresses: PartyAddress[];
}

export interface ProductCategory {
  id: string;
  businessId: string;
  name: string;
  description: string | null;
}

export interface Unit {
  id: string;
  businessId: string;
  name: string;
  symbol: string;
  precisionScale: number;
}

export interface Product {
  id: string;
  businessId: string;
  itemType: ProductItemType;
  sku: string | null;
  name: string;
  description: string | null;
  categoryId: string | null;
  unitId: string | null;
  defaultPrice: string;
  defaultCost: string;
  defaultTaxRateId: string | null;
  defaultTaxRateIds?: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Salesperson {
  id: string;
  businessId: string;
  name: string;
  email: string | null;
  phone: string | null;
  commissionRate: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface SavedFilter {
  id: string;
  businessId: string;
  moduleKey: string;
  name: string;
  filterJson: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  businessId: string;
  actorLabel: string;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  beforeJson?: Record<string, unknown> | null;
  afterJson?: Record<string, unknown> | null;
  createdAt: string;
}

export interface AppNotification {
  id: string;
  businessId: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

// Stage 2 — Sales Documents Types
export type DiscountType = 'none' | 'percent' | 'fixed';

export type QuotationStatus =
  | 'draft'
  | 'issued'
  | 'sent'
  | 'accepted'
  | 'rejected'
  | 'expired'
  | 'cancelled';

export type InvoiceLifecycleStatus = 'draft' | 'issued' | 'cancelled';

export type DerivedPaymentStatus = 'draft' | 'unpaid' | 'partially_paid' | 'paid' | 'overdue' | 'cancelled';

export interface BusinessSnapshot {
  name: string;
  legalName: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  taxRegistrationNo: string | null;
  countryCode: string;
  addressLine1: string | null;
  city: string | null;
  postalCode: string | null;
}

export interface OneTimeRecipientSnapshot {
  displayName: string;
  legalName?: string | null;
  email?: string | null;
  phone?: string | null;
  taxId?: string | null;
  billingAddress?: string | null;
}

export interface PartySnapshot {
  id: string | null;
  displayName: string;
  legalName: string | null;
  email: string | null;
  phone: string | null;
  taxId: string | null;
  paymentTermsDays: number;
  billingAddress: string | null;
  isOneTimeRecipient?: boolean;
}

export interface SalesLineItemTaxInput {
  taxRateId?: string | null;
  taxName: string;
  taxCode?: string | null;
  taxCategory?: TaxCategory;
  taxType: TaxType;
  taxableBase?: TaxableBase;
  ratePercent: string;
  calculationOrder?: number;
  precedingTaxIds?: string[];
  isCompound?: boolean;
  isWithholding?: boolean;
}

export interface SalesLineItemTax extends SalesLineItemTaxInput {
  id: string;
  taxCategory: TaxCategory;
  taxableBase: TaxableBase;
  calculationOrder: number;
  precedingTaxIds: string[];
  isCompound: boolean;
  isWithholding: boolean;
  taxableAmount: string;
  taxAmount: string;
  sortOrder: number;
}

export interface SalesLineItem {
  id: string;
  businessId: string;
  lineOrder: number;
  productId: string | null;
  itemType: ProductItemType;
  sku: string | null;
  description: string;
  quantity: string;
  unitId: string | null;
  unitSymbol: string | null;
  unitPrice: string;
  discountType: DiscountType;
  discountValue: string;
  discountAmount: string;
  taxRateId: string | null;
  taxRateName: string | null;
  taxType: TaxType;
  taxRatePercent: string;
  taxes?: SalesLineItemTax[];
  lineSubtotal: string;
  lineTaxAmount: string;
  lineTotal: string;
}

export interface SalesLineItemInput {
  productId?: string | null;
  itemType: ProductItemType;
  sku?: string | null;
  description: string;
  quantity: string;
  unitId?: string | null;
  unitSymbol?: string | null;
  unitPrice: string;
  discountType: DiscountType;
  discountValue: string;
  taxRateId?: string | null;
  taxRateName?: string | null;
  taxType: TaxType;
  taxRatePercent: string;
  taxes?: SalesLineItemTaxInput[];
}

export interface DocumentTaxLine {
  taxRateId: string | null;
  taxName: string;
  taxCode?: string | null;
  taxCategory?: TaxCategory;
  taxType: TaxType;
  taxableBase?: TaxableBase;
  ratePercent: string;
  calculationOrder?: number;
  isCompound?: boolean;
  isWithholding?: boolean;
  taxableAmount: string;
  taxAmount: string;
  baseTaxableAmount?: string;
  baseTaxAmount?: string;
}

export interface Quotation {
  id: string;
  businessId: string;
  documentNumber: string | null;
  status: QuotationStatus;
  partyId: string | null;
  recipientSnapshot: OneTimeRecipientSnapshot | null;
  salespersonId: string | null;
  templateId: string | null;
  issueDate: string;
  expiryDate: string | null;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  subtotal: string;
  discountTotal: string;
  taxableAmount?: string;
  additionalTaxTotal?: string;
  grossTotal?: string;
  withholdingTotal?: string;
  taxTotal: string;
  grandTotal: string;
  baseGrandTotal: string;
  notes: string | null;
  terms: string | null;
  businessSnapshot: BusinessSnapshot | null;
  partySnapshot: PartySnapshot | null;
  convertedInvoiceId: string | null;
  lockedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  items: SalesLineItem[];
  taxLines: DocumentTaxLine[];
}

export interface Invoice {
  id: string;
  businessId: string;
  documentNumber: string | null;
  status: InvoiceLifecycleStatus;
  partyId: string | null;
  recipientSnapshot: OneTimeRecipientSnapshot | null;
  salespersonId: string | null;
  sourceQuotationId: string | null;
  templateId: string | null;
  issueDate: string;
  dueDate: string | null;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  subtotal: string;
  discountTotal: string;
  taxableAmount?: string;
  additionalTaxTotal?: string;
  grossTotal?: string;
  withholdingTotal?: string;
  taxTotal: string;
  grandTotal: string;
  baseGrandTotal: string;
  notes: string | null;
  terms: string | null;
  businessSnapshot: BusinessSnapshot | null;
  partySnapshot: PartySnapshot | null;
  lockedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  items: SalesLineItem[];
  taxLines: DocumentTaxLine[];
}

export interface DerivedInvoiceBalance {
  invoiceId: string;
  netAmountPaid: string;
  balanceDue: string;
  paymentStatus: DerivedPaymentStatus;
}

export interface DocumentFileRecord {
  id: string;
  businessId: string;
  documentType: SalesDocumentType;
  documentId: string;
  documentNumber: string;
  templateKey: DocumentTemplate['layoutKey'];
  fileName: string;
  mimeType: 'application/pdf';
  fileSizeBytes: number;
  storagePath: string;
  sha256Hex: string | null;
  demoPdfBase64: string | null;
  createdAt: string;
}

export interface QuotationInput {
  partyId: string | null;
  recipientSnapshot?: OneTimeRecipientSnapshot | null;
  salespersonId?: string | null;
  templateId?: string | null;
  issueDate: string;
  expiryDate?: string | null;
  transactionCurrency: string;
  exchangeRate: string;
  notes?: string | null;
  terms?: string | null;
  items: SalesLineItemInput[];
}

export interface InvoiceInput {
  partyId: string | null;
  recipientSnapshot?: OneTimeRecipientSnapshot | null;
  salespersonId?: string | null;
  sourceQuotationId?: string | null;
  templateId?: string | null;
  issueDate: string;
  dueDate?: string | null;
  transactionCurrency: string;
  exchangeRate: string;
  notes?: string | null;
  terms?: string | null;
  items: SalesLineItemInput[];
}

export interface QuotationQueryParams {
  search?: string;
  status?: QuotationStatus | 'all';
  partyId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: 'issueDate' | 'grandTotal' | 'documentNumber';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface InvoiceQueryParams {
  search?: string;
  status?: InvoiceLifecycleStatus | 'all';
  partyId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: 'issueDate' | 'dueDate' | 'grandTotal' | 'documentNumber';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface PartyQueryParams {
  search?: string;
  role?: PartyRoleType | 'all';
  status?: 'active' | 'inactive' | 'all';
  currency?: string;
  sortBy?: 'displayName' | 'createdAt' | 'paymentTermsDays';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface ProductQueryParams {
  search?: string;
  itemType?: ProductItemType | 'all';
  categoryId?: string;
  status?: 'active' | 'inactive' | 'all';
  minPrice?: string;
  maxPrice?: string;
  sortBy?: 'name' | 'defaultPrice' | 'createdAt';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface SalespersonQueryParams {
  search?: string;
  status?: 'active' | 'inactive' | 'all';
  sortBy?: 'name' | 'commissionRate' | 'createdAt';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PartyInput {
  displayName: string;
  legalName?: string | null;
  email?: string | null;
  phone?: string | null;
  taxId?: string | null;
  defaultCurrency?: string | null;
  paymentTermsDays: number;
  notes?: string | null;
  isActive: boolean;
  roles: Array<{
    role: PartyRoleType;
    creditLimit: string;
    openingBalance: string;
  }>;
  primaryAddress?: {
    addressType: 'billing' | 'shipping' | 'registered';
    line1: string;
    line2?: string | null;
    city?: string | null;
    state?: string | null;
    postalCode?: string | null;
    countryCode: string;
  } | null;
}

export interface ProductInput {
  itemType: ProductItemType;
  sku?: string | null;
  name: string;
  description?: string | null;
  categoryId?: string | null;
  unitId?: string | null;
  defaultPrice: string;
  defaultCost: string;
  defaultTaxRateId?: string | null;
  defaultTaxRateIds?: string[];
  isActive: boolean;
}

export interface SalespersonInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  commissionRate: string;
  isActive: boolean;
}

export interface CreateBusinessInput {
  name: string;
  legalName?: string | null;
  businessType: string;
  countryCode: string;
  timezone: string;
  defaultCurrency: string;
  roundingMode: RoundingMode;
}

// Stage 3 — Payments, Refunds, Credit Notes, Vendor Purchase Bills & Expenses Types
export type PaymentMethod = 'bank_transfer' | 'cash' | 'card' | 'cheque' | 'online' | 'other';
export type RefundType = 'refund' | 'reversal';
export type PaymentLifecycleStatus = 'recorded' | 'reversed';
export type RefundStatus = 'recorded' | 'voided';
export type CreditNoteStatus = 'issued' | 'voided';
export type ExpenseStatus = 'recorded' | 'voided';
export type PurchaseBillLifecycleStatus = 'draft' | 'issued' | 'cancelled';

export interface DerivedInvoiceBalanceDetails {
  invoiceId: string;
  grossPaid: string;
  refundedAllocated: string;
  netAmountPaid: string;
  creditApplied: string;
  adjustmentApplied?: string;
  balanceDue: string;
  paymentStatus: DerivedPaymentStatus;
}

export interface PaymentAllocation {
  id: string;
  businessId: string;
  paymentId: string;
  invoiceId: string;
  allocatedAmount: string;
  createdAt: string;
}

export interface PaymentAllocationInput {
  invoiceId: string;
  allocatedAmount: string;
}

export interface CustomerPayment {
  id: string;
  businessId: string;
  documentNumber: string;
  partyId: string | null;
  recipientLabel?: string | null;
  paymentDate: string;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  amount: string;
  baseAmount: string;
  paymentMethod: PaymentMethod;
  referenceNo: string | null;
  notes: string | null;
  status: PaymentLifecycleStatus;
  createdAt: string;
  updatedAt: string;
  allocations: PaymentAllocation[];
}

export interface CustomerPaymentInput {
  partyId: string | null;
  recipientLabel?: string | null;
  paymentDate: string;
  transactionCurrency: string;
  exchangeRate: string;
  amount: string;
  paymentMethod: PaymentMethod;
  referenceNo?: string | null;
  notes?: string | null;
  allocations: PaymentAllocationInput[];
  cashAccountId?: string | null;
  clientRequestId?: string | null;
}

export interface CustomerPaymentQueryParams {
  search?: string;
  partyId?: string;
  status?: PaymentLifecycleStatus | 'all';
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
}

export interface RefundAllocation {
  id: string;
  businessId: string;
  paymentRefundId: string;
  originalPaymentAllocationId: string;
  invoiceId: string;
  refundedAmount: string;
  createdAt: string;
}

export interface RefundAllocationInput {
  originalAllocationId: string;
  refundedAmount: string;
}

export interface PaymentRefund {
  id: string;
  businessId: string;
  refundNumber: string;
  originalPaymentId: string;
  refundType: RefundType;
  refundDate: string;
  amount: string;
  baseAmount: string;
  unallocatedRefundAmount: string;
  paymentMethod: PaymentMethod;
  referenceNo: string | null;
  reason: string;
  status: RefundStatus;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
  allocations: RefundAllocation[];
}

export interface PaymentRefundInput {
  paymentId: string;
  refundType: RefundType;
  refundDate: string;
  amount: string;
  paymentMethod: PaymentMethod;
  referenceNo?: string | null;
  reason: string;
  refundAllocations: RefundAllocationInput[];
  cashAccountId?: string | null;
  clientRequestId?: string | null;
}

export interface CreditNote {
  id: string;
  businessId: string;
  documentNumber: string;
  status: CreditNoteStatus;
  partyId: string | null;
  recipientLabel?: string | null;
  invoiceId: string | null;
  issueDate: string;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  totalAmount: string;
  baseTotalAmount: string;
  reason: string;
  lockedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreditNoteInput {
  partyId: string | null;
  recipientLabel?: string | null;
  invoiceId?: string | null;
  issueDate: string;
  transactionCurrency: string;
  exchangeRate: string;
  totalAmount: string;
  reason: string;
}

export interface CreditNoteQueryParams {
  search?: string;
  partyId?: string;
  status?: CreditNoteStatus | 'all';
  page?: number;
  pageSize?: number;
}

export interface PurchaseBillLineItem {
  id: string;
  businessId: string;
  lineOrder: number;
  productId: string | null;
  itemType: ProductItemType;
  sku: string | null;
  description: string;
  quantity: string;
  unitId: string | null;
  unitSymbol: string | null;
  unitCost: string;
  discountType: DiscountType;
  discountValue: string;
  discountAmount: string;
  taxRateId: string | null;
  taxRateName: string | null;
  taxType: TaxType;
  taxRatePercent: string;
  taxes?: SalesLineItemTax[];
  lineSubtotal: string;
  lineTaxAmount: string;
  lineTotal: string;
}

export interface PurchaseBillLineItemInput {
  productId?: string | null;
  itemType: ProductItemType;
  sku?: string | null;
  description: string;
  quantity: string;
  unitId?: string | null;
  unitSymbol?: string | null;
  unitCost: string;
  discountType: DiscountType;
  discountValue: string;
  taxRateId?: string | null;
  taxRateName?: string | null;
  taxType: TaxType;
  taxRatePercent: string;
  taxes?: SalesLineItemTaxInput[];
}

export interface PurchaseBill {
  id: string;
  businessId: string;
  documentNumber: string | null;
  vendorBillNumber: string | null;
  status: PurchaseBillLifecycleStatus;
  partyId: string;
  issueDate: string;
  dueDate: string | null;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  subtotal: string;
  discountTotal: string;
  taxableAmount?: string;
  additionalTaxTotal?: string;
  grossTotal?: string;
  withholdingTotal?: string;
  taxTotal: string;
  grandTotal: string;
  baseGrandTotal: string;
  notes: string | null;
  terms: string | null;
  businessSnapshot: BusinessSnapshot | null;
  partySnapshot: PartySnapshot | null;
  lockedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  items: PurchaseBillLineItem[];
  taxLines: DocumentTaxLine[];
}

export interface PurchaseBillInput {
  partyId: string;
  vendorBillNumber?: string | null;
  issueDate: string;
  dueDate?: string | null;
  transactionCurrency: string;
  exchangeRate: string;
  notes?: string | null;
  terms?: string | null;
  items: PurchaseBillLineItemInput[];
}

export interface PurchaseBillQueryParams {
  search?: string;
  status?: PurchaseBillLifecycleStatus | 'all';
  partyId?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: 'issueDate' | 'dueDate' | 'grandTotal' | 'documentNumber';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface DerivedPurchaseBillBalance {
  purchaseBillId: string;
  grossPaid: string;
  refundedAllocated: string;
  netAmountPaid: string;
  balanceDue: string;
  paymentStatus: DerivedPaymentStatus;
}

export interface VendorPaymentAllocation {
  id: string;
  businessId: string;
  vendorPaymentId: string;
  purchaseBillId: string;
  allocatedAmount: string;
  createdAt: string;
}

export interface VendorPaymentAllocationInput {
  purchaseBillId: string;
  allocatedAmount: string;
}

export interface VendorPayment {
  id: string;
  businessId: string;
  documentNumber: string;
  partyId: string;
  paymentDate: string;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  amount: string;
  baseAmount: string;
  paymentMethod: PaymentMethod;
  referenceNo: string | null;
  notes: string | null;
  status: PaymentLifecycleStatus;
  createdAt: string;
  updatedAt: string;
  allocations: VendorPaymentAllocation[];
}

export interface VendorPaymentInput {
  partyId: string;
  paymentDate: string;
  transactionCurrency: string;
  exchangeRate: string;
  amount: string;
  paymentMethod: PaymentMethod;
  referenceNo?: string | null;
  notes?: string | null;
  allocations: VendorPaymentAllocationInput[];
  cashAccountId?: string | null;
  clientRequestId?: string | null;
}

export interface VendorPaymentQueryParams {
  search?: string;
  partyId?: string;
  status?: PaymentLifecycleStatus | 'all';
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
}

export interface VendorRefundAllocation {
  id: string;
  businessId: string;
  vendorPaymentRefundId: string;
  originalVendorPaymentAllocationId: string;
  purchaseBillId: string;
  refundedAmount: string;
  createdAt: string;
}

export interface VendorRefundAllocationInput {
  originalAllocationId: string;
  refundedAmount: string;
}

export interface VendorPaymentRefund {
  id: string;
  businessId: string;
  refundNumber: string;
  originalVendorPaymentId: string;
  refundType: RefundType;
  refundDate: string;
  amount: string;
  baseAmount: string;
  unallocatedRefundAmount: string;
  paymentMethod: PaymentMethod;
  referenceNo: string | null;
  reason: string;
  status: RefundStatus;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
  allocations: VendorRefundAllocation[];
}

export interface VendorPaymentRefundInput {
  vendorPaymentId: string;
  refundType: RefundType;
  refundDate: string;
  amount: string;
  paymentMethod: PaymentMethod;
  referenceNo?: string | null;
  reason: string;
  refundAllocations: VendorRefundAllocationInput[];
  cashAccountId?: string | null;
  clientRequestId?: string | null;
}

export interface ExpenseCategory {
  id: string;
  businessId: string;
  name: string;
  description: string | null;
  isActive: boolean;
}

export type ExpenseSource = 'general' | 'daily_register';

export interface Expense {
  id: string;
  businessId: string;
  documentNumber: string;
  categoryId: string;
  partyId: string | null;
  expenseDate: string;
  paymentMethod: PaymentMethod;
  referenceNo: string | null;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  subtotal: string;
  taxRateId: string | null;
  taxRateName: string | null;
  taxAmount: string;
  totalAmount: string;
  baseTotalAmount: string;
  description: string;
  receiptFileName: string | null;
  receiptStoragePath: string | null;
  status: ExpenseStatus;
  source?: ExpenseSource;
  dailyRegisterId?: string | null;
  payeeName?: string | null;
  notes?: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseInput {
  categoryId: string;
  partyId?: string | null;
  expenseDate: string;
  paymentMethod: PaymentMethod;
  referenceNo?: string | null;
  transactionCurrency: string;
  exchangeRate: string;
  subtotal: string;
  taxRateId?: string | null;
  taxAmount: string;
  description: string;
  payeeName?: string | null;
  notes?: string | null;
  receiptFileName?: string | null;
  receiptStoragePath?: string | null;
  receiptFile?: File | null;
  cashAccountId?: string | null;
  clientRequestId?: string | null;
}

export interface ExpenseQueryParams {
  search?: string;
  categoryId?: string;
  partyId?: string;
  status?: ExpenseStatus | 'all';
  source?: ExpenseSource | 'all';
  dailyRegisterId?: string;
  dailyRegisterIds?: string[];
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
}

export interface DailyExpenseRegister {
  id: string;
  businessId: string;
  registerDate: string;
  currency: string;
  notes: string | null;
  status: 'saved';
  clientRequestId: string | null;
  entryCount: number;
  createdByLabel?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyExpenseRowInput {
  expenseDate?: string;
  description: string;
  categoryId: string;
  payeeName?: string | null;
  amount: string;
  paymentMethod: PaymentMethod;
  referenceNo?: string | null;
  notes?: string | null;
}

export interface SaveDailyExpenseRegisterInput {
  registerDate: string;
  notes?: string | null;
  clientRequestId?: string | null;
  rows: DailyExpenseRowInput[];
}

export interface SaveDailyExpenseRegisterResult {
  register: DailyExpenseRegister;
  expenses: Expense[];
  idempotentReplay: boolean;
}

export interface PartyLedgerSummary {
  partyId: string;
  customerReceivableByCurrency: Record<string, string>;
  vendorPayableByCurrency: Record<string, string>;
}

// Stage 4 — Projects & Reports Types
export type ProjectStatus = 'planned' | 'active' | 'on_hold' | 'completed' | 'cancelled';
export type ProjectCostCategory = 'materials' | 'installation' | 'carriage' | 'labour' | 'other';
export type ProjectCostStatus = 'recorded' | 'voided';
export type ProjectDocumentType = 'contract' | 'boq' | 'drawing' | 'delivery_note' | 'site_photo' | 'general';

export type ProjectCustomerMode = 'saved' | 'one_time' | 'internal';

export interface Project {
  id: string;
  businessId: string;
  projectCode: string;
  name: string;
  description: string | null;
  partyId: string | null;
  recipientSnapshot: OneTimeRecipientSnapshot | null;
  status: ProjectStatus;
  startDate: string | null;
  targetEndDate: string | null;
  actualEndDate: string | null;
  currency: string;
  exchangeRate: string;
  contractValue: string;
  contractDate: string | null;
  estimatedRevenue: string;
  estimatedCost: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ProjectInput {
  projectCode?: string | null;
  name: string;
  description?: string | null;
  partyId?: string | null;
  recipientSnapshot?: OneTimeRecipientSnapshot | null;
  status: ProjectStatus;
  startDate?: string | null;
  targetEndDate?: string | null;
  actualEndDate?: string | null;
  currency: string;
  exchangeRate: string;
  contractValue?: string;
  contractDate?: string | null;
  estimatedRevenue: string;
  estimatedCost: string;
  notes?: string | null;
}

export interface ProjectQueryParams {
  search?: string;
  status?: ProjectStatus | 'all';
  partyId?: string;
  page?: number;
  pageSize?: number;
}

export interface ProjectInvoiceLink {
  id: string;
  businessId: string;
  projectId: string;
  invoiceId: string;
  notes: string | null;
  createdAt: string;
}

export interface ProjectCost {
  id: string;
  businessId: string;
  projectId: string;
  costCategory: ProjectCostCategory;
  costDate: string;
  description: string;
  partyId: string | null;
  purchaseBillId: string | null;
  referenceNo: string | null;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  amount: string;
  baseAmount: string;
  status: ProjectCostStatus;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectCostInput {
  projectId: string;
  costCategory: ProjectCostCategory;
  costDate: string;
  description: string;
  partyId?: string | null;
  purchaseBillId?: string | null;
  referenceNo?: string | null;
  transactionCurrency: string;
  exchangeRate: string;
  amount: string;
}

export interface ProjectExpenseLink {
  id: string;
  businessId: string;
  projectId: string;
  expenseId: string;
  notes: string | null;
  createdAt: string;
}

export interface ProjectDocumentRecord {
  id: string;
  businessId: string;
  projectId: string;
  title: string;
  documentType: ProjectDocumentType;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  storagePath: string | null;
  notes: string | null;
  createdAt: string;
}

export interface ProjectDocumentInput {
  projectId: string;
  title: string;
  documentType: ProjectDocumentType;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  notes?: string | null;
}

export interface ProjectProfitabilitySummary {
  projectId: string;
  baseCurrency: string;
  estimatedRevenueBase: string;
  estimatedCostBase: string;
  linkedInvoiceCount: number;
  revenueExTax: string;
  invoicedTaxTotal: string;
  invoicedGrossTotal: string;
  cashCollected: string;
  receivableDue: string;
  materialsCost: string;
  installationCost: string;
  carriageCost: string;
  labourCost: string;
  otherCost: string;
  directCostsTotal: string;
  linkedExpensesTotal: string;
  actualCost: string;
  costVariance: string;
  profit: string;
  profitMarginPercent: string;
  contractValueBase?: string;
  unbilledContractValue?: string;
  milestoneCount?: number;
  milestonePlannedTotal?: string;
  milestoneInvoicedTotal?: string;
  milestoneCollectedTotal?: string;
  milestoneOverdueTotal?: string;
}

export type MilestoneAmountType = 'percent' | 'fixed';

export type MilestoneDerivedStatus =
  | 'planned'
  | 'partially_invoiced'
  | 'invoiced'
  | 'partially_paid'
  | 'paid'
  | 'overdue';

export interface ProjectMilestone {
  id: string;
  businessId: string;
  projectId: string;
  name: string;
  description: string | null;
  amountType: MilestoneAmountType;
  percentageValue: string | null;
  fixedAmount: string | null;
  plannedAmount: string;
  expectedInvoiceDate: string | null;
  expectedPaymentDate: string | null;
  displayOrder: number;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectMilestoneInput {
  projectId: string;
  name: string;
  description?: string | null;
  amountType: MilestoneAmountType;
  percentageValue?: string | null;
  fixedAmount?: string | null;
  expectedInvoiceDate?: string | null;
  expectedPaymentDate?: string | null;
  displayOrder?: number;
  notes?: string | null;
}

export interface ProjectMilestoneInvoiceLink {
  id: string;
  businessId: string;
  projectId: string;
  milestoneId: string;
  invoiceId: string;
  allocatedAmount: string;
  notes: string | null;
  createdAt: string;
}

export interface ProjectMilestoneInvoiceSummaryItem {
  link: ProjectMilestoneInvoiceLink;
  invoice: Invoice;
  allocatedInProjectCurrency: string;
  collectedInProjectCurrency: string;
  creditAppliedInProjectCurrency: string;
  outstandingInProjectCurrency: string;
  isOverdue: boolean;
  isDraft: boolean;
  isCancelled: boolean;
}

export interface ProjectMilestoneSummary {
  milestone: ProjectMilestone;
  plannedAmount: string;
  invoicedAmount: string;
  draftLinkedAmount: string;
  cashCollectedAmount: string;
  creditAppliedAmount: string;
  outstandingAmount: string;
  unbilledAmount: string;
  overdueAmount: string;
  isLockedByIssuedInvoice: boolean;
  isBillingDateOverdue: boolean;
  derivedStatus: MilestoneDerivedStatus;
  linkedInvoices: ProjectMilestoneInvoiceSummaryItem[];
}

export type ProjectActivityKind =
  | 'project'
  | 'milestone'
  | 'invoice'
  | 'payment'
  | 'cost'
  | 'expense'
  | 'document'
  | 'audit';

export interface ProjectActivityEvent {
  id: string;
  kind: ProjectActivityKind;
  timestamp: string;
  date: string;
  title: string;
  detail: string;
  amount?: string | null;
  currency?: string | null;
  reference?: string | null;
}

// Stage 5 — Cross-Module Search & Reporting Types
export type ReportTransactionType =
  | 'all'
  | 'quotation'
  | 'invoice'
  | 'customer_payment'
  | 'payment_refund'
  | 'credit_note'
  | 'purchase_bill'
  | 'vendor_payment'
  | 'expense'
  | 'project_cost';

export interface Stage5ReportFilters {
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
}

// Stage 6 — Audit Log, Employee RBAC & Backup Types
export type PermissionKey =
  | 'documents.read'
  | 'sales.write'
  | 'payments.write'
  | 'purchases.write'
  | 'expenses.write'
  | 'projects.write'
  | 'inventory.write'
  | 'cash_bank.write'
  | 'reports.export'
  | 'audit.read'
  | 'settings.manage'
  | 'rbac.manage';

export type MemberStatus = 'active' | 'invited' | 'suspended';
export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export interface RolePermissionRule {
  id: string;
  businessId: string;
  roleKey: RoleKey;
  permissionKey: PermissionKey;
  isAllowed: boolean;
}

export interface BusinessMemberRecord {
  id: string;
  businessId: string;
  userId: string;
  displayName: string;
  email: string | null;
  roleKey: RoleKey;
  status: MemberStatus;
  joinedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BusinessInvitationRecord {
  id: string;
  businessId: string;
  invitedEmail: string;
  roleKey: Exclude<RoleKey, 'owner'>;
  status: InvitationStatus;
  invitedBy: string;
  acceptedBy: string | null;
  acceptedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface AuditLogQueryParams {
  action?: string;
  entityType?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface BackupStorageManifestEntry {
  bucket: 'business-assets' | 'document-pdfs' | 'expense-receipts';
  storagePath: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Hex?: string | null;
}

export interface BackupMetadata {
  appVersion: string;
  schemaVersion: string;
  migrationCount: number;
  consistencyMode: 'single_state_snapshot' | 'sequential_paginated_read';
  businessId: string;
  exportedAt: string;
  tableCount: number;
  childRecordCounts?: Record<string, number>;
}

export interface BackupValidationResult {
  valid: boolean;
  expectedSha256: string;
  actualSha256: string;
  recordCountsMatch: boolean;
  metadataValid: boolean;
  errors: string[];
  warnings: string[];
  missingDatasets: string[];
  duplicateIdErrors: string[];
  foreignKeyErrors: string[];
  storageManifestErrors: string[];
  secretLeakErrors: string[];
}

export interface BackupRestoreResult {
  businessId: string;
  businessName: string;
  restoredRecords: number;
  restoredDatasets: number;
  storageReferences: number;
  storageWarnings: string[];
  validation: BackupValidationResult;
}

export interface BackupExportBundle {
  formatVersion: 'openbiz-backup-v1';
  mode: WorkspaceMode;
  exportedAt: string;
  business: Business;
  datasets: Record<string, unknown[]>;
  storageManifest: BackupStorageManifestEntry[];
  metadata?: BackupMetadata;
  verification: {
    checksumSha256: string;
    recordCounts: Record<string, number>;
    totalRecords: number;
  };
}

export interface BusinessWorkspaceSnapshot {
  business: Business;
  settings: BusinessSettings;
  modules: BusinessModule[];
  taxRates: TaxRate[];
  sequences: DocumentSequence[];
  assets: DocumentAsset[];
  templates: DocumentTemplate[];
  categories: ProductCategory[];
  expenseCategories: ExpenseCategory[];
  units: Unit[];
  notifications: AppNotification[];
  auditLogs: AuditLogEntry[];
  currentRole?: RoleKey;
  rolePermissions?: RolePermissionRule[];
}

export type DashboardPeriodPreset = 'all_time' | 'this_month' | 'last_30_days' | 'this_year' | 'custom';

export interface DashboardSummaryFilter {
  dateFrom?: string;
  dateTo?: string;
}

export interface DashboardSummary {
  baseCurrency: string;
  dateFrom: string | null;
  dateTo: string | null;
  customers: number;
  vendors: number;
  dualRole: number;
  products: number;
  services: number;
  quotationsTotal: number;
  quotationsOpen: number;
  invoicesTotal: number;
  invoicesDraft: number;
  invoicesOverdue: number;
  salesExTaxBaseTotal: string;
  issuedBaseTotal: string;
  cashReceivedBaseTotal: string;
  receivablesBaseDue: string;
  billsTotal: number;
  billsDraft: number;
  billsOverdue: number;
  payablesBaseDue: string;
  purchasesExTaxBaseTotal: string;
  purchasesBaseTotal: string;
  expensesCount: number;
  expensesExTaxBaseTotal: string;
  expensesBaseTotal: string;
  netOperatingProfitBase: string;
  projectsTotal: number;
  projectsActive: number;
  recentAuditLogs: AuditLogEntry[];
}

export interface NavigationIntent {
  action?: 'create';
  recordId?: string;
  recordKind?: string;
  searchHint?: string;
  subTab?: string;
  projectId?: string;
  milestoneId?: string;
  preselectedPartyId?: string | null;
  preselectedRecipientSnapshot?: OneTimeRecipientSnapshot | null;
  preselectedCurrency?: string | null;
  preselectedNotes?: string | null;
  sourceLabel?: string | null;
  token: number;
}

export type InitialPaymentMode = 'none' | 'full' | 'partial';

export interface InitialPaymentInput {
  mode: InitialPaymentMode;
  amount?: string;
  paymentDate?: string;
  paymentMethod?: PaymentMethod;
  referenceNo?: string | null;
  notes?: string | null;
}

export interface IssueInvoiceWithPaymentResult {
  invoice: Invoice;
  payment: CustomerPayment | null;
}

export interface InvoicePaymentReceiptItem {
  paymentNumber: string;
  paymentDate: string;
  paymentMethod: PaymentMethod;
  referenceNo: string | null;
  allocatedAmount: string;
  refundedAmount: string;
  netAllocatedAmount: string;
}

export interface InvoicePaymentSummaryData {
  invoiceId: string;
  transactionCurrency: string;
  finalPayable: string;
  netAmountPaid: string;
  creditApplied: string;
  balanceDue: string;
  paymentStatus: DerivedPaymentStatus;
  receipts: InvoicePaymentReceiptItem[];
}

// =========================================================================
// Phase 1–3 Production Readiness Types:
// Customer Order Adjustments, Warehouses, Inventory/COGS, Vendor Returns,
// Cash & Bank Ledger, and Bank Statement Reconciliation
// =========================================================================

export type CustomerAdjustmentType = 'partial' | 'full_cancellation' | 'price_adjustment';

export interface CustomerOrderAdjustment {
  id: string;
  businessId: string;
  documentNumber: string;
  invoiceId: string;
  partyId: string | null;
  recipientLabel: string | null;
  adjustmentType: CustomerAdjustmentType;
  adjustmentDate: string;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  originalInvoiceTotal: string;
  adjustmentAmount: string;
  baseAdjustmentAmount: string;
  revisedInvoiceTotal: string;
  netPaidAtAdjustment: string;
  excessPaidRefundDue: string;
  creditNoteId: string | null;
  reason: string;
  clientRequestId: string | null;
  status: 'recorded' | 'voided';
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerOrderAdjustmentInput {
  invoiceId: string;
  adjustmentType: CustomerAdjustmentType;
  adjustmentDate: string;
  adjustmentAmount: string;
  reason: string;
  issueCreditNote?: boolean;
  clientRequestId?: string | null;
}

export interface Warehouse {
  id: string;
  businessId: string;
  code: string;
  name: string;
  location: string | null;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WarehouseInput {
  id?: string;
  code: string;
  name: string;
  location?: string | null;
  isDefault?: boolean;
  isActive?: boolean;
}

export type InventoryMovementType =
  | 'opening_stock'
  | 'purchase_receipt'
  | 'sale_dispatch'
  | 'warehouse_transfer_out'
  | 'warehouse_transfer_in'
  | 'vendor_refusal_receipt'
  | 'vendor_accepted_return'
  | 'adjustment_in'
  | 'adjustment_out'
  | 'reversal';

export interface InventoryMovement {
  id: string;
  businessId: string;
  warehouseId: string;
  productId: string;
  movementDate: string;
  movementType: InventoryMovementType;
  quantityDelta: string;
  unitCostBase: string;
  totalCostBase: string;
  sourceType: string | null;
  sourceId: string | null;
  transferGroupId: string | null;
  reversedMovementId: string | null;
  idempotencyKey: string | null;
  notes: string | null;
  status: 'posted' | 'reversed';
  createdAt: string;
}

export interface InventoryMovementInput {
  warehouseId: string;
  productId: string;
  movementDate: string;
  movementType: 'opening_stock' | 'purchase_receipt' | 'adjustment_in' | 'adjustment_out';
  quantity: string;
  unitCostBase: string;
  notes?: string | null;
  idempotencyKey?: string | null;
}

export interface WarehouseTransferInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  productId: string;
  quantity: string;
  transferDate: string;
  notes?: string | null;
  idempotencyKey?: string | null;
}

export interface InventoryStockBalance {
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  sku: string | null;
  quantityOnHand: string;
  avgUnitCostBase: string;
  inventoryValueBase: string;
}

export interface StockDispatchItem {
  id: string;
  businessId: string;
  dispatchId: string;
  invoiceItemId: string;
  productId: string;
  quantity: string;
  unitCostBase: string;
  cogsTotalBase: string;
  inventoryMovementId: string | null;
}

export interface StockDispatch {
  id: string;
  businessId: string;
  documentNumber: string;
  invoiceId: string;
  warehouseId: string;
  dispatchDate: string;
  totalCogsBase: string;
  notes: string | null;
  idempotencyKey: string | null;
  status: 'posted' | 'reversed';
  reversedAt: string | null;
  reverseReason: string | null;
  createdAt: string;
  updatedAt: string;
  items: StockDispatchItem[];
}

export interface StockDispatchInput {
  invoiceId: string;
  warehouseId: string;
  dispatchDate: string;
  notes?: string | null;
  idempotencyKey?: string | null;
  items: Array<{
    invoiceItemId: string;
    productId: string;
    quantity: string;
  }>;
}

export type VendorReturnDecision = 'accepted' | 'refused';

export interface VendorReturn {
  id: string;
  businessId: string;
  documentNumber: string;
  purchaseBillId: string;
  purchaseBillItemId: string;
  partyId: string;
  productId: string;
  returnDate: string;
  decision: VendorReturnDecision;
  quantity: string;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  agreedCreditAmount: string;
  baseCreditAmount: string;
  unitCostBase: string;
  warehouseId: string | null;
  inventoryMovementId: string | null;
  reason: string;
  idempotencyKey: string | null;
  status: 'recorded' | 'reversed';
  reversedAt: string | null;
  reverseReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VendorReturnInput {
  purchaseBillId: string;
  purchaseBillItemId: string;
  decision: VendorReturnDecision;
  quantity: string;
  agreedCreditAmount?: string;
  warehouseId?: string | null;
  returnDate: string;
  reason: string;
  idempotencyKey?: string | null;
}

export type CashBankAccountType = 'cash' | 'bank';

export type CashBankMovementType =
  | 'opening_balance'
  | 'receipt'
  | 'refund_out'
  | 'vendor_payment'
  | 'vendor_refund_in'
  | 'expense'
  | 'deposit'
  | 'withdrawal'
  | 'transfer_out'
  | 'transfer_in'
  | 'adjustment';

export type CashBankSourceType =
  | 'customer_payment'
  | 'payment_refund'
  | 'vendor_payment'
  | 'vendor_refund'
  | 'expense';

export interface CashBankAccount {
  id: string;
  businessId: string;
  name: string;
  accountType: CashBankAccountType;
  currency: string;
  institutionName: string | null;
  accountNumberLast4: string | null;
  openingBalance: string;
  openingBalanceDate: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CashBankAccountInput {
  id?: string;
  name: string;
  accountType: CashBankAccountType;
  currency: string;
  institutionName?: string | null;
  accountNumberLast4?: string | null;
  openingBalance: string;
  openingBalanceDate: string;
  isActive?: boolean;
}

export interface CashBankMovement {
  id: string;
  businessId: string;
  accountId: string;
  documentNumber: string;
  movementDate: string;
  movementType: CashBankMovementType;
  direction: 'in' | 'out';
  currency: string;
  amount: string;
  signedAmount: string;
  description: string;
  referenceNo: string | null;
  sourceType: CashBankSourceType | null;
  sourceId: string | null;
  transferGroupId: string | null;
  idempotencyKey: string | null;
  status: 'posted' | 'voided';
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CashBankMovementInput {
  accountId: string;
  movementDate: string;
  movementType: 'deposit' | 'withdrawal' | 'adjustment';
  direction?: 'in' | 'out';
  amount: string;
  description: string;
  referenceNo?: string | null;
  idempotencyKey?: string | null;
}

export interface CashBankTransferInput {
  fromAccountId: string;
  toAccountId: string;
  transferDate: string;
  amount: string;
  description: string;
  referenceNo?: string | null;
  idempotencyKey?: string | null;
}

export interface BankStatementLine {
  id: string;
  businessId: string;
  sessionId: string;
  lineDate: string;
  description: string;
  referenceNo: string | null;
  signedAmount: string;
  matchedMovementId: string | null;
}

export interface BankReconciliationSession {
  id: string;
  businessId: string;
  accountId: string;
  statementDate: string;
  statementClosingBalance: string;
  bookBalance: string;
  matchedBalance: string;
  differenceAmount: string;
  notes: string | null;
  status: 'draft' | 'finalized';
  finalizedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lines: BankStatementLine[];
}

export interface BankReconciliationInput {
  accountId: string;
  statementDate: string;
  statementClosingBalance: string;
  notes?: string | null;
  lines: Array<{
    lineDate: string;
    description: string;
    referenceNo?: string | null;
    signedAmount: string;
  }>;
}
