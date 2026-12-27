import { roundToStorageString, getEffectiveDecimalPlaces } from '../lib/currency';
import {
  computeMilestonePlannedAmount,
  deriveProjectActivityTimeline,
} from '../lib/projectMilestones';
import {
  clearDemoFallbackLocalStorage,
  clearDemoIdbStorage,
  loadOrMigrateDemoState,
  saveDemoStateToIdb,
  writeDemoFallbackLocalStorage,
  type DemoStorageHealth,
} from './demoIdb';
import { isValidEmail, validateTaxRateInput } from '../lib/validation';
import {
  BACKUP_APP_VERSION,
  BACKUP_FORMAT_VERSION,
  BACKUP_MIGRATION_COUNT,
  BACKUP_SCHEMA_VERSION,
  computeBackupChecksumSha256,
  validateBackupBundle,
} from '../lib/backup';
import {
  buildDefaultRolePermissions,
  hasRolePermission,
  ROLE_LABELS,
} from '../lib/rbac';
import Decimal from 'decimal.js';
import {
  buildPurchaseBillLineItemsFromInputs,
  buildSalesLineItemsFromInputs,
  calculateDocumentTotals,
  calculatePurchaseBillTotals,
  deriveInvoiceBalanceDetails,
  deriveProjectProfitability,
  derivePurchaseBillBalance,
  deriveStage4BusinessReport,
  getAllocationRefundableRemaining,
  getCustomerPaymentMetrics,
  getVendorAllocationRefundableRemaining,
  getVendorPaymentMetrics,
  type Stage4BusinessReport,
} from '../lib/salesMath';
import {
  assertValidCashMovement,
  assertValidVendorReturnDecision,
  deriveCashAccountBalance,
  deriveCogsSummary,
  deriveReconciliationSummary,
  deriveWarehouseStockBalances,
} from '../lib/phase1Math';
import type { PdfRenderPayload } from '../../server/pdfRenderer';
import {
  MODULE_DEFINITIONS,
  type AppNotification,
  type AuditLogEntry,
  type AuditLogQueryParams,
  type BackupExportBundle,
  type BackupMetadata,
  type BackupRestoreResult,
  type BackupStorageManifestEntry,
  type BackupValidationResult,
  type Business,
  type BusinessInvitationRecord,
  type BusinessMemberRecord,
  type BusinessModule,
  type BusinessSettings,
  type BusinessSnapshot,
  type BusinessWorkspaceSnapshot,
  type CreateBusinessInput,
  type CreditNote,
  type CreditNoteInput,
  type CreditNoteQueryParams,
  type CustomerPayment,
  type CustomerPaymentInput,
  type CustomerPaymentQueryParams,
  type DailyExpenseRegister,
  type DashboardSummary,
  type DashboardSummaryFilter,
  type DerivedInvoiceBalanceDetails,
  type DerivedPurchaseBillBalance,
  type DocumentAsset,
  type DocumentFileRecord,
  type DocumentFooterConfig,
  type DocumentHeaderConfig,
  type DocumentSequence,
  type DocumentTemplate,
  type DocumentType,
  type Expense,
  type ExpenseCategory,
  type ExpenseInput,
  type ExpenseQueryParams,
  type InitialPaymentInput,
  type SaveDailyExpenseRegisterInput,
  type SaveDailyExpenseRegisterResult,
  type Invoice,
  type InvoiceInput,
  type InvoicePaymentReceiptItem,
  type InvoicePaymentSummaryData,
  type InvoiceQueryParams,
  type IssueInvoiceWithPaymentResult,
  type MemberStatus,
  type ModuleKey,
  type OneTimeRecipientSnapshot,
  type PaginatedResult,
  type Party,
  type PartyInput,
  type PartyLedgerSummary,
  type PartyQueryParams,
  type PartySnapshot,
  type PaymentAllocation,
  type PaymentAllocationInput,
  type PaymentMethod,
  type PaymentRefund,
  type PaymentRefundInput,
  type PermissionKey,
  type Product,
  type ProductCategory,
  type ProductInput,
  type ProductQueryParams,
  type Project,
  type ProjectActivityEvent,
  type ProjectCost,
  type ProjectCostInput,
  type ProjectDocumentInput,
  type ProjectDocumentRecord,
  type ProjectExpenseLink,
  type ProjectInput,
  type ProjectInvoiceLink,
  type ProjectMilestone,
  type ProjectMilestoneInput,
  type ProjectMilestoneInvoiceLink,
  type ProjectProfitabilitySummary,
  type ProjectQueryParams,
  type PurchaseBill,
  type PurchaseBillInput,
  type PurchaseBillLineItemInput,
  type PurchaseBillQueryParams,
  type Quotation,
  type QuotationInput,
  type QuotationQueryParams,
  type QuotationStatus,
  type RoleKey,
  type RolePermissionRule,
  type SalesDocumentType,
  type SalesLineItemInput,
  type Salesperson,
  type SalespersonInput,
  type SalespersonQueryParams,
  type SavedFilter,
  type Stage5ReportFilters,
  type StampSignaturePlacement,
  type TaxableBase,
  type TaxCategory,
  type TaxRate,
  type TaxRateInput,
  type Unit,
  type VendorPayment,
  type VendorPaymentAllocation,
  type VendorPaymentAllocationInput,
  type VendorPaymentInput,
  type VendorPaymentQueryParams,
  type VendorPaymentRefund,
  type VendorPaymentRefundInput,
  type BankReconciliationInput,
  type BankReconciliationSession,
  type BankStatementLine,
  type CashBankAccount,
  type CashBankAccountInput,
  type CashBankMovement,
  type CashBankMovementInput,
  type CashBankSourceType,
  type CashBankTransferInput,
  type CustomerOrderAdjustment,
  type CustomerOrderAdjustmentInput,
  type InventoryMovement,
  type InventoryMovementInput,
  type InventoryStockBalance,
  type StockDispatch,
  type StockDispatchInput,
  type VendorReturn,
  type VendorReturnInput,
  type Warehouse,
  type WarehouseInput,
  type WarehouseTransferInput,
} from '../types/openbiz';

const DEMO_STORAGE_KEY = 'openbiz_demo_v1';

interface DemoDatabaseState {
  businesses: Business[];
  settings: BusinessSettings[];
  modules: BusinessModule[];
  taxRates: TaxRate[];
  sequences: DocumentSequence[];
  assets: DocumentAsset[];
  templates: DocumentTemplate[];
  categories: ProductCategory[];
  expenseCategories: ExpenseCategory[];
  units: Unit[];
  parties: Party[];
  products: Product[];
  salespeople: Salesperson[];
  quotations: Quotation[];
  invoices: Invoice[];
  documentFiles: DocumentFileRecord[];
  payments: CustomerPayment[];
  paymentRefunds: PaymentRefund[];
  creditNotes: CreditNote[];
  purchaseBills: PurchaseBill[];
  vendorPayments: VendorPayment[];
  vendorPaymentRefunds: VendorPaymentRefund[];
  expenses: Expense[];
  dailyExpenseRegisters: DailyExpenseRegister[];
  projects: Project[];
  projectInvoices: ProjectInvoiceLink[];
  projectMilestones: ProjectMilestone[];
  projectMilestoneInvoices: ProjectMilestoneInvoiceLink[];
  projectCosts: ProjectCost[];
  projectExpenses: ProjectExpenseLink[];
  projectDocuments: ProjectDocumentRecord[];
  savedFilters: SavedFilter[];
  notifications: AppNotification[];
  auditLogs: AuditLogEntry[];
  memberships: BusinessMemberRecord[];
  invitations: BusinessInvitationRecord[];
  rolePermissions: RolePermissionRule[];
  demoActorRoleByBusiness: Record<string, RoleKey>;
  customerOrderAdjustments: CustomerOrderAdjustment[];
  warehouses: Warehouse[];
  inventoryMovements: InventoryMovement[];
  stockDispatches: StockDispatch[];
  vendorReturns: VendorReturn[];
  cashBankAccounts: CashBankAccount[];
  cashBankMovements: CashBankMovement[];
  bankReconciliations: BankReconciliationSession[];
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildDefaultModulesForBusiness(businessId: string, createdAt: string): BusinessModule[] {
  return MODULE_DEFINITIONS.map((def) => {
    // Enable Salespeople, Returns & Warehouse, and Cash & Bank by default in Demo workspaces only
    // (keeps MODULE_DEFINITIONS defaultEnabled = false for Live opt-in safety).
    const isEnabled =
      def.key === 'salespeople' || def.key === 'returns_warehouse' || def.key === 'cash_bank'
        ? true
        : def.defaultEnabled;
    return {
      id: makeId(),
      businessId,
      moduleKey: def.key,
      isEnabled,
      enabledAt: isEnabled ? createdAt : null,
      disabledAt: null,
    };
  });
}

function buildDefaultSequencesForBusiness(businessId: string): DocumentSequence[] {
  const specs: Array<{ type: DocumentSequence['documentType']; prefix: string; reset: DocumentSequence['resetPolicy'] }> = [
    { type: 'quotation', prefix: 'QT-', reset: 'yearly' },
    { type: 'invoice', prefix: 'INV-', reset: 'yearly' },
    { type: 'payment', prefix: 'PAY-', reset: 'yearly' },
    { type: 'credit_note', prefix: 'CN-', reset: 'yearly' },
    { type: 'customer_adjustment', prefix: 'CADJ-', reset: 'yearly' },
    { type: 'purchase_bill', prefix: 'BILL-', reset: 'yearly' },
    { type: 'vendor_payment', prefix: 'VPAY-', reset: 'yearly' },
    { type: 'vendor_return', prefix: 'VRET-', reset: 'yearly' },
    { type: 'expense', prefix: 'EXP-', reset: 'yearly' },
    { type: 'project', prefix: 'PRJ-', reset: 'never' },
    { type: 'stock_dispatch', prefix: 'DSP-', reset: 'yearly' },
    { type: 'warehouse_transfer', prefix: 'WTRF-', reset: 'yearly' },
    { type: 'cash_movement', prefix: 'CASH-', reset: 'yearly' },
  ];
  return specs.map((s) => ({
    id: makeId(),
    businessId,
    documentType: s.type,
    prefix: s.prefix,
    nextNumber: 1,
    padding: 4,
    resetPolicy: s.reset,
    lastResetPeriod: null,
  }));
}

function syncDemoCashMovementForSource(
  state: DemoDatabaseState,
  businessId: string,
  accountId: string,
  params: {
    sourceType: CashBankSourceType;
    sourceId: string;
    movementDate: string;
    movementType: CashBankMovement['movementType'];
    direction: 'in' | 'out';
    currency: string;
    amount: string;
    description: string;
    referenceNo?: string | null;
    clientRequestId?: string | null;
  },
): CashBankMovement {
  const existing = state.cashBankMovements.find(
    (m) =>
      m.businessId === businessId &&
      m.sourceType === params.sourceType &&
      m.sourceId === params.sourceId &&
      m.status === 'posted',
  );
  if (existing) return existing;

  const account = state.cashBankAccounts.find(
    (a) => a.id === accountId && a.businessId === businessId && a.isActive,
  );
  if (!account) {
    throw new Error('Selected Cash & Bank account was not found or is inactive.');
  }
  if (account.currency !== params.currency) {
    throw new Error(
      `Currency mismatch: transaction currency (${params.currency}) does not match account currency (${account.currency}).`,
    );
  }
  const set = state.settings.find((s) => s.businessId === businessId);
  const decimals = getEffectiveDecimalPlaces(params.currency, set?.decimalPlacesOverride);
  const amtDec = new Decimal(params.amount || 0);
  if (amtDec.lte(0)) {
    throw new Error('Cash movement amount must be greater than zero.');
  }
  const amtStr = roundToStorageString(amtDec, decimals, set?.roundingMode ?? 'half_up');
  const signedStr = params.direction === 'in' ? amtStr : new Decimal(amtStr).neg().toFixed(decimals);
  const docNo = consumeNextDocumentNumber(state, businessId, 'cash_movement');
  const ts = nowIso();
  const mov: CashBankMovement = {
    id: makeId(),
    businessId,
    accountId: account.id,
    documentNumber: docNo,
    movementDate: params.movementDate,
    movementType: params.movementType,
    direction: params.direction,
    currency: params.currency,
    amount: amtStr,
    signedAmount: signedStr,
    description: params.description.trim(),
    referenceNo: params.referenceNo?.trim() || null,
    sourceType: params.sourceType,
    sourceId: params.sourceId,
    transferGroupId: null,
    idempotencyKey: params.clientRequestId?.trim() || `${params.sourceType}:${params.sourceId}`,
    status: 'posted',
    voidedAt: null,
    voidReason: null,
    createdAt: ts,
    updatedAt: ts,
  };
  assertValidCashMovement(mov);
  state.cashBankMovements.unshift(mov);
  return mov;
}

function voidDemoCashMovementForSource(
  state: DemoDatabaseState,
  businessId: string,
  sourceType: CashBankSourceType,
  sourceId: string,
  reason: string,
): void {
  const ts = nowIso();
  for (const m of state.cashBankMovements) {
    if (
      m.businessId === businessId &&
      m.sourceType === sourceType &&
      m.sourceId === sourceId &&
      m.status === 'posted'
    ) {
      m.status = 'voided';
      m.voidedAt = ts;
      m.voidReason = reason;
      m.updatedAt = ts;
    }
  }
}

function defaultHeaderConfig(): DocumentHeaderConfig {
  return {
    customHeading: '',
    subtitleText: '',
    showTaxId: true,
    showContact: true,
    showCountry: true,
  };
}

function defaultFooterConfig(docType: 'quotation' | 'invoice'): DocumentFooterConfig {
  return {
    footerText: docType === 'quotation' ? 'Thank you for considering our quotation.' : 'Thank you for your business.',
    showPageNumbers: true,
  };
}

function buildDefaultTemplatesForBusiness(businessId: string): DocumentTemplate[] {
  return [
    {
      id: makeId(),
      businessId,
      documentType: 'quotation',
      name: 'Standard Quotation',
      layoutKey: 'classic_ledger',
      showLogo: true,
      showLetterhead: false,
      showStamp: false,
      showSignature: false,
      headerConfig: defaultHeaderConfig(),
      footerConfig: defaultFooterConfig('quotation'),
      marginTopMm: 15,
      marginRightMm: 15,
      marginBottomMm: 15,
      marginLeftMm: 15,
      stampPlacement: 'totals_left',
      signaturePlacement: 'totals_right',
      isDefault: true,
    },
    {
      id: makeId(),
      businessId,
      documentType: 'invoice',
      name: 'Standard Invoice',
      layoutKey: 'classic_ledger',
      showLogo: true,
      showLetterhead: false,
      showStamp: false,
      showSignature: false,
      headerConfig: defaultHeaderConfig(),
      footerConfig: defaultFooterConfig('invoice'),
      marginTopMm: 15,
      marginRightMm: 15,
      marginBottomMm: 15,
      marginLeftMm: 15,
      stampPlacement: 'totals_left',
      signaturePlacement: 'totals_right',
      isDefault: true,
    },
  ];
}

export function createSeedDemoState(): DemoDatabaseState {
  const ts = '2026-12-01T09:00:00.000Z';
  const biz1Id = '11111111-1111-4111-8111-111111111111';
  const biz2Id = '22222222-2222-4222-8222-222222222222';

  const taxGstId = makeId();
  const taxZeroId = makeId();
  const taxWhtId = makeId();
  const taxUsId = makeId();

  const unitPcsId = makeId();
  const unitHrId = makeId();
  const unitKgId = makeId();
  const unitDayId = makeId();

  const catHardwareId = makeId();
  const catServicesId = makeId();
  const catAdvisoryId = makeId();

  const party1Id = makeId();
  const party2Id = makeId();
  const party3Id = makeId();
  const party4Id = makeId();

  const businesses: Business[] = [
    {
      id: biz1Id,
      name: 'Apex Trading & Supply Co.',
      legalName: 'Apex Trading & Supply (Pvt.) Ltd.',
      businessType: 'wholesale_and_services',
      email: 'billing@apextrading.example',
      phone: '+92 21 5550142',
      website: 'https://apextrading.example',
      taxRegistrationNo: 'NTN-4489210-7',
      countryCode: 'PK',
      timezone: 'Asia/Karachi',
      defaultCurrency: 'PKR',
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: biz2Id,
      name: 'Harborlight Advisory Group',
      legalName: 'Harborlight Advisory LLC',
      businessType: 'consulting',
      email: 'accounts@harborlight.example',
      phone: '+1 415 555 0198',
      website: 'https://harborlight.example',
      taxRegistrationNo: 'EIN-88-4019283',
      countryCode: 'US',
      timezone: 'America/Los_Angeles',
      defaultCurrency: 'USD',
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    },
  ];

  const settings: BusinessSettings[] = [
    {
      businessId: biz1Id,
      dateFormat: 'YYYY-MM-DD',
      numberFormat: '1,234.56',
      roundingMode: 'half_up',
      decimalPlacesOverride: null,
      fiscalYearStartMonth: 7,
      defaultQuotationTerms: 'Quotation valid for 15 days from issue date. Prices exclude applicable taxes unless stated.',
      defaultInvoiceTerms: 'Payment due within 30 days via bank transfer or crossed cheque.',
      allowOverpayment: false,
      addressLine1: 'Plot 18-C, Commercial Lane 4',
      addressLine2: 'Business District',
      city: 'Karachi',
      state: 'Sindh',
      postalCode: '75500',
    },
    {
      businessId: biz2Id,
      dateFormat: 'YYYY-MM-DD',
      numberFormat: '1,234.56',
      roundingMode: 'half_even',
      decimalPlacesOverride: null,
      fiscalYearStartMonth: 1,
      defaultQuotationTerms: 'Proposal valid for 30 calendar days.',
      defaultInvoiceTerms: 'Net 15 upon receipt.',
      allowOverpayment: false,
      addressLine1: '450 Harbor Way, Suite 600',
      addressLine2: null,
      city: 'San Francisco',
      state: 'CA',
      postalCode: '94107',
    },
  ];

  const modules: BusinessModule[] = [
    ...buildDefaultModulesForBusiness(biz1Id, ts),
    ...buildDefaultModulesForBusiness(biz2Id, ts),
  ];

  const taxRates: TaxRate[] = [
    {
      id: taxGstId,
      businessId: biz1Id,
      name: 'General Sales Tax',
      code: 'GST-18',
      ratePercent: '18.0000',
      taxCategory: 'vat_gst',
      taxType: 'exclusive',
      taxableBase: 'line_net',
      calculationOrder: 10,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: false,
      isDefault: true,
      isActive: true,
    },
    {
      id: taxZeroId,
      businessId: biz1Id,
      name: 'Zero Rated / Exempt',
      code: 'EXEMPT',
      ratePercent: '0.0000',
      taxCategory: 'exempt',
      taxType: 'exclusive',
      taxableBase: 'line_net',
      calculationOrder: 20,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: false,
      isDefault: false,
      isActive: true,
    },
    {
      id: taxWhtId,
      businessId: biz1Id,
      name: 'Withholding Tax 5.5%',
      code: 'WHT-55',
      ratePercent: '5.5000',
      taxCategory: 'withholding',
      taxType: 'withholding',
      taxableBase: 'line_net',
      calculationOrder: 30,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: true,
      isDefault: false,
      isActive: true,
    },
    {
      id: taxUsId,
      businessId: biz2Id,
      name: 'Standard Service Tax',
      code: 'STD-0',
      ratePercent: '0.0000',
      taxCategory: 'zero_rated',
      taxType: 'exclusive',
      taxableBase: 'line_net',
      calculationOrder: 10,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: false,
      isDefault: true,
      isActive: true,
    },
  ];

  const sequences: DocumentSequence[] = [
    ...buildDefaultSequencesForBusiness(biz1Id),
    ...buildDefaultSequencesForBusiness(biz2Id),
  ];

  const categories: ProductCategory[] = [
    { id: catHardwareId, businessId: biz1Id, name: 'Industrial Supplies', description: 'Equipment, parts, and hardware items.' },
    { id: catServicesId, businessId: biz1Id, name: 'Technical Services', description: 'Installation, calibration, and maintenance.' },
    { id: catAdvisoryId, businessId: biz2Id, name: 'Advisory Retainers', description: 'Strategic and financial advisory engagements.' },
  ];

  const units: Unit[] = [
    { id: unitPcsId, businessId: biz1Id, name: 'Piece', symbol: 'pcs', precisionScale: 0 },
    { id: unitHrId, businessId: biz1Id, name: 'Hour', symbol: 'hr', precisionScale: 2 },
    { id: unitKgId, businessId: biz1Id, name: 'Kilogram', symbol: 'kg', precisionScale: 3 },
    { id: unitDayId, businessId: biz2Id, name: 'Day', symbol: 'day', precisionScale: 2 },
  ];

  const parties: Party[] = [
    {
      id: party1Id,
      businessId: biz1Id,
      displayName: 'Crescent Logistics Ltd.',
      legalName: 'Crescent Logistics Private Limited',
      email: 'ap@crescentlogistics.example',
      phone: '+92 42 5550181',
      taxId: 'NTN-2194002-3',
      defaultCurrency: 'PKR',
      paymentTermsDays: 30,
      notes: 'Preferred warehouse and distribution customer.',
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      roles: [
        { id: makeId(), businessId: biz1Id, partyId: party1Id, role: 'customer', creditLimit: '1500000.00', openingBalance: '0.00' },
      ],
      addresses: [
        {
          id: makeId(),
          businessId: biz1Id,
          partyId: party1Id,
          addressType: 'billing',
          line1: '19 Industrial Estate',
          line2: null,
          city: 'Lahore',
          state: 'Punjab',
          postalCode: '54000',
          countryCode: 'PK',
          isDefault: true,
        },
      ],
    },
    {
      id: party2Id,
      businessId: biz1Id,
      displayName: 'Metro Steel & Fasteners',
      legalName: 'Metro Steel Industries',
      email: 'sales@metrosteel.example',
      phone: '+92 21 5550290',
      taxId: 'STRN-1102948',
      defaultCurrency: 'PKR',
      paymentTermsDays: 15,
      notes: 'Primary supplier for structural fasteners and brackets.',
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      roles: [
        { id: makeId(), businessId: biz1Id, partyId: party2Id, role: 'vendor', creditLimit: '0.00', openingBalance: '0.00' },
      ],
      addresses: [
        {
          id: makeId(),
          businessId: biz1Id,
          partyId: party2Id,
          addressType: 'registered',
          line1: 'Site Area Plot B-44',
          line2: null,
          city: 'Karachi',
          state: 'Sindh',
          postalCode: '75700',
          countryCode: 'PK',
          isDefault: true,
        },
      ],
    },
    {
      id: party3Id,
      businessId: biz1Id,
      displayName: 'Indus Precision Engineering',
      legalName: 'Indus Precision Engineering Co.',
      email: 'finance@indusprecision.example',
      phone: '+92 51 5550811',
      taxId: 'NTN-9011245-1',
      defaultCurrency: 'PKR',
      paymentTermsDays: 30,
      notes: 'Dual-role partner: buys calibration services and supplies machined components.',
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      roles: [
        { id: makeId(), businessId: biz1Id, partyId: party3Id, role: 'customer', creditLimit: '800000.00', openingBalance: '0.00' },
        { id: makeId(), businessId: biz1Id, partyId: party3Id, role: 'vendor', creditLimit: '0.00', openingBalance: '0.00' },
      ],
      addresses: [
        {
          id: makeId(),
          businessId: biz1Id,
          partyId: party3Id,
          addressType: 'billing',
          line1: 'Sector I-9/3 Plot 12',
          line2: null,
          city: 'Islamabad',
          state: 'ICT',
          postalCode: '44000',
          countryCode: 'PK',
          isDefault: true,
        },
      ],
    },
    {
      id: party4Id,
      businessId: biz2Id,
      displayName: 'Northstar Systems Inc.',
      legalName: 'Northstar Systems Incorporated',
      email: 'billing@northstarsys.example',
      phone: '+1 206 555 0144',
      taxId: 'EIN-92-1194022',
      defaultCurrency: 'USD',
      paymentTermsDays: 15,
      notes: 'Quarterly operations advisory client.',
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      roles: [
        { id: makeId(), businessId: biz2Id, partyId: party4Id, role: 'customer', creditLimit: '50000.00', openingBalance: '0.00' },
      ],
      addresses: [
        {
          id: makeId(),
          businessId: biz2Id,
          partyId: party4Id,
          addressType: 'billing',
          line1: '810 Pike Street',
          line2: 'Floor 4',
          city: 'Seattle',
          state: 'WA',
          postalCode: '98101',
          countryCode: 'US',
          isDefault: true,
        },
      ],
    },
  ];

  const products: Product[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      itemType: 'product',
      sku: 'SUP-BRK-100',
      name: 'Heavy-Duty Mounting Bracket Set',
      description: 'Galvanized steel mounting bracket assembly with bolts.',
      categoryId: catHardwareId,
      unitId: unitPcsId,
      defaultPrice: '4500.0000',
      defaultCost: '3100.0000',
      defaultTaxRateId: taxGstId,
      defaultTaxRateIds: [taxGstId],
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    },
    {
      id: makeId(),
      businessId: biz1Id,
      itemType: 'service',
      sku: 'SRV-CAL-01',
      name: 'On-Site Equipment Calibration',
      description: 'Full inspection, alignment, and calibration certification per visit.',
      categoryId: catServicesId,
      unitId: unitHrId,
      defaultPrice: '6500.0000',
      defaultCost: '2500.0000',
      defaultTaxRateId: taxGstId,
      defaultTaxRateIds: [taxGstId],
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    },
    {
      id: makeId(),
      businessId: biz1Id,
      itemType: 'product',
      sku: 'SUP-CBL-25',
      name: 'Shielded Industrial Cable (25m)',
      description: 'Weather-resistant 4-core shielded power and signal cable.',
      categoryId: catHardwareId,
      unitId: unitPcsId,
      defaultPrice: '12800.0000',
      defaultCost: '9400.0000',
      defaultTaxRateId: taxGstId,
      defaultTaxRateIds: [taxGstId],
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    },
    {
      id: makeId(),
      businessId: biz2Id,
      itemType: 'service',
      sku: 'ADV-OPS-DAY',
      name: 'Operations Strategy Workshop',
      description: 'Full-day executive workflow and financial controls review.',
      categoryId: catAdvisoryId,
      unitId: unitDayId,
      defaultPrice: '2400.0000',
      defaultCost: '950.0000',
      defaultTaxRateId: taxUsId,
      defaultTaxRateIds: [taxUsId],
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    },
  ];

  const salespeople: Salesperson[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      name: 'Tariq Mahmood',
      email: 'tariq@apextrading.example',
      phone: '+92 300 5550192',
      commissionRate: '2.5000',
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    },
  ];

  const notifications: AppNotification[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      severity: 'info',
      title: 'Demo Workspace Active',
      body: 'You are viewing isolated sample data. Sign in with Supabase Auth to manage real business records.',
      readAt: null,
      createdAt: ts,
    },
  ];

  const templates: DocumentTemplate[] = [
    ...buildDefaultTemplatesForBusiness(biz1Id),
    ...buildDefaultTemplatesForBusiness(biz2Id),
  ];

  const makeSnapBiz = (biz: Business, set: BusinessSettings): BusinessSnapshot => ({
    name: biz.name,
    legalName: biz.legalName,
    email: biz.email,
    phone: biz.phone,
    website: biz.website,
    taxRegistrationNo: biz.taxRegistrationNo,
    countryCode: biz.countryCode,
    addressLine1: set.addressLine1,
    city: set.city,
    postalCode: set.postalCode,
  });

  const makeSnapParty = (party: Party): PartySnapshot => {
    const addr = party.addresses[0];
    return {
      id: party.id,
      displayName: party.displayName,
      legalName: party.legalName,
      email: party.email,
      phone: party.phone,
      taxId: party.taxId,
      paymentTermsDays: party.paymentTermsDays,
      billingAddress: addr ? [addr.line1, addr.city, addr.postalCode, addr.countryCode].filter(Boolean).join(', ') : null,
    };
  };

  const q1Inputs: SalesLineItemInput[] = [
    {
      productId: products[0].id,
      itemType: 'product',
      sku: products[0].sku,
      description: products[0].name,
      quantity: '10',
      unitId: unitPcsId,
      unitSymbol: 'pcs',
      unitPrice: '4500.0000',
      discountType: 'percent',
      discountValue: '5',
      taxRateId: taxGstId,
      taxRateName: 'General Sales Tax',
      taxType: 'exclusive',
      taxRatePercent: '18.0000',
    },
    {
      productId: products[1].id,
      itemType: 'service',
      sku: products[1].sku,
      description: products[1].name,
      quantity: '4',
      unitId: unitHrId,
      unitSymbol: 'hr',
      unitPrice: '6500.0000',
      discountType: 'none',
      discountValue: '0',
      taxRateId: taxGstId,
      taxRateName: 'General Sales Tax',
      taxType: 'exclusive',
      taxRatePercent: '18.0000',
    },
  ];
  const q1Calc = calculateDocumentTotals({
    items: q1Inputs,
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1',
    roundingMode: 'half_up',
  });

  const q2Inputs: SalesLineItemInput[] = [
    {
      productId: products[2].id,
      itemType: 'product',
      sku: products[2].sku,
      description: products[2].name,
      quantity: '3',
      unitId: unitPcsId,
      unitSymbol: 'pcs',
      unitPrice: '12800.0000',
      discountType: 'none',
      discountValue: '0',
      taxRateId: taxGstId,
      taxRateName: 'General Sales Tax',
      taxType: 'exclusive',
      taxRatePercent: '18.0000',
    },
  ];
  const q2Calc = calculateDocumentTotals({
    items: q2Inputs,
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1',
    roundingMode: 'half_up',
  });

  const inv1Inputs: SalesLineItemInput[] = [
    {
      productId: products[0].id,
      itemType: 'product',
      sku: products[0].sku,
      description: products[0].name,
      quantity: '8',
      unitId: unitPcsId,
      unitSymbol: 'pcs',
      unitPrice: '4500.0000',
      discountType: 'none',
      discountValue: '0',
      taxRateId: taxGstId,
      taxRateName: 'General Sales Tax',
      taxType: 'exclusive',
      taxRatePercent: '18.0000',
    },
  ];
  const inv1Calc = calculateDocumentTotals({
    items: inv1Inputs,
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1',
    roundingMode: 'half_up',
  });

  const inv2Inputs: SalesLineItemInput[] = [
    {
      productId: products[3].id,
      itemType: 'service',
      sku: products[3].sku,
      description: products[3].name,
      quantity: '2',
      unitId: unitDayId,
      unitSymbol: 'day',
      unitPrice: '2400.0000',
      discountType: 'none',
      discountValue: '0',
      taxRateId: taxUsId,
      taxRateName: 'Standard Service Tax',
      taxType: 'exclusive',
      taxRatePercent: '0.0000',
    },
  ];
  const inv2Calc = calculateDocumentTotals({
    items: inv2Inputs,
    transactionCurrency: 'USD',
    baseCurrency: 'USD',
    exchangeRate: '1',
    roundingMode: 'half_even',
  });

  const quotations: Quotation[] = [
    {
      id: '33333333-3333-4333-8333-333333333301',
      businessId: biz1Id,
      documentNumber: 'QT-2026-0001',
      status: 'sent',
      partyId: party1Id,
      recipientSnapshot: null,
      salespersonId: salespeople[0].id,
      templateId: templates.find((t) => t.businessId === biz1Id && t.documentType === 'quotation')?.id ?? null,
      issueDate: '2026-12-02',
      expiryDate: '2026-12-17',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      subtotal: q1Calc.subtotal,
      discountTotal: q1Calc.discountTotal,
      taxableAmount: q1Calc.taxableAmount,
      additionalTaxTotal: q1Calc.additionalTaxTotal,
      grossTotal: q1Calc.grossTotal,
      withholdingTotal: q1Calc.withholdingTotal,
      taxTotal: q1Calc.taxTotal,
      grandTotal: q1Calc.grandTotal,
      baseGrandTotal: q1Calc.baseGrandTotal,
      notes: 'Includes site alignment and calibration kit.',
      terms: settings[0].defaultQuotationTerms,
      businessSnapshot: makeSnapBiz(businesses[0], settings[0]),
      partySnapshot: makeSnapParty(parties[0]),
      convertedInvoiceId: null,
      lockedAt: '2026-12-02T10:30:00.000Z',
      cancelledAt: null,
      cancelReason: null,
      createdAt: ts,
      updatedAt: '2026-12-02T10:30:00.000Z',
      items: buildSalesLineItemsFromInputs(biz1Id, q1Calc, makeId),
      taxLines: q1Calc.taxLines,
    },
    {
      id: '33333333-3333-4333-8333-333333333302',
      businessId: biz1Id,
      documentNumber: null,
      status: 'draft',
      partyId: party3Id,
      recipientSnapshot: null,
      salespersonId: null,
      templateId: templates.find((t) => t.businessId === biz1Id && t.documentType === 'quotation')?.id ?? null,
      issueDate: '2026-12-10',
      expiryDate: '2026-12-25',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      subtotal: q2Calc.subtotal,
      discountTotal: q2Calc.discountTotal,
      taxableAmount: q2Calc.taxableAmount,
      additionalTaxTotal: q2Calc.additionalTaxTotal,
      grossTotal: q2Calc.grossTotal,
      withholdingTotal: q2Calc.withholdingTotal,
      taxTotal: q2Calc.taxTotal,
      grandTotal: q2Calc.grandTotal,
      baseGrandTotal: q2Calc.baseGrandTotal,
      notes: 'Draft cable supply quotation pending quantity confirmation.',
      terms: settings[0].defaultQuotationTerms,
      businessSnapshot: null,
      partySnapshot: null,
      convertedInvoiceId: null,
      lockedAt: null,
      cancelledAt: null,
      cancelReason: null,
      createdAt: '2026-12-10T09:00:00.000Z',
      updatedAt: '2026-12-10T09:00:00.000Z',
      items: buildSalesLineItemsFromInputs(biz1Id, q2Calc, makeId),
      taxLines: q2Calc.taxLines,
    },
  ];

  const invoices: Invoice[] = [
    {
      id: '44444444-4444-4444-8444-444444444401',
      businessId: biz1Id,
      documentNumber: 'INV-2026-0001',
      status: 'issued',
      partyId: party1Id,
      recipientSnapshot: null,
      salespersonId: salespeople[0].id,
      sourceQuotationId: null,
      templateId: templates.find((t) => t.businessId === biz1Id && t.documentType === 'invoice')?.id ?? null,
      issueDate: '2026-11-10',
      dueDate: '2026-12-10',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      subtotal: inv1Calc.subtotal,
      discountTotal: inv1Calc.discountTotal,
      taxableAmount: inv1Calc.taxableAmount,
      additionalTaxTotal: inv1Calc.additionalTaxTotal,
      grossTotal: inv1Calc.grossTotal,
      withholdingTotal: inv1Calc.withholdingTotal,
      taxTotal: inv1Calc.taxTotal,
      grandTotal: inv1Calc.grandTotal,
      baseGrandTotal: inv1Calc.baseGrandTotal,
      notes: 'Warehouse racking hardware batch 1.',
      terms: settings[0].defaultInvoiceTerms,
      businessSnapshot: makeSnapBiz(businesses[0], settings[0]),
      partySnapshot: makeSnapParty(parties[0]),
      lockedAt: '2026-11-10T11:00:00.000Z',
      cancelledAt: null,
      cancelReason: null,
      createdAt: '2026-11-10T11:00:00.000Z',
      updatedAt: '2026-11-10T11:00:00.000Z',
      items: buildSalesLineItemsFromInputs(biz1Id, inv1Calc, makeId),
      taxLines: inv1Calc.taxLines,
    },
    {
      id: '44444444-4444-4444-8444-444444444402',
      businessId: biz2Id,
      documentNumber: 'INV-2026-0001',
      status: 'issued',
      partyId: party4Id,
      recipientSnapshot: null,
      salespersonId: null,
      sourceQuotationId: null,
      templateId: templates.find((t) => t.businessId === biz2Id && t.documentType === 'invoice')?.id ?? null,
      issueDate: '2026-12-08',
      dueDate: '2026-12-23',
      transactionCurrency: 'USD',
      baseCurrency: 'USD',
      exchangeRate: '1.00000000',
      subtotal: inv2Calc.subtotal,
      discountTotal: inv2Calc.discountTotal,
      taxableAmount: inv2Calc.taxableAmount,
      additionalTaxTotal: inv2Calc.additionalTaxTotal,
      grossTotal: inv2Calc.grossTotal,
      withholdingTotal: inv2Calc.withholdingTotal,
      taxTotal: inv2Calc.taxTotal,
      grandTotal: inv2Calc.grandTotal,
      baseGrandTotal: inv2Calc.baseGrandTotal,
      notes: 'Q4 Financial Controls Workshop.',
      terms: settings[1].defaultInvoiceTerms,
      businessSnapshot: makeSnapBiz(businesses[1], settings[1]),
      partySnapshot: makeSnapParty(parties[3]),
      lockedAt: '2026-12-08T14:00:00.000Z',
      cancelledAt: null,
      cancelReason: null,
      createdAt: '2026-12-08T14:00:00.000Z',
      updatedAt: '2026-12-08T14:00:00.000Z',
      items: buildSalesLineItemsFromInputs(biz2Id, inv2Calc, makeId),
      taxLines: inv2Calc.taxLines,
    },
  ];

  const inv3Inputs: SalesLineItemInput[] = [
    {
      productId: products[1].id,
      itemType: 'service',
      sku: products[1].sku,
      description: products[1].name,
      quantity: '10',
      unitId: unitHrId,
      unitSymbol: 'hr',
      unitPrice: '6500.0000',
      discountType: 'none',
      discountValue: '0',
      taxRateId: taxGstId,
      taxRateName: 'General Sales Tax',
      taxType: 'exclusive',
      taxRatePercent: '18.0000',
    },
  ];
  const inv3Calc = calculateDocumentTotals({
    items: inv3Inputs,
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1',
    roundingMode: 'half_up',
  });
  invoices.push({
    id: '44444444-4444-4444-8444-444444444403',
    businessId: biz1Id,
    documentNumber: 'INV-2026-0002',
    status: 'issued',
    partyId: party1Id,
    recipientSnapshot: null,
    salespersonId: salespeople[0].id,
    sourceQuotationId: null,
    templateId: templates.find((t) => t.businessId === biz1Id && t.documentType === 'invoice')?.id ?? null,
    issueDate: '2026-12-04',
    dueDate: '2026-12-24',
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1.00000000',
    subtotal: inv3Calc.subtotal,
    discountTotal: inv3Calc.discountTotal,
    taxableAmount: inv3Calc.taxableAmount,
    additionalTaxTotal: inv3Calc.additionalTaxTotal,
    grossTotal: inv3Calc.grossTotal,
    withholdingTotal: inv3Calc.withholdingTotal,
    taxTotal: inv3Calc.taxTotal,
    grandTotal: inv3Calc.grandTotal,
    baseGrandTotal: inv3Calc.baseGrandTotal,
    notes: 'Warehouse racking installation & safety commissioning.',
    terms: settings[0].defaultInvoiceTerms,
    businessSnapshot: makeSnapBiz(businesses[0], settings[0]),
    partySnapshot: makeSnapParty(parties[0]),
    lockedAt: '2026-12-04T12:00:00.000Z',
    cancelledAt: null,
    cancelReason: null,
    createdAt: '2026-12-04T12:00:00.000Z',
    updatedAt: '2026-12-04T12:00:00.000Z',
    items: buildSalesLineItemsFromInputs(biz1Id, inv3Calc, makeId),
    taxLines: inv3Calc.taxLines,
  });

  // Seed multi-tax + withholding invoice (INV-2026-0003: 64,000 + 18% GST - 5.5% WHT = 72,000.00 paid in full)
  const inv4Inputs: SalesLineItemInput[] = [
    {
      productId: products[2].id,
      itemType: 'product',
      sku: products[2].sku,
      description: products[2].name,
      quantity: '5',
      unitId: unitPcsId,
      unitSymbol: 'pcs',
      unitPrice: '12800.0000',
      discountType: 'none',
      discountValue: '0',
      taxRateId: taxGstId,
      taxRateName: 'General Sales Tax + WHT',
      taxType: 'exclusive',
      taxRatePercent: '18.0000',
      taxes: [
        {
          taxRateId: taxGstId,
          taxName: 'General Sales Tax',
          taxCode: 'GST-18',
          taxCategory: 'vat_gst',
          taxType: 'exclusive',
          taxableBase: 'line_net',
          ratePercent: '18.0000',
          calculationOrder: 10,
          precedingTaxIds: [],
          isCompound: false,
          isWithholding: false,
        },
        {
          taxRateId: taxWhtId,
          taxName: 'Withholding Tax 5.5%',
          taxCode: 'WHT-55',
          taxCategory: 'withholding',
          taxType: 'withholding',
          taxableBase: 'line_net',
          ratePercent: '5.5000',
          calculationOrder: 30,
          precedingTaxIds: [],
          isCompound: false,
          isWithholding: true,
        },
      ],
    },
  ];
  const inv4Calc = calculateDocumentTotals({
    items: inv4Inputs,
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1',
    roundingMode: 'half_up',
  });
  invoices.push({
    id: '44444444-4444-4444-8444-444444444404',
    businessId: biz1Id,
    documentNumber: 'INV-2026-0003',
    status: 'issued',
    partyId: party3Id,
    recipientSnapshot: null,
    salespersonId: salespeople[0].id,
    sourceQuotationId: null,
    templateId: templates.find((t) => t.businessId === biz1Id && t.documentType === 'invoice')?.id ?? null,
    issueDate: '2026-12-09',
    dueDate: '2026-12-29',
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1.00000000',
    subtotal: inv4Calc.subtotal,
    discountTotal: inv4Calc.discountTotal,
    taxableAmount: inv4Calc.taxableAmount,
    additionalTaxTotal: inv4Calc.additionalTaxTotal,
    grossTotal: inv4Calc.grossTotal,
    withholdingTotal: inv4Calc.withholdingTotal,
    taxTotal: inv4Calc.taxTotal,
    grandTotal: inv4Calc.grandTotal,
    baseGrandTotal: inv4Calc.baseGrandTotal,
    notes: 'Multi-tax & withholding supply order settled in full.',
    terms: settings[0].defaultInvoiceTerms,
    businessSnapshot: makeSnapBiz(businesses[0], settings[0]),
    partySnapshot: makeSnapParty(parties[2]),
    lockedAt: '2026-12-09T11:00:00.000Z',
    cancelledAt: null,
    cancelReason: null,
    createdAt: '2026-12-09T11:00:00.000Z',
    updatedAt: '2026-12-09T11:00:00.000Z',
    items: buildSalesLineItemsFromInputs(biz1Id, inv4Calc, makeId),
    taxLines: inv4Calc.taxLines,
  });

  const expCatOfficeId = makeId();
  const expCatLogisticsId = makeId();
  const expCatOpsUsId = makeId();

  const expenseCategories: ExpenseCategory[] = [
    { id: expCatOfficeId, businessId: biz1Id, name: 'Office & Utilities', description: 'Electricity, internet, and workspace supplies.', isActive: true },
    { id: expCatLogisticsId, businessId: biz1Id, name: 'Freight & Dispatch', description: 'Local courier and goods transport fees.', isActive: true },
    { id: expCatOpsUsId, businessId: biz2Id, name: 'Software & Cloud Subscriptions', description: 'Business tools and SaaS subscriptions.', isActive: true },
  ];

  // Seed partial payment (PAY-2026-0001) + completed payment (PAY-2026-0002 -> INV-2026-0003 paid)
  const payments: CustomerPayment[] = [
    {
      id: '55555555-5555-4555-8555-555555555501',
      businessId: biz1Id,
      documentNumber: 'PAY-2026-0001',
      partyId: party1Id,
      paymentDate: '2026-11-25',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      amount: '20000.00',
      baseAmount: '20000.00',
      paymentMethod: 'bank_transfer',
      referenceNo: 'FT-882910',
      notes: 'Advance deposit against INV-2026-0001',
      status: 'recorded',
      createdAt: '2026-11-25T10:00:00.000Z',
      updatedAt: '2026-11-25T10:00:00.000Z',
      allocations: [
        {
          id: '55555555-5555-4555-8555-555555555601',
          businessId: biz1Id,
          paymentId: '55555555-5555-4555-8555-555555555501',
          invoiceId: invoices[0].id,
          allocatedAmount: '20000.00',
          createdAt: '2026-11-25T10:00:00.000Z',
        },
      ],
    },
    {
      id: '55555555-5555-4555-8555-555555555502',
      businessId: biz1Id,
      documentNumber: 'PAY-2026-0002',
      partyId: party3Id,
      paymentDate: '2026-12-11',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      amount: inv4Calc.grandTotal,
      baseAmount: inv4Calc.baseGrandTotal,
      paymentMethod: 'bank_transfer',
      referenceNo: 'FT-904118',
      notes: 'Full settlement of INV-2026-0003 after withholding deduction',
      status: 'recorded',
      createdAt: '2026-12-11T10:15:00.000Z',
      updatedAt: '2026-12-11T10:15:00.000Z',
      allocations: [
        {
          id: '55555555-5555-4555-8555-555555555602',
          businessId: biz1Id,
          paymentId: '55555555-5555-4555-8555-555555555502',
          invoiceId: invoices[3].id,
          allocatedAmount: inv4Calc.grandTotal,
          createdAt: '2026-12-11T10:15:00.000Z',
        },
      ],
    },
  ];

  const pb1Inputs: PurchaseBillLineItemInput[] = [
    {
      productId: products[0].id,
      itemType: 'product',
      sku: products[0].sku,
      description: products[0].name,
      quantity: '15',
      unitId: unitPcsId,
      unitSymbol: 'pcs',
      unitCost: '3100.0000',
      discountType: 'none',
      discountValue: '0',
      taxRateId: taxGstId,
      taxRateName: 'General Sales Tax',
      taxType: 'exclusive',
      taxRatePercent: '18.0000',
    },
  ];
  const pb1Calc = calculatePurchaseBillTotals({
    items: pb1Inputs,
    transactionCurrency: 'PKR',
    baseCurrency: 'PKR',
    exchangeRate: '1',
    roundingMode: 'half_up',
  });

  const purchaseBills: PurchaseBill[] = [
    {
      id: '66666666-6666-4666-8666-666666666601',
      businessId: biz1Id,
      documentNumber: 'BILL-2026-0001',
      vendorBillNumber: 'MSF-4091',
      status: 'issued',
      partyId: party2Id,
      issueDate: '2026-12-03',
      dueDate: '2026-12-18',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      subtotal: pb1Calc.subtotal,
      discountTotal: pb1Calc.discountTotal,
      taxableAmount: pb1Calc.taxableAmount,
      additionalTaxTotal: pb1Calc.additionalTaxTotal,
      grossTotal: pb1Calc.grossTotal,
      withholdingTotal: pb1Calc.withholdingTotal,
      taxTotal: pb1Calc.taxTotal,
      grandTotal: pb1Calc.grandTotal,
      baseGrandTotal: pb1Calc.baseGrandTotal,
      notes: 'Stock replenishment for galvanized brackets.',
      terms: 'Net 15 days from delivery.',
      businessSnapshot: makeSnapBiz(businesses[0], settings[0]),
      partySnapshot: makeSnapParty(parties[1]),
      lockedAt: '2026-12-03T12:00:00.000Z',
      cancelledAt: null,
      cancelReason: null,
      createdAt: '2026-12-03T12:00:00.000Z',
      updatedAt: '2026-12-03T12:00:00.000Z',
      items: buildPurchaseBillLineItemsFromInputs(biz1Id, pb1Calc, makeId),
      taxLines: pb1Calc.taxLines,
    },
  ];

  const vendorPayments: VendorPayment[] = [
    {
      id: '77777777-7777-4777-8777-777777777701',
      businessId: biz1Id,
      documentNumber: 'VPAY-2026-0001',
      partyId: party2Id,
      paymentDate: '2026-12-06',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      amount: '25000.00',
      baseAmount: '25000.00',
      paymentMethod: 'bank_transfer',
      referenceNo: 'IBFT-993012',
      notes: 'Partial settlement of MSF-4091',
      status: 'recorded',
      createdAt: '2026-12-06T15:00:00.000Z',
      updatedAt: '2026-12-06T15:00:00.000Z',
      allocations: [
        {
          id: '77777777-7777-4777-8777-777777777801',
          businessId: biz1Id,
          vendorPaymentId: '77777777-7777-4777-8777-777777777701',
          purchaseBillId: purchaseBills[0].id,
          allocatedAmount: '25000.00',
          createdAt: '2026-12-06T15:00:00.000Z',
        },
      ],
    },
  ];

  const expenses: Expense[] = [
    {
      id: '88888888-8888-4888-8888-888888888801',
      businessId: biz1Id,
      documentNumber: 'EXP-2026-0001',
      categoryId: expCatLogisticsId,
      partyId: null,
      expenseDate: '2026-12-05',
      paymentMethod: 'cash',
      referenceNo: 'PETTY-104',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      subtotal: '4200.00',
      taxRateId: null,
      taxRateName: null,
      taxAmount: '0.00',
      totalAmount: '4200.00',
      baseTotalAmount: '4200.00',
      description: 'Local van dispatch for Lahore warehouse order',
      receiptFileName: null,
      receiptStoragePath: null,
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: '2026-12-05T14:00:00.000Z',
      updatedAt: '2026-12-05T14:00:00.000Z',
    },
    {
      id: '88888888-8888-4888-8888-888888888802',
      businessId: biz2Id,
      documentNumber: 'EXP-2026-0001',
      categoryId: expCatOpsUsId,
      partyId: null,
      expenseDate: '2026-12-04',
      paymentMethod: 'card',
      referenceNo: 'CARD-4491',
      transactionCurrency: 'USD',
      baseCurrency: 'USD',
      exchangeRate: '1.00000000',
      subtotal: '190.00',
      taxRateId: null,
      taxRateName: null,
      taxAmount: '0.00',
      totalAmount: '190.00',
      baseTotalAmount: '190.00',
      description: 'Cloud accounting and document storage subscription',
      receiptFileName: null,
      receiptStoragePath: null,
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: '2026-12-04T10:00:00.000Z',
      updatedAt: '2026-12-04T10:00:00.000Z',
    },
  ];

  // Seed Stage 4 Project (Biz 1) linking multiple invoices, categorized costs, and dispatch expense
  const projects: Project[] = [
    {
      id: '99999999-9999-4999-8999-999999999901',
      businessId: biz1Id,
      projectCode: 'PRJ-0001',
      name: 'Lahore Warehouse Racking & Commissioning',
      description: 'Supply, carriage, and on-site installation of heavy-duty warehouse racking bays.',
      partyId: party1Id,
      recipientSnapshot: null,
      status: 'active',
      startDate: '2026-11-05',
      targetEndDate: '2026-12-28',
      actualEndDate: null,
      currency: 'PKR',
      exchangeRate: '1.00000000',
      contractValue: '119180.00',
      contractDate: '2026-11-05',
      estimatedRevenue: '110000.00',
      estimatedCost: '68000.00',
      notes: 'Two milestone invoices: hardware supply + installation sign-off.',
      createdAt: '2026-11-05T09:00:00.000Z',
      updatedAt: '2026-12-05T14:00:00.000Z',
      deletedAt: null,
    },
  ];

  const projectInvoices: ProjectInvoiceLink[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      projectId: projects[0].id,
      invoiceId: invoices[0].id,
      notes: 'Milestone 1: Hardware supply',
      createdAt: '2026-11-10T11:15:00.000Z',
    },
    {
      id: makeId(),
      businessId: biz1Id,
      projectId: projects[0].id,
      invoiceId: invoices[2].id,
      notes: 'Milestone 2: On-site installation & commissioning',
      createdAt: '2026-12-04T12:15:00.000Z',
    },
  ];

  const projectMilestones: ProjectMilestone[] = [
    {
      id: '88888888-8888-4888-8888-888888888101',
      businessId: biz1Id,
      projectId: projects[0].id,
      name: 'Hardware Supply & Delivery',
      description: 'Supply of racking brackets, uprights, and site anchor hardware.',
      amountType: 'fixed',
      percentageValue: null,
      fixedAmount: '42480.00',
      plannedAmount: '42480.00',
      expectedInvoiceDate: '2026-11-10',
      expectedPaymentDate: '2026-12-10',
      displayOrder: 0,
      notes: 'Matched to hardware supply invoice INV-2026-0001.',
      createdAt: '2026-11-05T09:05:00.000Z',
      updatedAt: '2026-11-05T09:05:00.000Z',
    },
    {
      id: '88888888-8888-4888-8888-888888888102',
      businessId: biz1Id,
      projectId: projects[0].id,
      name: 'Installation & Commissioning',
      description: 'On-site racking erection, safety inspection, and final sign-off.',
      amountType: 'fixed',
      percentageValue: null,
      fixedAmount: '76700.00',
      plannedAmount: '76700.00',
      expectedInvoiceDate: '2026-12-04',
      expectedPaymentDate: '2026-12-24',
      displayOrder: 1,
      notes: 'Matched to commissioning invoice INV-2026-0002.',
      createdAt: '2026-11-05T09:10:00.000Z',
      updatedAt: '2026-11-05T09:10:00.000Z',
    },
  ];

  const projectMilestoneInvoices: ProjectMilestoneInvoiceLink[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      projectId: projects[0].id,
      milestoneId: projectMilestones[0].id,
      invoiceId: invoices[0].id,
      allocatedAmount: invoices[0].grandTotal,
      notes: 'Full allocation to Hardware Supply milestone',
      createdAt: '2026-11-10T11:15:00.000Z',
    },
    {
      id: makeId(),
      businessId: biz1Id,
      projectId: projects[0].id,
      milestoneId: projectMilestones[1].id,
      invoiceId: invoices[2].id,
      allocatedAmount: invoices[2].grandTotal,
      notes: 'Full allocation to Installation & Commissioning milestone',
      createdAt: '2026-12-04T12:15:00.000Z',
    },
  ];

  const projectCosts: ProjectCost[] = [
    {
      id: '99999999-9999-4999-8999-999999999101',
      businessId: biz1Id,
      projectId: projects[0].id,
      costCategory: 'materials',
      costDate: '2026-11-08',
      description: 'Galvanized brackets & anchor fasteners lot',
      partyId: party2Id,
      purchaseBillId: purchaseBills[0].id,
      referenceNo: 'MSF-4091',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      amount: '24800.00',
      baseAmount: '24800.00',
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: '2026-11-08T10:00:00.000Z',
      updatedAt: '2026-11-08T10:00:00.000Z',
    },
    {
      id: '99999999-9999-4999-8999-999999999102',
      businessId: biz1Id,
      projectId: projects[0].id,
      costCategory: 'carriage',
      costDate: '2026-11-09',
      description: 'Inter-city flatbed haulage to Lahore site',
      partyId: null,
      purchaseBillId: null,
      referenceNo: 'FR-209',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      amount: '7500.00',
      baseAmount: '7500.00',
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: '2026-11-09T16:00:00.000Z',
      updatedAt: '2026-11-09T16:00:00.000Z',
    },
    {
      id: '99999999-9999-4999-8999-999999999103',
      businessId: biz1Id,
      projectId: projects[0].id,
      costCategory: 'installation',
      costDate: '2026-12-03',
      description: 'Laser leveling & torque certification crew',
      partyId: null,
      purchaseBillId: null,
      referenceNo: 'CREW-18',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      amount: '14000.00',
      baseAmount: '14000.00',
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: '2026-12-03T18:00:00.000Z',
      updatedAt: '2026-12-03T18:00:00.000Z',
    },
    {
      id: '99999999-9999-4999-8999-999999999104',
      businessId: biz1Id,
      projectId: projects[0].id,
      costCategory: 'labour',
      costDate: '2026-12-04',
      description: 'On-site technician rigging hours',
      partyId: null,
      purchaseBillId: null,
      referenceNo: 'LAB-42',
      transactionCurrency: 'PKR',
      baseCurrency: 'PKR',
      exchangeRate: '1.00000000',
      amount: '9500.00',
      baseAmount: '9500.00',
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: '2026-12-04T17:00:00.000Z',
      updatedAt: '2026-12-04T17:00:00.000Z',
    },
  ];

  const projectExpenses: ProjectExpenseLink[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      projectId: projects[0].id,
      expenseId: expenses[0].id,
      notes: 'Last-mile van dispatch',
      createdAt: '2026-12-05T14:30:00.000Z',
    },
  ];

  const projectDocuments: ProjectDocumentRecord[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      projectId: projects[0].id,
      title: 'Signed Warehouse Layout & BOQ',
      documentType: 'boq',
      fileName: 'lahore-racking-boq-v2.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 184320,
      storagePath: null,
      notes: 'Customer-approved bay dimensions',
      createdAt: '2026-11-05T09:30:00.000Z',
    },
  ];

  // Advance sequences past seeded issued numbers
  sequences.forEach((seq) => {
    if (seq.businessId === biz1Id) {
      if (seq.documentType === 'invoice') {
        seq.nextNumber = 4;
        seq.lastResetPeriod = '2026';
      } else if (seq.documentType === 'payment') {
        seq.nextNumber = 3;
        seq.lastResetPeriod = '2026';
      } else if (seq.documentType === 'project') {
        seq.nextNumber = 2;
      } else if (
        (['quotation', 'purchase_bill', 'vendor_payment', 'expense'] as DocumentType[]).includes(
          seq.documentType,
        )
      ) {
        seq.nextNumber = 2;
        seq.lastResetPeriod = '2026';
      }
    }
    if (seq.businessId === biz2Id && (seq.documentType === 'invoice' || seq.documentType === 'expense')) {
      seq.nextNumber = 2;
      seq.lastResetPeriod = '2026';
    }
  });

  const auditLogs: AuditLogEntry[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      actorLabel: 'Demo Seed',
      action: 'record_customer_payment',
      entityType: 'payments',
      entityId: payments[1].id,
      summary: `Recorded full payment ${payments[1].documentNumber} (PKR ${payments[1].amount}) for ${invoices[3].documentNumber}`,
      createdAt: '2026-12-11T10:15:00.000Z',
    },
    {
      id: makeId(),
      businessId: biz1Id,
      actorLabel: 'Demo Seed',
      action: 'issue_invoice',
      entityType: 'invoices',
      entityId: invoices[3].id,
      summary: `Issued multi-tax & withholding invoice ${invoices[3].documentNumber} (${invoices[3].transactionCurrency} ${invoices[3].grandTotal})`,
      createdAt: '2026-12-09T11:00:00.000Z',
    },
    {
      id: makeId(),
      businessId: biz1Id,
      actorLabel: 'Demo Seed',
      action: 'record_vendor_payment',
      entityType: 'vendor_payments',
      entityId: vendorPayments[0].id,
      summary: `Recorded vendor payment ${vendorPayments[0].documentNumber} (PKR ${vendorPayments[0].amount})`,
      createdAt: '2026-12-06T15:00:00.000Z',
    },
    {
      id: makeId(),
      businessId: biz1Id,
      actorLabel: 'Demo Seed',
      action: 'record_customer_payment',
      entityType: 'payments',
      entityId: payments[0].id,
      summary: `Recorded payment ${payments[0].documentNumber} (PKR ${payments[0].amount})`,
      createdAt: '2026-11-25T10:00:00.000Z',
    },
    {
      id: makeId(),
      businessId: biz1Id,
      actorLabel: 'Demo Seed',
      action: 'issue_quotation',
      entityType: 'quotations',
      entityId: quotations[0].id,
      summary: `Issued quotation ${quotations[0].documentNumber} (${quotations[0].transactionCurrency} ${quotations[0].grandTotal})`,
      createdAt: '2026-12-02T10:30:00.000Z',
    },
    {
      id: makeId(),
      businessId: biz1Id,
      actorLabel: 'Demo Seed',
      action: 'issue_invoice',
      entityType: 'invoices',
      entityId: invoices[0].id,
      summary: `Issued invoice ${invoices[0].documentNumber} (${invoices[0].transactionCurrency} ${invoices[0].grandTotal})`,
      createdAt: '2026-11-10T11:00:00.000Z',
    },
    {
      id: makeId(),
      businessId: biz1Id,
      actorLabel: 'Demo Seed',
      action: 'initialize_demo_workspace',
      entityType: 'businesses',
      entityId: biz1Id,
      summary: 'Initialized isolated sample business Apex Trading & Supply Co. (PKR)',
      createdAt: ts,
    },
  ];

  const memberships: BusinessMemberRecord[] = [
    {
      id: makeId(),
      businessId: biz1Id,
      userId: 'demo-owner-user',
      displayName: 'Demo Owner',
      email: 'owner@apextrading.example',
      roleKey: 'owner',
      status: 'active',
      joinedAt: ts,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: makeId(),
      businessId: biz1Id,
      userId: 'demo-accountant-user',
      displayName: 'Ayesha Siddiqui',
      email: 'accounts@apextrading.example',
      roleKey: 'accountant',
      status: 'active',
      joinedAt: ts,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: makeId(),
      businessId: biz2Id,
      userId: 'demo-owner-user',
      displayName: 'Demo Owner',
      email: 'owner@harborlight.example',
      roleKey: 'owner',
      status: 'active',
      joinedAt: ts,
      createdAt: ts,
      updatedAt: ts,
    },
  ];

  const rolePermissions: RolePermissionRule[] = [
    ...buildDefaultRolePermissions(biz1Id),
    ...buildDefaultRolePermissions(biz2Id),
  ];

  return {
    businesses,
    settings,
    modules,
    taxRates,
    sequences,
    assets: [],
    templates,
    categories,
    expenseCategories,
    units,
    parties,
    products,
    salespeople,
    quotations,
    invoices,
    documentFiles: [],
    payments,
    paymentRefunds: [],
    creditNotes: [],
    purchaseBills,
    vendorPayments,
    vendorPaymentRefunds: [],
    expenses,
    dailyExpenseRegisters: [],
    projects,
    projectInvoices,
    projectMilestones,
    projectMilestoneInvoices,
    projectCosts,
    projectExpenses,
    projectDocuments,
    savedFilters: [],
    notifications,
    auditLogs,
    memberships,
    invitations: [],
    rolePermissions,
    demoActorRoleByBusiness: {
      [biz1Id]: 'owner',
      [biz2Id]: 'owner',
    },
    customerOrderAdjustments: [],
    warehouses: [],
    inventoryMovements: [],
    stockDispatches: [],
    vendorReturns: [],
    cashBankAccounts: [],
    cashBankMovements: [],
    bankReconciliations: [],
  };
}

let activeDemoState: DemoDatabaseState | null = null;
let storageHealth: DemoStorageHealth = {
  backend: typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && Boolean(globalThis.indexedDB) ? 'indexeddb' : 'memory',
  status: 'ok',
  migratedFromLocalStorage: false,
  pendingIdbSync: false,
  corruptionError: null,
  corruptedRawPayload: null,
  lastWriteError: null,
  idbUpdatedAt: null,
  fallbackUpdatedAt: null,
};
const healthListeners = new Set<(health: DemoStorageHealth) => void>();
function notifyStorageHealth(): void {
  const snapshot: DemoStorageHealth = { ...storageHealth };
  healthListeners.forEach((cb) => cb(snapshot));
}
let pendingWriteChain: Promise<void> = Promise.resolve();
let writeFlushScheduled = false;
let pendingFlushSnapshot: { state: DemoDatabaseState; updatedAt: string } | null = null;
let initPromise: Promise<DemoStorageHealth> | null = null;

export function hydrateStageDefaults(raw: DemoDatabaseState): DemoDatabaseState {
  if (!Array.isArray(raw.modules)) {
    raw.modules = [];
  }
  // Safe, idempotent compatibility fix for existing Demo workspaces:
  // 1. If a business is missing the 'projects' or 'salespeople' module entry entirely, insert it enabled once.
  // 2. If a business has an untouched old-default entry created while defaultEnabled was false
  //    (isEnabled: false, enabledAt: null, disabledAt: null) AND there is no 'toggle_module' audit record
  //    disabling that module for that business, upgrade it to enabled once (respecting dependencies).
  // 3. NEVER override genuine user opt-outs (disabledAt set, enabledAt previously set, or
  //    toggle_module audit log present) and NEVER touch other optional modules (e.g., employee_rbac).
  const auditLogs = Array.isArray(raw.auditLogs) ? raw.auditLogs : [];
  const demoUpgradeTargets: Array<{ moduleKey: ModuleKey; auditPattern: RegExp; dependsOn: ModuleKey[] }> = [
    { moduleKey: 'projects', auditPattern: /\bprojects\b/i, dependsOn: [] },
    { moduleKey: 'salespeople', auditPattern: /\bsalespeople\b/i, dependsOn: ['sales_invoices'] },
    { moduleKey: 'returns_warehouse', auditPattern: /\breturns[_\s&]+warehouse\b/i, dependsOn: [] },
    { moduleKey: 'cash_bank', auditPattern: /\bcash[_\s&]+bank\b/i, dependsOn: [] },
  ];
  for (const biz of raw.businesses ?? []) {
    for (const target of demoUpgradeTargets) {
      const depsSatisfied = target.dependsOn.every((depKey) => {
        const depMod = raw.modules.find((m) => m.businessId === biz.id && m.moduleKey === depKey);
        return depMod ? depMod.isEnabled : true;
      });
      if (!depsSatisfied) continue;

      const existingMod = raw.modules.find(
        (m) => m.businessId === biz.id && m.moduleKey === target.moduleKey,
      );
      if (!existingMod) {
        raw.modules.push({
          id: makeId(),
          businessId: biz.id,
          moduleKey: target.moduleKey,
          isEnabled: true,
          enabledAt: biz.createdAt || nowIso(),
          disabledAt: null,
        });
        continue;
      }
      if (existingMod.isEnabled) {
        continue;
      }
      const hasToggleAudit = auditLogs.some(
        (entry) =>
          entry.businessId === biz.id &&
          entry.action === 'toggle_module' &&
          (entry.entityId === existingMod.id ||
            (typeof entry.summary === 'string' && target.auditPattern.test(entry.summary))),
      );
      const isUntouchedOldDefault =
        !existingMod.enabledAt && !existingMod.disabledAt && !hasToggleAudit;
      if (isUntouchedOldDefault) {
        existingMod.isEnabled = true;
        existingMod.enabledAt = biz.createdAt || nowIso();
        existingMod.disabledAt = null;
      }
    }
  }
  if (!Array.isArray(raw.templates)) {
    raw.templates = [];
  }
  for (const biz of raw.businesses) {
    const hasQ = raw.templates.some((t) => t.businessId === biz.id && t.documentType === 'quotation');
    const hasI = raw.templates.some((t) => t.businessId === biz.id && t.documentType === 'invoice');
    if (!hasQ || !hasI) {
      const defaults = buildDefaultTemplatesForBusiness(biz.id);
      if (!hasQ) raw.templates.push(defaults[0]);
      if (!hasI) raw.templates.push(defaults[1]);
    }
  }
  raw.templates = raw.templates.map((t) => {
    const docType = t.documentType === 'invoice' ? 'invoice' : 'quotation';
    if (
      t.showSignature === undefined ||
      !t.headerConfig ||
      t.headerConfig.showCountry === undefined ||
      !t.footerConfig ||
      typeof t.marginTopMm !== 'number' ||
      !t.stampPlacement ||
      !t.signaturePlacement
    ) {
      return {
        ...t,
        showSignature: Boolean(t.showSignature ?? false),
        headerConfig: {
          ...defaultHeaderConfig(),
          ...(t.headerConfig ?? {}),
          showCountry: t.headerConfig?.showCountry !== false,
        },
        footerConfig: { ...defaultFooterConfig(docType), ...(t.footerConfig ?? {}) },
        marginTopMm: typeof t.marginTopMm === 'number' ? t.marginTopMm : 15,
        marginRightMm: typeof t.marginRightMm === 'number' ? t.marginRightMm : 15,
        marginBottomMm: typeof t.marginBottomMm === 'number' ? t.marginBottomMm : 15,
        marginLeftMm: typeof t.marginLeftMm === 'number' ? t.marginLeftMm : 15,
        stampPlacement: t.stampPlacement ?? 'totals_left',
        signaturePlacement: t.signaturePlacement ?? 'totals_right',
      };
    }
    return t;
  });

  if (Array.isArray(raw.taxRates)) {
    raw.taxRates = raw.taxRates.map((t, idx) => {
      const isWht = Boolean(t.isWithholding ?? t.taxType === 'withholding');
      const inferredCategory: TaxCategory =
        t.taxCategory ??
        (isWht
          ? 'withholding'
          : Number(t.ratePercent || 0) === 0 && t.code.toUpperCase().includes('EXEMPT')
            ? 'exempt'
            : 'standard');
      const inferredBase: TaxableBase =
        t.taxableBase ?? (t.isCompound ? 'gross_with_preceding' : 'line_net');
      return {
        ...t,
        taxCategory: inferredCategory,
        taxableBase: inferredBase,
        calculationOrder: typeof t.calculationOrder === 'number' ? t.calculationOrder : (idx + 1) * 10,
        precedingTaxIds: Array.isArray(t.precedingTaxIds) ? t.precedingTaxIds : [],
        isWithholding: isWht,
      };
    });
  }

  if (Array.isArray(raw.products)) {
    raw.products = raw.products.map((p) => ({
      ...p,
      defaultTaxRateIds: Array.isArray(p.defaultTaxRateIds)
        ? p.defaultTaxRateIds
        : p.defaultTaxRateId
          ? [p.defaultTaxRateId]
          : [],
    }));
  }

  if (!Array.isArray(raw.quotations)) {
    raw.quotations = [];
  } else {
    raw.quotations = raw.quotations.map((q) => ({
      ...q,
      recipientSnapshot: q.recipientSnapshot ?? null,
      taxableAmount: q.taxableAmount ?? q.subtotal,
      additionalTaxTotal: q.additionalTaxTotal ?? (new Decimal(q.taxTotal || 0).gte(0) ? q.taxTotal : '0.00'),
      withholdingTotal: q.withholdingTotal ?? '0.00',
      grossTotal: q.grossTotal ?? q.grandTotal,
    }));
  }
  if (!Array.isArray(raw.invoices)) {
    raw.invoices = [];
  } else {
    raw.invoices = raw.invoices.map((inv) => ({
      ...inv,
      recipientSnapshot: inv.recipientSnapshot ?? null,
      taxableAmount: inv.taxableAmount ?? inv.subtotal,
      additionalTaxTotal: inv.additionalTaxTotal ?? (new Decimal(inv.taxTotal || 0).gte(0) ? inv.taxTotal : '0.00'),
      withholdingTotal: inv.withholdingTotal ?? '0.00',
      grossTotal: inv.grossTotal ?? inv.grandTotal,
    }));
  }
  if (!Array.isArray(raw.documentFiles)) raw.documentFiles = [];
  if (!Array.isArray(raw.expenseCategories)) {
    raw.expenseCategories = [];
    for (const biz of raw.businesses) {
      raw.expenseCategories.push({
        id: makeId(),
        businessId: biz.id,
        name: 'General Operating Expense',
        description: 'Everyday operating costs.',
        isActive: true,
      });
    }
  }
  if (!Array.isArray(raw.payments)) {
    raw.payments = [];
  } else {
    raw.payments = raw.payments.map((p) => ({ ...p, recipientLabel: p.recipientLabel ?? null }));
  }
  if (!Array.isArray(raw.paymentRefunds)) raw.paymentRefunds = [];
  if (!Array.isArray(raw.creditNotes)) {
    raw.creditNotes = [];
  } else {
    raw.creditNotes = raw.creditNotes.map((c) => ({ ...c, recipientLabel: c.recipientLabel ?? null }));
  }
  if (!Array.isArray(raw.purchaseBills)) {
    raw.purchaseBills = [];
  } else {
    raw.purchaseBills = raw.purchaseBills.map((pb) => ({
      ...pb,
      taxableAmount: pb.taxableAmount ?? pb.subtotal,
      additionalTaxTotal: pb.additionalTaxTotal ?? (new Decimal(pb.taxTotal || 0).gte(0) ? pb.taxTotal : '0.00'),
      withholdingTotal: pb.withholdingTotal ?? '0.00',
      grossTotal: pb.grossTotal ?? pb.grandTotal,
    }));
  }
  if (!Array.isArray(raw.vendorPayments)) raw.vendorPayments = [];
  if (!Array.isArray(raw.vendorPaymentRefunds)) raw.vendorPaymentRefunds = [];
  if (!Array.isArray(raw.expenses)) {
    raw.expenses = [];
  } else {
    raw.expenses = raw.expenses.map((e) => ({
      ...e,
      source: e.source ?? 'general',
      dailyRegisterId: e.dailyRegisterId ?? null,
      payeeName: e.payeeName ?? null,
      notes: e.notes ?? null,
    }));
  }
  if (!Array.isArray(raw.dailyExpenseRegisters)) raw.dailyExpenseRegisters = [];
  if (!Array.isArray(raw.projects)) {
    raw.projects = [];
  } else {
    raw.projects = raw.projects.map((p) => ({
      ...p,
      recipientSnapshot: p.recipientSnapshot ?? null,
      contractValue: p.contractValue !== undefined && p.contractValue !== null ? String(p.contractValue) : '0.00',
      contractDate: p.contractDate ?? null,
    }));
  }
  if (!Array.isArray(raw.projectInvoices)) raw.projectInvoices = [];
  if (!Array.isArray(raw.projectMilestones)) raw.projectMilestones = [];
  if (!Array.isArray(raw.projectMilestoneInvoices)) raw.projectMilestoneInvoices = [];
  if (!Array.isArray(raw.projectCosts)) raw.projectCosts = [];
  if (!Array.isArray(raw.projectExpenses)) raw.projectExpenses = [];
  if (!Array.isArray(raw.projectDocuments)) raw.projectDocuments = [];
  if (!Array.isArray(raw.customerOrderAdjustments)) raw.customerOrderAdjustments = [];
  if (!Array.isArray(raw.warehouses)) raw.warehouses = [];
  if (!Array.isArray(raw.inventoryMovements)) raw.inventoryMovements = [];
  if (!Array.isArray(raw.stockDispatches)) raw.stockDispatches = [];
  if (!Array.isArray(raw.vendorReturns)) raw.vendorReturns = [];
  if (!Array.isArray(raw.cashBankAccounts)) raw.cashBankAccounts = [];
  if (!Array.isArray(raw.cashBankMovements)) raw.cashBankMovements = [];
  if (!Array.isArray(raw.bankReconciliations)) raw.bankReconciliations = [];
  if (!Array.isArray(raw.sequences)) raw.sequences = [];

  for (const biz of raw.businesses ?? []) {
    const seqDefaults = buildDefaultSequencesForBusiness(biz.id);
    for (const defSeq of seqDefaults) {
      if (!raw.sequences.some((s) => s.businessId === biz.id && s.documentType === defSeq.documentType)) {
        raw.sequences.push(defSeq);
      }
    }
    if (!raw.warehouses.some((w) => w.businessId === biz.id)) {
      const ts = biz.createdAt || nowIso();
      raw.warehouses.push({
        id: makeId(),
        businessId: biz.id,
        code: 'MAIN',
        name: 'Main Warehouse',
        location: 'Primary Facility',
        isDefault: true,
        isActive: true,
        createdAt: ts,
        updatedAt: ts,
      });
    }
    if (!raw.cashBankAccounts.some((a) => a.businessId === biz.id)) {
      const ts = biz.createdAt || nowIso();
      const dateStr = ts.slice(0, 10);
      raw.cashBankAccounts.push(
        {
          id: makeId(),
          businessId: biz.id,
          name: 'Petty Cash',
          accountType: 'cash',
          currency: biz.defaultCurrency,
          institutionName: null,
          accountNumberLast4: null,
          openingBalance: '0.00',
          openingBalanceDate: dateStr,
          isActive: true,
          createdAt: ts,
          updatedAt: ts,
        },
        {
          id: makeId(),
          businessId: biz.id,
          name: 'Business Bank Account',
          accountType: 'bank',
          currency: biz.defaultCurrency,
          institutionName: 'Primary Commercial Bank',
          accountNumberLast4: '0001',
          openingBalance: '0.00',
          openingBalanceDate: dateStr,
          isActive: true,
          createdAt: ts,
          updatedAt: ts,
        },
      );
    }
  }
  if (!Array.isArray(raw.memberships)) {
    raw.memberships = [];
    for (const biz of raw.businesses) {
      raw.memberships.push({
        id: makeId(),
        businessId: biz.id,
        userId: 'demo-owner-user',
        displayName: 'Demo Owner',
        email: biz.email || 'owner@example.com',
        roleKey: 'owner',
        status: 'active',
        joinedAt: biz.createdAt,
        createdAt: biz.createdAt,
        updatedAt: biz.createdAt,
      });
    }
  }
  if (!Array.isArray(raw.invitations)) raw.invitations = [];
  if (!Array.isArray(raw.rolePermissions)) raw.rolePermissions = [];
  for (const biz of raw.businesses) {
    if (!raw.rolePermissions.some((r) => r.businessId === biz.id)) {
      raw.rolePermissions.push(...buildDefaultRolePermissions(biz.id));
    }
  }
  if (!raw.demoActorRoleByBusiness || typeof raw.demoActorRoleByBusiness !== 'object') {
    raw.demoActorRoleByBusiness = {};
    for (const biz of raw.businesses) {
      raw.demoActorRoleByBusiness[biz.id] = 'owner';
    }
  }
  return raw;
}

function readState(): DemoDatabaseState {
  if (storageHealth.status === 'corrupted') {
    throw new Error(
      storageHealth.corruptionError ||
        'Demo Workspace storage is corrupted. Download a raw backup JSON or explicitly reset the Demo Workspace.',
    );
  }
  if (activeDemoState) {
    return activeDemoState;
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    const raw = window.localStorage.getItem(DEMO_STORAGE_KEY);
    if (raw) {
      try {
        activeDemoState = hydrateStageDefaults(JSON.parse(raw) as DemoDatabaseState);
        return activeDemoState;
      } catch (err) {
        storageHealth = {
          ...storageHealth,
          status: 'corrupted',
          corruptionError: err instanceof Error ? err.message : 'Corrupted JSON in Demo localStorage.',
          corruptedRawPayload: raw,
        };
        throw new Error(storageHealth.corruptionError || 'Corrupted Demo storage.', { cause: err });
      }
    }
  }
  activeDemoState = hydrateStageDefaults(createSeedDemoState());
  return activeDemoState;
}

function writeState(next: DemoDatabaseState): void {
  activeDemoState = next;
  const updatedAt = new Date().toISOString();
  const hasIdb = typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && Boolean(globalThis.indexedDB);
  if (hasIdb) {
    pendingFlushSnapshot = { state: next, updatedAt };
    if (!writeFlushScheduled) {
      writeFlushScheduled = true;
      pendingWriteChain = pendingWriteChain.then(async () => {
        try {
          while (pendingFlushSnapshot) {
            const current = pendingFlushSnapshot;
            pendingFlushSnapshot = null;
            try {
              await saveDemoStateToIdb(current.state, current.updatedAt);
              clearDemoFallbackLocalStorage();
              storageHealth = {
                ...storageHealth,
                backend: 'indexeddb',
                status: 'ok',
                pendingIdbSync: false,
                corruptionError: null,
                corruptedRawPayload: null,
                lastWriteError: null,
                idbUpdatedAt: current.updatedAt,
                fallbackUpdatedAt: null,
              };
              notifyStorageHealth();
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'IndexedDB write failed.';
              const wroteFallback = writeDemoFallbackLocalStorage(current.state, current.updatedAt);
              storageHealth = {
                ...storageHealth,
                backend: wroteFallback ? 'localStorage_fallback' : 'memory',
                status: 'fallback',
                pendingIdbSync: true,
                lastWriteError: msg,
                fallbackUpdatedAt: wroteFallback ? current.updatedAt : storageHealth.fallbackUpdatedAt,
              };
              notifyStorageHealth();
            }
          }
        } finally {
          writeFlushScheduled = false;
        }
      });
    }
  } else {
    const wroteFallback = writeDemoFallbackLocalStorage(next, updatedAt);
    storageHealth = {
      ...storageHealth,
      backend: wroteFallback ? 'localStorage_fallback' : 'memory',
      status: wroteFallback ? 'ok' : 'fallback',
      pendingIdbSync: false,
      lastWriteError: wroteFallback ? null : 'IndexedDB and localStorage are unavailable in this runtime; changes remain in memory only.',
      fallbackUpdatedAt: wroteFallback ? updatedAt : null,
    };
    notifyStorageHealth();
  }
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function bigrams(str: string): Set<string> {
  const clean = normalizeText(str);
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

function similarityScore(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.85;
  const ba = bigrams(na);
  const bb = bigrams(nb);
  if (ba.size === 0 || bb.size === 0) return 0;
  let overlap = 0;
  for (const g of ba) {
    if (bb.has(g)) overlap++;
  }
  return (2 * overlap) / (ba.size + bb.size);
}

function getDemoActorRole(state: DemoDatabaseState, businessId: string): RoleKey {
  return state.demoActorRoleByBusiness?.[businessId] ?? 'owner';
}

function isModuleEnabled(state: DemoDatabaseState, businessId: string, moduleKey: ModuleKey): boolean {
  return Boolean(state.modules.find((m) => m.businessId === businessId && m.moduleKey === moduleKey)?.isEnabled);
}

function assertDemoPermission(state: DemoDatabaseState, businessId: string, permissionKey: PermissionKey): void {
  const role = getDemoActorRole(state, businessId);
  const rbacEnabled = isModuleEnabled(state, businessId, 'employee_rbac');
  const rules = state.rolePermissions.filter((r) => r.businessId === businessId);
  if (!hasRolePermission(role, permissionKey, rules, rbacEnabled)) {
    throw new Error(`Permission denied: role "${ROLE_LABELS[role]}" lacks "${permissionKey}".`);
  }
}

function assertModuleEnabled(state: DemoDatabaseState, businessId: string, moduleKey: ModuleKey): void {
  const mod = state.modules.find((m) => m.businessId === businessId && m.moduleKey === moduleKey);
  if (!mod || !mod.isEnabled) {
    throw new Error(`Module "${moduleKey}" is disabled for this business. Enable it in Settings before creating or modifying records.`);
  }
}

function appendAudit(
  state: DemoDatabaseState,
  businessId: string,
  action: string,
  entityType: string,
  entityId: string | null,
  summary: string,
): void {
  const actorRole = getDemoActorRole(state, businessId);
  state.auditLogs.unshift({
    id: makeId(),
    businessId,
    actorLabel: `Demo ${ROLE_LABELS[actorRole]}`,
    actorUserId: `demo-${actorRole}-user`,
    action,
    entityType,
    entityId,
    summary,
    createdAt: nowIso(),
  });
}

function consumeNextDocumentNumber(
  state: DemoDatabaseState,
  businessId: string,
  documentType: DocumentType,
): string {
  const seq = state.sequences.find((s) => s.businessId === businessId && s.documentType === documentType);
  if (!seq) {
    throw new Error(`Document sequence not configured for ${documentType}.`);
  }
  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const period =
    seq.resetPolicy === 'yearly'
      ? yyyy
      : seq.resetPolicy === 'monthly'
        ? `${yyyy}-${mm}`
        : null;

  const currentNum = period !== null && seq.lastResetPeriod !== period ? 1 : seq.nextNumber;
  seq.nextNumber = currentNum + 1;
  seq.lastResetPeriod = period;

  const padded = String(currentNum).padStart(seq.padding, '0');
  return period ? `${seq.prefix}${period}-${padded}` : `${seq.prefix}${padded}`;
}

function normalizeOneTimeRecipient(input?: OneTimeRecipientSnapshot | null): OneTimeRecipientSnapshot {
  const displayName = input?.displayName?.trim() || '';
  if (!displayName) {
    throw new Error('Recipient name is required when no existing customer is selected.');
  }
  return {
    displayName,
    legalName: input?.legalName?.trim() || null,
    email: input?.email?.trim() || null,
    phone: input?.phone?.trim() || null,
    taxId: input?.taxId?.trim() || null,
    billingAddress: input?.billingAddress?.trim() || null,
  };
}

function buildSnapshotsForParty(
  state: DemoDatabaseState,
  businessId: string,
  partyId: string | null,
  recipientSnapshot?: OneTimeRecipientSnapshot | null,
): { businessSnapshot: BusinessSnapshot; partySnapshot: PartySnapshot } {
  const biz = state.businesses.find((b) => b.id === businessId);
  const set = state.settings.find((s) => s.businessId === businessId);
  if (!biz || !set) throw new Error('Business not found.');

  const businessSnapshot: BusinessSnapshot = {
    name: biz.name,
    legalName: biz.legalName,
    email: biz.email,
    phone: biz.phone,
    website: biz.website,
    taxRegistrationNo: biz.taxRegistrationNo,
    countryCode: biz.countryCode,
    addressLine1: set.addressLine1,
    city: set.city,
    postalCode: set.postalCode,
  };

  if (partyId) {
    const party = state.parties.find((p) => p.id === partyId && p.businessId === businessId && p.deletedAt === null);
    if (!party) throw new Error('Customer/party not found in active business.');
    const addr = party.addresses.find((a) => a.isDefault) ?? party.addresses[0];
    return {
      businessSnapshot,
      partySnapshot: {
        id: party.id,
        displayName: party.displayName,
        legalName: party.legalName,
        email: party.email,
        phone: party.phone,
        taxId: party.taxId,
        paymentTermsDays: party.paymentTermsDays,
        billingAddress: addr ? [addr.line1, addr.city, addr.postalCode, addr.countryCode].filter(Boolean).join(', ') : null,
        isOneTimeRecipient: false,
      },
    };
  }

  const clean = normalizeOneTimeRecipient(recipientSnapshot);
  return {
    businessSnapshot,
    partySnapshot: {
      id: null,
      displayName: clean.displayName,
      legalName: clean.legalName ?? null,
      email: clean.email ?? null,
      phone: clean.phone ?? null,
      taxId: clean.taxId ?? null,
      paymentTermsDays: 30,
      billingAddress: clean.billingAddress ?? null,
      isOneTimeRecipient: true,
    },
  };
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const base = new Date(`${isoDate}T00:00:00.000Z`);
  base.setUTCDate(base.getUTCDate() + Math.max(0, days));
  return base.toISOString().slice(0, 10);
}

export const demoStore = {
  async init(forceReload = false): Promise<DemoStorageHealth> {
    if (initPromise && !forceReload) {
      return initPromise;
    }
    initPromise = (async () => {
      const result = await loadOrMigrateDemoState<DemoDatabaseState>(
        DEMO_STORAGE_KEY,
        createSeedDemoState,
        hydrateStageDefaults,
      );
      storageHealth = result.health;
      if (result.state) {
        activeDemoState = result.state;
      } else {
        activeDemoState = null;
      }
      notifyStorageHealth();
      return storageHealth;
    })();
    return initPromise;
  },

  async flushPersistence(): Promise<void> {
    await pendingWriteChain;
  },

  getStorageHealth(): DemoStorageHealth {
    return { ...storageHealth };
  },

  subscribeStorageHealth(listener: (health: DemoStorageHealth) => void): () => void {
    healthListeners.add(listener);
    return () => {
      healthListeners.delete(listener);
    };
  },

  async retryIdbSync(): Promise<DemoStorageHealth> {
    if (storageHealth.status === 'corrupted') {
      throw new Error('Cannot sync corrupted Demo storage. Download raw backup or reset Demo Workspace.');
    }
    if (!activeDemoState) {
      return this.init(true);
    }
    await pendingWriteChain;
    const syncedAt = new Date().toISOString();
    try {
      await saveDemoStateToIdb(activeDemoState, syncedAt);
      clearDemoFallbackLocalStorage();
      storageHealth = {
        ...storageHealth,
        backend: 'indexeddb',
        status: 'ok',
        pendingIdbSync: false,
        lastWriteError: null,
        idbUpdatedAt: syncedAt,
        fallbackUpdatedAt: null,
      };
      notifyStorageHealth();
      return storageHealth;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'IndexedDB sync retry failed.';
      const wroteFallback = writeDemoFallbackLocalStorage(activeDemoState, syncedAt);
      storageHealth = {
        ...storageHealth,
        backend: wroteFallback ? 'localStorage_fallback' : 'memory',
        status: 'fallback',
        pendingIdbSync: true,
        lastWriteError: msg,
        fallbackUpdatedAt: wroteFallback ? syncedAt : storageHealth.fallbackUpdatedAt,
      };
      notifyStorageHealth();
      return storageHealth;
    }
  },

  exportActiveBackupJson(): string | null {
    if (storageHealth.corruptedRawPayload) {
      return storageHealth.corruptedRawPayload;
    }
    if (!activeDemoState) {
      return null;
    }
    return JSON.stringify(activeDemoState, null, 2);
  },

  exportCorruptedBackup(): string | null {
    return storageHealth.corruptedRawPayload;
  },

  async recoverFromCorruption(action: 'reset'): Promise<DemoStorageHealth> {
    if (action !== 'reset') {
      throw new Error('Unsupported recovery action.');
    }
    await clearDemoIdbStorage(DEMO_STORAGE_KEY);
    const seeded = hydrateStageDefaults(createSeedDemoState());
    const ts = new Date().toISOString();
    activeDemoState = seeded;
    storageHealth = {
      backend: typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && Boolean(globalThis.indexedDB) ? 'indexeddb' : 'memory',
      status: 'ok',
      migratedFromLocalStorage: false,
      pendingIdbSync: false,
      corruptionError: null,
      corruptedRawPayload: null,
      lastWriteError: null,
      idbUpdatedAt: ts,
      fallbackUpdatedAt: null,
    };
    initPromise = Promise.resolve(storageHealth);
    await saveDemoStateToIdb(seeded, ts);
    notifyStorageHealth();
    return storageHealth;
  },

  reset(): DemoDatabaseState {
    const seeded = hydrateStageDefaults(createSeedDemoState());
    const ts = new Date().toISOString();
    activeDemoState = seeded;
    storageHealth = {
      backend: typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && Boolean(globalThis.indexedDB) ? 'indexeddb' : 'memory',
      status: 'ok',
      migratedFromLocalStorage: false,
      pendingIdbSync: false,
      corruptionError: null,
      corruptedRawPayload: null,
      lastWriteError: null,
      idbUpdatedAt: null,
      fallbackUpdatedAt: null,
    };
    initPromise = Promise.resolve(storageHealth);
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(DEMO_STORAGE_KEY);
    }
    clearDemoFallbackLocalStorage();
    pendingFlushSnapshot = null;
    notifyStorageHealth();
    pendingWriteChain = pendingWriteChain
      .then(async () => {
        await clearDemoIdbStorage(DEMO_STORAGE_KEY);
        await saveDemoStateToIdb(seeded, ts);
        storageHealth = {
          ...storageHealth,
          backend: typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && Boolean(globalThis.indexedDB) ? 'indexeddb' : 'memory',
          status: 'ok',
          pendingIdbSync: false,
          lastWriteError: null,
          idbUpdatedAt: ts,
          fallbackUpdatedAt: null,
        };
        notifyStorageHealth();
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : 'Failed persisting reset Demo state to IndexedDB.';
        const wroteFallback = writeDemoFallbackLocalStorage(seeded, ts);
        storageHealth = {
          ...storageHealth,
          backend: wroteFallback ? 'localStorage_fallback' : 'memory',
          status: 'fallback',
          pendingIdbSync: true,
          lastWriteError: msg,
          fallbackUpdatedAt: wroteFallback ? ts : null,
        };
        notifyStorageHealth();
      });
    return seeded;
  },

  listBusinesses(): Business[] {
    return readState().businesses.filter((b) => b.status === 'active');
  },

  getWorkspaceSnapshot(businessId: string): BusinessWorkspaceSnapshot {
    const state = readState();
    const business = state.businesses.find((b) => b.id === businessId);
    if (!business) throw new Error('Business not found in Demo Workspace.');
    const settings = state.settings.find((s) => s.businessId === businessId);
    if (!settings) throw new Error('Business settings missing.');

    const currentRole = getDemoActorRole(state, businessId);
    const rbacEnabled = isModuleEnabled(state, businessId, 'employee_rbac');
    const bizRules = state.rolePermissions.filter((r) => r.businessId === businessId);
    const canReadAudit = hasRolePermission(currentRole, 'audit.read', bizRules, rbacEnabled);

    return {
      business,
      settings,
      modules: state.modules.filter((m) => m.businessId === businessId),
      taxRates: state.taxRates.filter((t) => t.businessId === businessId),
      sequences: state.sequences.filter((s) => s.businessId === businessId),
      assets: state.assets.filter((a) => a.businessId === businessId),
      templates: state.templates.filter((t) => t.businessId === businessId),
      categories: state.categories.filter((c) => c.businessId === businessId),
      expenseCategories: state.expenseCategories.filter((c) => c.businessId === businessId),
      units: state.units.filter((u) => u.businessId === businessId),
      notifications: state.notifications.filter((n) => n.businessId === businessId),
      auditLogs: canReadAudit ? state.auditLogs.filter((a) => a.businessId === businessId).slice(0, 50) : [],
      currentRole,
      rolePermissions: bizRules,
    };
  },

  createBusiness(input: CreateBusinessInput): Business {
    const state = readState();
    const ts = nowIso();
    const id = makeId();
    const business: Business = {
      id,
      name: input.name.trim(),
      legalName: input.legalName?.trim() || null,
      businessType: input.businessType || 'general',
      email: null,
      phone: null,
      website: null,
      taxRegistrationNo: null,
      countryCode: input.countryCode || 'US',
      timezone: input.timezone || 'UTC',
      defaultCurrency: input.defaultCurrency,
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    };
    state.businesses.push(business);
    state.settings.push({
      businessId: id,
      dateFormat: 'YYYY-MM-DD',
      numberFormat: '1,234.56',
      roundingMode: input.roundingMode,
      decimalPlacesOverride: null,
      fiscalYearStartMonth: 1,
      defaultQuotationTerms: '',
      defaultInvoiceTerms: '',
      allowOverpayment: false,
      addressLine1: null,
      addressLine2: null,
      city: null,
      state: null,
      postalCode: null,
    });
    state.modules.push(...buildDefaultModulesForBusiness(id, ts));
    state.sequences.push(...buildDefaultSequencesForBusiness(id));
    state.templates.push(...buildDefaultTemplatesForBusiness(id));
    state.units.push(
      { id: makeId(), businessId: id, name: 'Piece', symbol: 'pcs', precisionScale: 0 },
      { id: makeId(), businessId: id, name: 'Hour', symbol: 'hr', precisionScale: 2 },
    );
    state.expenseCategories.push(
      { id: makeId(), businessId: id, name: 'Office & Utilities', description: 'Utilities, rent, and office supplies.', isActive: true },
      { id: makeId(), businessId: id, name: 'Travel & Operations', description: 'Transport, dispatch, and field costs.', isActive: true },
    );
    state.memberships.push({
      id: makeId(),
      businessId: id,
      userId: 'demo-owner-user',
      displayName: 'Demo Owner',
      email: 'owner@example.com',
      roleKey: 'owner',
      status: 'active',
      joinedAt: ts,
      createdAt: ts,
      updatedAt: ts,
    });
    state.rolePermissions.push(...buildDefaultRolePermissions(id));
    state.demoActorRoleByBusiness[id] = 'owner';
    appendAudit(state, id, 'create_business', 'businesses', id, `Created business ${business.name} (${business.defaultCurrency})`);
    writeState(state);
    return business;
  },

  updateBusinessProfile(
    businessId: string,
    patch: Partial<Pick<Business, 'name' | 'legalName' | 'businessType' | 'email' | 'phone' | 'website' | 'taxRegistrationNo' | 'countryCode' | 'timezone' | 'defaultCurrency'>>,
    settingsPatch: Partial<Omit<BusinessSettings, 'businessId'>>,
  ): void {
    const state = readState();
    assertDemoPermission(state, businessId, 'settings.manage');
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found.');
    Object.assign(biz, patch, { updatedAt: nowIso() });
    Object.assign(set, settingsPatch);
    appendAudit(state, businessId, 'update_settings', 'business_settings', businessId, 'Updated business profile and configuration.');
    writeState(state);
  },

  setModuleEnabled(businessId: string, moduleKey: ModuleKey, enabled: boolean): void {
    const def = MODULE_DEFINITIONS.find((d) => d.key === moduleKey);
    if (!def) throw new Error(`Unknown module: ${moduleKey}`);
    if (def.isCore && !enabled) {
      throw new Error(`Core module "${def.label}" cannot be disabled.`);
    }
    const state = readState();
    assertDemoPermission(state, businessId, 'settings.manage');
    const mod = state.modules.find((m) => m.businessId === businessId && m.moduleKey === moduleKey);
    if (!mod) throw new Error('Module record not found.');
    if (enabled) {
      for (const dep of def.dependsOn) {
        const depMod = state.modules.find((m) => m.businessId === businessId && m.moduleKey === dep);
        if (!depMod?.isEnabled) {
          throw new Error(`Cannot enable "${def.label}" because dependency "${dep}" is disabled.`);
        }
      }
    }
    const ts = nowIso();
    mod.isEnabled = enabled;
    if (enabled) {
      mod.enabledAt = ts;
    } else {
      mod.disabledAt = ts;
    }
    appendAudit(
      state,
      businessId,
      'toggle_module',
      'business_modules',
      mod.id,
      `${enabled ? 'Enabled' : 'Disabled'} module ${def.label} (historical records preserved).`,
    );
    writeState(state);
  },

  upsertTaxRate(
    businessId: string,
    input: TaxRateInput,
  ): TaxRate {
    const state = readState();
    assertDemoPermission(state, businessId, 'settings.manage');

    const val = validateTaxRateInput(
      input,
      state.taxRates.filter((t) => t.businessId === businessId),
    );
    if (!val.isValid) {
      throw new Error(val.summaryErrors[0] || 'Invalid tax rate configuration.');
    }

    const cleanCode = input.code.trim().toUpperCase();
    const dupCode = state.taxRates.find(
      (t) => t.businessId === businessId && t.code.toUpperCase() === cleanCode && t.id !== input.id,
    );
    if (dupCode) {
      throw new Error(`Tax code "${cleanCode}" already exists in this business.`);
    }

    const isWht = Boolean(input.isWithholding || input.taxType === 'withholding' || input.taxCategory === 'withholding');
    const taxCategory: TaxCategory = input.taxCategory ?? (isWht ? 'withholding' : 'standard');
    const effectivePct = (taxCategory === 'zero_rated' || taxCategory === 'exempt')
      ? '0.0000'
      : roundToStorageString(input.ratePercent || '0', 4);
    const taxableBase: TaxableBase = input.taxableBase ?? (input.isCompound ? 'gross_with_preceding' : 'line_net');
    const isCompound = Boolean(input.isCompound || taxableBase === 'gross_with_preceding');
    const calcOrder = typeof input.calculationOrder === 'number' && Number.isFinite(input.calculationOrder)
      ? Math.max(1, Math.round(input.calculationOrder))
      : 10;
    const precedingTaxIds = Array.isArray(input.precedingTaxIds)
      ? input.precedingTaxIds.filter((id) => id !== input.id)
      : [];

    if (input.isDefault) {
      state.taxRates
        .filter((t) => t.businessId === businessId)
        .forEach((t) => {
          t.isDefault = false;
        });
    }
    if (input.id) {
      const existing = state.taxRates.find((t) => t.id === input.id && t.businessId === businessId);
      if (!existing) throw new Error('Tax rate not found in active business.');
      existing.name = input.name.trim();
      existing.code = cleanCode;
      existing.ratePercent = effectivePct;
      existing.taxCategory = taxCategory;
      existing.taxType = isWht ? 'withholding' : input.taxType;
      existing.taxableBase = taxableBase;
      existing.calculationOrder = calcOrder;
      existing.precedingTaxIds = precedingTaxIds;
      existing.isCompound = isCompound;
      existing.isWithholding = isWht;
      existing.isDefault = input.isDefault;
      existing.isActive = input.isActive;
      appendAudit(state, businessId, 'update_tax_rate', 'tax_rates', existing.id, `Updated tax ${existing.code} (${existing.ratePercent}%)`);
      writeState(state);
      return existing;
    }
    const created: TaxRate = {
      id: makeId(),
      businessId,
      name: input.name.trim(),
      code: cleanCode,
      ratePercent: effectivePct,
      taxCategory,
      taxType: isWht ? 'withholding' : input.taxType,
      taxableBase,
      calculationOrder: calcOrder,
      precedingTaxIds,
      isCompound,
      isWithholding: isWht,
      isDefault: input.isDefault,
      isActive: input.isActive,
    };
    state.taxRates.push(created);
    appendAudit(state, businessId, 'create_tax_rate', 'tax_rates', created.id, `Added tax ${created.code} (${created.ratePercent}%)`);
    writeState(state);
    return created;
  },

  updateSequence(businessId: string, sequenceId: string, patch: Pick<DocumentSequence, 'prefix' | 'nextNumber' | 'padding' | 'resetPolicy'>): void {
    const state = readState();
    assertDemoPermission(state, businessId, 'settings.manage');
    const seq = state.sequences.find((s) => s.id === sequenceId && s.businessId === businessId);
    if (!seq) throw new Error('Document sequence not found.');
    seq.prefix = patch.prefix;
    seq.nextNumber = Math.max(1, Math.floor(patch.nextNumber));
    seq.padding = Math.min(10, Math.max(1, Math.floor(patch.padding)));
    seq.resetPolicy = patch.resetPolicy;
    appendAudit(state, businessId, 'update_sequence', 'document_sequences', seq.id, `Updated sequence for ${seq.documentType}`);
    writeState(state);
  },

  saveAsset(
    businessId: string,
    input: { assetType: DocumentAsset['assetType']; fileName: string; mimeType: string; fileSizeBytes: number; previewDataUrl: string },
  ): DocumentAsset {
    const state = readState();
    assertDemoPermission(state, businessId, 'settings.manage');
    state.assets
      .filter((a) => a.businessId === businessId && a.assetType === input.assetType)
      .forEach((a) => {
        a.isActive = false;
      });
    const asset: DocumentAsset = {
      id: makeId(),
      businessId,
      assetType: input.assetType,
      fileName: input.fileName,
      mimeType: input.mimeType,
      fileSizeBytes: input.fileSizeBytes,
      previewDataUrl: input.previewDataUrl,
      storagePath: `${businessId}/${input.assetType}/${input.fileName}`,
      isActive: true,
      createdAt: nowIso(),
    };
    state.assets.push(asset);
    appendAudit(state, businessId, 'upload_asset', 'document_assets', asset.id, `Uploaded ${input.assetType}: ${input.fileName}`);
    writeState(state);
    return asset;
  },

  removeAsset(businessId: string, assetId: string): void {
    const state = readState();
    assertDemoPermission(state, businessId, 'settings.manage');
    const idx = state.assets.findIndex((a) => a.id === assetId && a.businessId === businessId);
    if (idx === -1) throw new Error('Asset not found.');
    const [removed] = state.assets.splice(idx, 1);
    appendAudit(state, businessId, 'delete_asset', 'document_assets', assetId, `Removed ${removed.assetType}`);
    writeState(state);
  },

  queryParties(businessId: string, params: PartyQueryParams): PaginatedResult<Party> {
    const state = readState();
    let list = state.parties.filter((p) => p.businessId === businessId && p.deletedAt === null);

    if (params.role && params.role !== 'all') {
      list = list.filter((p) => p.roles.some((r) => r.role === params.role));
    }
    if (params.status === 'active') list = list.filter((p) => p.isActive);
    if (params.status === 'inactive') list = list.filter((p) => !p.isActive);
    if (params.currency && params.currency !== 'all') {
      list = list.filter((p) => p.defaultCurrency === params.currency);
    }
    if (params.search && params.search.trim()) {
      const q = params.search.trim().toLowerCase();
      list = list.filter(
        (p) =>
          p.displayName.toLowerCase().includes(q) ||
          (p.legalName?.toLowerCase().includes(q) ?? false) ||
          (p.email?.toLowerCase().includes(q) ?? false) ||
          (p.phone?.toLowerCase().includes(q) ?? false) ||
          (p.taxId?.toLowerCase().includes(q) ?? false),
      );
    }

    const sortBy = params.sortBy ?? 'displayName';
    const dir = params.sortDir === 'desc' ? -1 : 1;
    list.sort((a, b) => {
      if (sortBy === 'paymentTermsDays') return (a.paymentTermsDays - b.paymentTermsDays) * dir;
      if (sortBy === 'createdAt') return a.createdAt.localeCompare(b.createdAt) * dir;
      return a.displayName.localeCompare(b.displayName) * dir;
    });

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;

    return {
      items: list.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  saveParty(businessId: string, input: PartyInput, partyId?: string): Party {
    const state = readState();
    assertModuleEnabled(state, businessId, 'core_crm_catalog');
    assertDemoPermission(state, businessId, 'sales.write');
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found.');
    if (!input.roles.length) throw new Error('At least one party role (customer or vendor) is required.');

    const currencyCode = input.defaultCurrency || biz.defaultCurrency;
    const decimals = getEffectiveDecimalPlaces(currencyCode, set.decimalPlacesOverride);
    const ts = nowIso();

    if (partyId) {
      const existing = state.parties.find((p) => p.id === partyId && p.businessId === businessId && p.deletedAt === null);
      if (!existing) throw new Error('Party not found in active business.');
      existing.displayName = input.displayName.trim();
      existing.legalName = input.legalName?.trim() || null;
      existing.email = input.email?.trim() || null;
      existing.phone = input.phone?.trim() || null;
      existing.taxId = input.taxId?.trim() || null;
      existing.defaultCurrency = input.defaultCurrency || null;
      existing.paymentTermsDays = Math.max(0, Math.floor(input.paymentTermsDays));
      existing.notes = input.notes?.trim() || null;
      existing.isActive = input.isActive;
      existing.updatedAt = ts;
      existing.roles = input.roles.map((r) => ({
        id: makeId(),
        businessId,
        partyId: existing.id,
        role: r.role,
        creditLimit: roundToStorageString(r.creditLimit || '0', decimals, set.roundingMode),
        openingBalance: roundToStorageString(r.openingBalance || '0', decimals, set.roundingMode),
      }));
      if (input.primaryAddress && input.primaryAddress.line1.trim()) {
        existing.addresses = [
          {
            id: existing.addresses[0]?.id ?? makeId(),
            businessId,
            partyId: existing.id,
            addressType: input.primaryAddress.addressType,
            line1: input.primaryAddress.line1.trim(),
            line2: input.primaryAddress.line2?.trim() || null,
            city: input.primaryAddress.city?.trim() || null,
            state: input.primaryAddress.state?.trim() || null,
            postalCode: input.primaryAddress.postalCode?.trim() || null,
            countryCode: input.primaryAddress.countryCode || biz.countryCode,
            isDefault: true,
          },
        ];
      }
      appendAudit(state, businessId, 'update_party', 'parties', existing.id, `Updated party ${existing.displayName}`);
      writeState(state);
      return existing;
    }

    const newId = makeId();
    const party: Party = {
      id: newId,
      businessId,
      displayName: input.displayName.trim(),
      legalName: input.legalName?.trim() || null,
      email: input.email?.trim() || null,
      phone: input.phone?.trim() || null,
      taxId: input.taxId?.trim() || null,
      defaultCurrency: input.defaultCurrency || null,
      paymentTermsDays: Math.max(0, Math.floor(input.paymentTermsDays)),
      notes: input.notes?.trim() || null,
      isActive: input.isActive,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      roles: input.roles.map((r) => ({
        id: makeId(),
        businessId,
        partyId: newId,
        role: r.role,
        creditLimit: roundToStorageString(r.creditLimit || '0', decimals, set.roundingMode),
        openingBalance: roundToStorageString(r.openingBalance || '0', decimals, set.roundingMode),
      })),
      addresses:
        input.primaryAddress && input.primaryAddress.line1.trim()
          ? [
              {
                id: makeId(),
                businessId,
                partyId: newId,
                addressType: input.primaryAddress.addressType,
                line1: input.primaryAddress.line1.trim(),
                line2: input.primaryAddress.line2?.trim() || null,
                city: input.primaryAddress.city?.trim() || null,
                state: input.primaryAddress.state?.trim() || null,
                postalCode: input.primaryAddress.postalCode?.trim() || null,
                countryCode: input.primaryAddress.countryCode || biz.countryCode,
                isDefault: true,
              },
            ]
          : [],
    };
    state.parties.push(party);
    appendAudit(state, businessId, 'create_party', 'parties', party.id, `Created party ${party.displayName}`);
    writeState(state);
    return party;
  },

  deleteParty(businessId: string, partyId: string): void {
    const state = readState();
    assertDemoPermission(state, businessId, 'sales.write');
    const party = state.parties.find((p) => p.id === partyId && p.businessId === businessId && p.deletedAt === null);
    if (!party) throw new Error('Party not found in active business.');
    party.deletedAt = nowIso();
    appendAudit(state, businessId, 'soft_delete_party', 'parties', party.id, `Archived party ${party.displayName}`);
    writeState(state);
  },

  queryProducts(businessId: string, params: ProductQueryParams): PaginatedResult<Product> {
    const state = readState();
    let list = state.products.filter((p) => p.businessId === businessId && p.deletedAt === null);

    if (params.itemType && params.itemType !== 'all') {
      list = list.filter((p) => p.itemType === params.itemType);
    }
    if (params.categoryId && params.categoryId !== 'all') {
      list = list.filter((p) => p.categoryId === params.categoryId);
    }
    if (params.status === 'active') list = list.filter((p) => p.isActive);
    if (params.status === 'inactive') list = list.filter((p) => !p.isActive);
    if (params.minPrice && params.minPrice.trim()) {
      const min = Number(params.minPrice);
      if (!Number.isNaN(min)) list = list.filter((p) => Number(p.defaultPrice) >= min);
    }
    if (params.maxPrice && params.maxPrice.trim()) {
      const max = Number(params.maxPrice);
      if (!Number.isNaN(max)) list = list.filter((p) => Number(p.defaultPrice) <= max);
    }
    if (params.search && params.search.trim()) {
      const q = params.search.trim().toLowerCase();
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku?.toLowerCase().includes(q) ?? false) ||
          (p.description?.toLowerCase().includes(q) ?? false),
      );
    }

    const sortBy = params.sortBy ?? 'name';
    const dir = params.sortDir === 'desc' ? -1 : 1;
    list.sort((a, b) => {
      if (sortBy === 'defaultPrice') return (Number(a.defaultPrice) - Number(b.defaultPrice)) * dir;
      if (sortBy === 'createdAt') return a.createdAt.localeCompare(b.createdAt) * dir;
      return a.name.localeCompare(b.name) * dir;
    });

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;

    return {
      items: list.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  findSimilarProducts(businessId: string, name: string, sku?: string | null, excludeId?: string): Product[] {
    const state = readState();
    const candidates = state.products.filter(
      (p) => p.businessId === businessId && p.deletedAt === null && p.id !== excludeId,
    );
    const cleanSku = sku?.trim().toLowerCase();
    return candidates.filter((p) => {
      if (cleanSku && p.sku && p.sku.toLowerCase() === cleanSku) return true;
      return similarityScore(name, p.name) >= 0.55;
    });
  },

  saveProduct(businessId: string, input: ProductInput, productId?: string): Product {
    const state = readState();
    assertModuleEnabled(state, businessId, 'core_crm_catalog');
    assertDemoPermission(state, businessId, 'sales.write');
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found.');
    const ts = nowIso();

    const priceRounded = roundToStorageString(input.defaultPrice || '0', 4, set.roundingMode);
    const costRounded = roundToStorageString(input.defaultCost || '0', 4, set.roundingMode);
    const resolvedTaxIds = Array.isArray(input.defaultTaxRateIds)
      ? Array.from(new Set(input.defaultTaxRateIds.filter(Boolean)))
      : input.defaultTaxRateId
        ? [input.defaultTaxRateId]
        : [];
    const primaryTaxId = resolvedTaxIds[0] ?? input.defaultTaxRateId ?? null;

    if (productId) {
      const existing = state.products.find((p) => p.id === productId && p.businessId === businessId && p.deletedAt === null);
      if (!existing) throw new Error('Product/service not found in active business.');
      existing.itemType = input.itemType;
      existing.sku = input.sku?.trim() || null;
      existing.name = input.name.trim();
      existing.description = input.description?.trim() || null;
      existing.categoryId = input.categoryId || null;
      existing.unitId = input.unitId || null;
      existing.defaultPrice = priceRounded;
      existing.defaultCost = costRounded;
      existing.defaultTaxRateId = primaryTaxId;
      existing.defaultTaxRateIds = resolvedTaxIds;
      existing.isActive = input.isActive;
      existing.updatedAt = ts;
      appendAudit(state, businessId, 'update_product', 'products', existing.id, `Updated ${existing.itemType} ${existing.name}`);
      writeState(state);
      return existing;
    }

    const created: Product = {
      id: makeId(),
      businessId,
      itemType: input.itemType,
      sku: input.sku?.trim() || null,
      name: input.name.trim(),
      description: input.description?.trim() || null,
      categoryId: input.categoryId || null,
      unitId: input.unitId || null,
      defaultPrice: priceRounded,
      defaultCost: costRounded,
      defaultTaxRateId: primaryTaxId,
      defaultTaxRateIds: resolvedTaxIds,
      isActive: input.isActive,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    };
    state.products.push(created);
    appendAudit(state, businessId, 'create_product', 'products', created.id, `Created ${created.itemType} ${created.name}`);
    writeState(state);
    return created;
  },

  deleteProduct(businessId: string, productId: string): void {
    const state = readState();
    assertDemoPermission(state, businessId, 'sales.write');
    const prod = state.products.find((p) => p.id === productId && p.businessId === businessId && p.deletedAt === null);
    if (!prod) throw new Error('Product/service not found in active business.');
    prod.deletedAt = nowIso();
    appendAudit(state, businessId, 'soft_delete_product', 'products', prod.id, `Archived ${prod.name}`);
    writeState(state);
  },

  createCategory(businessId: string, name: string, description?: string): ProductCategory {
    const state = readState();
    assertDemoPermission(state, businessId, 'sales.write');
    const clean = name.trim();
    if (!clean) throw new Error('Category name is required.');
    const cat: ProductCategory = { id: makeId(), businessId, name: clean, description: description?.trim() || null };
    state.categories.push(cat);
    appendAudit(state, businessId, 'create_category', 'product_categories', cat.id, `Added category ${clean}`);
    writeState(state);
    return cat;
  },

  createUnit(businessId: string, name: string, symbol: string, precisionScale: number): Unit {
    const state = readState();
    assertDemoPermission(state, businessId, 'sales.write');
    const unit: Unit = {
      id: makeId(),
      businessId,
      name: name.trim(),
      symbol: symbol.trim(),
      precisionScale: Math.min(6, Math.max(0, Math.floor(precisionScale))),
    };
    state.units.push(unit);
    appendAudit(state, businessId, 'create_unit', 'units', unit.id, `Added unit ${unit.symbol}`);
    writeState(state);
    return unit;
  },

  querySalespeople(businessId: string, params: SalespersonQueryParams): PaginatedResult<Salesperson> {
    const state = readState();
    let list = state.salespeople.filter((s) => s.businessId === businessId && s.deletedAt === null);
    if (params.status === 'active') list = list.filter((s) => s.isActive);
    if (params.status === 'inactive') list = list.filter((s) => !s.isActive);
    if (params.search && params.search.trim()) {
      const q = params.search.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          (s.email?.toLowerCase().includes(q) ?? false) ||
          (s.phone?.toLowerCase().includes(q) ?? false),
      );
    }
    const sortBy = params.sortBy ?? 'name';
    const dir = params.sortDir === 'desc' ? -1 : 1;
    list.sort((a, b) => {
      if (sortBy === 'commissionRate') return (Number(a.commissionRate) - Number(b.commissionRate)) * dir;
      if (sortBy === 'createdAt') return a.createdAt.localeCompare(b.createdAt) * dir;
      return a.name.localeCompare(b.name) * dir;
    });
    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;
    return {
      items: list.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  saveSalesperson(businessId: string, input: SalespersonInput, salespersonId?: string): Salesperson {
    const state = readState();
    assertModuleEnabled(state, businessId, 'salespeople');
    assertDemoPermission(state, businessId, 'sales.write');
    const ts = nowIso();
    const rate = roundToStorageString(input.commissionRate || '0', 4, 'half_up');

    if (salespersonId) {
      const existing = state.salespeople.find((s) => s.id === salespersonId && s.businessId === businessId && s.deletedAt === null);
      if (!existing) throw new Error('Salesperson not found in active business.');
      existing.name = input.name.trim();
      existing.email = input.email?.trim() || null;
      existing.phone = input.phone?.trim() || null;
      existing.commissionRate = rate;
      existing.isActive = input.isActive;
      existing.updatedAt = ts;
      appendAudit(state, businessId, 'update_salesperson', 'salespeople', existing.id, `Updated salesperson ${existing.name}`);
      writeState(state);
      return existing;
    }

    const created: Salesperson = {
      id: makeId(),
      businessId,
      name: input.name.trim(),
      email: input.email?.trim() || null,
      phone: input.phone?.trim() || null,
      commissionRate: rate,
      isActive: input.isActive,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    };
    state.salespeople.push(created);
    appendAudit(state, businessId, 'create_salesperson', 'salespeople', created.id, `Created salesperson ${created.name}`);
    writeState(state);
    return created;
  },

  deleteSalesperson(businessId: string, salespersonId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'salespeople');
    assertDemoPermission(state, businessId, 'sales.write');
    const sp = state.salespeople.find((s) => s.id === salespersonId && s.businessId === businessId && s.deletedAt === null);
    if (!sp) throw new Error('Salesperson not found.');
    sp.deletedAt = nowIso();
    appendAudit(state, businessId, 'soft_delete_salesperson', 'salespeople', sp.id, `Archived salesperson ${sp.name}`);
    writeState(state);
  },

  listSavedFilters(businessId: string, moduleKey: string): SavedFilter[] {
    return readState().savedFilters.filter((f) => f.businessId === businessId && f.moduleKey === moduleKey);
  },

  saveFilterPreset(businessId: string, moduleKey: string, name: string, filterJson: SavedFilter['filterJson']): SavedFilter {
    const state = readState();
    const preset: SavedFilter = {
      id: makeId(),
      businessId,
      moduleKey,
      name: name.trim(),
      filterJson,
      createdAt: nowIso(),
    };
    state.savedFilters.push(preset);
    writeState(state);
    return preset;
  },

  deleteSavedFilter(businessId: string, filterId: string): void {
    const state = readState();
    state.savedFilters = state.savedFilters.filter((f) => !(f.id === filterId && f.businessId === businessId));
    writeState(state);
  },

  markNotificationRead(businessId: string, notificationId: string): void {
    const state = readState();
    const notif = state.notifications.find((n) => n.id === notificationId && n.businessId === businessId);
    if (notif) {
      notif.readAt = nowIso();
      writeState(state);
    }
  },

  // Stage 2 — Document Templates, Quotations, Invoices & PDF Archive
  saveDocumentTemplate(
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
  ): DocumentTemplate {
    const state = readState();
    assertDemoPermission(state, businessId, 'settings.manage');
    const tmpl = state.templates.find((t) => t.id === templateId && t.businessId === businessId);
    if (!tmpl) throw new Error('Document template not found in active business.');
    const clampMargin = (val: number | undefined, fallback: number) =>
      typeof val === 'number' && Number.isFinite(val) ? Math.min(50, Math.max(5, Math.round(val))) : fallback;

    if (patch.name !== undefined) tmpl.name = patch.name.trim() || tmpl.name;
    if (patch.layoutKey !== undefined) tmpl.layoutKey = patch.layoutKey;
    if (patch.showLogo !== undefined) tmpl.showLogo = patch.showLogo;
    if (patch.showLetterhead !== undefined) tmpl.showLetterhead = patch.showLetterhead;
    if (patch.showStamp !== undefined) tmpl.showStamp = patch.showStamp;
    if (patch.showSignature !== undefined) tmpl.showSignature = patch.showSignature;
    if (patch.headerConfig) {
      tmpl.headerConfig = { ...tmpl.headerConfig, ...patch.headerConfig };
    }
    if (patch.footerConfig) {
      tmpl.footerConfig = { ...tmpl.footerConfig, ...patch.footerConfig };
    }
    tmpl.marginTopMm = clampMargin(patch.marginTopMm, tmpl.marginTopMm);
    tmpl.marginRightMm = clampMargin(patch.marginRightMm, tmpl.marginRightMm);
    tmpl.marginBottomMm = clampMargin(patch.marginBottomMm, tmpl.marginBottomMm);
    tmpl.marginLeftMm = clampMargin(patch.marginLeftMm, tmpl.marginLeftMm);
    if (patch.stampPlacement !== undefined) tmpl.stampPlacement = patch.stampPlacement;
    if (patch.signaturePlacement !== undefined) tmpl.signaturePlacement = patch.signaturePlacement;

    appendAudit(state, businessId, 'update_template', 'document_templates', tmpl.id, `Updated ${tmpl.documentType} template (${tmpl.layoutKey})`);
    writeState(state);
    return tmpl;
  },

  queryQuotations(businessId: string, params: QuotationQueryParams = {}): PaginatedResult<Quotation> {
    const state = readState();
    let list = state.quotations.filter((q) => q.businessId === businessId);

    if (params.status && params.status !== 'all') {
      list = list.filter((q) => q.status === params.status);
    }
    if (params.partyId && params.partyId !== 'all') {
      list = list.filter((q) => q.partyId === params.partyId);
    }
    if (params.dateFrom) {
      list = list.filter((q) => q.issueDate >= params.dateFrom!);
    }
    if (params.dateTo) {
      list = list.filter((q) => q.issueDate <= params.dateTo!);
    }
    if (params.search?.trim()) {
      const qLower = params.search.trim().toLowerCase();
      list = list.filter((item) => {
        const party = item.partyId ? state.parties.find((p) => p.id === item.partyId) : null;
        return (
          (item.documentNumber?.toLowerCase().includes(qLower) ?? false) ||
          (item.partySnapshot?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (item.recipientSnapshot?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (item.recipientSnapshot?.email?.toLowerCase().includes(qLower) ?? false) ||
          (item.recipientSnapshot?.phone?.toLowerCase().includes(qLower) ?? false) ||
          (party?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (item.notes?.toLowerCase().includes(qLower) ?? false)
        );
      });
    }

    const sortBy = params.sortBy ?? 'issueDate';
    const dir = params.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sortBy === 'grandTotal') return (Number(a.grandTotal) - Number(b.grandTotal)) * dir;
      if (sortBy === 'documentNumber') return (a.documentNumber || 'DRAFT').localeCompare(b.documentNumber || 'DRAFT') * dir;
      return a.issueDate.localeCompare(b.issueDate) * dir || a.createdAt.localeCompare(b.createdAt) * dir;
    });

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;

    return {
      items: list.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  getQuotation(businessId: string, quotationId: string): Quotation {
    const q = readState().quotations.find((item) => item.id === quotationId && item.businessId === businessId);
    if (!q) throw new Error('Quotation not found in active business.');
    return q;
  },

  saveQuotationDraft(businessId: string, input: QuotationInput, quotationId?: string): Quotation {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_quotations');
    assertDemoPermission(state, businessId, 'sales.write');
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found.');
    if (!input.items.length) throw new Error('At least one line item is required.');

    let resolvedPartyId: string | null = input.partyId || null;
    let resolvedRecipientSnap: OneTimeRecipientSnapshot | null = null;
    let auditRecipientLabel: string;

    if (resolvedPartyId) {
      const party = state.parties.find((p) => p.id === resolvedPartyId && p.businessId === businessId && p.deletedAt === null);
      if (!party) throw new Error('Customer not found in active business.');
      auditRecipientLabel = party.displayName;
    } else {
      resolvedPartyId = null;
      resolvedRecipientSnap = normalizeOneTimeRecipient(input.recipientSnapshot);
      auditRecipientLabel = `${resolvedRecipientSnap.displayName} (One-time)`;
    }

    const calculated = calculateDocumentTotals({
      items: input.items,
      transactionCurrency: input.transactionCurrency || biz.defaultCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: input.exchangeRate || '1',
      roundingMode: set.roundingMode,
      decimalPlacesOverride: set.decimalPlacesOverride,
    });
    const ts = nowIso();
    const defaultTmplId = state.templates.find((t) => t.businessId === businessId && t.documentType === 'quotation' && t.isDefault)?.id ?? null;

    const requestedSalespersonId = input.salespersonId ? input.salespersonId.trim() || null : null;

    if (quotationId) {
      const existing = state.quotations.find((q) => q.id === quotationId && q.businessId === businessId);
      if (!existing) throw new Error('Quotation not found in active business.');
      if (existing.lockedAt !== null || existing.status !== 'draft') {
        throw new Error('Issued or locked quotations cannot be edited. Duplicate or create a new quotation instead.');
      }
      if (requestedSalespersonId && requestedSalespersonId !== existing.salespersonId) {
        const sp = state.salespeople.find(
          (s) => s.id === requestedSalespersonId && s.businessId === businessId && s.deletedAt === null,
        );
        if (!sp) throw new Error('Salesperson not found in active business.');
      }
      existing.partyId = resolvedPartyId;
      existing.recipientSnapshot = resolvedRecipientSnap;
      existing.salespersonId = requestedSalespersonId;
      existing.templateId = input.templateId ?? existing.templateId ?? defaultTmplId;
      existing.issueDate = input.issueDate;
      existing.expiryDate = input.expiryDate || null;
      existing.transactionCurrency = input.transactionCurrency || biz.defaultCurrency;
      existing.baseCurrency = biz.defaultCurrency;
      existing.exchangeRate = input.exchangeRate || '1';
      existing.subtotal = calculated.subtotal;
      existing.discountTotal = calculated.discountTotal;
      existing.taxableAmount = calculated.taxableAmount;
      existing.additionalTaxTotal = calculated.additionalTaxTotal;
      existing.grossTotal = calculated.grossTotal;
      existing.withholdingTotal = calculated.withholdingTotal;
      existing.taxTotal = calculated.taxTotal;
      existing.grandTotal = calculated.grandTotal;
      existing.baseGrandTotal = calculated.baseGrandTotal;
      existing.notes = input.notes?.trim() || null;
      existing.terms = input.terms?.trim() || null;
      existing.items = buildSalesLineItemsFromInputs(businessId, calculated, makeId);
      existing.taxLines = calculated.taxLines;
      existing.updatedAt = ts;
      appendAudit(state, businessId, 'update_quotation_draft', 'quotations', existing.id, `Updated draft quotation for ${auditRecipientLabel}`);
      writeState(state);
      return existing;
    }

    if (requestedSalespersonId) {
      const sp = state.salespeople.find(
        (s) => s.id === requestedSalespersonId && s.businessId === businessId && s.deletedAt === null,
      );
      if (!sp) throw new Error('Salesperson not found in active business.');
    }

    const created: Quotation = {
      id: makeId(),
      businessId,
      documentNumber: null,
      status: 'draft',
      partyId: resolvedPartyId,
      recipientSnapshot: resolvedRecipientSnap,
      salespersonId: requestedSalespersonId,
      templateId: input.templateId ?? defaultTmplId,
      issueDate: input.issueDate,
      expiryDate: input.expiryDate || null,
      transactionCurrency: input.transactionCurrency || biz.defaultCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: input.exchangeRate || '1',
      subtotal: calculated.subtotal,
      discountTotal: calculated.discountTotal,
      taxableAmount: calculated.taxableAmount,
      additionalTaxTotal: calculated.additionalTaxTotal,
      grossTotal: calculated.grossTotal,
      withholdingTotal: calculated.withholdingTotal,
      taxTotal: calculated.taxTotal,
      grandTotal: calculated.grandTotal,
      baseGrandTotal: calculated.baseGrandTotal,
      notes: input.notes?.trim() || null,
      terms: input.terms?.trim() || null,
      businessSnapshot: null,
      partySnapshot: null,
      convertedInvoiceId: null,
      lockedAt: null,
      cancelledAt: null,
      cancelReason: null,
      createdAt: ts,
      updatedAt: ts,
      items: buildSalesLineItemsFromInputs(businessId, calculated, makeId),
      taxLines: calculated.taxLines,
    };
    state.quotations.unshift(created);
    appendAudit(state, businessId, 'create_quotation_draft', 'quotations', created.id, `Created draft quotation for ${auditRecipientLabel}`);
    writeState(state);
    return created;
  },

  issueQuotation(businessId: string, quotationId: string): Quotation {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_quotations');
    assertDemoPermission(state, businessId, 'sales.write');
    const q = state.quotations.find((item) => item.id === quotationId && item.businessId === businessId);
    if (!q) throw new Error('Quotation not found in active business.');
    if (q.status !== 'draft' || q.lockedAt !== null) {
      throw new Error('Only draft quotations can be issued.');
    }
    if (!q.items.length) throw new Error('Quotation must have at least one line item before issuance.');

    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const calculated = calculateDocumentTotals({
      items: q.items.map((it) => ({
        productId: it.productId,
        itemType: it.itemType,
        sku: it.sku,
        description: it.description,
        quantity: it.quantity,
        unitId: it.unitId,
        unitSymbol: it.unitSymbol,
        unitPrice: it.unitPrice,
        discountType: it.discountType,
        discountValue: it.discountValue,
        taxRateId: it.taxRateId,
        taxRateName: it.taxRateName,
        taxType: it.taxType,
        taxRatePercent: it.taxRatePercent,
        taxes: it.taxes,
      })),
      transactionCurrency: q.transactionCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: q.exchangeRate,
      roundingMode: set.roundingMode,
      decimalPlacesOverride: set.decimalPlacesOverride,
    });

    const { businessSnapshot, partySnapshot } = buildSnapshotsForParty(state, businessId, q.partyId, q.recipientSnapshot);
    const docNumber = consumeNextDocumentNumber(state, businessId, 'quotation');
    const ts = nowIso();

    q.documentNumber = docNumber;
    q.status = 'issued';
    q.subtotal = calculated.subtotal;
    q.discountTotal = calculated.discountTotal;
    q.taxableAmount = calculated.taxableAmount;
    q.additionalTaxTotal = calculated.additionalTaxTotal;
    q.grossTotal = calculated.grossTotal;
    q.withholdingTotal = calculated.withholdingTotal;
    q.taxTotal = calculated.taxTotal;
    q.grandTotal = calculated.grandTotal;
    q.baseGrandTotal = calculated.baseGrandTotal;
    q.items = buildSalesLineItemsFromInputs(businessId, calculated, makeId);
    q.taxLines = calculated.taxLines;
    q.businessSnapshot = businessSnapshot;
    q.partySnapshot = partySnapshot;
    q.lockedAt = ts;
    q.updatedAt = ts;

    appendAudit(state, businessId, 'issue_quotation', 'quotations', q.id, `Issued quotation ${docNumber} (${q.transactionCurrency} ${q.grandTotal})`);
    writeState(state);
    return q;
  },

  updateQuotationStatus(businessId: string, quotationId: string, nextStatus: Exclude<QuotationStatus, 'draft'>): Quotation {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_quotations');
    assertDemoPermission(state, businessId, 'sales.write');
    const q = state.quotations.find((item) => item.id === quotationId && item.businessId === businessId);
    if (!q) throw new Error('Quotation not found in active business.');
    if (q.lockedAt === null || q.status === 'draft') {
      throw new Error('Issue the quotation before updating workflow status.');
    }
    if (q.status === 'cancelled') {
      throw new Error('Cancelled quotations cannot change status.');
    }
    q.status = nextStatus;
    if (nextStatus === 'cancelled') {
      q.cancelledAt = nowIso();
    }
    q.updatedAt = nowIso();
    appendAudit(state, businessId, 'update_quotation_status', 'quotations', q.id, `Marked quotation ${q.documentNumber} as ${nextStatus}`);
    writeState(state);
    return q;
  },

  deleteQuotationDraft(businessId: string, quotationId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_quotations');
    assertDemoPermission(state, businessId, 'sales.write');
    const idx = state.quotations.findIndex((q) => q.id === quotationId && q.businessId === businessId);
    if (idx === -1) throw new Error('Quotation not found in active business.');
    const target = state.quotations[idx];
    if (target.lockedAt !== null || target.status !== 'draft') {
      throw new Error('Issued quotations cannot be deleted. Cancel the quotation instead.');
    }
    state.quotations.splice(idx, 1);
    appendAudit(state, businessId, 'delete_quotation_draft', 'quotations', quotationId, 'Deleted draft quotation.');
    writeState(state);
  },

  convertQuotationToInvoice(businessId: string, quotationId: string, issueImmediately = false): Invoice {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_invoices');
    assertDemoPermission(state, businessId, 'sales.write');
    const q = state.quotations.find((item) => item.id === quotationId && item.businessId === businessId);
    if (!q) throw new Error('Quotation not found in active business.');
    if (q.status === 'draft' || q.status === 'cancelled' || q.status === 'rejected') {
      throw new Error('Only issued, sent, or accepted quotations can be converted to an invoice.');
    }
    if (q.convertedInvoiceId) {
      throw new Error('This quotation has already been converted to an invoice.');
    }

    const set = state.settings.find((s) => s.businessId === businessId)!;
    const party = q.partyId ? state.parties.find((p) => p.id === q.partyId && p.businessId === businessId) : null;
    const today = nowIso().slice(0, 10);
    const dueDate = addDaysToIsoDate(today, party?.paymentTermsDays ?? 30);
    const ts = nowIso();
    const invTmplId = state.templates.find((t) => t.businessId === businessId && t.documentType === 'invoice' && t.isDefault)?.id ?? null;

    const carriedRecipient: OneTimeRecipientSnapshot | null = q.partyId
      ? null
      : q.recipientSnapshot
        ? { ...q.recipientSnapshot }
        : q.partySnapshot
          ? {
              displayName: q.partySnapshot.displayName,
              legalName: q.partySnapshot.legalName,
              email: q.partySnapshot.email,
              phone: q.partySnapshot.phone,
              taxId: q.partySnapshot.taxId,
              billingAddress: q.partySnapshot.billingAddress,
            }
          : null;

    const invoice: Invoice = {
      id: makeId(),
      businessId,
      documentNumber: null,
      status: 'draft',
      partyId: q.partyId,
      recipientSnapshot: carriedRecipient,
      salespersonId: q.salespersonId,
      sourceQuotationId: q.id,
      templateId: invTmplId,
      issueDate: today,
      dueDate,
      transactionCurrency: q.transactionCurrency,
      baseCurrency: q.baseCurrency,
      exchangeRate: q.exchangeRate,
      subtotal: q.subtotal,
      discountTotal: q.discountTotal,
      taxableAmount: q.taxableAmount ?? q.subtotal,
      additionalTaxTotal: q.additionalTaxTotal,
      grossTotal: q.grossTotal ?? q.grandTotal,
      withholdingTotal: q.withholdingTotal ?? '0.00',
      taxTotal: q.taxTotal,
      grandTotal: q.grandTotal,
      baseGrandTotal: q.baseGrandTotal,
      notes: q.notes,
      terms: set.defaultInvoiceTerms?.trim() ? set.defaultInvoiceTerms : q.terms,
      businessSnapshot: null,
      partySnapshot: null,
      lockedAt: null,
      cancelledAt: null,
      cancelReason: null,
      createdAt: ts,
      updatedAt: ts,
      items: q.items.map((it) => ({
        ...it,
        id: makeId(),
        taxes: it.taxes?.map((t) => ({ ...t, id: makeId() })),
      })),
      taxLines: q.taxLines.map((tl) => ({ ...tl })),
    };

    state.invoices.unshift(invoice);
    q.convertedInvoiceId = invoice.id;
    if (q.status === 'issued' || q.status === 'sent') {
      q.status = 'accepted';
    }
    q.updatedAt = ts;

    appendAudit(
      state,
      businessId,
      'convert_quotation_to_invoice',
      'quotations',
      q.id,
      `Converted quotation ${q.documentNumber} into draft invoice`,
    );
    writeState(state);

    if (issueImmediately) {
      return this.issueInvoice(businessId, invoice.id);
    }
    return invoice;
  },

  queryInvoices(businessId: string, params: InvoiceQueryParams = {}): PaginatedResult<Invoice> {
    const state = readState();
    let list = state.invoices.filter((inv) => inv.businessId === businessId);

    if (params.status && params.status !== 'all') {
      list = list.filter((inv) => inv.status === params.status);
    }
    if (params.partyId && params.partyId !== 'all') {
      list = list.filter((inv) => inv.partyId === params.partyId);
    }
    if (params.dateFrom) {
      list = list.filter((inv) => inv.issueDate >= params.dateFrom!);
    }
    if (params.dateTo) {
      list = list.filter((inv) => inv.issueDate <= params.dateTo!);
    }
    if (params.search?.trim()) {
      const qLower = params.search.trim().toLowerCase();
      list = list.filter((item) => {
        const party = item.partyId ? state.parties.find((p) => p.id === item.partyId) : null;
        return (
          (item.documentNumber?.toLowerCase().includes(qLower) ?? false) ||
          (item.partySnapshot?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (item.recipientSnapshot?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (item.recipientSnapshot?.email?.toLowerCase().includes(qLower) ?? false) ||
          (item.recipientSnapshot?.phone?.toLowerCase().includes(qLower) ?? false) ||
          (party?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (item.notes?.toLowerCase().includes(qLower) ?? false)
        );
      });
    }

    const sortBy = params.sortBy ?? 'issueDate';
    const dir = params.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sortBy === 'grandTotal') return (Number(a.grandTotal) - Number(b.grandTotal)) * dir;
      if (sortBy === 'dueDate') return (a.dueDate || '').localeCompare(b.dueDate || '') * dir;
      if (sortBy === 'documentNumber') return (a.documentNumber || 'DRAFT').localeCompare(b.documentNumber || 'DRAFT') * dir;
      return a.issueDate.localeCompare(b.issueDate) * dir || a.createdAt.localeCompare(b.createdAt) * dir;
    });

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;

    return {
      items: list.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  getInvoice(businessId: string, invoiceId: string): Invoice {
    const inv = readState().invoices.find((item) => item.id === invoiceId && item.businessId === businessId);
    if (!inv) throw new Error('Invoice not found in active business.');
    return inv;
  },

  saveInvoiceDraft(businessId: string, input: InvoiceInput, invoiceId?: string): Invoice {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_invoices');
    assertDemoPermission(state, businessId, 'sales.write');
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found.');
    if (!input.items.length) throw new Error('At least one line item is required.');

    let resolvedPartyId: string | null = input.partyId || null;
    let resolvedRecipientSnap: OneTimeRecipientSnapshot | null = null;
    let auditRecipientLabel: string;

    if (resolvedPartyId) {
      const party = state.parties.find((p) => p.id === resolvedPartyId && p.businessId === businessId && p.deletedAt === null);
      if (!party) throw new Error('Customer not found in active business.');
      auditRecipientLabel = party.displayName;
    } else {
      resolvedPartyId = null;
      resolvedRecipientSnap = normalizeOneTimeRecipient(input.recipientSnapshot);
      auditRecipientLabel = `${resolvedRecipientSnap.displayName} (One-time)`;
    }

    const calculated = calculateDocumentTotals({
      items: input.items,
      transactionCurrency: input.transactionCurrency || biz.defaultCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: input.exchangeRate || '1',
      roundingMode: set.roundingMode,
      decimalPlacesOverride: set.decimalPlacesOverride,
    });
    const ts = nowIso();
    const defaultTmplId = state.templates.find((t) => t.businessId === businessId && t.documentType === 'invoice' && t.isDefault)?.id ?? null;

    const requestedSalespersonId = input.salespersonId ? input.salespersonId.trim() || null : null;

    if (invoiceId) {
      const existing = state.invoices.find((inv) => inv.id === invoiceId && inv.businessId === businessId);
      if (!existing) throw new Error('Invoice not found in active business.');
      if (existing.lockedAt !== null || existing.status !== 'draft') {
        throw new Error('Issued or cancelled invoices are immutable and cannot be edited.');
      }
      if (requestedSalespersonId && requestedSalespersonId !== existing.salespersonId) {
        const sp = state.salespeople.find(
          (s) => s.id === requestedSalespersonId && s.businessId === businessId && s.deletedAt === null,
        );
        if (!sp) throw new Error('Salesperson not found in active business.');
      }
      existing.partyId = resolvedPartyId;
      existing.recipientSnapshot = resolvedRecipientSnap;
      existing.salespersonId = requestedSalespersonId;
      existing.sourceQuotationId = input.sourceQuotationId ?? existing.sourceQuotationId;
      existing.templateId = input.templateId ?? existing.templateId ?? defaultTmplId;
      existing.issueDate = input.issueDate;
      existing.dueDate = input.dueDate || null;
      existing.transactionCurrency = input.transactionCurrency || biz.defaultCurrency;
      existing.baseCurrency = biz.defaultCurrency;
      existing.exchangeRate = input.exchangeRate || '1';
      existing.subtotal = calculated.subtotal;
      existing.discountTotal = calculated.discountTotal;
      existing.taxableAmount = calculated.taxableAmount;
      existing.additionalTaxTotal = calculated.additionalTaxTotal;
      existing.grossTotal = calculated.grossTotal;
      existing.withholdingTotal = calculated.withholdingTotal;
      existing.taxTotal = calculated.taxTotal;
      existing.grandTotal = calculated.grandTotal;
      existing.baseGrandTotal = calculated.baseGrandTotal;
      existing.notes = input.notes?.trim() || null;
      existing.terms = input.terms?.trim() || null;
      existing.items = buildSalesLineItemsFromInputs(businessId, calculated, makeId);
      existing.taxLines = calculated.taxLines;
      existing.updatedAt = ts;
      appendAudit(state, businessId, 'update_invoice_draft', 'invoices', existing.id, `Updated draft invoice for ${auditRecipientLabel}`);
      writeState(state);
      return existing;
    }

    if (requestedSalespersonId) {
      const sp = state.salespeople.find(
        (s) => s.id === requestedSalespersonId && s.businessId === businessId && s.deletedAt === null,
      );
      if (!sp) throw new Error('Salesperson not found in active business.');
    }

    const created: Invoice = {
      id: makeId(),
      businessId,
      documentNumber: null,
      status: 'draft',
      partyId: resolvedPartyId,
      recipientSnapshot: resolvedRecipientSnap,
      salespersonId: requestedSalespersonId,
      sourceQuotationId: input.sourceQuotationId ?? null,
      templateId: input.templateId ?? defaultTmplId,
      issueDate: input.issueDate,
      dueDate: input.dueDate || null,
      transactionCurrency: input.transactionCurrency || biz.defaultCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: input.exchangeRate || '1',
      subtotal: calculated.subtotal,
      discountTotal: calculated.discountTotal,
      taxableAmount: calculated.taxableAmount,
      additionalTaxTotal: calculated.additionalTaxTotal,
      grossTotal: calculated.grossTotal,
      withholdingTotal: calculated.withholdingTotal,
      taxTotal: calculated.taxTotal,
      grandTotal: calculated.grandTotal,
      baseGrandTotal: calculated.baseGrandTotal,
      notes: input.notes?.trim() || null,
      terms: input.terms?.trim() || null,
      businessSnapshot: null,
      partySnapshot: null,
      lockedAt: null,
      cancelledAt: null,
      cancelReason: null,
      createdAt: ts,
      updatedAt: ts,
      items: buildSalesLineItemsFromInputs(businessId, calculated, makeId),
      taxLines: calculated.taxLines,
    };
    state.invoices.unshift(created);
    appendAudit(state, businessId, 'create_invoice_draft', 'invoices', created.id, `Created draft invoice for ${auditRecipientLabel}`);
    writeState(state);
    return created;
  },

  issueInvoice(businessId: string, invoiceId: string): Invoice {
    return this.issueInvoiceWithPayment(businessId, invoiceId, { mode: 'none' }).invoice;
  },

  issueInvoiceWithPayment(
    businessId: string,
    invoiceId: string,
    initialPayment: InitialPaymentInput = { mode: 'none' },
  ): IssueInvoiceWithPaymentResult {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_invoices');
    assertDemoPermission(state, businessId, 'sales.write');

    const mode = initialPayment?.mode ?? 'none';
    if (mode !== 'none' && mode !== 'full' && mode !== 'partial') {
      throw new Error('Invalid initial payment option selected.');
    }
    if (mode !== 'none') {
      assertModuleEnabled(state, businessId, 'payments');
      assertDemoPermission(state, businessId, 'payments.write');
    }

    const inv = state.invoices.find((item) => item.id === invoiceId && item.businessId === businessId);
    if (!inv) throw new Error('Invoice not found in active business.');
    if (inv.status !== 'draft' || inv.lockedAt !== null) {
      throw new Error('Only draft invoices can be issued.');
    }
    if (!inv.items.length) throw new Error('Invoice must have at least one line item before issuance.');

    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const calculated = calculateDocumentTotals({
      items: inv.items.map((it) => ({
        productId: it.productId,
        itemType: it.itemType,
        sku: it.sku,
        description: it.description,
        quantity: it.quantity,
        unitId: it.unitId,
        unitSymbol: it.unitSymbol,
        unitPrice: it.unitPrice,
        discountType: it.discountType,
        discountValue: it.discountValue,
        taxRateId: it.taxRateId,
        taxRateName: it.taxRateName,
        taxType: it.taxType,
        taxRatePercent: it.taxRatePercent,
        taxes: it.taxes,
      })),
      transactionCurrency: inv.transactionCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: inv.exchangeRate,
      roundingMode: set.roundingMode,
      decimalPlacesOverride: set.decimalPlacesOverride,
    });

    const txDecimals = getEffectiveDecimalPlaces(inv.transactionCurrency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency, set.decimalPlacesOverride);
    const exRate = new Decimal(inv.exchangeRate || 1);

    let validatedPaymentAmt: string | null = null;
    let validatedBaseAmt: string | null = null;
    let validatedParty: Party | null = null;
    let validatedPayDate = inv.issueDate;
    const validatedMethod: PaymentMethod = initialPayment.paymentMethod ?? 'bank_transfer';

    if (mode !== 'none') {
      const allowedMethods: PaymentMethod[] = ['bank_transfer', 'cash', 'card', 'cheque', 'online', 'other'];
      if (!allowedMethods.includes(validatedMethod)) {
        throw new Error('Unsupported payment method.');
      }
      if (inv.partyId) {
        validatedParty =
          state.parties.find((p) => p.id === inv.partyId && p.businessId === businessId && p.deletedAt === null) ?? null;
        if (!validatedParty || !validatedParty.roles.some((r) => r.role === 'customer')) {
          throw new Error('Customer party not found or lacks customer role.');
        }
      }
      if (mode === 'full') {
        validatedPaymentAmt = calculated.grandTotal;
      } else {
        const rawAmt = String(initialPayment.amount ?? '').trim();
        if (!rawAmt || !/^-?\d+(\.\d+)?$/.test(rawAmt)) {
          throw new Error('Enter a valid partial payment amount.');
        }
        validatedPaymentAmt = roundToStorageString(rawAmt, txDecimals, set.roundingMode);
      }
      const payDec = new Decimal(validatedPaymentAmt);
      if (payDec.lte(0)) {
        throw new Error('Initial payment amount must be greater than zero.');
      }
      if (payDec.gt(calculated.grandTotal)) {
        throw new Error(
          `Initial payment (${validatedPaymentAmt}) cannot exceed invoice payable amount (${calculated.grandTotal}).`,
        );
      }
      validatedPayDate = initialPayment.paymentDate?.trim() || inv.issueDate;
      validatedBaseAmt = roundToStorageString(payDec.times(exRate), baseDecimals, set.roundingMode);
    }

    const { businessSnapshot, partySnapshot } = buildSnapshotsForParty(state, businessId, inv.partyId, inv.recipientSnapshot);
    const docNumber = consumeNextDocumentNumber(state, businessId, 'invoice');
    const ts = nowIso();

    inv.documentNumber = docNumber;
    inv.status = 'issued';
    inv.subtotal = calculated.subtotal;
    inv.discountTotal = calculated.discountTotal;
    inv.taxableAmount = calculated.taxableAmount;
    inv.additionalTaxTotal = calculated.additionalTaxTotal;
    inv.grossTotal = calculated.grossTotal;
    inv.withholdingTotal = calculated.withholdingTotal;
    inv.taxTotal = calculated.taxTotal;
    inv.grandTotal = calculated.grandTotal;
    inv.baseGrandTotal = calculated.baseGrandTotal;
    inv.items = buildSalesLineItemsFromInputs(businessId, calculated, makeId);
    inv.taxLines = calculated.taxLines;
    inv.businessSnapshot = businessSnapshot;
    inv.partySnapshot = partySnapshot;
    inv.lockedAt = ts;
    inv.updatedAt = ts;

    appendAudit(
      state,
      businessId,
      'issue_invoice',
      'invoices',
      inv.id,
      `Issued invoice ${docNumber} (${inv.transactionCurrency} ${inv.grandTotal})`,
    );

    let createdPayment: CustomerPayment | null = null;
    if (mode !== 'none' && validatedPaymentAmt && validatedBaseAmt) {
      const payDocNumber = consumeNextDocumentNumber(state, businessId, 'payment');
      const paymentId = makeId();
      const resolvedRecipientLabel =
        inv.partyId === null
          ? partySnapshot?.displayName || inv.recipientSnapshot?.displayName || 'One-Time Recipient'
          : null;

      createdPayment = {
        id: paymentId,
        businessId,
        documentNumber: payDocNumber,
        partyId: inv.partyId,
        recipientLabel: resolvedRecipientLabel,
        paymentDate: validatedPayDate,
        transactionCurrency: inv.transactionCurrency,
        baseCurrency: biz.defaultCurrency,
        exchangeRate: exRate.toFixed(8),
        amount: validatedPaymentAmt,
        baseAmount: validatedBaseAmt,
        paymentMethod: validatedMethod,
        referenceNo: initialPayment.referenceNo?.trim() || null,
        notes: initialPayment.notes?.trim() || null,
        status: 'recorded',
        createdAt: ts,
        updatedAt: ts,
        allocations: [
          {
            id: makeId(),
            businessId,
            paymentId,
            invoiceId: inv.id,
            allocatedAmount: validatedPaymentAmt,
            createdAt: ts,
          },
        ],
      };

      state.payments.unshift(createdPayment);
      const payerName = validatedParty?.displayName || resolvedRecipientLabel || 'One-Time Recipient';
      appendAudit(
        state,
        businessId,
        'record_customer_payment',
        'payments',
        createdPayment.id,
        `Recorded ${mode} initial payment ${payDocNumber} on ${docNumber} from ${payerName} (${inv.transactionCurrency} ${validatedPaymentAmt})`,
      );
    }

    writeState(state);
    return { invoice: inv, payment: createdPayment };
  },

  saveRecipientAsCustomer(businessId: string, documentType: SalesDocumentType, documentId: string): Party {
    const state = readState();
    assertModuleEnabled(state, businessId, 'core_crm_catalog');
    assertDemoPermission(state, businessId, 'sales.write');
    const biz = state.businesses.find((b) => b.id === businessId);
    if (!biz) throw new Error('Business not found.');

    const doc =
      documentType === 'invoice'
        ? state.invoices.find((i) => i.id === documentId && i.businessId === businessId)
        : state.quotations.find((q) => q.id === documentId && q.businessId === businessId);
    if (!doc) throw new Error(`${documentType} not found in active business.`);

    if (doc.partyId) {
      const existingParty = state.parties.find((p) => p.id === doc.partyId && p.businessId === businessId && p.deletedAt === null);
      if (existingParty) return existingParty;
    }

    const snap = doc.recipientSnapshot ?? doc.partySnapshot;
    const displayName = snap?.displayName?.trim() || '';
    if (!displayName) {
      throw new Error('No one-time recipient details found on this document.');
    }

    const ts = nowIso();
    const partyId = makeId();
    const billingLine = snap?.billingAddress?.trim() || '';
    const newParty: Party = {
      id: partyId,
      businessId,
      displayName,
      legalName: snap?.legalName?.trim() || null,
      email: snap?.email?.trim() || null,
      phone: snap?.phone?.trim() || null,
      taxId: snap?.taxId?.trim() || null,
      defaultCurrency: biz.defaultCurrency,
      paymentTermsDays: 30,
      notes: `Saved from ${doc.documentNumber || documentType}`,
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      roles: [
        {
          id: makeId(),
          businessId,
          partyId,
          role: 'customer',
          creditLimit: '0.00',
          openingBalance: '0.00',
        },
      ],
      addresses: billingLine
        ? [
            {
              id: makeId(),
              businessId,
              partyId,
              addressType: 'billing',
              line1: billingLine,
              line2: null,
              city: null,
              state: null,
              postalCode: null,
              countryCode: biz.countryCode,
              isDefault: true,
            },
          ]
        : [],
    };

    state.parties.unshift(newParty);
    // Link partyId cleanly without mutating frozen partySnapshot, documentNumber, items, or totals
    doc.partyId = newParty.id;
    doc.updatedAt = ts;

    // Backfill linked one-time payments & credit notes when promoting an invoice (or converted quotation's invoice)
    const linkedInvoiceIds = new Set<string>();
    if (documentType === 'invoice') {
      linkedInvoiceIds.add(doc.id);
    } else if ((doc as Quotation).convertedInvoiceId) {
      const convInv = state.invoices.find((i) => i.id === (doc as Quotation).convertedInvoiceId && i.businessId === businessId && !i.partyId);
      if (convInv) {
        convInv.partyId = newParty.id;
        convInv.updatedAt = ts;
        linkedInvoiceIds.add(convInv.id);
      }
    }
    if (linkedInvoiceIds.size > 0) {
      for (const pay of state.payments) {
        if (
          pay.businessId === businessId &&
          pay.partyId === null &&
          pay.allocations.some((a) => linkedInvoiceIds.has(a.invoiceId))
        ) {
          pay.partyId = newParty.id;
          pay.updatedAt = ts;
        }
      }
      for (const cn of state.creditNotes) {
        if (cn.businessId === businessId && cn.partyId === null && cn.invoiceId && linkedInvoiceIds.has(cn.invoiceId)) {
          cn.partyId = newParty.id;
          cn.updatedAt = ts;
        }
      }
    }

    appendAudit(
      state,
      businessId,
      'save_one_time_recipient_as_customer',
      'parties',
      newParty.id,
      `Saved one-time recipient ${newParty.displayName} as permanent customer from ${doc.documentNumber || documentType}`,
    );
    writeState(state);
    return newParty;
  },

  cancelInvoice(businessId: string, invoiceId: string, reason: string): Invoice {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_invoices');
    assertDemoPermission(state, businessId, 'sales.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Cancellation reason is required.');

    const inv = state.invoices.find((item) => item.id === invoiceId && item.businessId === businessId);
    if (!inv) throw new Error('Invoice not found in active business.');
    if (inv.status !== 'issued') {
      throw new Error('Only issued invoices can be cancelled.');
    }

    const set = state.settings.find((s) => s.businessId === businessId);
    const bal = deriveInvoiceBalanceDetails(
      inv,
      {
        payments: state.payments.filter((p) => p.businessId === businessId),
        refunds: state.paymentRefunds.filter((r) => r.businessId === businessId),
        creditNotes: state.creditNotes.filter((c) => c.businessId === businessId),
        customerAdjustments: (state.customerOrderAdjustments ?? []).filter((a) => a.businessId === businessId),
      },
      undefined,
      set?.decimalPlacesOverride,
    );
    const activeAdj = (state.customerOrderAdjustments ?? []).some(
      (a) => a.businessId === businessId && a.invoiceId === invoiceId && a.status === 'recorded',
    );
    if (new Decimal(bal.netAmountPaid).gt(0) || new Decimal(bal.creditApplied).gt(0) || activeAdj) {
      throw new Error(
        'Cannot cancel an invoice with active net payments, applied credit notes, or recorded adjustments. Refund/reverse payments, void credit notes, or void adjustments first.',
      );
    }

    const ts = nowIso();
    inv.status = 'cancelled';
    inv.cancelledAt = ts;
    inv.cancelReason = cleanReason;
    inv.updatedAt = ts;

    appendAudit(state, businessId, 'cancel_invoice', 'invoices', inv.id, `Cancelled invoice ${inv.documentNumber}: ${cleanReason}`);
    writeState(state);
    return inv;
  },

  deleteInvoiceDraft(businessId: string, invoiceId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'sales_invoices');
    assertDemoPermission(state, businessId, 'sales.write');
    const idx = state.invoices.findIndex((inv) => inv.id === invoiceId && inv.businessId === businessId);
    if (idx === -1) throw new Error('Invoice not found in active business.');
    const target = state.invoices[idx];
    if (target.lockedAt !== null || target.status !== 'draft') {
      throw new Error('Issued invoices cannot be deleted. Cancel the invoice with an audit reason instead.');
    }
    state.invoices.splice(idx, 1);
    appendAudit(state, businessId, 'delete_invoice_draft', 'invoices', invoiceId, 'Deleted draft invoice.');
    writeState(state);
  },

  listDocumentFiles(businessId: string, documentType?: SalesDocumentType, documentId?: string): DocumentFileRecord[] {
    return readState()
      .documentFiles.filter(
        (f) =>
          f.businessId === businessId &&
          (!documentType || f.documentType === documentType) &&
          (!documentId || f.documentId === documentId),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  saveDemoDocumentFile(
    businessId: string,
    record: Omit<DocumentFileRecord, 'id' | 'businessId' | 'createdAt'>,
  ): DocumentFileRecord {
    const state = readState();
    const created: DocumentFileRecord = {
      ...record,
      id: makeId(),
      businessId,
      createdAt: nowIso(),
    };
    state.documentFiles.unshift(created);
    // Keep Demo PDF archive bounded to 100 PDFs in IndexedDB
    const businessFiles = state.documentFiles.filter((f) => f.businessId === businessId);
    if (businessFiles.length > 100) {
      const oldestIds = new Set(businessFiles.slice(100).map((f) => f.id));
      state.documentFiles = state.documentFiles.filter((f) => !oldestIds.has(f.id));
    }
    appendAudit(state, businessId, 'generate_pdf', 'document_files', created.id, `Generated PDF ${created.fileName}`);
    writeState(state);
    return created;
  },

  buildPdfPayloadForDemo(businessId: string, documentType: SalesDocumentType, documentId: string): PdfRenderPayload {
    const state = readState();
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found in Demo Workspace.');

    const doc =
      documentType === 'invoice'
        ? state.invoices.find((i) => i.id === documentId && i.businessId === businessId)
        : state.quotations.find((q) => q.id === documentId && q.businessId === businessId);
    if (!doc) throw new Error(`${documentType} not found in active business.`);

    const party = doc.partyId ? state.parties.find((p) => p.id === doc.partyId && p.businessId === businessId) : null;
    const addr = party?.addresses.find((a) => a.isDefault) ?? party?.addresses[0];
    const tmpl =
      state.templates.find((t) => t.id === doc.templateId && t.businessId === businessId) ??
      state.templates.find((t) => t.businessId === businessId && t.documentType === documentType && t.isDefault);

    const activeAssets = state.assets.filter((a) => a.businessId === businessId && a.isActive);
    const getAsset = (type: DocumentAsset['assetType']) =>
      activeAssets.find((a) => a.assetType === type)?.previewDataUrl ?? null;

    const bizSnap = doc.businessSnapshot;
    const partySnap = doc.partySnapshot;
    const recSnap = doc.recipientSnapshot;

    return {
      documentType,
      documentNumber: doc.documentNumber || `DRAFT-${doc.id.slice(0, 8).toUpperCase()}`,
      statusLabel: doc.status,
      issueDate: doc.issueDate,
      secondaryDateLabel: documentType === 'invoice' ? 'Due Date' : 'Valid Until',
      secondaryDate: documentType === 'invoice' ? (doc as Invoice).dueDate : (doc as Quotation).expiryDate,
      transactionCurrency: doc.transactionCurrency,
      baseCurrency: doc.baseCurrency,
      exchangeRate: doc.exchangeRate,
      decimalPlaces: getEffectiveDecimalPlaces(doc.transactionCurrency, set.decimalPlacesOverride),
      roundingMode: set.roundingMode,
      subtotal: doc.subtotal,
      discountTotal: doc.discountTotal,
      taxableAmount: doc.taxableAmount ?? doc.subtotal,
      additionalTaxTotal: doc.additionalTaxTotal ?? (new Decimal(doc.taxTotal || 0).gte(0) ? doc.taxTotal : '0.00'),
      grossTotal: doc.grossTotal ?? doc.grandTotal,
      withholdingTotal: doc.withholdingTotal ?? '0.00',
      taxTotal: doc.taxTotal,
      grandTotal: doc.grandTotal,
      baseGrandTotal: doc.baseGrandTotal,
      notes: doc.notes,
      terms: doc.terms,
      template: {
        layoutKey: tmpl?.layoutKey ?? 'classic_ledger',
        showLogo: tmpl?.showLogo ?? true,
        showLetterhead: tmpl?.showLetterhead ?? false,
        showStamp: tmpl?.showStamp ?? false,
        showSignature: tmpl?.showSignature ?? false,
        headerConfig: {
          ...defaultHeaderConfig(),
          ...(tmpl?.headerConfig ?? {}),
          showCountry: tmpl?.headerConfig?.showCountry !== false,
        },
        footerConfig: tmpl?.footerConfig ?? defaultFooterConfig(documentType),
        marginTopMm: tmpl?.marginTopMm ?? 15,
        marginRightMm: tmpl?.marginRightMm ?? 15,
        marginBottomMm: tmpl?.marginBottomMm ?? 15,
        marginLeftMm: tmpl?.marginLeftMm ?? 15,
        stampPlacement: tmpl?.stampPlacement ?? 'totals_left',
        signaturePlacement: tmpl?.signaturePlacement ?? 'totals_right',
      },
      business: {
        name: bizSnap?.name || biz.name,
        legalName: bizSnap?.legalName ?? biz.legalName,
        email: bizSnap?.email ?? biz.email,
        phone: bizSnap?.phone ?? biz.phone,
        website: bizSnap?.website ?? biz.website,
        taxRegistrationNo: bizSnap?.taxRegistrationNo ?? biz.taxRegistrationNo,
        addressLine1: bizSnap?.addressLine1 ?? set.addressLine1,
        city: bizSnap?.city ?? set.city,
        postalCode: bizSnap?.postalCode ?? set.postalCode,
        countryCode: bizSnap?.countryCode || biz.countryCode,
      },
      party: {
        displayName: partySnap?.displayName || party?.displayName || recSnap?.displayName || 'Customer',
        legalName: partySnap?.legalName ?? party?.legalName ?? recSnap?.legalName ?? null,
        email: partySnap?.email ?? party?.email ?? recSnap?.email ?? null,
        phone: partySnap?.phone ?? party?.phone ?? recSnap?.phone ?? null,
        taxId: partySnap?.taxId ?? party?.taxId ?? recSnap?.taxId ?? null,
        billingAddress:
          partySnap?.billingAddress ??
          recSnap?.billingAddress ??
          (addr ? [addr.line1, addr.city, addr.postalCode, addr.countryCode].filter(Boolean).join(', ') : null),
        isOneTimeRecipient: !doc.partyId,
      },
      items: doc.items.map((it) => ({
        description: it.description,
        sku: it.sku,
        quantity: it.quantity,
        unitSymbol: it.unitSymbol,
        unitPrice: it.unitPrice,
        discountType: it.discountType,
        discountValue: it.discountValue,
        discountAmount: it.discountAmount,
        taxRateName: it.taxRateName,
        taxRatePercent: it.taxRatePercent,
        taxes: it.taxes?.map((t) => ({
          taxName: t.taxName,
          taxCategory: t.taxCategory,
          taxType: t.taxType,
          ratePercent: t.ratePercent,
          isWithholding: t.isWithholding,
          taxAmount: t.taxAmount,
        })),
        lineSubtotal: it.lineSubtotal,
        lineTaxAmount: it.lineTaxAmount,
        lineTotal: it.lineTotal,
      })),
      taxLines: doc.taxLines.map((tl) => ({
        taxName: tl.taxName,
        taxCategory: tl.taxCategory,
        taxType: tl.taxType,
        ratePercent: tl.ratePercent,
        isCompound: tl.isCompound,
        isWithholding: tl.isWithholding,
        taxableAmount: tl.taxableAmount,
        taxAmount: tl.taxAmount,
      })),
      assets: {
        logoDataUrl: getAsset('logo'),
        letterheadDataUrl: getAsset('letterhead'),
        stampDataUrl: getAsset('e_stamp'),
        signatureDataUrl: getAsset('signature'),
      },
      paymentSummary:
        documentType === 'invoice' && doc.status === 'issued'
          ? (() => {
              const summary = this.getInvoicePaymentSummary(businessId, doc.id);
              return {
                finalPayable: summary.finalPayable,
                netAmountPaid: summary.netAmountPaid,
                creditApplied: summary.creditApplied,
                balanceDue: summary.balanceDue,
                paymentStatus: summary.paymentStatus,
                receipts: summary.receipts,
              };
            })()
          : undefined,
    };
  },

  getInvoicePaymentSummary(businessId: string, invoiceId: string): InvoicePaymentSummaryData {
    const state = readState();
    const set = state.settings.find((s) => s.businessId === businessId);
    const inv = state.invoices.find((i) => i.id === invoiceId && i.businessId === businessId);
    if (!inv) throw new Error('Invoice not found in active business.');

    const decimals = getEffectiveDecimalPlaces(inv.transactionCurrency, set?.decimalPlacesOverride);
    const payments = state.payments.filter((p) => p.businessId === businessId && p.status === 'recorded');
    const refunds = state.paymentRefunds.filter((r) => r.businessId === businessId && r.status === 'recorded');
    const creditNotes = state.creditNotes.filter((c) => c.businessId === businessId);

    const customerAdjustments = (state.customerOrderAdjustments ?? []).filter((a) => a.businessId === businessId);

    const bal = deriveInvoiceBalanceDetails(
      inv,
      { payments, refunds, creditNotes, customerAdjustments },
      undefined,
      set?.decimalPlacesOverride,
    );

    const refundedByAllocId = new Map<string, Decimal>();
    for (const ref of refunds) {
      for (const ra of ref.allocations) {
        if (ra.invoiceId !== invoiceId) continue;
        refundedByAllocId.set(
          ra.originalPaymentAllocationId,
          (refundedByAllocId.get(ra.originalPaymentAllocationId) ?? new Decimal(0)).plus(ra.refundedAmount || 0),
        );
      }
    }

    const receipts: InvoicePaymentReceiptItem[] = [];
    for (const pay of payments) {
      for (const alloc of pay.allocations) {
        if (alloc.invoiceId !== invoiceId) continue;
        const allocDec = new Decimal(alloc.allocatedAmount || 0);
        const refDec = refundedByAllocId.get(alloc.id) ?? new Decimal(0);
        const netDec = Decimal.max(0, allocDec.minus(refDec));
        receipts.push({
          paymentNumber: pay.documentNumber,
          paymentDate: pay.paymentDate,
          paymentMethod: pay.paymentMethod,
          referenceNo: pay.referenceNo,
          allocatedAmount: allocDec.toFixed(decimals),
          refundedAmount: refDec.toFixed(decimals),
          netAllocatedAmount: netDec.toFixed(decimals),
        });
      }
    }

    receipts.sort((a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.paymentNumber.localeCompare(b.paymentNumber));

    return {
      invoiceId: inv.id,
      transactionCurrency: inv.transactionCurrency,
      finalPayable: inv.grandTotal,
      netAmountPaid: bal.netAmountPaid,
      creditApplied: bal.creditApplied,
      balanceDue: bal.balanceDue,
      paymentStatus: bal.paymentStatus,
      receipts,
    };
  },

  // Stage 3 — Derived Balances, Customer Payments, Refunds, Credit Notes, Vendor Bills, Vendor Payments & Expenses
  getInvoiceBalances(businessId: string, invoiceIds?: string[]): Record<string, DerivedInvoiceBalanceDetails> {
    const state = readState();
    const set = state.settings.find((s) => s.businessId === businessId);
    const idFilter = invoiceIds ? new Set(invoiceIds) : null;
    const ledger = {
      payments: state.payments.filter((p) => p.businessId === businessId),
      refunds: state.paymentRefunds.filter((r) => r.businessId === businessId),
      creditNotes: state.creditNotes.filter((c) => c.businessId === businessId),
      customerAdjustments: (state.customerOrderAdjustments ?? []).filter((a) => a.businessId === businessId),
    };
    const result: Record<string, DerivedInvoiceBalanceDetails> = {};
    for (const inv of state.invoices) {
      if (inv.businessId !== businessId) continue;
      if (idFilter && !idFilter.has(inv.id)) continue;
      result[inv.id] = deriveInvoiceBalanceDetails(inv, ledger, undefined, set?.decimalPlacesOverride);
    }
    return result;
  },

  queryCustomerPayments(businessId: string, params: CustomerPaymentQueryParams = {}): PaginatedResult<CustomerPayment> {
    const state = readState();
    let list = state.payments.filter((p) => p.businessId === businessId);
    if (params.status && params.status !== 'all') {
      list = list.filter((p) => p.status === params.status);
    }
    if (params.partyId && params.partyId !== 'all') {
      list =
        params.partyId === '__one_time__'
          ? list.filter((p) => p.partyId === null)
          : list.filter((p) => p.partyId === params.partyId);
    }
    if (params.dateFrom) list = list.filter((p) => p.paymentDate >= params.dateFrom!);
    if (params.dateTo) list = list.filter((p) => p.paymentDate <= params.dateTo!);
    if (params.search?.trim()) {
      const qLower = params.search.trim().toLowerCase();
      list = list.filter((p) => {
        const party = p.partyId ? state.parties.find((pt) => pt.id === p.partyId) : null;
        return (
          p.documentNumber.toLowerCase().includes(qLower) ||
          (p.referenceNo?.toLowerCase().includes(qLower) ?? false) ||
          (party?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (p.recipientLabel?.toLowerCase().includes(qLower) ?? false)
        );
      });
    }
    list.sort((a, b) => b.paymentDate.localeCompare(a.paymentDate) || b.createdAt.localeCompare(a.createdAt));

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;

    return { items: list.slice(start, start + pageSize), total, page, pageSize, totalPages };
  },

  listPaymentRefunds(businessId: string, paymentId?: string): PaymentRefund[] {
    return readState()
      .paymentRefunds.filter((r) => r.businessId === businessId && (!paymentId || r.originalPaymentId === paymentId))
      .sort((a, b) => b.refundDate.localeCompare(a.refundDate) || b.createdAt.localeCompare(a.createdAt));
  },

  recordCustomerPayment(businessId: string, input: CustomerPaymentInput): CustomerPayment {
    const state = readState();
    assertModuleEnabled(state, businessId, 'payments');
    assertDemoPermission(state, businessId, 'payments.write');
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found.');

    const party = input.partyId
      ? state.parties.find((p) => p.id === input.partyId && p.businessId === businessId && p.deletedAt === null)
      : null;
    if (input.partyId !== null && (!party || !party.roles.some((r) => r.role === 'customer'))) {
      throw new Error('Customer party not found or lacks customer role.');
    }
    if (input.partyId === null && (!input.allocations || input.allocations.length === 0)) {
      throw new Error('Direct payments for one-time recipients must be allocated to a one-time recipient invoice.');
    }

    const currency = input.transactionCurrency || biz.defaultCurrency;
    const txDecimals = getEffectiveDecimalPlaces(currency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency);
    const exRate = new Decimal(input.exchangeRate || 1);
    if (exRate.lte(0)) throw new Error('Exchange rate must be greater than zero.');

    const roundedAmount = roundToStorageString(input.amount || '0', txDecimals, set.roundingMode);
    if (new Decimal(roundedAmount).lte(0)) {
      throw new Error('Payment amount must be greater than zero.');
    }
    const baseAmount = roundToStorageString(new Decimal(roundedAmount).times(exRate), baseDecimals, set.roundingMode);

    const seenInvoices = new Set<string>();
    const ledger = {
      payments: state.payments.filter((p) => p.businessId === businessId),
      refunds: state.paymentRefunds.filter((r) => r.businessId === businessId),
      creditNotes: state.creditNotes.filter((c) => c.businessId === businessId),
      customerAdjustments: (state.customerOrderAdjustments ?? []).filter((a) => a.businessId === businessId),
    };

    const ts = nowIso();
    const paymentId = makeId();
    const docNumber = consumeNextDocumentNumber(state, businessId, 'payment');
    let totalAllocated = new Decimal(0);
    const builtAllocations: PaymentAllocation[] = [];
    let resolvedRecipientLabel: string | null = input.recipientLabel?.trim() || null;

    for (const alloc of input.allocations) {
      if (seenInvoices.has(alloc.invoiceId)) {
        throw new Error('Duplicate invoice allocations in a single payment are not allowed.');
      }
      seenInvoices.add(alloc.invoiceId);

      const allocRounded = roundToStorageString(alloc.allocatedAmount || '0', txDecimals, set.roundingMode);
      if (new Decimal(allocRounded).lte(0)) {
        throw new Error('Each allocation amount must be greater than zero.');
      }

      const inv = state.invoices.find((i) => i.id === alloc.invoiceId && i.businessId === businessId);
      if (!inv) throw new Error('Target invoice not found in active business.');
      if (input.partyId === null) {
        if (inv.partyId !== null) {
          throw new Error(`Invoice ${inv.documentNumber || ''} belongs to a permanent customer.`);
        }
        if (!resolvedRecipientLabel) {
          resolvedRecipientLabel =
            inv.partySnapshot?.displayName || inv.recipientSnapshot?.displayName || 'One-Time Recipient';
        }
      } else if (inv.partyId !== input.partyId) {
        throw new Error(`Invoice ${inv.documentNumber || ''} belongs to a different customer.`);
      }
      if (inv.status !== 'issued') {
        throw new Error('Payments can only be allocated to issued invoices.');
      }
      if (inv.transactionCurrency !== currency) {
        throw new Error(`Invoice currency (${inv.transactionCurrency}) must match payment currency (${currency}).`);
      }

      const bal = deriveInvoiceBalanceDetails(inv, ledger, undefined, set.decimalPlacesOverride);
      if (new Decimal(allocRounded).gt(bal.balanceDue)) {
        throw new Error(
          `Allocation (${allocRounded}) exceeds remaining balance due (${bal.balanceDue}) on invoice ${inv.documentNumber}.`,
        );
      }

      totalAllocated = totalAllocated.plus(allocRounded);
      if (totalAllocated.gt(roundedAmount)) {
        throw new Error(`Total allocations (${totalAllocated.toFixed(txDecimals)}) cannot exceed payment amount (${roundedAmount}).`);
      }

      builtAllocations.push({
        id: makeId(),
        businessId,
        paymentId,
        invoiceId: inv.id,
        allocatedAmount: allocRounded,
        createdAt: ts,
      });
    }

    const payment: CustomerPayment = {
      id: paymentId,
      businessId,
      documentNumber: docNumber,
      partyId: input.partyId,
      recipientLabel: input.partyId === null ? resolvedRecipientLabel : null,
      paymentDate: input.paymentDate,
      transactionCurrency: currency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: exRate.toFixed(8),
      amount: roundedAmount,
      baseAmount,
      paymentMethod: input.paymentMethod,
      referenceNo: input.referenceNo?.trim() || null,
      notes: input.notes?.trim() || null,
      status: 'recorded',
      createdAt: ts,
      updatedAt: ts,
      allocations: builtAllocations,
    };

    state.payments.unshift(payment);
    if (input.cashAccountId) {
      syncDemoCashMovementForSource(state, businessId, input.cashAccountId, {
        sourceType: 'customer_payment',
        sourceId: payment.id,
        movementDate: payment.paymentDate,
        movementType: 'receipt',
        direction: 'in',
        currency: payment.transactionCurrency,
        amount: payment.amount,
        description: `Customer Payment ${docNumber}`,
        referenceNo: payment.referenceNo,
        clientRequestId: input.clientRequestId,
      });
    }
    const payerName = party?.displayName || resolvedRecipientLabel || 'One-Time Recipient';
    appendAudit(
      state,
      businessId,
      'record_customer_payment',
      'payments',
      payment.id,
      `Recorded payment ${docNumber} from ${payerName} (${currency} ${roundedAmount}, allocated ${totalAllocated.toFixed(txDecimals)})`,
    );
    writeState(state);
    return payment;
  },

  allocateCustomerPayment(
    businessId: string,
    paymentId: string,
    allocations: PaymentAllocationInput[],
  ): CustomerPayment {
    const state = readState();
    assertModuleEnabled(state, businessId, 'payments');
    assertDemoPermission(state, businessId, 'payments.write');
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const pay = state.payments.find((p) => p.id === paymentId && p.businessId === businessId);
    if (!pay) throw new Error('Customer payment not found in active business.');
    if (pay.status !== 'recorded') throw new Error('Cannot allocate a reversed payment.');

    const txDecimals = getEffectiveDecimalPlaces(pay.transactionCurrency, set.decimalPlacesOverride);
    const metrics = getCustomerPaymentMetrics(
      pay,
      state.paymentRefunds.filter((r) => r.businessId === businessId),
      set.decimalPlacesOverride,
    );
    const available = new Decimal(metrics.availableToAllocate);
    const ledger = {
      payments: state.payments.filter((p) => p.businessId === businessId),
      refunds: state.paymentRefunds.filter((r) => r.businessId === businessId),
      creditNotes: state.creditNotes.filter((c) => c.businessId === businessId),
      customerAdjustments: (state.customerOrderAdjustments ?? []).filter((a) => a.businessId === businessId),
    };

    const ts = nowIso();
    let addedTotal = new Decimal(0);
    const toAdd: PaymentAllocation[] = [];
    const seen = new Set(pay.allocations.map((a) => a.invoiceId));

    for (const alloc of allocations) {
      if (seen.has(alloc.invoiceId)) {
        throw new Error('This payment already has an allocation on one of the selected invoices.');
      }
      seen.add(alloc.invoiceId);

      const allocRounded = roundToStorageString(alloc.allocatedAmount || '0', txDecimals, set.roundingMode);
      if (new Decimal(allocRounded).lte(0)) {
        throw new Error('Allocation amount must be greater than zero.');
      }

      const inv = state.invoices.find((i) => i.id === alloc.invoiceId && i.businessId === businessId);
      if (!inv || inv.partyId !== pay.partyId || inv.status !== 'issued' || inv.transactionCurrency !== pay.transactionCurrency) {
        throw new Error('Invalid target invoice for payment allocation.');
      }

      const bal = deriveInvoiceBalanceDetails(inv, ledger, undefined, set.decimalPlacesOverride);
      if (new Decimal(allocRounded).gt(bal.balanceDue)) {
        throw new Error(`Allocation exceeds remaining balance due on invoice ${inv.documentNumber}.`);
      }

      addedTotal = addedTotal.plus(allocRounded);
      if (addedTotal.gt(available)) {
        throw new Error(`Allocations exceed remaining unallocated credit (${available.toFixed(txDecimals)}) on ${pay.documentNumber}.`);
      }

      toAdd.push({
        id: makeId(),
        businessId,
        paymentId: pay.id,
        invoiceId: inv.id,
        allocatedAmount: allocRounded,
        createdAt: ts,
      });
    }

    if (toAdd.length === 0) {
      throw new Error('At least one positive invoice allocation is required.');
    }

    pay.allocations.push(...toAdd);
    pay.updatedAt = ts;
    appendAudit(
      state,
      businessId,
      'allocate_customer_payment',
      'payments',
      pay.id,
      `Allocated ${pay.transactionCurrency} ${addedTotal.toFixed(txDecimals)} from ${pay.documentNumber}`,
    );
    writeState(state);
    return pay;
  },

  recordPaymentRefund(businessId: string, input: PaymentRefundInput): PaymentRefund {
    const state = readState();
    assertModuleEnabled(state, businessId, 'payments');
    assertDemoPermission(state, businessId, 'payments.write');
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;

    const cleanReason = input.reason.trim();
    if (!cleanReason) throw new Error('Refund or reversal reason is required.');

    const pay = state.payments.find((p) => p.id === input.paymentId && p.businessId === businessId);
    if (!pay) throw new Error('Original customer payment not found in active business.');
    if (pay.status === 'reversed') throw new Error(`Payment ${pay.documentNumber} has already been fully reversed.`);

    const txDecimals = getEffectiveDecimalPlaces(pay.transactionCurrency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency);
    const refundAmtStr = roundToStorageString(input.amount || '0', txDecimals, set.roundingMode);
    const refundAmt = new Decimal(refundAmtStr);
    if (refundAmt.lte(0)) throw new Error('Refund amount must be greater than zero.');

    const bizRefunds = state.paymentRefunds.filter((r) => r.businessId === businessId);
    const metrics = getCustomerPaymentMetrics(pay, bizRefunds, set.decimalPlacesOverride);
    if (refundAmt.gt(metrics.availableToRefund)) {
      throw new Error(
        `Over-refund rejected: refund (${refundAmtStr}) exceeds remaining refundable amount (${metrics.availableToRefund}) on ${pay.documentNumber}.`,
      );
    }

    const seenAllocIds = new Set<string>();
    let allocRefundSum = new Decimal(0);
    const ts = nowIso();
    const refundId = makeId();
    const builtRefundAllocs = [];

    for (const raInput of input.refundAllocations) {
      if (seenAllocIds.has(raInput.originalAllocationId)) {
        throw new Error('Duplicate allocation refund lines are not allowed.');
      }
      seenAllocIds.add(raInput.originalAllocationId);

      const amtStr = roundToStorageString(raInput.refundedAmount || '0', txDecimals, set.roundingMode);
      const amt = new Decimal(amtStr);
      if (amt.lte(0)) throw new Error('Each refund allocation amount must be greater than zero.');

      const origAlloc = pay.allocations.find((a) => a.id === raInput.originalAllocationId);
      if (!origAlloc) throw new Error('Original payment allocation not found on this payment.');

      const maxAllocRemaining = getAllocationRefundableRemaining(
        origAlloc,
        bizRefunds,
        pay.transactionCurrency,
        set.decimalPlacesOverride,
      );
      if (amt.gt(maxAllocRemaining)) {
        throw new Error(`Over-refund rejected: allocation refund (${amtStr}) exceeds remaining allocated amount (${maxAllocRemaining}).`);
      }

      allocRefundSum = allocRefundSum.plus(amt);
      builtRefundAllocs.push({
        id: makeId(),
        businessId,
        paymentRefundId: refundId,
        originalPaymentAllocationId: origAlloc.id,
        invoiceId: origAlloc.invoiceId,
        refundedAmount: amtStr,
        createdAt: ts,
      });
    }

    if (allocRefundSum.gt(refundAmt)) {
      throw new Error('Allocated refund breakdown exceeds total refund amount.');
    }

    const unallocRefund = refundAmt.minus(allocRefundSum);
    if (unallocRefund.gt(metrics.availableToAllocate)) {
      throw new Error(
        `Unallocated refund portion (${unallocRefund.toFixed(txDecimals)}) exceeds remaining unallocated payment amount (${metrics.availableToAllocate}). Select invoice allocations to reverse applied funds.`,
      );
    }

    const existingCountForPay = bizRefunds.filter((r) => r.originalPaymentId === pay.id).length;
    const refundNumber = `RFD-${pay.documentNumber}-${String(existingCountForPay + 1).padStart(2, '0')}`;
    const baseAmount = roundToStorageString(refundAmt.times(pay.exchangeRate), baseDecimals, set.roundingMode);

    const refund: PaymentRefund = {
      id: refundId,
      businessId,
      refundNumber,
      originalPaymentId: pay.id,
      refundType: input.refundType,
      refundDate: input.refundDate,
      amount: refundAmtStr,
      baseAmount,
      unallocatedRefundAmount: unallocRefund.toFixed(txDecimals),
      paymentMethod: input.paymentMethod,
      referenceNo: input.referenceNo?.trim() || null,
      reason: cleanReason,
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: ts,
      updatedAt: ts,
      allocations: builtRefundAllocs,
    };

    state.paymentRefunds.unshift(refund);
    if (input.cashAccountId) {
      syncDemoCashMovementForSource(state, businessId, input.cashAccountId, {
        sourceType: 'payment_refund',
        sourceId: refund.id,
        movementDate: refund.refundDate,
        movementType: 'refund_out',
        direction: 'out',
        currency: pay.transactionCurrency,
        amount: refund.amount,
        description: `Customer Refund ${refundNumber}`,
        referenceNo: refund.referenceNo,
        clientRequestId: input.clientRequestId,
      });
    }
    if (input.refundType === 'reversal' && refundAmt.eq(metrics.availableToRefund)) {
      pay.status = 'reversed';
      pay.updatedAt = ts;
    }

    appendAudit(
      state,
      businessId,
      'record_payment_refund',
      'payment_refunds',
      refund.id,
      `Recorded ${input.refundType} ${refundNumber} (${pay.transactionCurrency} ${refundAmtStr}): ${cleanReason}`,
    );
    writeState(state);
    return refund;
  },

  voidPaymentRefund(businessId: string, refundId: string, reason: string): PaymentRefund {
    const state = readState();
    assertModuleEnabled(state, businessId, 'payments');
    assertDemoPermission(state, businessId, 'payments.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Void reason is required.');

    const refund = state.paymentRefunds.find((r) => r.id === refundId && r.businessId === businessId);
    if (!refund) throw new Error('Payment refund not found in active business.');
    if (refund.status !== 'recorded') throw new Error('Only recorded refunds can be voided.');

    const ts = nowIso();
    refund.status = 'voided';
    refund.voidedAt = ts;
    refund.voidReason = cleanReason;
    refund.updatedAt = ts;

    const pay = state.payments.find((p) => p.id === refund.originalPaymentId && p.businessId === businessId);
    if (pay && pay.status === 'reversed') {
      pay.status = 'recorded';
      pay.updatedAt = ts;
    }

    voidDemoCashMovementForSource(state, businessId, 'payment_refund', refund.id, `Source refund voided: ${cleanReason}`);

    appendAudit(state, businessId, 'void_payment_refund', 'payment_refunds', refund.id, `Voided ${refund.refundNumber}: ${cleanReason}`);
    writeState(state);
    return refund;
  },

  queryCreditNotes(businessId: string, params: CreditNoteQueryParams = {}): PaginatedResult<CreditNote> {
    const state = readState();
    let list = state.creditNotes.filter((c) => c.businessId === businessId);
    if (params.status && params.status !== 'all') list = list.filter((c) => c.status === params.status);
    if (params.partyId && params.partyId !== 'all') {
      list =
        params.partyId === '__one_time__'
          ? list.filter((c) => c.partyId === null)
          : list.filter((c) => c.partyId === params.partyId);
    }
    if (params.search?.trim()) {
      const qLower = params.search.trim().toLowerCase();
      list = list.filter((c) => {
        const party = c.partyId ? state.parties.find((p) => p.id === c.partyId) : null;
        return (
          c.documentNumber.toLowerCase().includes(qLower) ||
          c.reason.toLowerCase().includes(qLower) ||
          (party?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (c.recipientLabel?.toLowerCase().includes(qLower) ?? false)
        );
      });
    }
    list.sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.createdAt.localeCompare(a.createdAt));

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;
    return { items: list.slice(start, start + pageSize), total, page, pageSize, totalPages };
  },

  issueCreditNote(businessId: string, input: CreditNoteInput): CreditNote {
    const state = readState();
    assertModuleEnabled(state, businessId, 'payments');
    assertDemoPermission(state, businessId, 'payments.write');
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const cleanReason = input.reason.trim();
    if (!cleanReason) throw new Error('Credit note reason is required.');

    const party = input.partyId
      ? state.parties.find((p) => p.id === input.partyId && p.businessId === businessId && p.deletedAt === null)
      : null;
    if (input.partyId !== null && (!party || !party.roles.some((r) => r.role === 'customer'))) {
      throw new Error('Customer party not found or lacks customer role.');
    }
    if (input.partyId === null && !input.invoiceId) {
      throw new Error('Credit notes for one-time recipients must be linked to a one-time recipient invoice.');
    }

    const currency = input.transactionCurrency || biz.defaultCurrency;
    const txDecimals = getEffectiveDecimalPlaces(currency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency);
    const exRate = new Decimal(input.exchangeRate || 1);
    if (exRate.lte(0)) throw new Error('Exchange rate must be greater than zero.');

    const totalAmount = roundToStorageString(input.totalAmount || '0', txDecimals, set.roundingMode);
    if (new Decimal(totalAmount).lte(0)) throw new Error('Credit note amount must be greater than zero.');
    const baseTotalAmount = roundToStorageString(new Decimal(totalAmount).times(exRate), baseDecimals, set.roundingMode);

    let resolvedRecipientLabel: string | null = input.recipientLabel?.trim() || null;

    if (input.invoiceId) {
      const inv = state.invoices.find((i) => i.id === input.invoiceId && i.businessId === businessId);
      if (!inv || inv.partyId !== input.partyId || inv.status !== 'issued' || inv.transactionCurrency !== currency) {
        throw new Error('Linked invoice must be an issued invoice for the same customer/recipient and currency.');
      }
      if (input.partyId === null && !resolvedRecipientLabel) {
        resolvedRecipientLabel =
          inv.partySnapshot?.displayName || inv.recipientSnapshot?.displayName || 'One-Time Recipient';
      }
      const bal = deriveInvoiceBalanceDetails(
        inv,
        {
          payments: state.payments.filter((p) => p.businessId === businessId),
          refunds: state.paymentRefunds.filter((r) => r.businessId === businessId),
          creditNotes: state.creditNotes.filter((c) => c.businessId === businessId),
          customerAdjustments: (state.customerOrderAdjustments ?? []).filter((a) => a.businessId === businessId),
        },
        undefined,
        set.decimalPlacesOverride,
      );
      if (new Decimal(totalAmount).gt(bal.balanceDue)) {
        throw new Error(`Credit note amount (${totalAmount}) exceeds invoice remaining balance due (${bal.balanceDue}).`);
      }
    }

    const docNumber = consumeNextDocumentNumber(state, businessId, 'credit_note');
    const ts = nowIso();
    const cn: CreditNote = {
      id: makeId(),
      businessId,
      documentNumber: docNumber,
      status: 'issued',
      partyId: input.partyId,
      recipientLabel: input.partyId === null ? resolvedRecipientLabel : null,
      invoiceId: input.invoiceId || null,
      issueDate: input.issueDate,
      transactionCurrency: currency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: exRate.toFixed(8),
      totalAmount,
      baseTotalAmount,
      reason: cleanReason,
      lockedAt: ts,
      voidedAt: null,
      voidReason: null,
      createdAt: ts,
      updatedAt: ts,
    };

    state.creditNotes.unshift(cn);
    appendAudit(state, businessId, 'issue_credit_note', 'credit_notes', cn.id, `Issued credit note ${docNumber} (${currency} ${totalAmount})`);
    writeState(state);
    return cn;
  },

  voidCreditNote(businessId: string, creditNoteId: string, reason: string): CreditNote {
    const state = readState();
    assertModuleEnabled(state, businessId, 'payments');
    assertDemoPermission(state, businessId, 'payments.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Void reason is required.');

    const cn = state.creditNotes.find((c) => c.id === creditNoteId && c.businessId === businessId);
    if (!cn) throw new Error('Credit note not found in active business.');
    if (cn.status !== 'issued') throw new Error('Only issued credit notes can be voided.');

    const ts = nowIso();
    cn.status = 'voided';
    cn.voidedAt = ts;
    cn.voidReason = cleanReason;
    cn.updatedAt = ts;

    appendAudit(state, businessId, 'void_credit_note', 'credit_notes', cn.id, `Voided credit note ${cn.documentNumber}: ${cleanReason}`);
    writeState(state);
    return cn;
  },

  // Vendor Purchase Bills & Vendor Payments (strictly separate from customer receivables)
  queryPurchaseBills(businessId: string, params: PurchaseBillQueryParams = {}): PaginatedResult<PurchaseBill> {
    const state = readState();
    let list = state.purchaseBills.filter((b) => b.businessId === businessId);
    if (params.status && params.status !== 'all') list = list.filter((b) => b.status === params.status);
    if (params.partyId && params.partyId !== 'all') list = list.filter((b) => b.partyId === params.partyId);
    if (params.dateFrom) list = list.filter((b) => b.issueDate >= params.dateFrom!);
    if (params.dateTo) list = list.filter((b) => b.issueDate <= params.dateTo!);
    if (params.search?.trim()) {
      const qLower = params.search.trim().toLowerCase();
      list = list.filter((b) => {
        const party = state.parties.find((p) => p.id === b.partyId);
        return (
          (b.documentNumber?.toLowerCase().includes(qLower) ?? false) ||
          (b.vendorBillNumber?.toLowerCase().includes(qLower) ?? false) ||
          (b.partySnapshot?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (party?.displayName.toLowerCase().includes(qLower) ?? false)
        );
      });
    }

    const sortBy = params.sortBy ?? 'issueDate';
    const dir = params.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sortBy === 'grandTotal') return (Number(a.grandTotal) - Number(b.grandTotal)) * dir;
      if (sortBy === 'dueDate') return (a.dueDate || '').localeCompare(b.dueDate || '') * dir;
      if (sortBy === 'documentNumber') return (a.documentNumber || 'DRAFT').localeCompare(b.documentNumber || 'DRAFT') * dir;
      return a.issueDate.localeCompare(b.issueDate) * dir || a.createdAt.localeCompare(b.createdAt) * dir;
    });

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;
    return { items: list.slice(start, start + pageSize), total, page, pageSize, totalPages };
  },

  getPurchaseBill(businessId: string, billId: string): PurchaseBill {
    const bill = readState().purchaseBills.find((b) => b.id === billId && b.businessId === businessId);
    if (!bill) throw new Error('Purchase bill not found in active business.');
    return bill;
  },

  getPurchaseBillBalances(businessId: string, billIds?: string[]): Record<string, DerivedPurchaseBillBalance> {
    const state = readState();
    const set = state.settings.find((s) => s.businessId === businessId);
    const idFilter = billIds ? new Set(billIds) : null;
    const ledger = {
      vendorPayments: state.vendorPayments.filter((p) => p.businessId === businessId),
      vendorRefunds: state.vendorPaymentRefunds.filter((r) => r.businessId === businessId),
      vendorReturns: (state.vendorReturns ?? []).filter((r) => r.businessId === businessId),
    };
    const result: Record<string, DerivedPurchaseBillBalance> = {};
    for (const bill of state.purchaseBills) {
      if (bill.businessId !== businessId) continue;
      if (idFilter && !idFilter.has(bill.id)) continue;
      result[bill.id] = derivePurchaseBillBalance(bill, ledger, undefined, set?.decimalPlacesOverride);
    }
    return result;
  },

  savePurchaseBillDraft(businessId: string, input: PurchaseBillInput, billId?: string): PurchaseBill {
    const state = readState();
    assertModuleEnabled(state, businessId, 'purchases');
    assertDemoPermission(state, businessId, 'purchases.write');
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found.');
    const party = state.parties.find((p) => p.id === input.partyId && p.businessId === businessId && p.deletedAt === null);
    if (!party || !party.roles.some((r) => r.role === 'vendor')) {
      throw new Error('Vendor party not found or lacks vendor role.');
    }
    if (!input.items.length) throw new Error('At least one line item is required.');

    const calculated = calculatePurchaseBillTotals({
      items: input.items,
      transactionCurrency: input.transactionCurrency || biz.defaultCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: input.exchangeRate || '1',
      roundingMode: set.roundingMode,
      decimalPlacesOverride: set.decimalPlacesOverride,
    });
    const ts = nowIso();

    if (billId) {
      const existing = state.purchaseBills.find((b) => b.id === billId && b.businessId === businessId);
      if (!existing) throw new Error('Purchase bill not found in active business.');
      if (existing.lockedAt !== null || existing.status !== 'draft') {
        throw new Error('Issued or cancelled purchase bills are immutable and cannot be edited.');
      }
      existing.partyId = input.partyId;
      existing.vendorBillNumber = input.vendorBillNumber?.trim() || null;
      existing.issueDate = input.issueDate;
      existing.dueDate = input.dueDate || null;
      existing.transactionCurrency = input.transactionCurrency || biz.defaultCurrency;
      existing.baseCurrency = biz.defaultCurrency;
      existing.exchangeRate = input.exchangeRate || '1';
      existing.subtotal = calculated.subtotal;
      existing.discountTotal = calculated.discountTotal;
      existing.taxableAmount = calculated.taxableAmount;
      existing.additionalTaxTotal = calculated.additionalTaxTotal;
      existing.grossTotal = calculated.grossTotal;
      existing.withholdingTotal = calculated.withholdingTotal;
      existing.taxTotal = calculated.taxTotal;
      existing.grandTotal = calculated.grandTotal;
      existing.baseGrandTotal = calculated.baseGrandTotal;
      existing.notes = input.notes?.trim() || null;
      existing.terms = input.terms?.trim() || null;
      existing.items = buildPurchaseBillLineItemsFromInputs(businessId, calculated, makeId);
      existing.taxLines = calculated.taxLines;
      existing.updatedAt = ts;
      appendAudit(state, businessId, 'update_purchase_bill_draft', 'purchase_bills', existing.id, `Updated draft purchase bill for ${party.displayName}`);
      writeState(state);
      return existing;
    }

    const created: PurchaseBill = {
      id: makeId(),
      businessId,
      documentNumber: null,
      vendorBillNumber: input.vendorBillNumber?.trim() || null,
      status: 'draft',
      partyId: input.partyId,
      issueDate: input.issueDate,
      dueDate: input.dueDate || null,
      transactionCurrency: input.transactionCurrency || biz.defaultCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: input.exchangeRate || '1',
      subtotal: calculated.subtotal,
      discountTotal: calculated.discountTotal,
      taxableAmount: calculated.taxableAmount,
      additionalTaxTotal: calculated.additionalTaxTotal,
      grossTotal: calculated.grossTotal,
      withholdingTotal: calculated.withholdingTotal,
      taxTotal: calculated.taxTotal,
      grandTotal: calculated.grandTotal,
      baseGrandTotal: calculated.baseGrandTotal,
      notes: input.notes?.trim() || null,
      terms: input.terms?.trim() || null,
      businessSnapshot: null,
      partySnapshot: null,
      lockedAt: null,
      cancelledAt: null,
      cancelReason: null,
      createdAt: ts,
      updatedAt: ts,
      items: buildPurchaseBillLineItemsFromInputs(businessId, calculated, makeId),
      taxLines: calculated.taxLines,
    };
    state.purchaseBills.unshift(created);
    appendAudit(state, businessId, 'create_purchase_bill_draft', 'purchase_bills', created.id, `Created draft purchase bill for ${party.displayName}`);
    writeState(state);
    return created;
  },

  issuePurchaseBill(businessId: string, billId: string): PurchaseBill {
    const state = readState();
    assertModuleEnabled(state, businessId, 'purchases');
    assertDemoPermission(state, businessId, 'purchases.write');
    const bill = state.purchaseBills.find((b) => b.id === billId && b.businessId === businessId);
    if (!bill) throw new Error('Purchase bill not found in active business.');
    if (bill.status !== 'draft' || bill.lockedAt !== null) {
      throw new Error('Only draft purchase bills can be issued.');
    }
    if (!bill.items.length) throw new Error('Purchase bill must have at least one line item before issuance.');

    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const calculated = calculatePurchaseBillTotals({
      items: bill.items.map((it) => ({
        productId: it.productId,
        itemType: it.itemType,
        sku: it.sku,
        description: it.description,
        quantity: it.quantity,
        unitId: it.unitId,
        unitSymbol: it.unitSymbol,
        unitCost: it.unitCost,
        discountType: it.discountType,
        discountValue: it.discountValue,
        taxRateId: it.taxRateId,
        taxRateName: it.taxRateName,
        taxType: it.taxType,
        taxRatePercent: it.taxRatePercent,
        taxes: it.taxes,
      })),
      transactionCurrency: bill.transactionCurrency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: bill.exchangeRate,
      roundingMode: set.roundingMode,
      decimalPlacesOverride: set.decimalPlacesOverride,
    });

    const { businessSnapshot, partySnapshot } = buildSnapshotsForParty(state, businessId, bill.partyId);
    const docNumber = consumeNextDocumentNumber(state, businessId, 'purchase_bill');
    const ts = nowIso();

    bill.documentNumber = docNumber;
    bill.status = 'issued';
    bill.subtotal = calculated.subtotal;
    bill.discountTotal = calculated.discountTotal;
    bill.taxableAmount = calculated.taxableAmount;
    bill.additionalTaxTotal = calculated.additionalTaxTotal;
    bill.grossTotal = calculated.grossTotal;
    bill.withholdingTotal = calculated.withholdingTotal;
    bill.taxTotal = calculated.taxTotal;
    bill.grandTotal = calculated.grandTotal;
    bill.baseGrandTotal = calculated.baseGrandTotal;
    bill.items = buildPurchaseBillLineItemsFromInputs(businessId, calculated, makeId);
    bill.taxLines = calculated.taxLines;
    bill.businessSnapshot = businessSnapshot;
    bill.partySnapshot = partySnapshot;
    bill.lockedAt = ts;
    bill.updatedAt = ts;

    appendAudit(state, businessId, 'issue_purchase_bill', 'purchase_bills', bill.id, `Issued purchase bill ${docNumber} (${bill.transactionCurrency} ${bill.grandTotal})`);
    writeState(state);
    return bill;
  },

  cancelPurchaseBill(businessId: string, billId: string, reason: string): PurchaseBill {
    const state = readState();
    assertModuleEnabled(state, businessId, 'purchases');
    assertDemoPermission(state, businessId, 'purchases.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Cancellation reason is required.');

    const bill = state.purchaseBills.find((b) => b.id === billId && b.businessId === businessId);
    if (!bill) throw new Error('Purchase bill not found in active business.');
    if (bill.status !== 'issued') throw new Error('Only issued purchase bills can be cancelled.');

    const set = state.settings.find((s) => s.businessId === businessId);
    const bal = derivePurchaseBillBalance(
      bill,
      {
        vendorPayments: state.vendorPayments.filter((p) => p.businessId === businessId),
        vendorRefunds: state.vendorPaymentRefunds.filter((r) => r.businessId === businessId),
        vendorReturns: (state.vendorReturns ?? []).filter((r) => r.businessId === businessId),
      },
      undefined,
      set?.decimalPlacesOverride,
    );
    if (new Decimal(bal.netAmountPaid).gt(0)) {
      throw new Error('Cannot cancel a purchase bill with active vendor payments. Refund or reverse vendor payments first.');
    }

    const ts = nowIso();
    bill.status = 'cancelled';
    bill.cancelledAt = ts;
    bill.cancelReason = cleanReason;
    bill.updatedAt = ts;

    appendAudit(state, businessId, 'cancel_purchase_bill', 'purchase_bills', bill.id, `Cancelled purchase bill ${bill.documentNumber}: ${cleanReason}`);
    writeState(state);
    return bill;
  },

  deletePurchaseBillDraft(businessId: string, billId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'purchases');
    assertDemoPermission(state, businessId, 'purchases.write');
    const idx = state.purchaseBills.findIndex((b) => b.id === billId && b.businessId === businessId);
    if (idx === -1) throw new Error('Purchase bill not found in active business.');
    const target = state.purchaseBills[idx];
    if (target.lockedAt !== null || target.status !== 'draft') {
      throw new Error('Issued purchase bills cannot be deleted. Cancel with an audit reason instead.');
    }
    state.purchaseBills.splice(idx, 1);
    appendAudit(state, businessId, 'delete_purchase_bill_draft', 'purchase_bills', billId, 'Deleted draft purchase bill.');
    writeState(state);
  },

  queryVendorPayments(businessId: string, params: VendorPaymentQueryParams = {}): PaginatedResult<VendorPayment> {
    const state = readState();
    let list = state.vendorPayments.filter((p) => p.businessId === businessId);
    if (params.status && params.status !== 'all') list = list.filter((p) => p.status === params.status);
    if (params.partyId && params.partyId !== 'all') list = list.filter((p) => p.partyId === params.partyId);
    if (params.dateFrom) list = list.filter((p) => p.paymentDate >= params.dateFrom!);
    if (params.dateTo) list = list.filter((p) => p.paymentDate <= params.dateTo!);
    if (params.search?.trim()) {
      const qLower = params.search.trim().toLowerCase();
      list = list.filter((p) => {
        const party = state.parties.find((pt) => pt.id === p.partyId);
        return (
          p.documentNumber.toLowerCase().includes(qLower) ||
          (p.referenceNo?.toLowerCase().includes(qLower) ?? false) ||
          (party?.displayName.toLowerCase().includes(qLower) ?? false)
        );
      });
    }
    list.sort((a, b) => b.paymentDate.localeCompare(a.paymentDate) || b.createdAt.localeCompare(a.createdAt));

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;
    return { items: list.slice(start, start + pageSize), total, page, pageSize, totalPages };
  },

  listVendorPaymentRefunds(businessId: string, vendorPaymentId?: string): VendorPaymentRefund[] {
    return readState()
      .vendorPaymentRefunds.filter(
        (r) => r.businessId === businessId && (!vendorPaymentId || r.originalVendorPaymentId === vendorPaymentId),
      )
      .sort((a, b) => b.refundDate.localeCompare(a.refundDate) || b.createdAt.localeCompare(a.createdAt));
  },

  recordVendorPayment(businessId: string, input: VendorPaymentInput): VendorPayment {
    const state = readState();
    assertModuleEnabled(state, businessId, 'purchases');
    assertDemoPermission(state, businessId, 'purchases.write');
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;

    const party = state.parties.find(
      (p) => p.id === input.partyId && p.businessId === businessId && p.deletedAt === null,
    );
    if (!party || !party.roles.some((r) => r.role === 'vendor')) {
      throw new Error('Vendor party not found or lacks vendor role.');
    }

    const currency = input.transactionCurrency || biz.defaultCurrency;
    const txDecimals = getEffectiveDecimalPlaces(currency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency);
    const exRate = new Decimal(input.exchangeRate || 1);
    if (exRate.lte(0)) throw new Error('Exchange rate must be greater than zero.');

    const roundedAmount = roundToStorageString(input.amount || '0', txDecimals, set.roundingMode);
    if (new Decimal(roundedAmount).lte(0)) throw new Error('Vendor payment amount must be greater than zero.');
    const baseAmount = roundToStorageString(new Decimal(roundedAmount).times(exRate), baseDecimals, set.roundingMode);

    const ledger = {
      vendorPayments: state.vendorPayments.filter((p) => p.businessId === businessId),
      vendorRefunds: state.vendorPaymentRefunds.filter((r) => r.businessId === businessId),
      vendorReturns: (state.vendorReturns ?? []).filter((r) => r.businessId === businessId),
    };
    const seenBills = new Set<string>();
    const ts = nowIso();
    const vpId = makeId();
    const docNumber = consumeNextDocumentNumber(state, businessId, 'vendor_payment');
    let totalAlloc = new Decimal(0);
    const builtAllocations: VendorPaymentAllocation[] = [];

    for (const alloc of input.allocations) {
      if (seenBills.has(alloc.purchaseBillId)) {
        throw new Error('Duplicate purchase bill allocations in a single vendor payment are not allowed.');
      }
      seenBills.add(alloc.purchaseBillId);

      const allocRounded = roundToStorageString(alloc.allocatedAmount || '0', txDecimals, set.roundingMode);
      if (new Decimal(allocRounded).lte(0)) throw new Error('Each bill allocation amount must be greater than zero.');

      const bill = state.purchaseBills.find((b) => b.id === alloc.purchaseBillId && b.businessId === businessId);
      if (!bill) throw new Error('Target purchase bill not found in active business.');
      if (bill.partyId !== input.partyId) throw new Error(`Bill ${bill.documentNumber || ''} belongs to a different vendor.`);
      if (bill.status !== 'issued') throw new Error('Vendor payments can only be allocated to issued purchase bills.');
      if (bill.transactionCurrency !== currency) {
        throw new Error(`Bill currency (${bill.transactionCurrency}) must match vendor payment currency (${currency}).`);
      }

      const bal = derivePurchaseBillBalance(bill, ledger, undefined, set.decimalPlacesOverride);
      if (new Decimal(allocRounded).gt(bal.balanceDue)) {
        throw new Error(`Allocation (${allocRounded}) exceeds remaining payable (${bal.balanceDue}) on bill ${bill.documentNumber}.`);
      }

      totalAlloc = totalAlloc.plus(allocRounded);
      if (totalAlloc.gt(roundedAmount)) {
        throw new Error(`Total bill allocations (${totalAlloc.toFixed(txDecimals)}) cannot exceed vendor payment amount (${roundedAmount}).`);
      }

      builtAllocations.push({
        id: makeId(),
        businessId,
        vendorPaymentId: vpId,
        purchaseBillId: bill.id,
        allocatedAmount: allocRounded,
        createdAt: ts,
      });
    }

    const vp: VendorPayment = {
      id: vpId,
      businessId,
      documentNumber: docNumber,
      partyId: input.partyId,
      paymentDate: input.paymentDate,
      transactionCurrency: currency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: exRate.toFixed(8),
      amount: roundedAmount,
      baseAmount,
      paymentMethod: input.paymentMethod,
      referenceNo: input.referenceNo?.trim() || null,
      notes: input.notes?.trim() || null,
      status: 'recorded',
      createdAt: ts,
      updatedAt: ts,
      allocations: builtAllocations,
    };

    state.vendorPayments.unshift(vp);
    if (input.cashAccountId) {
      syncDemoCashMovementForSource(state, businessId, input.cashAccountId, {
        sourceType: 'vendor_payment',
        sourceId: vp.id,
        movementDate: vp.paymentDate,
        movementType: 'vendor_payment',
        direction: 'out',
        currency: vp.transactionCurrency,
        amount: vp.amount,
        description: `Vendor Payment ${docNumber}`,
        referenceNo: vp.referenceNo,
        clientRequestId: input.clientRequestId,
      });
    }
    appendAudit(
      state,
      businessId,
      'record_vendor_payment',
      'vendor_payments',
      vp.id,
      `Recorded vendor payment ${docNumber} to ${party.displayName} (${currency} ${roundedAmount})`,
    );
    writeState(state);
    return vp;
  },

  allocateVendorPayment(
    businessId: string,
    vendorPaymentId: string,
    allocations: VendorPaymentAllocationInput[],
  ): VendorPayment {
    const state = readState();
    assertModuleEnabled(state, businessId, 'purchases');
    assertDemoPermission(state, businessId, 'purchases.write');
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const vp = state.vendorPayments.find((p) => p.id === vendorPaymentId && p.businessId === businessId);
    if (!vp) throw new Error('Vendor payment not found in active business.');
    if (vp.status !== 'recorded') throw new Error('Cannot allocate a reversed vendor payment.');

    const txDecimals = getEffectiveDecimalPlaces(vp.transactionCurrency, set.decimalPlacesOverride);
    const metrics = getVendorPaymentMetrics(
      vp,
      state.vendorPaymentRefunds.filter((r) => r.businessId === businessId),
      set.decimalPlacesOverride,
    );
    const available = new Decimal(metrics.availableToAllocate);
    const ledger = {
      vendorPayments: state.vendorPayments.filter((p) => p.businessId === businessId),
      vendorRefunds: state.vendorPaymentRefunds.filter((r) => r.businessId === businessId),
      vendorReturns: (state.vendorReturns ?? []).filter((r) => r.businessId === businessId),
    };

    const ts = nowIso();
    let addedTotal = new Decimal(0);
    const toAdd: VendorPaymentAllocation[] = [];
    const seen = new Set(vp.allocations.map((a) => a.purchaseBillId));

    for (const alloc of allocations) {
      if (seen.has(alloc.purchaseBillId)) {
        throw new Error('This vendor payment already has an allocation on one of the selected bills.');
      }
      seen.add(alloc.purchaseBillId);

      const allocRounded = roundToStorageString(alloc.allocatedAmount || '0', txDecimals, set.roundingMode);
      if (new Decimal(allocRounded).lte(0)) throw new Error('Allocation amount must be greater than zero.');

      const bill = state.purchaseBills.find((b) => b.id === alloc.purchaseBillId && b.businessId === businessId);
      if (!bill || bill.partyId !== vp.partyId || bill.status !== 'issued' || bill.transactionCurrency !== vp.transactionCurrency) {
        throw new Error('Invalid target purchase bill.');
      }

      const bal = derivePurchaseBillBalance(bill, ledger, undefined, set.decimalPlacesOverride);
      if (new Decimal(allocRounded).gt(bal.balanceDue)) {
        throw new Error(`Allocation exceeds remaining payable on bill ${bill.documentNumber}.`);
      }

      addedTotal = addedTotal.plus(allocRounded);
      if (addedTotal.gt(available)) {
        throw new Error('Allocations exceed remaining unallocated vendor payment credit.');
      }

      toAdd.push({
        id: makeId(),
        businessId,
        vendorPaymentId: vp.id,
        purchaseBillId: bill.id,
        allocatedAmount: allocRounded,
        createdAt: ts,
      });
    }

    if (toAdd.length === 0) throw new Error('At least one positive bill allocation is required.');
    vp.allocations.push(...toAdd);
    vp.updatedAt = ts;
    appendAudit(
      state,
      businessId,
      'allocate_vendor_payment',
      'vendor_payments',
      vp.id,
      `Allocated ${vp.transactionCurrency} ${addedTotal.toFixed(txDecimals)} from ${vp.documentNumber}`,
    );
    writeState(state);
    return vp;
  },

  recordVendorRefund(businessId: string, input: VendorPaymentRefundInput): VendorPaymentRefund {
    const state = readState();
    assertModuleEnabled(state, businessId, 'purchases');
    assertDemoPermission(state, businessId, 'purchases.write');
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;

    const cleanReason = input.reason.trim();
    if (!cleanReason) throw new Error('Vendor refund or reversal reason is required.');

    const vp = state.vendorPayments.find((p) => p.id === input.vendorPaymentId && p.businessId === businessId);
    if (!vp) throw new Error('Original vendor payment not found in active business.');
    if (vp.status === 'reversed') throw new Error(`Vendor payment ${vp.documentNumber} has already been reversed.`);

    const txDecimals = getEffectiveDecimalPlaces(vp.transactionCurrency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency);
    const refundAmtStr = roundToStorageString(input.amount || '0', txDecimals, set.roundingMode);
    const refundAmt = new Decimal(refundAmtStr);
    if (refundAmt.lte(0)) throw new Error('Vendor refund amount must be greater than zero.');

    const bizRefunds = state.vendorPaymentRefunds.filter((r) => r.businessId === businessId);
    const metrics = getVendorPaymentMetrics(vp, bizRefunds, set.decimalPlacesOverride);
    if (refundAmt.gt(metrics.availableToRefund)) {
      throw new Error(`Over-refund rejected: vendor refund (${refundAmtStr}) exceeds remaining refundable amount (${metrics.availableToRefund}).`);
    }

    const seenAllocIds = new Set<string>();
    let allocRefundSum = new Decimal(0);
    const ts = nowIso();
    const refundId = makeId();
    const builtAllocs = [];

    for (const raInput of input.refundAllocations) {
      if (seenAllocIds.has(raInput.originalAllocationId)) {
        throw new Error('Duplicate vendor refund allocation lines are not allowed.');
      }
      seenAllocIds.add(raInput.originalAllocationId);

      const amtStr = roundToStorageString(raInput.refundedAmount || '0', txDecimals, set.roundingMode);
      const amt = new Decimal(amtStr);
      if (amt.lte(0)) throw new Error('Each vendor refund allocation amount must be greater than zero.');

      const origAlloc = vp.allocations.find((a) => a.id === raInput.originalAllocationId);
      if (!origAlloc) throw new Error('Original vendor payment allocation not found.');

      const maxRemaining = getVendorAllocationRefundableRemaining(
        origAlloc,
        bizRefunds,
        vp.transactionCurrency,
        set.decimalPlacesOverride,
      );
      if (amt.gt(maxRemaining)) {
        throw new Error('Over-refund rejected: vendor allocation refund exceeds originally allocated bill payment.');
      }

      allocRefundSum = allocRefundSum.plus(amt);
      builtAllocs.push({
        id: makeId(),
        businessId,
        vendorPaymentRefundId: refundId,
        originalVendorPaymentAllocationId: origAlloc.id,
        purchaseBillId: origAlloc.purchaseBillId,
        refundedAmount: amtStr,
        createdAt: ts,
      });
    }

    if (allocRefundSum.gt(refundAmt)) {
      throw new Error('Allocated vendor refund breakdown exceeds total refund amount.');
    }
    const unallocRefund = refundAmt.minus(allocRefundSum);
    if (unallocRefund.gt(metrics.availableToAllocate)) {
      throw new Error('Unallocated vendor refund portion exceeds remaining unallocated vendor payment amount.');
    }

    const existingCount = bizRefunds.filter((r) => r.originalVendorPaymentId === vp.id).length;
    const refundNumber = `VRFD-${vp.documentNumber}-${String(existingCount + 1).padStart(2, '0')}`;
    const baseAmount = roundToStorageString(refundAmt.times(vp.exchangeRate), baseDecimals, set.roundingMode);

    const refund: VendorPaymentRefund = {
      id: refundId,
      businessId,
      refundNumber,
      originalVendorPaymentId: vp.id,
      refundType: input.refundType,
      refundDate: input.refundDate,
      amount: refundAmtStr,
      baseAmount,
      unallocatedRefundAmount: unallocRefund.toFixed(txDecimals),
      paymentMethod: input.paymentMethod,
      referenceNo: input.referenceNo?.trim() || null,
      reason: cleanReason,
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: ts,
      updatedAt: ts,
      allocations: builtAllocs,
    };

    state.vendorPaymentRefunds.unshift(refund);
    if (input.cashAccountId) {
      syncDemoCashMovementForSource(state, businessId, input.cashAccountId, {
        sourceType: 'vendor_refund',
        sourceId: refund.id,
        movementDate: refund.refundDate,
        movementType: 'vendor_refund_in',
        direction: 'in',
        currency: vp.transactionCurrency,
        amount: refund.amount,
        description: `Vendor Refund ${refundNumber}`,
        referenceNo: refund.referenceNo,
        clientRequestId: input.clientRequestId,
      });
    }
    if (input.refundType === 'reversal' && refundAmt.eq(metrics.availableToRefund)) {
      vp.status = 'reversed';
      vp.updatedAt = ts;
    }

    appendAudit(
      state,
      businessId,
      'record_vendor_refund',
      'vendor_payment_refunds',
      refund.id,
      `Recorded vendor ${input.refundType} ${refundNumber} (${vp.transactionCurrency} ${refundAmtStr}): ${cleanReason}`,
    );
    writeState(state);
    return refund;
  },

  voidVendorRefund(businessId: string, refundId: string, reason: string): VendorPaymentRefund {
    const state = readState();
    assertModuleEnabled(state, businessId, 'purchases');
    assertDemoPermission(state, businessId, 'purchases.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Void reason is required.');

    const refund = state.vendorPaymentRefunds.find((r) => r.id === refundId && r.businessId === businessId);
    if (!refund) throw new Error('Vendor refund not found in active business.');
    if (refund.status !== 'recorded') throw new Error('Only recorded vendor refunds can be voided.');

    const ts = nowIso();
    refund.status = 'voided';
    refund.voidedAt = ts;
    refund.voidReason = cleanReason;
    refund.updatedAt = ts;

    const vp = state.vendorPayments.find((p) => p.id === refund.originalVendorPaymentId && p.businessId === businessId);
    if (vp && vp.status === 'reversed') {
      vp.status = 'recorded';
      vp.updatedAt = ts;
    }

    voidDemoCashMovementForSource(state, businessId, 'vendor_refund', refund.id, `Source vendor refund voided: ${cleanReason}`);

    appendAudit(state, businessId, 'void_vendor_refund', 'vendor_payment_refunds', refund.id, `Voided ${refund.refundNumber}: ${cleanReason}`);
    writeState(state);
    return refund;
  },

  // General Operating Expenses
  listExpenseCategories(businessId: string): ExpenseCategory[] {
    return readState().expenseCategories.filter((c) => c.businessId === businessId && c.isActive);
  },

  createExpenseCategory(businessId: string, name: string, description?: string): ExpenseCategory {
    const state = readState();
    assertModuleEnabled(state, businessId, 'expenses');
    assertDemoPermission(state, businessId, 'expenses.write');
    const clean = name.trim();
    if (!clean) throw new Error('Expense category name is required.');
    const existing = state.expenseCategories.find(
      (c) => c.businessId === businessId && c.name.toLowerCase() === clean.toLowerCase(),
    );
    if (existing) throw new Error('Expense category with this name already exists.');
    const cat: ExpenseCategory = { id: makeId(), businessId, name: clean, description: description?.trim() || null, isActive: true };
    state.expenseCategories.push(cat);
    appendAudit(state, businessId, 'create_expense_category', 'expense_categories', cat.id, `Added expense category ${clean}`);
    writeState(state);
    return cat;
  },

  queryExpenses(businessId: string, params: ExpenseQueryParams = {}): PaginatedResult<Expense> {
    const state = readState();
    let list = state.expenses.filter((e) => e.businessId === businessId);
    if (params.status && params.status !== 'all') list = list.filter((e) => e.status === params.status);
    if (params.source && params.source !== 'all') {
      list = list.filter((e) => (e.source ?? 'general') === params.source);
    }
    if (params.dailyRegisterId) list = list.filter((e) => e.dailyRegisterId === params.dailyRegisterId);
    if (params.dailyRegisterIds !== undefined) {
      const idSet = new Set(params.dailyRegisterIds);
      list = list.filter((e) => e.dailyRegisterId != null && idSet.has(e.dailyRegisterId));
    }
    if (params.categoryId && params.categoryId !== 'all') list = list.filter((e) => e.categoryId === params.categoryId);
    if (params.partyId && params.partyId !== 'all') list = list.filter((e) => e.partyId === params.partyId);
    if (params.dateFrom) list = list.filter((e) => e.expenseDate >= params.dateFrom!);
    if (params.dateTo) list = list.filter((e) => e.expenseDate <= params.dateTo!);
    if (params.search?.trim()) {
      const qLower = params.search.trim().toLowerCase();
      list = list.filter((e) => {
        const cat = state.expenseCategories.find((c) => c.id === e.categoryId);
        const party = e.partyId ? state.parties.find((p) => p.id === e.partyId) : null;
        return (
          e.documentNumber.toLowerCase().includes(qLower) ||
          e.description.toLowerCase().includes(qLower) ||
          (e.referenceNo?.toLowerCase().includes(qLower) ?? false) ||
          (e.payeeName?.toLowerCase().includes(qLower) ?? false) ||
          (e.notes?.toLowerCase().includes(qLower) ?? false) ||
          (cat?.name.toLowerCase().includes(qLower) ?? false) ||
          (party?.displayName.toLowerCase().includes(qLower) ?? false)
        );
      });
    }
    list.sort((a, b) => b.expenseDate.localeCompare(a.expenseDate) || b.createdAt.localeCompare(a.createdAt));

    const pageSize = params.pageSize ?? 15;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;
    return { items: list.slice(start, start + pageSize), total, page, pageSize, totalPages };
  },

  recordExpense(businessId: string, input: ExpenseInput): Expense {
    const state = readState();
    assertModuleEnabled(state, businessId, 'expenses');
    assertDemoPermission(state, businessId, 'expenses.write');
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;

    const cleanDesc = input.description.trim();
    if (!cleanDesc) throw new Error('Expense description is required.');
    const cat = state.expenseCategories.find((c) => c.id === input.categoryId && c.businessId === businessId);
    if (!cat) throw new Error('Expense category not found in active business.');
    if (input.partyId) {
      const party = state.parties.find((p) => p.id === input.partyId && p.businessId === businessId && p.deletedAt === null);
      if (!party) throw new Error('Vendor/party not found in active business.');
    }

    const currency = input.transactionCurrency || biz.defaultCurrency;
    const txDecimals = getEffectiveDecimalPlaces(currency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency);
    const exRate = new Decimal(input.exchangeRate || 1);
    if (exRate.lte(0)) throw new Error('Exchange rate must be greater than zero.');

    const sub = roundToStorageString(input.subtotal || '0', txDecimals, set.roundingMode);
    const tax = roundToStorageString(input.taxAmount || '0', txDecimals, set.roundingMode);
    const tot = roundToStorageString(new Decimal(sub).plus(tax), txDecimals, set.roundingMode);
    if (new Decimal(tot).lte(0)) throw new Error('Expense total must be greater than zero.');
    const baseTot = roundToStorageString(new Decimal(tot).times(exRate), baseDecimals, set.roundingMode);

    const taxRate = input.taxRateId
      ? state.taxRates.find((t) => t.id === input.taxRateId && t.businessId === businessId)
      : null;

    const docNumber = consumeNextDocumentNumber(state, businessId, 'expense');
    const ts = nowIso();
    const exp: Expense = {
      id: makeId(),
      businessId,
      documentNumber: docNumber,
      categoryId: cat.id,
      partyId: input.partyId || null,
      expenseDate: input.expenseDate,
      paymentMethod: input.paymentMethod,
      referenceNo: input.referenceNo?.trim() || null,
      transactionCurrency: currency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: exRate.toFixed(8),
      subtotal: sub,
      taxRateId: taxRate?.id ?? null,
      taxRateName: taxRate?.name ?? null,
      taxAmount: tax,
      totalAmount: tot,
      baseTotalAmount: baseTot,
      description: cleanDesc,
      receiptFileName: input.receiptFileName ?? input.receiptFile?.name ?? null,
      receiptStoragePath: input.receiptStoragePath ?? null,
      status: 'recorded',
      source: 'general',
      dailyRegisterId: null,
      payeeName: input.payeeName?.trim() || null,
      notes: input.notes?.trim() || null,
      voidedAt: null,
      voidReason: null,
      createdAt: ts,
      updatedAt: ts,
    };

    state.expenses.unshift(exp);
    if (input.cashAccountId) {
      syncDemoCashMovementForSource(state, businessId, input.cashAccountId, {
        sourceType: 'expense',
        sourceId: exp.id,
        movementDate: exp.expenseDate,
        movementType: 'expense',
        direction: 'out',
        currency: exp.transactionCurrency,
        amount: exp.totalAmount,
        description: `Expense ${docNumber}: ${cleanDesc}`,
        referenceNo: exp.referenceNo,
        clientRequestId: input.clientRequestId,
      });
    }
    appendAudit(state, businessId, 'record_expense', 'expenses', exp.id, `Recorded expense ${docNumber} (${currency} ${tot}): ${cleanDesc}`);
    writeState(state);
    return exp;
  },

  voidExpense(businessId: string, expenseId: string, reason: string): Expense {
    const state = readState();
    assertModuleEnabled(state, businessId, 'expenses');
    assertDemoPermission(state, businessId, 'expenses.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Void reason is required.');

    const exp = state.expenses.find((e) => e.id === expenseId && e.businessId === businessId);
    if (!exp) throw new Error('Expense not found in active business.');
    if (exp.status !== 'recorded') throw new Error('Only recorded expenses can be voided.');

    const ts = nowIso();
    exp.status = 'voided';
    exp.voidedAt = ts;
    exp.voidReason = cleanReason;
    exp.updatedAt = ts;

    voidDemoCashMovementForSource(state, businessId, 'expense', exp.id, `Source expense voided: ${cleanReason}`);

    appendAudit(state, businessId, 'void_expense', 'expenses', exp.id, `Voided expense ${exp.documentNumber}: ${cleanReason}`);
    writeState(state);
    return exp;
  },

  listDailyExpenseRegisters(businessId: string, registerDate?: string): DailyExpenseRegister[] {
    const state = readState();
    let list = (state.dailyExpenseRegisters ?? []).filter((r) => r.businessId === businessId);
    if (registerDate) list = list.filter((r) => r.registerDate === registerDate);
    return [...list]
      .sort((a, b) => b.registerDate.localeCompare(a.registerDate) || b.createdAt.localeCompare(a.createdAt))
      .map((reg) => {
        if (reg.createdByLabel) return reg;
        const audit = state.auditLogs.find(
          (a) =>
            a.businessId === businessId &&
            a.entityType === 'daily_expense_registers' &&
            a.entityId === reg.id,
        );
        return {
          ...reg,
          createdByLabel: audit?.actorLabel ?? 'Demo Owner',
        };
      });
  },

  saveDailyExpenseRegister(
    businessId: string,
    input: SaveDailyExpenseRegisterInput,
  ): SaveDailyExpenseRegisterResult {
    const state = readState();
    assertModuleEnabled(state, businessId, 'expenses');
    assertDemoPermission(state, businessId, 'expenses.write');

    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Active business not found.');

    const cleanDate = (input.registerDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw new Error('Register date must be a valid YYYY-MM-DD date.');
    }

    const cleanClientReqId = input.clientRequestId?.trim() || null;
    if (cleanClientReqId) {
      const existingReg = (state.dailyExpenseRegisters ?? []).find(
        (r) => r.businessId === businessId && r.clientRequestId === cleanClientReqId,
      );
      if (existingReg) {
        const existingExpenses = state.expenses.filter(
          (e) => e.businessId === businessId && e.dailyRegisterId === existingReg.id,
        );
        return {
          register: existingReg,
          expenses: existingExpenses,
          idempotentReplay: true,
        };
      }
    }

    if (!Array.isArray(input.rows) || input.rows.length === 0) {
      throw new Error('Add at least one daily expense row before saving.');
    }

    const validMethods: PaymentMethod[] = ['bank_transfer', 'cash', 'card', 'cheque', 'online', 'other'];
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency, set.decimalPlacesOverride);

    // Pass 1: Validate every row completely before mutating any state or consuming document numbers.
    const validated: Array<{
      expenseDate: string;
      description: string;
      categoryId: string;
      payeeName: string | null;
      amount: string;
      paymentMethod: PaymentMethod;
      referenceNo: string | null;
      notes: string | null;
    }> = [];

    for (let i = 0; i < input.rows.length; i += 1) {
      const row = input.rows[i];
      const rowNo = i + 1;
      const rowDate = (row.expenseDate || cleanDate).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rowDate)) {
        throw new Error(`Row ${rowNo}: Invalid expense date.`);
      }
      const desc = (row.description || '').trim();
      if (!desc) {
        throw new Error(`Row ${rowNo}: Description is required.`);
      }
      const cat = state.expenseCategories.find(
        (c) => c.businessId === businessId && c.id === row.categoryId && c.isActive,
      );
      if (!cat) {
        throw new Error(`Row ${rowNo}: Choose a valid active expense category.`);
      }
      let amtDec: Decimal;
      try {
        amtDec = new Decimal((row.amount || '').trim());
      } catch {
        throw new Error(`Row ${rowNo}: Amount must be a valid number.`);
      }
      if (!amtDec.isFinite() || amtDec.lte(0)) {
        throw new Error(`Row ${rowNo}: Amount must be greater than zero.`);
      }
      const roundedAmt = roundToStorageString(amtDec, baseDecimals, set.roundingMode);
      if (new Decimal(roundedAmt).lte(0)) {
        throw new Error(`Row ${rowNo}: Amount rounds to zero in ${biz.defaultCurrency}.`);
      }
      const method: PaymentMethod = validMethods.includes(row.paymentMethod) ? row.paymentMethod : 'cash';

      validated.push({
        expenseDate: rowDate,
        description: desc,
        categoryId: cat.id,
        payeeName: row.payeeName?.trim() || null,
        amount: roundedAmt,
        paymentMethod: method,
        referenceNo: row.referenceNo?.trim() || null,
        notes: row.notes?.trim() || null,
      });
    }

    // Pass 2: Atomic in-memory creation + single writeState.
    const ts = nowIso();
    const actorRole = getDemoActorRole(state, businessId);
    const register: DailyExpenseRegister = {
      id: makeId(),
      businessId,
      registerDate: cleanDate,
      currency: biz.defaultCurrency,
      notes: input.notes?.trim() || null,
      status: 'saved',
      clientRequestId: cleanClientReqId,
      entryCount: validated.length,
      createdByLabel: ROLE_LABELS[actorRole] ?? 'Demo Owner',
      createdAt: ts,
      updatedAt: ts,
    };

    if (!Array.isArray(state.dailyExpenseRegisters)) state.dailyExpenseRegisters = [];
    state.dailyExpenseRegisters.unshift(register);

    const createdExpenses: Expense[] = [];
    let batchTotal = new Decimal(0);

    for (const v of validated) {
      const docNumber = consumeNextDocumentNumber(state, businessId, 'expense');
      const exp: Expense = {
        id: makeId(),
        businessId,
        documentNumber: docNumber,
        categoryId: v.categoryId,
        partyId: null,
        expenseDate: v.expenseDate,
        paymentMethod: v.paymentMethod,
        referenceNo: v.referenceNo,
        transactionCurrency: biz.defaultCurrency,
        baseCurrency: biz.defaultCurrency,
        exchangeRate: '1.00000000',
        subtotal: v.amount,
        taxRateId: null,
        taxRateName: null,
        taxAmount: roundToStorageString(0, baseDecimals, set.roundingMode),
        totalAmount: v.amount,
        baseTotalAmount: v.amount,
        description: v.description,
        receiptFileName: null,
        receiptStoragePath: null,
        status: 'recorded',
        source: 'daily_register',
        dailyRegisterId: register.id,
        payeeName: v.payeeName,
        notes: v.notes,
        voidedAt: null,
        voidReason: null,
        createdAt: ts,
        updatedAt: ts,
      };
      createdExpenses.push(exp);
      state.expenses.unshift(exp);
      batchTotal = batchTotal.plus(v.amount);
    }

    const totalFormatted = roundToStorageString(batchTotal, baseDecimals, set.roundingMode);
    appendAudit(
      state,
      businessId,
      'save_daily_expense_register',
      'daily_expense_registers',
      register.id,
      `Saved daily expense register for ${cleanDate} (${createdExpenses.length} entries, ${biz.defaultCurrency} ${totalFormatted})`,
    );
    writeState(state);

    return {
      register,
      expenses: createdExpenses,
      idempotentReplay: false,
    };
  },

  getPartyLedgerSummary(businessId: string): Record<string, PartyLedgerSummary> {
    const state = readState();
    const set = state.settings.find((s) => s.businessId === businessId);
    const invBalances = this.getInvoiceBalances(businessId);
    const billBalances = this.getPurchaseBillBalances(businessId);
    const map: Record<string, PartyLedgerSummary> = {};

    const ensure = (partyId: string): PartyLedgerSummary => {
      if (!map[partyId]) {
        map[partyId] = { partyId, customerReceivableByCurrency: {}, vendorPayableByCurrency: {} };
      }
      return map[partyId];
    };

    for (const inv of state.invoices) {
      if (inv.businessId !== businessId || inv.status !== 'issued' || !inv.partyId) continue;
      const bal = invBalances[inv.id];
      if (!bal || new Decimal(bal.balanceDue).lte(0)) continue;
      const entry = ensure(inv.partyId);
      const decimals = getEffectiveDecimalPlaces(inv.transactionCurrency, set?.decimalPlacesOverride);
      const prev = new Decimal(entry.customerReceivableByCurrency[inv.transactionCurrency] || 0);
      entry.customerReceivableByCurrency[inv.transactionCurrency] = prev.plus(bal.balanceDue).toFixed(decimals);
    }

    for (const bill of state.purchaseBills) {
      if (bill.businessId !== businessId || bill.status !== 'issued') continue;
      const bal = billBalances[bill.id];
      if (!bal || new Decimal(bal.balanceDue).lte(0)) continue;
      const entry = ensure(bill.partyId);
      const decimals = getEffectiveDecimalPlaces(bill.transactionCurrency, set?.decimalPlacesOverride);
      const prev = new Decimal(entry.vendorPayableByCurrency[bill.transactionCurrency] || 0);
      entry.vendorPayableByCurrency[bill.transactionCurrency] = prev.plus(dueSafe(bal.balanceDue)).toFixed(decimals);
    }

    return map;
  },

  // Stage 4 — Projects, Linked Invoices/Expenses, Categorized Costs & Business Reports
  queryProjects(businessId: string, params: ProjectQueryParams = {}): PaginatedResult<Project> {
    const state = readState();
    let list = state.projects.filter((p) => p.businessId === businessId && p.deletedAt === null);
    if (params.status && params.status !== 'all') list = list.filter((p) => p.status === params.status);
    if (params.partyId && params.partyId !== 'all') list = list.filter((p) => p.partyId === params.partyId);
    if (params.search?.trim()) {
      const qLower = params.search.trim().toLowerCase();
      list = list.filter((p) => {
        const customer = p.partyId ? state.parties.find((pt) => pt.id === p.partyId) : null;
        return (
          p.projectCode.toLowerCase().includes(qLower) ||
          p.name.toLowerCase().includes(qLower) ||
          (p.description?.toLowerCase().includes(qLower) ?? false) ||
          (customer?.displayName.toLowerCase().includes(qLower) ?? false) ||
          (p.recipientSnapshot?.displayName?.toLowerCase().includes(qLower) ?? false) ||
          (p.recipientSnapshot?.legalName?.toLowerCase().includes(qLower) ?? false) ||
          (p.recipientSnapshot?.email?.toLowerCase().includes(qLower) ?? false) ||
          (p.recipientSnapshot?.phone?.toLowerCase().includes(qLower) ?? false)
        );
      });
    }
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));

    const pageSize = params.pageSize ?? 20;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;
    return { items: list.slice(start, start + pageSize), total, page, pageSize, totalPages };
  },

  getProject(businessId: string, projectId: string): Project | null {
    return readState().projects.find((p) => p.id === projectId && p.businessId === businessId && p.deletedAt === null) ?? null;
  },

  saveProject(businessId: string, input: ProjectInput, projectId?: string): Project {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;

    const cleanName = input.name.trim();
    if (!cleanName) throw new Error('Project name is required.');
    const resolvedPartyId = input.partyId?.trim() || null;
    const hasRecipientInput = input.recipientSnapshot !== undefined && input.recipientSnapshot !== null;
    if (resolvedPartyId && hasRecipientInput) {
      throw new Error('Choose either a saved customer or a one-time customer, not both.');
    }
    let resolvedRecipientSnapshot: OneTimeRecipientSnapshot | null = null;
    if (resolvedPartyId) {
      const party = state.parties.find((pt) => pt.id === resolvedPartyId && pt.businessId === businessId && pt.deletedAt === null);
      if (!party) throw new Error('Customer not found in active business.');
    } else if (hasRecipientInput) {
      const cleanRec = normalizeOneTimeRecipient(input.recipientSnapshot);
      if (cleanRec.email && !isValidEmail(cleanRec.email)) {
        throw new Error('Enter a valid email address or leave Email blank.');
      }
      resolvedRecipientSnapshot = cleanRec;
    }

    const currency = input.currency || biz.defaultCurrency;
    const decimals = getEffectiveDecimalPlaces(currency, set.decimalPlacesOverride);
    const exRate = new Decimal(input.exchangeRate || 1);
    if (exRate.lte(0)) throw new Error('Exchange rate must be greater than zero.');
    const contractValDec = new Decimal(input.contractValue ?? '0');
    const estRevDec = new Decimal(input.estimatedRevenue || 0);
    const estCostDec = new Decimal(input.estimatedCost || 0);
    if (contractValDec.lt(0)) throw new Error('Contract value cannot be negative.');
    if (estRevDec.lt(0) || estCostDec.lt(0)) throw new Error('Estimated revenue and cost cannot be negative.');

    const contractValue = roundToStorageString(contractValDec, decimals, set.roundingMode);
    const estRevenue = roundToStorageString(estRevDec, decimals, set.roundingMode);
    const estCost = roundToStorageString(estCostDec, decimals, set.roundingMode);
    const ts = nowIso();

    if (projectId) {
      const existing = state.projects.find((p) => p.id === projectId && p.businessId === businessId && p.deletedAt === null);
      if (!existing) throw new Error('Project not found in active business.');
      const nextCode = input.projectCode?.trim() || existing.projectCode;
      if (
        nextCode !== existing.projectCode &&
        state.projects.some(
          (p) => p.businessId === businessId && p.id !== projectId && p.deletedAt === null && p.projectCode === nextCode,
        )
      ) {
        throw new Error(`Project code "${nextCode}" is already in use.`);
      }
      existing.projectCode = nextCode;
      existing.name = cleanName;
      existing.description = input.description?.trim() || null;
      existing.partyId = resolvedPartyId;
      existing.recipientSnapshot = resolvedRecipientSnapshot;
      existing.status = input.status;
      existing.startDate = input.startDate || null;
      existing.targetEndDate = input.targetEndDate || null;
      existing.actualEndDate = input.actualEndDate || null;
      existing.currency = currency;
      existing.exchangeRate = exRate.toFixed(8);
      existing.contractValue = contractValue;
      existing.contractDate = input.contractDate || null;
      existing.estimatedRevenue = estRevenue;
      existing.estimatedCost = estCost;
      existing.notes = input.notes?.trim() || null;
      existing.updatedAt = ts;
      appendAudit(state, businessId, 'update_project', 'projects', existing.id, `Updated project ${existing.projectCode} · ${existing.name}`);
      writeState(state);
      return existing;
    }

    const code = input.projectCode?.trim() || consumeNextDocumentNumber(state, businessId, 'project');
    if (state.projects.some((p) => p.businessId === businessId && p.deletedAt === null && p.projectCode === code)) {
      throw new Error(`Project code "${code}" is already in use.`);
    }

    const created: Project = {
      id: makeId(),
      businessId,
      projectCode: code,
      name: cleanName,
      description: input.description?.trim() || null,
      partyId: resolvedPartyId,
      recipientSnapshot: resolvedRecipientSnapshot,
      status: input.status || 'planned',
      startDate: input.startDate || null,
      targetEndDate: input.targetEndDate || null,
      actualEndDate: input.actualEndDate || null,
      currency,
      exchangeRate: exRate.toFixed(8),
      contractValue,
      contractDate: input.contractDate || null,
      estimatedRevenue: estRevenue,
      estimatedCost: estCost,
      notes: input.notes?.trim() || null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    };
    state.projects.unshift(created);
    appendAudit(state, businessId, 'create_project', 'projects', created.id, `Created project ${created.projectCode} · ${created.name}`);
    writeState(state);
    return created;
  },

  deleteProject(businessId: string, projectId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const existing = state.projects.find((p) => p.id === projectId && p.businessId === businessId && p.deletedAt === null);
    if (!existing) throw new Error('Project not found in active business.');
    existing.deletedAt = nowIso();
    existing.updatedAt = existing.deletedAt;
    appendAudit(state, businessId, 'archive_project', 'projects', existing.id, `Archived project ${existing.projectCode}`);
    writeState(state);
  },

  listProjectInvoices(businessId: string, projectId?: string): ProjectInvoiceLink[] {
    return readState().projectInvoices.filter(
      (l) => l.businessId === businessId && (!projectId || l.projectId === projectId),
    );
  },

  linkProjectInvoice(businessId: string, projectId: string, invoiceId: string, notes?: string): ProjectInvoiceLink {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const proj = state.projects.find((p) => p.id === projectId && p.businessId === businessId && p.deletedAt === null);
    if (!proj) throw new Error('Project not found in active business.');
    const inv = state.invoices.find((i) => i.id === invoiceId && i.businessId === businessId);
    if (!inv) throw new Error('Invoice not found in active business.');
    const existing = state.projectInvoices.find((l) => l.businessId === businessId && l.invoiceId === invoiceId);
    if (existing) {
      throw new Error('This invoice is already linked to a project.');
    }
    const link: ProjectInvoiceLink = {
      id: makeId(),
      businessId,
      projectId,
      invoiceId,
      notes: notes?.trim() || null,
      createdAt: nowIso(),
    };
    state.projectInvoices.push(link);
    appendAudit(
      state,
      businessId,
      'link_project_invoice',
      'project_invoices',
      link.id,
      `Linked invoice ${inv.documentNumber || 'Draft'} to project ${proj.projectCode}`,
    );
    writeState(state);
    return link;
  },

  unlinkProjectInvoice(businessId: string, projectId: string, invoiceId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const idx = state.projectInvoices.findIndex(
      (l) => l.businessId === businessId && l.projectId === projectId && l.invoiceId === invoiceId,
    );
    if (idx === -1) throw new Error('Project invoice link not found.');
    const [removed] = state.projectInvoices.splice(idx, 1);
    state.projectMilestoneInvoices = state.projectMilestoneInvoices.filter(
      (l) => !(l.businessId === businessId && l.projectId === projectId && l.invoiceId === invoiceId),
    );
    appendAudit(
      state,
      businessId,
      'unlink_project_invoice',
      'project_invoices',
      removed.id,
      `Unlinked invoice from project`,
    );
    writeState(state);
  },

  listProjectCosts(businessId: string, projectId?: string): ProjectCost[] {
    return readState()
      .projectCosts.filter((c) => c.businessId === businessId && (!projectId || c.projectId === projectId))
      .sort((a, b) => b.costDate.localeCompare(a.costDate) || b.createdAt.localeCompare(a.createdAt));
  },

  recordProjectCost(businessId: string, input: ProjectCostInput): ProjectCost {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;

    const proj = state.projects.find((p) => p.id === input.projectId && p.businessId === businessId && p.deletedAt === null);
    if (!proj) throw new Error('Project not found in active business.');
    const cleanDesc = input.description.trim();
    if (!cleanDesc) throw new Error('Project cost description is required.');
    if (input.partyId && !state.parties.some((pt) => pt.id === input.partyId && pt.businessId === businessId && pt.deletedAt === null)) {
      throw new Error('Vendor/party not found in active business.');
    }
    if (input.purchaseBillId && !state.purchaseBills.some((b) => b.id === input.purchaseBillId && b.businessId === businessId)) {
      throw new Error('Purchase bill not found in active business.');
    }

    const currency = input.transactionCurrency || biz.defaultCurrency;
    const txDecimals = getEffectiveDecimalPlaces(currency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency, set.decimalPlacesOverride);
    const exRate = new Decimal(input.exchangeRate || 1);
    if (exRate.lte(0)) throw new Error('Exchange rate must be greater than zero.');

    const roundedAmt = roundToStorageString(input.amount || '0', txDecimals, set.roundingMode);
    if (new Decimal(roundedAmt).lte(0)) throw new Error('Project cost amount must be greater than zero.');
    const baseAmount = roundToStorageString(new Decimal(roundedAmt).times(exRate), baseDecimals, set.roundingMode);
    const ts = nowIso();

    const cost: ProjectCost = {
      id: makeId(),
      businessId,
      projectId: proj.id,
      costCategory: input.costCategory,
      costDate: input.costDate,
      description: cleanDesc,
      partyId: input.partyId || null,
      purchaseBillId: input.purchaseBillId || null,
      referenceNo: input.referenceNo?.trim() || null,
      transactionCurrency: currency,
      baseCurrency: biz.defaultCurrency,
      exchangeRate: exRate.toFixed(8),
      amount: roundedAmt,
      baseAmount,
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: ts,
      updatedAt: ts,
    };
    state.projectCosts.unshift(cost);
    appendAudit(
      state,
      businessId,
      'record_project_cost',
      'project_costs',
      cost.id,
      `Recorded ${input.costCategory} cost (${currency} ${roundedAmt}) on ${proj.projectCode}`,
    );
    writeState(state);
    return cost;
  },

  voidProjectCost(businessId: string, projectCostId: string, reason: string): ProjectCost {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Void reason is required.');

    const cost = state.projectCosts.find((c) => c.id === projectCostId && c.businessId === businessId);
    if (!cost) throw new Error('Project cost not found in active business.');
    if (cost.status !== 'recorded') throw new Error('Only recorded project costs can be voided.');

    const ts = nowIso();
    cost.status = 'voided';
    cost.voidedAt = ts;
    cost.voidReason = cleanReason;
    cost.updatedAt = ts;
    appendAudit(state, businessId, 'void_project_cost', 'project_costs', cost.id, `Voided project cost: ${cleanReason}`);
    writeState(state);
    return cost;
  },

  listProjectExpenses(businessId: string, projectId?: string): ProjectExpenseLink[] {
    return readState().projectExpenses.filter(
      (l) => l.businessId === businessId && (!projectId || l.projectId === projectId),
    );
  },

  linkProjectExpense(businessId: string, projectId: string, expenseId: string, notes?: string): ProjectExpenseLink {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const proj = state.projects.find((p) => p.id === projectId && p.businessId === businessId && p.deletedAt === null);
    if (!proj) throw new Error('Project not found in active business.');
    const exp = state.expenses.find((e) => e.id === expenseId && e.businessId === businessId && e.status === 'recorded');
    if (!exp) throw new Error('Active recorded expense not found in active business.');
    if (state.projectExpenses.some((l) => l.businessId === businessId && l.expenseId === expenseId)) {
      throw new Error('This expense is already linked to a project.');
    }
    const link: ProjectExpenseLink = {
      id: makeId(),
      businessId,
      projectId,
      expenseId,
      notes: notes?.trim() || null,
      createdAt: nowIso(),
    };
    state.projectExpenses.push(link);
    appendAudit(
      state,
      businessId,
      'link_project_expense',
      'project_expenses',
      link.id,
      `Linked expense ${exp.documentNumber} to project ${proj.projectCode}`,
    );
    writeState(state);
    return link;
  },

  unlinkProjectExpense(businessId: string, projectId: string, expenseId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const idx = state.projectExpenses.findIndex(
      (l) => l.businessId === businessId && l.projectId === projectId && l.expenseId === expenseId,
    );
    if (idx === -1) throw new Error('Project expense link not found.');
    const [removed] = state.projectExpenses.splice(idx, 1);
    appendAudit(state, businessId, 'unlink_project_expense', 'project_expenses', removed.id, `Unlinked expense from project`);
    writeState(state);
  },

  listProjectDocuments(businessId: string, projectId: string): ProjectDocumentRecord[] {
    return readState().projectDocuments.filter((d) => d.businessId === businessId && d.projectId === projectId);
  },

  addProjectDocument(businessId: string, input: ProjectDocumentInput): ProjectDocumentRecord {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const proj = state.projects.find((p) => p.id === input.projectId && p.businessId === businessId && p.deletedAt === null);
    if (!proj) throw new Error('Project not found in active business.');
    const title = input.title.trim();
    if (!title) throw new Error('Document title is required.');

    const rec: ProjectDocumentRecord = {
      id: makeId(),
      businessId,
      projectId: proj.id,
      title,
      documentType: input.documentType,
      fileName: input.fileName.trim() || `${title}.txt`,
      mimeType: input.mimeType || 'application/octet-stream',
      fileSizeBytes: Math.max(0, Number(input.fileSizeBytes || 0)),
      storagePath: null,
      notes: input.notes?.trim() || null,
      createdAt: nowIso(),
    };
    state.projectDocuments.unshift(rec);
    appendAudit(state, businessId, 'add_project_document', 'project_documents', rec.id, `Attached document "${title}" to ${proj.projectCode}`);
    writeState(state);
    return rec;
  },

  deleteProjectDocument(businessId: string, documentId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const idx = state.projectDocuments.findIndex((d) => d.id === documentId && d.businessId === businessId);
    if (idx === -1) throw new Error('Project document not found in active business.');
    const [removed] = state.projectDocuments.splice(idx, 1);
    appendAudit(state, businessId, 'delete_project_document', 'project_documents', removed.id, `Removed project document "${removed.title}"`);
    writeState(state);
  },

  getProjectProfitability(businessId: string, projectId?: string): Record<string, ProjectProfitabilitySummary> {
    const state = readState();
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) return {};

    const invBalances = this.getInvoiceBalances(businessId);
    const bizInvoices = state.invoices.filter((i) => i.businessId === businessId);
    const bizInvLinks = state.projectInvoices.filter((l) => l.businessId === businessId);
    const bizCosts = state.projectCosts.filter((c) => c.businessId === businessId);
    const bizExpLinks = state.projectExpenses.filter((l) => l.businessId === businessId);
    const bizExpenses = state.expenses.filter((e) => e.businessId === businessId);
    const bizMilestones = state.projectMilestones.filter((m) => m.businessId === businessId);
    const bizMsLinks = state.projectMilestoneInvoices.filter((l) => l.businessId === businessId);

    const out: Record<string, ProjectProfitabilitySummary> = {};
    const targetProjects = state.projects.filter(
      (p) => p.businessId === businessId && p.deletedAt === null && (!projectId || p.id === projectId),
    );
    for (const proj of targetProjects) {
      out[proj.id] = deriveProjectProfitability({
        project: proj,
        baseCurrency: biz.defaultCurrency,
        roundingMode: set.roundingMode,
        decimalPlacesOverride: set.decimalPlacesOverride,
        invoiceLinks: bizInvLinks,
        invoices: bizInvoices,
        invoiceBalances: invBalances,
        projectCosts: bizCosts,
        expenseLinks: bizExpLinks,
        expenses: bizExpenses,
        milestones: bizMilestones,
        milestoneInvoiceLinks: bizMsLinks,
      });
    }
    return out;
  },

  listProjectMilestones(businessId: string, projectId?: string): ProjectMilestone[] {
    return readState()
      .projectMilestones.filter(
        (m) => m.businessId === businessId && (!projectId || m.projectId === projectId),
      )
      .sort((a, b) => a.displayOrder - b.displayOrder || a.createdAt.localeCompare(b.createdAt));
  },

  saveProjectMilestone(
    businessId: string,
    input: ProjectMilestoneInput,
    milestoneId?: string,
  ): ProjectMilestone {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const proj = state.projects.find(
      (p) => p.id === input.projectId && p.businessId === businessId && p.deletedAt === null,
    );
    if (!proj) throw new Error('Project not found in active business.');
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error('Milestone name is required.');
    if (input.amountType !== 'percent' && input.amountType !== 'fixed') {
      throw new Error('Milestone amount type must be percent or fixed.');
    }

    const plannedAmount = computeMilestonePlannedAmount({
      amountType: input.amountType,
      percentageValue: input.percentageValue,
      fixedAmount: input.fixedAmount,
      contractValue: proj.contractValue,
      currency: proj.currency,
      roundingMode: set.roundingMode,
      decimalPlacesOverride: set.decimalPlacesOverride,
    });
    const pctValue =
      input.amountType === 'percent' ? new Decimal(input.percentageValue || 0).toFixed(4) : null;
    const fixedValue = input.amountType === 'fixed' ? plannedAmount : null;
    const ts = nowIso();

    if (milestoneId) {
      const existing = state.projectMilestones.find(
        (m) => m.id === milestoneId && m.businessId === businessId && m.projectId === proj.id,
      );
      if (!existing) throw new Error('Billing milestone not found in active project.');

      const hasIssued = state.projectMilestoneInvoices.some((l) => {
        if (l.businessId !== businessId || l.milestoneId !== milestoneId) return false;
        const inv = state.invoices.find((i) => i.id === l.invoiceId && i.businessId === businessId);
        return inv?.status === 'issued';
      });
      if (
        hasIssued &&
        (existing.amountType !== input.amountType ||
          existing.plannedAmount !== plannedAmount ||
          existing.percentageValue !== pctValue)
      ) {
        throw new Error(
          'Cannot change the amount of a milestone linked to issued invoices. Add an adjustment milestone instead.',
        );
      }

      existing.name = cleanName;
      existing.description = input.description?.trim() || null;
      existing.amountType = input.amountType;
      existing.percentageValue = pctValue;
      existing.fixedAmount = fixedValue;
      existing.plannedAmount = plannedAmount;
      existing.expectedInvoiceDate = input.expectedInvoiceDate || null;
      existing.expectedPaymentDate = input.expectedPaymentDate || null;
      if (typeof input.displayOrder === 'number' && input.displayOrder >= 0) {
        existing.displayOrder = input.displayOrder;
      }
      existing.notes = input.notes?.trim() || null;
      existing.updatedAt = ts;
      appendAudit(
        state,
        businessId,
        'update_project_milestone',
        'project_milestones',
        existing.id,
        `Updated milestone "${existing.name}" (${proj.currency} ${existing.plannedAmount}) on ${proj.projectCode}`,
      );
      writeState(state);
      return existing;
    }

    const existingForProj = state.projectMilestones.filter(
      (m) => m.businessId === businessId && m.projectId === proj.id,
    );
    const maxOrder = existingForProj.reduce((max, m) => Math.max(max, m.displayOrder), -1);
    const created: ProjectMilestone = {
      id: makeId(),
      businessId,
      projectId: proj.id,
      name: cleanName,
      description: input.description?.trim() || null,
      amountType: input.amountType,
      percentageValue: pctValue,
      fixedAmount: fixedValue,
      plannedAmount,
      expectedInvoiceDate: input.expectedInvoiceDate || null,
      expectedPaymentDate: input.expectedPaymentDate || null,
      displayOrder:
        typeof input.displayOrder === 'number' && input.displayOrder >= 0
          ? input.displayOrder
          : maxOrder + 1,
      notes: input.notes?.trim() || null,
      createdAt: ts,
      updatedAt: ts,
    };
    state.projectMilestones.push(created);
    appendAudit(
      state,
      businessId,
      'create_project_milestone',
      'project_milestones',
      created.id,
      `Created milestone "${created.name}" (${proj.currency} ${created.plannedAmount}) on ${proj.projectCode}`,
    );
    writeState(state);
    return created;
  },

  deleteProjectMilestone(businessId: string, projectId: string, milestoneId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const idx = state.projectMilestones.findIndex(
      (m) => m.id === milestoneId && m.businessId === businessId && m.projectId === projectId,
    );
    if (idx === -1) throw new Error('Billing milestone not found in active project.');

    const hasIssued = state.projectMilestoneInvoices.some((l) => {
      if (l.businessId !== businessId || l.milestoneId !== milestoneId) return false;
      const inv = state.invoices.find((i) => i.id === l.invoiceId && i.businessId === businessId);
      return inv?.status === 'issued';
    });
    if (hasIssued) {
      throw new Error('Cannot delete a milestone linked to issued invoices.');
    }

    const [removed] = state.projectMilestones.splice(idx, 1);
    state.projectMilestoneInvoices = state.projectMilestoneInvoices.filter(
      (l) => !(l.businessId === businessId && l.milestoneId === milestoneId),
    );
    appendAudit(
      state,
      businessId,
      'delete_project_milestone',
      'project_milestones',
      removed.id,
      `Deleted milestone "${removed.name}"`,
    );
    writeState(state);
  },

  reorderProjectMilestones(
    businessId: string,
    projectId: string,
    orderedMilestoneIds: string[],
  ): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const proj = state.projects.find(
      (p) => p.id === projectId && p.businessId === businessId && p.deletedAt === null,
    );
    if (!proj) throw new Error('Project not found in active business.');
    const ts = nowIso();
    orderedMilestoneIds.forEach((id, idx) => {
      const ms = state.projectMilestones.find(
        (m) => m.id === id && m.businessId === businessId && m.projectId === projectId,
      );
      if (ms) {
        ms.displayOrder = idx;
        ms.updatedAt = ts;
      }
    });
    appendAudit(
      state,
      businessId,
      'reorder_project_milestones',
      'projects',
      projectId,
      `Reordered billing milestones on ${proj.projectCode}`,
    );
    writeState(state);
  },

  listProjectMilestoneInvoices(
    businessId: string,
    projectId?: string,
  ): ProjectMilestoneInvoiceLink[] {
    return readState().projectMilestoneInvoices.filter(
      (l) => l.businessId === businessId && (!projectId || l.projectId === projectId),
    );
  },

  linkInvoiceToMilestone(
    businessId: string,
    projectId: string,
    milestoneId: string,
    invoiceId: string,
    allocatedAmount?: string | null,
    notes?: string | null,
  ): ProjectMilestoneInvoiceLink {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const set = state.settings.find((s) => s.businessId === businessId)!;

    const proj = state.projects.find(
      (p) => p.id === projectId && p.businessId === businessId && p.deletedAt === null,
    );
    if (!proj) throw new Error('Project not found in active business.');
    const ms = state.projectMilestones.find(
      (m) => m.id === milestoneId && m.businessId === businessId && m.projectId === projectId,
    );
    if (!ms) throw new Error('Billing milestone not found in active project.');
    const inv = state.invoices.find((i) => i.id === invoiceId && i.businessId === businessId);
    if (!inv) throw new Error('Invoice not found in active business.');
    if (inv.status === 'cancelled') {
      throw new Error('Cancelled invoices cannot be linked to billing milestones.');
    }

    const existingProjLink = state.projectInvoices.find(
      (l) => l.businessId === businessId && l.invoiceId === invoiceId,
    );
    if (existingProjLink && existingProjLink.projectId !== projectId) {
      throw new Error('This invoice is already linked to a different project.');
    }
    if (!existingProjLink) {
      state.projectInvoices.push({
        id: makeId(),
        businessId,
        projectId,
        invoiceId,
        notes: notes?.trim() || null,
        createdAt: nowIso(),
      });
    }

    const invDecimals = getEffectiveDecimalPlaces(
      inv.transactionCurrency,
      set.decimalPlacesOverride,
    );
    const invGrand = new Decimal(inv.grandTotal || 0);
    const otherAlloc = state.projectMilestoneInvoices
      .filter(
        (l) =>
          l.businessId === businessId &&
          l.invoiceId === invoiceId &&
          l.milestoneId !== milestoneId,
      )
      .reduce((sum, l) => sum.plus(l.allocatedAmount || 0), new Decimal(0));

    const rawAlloc =
      allocatedAmount !== undefined && allocatedAmount !== null && String(allocatedAmount).trim() !== ''
        ? new Decimal(allocatedAmount)
        : Decimal.max(0, invGrand.minus(otherAlloc));
    const roundedAlloc = roundToStorageString(rawAlloc, invDecimals, set.roundingMode);
    if (new Decimal(roundedAlloc).lte(0)) {
      throw new Error('Allocated invoice amount must be greater than zero.');
    }
    if (otherAlloc.plus(roundedAlloc).gt(invGrand)) {
      throw new Error(
        `Total milestone allocations (${otherAlloc.plus(roundedAlloc).toFixed(invDecimals)}) cannot exceed the invoice amount (${invGrand.toFixed(invDecimals)}).`,
      );
    }

    const existingMsLink = state.projectMilestoneInvoices.find(
      (l) =>
        l.businessId === businessId &&
        l.milestoneId === milestoneId &&
        l.invoiceId === invoiceId,
    );
    if (existingMsLink) {
      existingMsLink.allocatedAmount = roundedAlloc;
      existingMsLink.notes = notes?.trim() || null;
      appendAudit(
        state,
        businessId,
        'link_invoice_to_milestone',
        'project_milestone_invoices',
        existingMsLink.id,
        `Updated allocation (${inv.transactionCurrency} ${roundedAlloc}) of ${inv.documentNumber || 'Draft'} on milestone "${ms.name}"`,
      );
      writeState(state);
      return existingMsLink;
    }

    const link: ProjectMilestoneInvoiceLink = {
      id: makeId(),
      businessId,
      projectId,
      milestoneId,
      invoiceId,
      allocatedAmount: roundedAlloc,
      notes: notes?.trim() || null,
      createdAt: nowIso(),
    };
    state.projectMilestoneInvoices.push(link);
    appendAudit(
      state,
      businessId,
      'link_invoice_to_milestone',
      'project_milestone_invoices',
      link.id,
      `Linked ${inv.documentNumber || 'Draft'} (${inv.transactionCurrency} ${roundedAlloc}) to milestone "${ms.name}"`,
    );
    writeState(state);
    return link;
  },

  unlinkInvoiceFromMilestone(
    businessId: string,
    projectId: string,
    milestoneId: string,
    invoiceId: string,
  ): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'projects');
    assertDemoPermission(state, businessId, 'projects.write');
    const idx = state.projectMilestoneInvoices.findIndex(
      (l) =>
        l.businessId === businessId &&
        l.projectId === projectId &&
        l.milestoneId === milestoneId &&
        l.invoiceId === invoiceId,
    );
    if (idx === -1) throw new Error('Milestone invoice allocation not found.');
    const [removed] = state.projectMilestoneInvoices.splice(idx, 1);
    appendAudit(
      state,
      businessId,
      'unlink_invoice_from_milestone',
      'project_milestone_invoices',
      removed.id,
      `Unlinked invoice from billing milestone`,
    );
    writeState(state);
  },

  getProjectActivity(businessId: string, projectId: string): ProjectActivityEvent[] {
    const state = readState();
    const proj = state.projects.find(
      (p) => p.id === projectId && p.businessId === businessId && p.deletedAt === null,
    );
    if (!proj) return [];
    return deriveProjectActivityTimeline({
      project: proj,
      milestones: state.projectMilestones.filter((m) => m.businessId === businessId && m.projectId === projectId),
      invoiceLinks: state.projectInvoices.filter((l) => l.businessId === businessId && l.projectId === projectId),
      invoices: state.invoices.filter((i) => i.businessId === businessId),
      payments: state.payments.filter((p) => p.businessId === businessId),
      paymentRefunds: state.paymentRefunds.filter((r) => r.businessId === businessId),
      projectCosts: state.projectCosts.filter((c) => c.businessId === businessId && c.projectId === projectId),
      expenseLinks: state.projectExpenses.filter((l) => l.businessId === businessId && l.projectId === projectId),
      expenses: state.expenses.filter((e) => e.businessId === businessId),
      documents: state.projectDocuments.filter((d) => d.businessId === businessId && d.projectId === projectId),
      auditLogs: state.auditLogs.filter((a) => a.businessId === businessId),
    });
  },

  getBusinessReport(
    businessId: string,
    params: Stage5ReportFilters = {},
  ): {
    report: Stage4BusinessReport;
    projectSummaries: Array<{ project: Project; customerName: string | null; summary: ProjectProfitabilitySummary }>;
    filterOptions: {
      parties: Party[];
      products: Product[];
      salespeople: Salesperson[];
      projects: Project[];
    };
  } {
    const state = readState();
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const parties = state.parties.filter((p) => p.businessId === businessId && p.deletedAt === null);
    const products = state.products.filter((p) => p.businessId === businessId && p.deletedAt === null);
    const salespeople = state.salespeople.filter((s) => s.businessId === businessId && s.deletedAt === null);
    const quotations = state.quotations.filter((q) => q.businessId === businessId);
    const invoices = state.invoices.filter((i) => i.businessId === businessId);
    const invoiceBalances = this.getInvoiceBalances(businessId);
    const customerPayments = state.payments.filter((p) => p.businessId === businessId);
    const paymentRefunds = state.paymentRefunds.filter((r) => r.businessId === businessId);
    const creditNotes = state.creditNotes.filter((c) => c.businessId === businessId);
    const purchaseBills = state.purchaseBills.filter((b) => b.businessId === businessId);
    const purchaseBillBalances = this.getPurchaseBillBalances(businessId);
    const vendorPayments = state.vendorPayments.filter((vp) => vp.businessId === businessId);
    const expenses = state.expenses.filter((e) => e.businessId === businessId);
    const expenseCategories = state.expenseCategories.filter((c) => c.businessId === businessId);
    const projects = state.projects.filter((p) => p.businessId === businessId && p.deletedAt === null);
    const projectCosts = state.projectCosts.filter((c) => c.businessId === businessId);
    const projectInvoiceLinks = state.projectInvoices.filter((l) => l.businessId === businessId);
    const projectExpenseLinks = state.projectExpenses.filter((l) => l.businessId === businessId);

    const report = deriveStage4BusinessReport({
      baseCurrency: biz.defaultCurrency,
      roundingMode: set.roundingMode,
      decimalPlacesOverride: set.decimalPlacesOverride,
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

    const profMap = this.getProjectProfitability(businessId);
    const partyMap = new Map(parties.map((p) => [p.id, p]));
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
        summary: profMap[project.id],
      }))
      .filter((entry) => Boolean(entry.summary));

    return {
      report,
      projectSummaries,
      filterOptions: { parties, products, salespeople, projects },
    };
  },

  getDashboardSummary(
    businessId: string,
    filter: DashboardSummaryFilter = {},
  ): DashboardSummary {
    const state = readState();
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    if (!biz || !set) throw new Error('Business not found in Demo Workspace.');

    const dec = getEffectiveDecimalPlaces(biz.defaultCurrency, set.decimalPlacesOverride);
    const rm = set.roundingMode;
    const roundDec = (v: Decimal.Value): Decimal =>
      new Decimal(roundToStorageString(v, dec, rm));

    const dateFrom = filter.dateFrom?.trim() || null;
    const dateTo = filter.dateTo?.trim() || null;
    const inPeriod = (dateStr: string) =>
      (!dateFrom || dateStr >= dateFrom) && (!dateTo || dateStr <= dateTo);

    const parties = state.parties.filter((p) => p.businessId === businessId && p.deletedAt === null);
    let customers = 0;
    let vendors = 0;
    let dualRole = 0;
    parties.forEach((p) => {
      const isCust = p.roles.some((r) => r.role === 'customer');
      const isVend = p.roles.some((r) => r.role === 'vendor');
      if (isCust) customers++;
      if (isVend) vendors++;
      if (isCust && isVend) dualRole++;
    });

    const prods = state.products.filter((p) => p.businessId === businessId && p.deletedAt === null);
    const products = prods.filter((p) => p.itemType === 'product').length;
    const services = prods.filter((p) => p.itemType === 'service').length;

    const quotations = state.quotations.filter(
      (q) => q.businessId === businessId && inPeriod(q.issueDate),
    );
    const quotationsOpen = quotations.filter(
      (q) => q.status === 'draft' || q.status === 'issued' || q.status === 'sent',
    ).length;

    const invoices = state.invoices.filter(
      (i) => i.businessId === businessId && inPeriod(i.issueDate),
    );
    const invBalances = this.getInvoiceBalances(
      businessId,
      invoices.map((i) => i.id),
    );
    let invoicesDraft = 0;
    let invoicesOverdue = 0;
    let salesExTax = new Decimal(0);
    let issuedGross = new Decimal(0);
    let receivablesDue = new Decimal(0);
    invoices.forEach((inv) => {
      if (inv.status === 'draft') invoicesDraft++;
      if (inv.status === 'issued') {
        const bal = invBalances[inv.id];
        if (bal?.paymentStatus === 'overdue') invoicesOverdue++;
        salesExTax = salesExTax.plus(roundDec(new Decimal(inv.subtotal || 0).times(inv.exchangeRate || 1)));
        issuedGross = issuedGross.plus(inv.baseGrandTotal || 0);
        const txDue = new Decimal(bal?.balanceDue ?? inv.grandTotal);
        receivablesDue = receivablesDue.plus(roundDec(txDue.times(inv.exchangeRate || 1)));
      }
    });

    let paymentsIn = new Decimal(0);
    state.payments.forEach((p) => {
      if (p.businessId === businessId && p.status === 'recorded' && inPeriod(p.paymentDate)) {
        paymentsIn = paymentsIn.plus(p.baseAmount || 0);
      }
    });
    let refundsOut = new Decimal(0);
    state.paymentRefunds.forEach((r) => {
      if (r.businessId === businessId && r.status === 'recorded' && inPeriod(r.refundDate)) {
        refundsOut = refundsOut.plus(r.baseAmount || 0);
      }
    });
    const cashReceived = Decimal.max(0, paymentsIn.minus(refundsOut));

    const bills = state.purchaseBills.filter(
      (b) => b.businessId === businessId && inPeriod(b.issueDate),
    );
    const billBalances = this.getPurchaseBillBalances(
      businessId,
      bills.map((b) => b.id),
    );
    let billsDraft = 0;
    let billsOverdue = 0;
    let payablesDue = new Decimal(0);
    let purchasesExTax = new Decimal(0);
    let purchasesGross = new Decimal(0);
    bills.forEach((bill) => {
      if (bill.status === 'draft') billsDraft++;
      if (bill.status === 'issued') {
        const bal = billBalances[bill.id];
        if (bal?.paymentStatus === 'overdue') billsOverdue++;
        const txDue = new Decimal(bal?.balanceDue ?? bill.grandTotal);
        payablesDue = payablesDue.plus(roundDec(txDue.times(bill.exchangeRate || 1)));
        purchasesExTax = purchasesExTax.plus(roundDec(new Decimal(bill.subtotal || 0).times(bill.exchangeRate || 1)));
        purchasesGross = purchasesGross.plus(bill.baseGrandTotal || 0);
      }
    });

    const expenses = state.expenses.filter(
      (e) => e.businessId === businessId && e.status === 'recorded' && inPeriod(e.expenseDate),
    );
    let expensesExTax = new Decimal(0);
    let expensesGross = new Decimal(0);
    expenses.forEach((exp) => {
      expensesExTax = expensesExTax.plus(roundDec(new Decimal(exp.subtotal || 0).times(exp.exchangeRate || 1)));
      expensesGross = expensesGross.plus(exp.baseTotalAmount || 0);
    });

    const netOperatingProfit = salesExTax.minus(purchasesExTax).minus(expensesExTax);

    const projects = state.projects.filter((p) => p.businessId === businessId && p.deletedAt === null);
    const projectsActive = projects.filter((p) => p.status === 'active').length;

    const currentRole = getDemoActorRole(state, businessId);
    const rbacEnabled = isModuleEnabled(state, businessId, 'employee_rbac');
    const bizRules = state.rolePermissions.filter((r) => r.businessId === businessId);
    const canReadAudit = hasRolePermission(currentRole, 'audit.read', bizRules, rbacEnabled);

    return {
      baseCurrency: biz.defaultCurrency,
      dateFrom,
      dateTo,
      customers,
      vendors,
      dualRole,
      products,
      services,
      quotationsTotal: quotations.length,
      quotationsOpen,
      invoicesTotal: invoices.length,
      invoicesDraft,
      invoicesOverdue,
      salesExTaxBaseTotal: roundToStorageString(salesExTax, dec, rm),
      issuedBaseTotal: roundToStorageString(issuedGross, dec, rm),
      cashReceivedBaseTotal: roundToStorageString(cashReceived, dec, rm),
      receivablesBaseDue: roundToStorageString(receivablesDue, dec, rm),
      billsTotal: bills.length,
      billsDraft,
      billsOverdue,
      payablesBaseDue: roundToStorageString(payablesDue, dec, rm),
      purchasesExTaxBaseTotal: roundToStorageString(purchasesExTax, dec, rm),
      purchasesBaseTotal: roundToStorageString(purchasesGross, dec, rm),
      expensesCount: expenses.length,
      expensesExTaxBaseTotal: roundToStorageString(expensesExTax, dec, rm),
      expensesBaseTotal: roundToStorageString(expensesGross, dec, rm),
      netOperatingProfitBase: roundToStorageString(netOperatingProfit, dec, rm),
      projectsTotal: projects.length,
      projectsActive,
      recentAuditLogs: canReadAudit
        ? state.auditLogs.filter((a) => a.businessId === businessId).slice(0, 6)
        : [],
    };
  },

  // Stage 6 — Audit Log Viewer, Employee RBAC & Backup Export/Verification
  getActiveDemoRole(businessId: string): RoleKey {
    return getDemoActorRole(readState(), businessId);
  },

  setActiveDemoRole(businessId: string, roleKey: RoleKey): void {
    const state = readState();
    if (!state.businesses.some((b) => b.id === businessId)) {
      throw new Error('Business not found in Demo Workspace.');
    }
    state.demoActorRoleByBusiness[businessId] = roleKey;
    writeState(state);
  },

  listTeamMembers(businessId: string): BusinessMemberRecord[] {
    return readState().memberships.filter((m) => m.businessId === businessId);
  },

  listTeamInvitations(businessId: string): BusinessInvitationRecord[] {
    return readState()
      .invitations.filter((inv) => inv.businessId === businessId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  listRolePermissions(businessId: string): RolePermissionRule[] {
    return readState().rolePermissions.filter((r) => r.businessId === businessId);
  },

  inviteTeamMember(
    businessId: string,
    invitedEmail: string,
    roleKey: Exclude<RoleKey, 'owner'>,
  ): BusinessInvitationRecord {
    const state = readState();
    assertModuleEnabled(state, businessId, 'employee_rbac');
    assertDemoPermission(state, businessId, 'rbac.manage');
    const cleanEmail = invitedEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('A valid employee email address is required.');
    }
    if (
      state.invitations.some(
        (i) => i.businessId === businessId && i.status === 'pending' && i.invitedEmail.toLowerCase() === cleanEmail,
      )
    ) {
      throw new Error('A pending invitation already exists for this email.');
    }
    const ts = nowIso();
    const expires = new Date(Date.now() + 14 * 86400_000).toISOString();
    const inv: BusinessInvitationRecord = {
      id: makeId(),
      businessId,
      invitedEmail: cleanEmail,
      roleKey,
      status: 'pending',
      invitedBy: 'demo-owner-user',
      acceptedBy: null,
      acceptedAt: null,
      expiresAt: expires,
      createdAt: ts,
    };
    state.invitations.unshift(inv);
    appendAudit(state, businessId, 'invite_team_member', 'business_invitations', inv.id, `Invited ${cleanEmail} as ${roleKey}`);
    writeState(state);
    return inv;
  },

  revokeTeamInvitation(businessId: string, invitationId: string): void {
    const state = readState();
    assertModuleEnabled(state, businessId, 'employee_rbac');
    assertDemoPermission(state, businessId, 'rbac.manage');
    const inv = state.invitations.find((i) => i.id === invitationId && i.businessId === businessId);
    if (!inv) throw new Error('Invitation not found in active business.');
    if (inv.status !== 'pending') throw new Error('Only pending invitations can be revoked.');
    inv.status = 'revoked';
    appendAudit(state, businessId, 'revoke_team_invitation', 'business_invitations', inv.id, `Revoked invitation for ${inv.invitedEmail}`);
    writeState(state);
  },

  acceptDemoInvitation(businessId: string, invitationId: string): BusinessMemberRecord {
    const state = readState();
    assertModuleEnabled(state, businessId, 'employee_rbac');
    const inv = state.invitations.find((i) => i.id === invitationId && i.businessId === businessId);
    if (!inv || inv.status !== 'pending') throw new Error('Active pending invitation not found.');
    const ts = nowIso();
    inv.status = 'accepted';
    inv.acceptedBy = makeId();
    inv.acceptedAt = ts;
    const member: BusinessMemberRecord = {
      id: makeId(),
      businessId,
      userId: inv.acceptedBy,
      displayName: inv.invitedEmail.split('@')[0],
      email: inv.invitedEmail,
      roleKey: inv.roleKey,
      status: 'active',
      joinedAt: ts,
      createdAt: ts,
      updatedAt: ts,
    };
    state.memberships.push(member);
    appendAudit(state, businessId, 'accept_team_invitation', 'business_invitations', inv.id, `${inv.invitedEmail} joined as ${inv.roleKey}`);
    writeState(state);
    return member;
  },

  updateMemberRoleStatus(
    businessId: string,
    membershipId: string,
    roleKey: RoleKey,
    status: MemberStatus,
  ): BusinessMemberRecord {
    const state = readState();
    assertModuleEnabled(state, businessId, 'employee_rbac');
    assertDemoPermission(state, businessId, 'rbac.manage');
    const member = state.memberships.find((m) => m.id === membershipId && m.businessId === businessId);
    if (!member) throw new Error('Team member not found in active business.');
    if (status === 'invited') throw new Error('Member status can only be set to active or suspended.');

    if (member.roleKey === 'owner' && (roleKey !== 'owner' || status !== 'active')) {
      const otherOwners = state.memberships.filter(
        (m) => m.businessId === businessId && m.id !== member.id && m.roleKey === 'owner' && m.status === 'active',
      );
      if (otherOwners.length === 0) {
        throw new Error('Cannot demote or suspend the last active business owner.');
      }
    }

    member.roleKey = roleKey;
    member.status = status;
    member.updatedAt = nowIso();
    appendAudit(
      state,
      businessId,
      'update_member_role',
      'business_memberships',
      member.id,
      `Updated ${member.displayName} role to ${roleKey} (${status})`,
    );
    writeState(state);
    return member;
  },

  updateRolePermission(
    businessId: string,
    roleKey: RoleKey,
    permissionKey: PermissionKey,
    isAllowed: boolean,
  ): RolePermissionRule {
    const state = readState();
    assertModuleEnabled(state, businessId, 'employee_rbac');
    assertDemoPermission(state, businessId, 'rbac.manage');
    if (roleKey === 'owner' && !isAllowed) {
      throw new Error('Owner permissions cannot be revoked.');
    }
    let rule = state.rolePermissions.find(
      (r) => r.businessId === businessId && r.roleKey === roleKey && r.permissionKey === permissionKey,
    );
    if (!rule) {
      rule = {
        id: `${businessId}:${roleKey}:${permissionKey}`,
        businessId,
        roleKey,
        permissionKey,
        isAllowed,
      };
      state.rolePermissions.push(rule);
    } else {
      rule.isAllowed = isAllowed;
    }
    appendAudit(
      state,
      businessId,
      'update_role_permission',
      'role_permissions',
      businessId,
      `Set ${roleKey} permission ${permissionKey} = ${isAllowed}`,
    );
    writeState(state);
    return rule;
  },

  queryAuditLogs(businessId: string, params: AuditLogQueryParams = {}): PaginatedResult<AuditLogEntry> {
    const state = readState();
    assertDemoPermission(state, businessId, 'audit.read');
    let list = state.auditLogs.filter((l) => l.businessId === businessId);

    if (params.action && params.action !== 'all') {
      list = list.filter((l) => l.action === params.action);
    }
    if (params.entityType && params.entityType !== 'all') {
      list = list.filter((l) => l.entityType === params.entityType);
    }
    if (params.dateFrom) {
      list = list.filter((l) => l.createdAt.slice(0, 10) >= params.dateFrom!);
    }
    if (params.dateTo) {
      list = list.filter((l) => l.createdAt.slice(0, 10) <= params.dateTo!);
    }
    if (params.search?.trim()) {
      const q = params.search.trim().toLowerCase();
      list = list.filter(
        (l) =>
          l.action.toLowerCase().includes(q) ||
          l.entityType.toLowerCase().includes(q) ||
          l.actorLabel.toLowerCase().includes(q) ||
          l.summary.toLowerCase().includes(q) ||
          (l.entityId?.toLowerCase().includes(q) ?? false),
      );
    }

    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const pageSize = params.pageSize ?? 25;
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;

    return {
      items: list.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  async exportBusinessBackup(businessId: string): Promise<BackupExportBundle> {
    const state = readState();
    const role = getDemoActorRole(state, businessId);
    if (role !== 'owner' && role !== 'admin') {
      throw new Error('Only business Owners or Admins can export full business backups.');
    }
    const business = state.businesses.find((b) => b.id === businessId);
    if (!business) throw new Error('Business not found in Demo Workspace.');

    const exportedAt = nowIso();
    const quotations = state.quotations.filter((q) => q.businessId === businessId);
    const invoices = state.invoices.filter((i) => i.businessId === businessId);
    const purchaseBills = state.purchaseBills.filter((b) => b.businessId === businessId);

    // Derive normalized documentTaxLines with deterministic unique IDs for referential checks
    const documentTaxLines = [
      ...quotations.flatMap((q) =>
        (q.taxLines ?? []).map((tl, idx) => ({
          id: `${q.id}:quotation:${idx}:${tl.taxRateId ?? tl.taxName}`,
          businessId,
          documentType: 'quotation',
          documentId: q.id,
          ...tl,
        })),
      ),
      ...invoices.flatMap((inv) =>
        (inv.taxLines ?? []).map((tl, idx) => ({
          id: `${inv.id}:invoice:${idx}:${tl.taxRateId ?? tl.taxName}`,
          businessId,
          documentType: 'invoice',
          documentId: inv.id,
          ...tl,
        })),
      ),
      ...purchaseBills.flatMap((pb) =>
        (pb.taxLines ?? []).map((tl, idx) => ({
          id: `${pb.id}:purchase_bill:${idx}:${tl.taxRateId ?? tl.taxName}`,
          businessId,
          documentType: 'purchase_bill',
          documentId: pb.id,
          ...tl,
        })),
      ),
    ];

    const datasets: Record<string, unknown[]> = {
      businessSettings: state.settings.filter((s) => s.businessId === businessId),
      businessModules: state.modules.filter((m) => m.businessId === businessId),
      taxRates: state.taxRates.filter((t) => t.businessId === businessId),
      documentSequences: state.sequences.filter((s) => s.businessId === businessId),
      documentTemplates: state.templates.filter((t) => t.businessId === businessId),
      documentAssets: state.assets.filter((a) => a.businessId === businessId),
      productCategories: state.categories.filter((c) => c.businessId === businessId),
      expenseCategories: state.expenseCategories.filter((c) => c.businessId === businessId),
      units: state.units.filter((u) => u.businessId === businessId),
      parties: state.parties.filter((p) => p.businessId === businessId),
      products: state.products.filter((p) => p.businessId === businessId),
      productDefaultTaxes: state.products
        .filter((p) => p.businessId === businessId)
        .flatMap((p) =>
          (p.defaultTaxRateIds ?? (p.defaultTaxRateId ? [p.defaultTaxRateId] : [])).map((taxRateId, idx) => ({
            productId: p.id,
            taxRateId,
            sortOrder: idx,
          })),
        ),
      salespeople: state.salespeople.filter((s) => s.businessId === businessId),
      quotations,
      invoices,
      documentTaxLines,
      documentVersions: [],
      documentFiles: state.documentFiles.filter((f) => f.businessId === businessId),
      payments: state.payments.filter((p) => p.businessId === businessId),
      paymentRefunds: state.paymentRefunds.filter((r) => r.businessId === businessId),
      creditNotes: state.creditNotes.filter((c) => c.businessId === businessId),
      purchaseBills,
      vendorPayments: state.vendorPayments.filter((vp) => vp.businessId === businessId),
      vendorPaymentRefunds: state.vendorPaymentRefunds.filter((vr) => vr.businessId === businessId),
      expenses: state.expenses.filter((e) => e.businessId === businessId),
      dailyExpenseRegisters: (state.dailyExpenseRegisters ?? []).filter((r) => r.businessId === businessId),
      projects: state.projects.filter((p) => p.businessId === businessId),
      projectInvoices: state.projectInvoices.filter((pi) => pi.businessId === businessId),
      projectMilestones: state.projectMilestones.filter((pm) => pm.businessId === businessId),
      projectMilestoneInvoices: state.projectMilestoneInvoices.filter((pmi) => pmi.businessId === businessId),
      projectCosts: state.projectCosts.filter((pc) => pc.businessId === businessId),
      projectExpenses: state.projectExpenses.filter((pe) => pe.businessId === businessId),
      projectDocuments: state.projectDocuments.filter((pd) => pd.businessId === businessId),
      savedFilters: (state.savedFilters ?? []).filter((sf) => sf.businessId === businessId),
      notifications: (state.notifications ?? []).filter((n) => n.businessId === businessId),
      memberships: state.memberships.filter((m) => m.businessId === businessId),
      invitations: state.invitations.filter((i) => i.businessId === businessId),
      rolePermissions: state.rolePermissions.filter((r) => r.businessId === businessId),
      auditLogs: state.auditLogs.filter((a) => a.businessId === businessId),
      customerOrderAdjustments: (state.customerOrderAdjustments ?? []).filter((x) => x.businessId === businessId),
      warehouses: (state.warehouses ?? []).filter((x) => x.businessId === businessId),
      inventoryMovements: (state.inventoryMovements ?? []).filter((x) => x.businessId === businessId),
      stockDispatches: (state.stockDispatches ?? []).filter((x) => x.businessId === businessId),
      vendorReturns: (state.vendorReturns ?? []).filter((x) => x.businessId === businessId),
      cashBankAccounts: (state.cashBankAccounts ?? []).filter((x) => x.businessId === businessId),
      cashBankMovements: (state.cashBankMovements ?? []).filter((x) => x.businessId === businessId),
      bankReconciliations: (state.bankReconciliations ?? []).filter((x) => x.businessId === businessId),
    };

    const storageManifest: BackupStorageManifestEntry[] = [
      ...state.assets
        .filter((a) => a.businessId === businessId)
        .map((a) => ({
          bucket: 'business-assets' as const,
          storagePath: a.storagePath,
          fileName: a.fileName,
          mimeType: a.mimeType,
          fileSizeBytes: a.fileSizeBytes,
          sha256Hex: null,
        })),
      ...state.documentFiles
        .filter((f) => f.businessId === businessId)
        .map((f) => ({
          bucket: 'document-pdfs' as const,
          storagePath: f.storagePath,
          fileName: f.fileName,
          mimeType: f.mimeType,
          fileSizeBytes: f.fileSizeBytes,
          sha256Hex: f.sha256Hex,
        })),
      ...state.expenses
        .filter((e) => e.businessId === businessId && e.receiptStoragePath)
        .map((e) => ({
          bucket: 'expense-receipts' as const,
          storagePath: e.receiptStoragePath!,
          fileName: e.receiptFileName || 'receipt',
          mimeType: 'application/octet-stream',
          fileSizeBytes: 0,
          sha256Hex: null,
        })),
    ];

    const recordCounts: Record<string, number> = {};
    let totalRecords = 0;
    for (const [key, rows] of Object.entries(datasets)) {
      recordCounts[key] = rows.length;
      totalRecords += rows.length;
    }

    const checksumSha256 = await computeBackupChecksumSha256({
      formatVersion: BACKUP_FORMAT_VERSION,
      businessId: business.id,
      datasets,
      storageManifest,
    });

    const metadata: BackupMetadata = {
      appVersion: BACKUP_APP_VERSION,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      migrationCount: BACKUP_MIGRATION_COUNT,
      consistencyMode: 'single_state_snapshot',
      businessId: business.id,
      exportedAt,
      tableCount: Object.keys(datasets).length,
    };

    const snapshotDatasets = structuredClone(datasets);
    const snapshotStorageManifest = structuredClone(storageManifest);

    const bundle: BackupExportBundle = {
      formatVersion: BACKUP_FORMAT_VERSION,
      mode: 'demo',
      exportedAt,
      business: structuredClone(business),
      datasets: snapshotDatasets,
      storageManifest: snapshotStorageManifest,
      metadata,
      verification: {
        checksumSha256,
        recordCounts,
        totalRecords,
      },
    };

    const validation = await validateBackupBundle(bundle, { requireMetadata: true });
    if (!validation.valid) {
      throw new Error(`Demo backup failed integrity validation: ${validation.errors.slice(0, 3).join(' | ')}`);
    }

    appendAudit(
      state,
      businessId,
      'export_business_backup',
      'businesses',
      businessId,
      `Exported verified JSON backup (${totalRecords} records, SHA-256 ${checksumSha256.slice(0, 12)})`,
    );
    writeState(state);

    return bundle;
  },

  async verifyBusinessBackupBundle(bundle: BackupExportBundle): Promise<BackupValidationResult> {
    return validateBackupBundle(bundle, { requireMetadata: false });
  },

  async restoreBusinessBackup(rawBundle: unknown): Promise<BackupRestoreResult> {
    if (rawBundle && typeof rawBundle === 'object' && (rawBundle as { mode?: unknown }).mode === 'live') {
      throw new Error(
        'Cannot restore a Live Supabase backup into the Demo Workspace. Use scripts/restore_verify.sh and pg_restore for Live recovery.',
      );
    }

    const validation = await validateBackupBundle(rawBundle, { requireMetadata: false });
    if (!validation.valid) {
      throw new Error(`Backup restore aborted — integrity check failed: ${validation.errors.slice(0, 3).join(' | ')}`);
    }

    const bundle = rawBundle as BackupExportBundle;

    const state = readState();
    const businessId = bundle.business.id;
    const existingBiz = state.businesses.find((b) => b.id === businessId);
    if (existingBiz) {
      const role = getDemoActorRole(state, businessId);
      if (role !== 'owner' && role !== 'admin') {
        throw new Error('Only business Owners or Admins can restore over an existing Demo business.');
      }
    }

    const ds = bundle.datasets;
    const arr = <T,>(key: string): T[] => {
      const val = ds[key];
      return Array.isArray(val) ? (structuredClone(val) as T[]) : [];
    };

    // Detect any storage references that lack embedded binary data in Demo mode
    const storageWarnings: string[] = [];
    const restoredAssets = arr<DocumentAsset>('documentAssets');
    for (const asset of restoredAssets) {
      if (!asset.previewDataUrl) {
        storageWarnings.push(`Brand asset "${asset.fileName}" (${asset.storagePath}) has no embedded file data in this backup.`);
      }
    }
    const restoredDocFiles = arr<DocumentFileRecord>('documentFiles');
    for (const docFile of restoredDocFiles) {
      storageWarnings.push(`Archived PDF "${docFile.fileName}" (${docFile.storagePath}) stores metadata only; binary PDF must be restored separately in Live Storage.`);
    }
    const restoredExpenses = arr<Expense>('expenses');
    for (const exp of restoredExpenses) {
      if (exp.receiptStoragePath) {
        storageWarnings.push(`Expense receipt "${exp.receiptFileName || exp.receiptStoragePath}" requires separate binary Storage restoration.`);
      }
    }

    // Build replacement state scoped strictly to bundle.business.id (other Demo businesses remain untouched)
    const nextState: DemoDatabaseState = structuredClone(state);
    const keepOther = <T extends { businessId: string }>(list: T[]): T[] =>
      (list ?? []).filter((row) => row.businessId !== businessId);

    nextState.businesses = [
      ...nextState.businesses.filter((b) => b.id !== businessId),
      structuredClone(bundle.business),
    ];
    nextState.settings = [...keepOther(nextState.settings), ...arr<BusinessSettings>('businessSettings')];
    nextState.modules = [...keepOther(nextState.modules), ...arr<BusinessModule>('businessModules')];
    nextState.taxRates = [...keepOther(nextState.taxRates), ...arr<TaxRate>('taxRates')];
    nextState.sequences = [...keepOther(nextState.sequences), ...arr<DocumentSequence>('documentSequences')];
    nextState.templates = [...keepOther(nextState.templates), ...arr<DocumentTemplate>('documentTemplates')];
    nextState.assets = [...keepOther(nextState.assets), ...restoredAssets];
    nextState.categories = [...keepOther(nextState.categories), ...arr<ProductCategory>('productCategories')];
    nextState.expenseCategories = [...keepOther(nextState.expenseCategories), ...arr<ExpenseCategory>('expenseCategories')];
    nextState.units = [...keepOther(nextState.units), ...arr<Unit>('units')];
    nextState.parties = [...keepOther(nextState.parties), ...arr<Party>('parties')];
    nextState.products = [...keepOther(nextState.products), ...arr<Product>('products')];
    nextState.salespeople = [...keepOther(nextState.salespeople), ...arr<Salesperson>('salespeople')];
    nextState.quotations = [...keepOther(nextState.quotations), ...arr<Quotation>('quotations')];
    nextState.invoices = [...keepOther(nextState.invoices), ...arr<Invoice>('invoices')];
    nextState.documentFiles = [...keepOther(nextState.documentFiles), ...restoredDocFiles];
    nextState.payments = [...keepOther(nextState.payments), ...arr<CustomerPayment>('payments')];
    nextState.paymentRefunds = [...keepOther(nextState.paymentRefunds), ...arr<PaymentRefund>('paymentRefunds')];
    nextState.creditNotes = [...keepOther(nextState.creditNotes), ...arr<CreditNote>('creditNotes')];
    nextState.purchaseBills = [...keepOther(nextState.purchaseBills), ...arr<PurchaseBill>('purchaseBills')];
    nextState.vendorPayments = [...keepOther(nextState.vendorPayments), ...arr<VendorPayment>('vendorPayments')];
    nextState.vendorPaymentRefunds = [...keepOther(nextState.vendorPaymentRefunds), ...arr<VendorPaymentRefund>('vendorPaymentRefunds')];
    nextState.expenses = [...keepOther(nextState.expenses), ...restoredExpenses];
    nextState.dailyExpenseRegisters = [
      ...keepOther(nextState.dailyExpenseRegisters ?? []),
      ...arr<DailyExpenseRegister>('dailyExpenseRegisters'),
    ];
    nextState.projects = [...keepOther(nextState.projects), ...arr<Project>('projects')];
    nextState.projectInvoices = [...keepOther(nextState.projectInvoices), ...arr<ProjectInvoiceLink>('projectInvoices')];
    nextState.projectMilestones = [
      ...keepOther(nextState.projectMilestones ?? []),
      ...arr<ProjectMilestone>('projectMilestones'),
    ];
    nextState.projectMilestoneInvoices = [
      ...keepOther(nextState.projectMilestoneInvoices ?? []),
      ...arr<ProjectMilestoneInvoiceLink>('projectMilestoneInvoices'),
    ];
    nextState.projectCosts = [...keepOther(nextState.projectCosts), ...arr<ProjectCost>('projectCosts')];
    nextState.projectExpenses = [...keepOther(nextState.projectExpenses), ...arr<ProjectExpenseLink>('projectExpenses')];
    nextState.projectDocuments = [...keepOther(nextState.projectDocuments), ...arr<ProjectDocumentRecord>('projectDocuments')];
    nextState.savedFilters = [
      ...keepOther(nextState.savedFilters ?? []),
      ...arr<SavedFilter>('savedFilters'),
    ];
    nextState.notifications = [
      ...keepOther(nextState.notifications ?? []),
      ...arr<AppNotification>('notifications'),
    ];
    nextState.memberships = [...keepOther(nextState.memberships), ...arr<BusinessMemberRecord>('memberships')];
    nextState.invitations = [...keepOther(nextState.invitations), ...arr<BusinessInvitationRecord>('invitations')];
    nextState.rolePermissions = [...keepOther(nextState.rolePermissions), ...arr<RolePermissionRule>('rolePermissions')];
    nextState.auditLogs = [...keepOther(nextState.auditLogs), ...arr<AuditLogEntry>('auditLogs')];
    nextState.customerOrderAdjustments = [
      ...keepOther(nextState.customerOrderAdjustments ?? []),
      ...arr<CustomerOrderAdjustment>('customerOrderAdjustments'),
    ];
    nextState.warehouses = [...keepOther(nextState.warehouses ?? []), ...arr<Warehouse>('warehouses')];
    nextState.inventoryMovements = [
      ...keepOther(nextState.inventoryMovements ?? []),
      ...arr<InventoryMovement>('inventoryMovements'),
    ];
    nextState.stockDispatches = [
      ...keepOther(nextState.stockDispatches ?? []),
      ...arr<StockDispatch>('stockDispatches'),
    ];
    nextState.vendorReturns = [...keepOther(nextState.vendorReturns ?? []), ...arr<VendorReturn>('vendorReturns')];
    nextState.cashBankAccounts = [
      ...keepOther(nextState.cashBankAccounts ?? []),
      ...arr<CashBankAccount>('cashBankAccounts'),
    ];
    nextState.cashBankMovements = [
      ...keepOther(nextState.cashBankMovements ?? []),
      ...arr<CashBankMovement>('cashBankMovements'),
    ];
    nextState.bankReconciliations = [
      ...keepOther(nextState.bankReconciliations ?? []),
      ...arr<BankReconciliationSession>('bankReconciliations'),
    ];

    // Hydrate safely to fill any defaults absent in older legacy backups without overwriting restored records
    const hydratedNext = hydrateStageDefaults(nextState);
    if (!hydratedNext.demoActorRoleByBusiness[businessId]) {
      hydratedNext.demoActorRoleByBusiness[businessId] = 'owner';
    }

    appendAudit(
      hydratedNext,
      businessId,
      'restore_business_backup',
      'businesses',
      businessId,
      `Restored verified Demo backup (${bundle.verification.totalRecords} records, SHA-256 ${bundle.verification.checksumSha256.slice(0, 12)})`,
    );
    writeState(hydratedNext);

    return {
      businessId,
      businessName: bundle.business.name,
      restoredRecords: bundle.verification.totalRecords,
      restoredDatasets: Object.keys(bundle.datasets).length,
      storageReferences: bundle.storageManifest.length,
      storageWarnings,
      validation,
    };
  },

  // =========================================================================
  // Phase 1–3 Demo Store Methods (Full parity with Live SQL RPCs)
  // =========================================================================

  listCustomerAdjustments(businessId: string, invoiceId?: string): CustomerOrderAdjustment[] {
    const state = readState();
    return (state.customerOrderAdjustments ?? [])
      .filter((a) => a.businessId === businessId && (!invoiceId || a.invoiceId === invoiceId))
      .sort((a, b) => b.adjustmentDate.localeCompare(a.adjustmentDate) || b.createdAt.localeCompare(a.createdAt));
  },

  recordCustomerAdjustment(businessId: string, input: CustomerOrderAdjustmentInput): CustomerOrderAdjustment {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'sales.write');

    const reqId = input.clientRequestId?.trim() || null;
    if (reqId) {
      const existing = (state.customerOrderAdjustments ?? []).find(
        (a) => a.businessId === businessId && a.clientRequestId === reqId,
      );
      if (existing) return existing;
    }

    const cleanReason = input.reason.trim();
    if (!cleanReason) throw new Error('Adjustment reason is required.');

    const inv = state.invoices.find((i) => i.id === input.invoiceId && i.businessId === businessId);
    if (!inv || inv.status !== 'issued') {
      throw new Error('Customer adjustments require an issued invoice.');
    }

    const biz = state.businesses.find((b) => b.id === businessId)!;
    const set = state.settings.find((s) => s.businessId === businessId)!;
    const txDecimals = getEffectiveDecimalPlaces(inv.transactionCurrency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency);

    const priorAdjusted = (state.customerOrderAdjustments ?? [])
      .filter((a) => a.businessId === businessId && a.invoiceId === inv.id && a.status === 'recorded')
      .reduce((acc, a) => acc.plus(a.adjustmentAmount), new Decimal(0));

    const maxRemaining = new Decimal(inv.grandTotal).minus(priorAdjusted);
    const amtStr =
      input.adjustmentType === 'full_cancellation'
        ? roundToStorageString(maxRemaining, txDecimals, set.roundingMode)
        : roundToStorageString(input.adjustmentAmount || '0', txDecimals, set.roundingMode);
    const amt = new Decimal(amtStr);
    if (amt.lte(0)) throw new Error('Adjustment amount must be greater than zero.');
    if (amt.gt(maxRemaining)) {
      throw new Error(`Adjustment (${amtStr}) exceeds remaining adjustable invoice value (${maxRemaining.toFixed(txDecimals)}).`);
    }

    const bal = deriveInvoiceBalanceDetails(
      inv,
      {
        payments: state.payments.filter((p) => p.businessId === businessId),
        refunds: state.paymentRefunds.filter((r) => r.businessId === businessId),
        creditNotes: state.creditNotes.filter((c) => c.businessId === businessId),
        customerAdjustments: (state.customerOrderAdjustments ?? []).filter((a) => a.businessId === businessId),
      },
      undefined,
      set.decimalPlacesOverride,
    );
    const netPaid = new Decimal(bal.netAmountPaid);
    const revised = Decimal.max(0, maxRemaining.minus(amt));
    const excessRefundDue = Decimal.max(0, netPaid.minus(revised));
    const baseAmt = roundToStorageString(amt.times(inv.exchangeRate), baseDecimals, set.roundingMode);
    const ts = nowIso();
    const docNo = consumeNextDocumentNumber(state, businessId, 'customer_adjustment');

    let creditNoteId: string | null = null;
    if (input.issueCreditNote) {
      const cnDoc = consumeNextDocumentNumber(state, businessId, 'credit_note');
      const cn: CreditNote = {
        id: makeId(),
        businessId,
        documentNumber: cnDoc,
        status: 'issued',
        partyId: inv.partyId,
        recipientLabel: inv.partyId ? null : inv.partySnapshot?.displayName || inv.recipientSnapshot?.displayName || 'One-Time Recipient',
        invoiceId: inv.id,
        issueDate: input.adjustmentDate,
        transactionCurrency: inv.transactionCurrency,
        baseCurrency: inv.baseCurrency,
        exchangeRate: inv.exchangeRate,
        totalAmount: amtStr,
        baseTotalAmount: baseAmt,
        reason: `Customer adjustment ${docNo}: ${cleanReason}`,
        lockedAt: ts,
        voidedAt: null,
        voidReason: null,
        createdAt: ts,
        updatedAt: ts,
      };
      state.creditNotes.unshift(cn);
      creditNoteId = cn.id;
    }

    const adj: CustomerOrderAdjustment = {
      id: makeId(),
      businessId,
      documentNumber: docNo,
      invoiceId: inv.id,
      partyId: inv.partyId,
      recipientLabel: inv.partyId ? null : inv.partySnapshot?.displayName || inv.recipientSnapshot?.displayName || 'One-Time Recipient',
      adjustmentType: input.adjustmentType,
      adjustmentDate: input.adjustmentDate,
      transactionCurrency: inv.transactionCurrency,
      baseCurrency: inv.baseCurrency,
      exchangeRate: inv.exchangeRate,
      originalInvoiceTotal: inv.grandTotal,
      adjustmentAmount: amtStr,
      baseAdjustmentAmount: baseAmt,
      revisedInvoiceTotal: revised.toFixed(txDecimals),
      netPaidAtAdjustment: netPaid.toFixed(txDecimals),
      excessPaidRefundDue: excessRefundDue.toFixed(txDecimals),
      creditNoteId,
      reason: cleanReason,
      clientRequestId: reqId,
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
      createdAt: ts,
      updatedAt: ts,
    };

    state.customerOrderAdjustments.unshift(adj);
    appendAudit(
      state,
      businessId,
      'record_customer_adjustment',
      'customer_order_adjustments',
      adj.id,
      `Recorded ${docNo} on ${inv.documentNumber} (${inv.transactionCurrency} ${amtStr})`,
    );
    writeState(state);
    return adj;
  },

  voidCustomerAdjustment(businessId: string, adjustmentId: string, reason: string): CustomerOrderAdjustment {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'sales.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Void reason is required.');

    const adj = (state.customerOrderAdjustments ?? []).find(
      (a) => a.id === adjustmentId && a.businessId === businessId,
    );
    if (!adj) throw new Error('Customer adjustment not found.');
    if (adj.status !== 'recorded') throw new Error('Customer adjustment is already voided.');

    const ts = nowIso();
    adj.status = 'voided';
    adj.voidedAt = ts;
    adj.voidReason = cleanReason;
    adj.updatedAt = ts;

    if (adj.creditNoteId) {
      const cn = state.creditNotes.find((c) => c.id === adj.creditNoteId && c.businessId === businessId);
      if (cn && cn.status === 'issued') {
        cn.status = 'voided';
        cn.voidedAt = ts;
        cn.voidReason = `Linked adjustment ${adj.documentNumber} voided: ${cleanReason}`;
        cn.updatedAt = ts;
      }
    }

    appendAudit(state, businessId, 'void_customer_adjustment', 'customer_order_adjustments', adj.id, `Voided ${adj.documentNumber}: ${cleanReason}`);
    writeState(state);
    return adj;
  },

  listWarehouses(businessId: string): Warehouse[] {
    return (readState().warehouses ?? [])
      .filter((w) => w.businessId === businessId)
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  },

  upsertWarehouse(businessId: string, input: WarehouseInput): Warehouse {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'inventory.write');

    const code = input.code.trim().toUpperCase();
    const name = input.name.trim();
    if (!code || !name) throw new Error('Warehouse code and name are required.');

    const dup = (state.warehouses ?? []).find(
      (w) => w.businessId === businessId && w.code.toUpperCase() === code && w.id !== input.id,
    );
    if (dup) throw new Error(`Warehouse code "${code}" already exists.`);

    const ts = nowIso();
    if (input.isDefault) {
      for (const w of state.warehouses) {
        if (w.businessId === businessId) w.isDefault = false;
      }
    }

    let wh: Warehouse;
    if (input.id) {
      const existing = state.warehouses.find((w) => w.id === input.id && w.businessId === businessId);
      if (!existing) throw new Error('Warehouse not found.');
      existing.code = code;
      existing.name = name;
      existing.location = input.location?.trim() || null;
      existing.isDefault = input.isDefault ?? existing.isDefault;
      existing.isActive = input.isActive ?? existing.isActive;
      existing.updatedAt = ts;
      wh = existing;
    } else {
      wh = {
        id: makeId(),
        businessId,
        code,
        name,
        location: input.location?.trim() || null,
        isDefault: Boolean(input.isDefault ?? !state.warehouses.some((w) => w.businessId === businessId)),
        isActive: input.isActive ?? true,
        createdAt: ts,
        updatedAt: ts,
      };
      state.warehouses.push(wh);
    }

    appendAudit(state, businessId, 'upsert_warehouse', 'warehouses', wh.id, `Saved warehouse ${wh.code} — ${wh.name}`);
    writeState(state);
    return wh;
  },

  listInventoryMovements(businessId: string, warehouseId?: string, productId?: string): InventoryMovement[] {
    return (readState().inventoryMovements ?? [])
      .filter(
        (m) =>
          m.businessId === businessId &&
          (!warehouseId || m.warehouseId === warehouseId) &&
          (!productId || m.productId === productId),
      )
      .sort((a, b) => b.movementDate.localeCompare(a.movementDate) || b.createdAt.localeCompare(a.createdAt));
  },

  getInventoryStockBalances(businessId: string): {
    rows: InventoryStockBalance[];
    totalValueBase: string;
    totalUnits: string;
  } {
    const state = readState();
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    const baseDecimals = getEffectiveDecimalPlaces(biz?.defaultCurrency ?? 'USD');
    return deriveWarehouseStockBalances(
      (state.warehouses ?? []).filter((w) => w.businessId === businessId),
      state.products.filter((p) => p.businessId === businessId),
      (state.inventoryMovements ?? []).filter((m) => m.businessId === businessId),
      baseDecimals,
      set?.roundingMode ?? 'half_up',
    );
  },

  recordInventoryMovement(businessId: string, input: InventoryMovementInput): InventoryMovement {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'inventory.write');

    const reqId = input.idempotencyKey?.trim() || null;
    if (reqId) {
      const existing = state.inventoryMovements.find(
        (m) => m.businessId === businessId && m.idempotencyKey === reqId,
      );
      if (existing) return existing;
    }

    const wh = state.warehouses.find((w) => w.id === input.warehouseId && w.businessId === businessId && w.isActive);
    if (!wh) throw new Error('Active warehouse not found.');
    const prod = state.products.find((p) => p.id === input.productId && p.businessId === businessId);
    if (!prod) throw new Error('Product not found.');

    const qty = new Decimal(input.quantity || 0);
    if (qty.lte(0)) throw new Error('Movement quantity must be greater than zero.');

    const relevant = state.inventoryMovements.filter(
      (m) => m.businessId === businessId && m.warehouseId === wh.id && m.productId === prod.id,
    );
    const onHand = relevant.reduce((acc, m) => acc.plus(m.quantityDelta), new Decimal(0));
    const val = relevant.reduce((acc, m) => acc.plus(m.totalCostBase), new Decimal(0));

    let qtyDelta: Decimal;
    let unitCost: Decimal;
    let totalCost: Decimal;
    if (input.movementType === 'adjustment_out') {
      if (qty.gt(onHand)) {
        throw new Error(`Insufficient stock: requested ${qty.toFixed(4)}, available ${onHand.toFixed(4)}.`);
      }
      qtyDelta = qty.neg();
      unitCost = onHand.gt(0) ? val.div(onHand) : new Decimal(0);
      totalCost = qty.times(unitCost).neg();
    } else {
      qtyDelta = qty;
      unitCost = Decimal.max(0, new Decimal(input.unitCostBase || 0));
      totalCost = qty.times(unitCost);
    }

    const mov: InventoryMovement = {
      id: makeId(),
      businessId,
      warehouseId: wh.id,
      productId: prod.id,
      movementDate: input.movementDate,
      movementType: input.movementType,
      quantityDelta: qtyDelta.toFixed(4),
      unitCostBase: unitCost.toFixed(6),
      totalCostBase: totalCost.toFixed(4),
      sourceType: null,
      sourceId: null,
      transferGroupId: null,
      reversedMovementId: null,
      idempotencyKey: reqId,
      notes: input.notes?.trim() || null,
      status: 'posted',
      createdAt: nowIso(),
    };
    state.inventoryMovements.unshift(mov);
    appendAudit(state, businessId, 'record_inventory_movement', 'inventory_movements', mov.id, `${input.movementType}: ${qtyDelta.toFixed(2)} ${prod.name}`);
    writeState(state);
    return mov;
  },

  transferWarehouseStock(businessId: string, input: WarehouseTransferInput): string {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'inventory.write');

    if (input.fromWarehouseId === input.toWarehouseId) {
      throw new Error('Source and destination warehouses must differ.');
    }
    const qty = new Decimal(input.quantity || 0);
    if (qty.lte(0)) throw new Error('Transfer quantity must be greater than zero.');

    const reqId = input.idempotencyKey?.trim() || null;
    if (reqId) {
      const existing = state.inventoryMovements.find(
        (m) => m.businessId === businessId && m.idempotencyKey === `${reqId}:out`,
      );
      if (existing?.transferGroupId) return existing.transferGroupId;
    }

    const fromWh = state.warehouses.find((w) => w.id === input.fromWarehouseId && w.businessId === businessId && w.isActive);
    const toWh = state.warehouses.find((w) => w.id === input.toWarehouseId && w.businessId === businessId && w.isActive);
    if (!fromWh || !toWh) throw new Error('Both source and destination warehouses must be active.');

    const prod = state.products.find((p) => p.id === input.productId && p.businessId === businessId);
    if (!prod) throw new Error('Product not found.');

    const srcMovs = state.inventoryMovements.filter(
      (m) => m.businessId === businessId && m.warehouseId === fromWh.id && m.productId === prod.id,
    );
    const onHand = srcMovs.reduce((acc, m) => acc.plus(m.quantityDelta), new Decimal(0));
    const val = srcMovs.reduce((acc, m) => acc.plus(m.totalCostBase), new Decimal(0));
    if (qty.gt(onHand)) {
      throw new Error(`Insufficient stock in ${fromWh.name}: requested ${qty.toFixed(4)}, available ${onHand.toFixed(4)}.`);
    }

    const unitCost = onHand.gt(0) ? val.div(onHand) : new Decimal(0);
    const totalCost = qty.times(unitCost);
    const groupId = makeId();
    const ts = nowIso();

    state.inventoryMovements.unshift(
      {
        id: makeId(),
        businessId,
        warehouseId: fromWh.id,
        productId: prod.id,
        movementDate: input.transferDate,
        movementType: 'warehouse_transfer_out',
        quantityDelta: qty.neg().toFixed(4),
        unitCostBase: unitCost.toFixed(6),
        totalCostBase: totalCost.neg().toFixed(4),
        sourceType: null,
        sourceId: null,
        transferGroupId: groupId,
        reversedMovementId: null,
        idempotencyKey: reqId ? `${reqId}:out` : null,
        notes: input.notes?.trim() || `Transfer to ${toWh.name}`,
        status: 'posted',
        createdAt: ts,
      },
      {
        id: makeId(),
        businessId,
        warehouseId: toWh.id,
        productId: prod.id,
        movementDate: input.transferDate,
        movementType: 'warehouse_transfer_in',
        quantityDelta: qty.toFixed(4),
        unitCostBase: unitCost.toFixed(6),
        totalCostBase: totalCost.toFixed(4),
        sourceType: null,
        sourceId: null,
        transferGroupId: groupId,
        reversedMovementId: null,
        idempotencyKey: reqId ? `${reqId}:in` : null,
        notes: input.notes?.trim() || `Transfer from ${fromWh.name}`,
        status: 'posted',
        createdAt: ts,
      },
    );

    appendAudit(state, businessId, 'transfer_warehouse_stock', 'inventory_movements', groupId, `Transferred ${qty.toFixed(2)} ${prod.name}: ${fromWh.name} → ${toWh.name}`);
    writeState(state);
    return groupId;
  },

  reverseInventoryMovement(businessId: string, movementId: string, reason: string): InventoryMovement {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'inventory.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Reversal reason is required.');

    const orig = state.inventoryMovements.find((m) => m.id === movementId && m.businessId === businessId);
    if (!orig) throw new Error('Inventory movement not found.');
    if (orig.status === 'reversed') throw new Error('Inventory movement is already reversed.');
    if (orig.movementType === 'reversal') throw new Error('A reversal movement cannot be reversed again.');
    if (orig.sourceType === 'stock_dispatch' || orig.sourceType === 'vendor_return') {
      throw new Error(`Reverse the linked ${orig.sourceType} record instead of manually reversing this ledger line.`);
    }

    const ts = nowIso();
    const dateStr = ts.slice(0, 10);
    let lastRev!: InventoryMovement;

    const legs = orig.transferGroupId
      ? state.inventoryMovements.filter(
          (m) => m.businessId === businessId && m.transferGroupId === orig.transferGroupId && m.status === 'posted',
        )
      : [orig];

    for (const leg of legs) {
      if (new Decimal(leg.quantityDelta).gt(0)) {
        const onHand = state.inventoryMovements
          .filter((m) => m.businessId === businessId && m.warehouseId === leg.warehouseId && m.productId === leg.productId)
          .reduce((acc, m) => acc.plus(m.quantityDelta), new Decimal(0));
        if (onHand.minus(leg.quantityDelta).lt(0)) {
          throw new Error('Cannot reverse movement: insufficient remaining stock in warehouse.');
        }
      }
    }

    for (const leg of legs) {
      leg.status = 'reversed';
      const rev: InventoryMovement = {
        id: makeId(),
        businessId,
        warehouseId: leg.warehouseId,
        productId: leg.productId,
        movementDate: dateStr,
        movementType: 'reversal',
        quantityDelta: new Decimal(leg.quantityDelta).neg().toFixed(4),
        unitCostBase: leg.unitCostBase,
        totalCostBase: new Decimal(leg.totalCostBase).neg().toFixed(4),
        sourceType: null,
        sourceId: null,
        transferGroupId: leg.transferGroupId,
        reversedMovementId: leg.id,
        idempotencyKey: null,
        notes: `Reversal: ${cleanReason}`,
        status: 'posted',
        createdAt: ts,
      };
      state.inventoryMovements.unshift(rev);
      lastRev = rev;
    }

    appendAudit(state, businessId, 'reverse_inventory_movement', 'inventory_movements', lastRev.id, `Reversed movement ${orig.id}: ${cleanReason}`);
    writeState(state);
    return lastRev;
  },

  listStockDispatches(businessId: string): StockDispatch[] {
    return (readState().stockDispatches ?? [])
      .filter((d) => d.businessId === businessId)
      .sort((a, b) => b.dispatchDate.localeCompare(a.dispatchDate) || b.createdAt.localeCompare(a.createdAt));
  },

  createStockDispatch(businessId: string, input: StockDispatchInput): StockDispatch {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'inventory.write');

    const reqId = input.idempotencyKey?.trim() || null;
    if (reqId) {
      const existing = state.stockDispatches.find(
        (d) => d.businessId === businessId && d.idempotencyKey === reqId,
      );
      if (existing) return existing;
    }

    const inv = state.invoices.find((i) => i.id === input.invoiceId && i.businessId === businessId);
    if (!inv || inv.status !== 'issued') throw new Error('Stock dispatch requires an issued invoice.');
    const wh = state.warehouses.find((w) => w.id === input.warehouseId && w.businessId === businessId && w.isActive);
    if (!wh) throw new Error('Active warehouse not found.');
    if (!input.items.length) throw new Error('At least one dispatch line item is required.');

    const docNo = consumeNextDocumentNumber(state, businessId, 'stock_dispatch');
    const dispatchId = makeId();
    const ts = nowIso();
    let totalCogs = new Decimal(0);
    const builtItems: StockDispatch['items'] = [];

    for (const itemIn of input.items) {
      const qty = new Decimal(itemIn.quantity || 0);
      if (qty.lte(0)) throw new Error('Dispatch quantity must be greater than zero.');
      const invItem = inv.items.find((li) => li.id === itemIn.invoiceItemId && li.productId);
      if (!invItem || !invItem.productId) throw new Error('Matching product invoice line not found.');

      const alreadyDispatched = state.stockDispatches
        .filter((d) => d.businessId === businessId && d.status === 'posted')
        .flatMap((d) => d.items)
        .filter((di) => di.invoiceItemId === invItem.id)
        .reduce((acc, di) => acc.plus(di.quantity), new Decimal(0));

      if (alreadyDispatched.plus(qty).gt(invItem.quantity)) {
        throw new Error(`Dispatch quantity exceeds remaining undispatched quantity on ${inv.documentNumber}.`);
      }

      const movs = state.inventoryMovements.filter(
        (m) => m.businessId === businessId && m.warehouseId === wh.id && m.productId === invItem.productId,
      );
      const onHand = movs.reduce((acc, m) => acc.plus(m.quantityDelta), new Decimal(0));
      const val = movs.reduce((acc, m) => acc.plus(m.totalCostBase), new Decimal(0));
      if (qty.gt(onHand)) {
        throw new Error(`Insufficient stock in ${wh.name}: requested ${qty.toFixed(4)}, available ${onHand.toFixed(4)}.`);
      }

      const unitCost = onHand.gt(0) ? val.div(onHand) : new Decimal(0);
      const cogs = qty.times(unitCost);
      totalCogs = totalCogs.plus(cogs);

      const movId = makeId();
      state.inventoryMovements.unshift({
        id: movId,
        businessId,
        warehouseId: wh.id,
        productId: invItem.productId,
        movementDate: input.dispatchDate,
        movementType: 'sale_dispatch',
        quantityDelta: qty.neg().toFixed(4),
        unitCostBase: unitCost.toFixed(6),
        totalCostBase: cogs.neg().toFixed(4),
        sourceType: 'stock_dispatch',
        sourceId: dispatchId,
        transferGroupId: null,
        reversedMovementId: null,
        idempotencyKey: null,
        notes: `Dispatch ${docNo} for ${inv.documentNumber}`,
        status: 'posted',
        createdAt: ts,
      });

      builtItems.push({
        id: makeId(),
        businessId,
        dispatchId,
        invoiceItemId: invItem.id,
        productId: invItem.productId,
        quantity: qty.toFixed(4),
        unitCostBase: unitCost.toFixed(6),
        cogsTotalBase: cogs.toFixed(4),
        inventoryMovementId: movId,
      });
    }

    const dispatch: StockDispatch = {
      id: dispatchId,
      businessId,
      documentNumber: docNo,
      invoiceId: inv.id,
      warehouseId: wh.id,
      dispatchDate: input.dispatchDate,
      totalCogsBase: totalCogs.toFixed(4),
      notes: input.notes?.trim() || null,
      idempotencyKey: reqId,
      status: 'posted',
      reversedAt: null,
      reverseReason: null,
      createdAt: ts,
      updatedAt: ts,
      items: builtItems,
    };
    state.stockDispatches.unshift(dispatch);
    appendAudit(state, businessId, 'create_stock_dispatch', 'stock_dispatches', dispatch.id, `Created dispatch ${docNo} for ${inv.documentNumber} (COGS ${totalCogs.toFixed(2)})`);
    writeState(state);
    return dispatch;
  },

  reverseStockDispatch(businessId: string, dispatchId: string, reason: string): StockDispatch {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'inventory.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Reversal reason is required.');

    const dispatch = state.stockDispatches.find((d) => d.id === dispatchId && d.businessId === businessId);
    if (!dispatch) throw new Error('Stock dispatch not found.');
    if (dispatch.status === 'reversed') throw new Error('Stock dispatch is already reversed.');

    const ts = nowIso();
    const dateStr = ts.slice(0, 10);
    for (const item of dispatch.items) {
      if (!item.inventoryMovementId) continue;
      const orig = state.inventoryMovements.find((m) => m.id === item.inventoryMovementId && m.businessId === businessId);
      if (orig && orig.status === 'posted') {
        orig.status = 'reversed';
        state.inventoryMovements.unshift({
          id: makeId(),
          businessId,
          warehouseId: orig.warehouseId,
          productId: orig.productId,
          movementDate: dateStr,
          movementType: 'reversal',
          quantityDelta: new Decimal(orig.quantityDelta).neg().toFixed(4),
          unitCostBase: orig.unitCostBase,
          totalCostBase: new Decimal(orig.totalCostBase).neg().toFixed(4),
          sourceType: 'stock_dispatch',
          sourceId: dispatch.id,
          transferGroupId: null,
          reversedMovementId: orig.id,
          idempotencyKey: null,
          notes: `Dispatch reversal ${dispatch.documentNumber}: ${cleanReason}`,
          status: 'posted',
          createdAt: ts,
        });
      }
    }

    dispatch.status = 'reversed';
    dispatch.reversedAt = ts;
    dispatch.reverseReason = cleanReason;
    dispatch.updatedAt = ts;
    appendAudit(state, businessId, 'reverse_stock_dispatch', 'stock_dispatches', dispatch.id, `Reversed ${dispatch.documentNumber}: ${cleanReason}`);
    writeState(state);
    return dispatch;
  },

  getCogsSummary(businessId: string, dateFrom?: string, dateTo?: string): { dispatchCount: number; totalCogsBase: string } {
    const state = readState();
    const biz = state.businesses.find((b) => b.id === businessId);
    const set = state.settings.find((s) => s.businessId === businessId);
    return deriveCogsSummary(
      (state.stockDispatches ?? []).filter((d) => d.businessId === businessId),
      dateFrom,
      dateTo,
      getEffectiveDecimalPlaces(biz?.defaultCurrency ?? 'USD'),
      set?.roundingMode ?? 'half_up',
    );
  },

  listVendorReturns(businessId: string): VendorReturn[] {
    return (readState().vendorReturns ?? [])
      .filter((r) => r.businessId === businessId)
      .sort((a, b) => b.returnDate.localeCompare(a.returnDate) || b.createdAt.localeCompare(a.createdAt));
  },

  recordVendorReturn(businessId: string, input: VendorReturnInput): VendorReturn {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'purchases.write');
    assertValidVendorReturnDecision(input.decision);

    const reqId = input.idempotencyKey?.trim() || null;
    if (reqId) {
      const existing = state.vendorReturns.find((r) => r.businessId === businessId && r.idempotencyKey === reqId);
      if (existing) return existing;
    }

    const cleanReason = input.reason.trim();
    if (!cleanReason) throw new Error('Vendor return reason is required.');

    const bill = state.purchaseBills.find((b) => b.id === input.purchaseBillId && b.businessId === businessId);
    if (!bill || bill.status !== 'issued') throw new Error('Vendor return requires an issued purchase bill.');
    const billItem = bill.items.find((i) => i.id === input.purchaseBillItemId && i.productId);
    if (!billItem || !billItem.productId) throw new Error('Matching purchase bill product line not found.');

    const qty = new Decimal(input.quantity || 0);
    const returnedQty = state.vendorReturns
      .filter((r) => r.businessId === businessId && r.purchaseBillItemId === billItem.id && r.status === 'recorded')
      .reduce((acc, r) => acc.plus(r.quantity), new Decimal(0));
    if (qty.lte(0) || returnedQty.plus(qty).gt(billItem.quantity)) {
      throw new Error(`Return quantity exceeds eligible remaining billed quantity.`);
    }

    const set = state.settings.find((s) => s.businessId === businessId)!;
    const biz = state.businesses.find((b) => b.id === businessId)!;
    const txDecimals = getEffectiveDecimalPlaces(bill.transactionCurrency, set.decimalPlacesOverride);
    const baseDecimals = getEffectiveDecimalPlaces(biz.defaultCurrency);
    const unitCostBase = new Decimal(billItem.quantity).gt(0)
      ? new Decimal(billItem.lineSubtotal).div(billItem.quantity).times(bill.exchangeRate)
      : new Decimal(0);

    let agreedCredit: string;
    let baseCredit: string;
    let warehouseId: string | null = null;
    let movId: string | null = null;
    const ts = nowIso();
    const retId = makeId();

    if (input.decision === 'accepted') {
      if (input.warehouseId) {
        throw new Error('Accepted vendor return must not add returned goods into available warehouse stock.');
      }
      const bal = derivePurchaseBillBalance(
        bill,
        {
          vendorPayments: state.vendorPayments.filter((p) => p.businessId === businessId),
          vendorRefunds: state.vendorPaymentRefunds.filter((r) => r.businessId === businessId),
          vendorReturns: state.vendorReturns.filter((r) => r.businessId === businessId),
        },
        undefined,
        set.decimalPlacesOverride,
      );
      const credDec = new Decimal(input.agreedCreditAmount || 0);
      if (credDec.lte(0) || credDec.gt(bal.balanceDue)) {
        throw new Error(`Accepted vendor credit must be > 0 and <= remaining bill payable (${bal.balanceDue}).`);
      }
      agreedCredit = roundToStorageString(credDec, txDecimals, set.roundingMode);
      baseCredit = roundToStorageString(credDec.times(bill.exchangeRate), baseDecimals, set.roundingMode);
    } else {
      if (!input.warehouseId) {
        throw new Error('Refused vendor return requires a destination warehouse to receive returned goods.');
      }
      const wh = state.warehouses.find((w) => w.id === input.warehouseId && w.businessId === businessId && w.isActive);
      if (!wh) throw new Error('Destination warehouse not found.');
      warehouseId = wh.id;
      agreedCredit = roundToStorageString(0, txDecimals, set.roundingMode);
      baseCredit = roundToStorageString(0, baseDecimals, set.roundingMode);
      movId = makeId();
      state.inventoryMovements.unshift({
        id: movId,
        businessId,
        warehouseId: wh.id,
        productId: billItem.productId,
        movementDate: input.returnDate,
        movementType: 'vendor_refusal_receipt',
        quantityDelta: qty.toFixed(4),
        unitCostBase: unitCostBase.toFixed(6),
        totalCostBase: qty.times(unitCostBase).toFixed(4),
        sourceType: 'vendor_return',
        sourceId: retId,
        transferGroupId: null,
        reversedMovementId: null,
        idempotencyKey: reqId ? `${reqId}:refusal_in` : null,
        notes: `Refused vendor return received: ${cleanReason}`,
        status: 'posted',
        createdAt: ts,
      });
    }

    const docNo = consumeNextDocumentNumber(state, businessId, 'vendor_return');
    const vret: VendorReturn = {
      id: retId,
      businessId,
      documentNumber: docNo,
      purchaseBillId: bill.id,
      purchaseBillItemId: billItem.id,
      partyId: bill.partyId,
      productId: billItem.productId,
      returnDate: input.returnDate,
      decision: input.decision,
      quantity: qty.toFixed(4),
      transactionCurrency: bill.transactionCurrency,
      baseCurrency: bill.baseCurrency,
      exchangeRate: bill.exchangeRate,
      agreedCreditAmount: agreedCredit,
      baseCreditAmount: baseCredit,
      unitCostBase: unitCostBase.toFixed(6),
      warehouseId,
      inventoryMovementId: movId,
      reason: cleanReason,
      idempotencyKey: reqId,
      status: 'recorded',
      reversedAt: null,
      reverseReason: null,
      createdAt: ts,
      updatedAt: ts,
    };

    state.vendorReturns.unshift(vret);
    appendAudit(state, businessId, 'record_vendor_return', 'vendor_returns', vret.id, `Recorded ${input.decision} vendor return ${docNo} on ${bill.documentNumber}`);
    writeState(state);
    return vret;
  },

  reverseVendorReturn(businessId: string, vendorReturnId: string, reason: string): VendorReturn {
    const state = readState();
    assertModuleEnabled(state, businessId, 'returns_warehouse');
    assertDemoPermission(state, businessId, 'purchases.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Reversal reason is required.');

    const vret = state.vendorReturns.find((r) => r.id === vendorReturnId && r.businessId === businessId);
    if (!vret) throw new Error('Vendor return not found.');
    if (vret.status === 'reversed') throw new Error('Vendor return is already reversed.');

    const ts = nowIso();
    if (vret.decision === 'refused' && vret.inventoryMovementId) {
      const orig = state.inventoryMovements.find((m) => m.id === vret.inventoryMovementId && m.businessId === businessId);
      if (orig && orig.status === 'posted') {
        const onHand = state.inventoryMovements
          .filter((m) => m.businessId === businessId && m.warehouseId === orig.warehouseId && m.productId === orig.productId)
          .reduce((acc, m) => acc.plus(m.quantityDelta), new Decimal(0));
        if (onHand.minus(orig.quantityDelta).lt(0)) {
          throw new Error('Cannot reverse refused vendor return: returned goods have already been moved or dispatched.');
        }
        orig.status = 'reversed';
        state.inventoryMovements.unshift({
          id: makeId(),
          businessId,
          warehouseId: orig.warehouseId,
          productId: orig.productId,
          movementDate: ts.slice(0, 10),
          movementType: 'reversal',
          quantityDelta: new Decimal(orig.quantityDelta).neg().toFixed(4),
          unitCostBase: orig.unitCostBase,
          totalCostBase: new Decimal(orig.totalCostBase).neg().toFixed(4),
          sourceType: 'vendor_return',
          sourceId: vret.id,
          transferGroupId: null,
          reversedMovementId: orig.id,
          idempotencyKey: null,
          notes: `Vendor return reversal ${vret.documentNumber}: ${cleanReason}`,
          status: 'posted',
          createdAt: ts,
        });
      }
    }

    vret.status = 'reversed';
    vret.reversedAt = ts;
    vret.reverseReason = cleanReason;
    vret.updatedAt = ts;
    appendAudit(state, businessId, 'reverse_vendor_return', 'vendor_returns', vret.id, `Reversed ${vret.documentNumber}: ${cleanReason}`);
    writeState(state);
    return vret;
  },

  listCashBankAccounts(businessId: string): Array<CashBankAccount & { movementNet: string; currentBalance: string }> {
    const state = readState();
    const set = state.settings.find((s) => s.businessId === businessId);
    const movs = (state.cashBankMovements ?? []).filter((m) => m.businessId === businessId);
    return (state.cashBankAccounts ?? [])
      .filter((a) => a.businessId === businessId)
      .sort((a, b) => a.accountType.localeCompare(b.accountType) || a.name.localeCompare(b.name))
      .map((acc) => {
        const bal = deriveCashAccountBalance(acc, movs, set?.decimalPlacesOverride, set?.roundingMode ?? 'half_up');
        return { ...acc, movementNet: bal.movementNet, currentBalance: bal.currentBalance };
      });
  },

  upsertCashBankAccount(businessId: string, input: CashBankAccountInput): CashBankAccount {
    const state = readState();
    assertModuleEnabled(state, businessId, 'cash_bank');
    assertDemoPermission(state, businessId, 'cash_bank.write');
    const name = input.name.trim();
    if (!name) throw new Error('Account name is required.');
    const currency = input.currency.trim().toUpperCase();
    const set = state.settings.find((s) => s.businessId === businessId);
    const decimals = getEffectiveDecimalPlaces(currency, set?.decimalPlacesOverride);
    const opening = roundToStorageString(input.openingBalance || '0', decimals, set?.roundingMode ?? 'half_up');
    const ts = nowIso();

    let acc: CashBankAccount;
    if (input.id) {
      const existing = state.cashBankAccounts.find((a) => a.id === input.id && a.businessId === businessId);
      if (!existing) throw new Error('Cash & Bank account not found.');
      existing.name = name;
      existing.accountType = input.accountType;
      existing.institutionName = input.institutionName?.trim() || null;
      existing.accountNumberLast4 = input.accountNumberLast4?.trim() || null;
      existing.openingBalance = opening;
      existing.openingBalanceDate = input.openingBalanceDate;
      existing.isActive = input.isActive ?? existing.isActive;
      existing.updatedAt = ts;
      acc = existing;
    } else {
      const dup = state.cashBankAccounts.find(
        (a) => a.businessId === businessId && a.name.toLowerCase() === name.toLowerCase(),
      );
      if (dup) throw new Error(`Account "${name}" already exists.`);
      acc = {
        id: makeId(),
        businessId,
        name,
        accountType: input.accountType,
        currency,
        institutionName: input.institutionName?.trim() || null,
        accountNumberLast4: input.accountNumberLast4?.trim() || null,
        openingBalance: opening,
        openingBalanceDate: input.openingBalanceDate,
        isActive: input.isActive ?? true,
        createdAt: ts,
        updatedAt: ts,
      };
      state.cashBankAccounts.push(acc);
    }
    appendAudit(state, businessId, 'upsert_cash_bank_account', 'cash_bank_accounts', acc.id, `Saved ${acc.accountType} account ${acc.name} (${acc.currency})`);
    writeState(state);
    return acc;
  },

  listCashBankMovements(businessId: string, accountId?: string): CashBankMovement[] {
    return (readState().cashBankMovements ?? [])
      .filter((m) => m.businessId === businessId && (!accountId || m.accountId === accountId))
      .sort((a, b) => b.movementDate.localeCompare(a.movementDate) || b.createdAt.localeCompare(a.createdAt));
  },

  recordCashBankMovement(businessId: string, input: CashBankMovementInput): CashBankMovement {
    const state = readState();
    assertModuleEnabled(state, businessId, 'cash_bank');
    assertDemoPermission(state, businessId, 'cash_bank.write');

    const reqId = input.idempotencyKey?.trim() || null;
    if (reqId) {
      const existing = state.cashBankMovements.find((m) => m.businessId === businessId && m.idempotencyKey === reqId);
      if (existing) return existing;
    }

    const acc = state.cashBankAccounts.find((a) => a.id === input.accountId && a.businessId === businessId && a.isActive);
    if (!acc) throw new Error('Active Cash & Bank account not found.');
    const set = state.settings.find((s) => s.businessId === businessId);
    const decimals = getEffectiveDecimalPlaces(acc.currency, set?.decimalPlacesOverride);
    const amtStr = roundToStorageString(input.amount || '0', decimals, set?.roundingMode ?? 'half_up');
    if (new Decimal(amtStr).lte(0)) throw new Error('Movement amount must be greater than zero.');
    const cleanDesc = input.description.trim();
    if (!cleanDesc) throw new Error('Description is required.');

    const dir: 'in' | 'out' =
      input.movementType === 'deposit'
        ? 'in'
        : input.movementType === 'withdrawal'
          ? 'out'
          : input.direction ?? 'in';
    const docNo = consumeNextDocumentNumber(state, businessId, 'cash_movement');
    const ts = nowIso();
    const mov: CashBankMovement = {
      id: makeId(),
      businessId,
      accountId: acc.id,
      documentNumber: docNo,
      movementDate: input.movementDate,
      movementType: input.movementType,
      direction: dir,
      currency: acc.currency,
      amount: amtStr,
      signedAmount: dir === 'in' ? amtStr : new Decimal(amtStr).neg().toFixed(decimals),
      description: cleanDesc,
      referenceNo: input.referenceNo?.trim() || null,
      sourceType: null,
      sourceId: null,
      transferGroupId: null,
      idempotencyKey: reqId,
      status: 'posted',
      voidedAt: null,
      voidReason: null,
      createdAt: ts,
      updatedAt: ts,
    };
    assertValidCashMovement(mov);
    state.cashBankMovements.unshift(mov);
    appendAudit(state, businessId, 'record_cash_bank_movement', 'cash_bank_movements', mov.id, `${docNo}: ${input.movementType} ${acc.currency} ${amtStr}`);
    writeState(state);
    return mov;
  },

  transferCashBank(businessId: string, input: CashBankTransferInput): string {
    const state = readState();
    assertModuleEnabled(state, businessId, 'cash_bank');
    assertDemoPermission(state, businessId, 'cash_bank.write');

    if (input.fromAccountId === input.toAccountId) {
      throw new Error('Source and destination accounts must differ.');
    }
    const reqId = input.idempotencyKey?.trim() || null;
    if (reqId) {
      const existing = state.cashBankMovements.find((m) => m.businessId === businessId && m.idempotencyKey === `${reqId}:out`);
      if (existing?.transferGroupId) return existing.transferGroupId;
    }

    const from = state.cashBankAccounts.find((a) => a.id === input.fromAccountId && a.businessId === businessId && a.isActive);
    const to = state.cashBankAccounts.find((a) => a.id === input.toAccountId && a.businessId === businessId && a.isActive);
    if (!from || !to) throw new Error('Both source and destination accounts must be active.');
    if (from.currency !== to.currency) {
      throw new Error(`Cross-currency transfers require explicit FX conversion (${from.currency} vs ${to.currency}).`);
    }

    const set = state.settings.find((s) => s.businessId === businessId);
    const decimals = getEffectiveDecimalPlaces(from.currency, set?.decimalPlacesOverride);
    const amtStr = roundToStorageString(input.amount || '0', decimals, set?.roundingMode ?? 'half_up');
    if (new Decimal(amtStr).lte(0)) throw new Error('Transfer amount must be greater than zero.');
    const cleanDesc = input.description.trim() || `Transfer ${from.name} → ${to.name}`;

    const groupId = makeId();
    const outNo = consumeNextDocumentNumber(state, businessId, 'cash_movement');
    const inNo = consumeNextDocumentNumber(state, businessId, 'cash_movement');
    const ts = nowIso();

    state.cashBankMovements.unshift(
      {
        id: makeId(),
        businessId,
        accountId: from.id,
        documentNumber: outNo,
        movementDate: input.transferDate,
        movementType: 'transfer_out',
        direction: 'out',
        currency: from.currency,
        amount: amtStr,
        signedAmount: new Decimal(amtStr).neg().toFixed(decimals),
        description: cleanDesc,
        referenceNo: input.referenceNo?.trim() || null,
        sourceType: null,
        sourceId: null,
        transferGroupId: groupId,
        idempotencyKey: reqId ? `${reqId}:out` : null,
        status: 'posted',
        voidedAt: null,
        voidReason: null,
        createdAt: ts,
        updatedAt: ts,
      },
      {
        id: makeId(),
        businessId,
        accountId: to.id,
        documentNumber: inNo,
        movementDate: input.transferDate,
        movementType: 'transfer_in',
        direction: 'in',
        currency: to.currency,
        amount: amtStr,
        signedAmount: amtStr,
        description: cleanDesc,
        referenceNo: input.referenceNo?.trim() || null,
        sourceType: null,
        sourceId: null,
        transferGroupId: groupId,
        idempotencyKey: reqId ? `${reqId}:in` : null,
        status: 'posted',
        voidedAt: null,
        voidReason: null,
        createdAt: ts,
        updatedAt: ts,
      },
    );

    appendAudit(state, businessId, 'transfer_cash_bank', 'cash_bank_movements', groupId, `Transferred ${from.currency} ${amtStr}: ${from.name} → ${to.name}`);
    writeState(state);
    return groupId;
  },

  voidCashBankMovement(businessId: string, movementId: string, reason: string): CashBankMovement {
    const state = readState();
    assertModuleEnabled(state, businessId, 'cash_bank');
    assertDemoPermission(state, businessId, 'cash_bank.write');
    const cleanReason = reason.trim();
    if (!cleanReason) throw new Error('Void reason is required.');

    const mov = state.cashBankMovements.find((m) => m.id === movementId && m.businessId === businessId);
    if (!mov) throw new Error('Cash & Bank movement not found.');
    if (mov.status === 'voided') throw new Error('Cash & Bank movement is already voided.');

    if (mov.sourceType && mov.sourceId) {
      let sourceActive = false;
      if (mov.sourceType === 'customer_payment') {
        sourceActive = state.payments.some((p) => p.id === mov.sourceId && p.businessId === businessId && p.status === 'recorded');
      } else if (mov.sourceType === 'payment_refund') {
        sourceActive = state.paymentRefunds.some((r) => r.id === mov.sourceId && r.businessId === businessId && r.status === 'recorded');
      } else if (mov.sourceType === 'vendor_payment') {
        sourceActive = state.vendorPayments.some((vp) => vp.id === mov.sourceId && vp.businessId === businessId && vp.status === 'recorded');
      } else if (mov.sourceType === 'vendor_refund') {
        sourceActive = state.vendorPaymentRefunds.some((vr) => vr.id === mov.sourceId && vr.businessId === businessId && vr.status === 'recorded');
      } else if (mov.sourceType === 'expense') {
        sourceActive = state.expenses.some((e) => e.id === mov.sourceId && e.businessId === businessId && e.status === 'recorded');
      }
      if (sourceActive) {
        throw new Error(
          `Cannot manually void a source-linked cash movement while the source ${mov.sourceType} is still active. Void/reverse the source transaction first.`,
        );
      }
    }

    const ts = nowIso();
    if (mov.transferGroupId) {
      for (const leg of state.cashBankMovements) {
        if (leg.businessId === businessId && leg.transferGroupId === mov.transferGroupId && leg.status === 'posted') {
          leg.status = 'voided';
          leg.voidedAt = ts;
          leg.voidReason = cleanReason;
          leg.updatedAt = ts;
        }
      }
    } else {
      mov.status = 'voided';
      mov.voidedAt = ts;
      mov.voidReason = cleanReason;
      mov.updatedAt = ts;
    }

    appendAudit(state, businessId, 'void_cash_bank_movement', 'cash_bank_movements', mov.id, `Voided ${mov.documentNumber}: ${cleanReason}`);
    writeState(state);
    return mov;
  },

  listBankReconciliations(businessId: string, accountId?: string): BankReconciliationSession[] {
    return (readState().bankReconciliations ?? [])
      .filter((s) => s.businessId === businessId && (!accountId || s.accountId === accountId))
      .sort((a, b) => b.statementDate.localeCompare(a.statementDate) || b.createdAt.localeCompare(a.createdAt));
  },

  createBankReconciliation(businessId: string, input: BankReconciliationInput): BankReconciliationSession {
    const state = readState();
    assertModuleEnabled(state, businessId, 'cash_bank');
    assertDemoPermission(state, businessId, 'cash_bank.write');

    const acc = state.cashBankAccounts.find((a) => a.id === input.accountId && a.businessId === businessId);
    if (!acc) throw new Error('Cash & Bank account not found.');
    const set = state.settings.find((s) => s.businessId === businessId);
    const decimals = getEffectiveDecimalPlaces(acc.currency, set?.decimalPlacesOverride);
    const sessId = makeId();
    const ts = nowIso();

    const lines: BankStatementLine[] = input.lines.map((l) => ({
      id: makeId(),
      businessId,
      sessionId: sessId,
      lineDate: l.lineDate,
      description: l.description.trim() || 'Statement Line',
      referenceNo: l.referenceNo?.trim() || null,
      signedAmount: roundToStorageString(l.signedAmount || '0', decimals, set?.roundingMode ?? 'half_up'),
      matchedMovementId: null,
    }));

    const summary = deriveReconciliationSummary(
      acc,
      state.cashBankMovements.filter((m) => m.businessId === businessId),
      {
        statementDate: input.statementDate,
        statementClosingBalance: input.statementClosingBalance,
        lines,
      },
      set?.decimalPlacesOverride,
      set?.roundingMode ?? 'half_up',
    );

    const session: BankReconciliationSession = {
      id: sessId,
      businessId,
      accountId: acc.id,
      statementDate: input.statementDate,
      statementClosingBalance: roundToStorageString(input.statementClosingBalance || '0', decimals, set?.roundingMode ?? 'half_up'),
      bookBalance: summary.bookBalance,
      matchedBalance: summary.matchedBalance,
      differenceAmount: summary.differenceAmount,
      notes: input.notes?.trim() || null,
      status: 'draft',
      finalizedAt: null,
      createdAt: ts,
      updatedAt: ts,
      lines,
    };

    state.bankReconciliations.unshift(session);
    appendAudit(state, businessId, 'create_bank_reconciliation', 'bank_reconciliation_sessions', session.id, `Started reconciliation for ${acc.name} (${input.statementDate})`);
    writeState(state);
    return session;
  },

  matchStatementLine(
    businessId: string,
    sessionId: string,
    lineId: string,
    movementId: string | null,
  ): BankReconciliationSession {
    const state = readState();
    assertModuleEnabled(state, businessId, 'cash_bank');
    assertDemoPermission(state, businessId, 'cash_bank.write');

    const sess = state.bankReconciliations.find((s) => s.id === sessionId && s.businessId === businessId);
    if (!sess) throw new Error('Reconciliation session not found.');
    if (sess.status === 'finalized') throw new Error('Finalized reconciliation session cannot be modified.');

    const line = sess.lines.find((l) => l.id === lineId);
    if (!line) throw new Error('Statement line not found.');
    if (movementId) {
      const mov = state.cashBankMovements.find(
        (m) => m.id === movementId && m.businessId === businessId && m.accountId === sess.accountId && m.status === 'posted',
      );
      if (!mov) throw new Error('Matching posted movement not found in this account.');
    }
    line.matchedMovementId = movementId;

    const acc = state.cashBankAccounts.find((a) => a.id === sess.accountId)!;
    const set = state.settings.find((s) => s.businessId === businessId);
    const summary = deriveReconciliationSummary(
      acc,
      state.cashBankMovements.filter((m) => m.businessId === businessId),
      sess,
      set?.decimalPlacesOverride,
      set?.roundingMode ?? 'half_up',
    );
    sess.bookBalance = summary.bookBalance;
    sess.matchedBalance = summary.matchedBalance;
    sess.differenceAmount = summary.differenceAmount;
    sess.updatedAt = nowIso();
    writeState(state);
    return sess;
  },

  finalizeBankReconciliation(businessId: string, sessionId: string): BankReconciliationSession {
    const state = readState();
    assertModuleEnabled(state, businessId, 'cash_bank');
    assertDemoPermission(state, businessId, 'cash_bank.write');

    const sess = state.bankReconciliations.find((s) => s.id === sessionId && s.businessId === businessId);
    if (!sess) throw new Error('Reconciliation session not found.');
    if (sess.status === 'finalized') throw new Error('Reconciliation session is already finalized.');

    const acc = state.cashBankAccounts.find((a) => a.id === sess.accountId)!;
    const set = state.settings.find((s) => s.businessId === businessId);
    const summary = deriveReconciliationSummary(
      acc,
      state.cashBankMovements.filter((m) => m.businessId === businessId),
      sess,
      set?.decimalPlacesOverride,
      set?.roundingMode ?? 'half_up',
    );
    if (summary.unmatchedCount > 0) {
      throw new Error(`All statement lines must be matched before finalizing (${summary.unmatchedCount} unmatched).`);
    }
    if (!new Decimal(summary.differenceAmount).isZero()) {
      throw new Error(`Statement closing balance does not equal book balance (difference ${summary.differenceAmount}).`);
    }

    const ts = nowIso();
    sess.status = 'finalized';
    sess.finalizedAt = ts;
    sess.updatedAt = ts;
    appendAudit(state, businessId, 'finalize_bank_reconciliation', 'bank_reconciliation_sessions', sess.id, `Finalized reconciliation for ${acc.name} (${sess.statementDate})`);
    writeState(state);
    return sess;
  },
};

function dueSafe(val: string | undefined): string {
  return val || '0';
}
