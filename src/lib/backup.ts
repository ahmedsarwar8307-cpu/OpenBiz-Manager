import { computeSha256Hex } from './rbac.ts';
import type {
  BackupExportBundle,
  BackupStorageManifestEntry,
  BackupValidationResult,
} from '../types/openbiz';

export const BACKUP_FORMAT_VERSION = 'openbiz-backup-v1' as const;
export const BACKUP_APP_VERSION = '1.0.0';
export const BACKUP_SCHEMA_VERSION = '018_daily_expense_registers';
export const BACKUP_MIGRATION_COUNT = 18;

export const ALLOWED_STORAGE_BUCKETS = new Set<BackupStorageManifestEntry['bucket']>([
  'business-assets',
  'document-pdfs',
  'expense-receipts',
]);

/**
 * Core datasets present in all openbiz-backup-v1 bundles (including legacy pre-release exports).
 */
export const CORE_REQUIRED_BACKUP_DATASETS = [
  'businessSettings',
  'businessModules',
  'taxRates',
  'documentSequences',
  'documentTemplates',
  'documentAssets',
  'productCategories',
  'expenseCategories',
  'units',
  'parties',
  'products',
  'productDefaultTaxes',
  'salespeople',
  'quotations',
  'invoices',
  'documentFiles',
  'payments',
  'paymentRefunds',
  'creditNotes',
  'purchaseBills',
  'vendorPayments',
  'vendorPaymentRefunds',
  'expenses',
  'projects',
  'projectInvoices',
  'projectCosts',
  'projectExpenses',
  'projectDocuments',
  'memberships',
  'invitations',
  'rolePermissions',
  'auditLogs',
] as const;

/**
 * Full V1 dataset list covering all 52 business-owned tables from migrations 001–018
 * (with child tables either nested on their parent or exported flatly).
 */
export const ALL_V1_BACKUP_DATASETS = [
  ...CORE_REQUIRED_BACKUP_DATASETS,
  'dailyExpenseRegisters',
  'projectMilestones',
  'projectMilestoneInvoices',
  'documentTaxLines',
  'documentVersions',
  'savedFilters',
  'notifications',
] as const;

/**
 * Live-mode exports also include customFields directly from public.custom_fields.
 */
export const ALL_LIVE_BACKUP_DATASETS = [...ALL_V1_BACKUP_DATASETS, 'customFields'] as const;

/**
 * Legacy dataset keys from the superseded 20261226000100–00300 implementation.
 * Kept only for backward compatibility with historical pre-00400 openbiz-backup-v1 bundles;
 * current Live exports use PROD_019_020_EXTENDED_DATASETS below.
 */
export const PHASE1_EXTENDED_BACKUP_DATASETS = [
  'customerOrderAdjustments',
  'warehouses',
  'inventoryMovements',
  'stockDispatches',
  'vendorReturns',
  'cashBankAccounts',
  'cashBankMovements',
  'bankReconciliations',
] as const;

export const PROD_019_020_EXTENDED_DATASETS = [
  'cashBankAccounts',
  'cashBankMovements',
  'cashBankSourceLinks',
  'cashBankReconciliations',
  'cashBankReconciliationItems',
  'warehouses',
  'inventoryMovements',
  'customerOrderAdjustments',
  'vendorReturnCases',
  'stockDispatches',
  'stockDispatchItems',
] as const;

export const ALL_PHASE1_BACKUP_DATASETS = [
  ...ALL_V1_BACKUP_DATASETS,
  ...PHASE1_EXTENDED_BACKUP_DATASETS,
] as const;

/**
 * Datasets where rows may legitimately omit a single `id` column in legacy Demo backups
 * or use a composite natural primary key in PostgreSQL.
 */
