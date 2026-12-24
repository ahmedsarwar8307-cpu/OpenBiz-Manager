import {
  BACKUP_APP_VERSION,
  BACKUP_FORMAT_VERSION,
  BACKUP_MIGRATION_COUNT,
  BACKUP_SCHEMA_VERSION,
  computeBackupChecksumSha256,
  validateBackupBundle,
} from '../src/lib/backup.ts';
import type { BackupExportBundle, BackupStorageManifestEntry, BackupValidationResult } from '../src/types/openbiz.ts';

export const DEFAULT_BACKUP_PAGE_SIZE = 500;

export interface SupabasePagedQueryResult {
  data: Record<string, unknown>[] | null;
  error: { message: string } | null;
  count: number | null;
}

export interface SupabaseSingleQueryResult {
  data: Record<string, unknown> | null;
  error: { message: string } | null;
}

export interface BackupSupabaseClient {
  from(table: string): {
    select(columns: string, options?: { count?: 'exact' }): {
      eq(column: string, value: string): {
        single(): Promise<SupabaseSingleQueryResult>;
        order(
          column: string,
          options: { ascending: boolean },
        ): {
          range(from: number, to: number): Promise<SupabasePagedQueryResult>;
        };
      };
    };
  };
}

export class BackupValidationError extends Error {
  validation: BackupValidationResult;

  constructor(message: string, validation: BackupValidationResult) {
    super(message);
    this.name = 'BackupValidationError';
    this.validation = validation;
  }
}

export interface ExportLiveBackupOptions {
  pageSize?: number;
  exportedAt?: string;
}

/**
 * Deterministically fetches ALL rows for a business-owned table without fixed limits.
 * Detects query errors, duplicate rows across pages, and silent PostgREST truncation.
 */
export async function fetchAllBusinessRows(
  client: BackupSupabaseClient,
  table: string,
  businessId: string,
  options: { filterColumn?: string; orderColumn?: string; pageSize?: number } = {},
): Promise<Record<string, unknown>[]> {
  const filterColumn = options.filterColumn ?? 'business_id';
  const orderColumn = options.orderColumn ?? 'id';
  const pageSize = Math.max(1, options.pageSize ?? DEFAULT_BACKUP_PAGE_SIZE);

  const collected: Record<string, unknown>[] = [];
  const seenIds = new Set<string>();
  let from = 0;
  let expectedTotal: number | null = null;

  while (true) {
    const to = from + pageSize - 1;
    const { data, error, count } = await client
      .from(table)
      .select('*', { count: 'exact' })
      .eq(filterColumn, businessId)
      .order(orderColumn, { ascending: true })
      .range(from, to);

    if (error) {
      throw new Error(`Failed to export table "${table}" at offset ${from}: ${error.message}`);
    }
    if (!Array.isArray(data)) {
      throw new Error(`Invalid query response while exporting table "${table}" at offset ${from}.`);
    }

    if (typeof count === 'number' && Number.isInteger(count) && count >= 0) {
      if (expectedTotal === null) {
        expectedTotal = count;
      } else if (count !== expectedTotal) {
        throw new Error(
          `Concurrent modification detected while exporting "${table}": row count changed from ${expectedTotal} to ${count}. Retry the backup when writes are quiet.`,
        );
      }
    }

    if (data.length === 0) {
      if (expectedTotal !== null && collected.length < expectedTotal) {
        throw new Error(
          `Incomplete export for table "${table}": retrieved ${collected.length} of ${expectedTotal} rows.`,
        );
      }
      break;
    }

    for (const row of data) {
      const id = typeof row.id === 'string' ? row.id : null;
      if (id) {
        if (seenIds.has(id)) {
          throw new Error(
            `Duplicate row "${id}" encountered while paging table "${table}" at offset ${from}. Retry the backup.`,
          );
        }
        seenIds.add(id);
      }
      collected.push(row);
    }

    from += data.length;

    if (expectedTotal !== null) {
      if (collected.length > expectedTotal) {
        throw new Error(
          `Row count inconsistency while exporting "${table}": retrieved ${collected.length} rows, expected ${expectedTotal}.`,
        );
      }
      if (collected.length === expectedTotal) {
        break;
      }
      // PostgREST may cap individual responses below pageSize (e.g., max_rows = 1000).
      // Continue advancing offset by actual returned count until collected === expectedTotal.
      continue;
    }

    if (data.length < pageSize) {
      break;
    }
  }

  return collected;
}