const COMPOSITE_KEY_DATASETS: Record<string, (row: Record<string, unknown>) => string | null> = {
  businessSettings: (row) => pickString(row, 'businessId', 'business_id'),
  productDefaultTaxes: (row) => {
    const pid = pickString(row, 'productId', 'product_id');
    const tid = pickString(row, 'taxRateId', 'tax_rate_id');
    return pid && tid ? `${pid}:${tid}` : null;
  },
  cashBankReconciliationItems: (row) => {
    const rid = pickString(row, 'reconciliationId', 'reconciliation_id');
    const mid = pickString(row, 'movementId', 'movement_id');
    return rid && mid ? `${rid}:${mid}` : null;
  },
};

const FORBIDDEN_SECRET_KEYS = new Set([
  'password',
  'password_hash',
  'passwordhash',
  'encrypted_password',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'service_role_key',
  'servicerolekey',
  'supabase_service_role_key',
  'recovery_token',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function pickString(row: Record<string, unknown>, camelKey: string, snakeKey: string): string | null {
  const val = row[camelKey] ?? row[snakeKey];
  if (typeof val === 'string' && val.trim().length > 0) return val;
  return null;
}

function pickArray(row: Record<string, unknown>, camelKey: string, snakeKey: string): Record<string, unknown>[] {
  const val = row[camelKey] ?? row[snakeKey];
  if (!Array.isArray(val)) return [];
  return val.filter(isPlainObject);
}

export function buildCanonicalBackupPayload(bundle: {
  formatVersion: string;
  businessId: string;
  datasets: Record<string, unknown[]>;
  storageManifest: BackupStorageManifestEntry[];
}): string {
  return JSON.stringify({
    formatVersion: bundle.formatVersion,
    businessId: bundle.businessId,
    datasets: bundle.datasets,
    storageManifest: bundle.storageManifest,
  });
}

export async function computeBackupChecksumSha256(bundle: {
  formatVersion: string;
  businessId: string;
  datasets: Record<string, unknown[]>;
  storageManifest: BackupStorageManifestEntry[];
}): Promise<string> {
  return computeSha256Hex(buildCanonicalBackupPayload(bundle));
}

function scanForForbiddenKeys(
  value: unknown,
  pathLabel: string,
  errors: string[],
  depth = 0,
): void {
  if (depth > 8 || errors.length >= 25) return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      scanForForbiddenKeys(value[i], `${pathLabel}[${i}]`, errors, depth + 1);
      if (errors.length >= 25) return;
    }
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [k, v] of Object.entries(value)) {
    const normalized = k.toLowerCase();
    if (FORBIDDEN_SECRET_KEYS.has(normalized) && v !== null && v !== undefined && v !== '') {
      errors.push(`Forbidden credential/token field "${k}" detected at ${pathLabel}.`);
      if (errors.length >= 25) return;
    }
    scanForForbiddenKeys(v, `${pathLabel}.${k}`, errors, depth + 1);
    if (errors.length >= 25) return;
  }
}

export interface ValidateBackupOptions {
  /**
   * When true, require metadata block and all V1 datasets (used for newly generated backups).
   * Defaults to false so legacy openbiz-backup-v1 bundles without metadata can still verify.
   */
  requireMetadata?: boolean;
}