function groupByFk(rows: Record<string, unknown>[], fkColumn: string): Map<string, Record<string, unknown>[]> {
  const map = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const key = row[fkColumn];
    if (typeof key !== 'string' || !key) {
      throw new Error(`Child row "${String(row.id ?? '?')}" is missing required foreign key "${fkColumn}".`);
    }
    const existing = map.get(key);
    if (existing) existing.push(row);
    else map.set(key, [row]);
  }
  return map;
}

function assertAllParentsPresent(
  parentLabel: string,
  childLabel: string,
  parents: Record<string, unknown>[],
  groupedChildren: Map<string, Record<string, unknown>[]>,
): void {
  const parentIds = new Set(parents.map((p) => String(p.id)));
  for (const fkId of groupedChildren.keys()) {
    if (!parentIds.has(fkId)) {
      throw new Error(
        `Referential inconsistency during backup export: "${childLabel}" references missing ${parentLabel} id "${fkId}".`,
      );
    }
  }
}

/**
 * Exports all business-owned tables from migrations 001–019 using deterministic
 * full pagination on every table (including child tables to prevent PostgREST nested truncation).
 * Validates completeness, metadata, unique IDs, foreign keys, storage manifest, and SHA-256
 * before returning.
 */
export async function exportLiveBusinessBackup(
  client: BackupSupabaseClient,
  businessId: string,
  options: ExportLiveBackupOptions = {},
): Promise<BackupExportBundle> {
  const pageSize = options.pageSize ?? DEFAULT_BACKUP_PAGE_SIZE;
  const exportedAt = options.exportedAt ?? new Date().toISOString();

  // Root tenant & settings
  const [bizRes, setRes] = await Promise.all([
    client.from('businesses').select('*').eq('id', businessId).single(),
    client.from('business_settings').select('*').eq('business_id', businessId).single(),
  ]);

  if (bizRes.error || !bizRes.data) {
    throw new Error(`Failed to export business record: ${bizRes.error?.message || 'Not found'}`);
  }
  if (setRes.error || !setRes.data) {
    throw new Error(`Failed to export business_settings record: ${setRes.error?.message || 'Not found'}`);
  }

  // Export every business-owned table flatly with deterministic pagination (ordered by id ASC).
  // Sequential small batches avoid overwhelming PostgREST connection pools on large backups.
  const fetch = (table: string) => fetchAllBusinessRows(client, table, businessId, { pageSize });

  const [
    businessModules,
    taxRates,
    documentSequences,
    documentTemplates,
    documentAssets,
    customFields,
    savedFilters,
    notifications,
    productCategories,
    expenseCategories,
    units,
    salespeople,
  ] = await Promise.all([
    fetch('business_modules'),
    fetch('tax_rates'),
    fetch('document_sequences'),
    fetch('document_templates'),
    fetch('document_assets'),
    fetch('custom_fields'),
    fetch('saved_filters'),
    fetch('notifications'),
    fetch('product_categories'),
    fetch('expense_categories'),
    fetch('units'),
    fetch('salespeople'),
  ]);

  const [
    partiesRaw,
    partyRolesRaw,
    partyAddressesRaw,
    products,
    productDefaultTaxes,
  ] = await Promise.all([
    fetch('parties'),
    fetch('party_roles'),
    fetch('party_addresses'),
    fetch('products'),
    fetch('product_default_taxes'),
  ]);

  const [
    quotationsRaw,
    quotationItemsRaw,
    quotationItemTaxesRaw,
    invoicesRaw,
    invoiceItemsRaw,
    invoiceItemTaxesRaw,
    documentTaxLines,
    documentVersions,
    documentFiles,
  ] = await Promise.all([
    fetch('quotations'),
    fetch('quotation_items'),
    fetch('quotation_item_taxes'),
    fetch('invoices'),
    fetch('invoice_items'),
    fetch('invoice_item_taxes'),
    fetch('document_tax_lines'),
    fetch('document_versions'),
    fetch('document_files'),
  ]);

  const [
    paymentsRaw,
    paymentAllocationsRaw,
    paymentRefundsRaw,
    refundAllocationsRaw,
    creditNotes,
    purchaseBillsRaw,
    purchaseBillItemsRaw,
    purchaseBillItemTaxesRaw,
  ] = await Promise.all([
    fetch('payments'),
    fetch('payment_allocations'),
    fetch('payment_refunds'),
    fetch('refund_allocations'),
    fetch('credit_notes'),
    fetch('purchase_bills'),
    fetch('purchase_bill_items'),
    fetch('purchase_bill_item_taxes'),
  ]);

  const [
    vendorPaymentsRaw,
    vendorPaymentAllocationsRaw,
    vendorPaymentRefundsRaw,
    vendorRefundAllocationsRaw,
    expenses,
    dailyExpenseRegisters,
    cashBankAccounts,
    cashBankMovements,
  ] = await Promise.all([
    fetch('vendor_payments'),
    fetch('vendor_payment_allocations'),
    fetch('vendor_payment_refunds'),
    fetch('vendor_refund_allocations'),
    fetch('expenses'),
    fetch('daily_expense_registers'),
    fetch('cash_bank_accounts'),
    fetch('cash_bank_movements'),
  ]);

  const [
    projects,
    projectInvoices,
    projectMilestones,
    projectMilestoneInvoices,
    projectCosts,
    projectExpenses,
    projectDocuments,
    memberships,
    invitations,
    rolePermissions,
    auditLogs,
  ] = await Promise.all([
    fetch('projects'),
    fetch('project_invoices'),
    fetch('project_milestones'),
    fetch('project_milestone_invoices'),
    fetch('project_costs'),
    fetch('project_expenses'),
    fetch('project_documents'),
    fetch('business_memberships'),
    fetch('business_invitations'),
    fetch('role_permissions'),
    fetch('audit_logs'),
  ]);

  // Attach flat child rows to their parents (preserving openbiz-backup-v1 structure while avoiding nested truncation)
  const partyRolesByParty = groupByFk(partyRolesRaw, 'party_id');
  const partyAddressesByParty = groupByFk(partyAddressesRaw, 'party_id');
  assertAllParentsPresent('parties', 'party_roles', partiesRaw, partyRolesByParty);
  assertAllParentsPresent('parties', 'party_addresses', partiesRaw, partyAddressesByParty);
  const parties = partiesRaw.map((p) => ({
    ...p,
    party_roles: partyRolesByParty.get(String(p.id)) ?? [],
    party_addresses: partyAddressesByParty.get(String(p.id)) ?? [],
  }));

  const qItemTaxesByItem = groupByFk(quotationItemTaxesRaw, 'quotation_item_id');
  assertAllParentsPresent('quotation_items', 'quotation_item_taxes', quotationItemsRaw, qItemTaxesByItem);
  const qItemsWithTaxes = quotationItemsRaw.map((it) => ({
    ...it,
    quotation_item_taxes: qItemTaxesByItem.get(String(it.id)) ?? [],
  }));
  const qItemsByQuotation = groupByFk(qItemsWithTaxes, 'quotation_id');
  assertAllParentsPresent('quotations', 'quotation_items', quotationsRaw, qItemsByQuotation);
  const quotations = quotationsRaw.map((q) => ({
    ...q,
    quotation_items: qItemsByQuotation.get(String(q.id)) ?? [],
  }));

  const iItemTaxesByItem = groupByFk(invoiceItemTaxesRaw, 'invoice_item_id');
  assertAllParentsPresent('invoice_items', 'invoice_item_taxes', invoiceItemsRaw, iItemTaxesByItem);
  const iItemsWithTaxes = invoiceItemsRaw.map((it) => ({
    ...it,
    invoice_item_taxes: iItemTaxesByItem.get(String(it.id)) ?? [],
  }));
  const iItemsByInvoice = groupByFk(iItemsWithTaxes, 'invoice_id');
  assertAllParentsPresent('invoices', 'invoice_items', invoicesRaw, iItemsByInvoice);
  const invoices = invoicesRaw.map((inv) => ({
    ...inv,
    invoice_items: iItemsByInvoice.get(String(inv.id)) ?? [],
  }));

  const payAllocsByPay = groupByFk(paymentAllocationsRaw, 'payment_id');
  assertAllParentsPresent('payments', 'payment_allocations', paymentsRaw, payAllocsByPay);
  const payments = paymentsRaw.map((p) => ({
    ...p,
    payment_allocations: payAllocsByPay.get(String(p.id)) ?? [],
  }));

  const refAllocsByRef = groupByFk(refundAllocationsRaw, 'payment_refund_id');
  assertAllParentsPresent('payment_refunds', 'refund_allocations', paymentRefundsRaw, refAllocsByRef);
  const paymentRefunds = paymentRefundsRaw.map((r) => ({
    ...r,
    refund_allocations: refAllocsByRef.get(String(r.id)) ?? [],
  }));

  const pbItemTaxesByItem = groupByFk(purchaseBillItemTaxesRaw, 'purchase_bill_item_id');
  assertAllParentsPresent('purchase_bill_items', 'purchase_bill_item_taxes', purchaseBillItemsRaw, pbItemTaxesByItem);
  const pbItemsWithTaxes = purchaseBillItemsRaw.map((it) => ({
    ...it,
    purchase_bill_item_taxes: pbItemTaxesByItem.get(String(it.id)) ?? [],
  }));
  const pbItemsByBill = groupByFk(pbItemsWithTaxes, 'purchase_bill_id');
  assertAllParentsPresent('purchase_bills', 'purchase_bill_items', purchaseBillsRaw, pbItemsByBill);
  const purchaseBills = purchaseBillsRaw.map((pb) => ({
    ...pb,
    purchase_bill_items: pbItemsByBill.get(String(pb.id)) ?? [],
  }));

  const vpAllocsByVp = groupByFk(vendorPaymentAllocationsRaw, 'vendor_payment_id');
  assertAllParentsPresent('vendor_payments', 'vendor_payment_allocations', vendorPaymentsRaw, vpAllocsByVp);
  const vendorPayments = vendorPaymentsRaw.map((vp) => ({
    ...vp,
    vendor_payment_allocations: vpAllocsByVp.get(String(vp.id)) ?? [],
  }));

  const vRefAllocsByRef = groupByFk(vendorRefundAllocationsRaw, 'vendor_payment_refund_id');
  assertAllParentsPresent('vendor_payment_refunds', 'vendor_refund_allocations', vendorPaymentRefundsRaw, vRefAllocsByRef);
  const vendorPaymentRefunds = vendorPaymentRefundsRaw.map((vr) => ({
    ...vr,
    vendor_refund_allocations: vRefAllocsByRef.get(String(vr.id)) ?? [],
  }));

  const datasets: Record<string, unknown[]> = {
    businessSettings: [setRes.data],
    businessModules,
    taxRates,
    documentSequences,
    documentTemplates,
    documentAssets,
    customFields,
    savedFilters,
    notifications,
    productCategories,
    expenseCategories,
    units,
    parties,
    products,
    productDefaultTaxes,
    salespeople,
    quotations,
    invoices,
    documentTaxLines,
    documentVersions,
    documentFiles,
    payments,
    paymentRefunds,
    creditNotes,
    purchaseBills,
    vendorPayments,
    vendorPaymentRefunds,
    expenses,
    dailyExpenseRegisters,
    cashBankAccounts,
    cashBankMovements,
    projects,
    projectInvoices,
    projectMilestones,
    projectMilestoneInvoices,
    projectCosts,
    projectExpenses,
    projectDocuments,
    memberships,
    invitations,
    rolePermissions,
    auditLogs,
  };

  const storageManifest: BackupStorageManifestEntry[] = [
    ...documentAssets.map((a) => ({
      bucket: 'business-assets' as const,
      storagePath: String(a.storage_path),
      fileName: String(a.file_name || 'asset'),
      mimeType: String(a.mime_type || 'application/octet-stream'),
      fileSizeBytes: Number(a.file_size_bytes || 0),
      sha256Hex: null,
    })),
    ...documentFiles.map((f) => ({
      bucket: 'document-pdfs' as const,
      storagePath: String(f.storage_path),
      fileName: String(f.file_name || 'document.pdf'),
      mimeType: String(f.mime_type || 'application/pdf'),
      fileSizeBytes: Number(f.file_size_bytes || 0),
      sha256Hex: typeof f.sha256_hex === 'string' ? f.sha256_hex : null,
    })),
    ...expenses
      .filter((e) => typeof e.receipt_storage_path === 'string' && e.receipt_storage_path.trim().length > 0)
      .map((e) => ({
        bucket: 'expense-receipts' as const,
        storagePath: String(e.receipt_storage_path),
        fileName: String(e.receipt_file_name || 'receipt'),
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

  const childRecordCounts: Record<string, number> = {
    partyRoles: partyRolesRaw.length,
    partyAddresses: partyAddressesRaw.length,
    quotationItems: quotationItemsRaw.length,
    quotationItemTaxes: quotationItemTaxesRaw.length,
    invoiceItems: invoiceItemsRaw.length,
    invoiceItemTaxes: invoiceItemTaxesRaw.length,
    paymentAllocations: paymentAllocationsRaw.length,
    refundAllocations: refundAllocationsRaw.length,
    purchaseBillItems: purchaseBillItemsRaw.length,
    purchaseBillItemTaxes: purchaseBillItemTaxesRaw.length,
    vendorPaymentAllocations: vendorPaymentAllocationsRaw.length,
    vendorRefundAllocations: vendorRefundAllocationsRaw.length,
  };

  const checksumSha256 = await computeBackupChecksumSha256({
    formatVersion: BACKUP_FORMAT_VERSION,
    businessId,
    datasets,
    storageManifest,
  });

  const biz = bizRes.data;
  const bundle: BackupExportBundle = {
    formatVersion: BACKUP_FORMAT_VERSION,
    mode: 'live',
    exportedAt,
    business: {
      id: String(biz.id),
      name: String(biz.name),
      legalName: biz.legal_name ? String(biz.legal_name) : null,
      businessType: String(biz.business_type) as BackupExportBundle['business']['businessType'],
      email: biz.email ? String(biz.email) : null,
      phone: biz.phone ? String(biz.phone) : null,
      website: biz.website ? String(biz.website) : null,
      taxRegistrationNo: biz.tax_registration_no ? String(biz.tax_registration_no) : null,
      countryCode: String(biz.country_code),
      timezone: String(biz.timezone),
      defaultCurrency: String(biz.default_currency),
      status: String(biz.status) as BackupExportBundle['business']['status'],
      createdAt: String(biz.created_at),
      updatedAt: String(biz.updated_at),
    },
    datasets,
    storageManifest,
    metadata: {
      appVersion: BACKUP_APP_VERSION,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      migrationCount: BACKUP_MIGRATION_COUNT,
      consistencyMode: 'sequential_paginated_read',
      businessId,
      exportedAt,
      tableCount: 52,
      childRecordCounts,
    },
    verification: {
      checksumSha256,
      recordCounts,
      totalRecords,
    },
  };

  // Validate the completed backup strictly BEFORE returning success or writing audit log.
  const validation = await validateBackupBundle(bundle, { requireMetadata: true });
  if (!validation.valid) {
    throw new BackupValidationError(
      `Exported backup failed integrity validation: ${validation.errors.slice(0, 3).join(' | ')}`,
      validation,
    );
  }

  return bundle;
}