export async function validateBackupBundle(
  rawBundle: unknown,
  options: ValidateBackupOptions = {},
): Promise<BackupValidationResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const missingDatasets: string[] = [];
  const duplicateIdErrors: string[] = [];
  const foreignKeyErrors: string[] = [];
  const storageManifestErrors: string[] = [];
  const secretLeakErrors: string[] = [];

  if (!isPlainObject(rawBundle)) {
    return {
      valid: false,
      expectedSha256: '',
      actualSha256: '',
      recordCountsMatch: false,
      metadataValid: false,
      errors: ['Backup payload must be a JSON object.'],
      warnings,
      missingDatasets,
      duplicateIdErrors,
      foreignKeyErrors,
      storageManifestErrors,
      secretLeakErrors,
    };
  }

  const formatVersion = rawBundle.formatVersion;
  if (formatVersion !== BACKUP_FORMAT_VERSION) {
    errors.push(`Unsupported backup formatVersion "${String(formatVersion)}" (expected "${BACKUP_FORMAT_VERSION}").`);
  }

  const mode = rawBundle.mode;
  if (mode !== 'demo' && mode !== 'live') {
    errors.push(`Invalid backup mode "${String(mode)}" (expected "demo" or "live").`);
  }

  const exportedAt = rawBundle.exportedAt;
  if (typeof exportedAt !== 'string' || Number.isNaN(Date.parse(exportedAt))) {
    errors.push('Backup exportedAt timestamp is missing or invalid ISO-8601.');
  }

  const business = rawBundle.business;
  const businessId = isPlainObject(business) && typeof business.id === 'string' && business.id.trim()
    ? business.id.trim()
    : '';
  if (!businessId) {
    errors.push('Backup business.id is missing or invalid.');
  }

  const datasets = rawBundle.datasets;
  if (!isPlainObject(datasets)) {
    errors.push('Backup datasets object is missing or invalid.');
  }

  const storageManifestRaw = rawBundle.storageManifest;
  if (!Array.isArray(storageManifestRaw)) {
    errors.push('Backup storageManifest must be an array.');
  }

  const verification = rawBundle.verification;
  if (!isPlainObject(verification)) {
    errors.push('Backup verification block is missing or invalid.');
  }

  const expectedSha256 = isPlainObject(verification) && typeof verification.checksumSha256 === 'string'
    ? verification.checksumSha256
    : '';
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) {
    errors.push('Backup verification.checksumSha256 is missing or not a valid 64-character SHA-256 hex digest.');
  }

  if (errors.length > 0 && (!isPlainObject(datasets) || !Array.isArray(storageManifestRaw) || !businessId)) {
    return {
      valid: false,
      expectedSha256,
      actualSha256: '',
      recordCountsMatch: false,
      metadataValid: false,
      errors,
      warnings,
      missingDatasets,
      duplicateIdErrors,
      foreignKeyErrors,
      storageManifestErrors,
      secretLeakErrors,
    };
  }

  const safeDatasets = datasets as Record<string, unknown>;
  const safeManifest = storageManifestRaw as BackupStorageManifestEntry[];
  const safeVerification = (isPlainObject(verification) ? verification : {}) as Record<string, unknown>;
  const recordCounts = isPlainObject(safeVerification.recordCounts)
    ? (safeVerification.recordCounts as Record<string, unknown>)
    : null;
  const totalRecordsDeclared = typeof safeVerification.totalRecords === 'number'
    ? safeVerification.totalRecords
    : Number.NaN;

  // 1. Metadata checks
  let metadataValid = true;
  const metadata = rawBundle.metadata;
  if (metadata === undefined) {
    if (options.requireMetadata) {
      metadataValid = false;
      errors.push('Backup metadata block is required but missing.');
    } else {
      warnings.push('Legacy backup bundle without metadata block (appVersion/schemaVersion/consistencyMode).');
    }
  } else if (!isPlainObject(metadata)) {
    metadataValid = false;
    errors.push('Backup metadata must be an object.');
  } else {
    if (typeof metadata.appVersion !== 'string' || !metadata.appVersion.trim()) {
      metadataValid = false;
      errors.push('Backup metadata.appVersion is missing.');
    }
    if (typeof metadata.schemaVersion !== 'string' || !metadata.schemaVersion.trim()) {
      metadataValid = false;
      errors.push('Backup metadata.schemaVersion is missing.');
    }
    if (typeof metadata.migrationCount !== 'number' || metadata.migrationCount < 1) {
      metadataValid = false;
      errors.push('Backup metadata.migrationCount is missing or invalid.');
    }
    if (
      metadata.consistencyMode !== 'single_state_snapshot' &&
      metadata.consistencyMode !== 'sequential_paginated_read'
    ) {
      metadataValid = false;
      errors.push(`Invalid backup metadata.consistencyMode "${String(metadata.consistencyMode)}".`);
    }
    if (metadata.businessId !== businessId) {
      metadataValid = false;
      errors.push(`Backup metadata.businessId (${String(metadata.businessId)}) does not match business.id (${businessId}).`);
    }
    if (metadata.exportedAt !== exportedAt) {
      metadataValid = false;
      errors.push('Backup metadata.exportedAt does not match top-level exportedAt.');
    }
  }

  // 2. Required datasets check
  const hasMetadata = isPlainObject(metadata);
  const requiredList: readonly string[] = hasMetadata
    ? mode === 'live'
      ? ALL_LIVE_BACKUP_DATASETS
      : ALL_V1_BACKUP_DATASETS
    : CORE_REQUIRED_BACKUP_DATASETS;

  for (const key of requiredList) {
    if (!(key in safeDatasets) || !Array.isArray(safeDatasets[key])) {
      missingDatasets.push(key);
    }
  }
  if (missingDatasets.length > 0) {
    errors.push(`Missing required dataset(s): ${missingDatasets.join(', ')}.`);
  }

  // 3. Record counts & totalRecords bidirectional check
  let recordCountsMatch = Boolean(recordCounts) && Number.isInteger(totalRecordsDeclared) && totalRecordsDeclared >= 0;
  let computedTotalRecords = 0;

  for (const [key, value] of Object.entries(safeDatasets)) {
    if (!Array.isArray(value)) {
      recordCountsMatch = false;
      errors.push(`Dataset "${key}" must be an array.`);
      continue;
    }
    computedTotalRecords += value.length;
    if (!recordCounts || recordCounts[key] !== value.length) {
      recordCountsMatch = false;
      errors.push(
        `Record count mismatch for "${key}": manifest=${String(recordCounts?.[key])}, actual=${value.length}.`,
      );
    }
  }

  if (recordCounts) {
    for (const key of Object.keys(recordCounts)) {
      if (!(key in safeDatasets)) {
        recordCountsMatch = false;
        errors.push(`Manifest lists dataset "${key}" (${String(recordCounts[key])} rows) which is missing from datasets.`);
      }
    }
  }

  if (!Number.isInteger(totalRecordsDeclared) || totalRecordsDeclared !== computedTotalRecords) {
    recordCountsMatch = false;
    errors.push(
      `Total record count mismatch: manifest=${String(totalRecordsDeclared)}, actual=${computedTotalRecords}.`,
    );
  }

  // 4. Secret/credential leak guard
  scanForForbiddenKeys(safeDatasets, 'datasets', secretLeakErrors);
  if (secretLeakErrors.length > 0) {
    errors.push(...secretLeakErrors);
  }

  // 5. Unique IDs, required identifiers & business isolation
  const idSets = new Map<string, Set<string>>();
  const getRows = (key: string): Record<string, unknown>[] => {
    const val = safeDatasets[key];
    return Array.isArray(val) ? val.filter(isPlainObject) : [];
  };

  for (const [key, rawRows] of Object.entries(safeDatasets)) {
    if (!Array.isArray(rawRows)) continue;
    const seen = new Set<string>();
    const compositeKeyFn = COMPOSITE_KEY_DATASETS[key];

    for (let i = 0; i < rawRows.length; i += 1) {
      const row = rawRows[i];
      if (!isPlainObject(row)) {
        duplicateIdErrors.push(`Dataset "${key}" row ${i} is not an object.`);
        continue;
      }
      const rowBizId = pickString(row, 'businessId', 'business_id');
      if (rowBizId && rowBizId !== businessId) {
        errors.push(`Tenant isolation violation in "${key}" row ${i}: belongs to business ${rowBizId}, expected ${businessId}.`);
      }

      const id = pickString(row, 'id', 'id');
      if (id) {
        if (seen.has(id)) {
          duplicateIdErrors.push(`Duplicate id "${id}" in dataset "${key}".`);
        } else {
          seen.add(id);
        }
      } else if (compositeKeyFn) {
        const compKey = compositeKeyFn(row);
        if (!compKey) {
          duplicateIdErrors.push(`Missing composite key in dataset "${key}" row ${i}.`);
        } else if (seen.has(compKey)) {
          duplicateIdErrors.push(`Duplicate composite key "${compKey}" in dataset "${key}".`);
        } else {
          seen.add(compKey);
        }
      } else {
        duplicateIdErrors.push(`Missing required id in dataset "${key}" row ${i}.`);
      }
    }
    idSets.set(key, seen);
  }
  if (duplicateIdErrors.length > 0) {
    errors.push(...duplicateIdErrors.slice(0, 10));
    if (duplicateIdErrors.length > 10) {
      errors.push(`...and ${duplicateIdErrors.length - 10} more identifier error(s).`);
    }
  }

  // 6. Foreign-key referential integrity checks
  const hasRef = (datasetKey: string, id: string): boolean => idSets.get(datasetKey)?.has(id) ?? false;
  const checkFk = (
    sourceDataset: string,
    sourceRowId: string,
    fieldLabel: string,
    targetDataset: string,
    targetId: string | null,
    required = false,
  ) => {
    if (!targetId) {
      if (required && sourceDataset in safeDatasets) {
        foreignKeyErrors.push(`${sourceDataset}[${sourceRowId}].${fieldLabel} is required but missing.`);
      }
      return;
    }
    if (!(targetDataset in safeDatasets)) return;
    if (!hasRef(targetDataset, targetId)) {
      foreignKeyErrors.push(
        `${sourceDataset}[${sourceRowId}].${fieldLabel} references missing ${targetDataset} id "${targetId}".`,
      );
    }
  };

  for (const row of getRows('products')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('products', rid, 'categoryId', 'productCategories', pickString(row, 'categoryId', 'category_id'));
    checkFk('products', rid, 'unitId', 'units', pickString(row, 'unitId', 'unit_id'));
  }

  for (const row of getRows('productDefaultTaxes')) {
    const rid = pickString(row, 'id', 'id') ?? pickString(row, 'productId', 'product_id') ?? '?';
    checkFk('productDefaultTaxes', rid, 'productId', 'products', pickString(row, 'productId', 'product_id'), true);
    checkFk('productDefaultTaxes', rid, 'taxRateId', 'taxRates', pickString(row, 'taxRateId', 'tax_rate_id'), true);
  }

  for (const row of getRows('quotations')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('quotations', rid, 'partyId', 'parties', pickString(row, 'partyId', 'party_id'));
  }

  for (const row of getRows('invoices')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('invoices', rid, 'partyId', 'parties', pickString(row, 'partyId', 'party_id'));
  }

  for (const row of getRows('purchaseBills')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('purchaseBills', rid, 'partyId', 'parties', pickString(row, 'partyId', 'party_id'));
  }

  for (const row of getRows('creditNotes')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('creditNotes', rid, 'partyId', 'parties', pickString(row, 'partyId', 'party_id'));
    checkFk('creditNotes', rid, 'invoiceId', 'invoices', pickString(row, 'invoiceId', 'invoice_id'));
  }

  const paymentAllocationIds = new Set<string>();
  for (const row of getRows('payments')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('payments', rid, 'partyId', 'parties', pickString(row, 'partyId', 'party_id'));
    const allocs = [
      ...pickArray(row, 'allocations', 'allocations'),
      ...pickArray(row, 'paymentAllocations', 'payment_allocations'),
    ];
    for (const alloc of allocs) {
      const aid = pickString(alloc, 'id', 'id');
      if (aid) paymentAllocationIds.add(aid);
      checkFk('paymentAllocations', aid ?? rid, 'invoiceId', 'invoices', pickString(alloc, 'invoiceId', 'invoice_id'), true);
    }
  }

  for (const row of getRows('paymentRefunds')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    const paymentRef =
      pickString(row, 'originalPaymentId', 'original_payment_id') ??
      pickString(row, 'paymentId', 'payment_id');
    checkFk('paymentRefunds', rid, 'originalPaymentId', 'payments', paymentRef, true);
    const allocs = [
      ...pickArray(row, 'allocations', 'allocations'),
      ...pickArray(row, 'refundAllocations', 'refund_allocations'),
    ];
    for (const alloc of allocs) {
      const aid = pickString(alloc, 'id', 'id') ?? rid;
      checkFk('refundAllocations', aid, 'invoiceId', 'invoices', pickString(alloc, 'invoiceId', 'invoice_id'));
      const payAllocId =
        pickString(alloc, 'originalPaymentAllocationId', 'original_payment_allocation_id') ??
        pickString(alloc, 'paymentAllocationId', 'payment_allocation_id');
      if (payAllocId && paymentAllocationIds.size > 0 && !paymentAllocationIds.has(payAllocId)) {
        foreignKeyErrors.push(
          `refundAllocations[${aid}].originalPaymentAllocationId references missing payment allocation "${payAllocId}".`,
        );
      }
    }
  }

  const vendorAllocationIds = new Set<string>();
  for (const row of getRows('vendorPayments')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('vendorPayments', rid, 'partyId', 'parties', pickString(row, 'partyId', 'party_id'));
    const allocs = [
      ...pickArray(row, 'allocations', 'allocations'),
      ...pickArray(row, 'vendorPaymentAllocations', 'vendor_payment_allocations'),
    ];
    for (const alloc of allocs) {
      const aid = pickString(alloc, 'id', 'id');
      if (aid) vendorAllocationIds.add(aid);
      checkFk('vendorPaymentAllocations', aid ?? rid, 'purchaseBillId', 'purchaseBills', pickString(alloc, 'purchaseBillId', 'purchase_bill_id'), true);
    }
  }

  for (const row of getRows('vendorPaymentRefunds')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    const vendorPaymentRef =
      pickString(row, 'originalVendorPaymentId', 'original_vendor_payment_id') ??
      pickString(row, 'vendorPaymentId', 'vendor_payment_id');
    checkFk('vendorPaymentRefunds', rid, 'originalVendorPaymentId', 'vendorPayments', vendorPaymentRef, true);
    const allocs = [
      ...pickArray(row, 'allocations', 'allocations'),
      ...pickArray(row, 'vendorRefundAllocations', 'vendor_refund_allocations'),
    ];
    for (const alloc of allocs) {
      const aid = pickString(alloc, 'id', 'id') ?? rid;
      checkFk('vendorRefundAllocations', aid, 'purchaseBillId', 'purchaseBills', pickString(alloc, 'purchaseBillId', 'purchase_bill_id'));
      const vpAllocId =
        pickString(alloc, 'originalVendorPaymentAllocationId', 'original_vendor_payment_allocation_id') ??
        pickString(alloc, 'vendorPaymentAllocationId', 'vendor_payment_allocation_id');
      if (vpAllocId && vendorAllocationIds.size > 0 && !vendorAllocationIds.has(vpAllocId)) {
        foreignKeyErrors.push(
          `vendorRefundAllocations[${aid}].originalVendorPaymentAllocationId references missing vendor payment allocation "${vpAllocId}".`,
        );
      }
    }
  }

  for (const row of getRows('expenses')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('expenses', rid, 'categoryId', 'expenseCategories', pickString(row, 'categoryId', 'category_id'), true);
    checkFk('expenses', rid, 'partyId', 'parties', pickString(row, 'partyId', 'party_id'));
    checkFk('expenses', rid, 'dailyRegisterId', 'dailyExpenseRegisters', pickString(row, 'dailyRegisterId', 'daily_register_id'));
  }

  for (const row of getRows('projects')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('projects', rid, 'partyId', 'parties', pickString(row, 'partyId', 'party_id'));
  }

  for (const row of getRows('projectInvoices')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('projectInvoices', rid, 'projectId', 'projects', pickString(row, 'projectId', 'project_id'), true);
    checkFk('projectInvoices', rid, 'invoiceId', 'invoices', pickString(row, 'invoiceId', 'invoice_id'), true);
  }

  for (const row of getRows('projectMilestones')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('projectMilestones', rid, 'projectId', 'projects', pickString(row, 'projectId', 'project_id'), true);
  }

  for (const row of getRows('projectMilestoneInvoices')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('projectMilestoneInvoices', rid, 'projectId', 'projects', pickString(row, 'projectId', 'project_id'), true);
    checkFk('projectMilestoneInvoices', rid, 'milestoneId', 'projectMilestones', pickString(row, 'milestoneId', 'milestone_id'), true);
    checkFk('projectMilestoneInvoices', rid, 'invoiceId', 'invoices', pickString(row, 'invoiceId', 'invoice_id'), true);
  }

  for (const row of getRows('projectCosts')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('projectCosts', rid, 'projectId', 'projects', pickString(row, 'projectId', 'project_id'), true);
  }

  for (const row of getRows('projectExpenses')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('projectExpenses', rid, 'projectId', 'projects', pickString(row, 'projectId', 'project_id'), true);
    checkFk('projectExpenses', rid, 'expenseId', 'expenses', pickString(row, 'expenseId', 'expense_id'), true);
  }

  for (const row of getRows('projectDocuments')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    checkFk('projectDocuments', rid, 'projectId', 'projects', pickString(row, 'projectId', 'project_id'), true);
  }

  for (const row of getRows('documentFiles')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    const docType = pickString(row, 'documentType', 'document_type');
    const docId = pickString(row, 'documentId', 'document_id');
    if (docType === 'invoice') checkFk('documentFiles', rid, 'documentId', 'invoices', docId, true);
    else if (docType === 'quotation') checkFk('documentFiles', rid, 'documentId', 'quotations', docId, true);
  }

  for (const row of getRows('documentTaxLines')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    const docType = pickString(row, 'documentType', 'document_type');
    const docId = pickString(row, 'documentId', 'document_id');
    if (docType === 'invoice') checkFk('documentTaxLines', rid, 'documentId', 'invoices', docId, true);
    else if (docType === 'quotation') checkFk('documentTaxLines', rid, 'documentId', 'quotations', docId, true);
    else if (docType === 'purchase_bill') checkFk('documentTaxLines', rid, 'documentId', 'purchaseBills', docId, true);
  }

  for (const row of getRows('documentVersions')) {
    const rid = pickString(row, 'id', 'id') ?? '?';
    const docType = pickString(row, 'documentType', 'document_type');
    const docId = pickString(row, 'documentId', 'document_id');
    if (docType === 'invoice') checkFk('documentVersions', rid, 'documentId', 'invoices', docId, true);
    else if (docType === 'quotation') checkFk('documentVersions', rid, 'documentId', 'quotations', docId, true);
  }

  if (foreignKeyErrors.length > 0) {
    errors.push(...foreignKeyErrors.slice(0, 10));
    if (foreignKeyErrors.length > 10) {
      errors.push(`...and ${foreignKeyErrors.length - 10} more foreign-key error(s).`);
    }
  }

  // 7. Storage manifest validation
  const manifestKeySet = new Set<string>();
  for (let i = 0; i < safeManifest.length; i += 1) {
    const entry = safeManifest[i] as unknown;
    if (!isPlainObject(entry)) {
      storageManifestErrors.push(`storageManifest[${i}] is not an object.`);
      continue;
    }
    const bucket = entry.bucket;
    const storagePath = entry.storagePath;
    if (typeof bucket !== 'string' || !ALLOWED_STORAGE_BUCKETS.has(bucket as BackupStorageManifestEntry['bucket'])) {
      storageManifestErrors.push(`storageManifest[${i}] has invalid bucket "${String(bucket)}".`);
      continue;
    }
    if (typeof storagePath !== 'string' || !storagePath.trim()) {
      storageManifestErrors.push(`storageManifest[${i}] is missing storagePath.`);
      continue;
    }
    if (storagePath.includes('..')) {
      storageManifestErrors.push(`storageManifest[${i}] contains unsafe path traversal segment: "${storagePath}".`);
      continue;
    }
    manifestKeySet.add(`${bucket}:${storagePath}`);
  }

  for (const row of getRows('documentAssets')) {
    const pathVal = pickString(row, 'storagePath', 'storage_path');
    if (pathVal && !manifestKeySet.has(`business-assets:${pathVal}`)) {
      storageManifestErrors.push(`documentAssets path "${pathVal}" is missing from storageManifest.`);
    }
  }
  for (const row of getRows('documentFiles')) {
    const pathVal = pickString(row, 'storagePath', 'storage_path');
    if (pathVal && !manifestKeySet.has(`document-pdfs:${pathVal}`)) {
      storageManifestErrors.push(`documentFiles path "${pathVal}" is missing from storageManifest.`);
    }
  }
  for (const row of getRows('expenses')) {
    const pathVal = pickString(row, 'receiptStoragePath', 'receipt_storage_path');
    if (pathVal && !manifestKeySet.has(`expense-receipts:${pathVal}`)) {
      storageManifestErrors.push(`expenses receipt path "${pathVal}" is missing from storageManifest.`);
    }
  }

  if (storageManifestErrors.length > 0) {
    errors.push(...storageManifestErrors.slice(0, 10));
    if (storageManifestErrors.length > 10) {
      errors.push(`...and ${storageManifestErrors.length - 10} more storage manifest error(s).`);
    }
  }

  // 8. Canonical SHA-256 checksum validation
  let actualSha256 = '';
  try {
    actualSha256 = await computeBackupChecksumSha256({
      formatVersion: typeof formatVersion === 'string' ? formatVersion : '',
      businessId,
      datasets: safeDatasets as Record<string, unknown[]>,
      storageManifest: safeManifest,
    });
    if (expectedSha256 && actualSha256 !== expectedSha256) {
      errors.push(`SHA-256 checksum mismatch: expected ${expectedSha256}, actual ${actualSha256}.`);
    }
  } catch (err) {
    errors.push(`Failed computing SHA-256 checksum: ${err instanceof Error ? err.message : String(err)}.`);
  }

  const checksumMatches = /^[a-f0-9]{64}$/i.test(expectedSha256) && actualSha256 === expectedSha256;
  const valid =
    checksumMatches &&
    recordCountsMatch &&
    metadataValid &&
    missingDatasets.length === 0 &&
    duplicateIdErrors.length === 0 &&
    foreignKeyErrors.length === 0 &&
    storageManifestErrors.length === 0 &&
    secretLeakErrors.length === 0 &&
    errors.length === 0;

  return {
    valid,
    expectedSha256,
    actualSha256,
    recordCountsMatch,
    metadataValid,
    errors,
    warnings,
    missingDatasets,
    duplicateIdErrors,
    foreignKeyErrors,
    storageManifestErrors,
    secretLeakErrors,
  };
}

/**
 * Helper to verify that every storageManifest entry in a backup bundle exists in a provided set of restored object keys (`${bucket}:${storagePath}`).
 */
export function verifyStorageManifestRestoration(
  bundle: Pick<BackupExportBundle, 'storageManifest'>,
  restoredKeys: ReadonlySet<string>,
): { valid: boolean; missingEntries: BackupStorageManifestEntry[] } {
  const missingEntries: BackupStorageManifestEntry[] = [];
  for (const entry of bundle.storageManifest) {
    const key = `${entry.bucket}:${entry.storagePath}`;
    if (!restoredKeys.has(key)) {
      missingEntries.push(entry);
    }
  }
  return { valid: missingEntries.length === 0, missingEntries };
}
