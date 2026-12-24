import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  exportLiveBusinessBackup,
  fetchAllBusinessRows,
  type BackupSupabaseClient,
} from '../server/backupExport';
import { demoStore } from '../src/data/demoStore';
import {
  computeBackupChecksumSha256,
  CORE_REQUIRED_BACKUP_DATASETS,
  validateBackupBundle,
  verifyStorageManifestRestoration,
} from '../src/lib/backup';
import type { BackupExportBundle } from '../src/types/openbiz';

const BIZ_ID = '11111111-1111-4111-8111-111111111111';

function makeMockLiveClient(
  tables: Record<string, Record<string, unknown>[]>,
  options: {
    failTable?: string;
    failAtOffset?: number;
    maxServerRows?: number;
    mutateCountAtOffset?: { table: string; offset: number; delta: number };
    emptyAtOffset?: { table: string; offset: number };
  } = {},
): BackupSupabaseClient {
  return {
    from(table: string) {
      return {
        select() {
          return {
            eq(column: string, value: string) {
              const allRows = (tables[table] ?? []).filter((r) => r[column] === value);
              return {
                async single() {
                  if (options.failTable === table) {
                    return { data: null, error: { message: `Simulated single error on ${table}` } };
                  }
                  if (allRows.length === 0) {
                    return { data: null, error: { message: `No row found in ${table}` } };
                  }
                  return { data: allRows[0], error: null };
                },
                order(orderCol: string, orderOpts: { ascending: boolean }) {
                  const sorted = [...allRows].sort((a, b) => {
                    const av = String(a[orderCol] ?? '');
                    const bv = String(b[orderCol] ?? '');
                    return orderOpts.ascending ? av.localeCompare(bv) : bv.localeCompare(av);
                  });
                  return {
                    async range(from: number, to: number) {
                      if (options.failTable === table && (options.failAtOffset === undefined || from >= options.failAtOffset)) {
                        return { data: null, error: { message: `Simulated query failure on ${table} at ${from}` }, count: null };
                      }
                      if (
                        options.emptyAtOffset &&
                        options.emptyAtOffset.table === table &&
                        from >= options.emptyAtOffset.offset
                      ) {
                        return { data: [], error: null, count: sorted.length };
                      }
                      const requestedSlice = sorted.slice(from, to + 1);
                      const capped =
                        options.maxServerRows !== undefined
                          ? requestedSlice.slice(0, options.maxServerRows)
                          : requestedSlice;
                      let count = sorted.length;
                      if (
                        options.mutateCountAtOffset &&
                        options.mutateCountAtOffset.table === table &&
                        from >= options.mutateCountAtOffset.offset
                      ) {
                        count += options.mutateCountAtOffset.delta;
                      }
                      return { data: capped, error: null, count };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

function makeBaseLiveTables(): Record<string, Record<string, unknown>[]> {
  return {
    businesses: [
      {
        id: BIZ_ID,
        name: 'Release Audit Test Co',
        legal_name: 'Release Audit Test LLC',
        business_type: 'services',
        email: 'ops@example.com',
        phone: null,
        website: null,
        tax_registration_no: null,
        country_code: 'US',
        timezone: 'UTC',
        default_currency: 'USD',
        status: 'active',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    business_settings: [{ id: 'set-1', business_id: BIZ_ID }],
    business_modules: [{ id: 'mod-1', business_id: BIZ_ID, module_key: 'projects', is_enabled: true }],
    tax_rates: [{ id: 'tax-1', business_id: BIZ_ID, name: 'VAT 10%' }],
    document_sequences: [{ id: 'seq-1', business_id: BIZ_ID, document_type: 'invoice', next_number: 1 }],
    document_templates: [{ id: 'tmpl-1', business_id: BIZ_ID, document_type: 'invoice' }],
    document_assets: [
      {
        id: 'asset-logo',
        business_id: BIZ_ID,
        asset_type: 'logo',
        file_name: 'logo.png',
        mime_type: 'image/png',
        file_size_bytes: 120,
        storage_path: `${BIZ_ID}/logo/logo.png`,
      },
    ],
    custom_fields: [{ id: 'cf-1', business_id: BIZ_ID, field_key: 'po_ref' }],
    saved_filters: [{ id: 'sf-1', business_id: BIZ_ID, name: 'Open invoices' }],
    notifications: [{ id: 'n-1', business_id: BIZ_ID, title: 'Welcome' }],
    product_categories: [{ id: 'cat-1', business_id: BIZ_ID, name: 'Services' }],
    expense_categories: [{ id: 'ecat-1', business_id: BIZ_ID, name: 'Transport' }],
    units: [{ id: 'unit-1', business_id: BIZ_ID, symbol: 'ea' }],
    parties: [{ id: 'party-1', business_id: BIZ_ID, display_name: 'Acme Client' }],
    party_roles: [{ id: 'pr-1', business_id: BIZ_ID, party_id: 'party-1', role: 'customer' }],
    party_addresses: [{ id: 'pa-1', business_id: BIZ_ID, party_id: 'party-1', line1: '1 Main St' }],
    products: [{ id: 'prod-1', business_id: BIZ_ID, category_id: 'cat-1', unit_id: 'unit-1', name: 'Audit' }],
    product_default_taxes: [{ id: 'pdt-1', business_id: BIZ_ID, product_id: 'prod-1', tax_rate_id: 'tax-1' }],
    salespeople: [{ id: 'sp-1', business_id: BIZ_ID, name: 'Sam' }],
    quotations: [{ id: 'q-1', business_id: BIZ_ID, party_id: 'party-1' }],
    quotation_items: [{ id: 'qi-1', business_id: BIZ_ID, quotation_id: 'q-1' }],
    quotation_item_taxes: [{ id: 'qit-1', business_id: BIZ_ID, quotation_id: 'q-1', quotation_item_id: 'qi-1' }],
    invoices: [{ id: 'inv-1', business_id: BIZ_ID, party_id: 'party-1' }],
    invoice_items: [{ id: 'ii-1', business_id: BIZ_ID, invoice_id: 'inv-1' }],
    invoice_item_taxes: [{ id: 'iit-1', business_id: BIZ_ID, invoice_id: 'inv-1', invoice_item_id: 'ii-1' }],
    document_tax_lines: [{ id: 'dtl-1', business_id: BIZ_ID, document_type: 'invoice', document_id: 'inv-1' }],
    document_versions: [{ id: 'dv-1', business_id: BIZ_ID, document_type: 'invoice', document_id: 'inv-1' }],
    document_files: [
      {
        id: 'df-1',
        business_id: BIZ_ID,
        document_type: 'invoice',
        document_id: 'inv-1',
        file_name: 'INV-1.pdf',
        mime_type: 'application/pdf',
        file_size_bytes: 2048,
        storage_path: `${BIZ_ID}/invoice/inv-1/INV-1.pdf`,
        sha256_hex: 'a'.repeat(64),
      },
    ],
    payments: [{ id: 'pay-1', business_id: BIZ_ID, party_id: 'party-1' }],
    payment_allocations: [{ id: 'palloc-1', business_id: BIZ_ID, payment_id: 'pay-1', invoice_id: 'inv-1' }],
    payment_refunds: [{ id: 'pref-1', business_id: BIZ_ID, payment_id: 'pay-1' }],
    refund_allocations: [
      { id: 'ra-1', business_id: BIZ_ID, payment_refund_id: 'pref-1', payment_allocation_id: 'palloc-1', invoice_id: 'inv-1' },
    ],
    credit_notes: [{ id: 'cn-1', business_id: BIZ_ID, party_id: 'party-1', invoice_id: 'inv-1' }],
    purchase_bills: [{ id: 'pb-1', business_id: BIZ_ID, party_id: 'party-1' }],
    purchase_bill_items: [{ id: 'pbi-1', business_id: BIZ_ID, purchase_bill_id: 'pb-1' }],
    purchase_bill_item_taxes: [{ id: 'pbit-1', business_id: BIZ_ID, purchase_bill_id: 'pb-1', purchase_bill_item_id: 'pbi-1' }],
    vendor_payments: [{ id: 'vp-1', business_id: BIZ_ID, party_id: 'party-1' }],
    vendor_payment_allocations: [{ id: 'vpa-1', business_id: BIZ_ID, vendor_payment_id: 'vp-1', purchase_bill_id: 'pb-1' }],
    vendor_payment_refunds: [{ id: 'vpr-1', business_id: BIZ_ID, vendor_payment_id: 'vp-1' }],
    vendor_refund_allocations: [
      { id: 'vra-1', business_id: BIZ_ID, vendor_payment_refund_id: 'vpr-1', vendor_payment_allocation_id: 'vpa-1', purchase_bill_id: 'pb-1' },
    ],
    daily_expense_registers: [{ id: 'reg-1', business_id: BIZ_ID, register_date: '2026-12-18' }],
    expenses: [
      {
        id: 'exp-1',
        business_id: BIZ_ID,
        category_id: 'ecat-1',
        party_id: null,
        daily_register_id: 'reg-1',
        receipt_storage_path: `${BIZ_ID}/expenses/r1.jpg`,
        receipt_file_name: 'r1.jpg',
      },
    ],
    projects: [{ id: 'proj-1', business_id: BIZ_ID, party_id: 'party-1' }],
    project_invoices: [{ id: 'pi-1', business_id: BIZ_ID, project_id: 'proj-1', invoice_id: 'inv-1' }],
    project_milestones: [{ id: 'pm-1', business_id: BIZ_ID, project_id: 'proj-1' }],
    project_milestone_invoices: [
      { id: 'pmi-1', business_id: BIZ_ID, project_id: 'proj-1', milestone_id: 'pm-1', invoice_id: 'inv-1' },
    ],
    project_costs: [{ id: 'pc-1', business_id: BIZ_ID, project_id: 'proj-1' }],
    project_expenses: [{ id: 'pe-1', business_id: BIZ_ID, project_id: 'proj-1', expense_id: 'exp-1' }],
    project_documents: [{ id: 'pd-1', business_id: BIZ_ID, project_id: 'proj-1' }],
    business_memberships: [{ id: 'mem-1', business_id: BIZ_ID, user_id: 'u-1', role_key: 'owner' }],
    business_invitations: [{ id: 'invit-1', business_id: BIZ_ID, email: 'emp@example.com' }],
    role_permissions: [{ id: 'rp-1', business_id: BIZ_ID, role_key: 'viewer' }],
    audit_logs: [{ id: 'al-1', business_id: BIZ_ID, action: 'create_business' }],
  };
}

async function reSignBundle(bundle: BackupExportBundle): Promise<BackupExportBundle> {
  const next = structuredClone(bundle);
  const recordCounts: Record<string, number> = {};
  let totalRecords = 0;
  for (const [k, rows] of Object.entries(next.datasets)) {
    recordCounts[k] = rows.length;
    totalRecords += rows.length;
  }
  next.verification.recordCounts = recordCounts;
  next.verification.totalRecords = totalRecords;
  next.verification.checksumSha256 = await computeBackupChecksumSha256({
    formatVersion: next.formatVersion,
    businessId: next.business.id,
    datasets: next.datasets,
    storageManifest: next.storageManifest,
  });
  return next;
}

describe('Live Backup Export — Pagination Beyond Old Limits & Fail-Fast Error Handling', () => {
  it('exports >5,000 invoices, >2,000 projects, >1,000 salespeople, and all 52 business tables without truncation', async () => {
    const tables = makeBaseLiveTables();
    // Exceed every previous fixed limit (invoices: 5000, projects: 2000, salespeople: 1000)
    tables.invoices = Array.from({ length: 5200 }, (_, i) => ({
      id: `inv-${String(i).padStart(5, '0')}`,
      business_id: BIZ_ID,
      party_id: 'party-1',
    }));
    tables.invoice_items = [
      { id: 'ii-first', business_id: BIZ_ID, invoice_id: 'inv-00000' },
      { id: 'ii-last', business_id: BIZ_ID, invoice_id: 'inv-05199' },
    ];
    tables.invoice_item_taxes = [{ id: 'iit-last', business_id: BIZ_ID, invoice_id: 'inv-05199', invoice_item_id: 'ii-last' }];
    tables.document_tax_lines = [{ id: 'dtl-1', business_id: BIZ_ID, document_type: 'invoice', document_id: 'inv-05199' }];
    tables.document_versions = [{ id: 'dv-1', business_id: BIZ_ID, document_type: 'invoice', document_id: 'inv-05199' }];
    tables.document_files = [
      {
        id: 'df-1',
        business_id: BIZ_ID,
        document_type: 'invoice',
        document_id: 'inv-05199',
        file_name: 'INV-5199.pdf',
        mime_type: 'application/pdf',
        file_size_bytes: 1024,
        storage_path: `${BIZ_ID}/invoice/inv-05199/INV-5199.pdf`,
        sha256_hex: 'b'.repeat(64),
      },
    ];
    tables.payments = [{ id: 'pay-1', business_id: BIZ_ID, party_id: 'party-1' }];
    tables.payment_allocations = [{ id: 'palloc-1', business_id: BIZ_ID, payment_id: 'pay-1', invoice_id: 'inv-05199' }];
    tables.refund_allocations = [
      { id: 'ra-1', business_id: BIZ_ID, payment_refund_id: 'pref-1', payment_allocation_id: 'palloc-1', invoice_id: 'inv-05199' },
    ];
    tables.credit_notes = [{ id: 'cn-1', business_id: BIZ_ID, party_id: 'party-1', invoice_id: 'inv-05199' }];
    tables.project_invoices = [{ id: 'pi-1', business_id: BIZ_ID, project_id: 'proj-00001', invoice_id: 'inv-05199' }];
    tables.project_milestone_invoices = [
      { id: 'pmi-1', business_id: BIZ_ID, project_id: 'proj-00001', milestone_id: 'pm-1', invoice_id: 'inv-05199' },
    ];

    tables.projects = Array.from({ length: 2150 }, (_, i) => ({
      id: `proj-${String(i).padStart(5, '0')}`,
      business_id: BIZ_ID,
      party_id: 'party-1',
    }));
    tables.project_milestones = [{ id: 'pm-1', business_id: BIZ_ID, project_id: 'proj-00001' }];
    tables.project_costs = [{ id: 'pc-1', business_id: BIZ_ID, project_id: 'proj-00001' }];
    tables.project_expenses = [{ id: 'pe-1', business_id: BIZ_ID, project_id: 'proj-00001', expense_id: 'exp-1' }];
    tables.project_documents = [{ id: 'pd-1', business_id: BIZ_ID, project_id: 'proj-00001' }];

    tables.salespeople = Array.from({ length: 1150 }, (_, i) => ({
      id: `sp-${String(i).padStart(5, '0')}`,
      business_id: BIZ_ID,
      name: `Rep ${i}`,
    }));

    const client = makeMockLiveClient(tables);
    const bundle = await exportLiveBusinessBackup(client, BIZ_ID, { pageSize: 500 });

    expect(bundle.mode).toBe('live');
    expect(bundle.metadata?.schemaVersion).toBe('019_cash_bank_ledger');
    expect(bundle.metadata?.migrationCount).toBe(19);
    expect(bundle.metadata?.tableCount).toBe(54);
    expect(bundle.metadata?.consistencyMode).toBe('sequential_paginated_read');

    expect(bundle.datasets.invoices).toHaveLength(5200);
    expect(bundle.datasets.projects).toHaveLength(2150);
    expect(bundle.datasets.salespeople).toHaveLength(1150);
    expect(bundle.datasets.projectMilestones).toHaveLength(1);
    expect(bundle.datasets.projectMilestoneInvoices).toHaveLength(1);
    expect(bundle.datasets.documentTaxLines).toHaveLength(1);
    expect(bundle.datasets.documentVersions).toHaveLength(1);
    expect(bundle.datasets.dailyExpenseRegisters).toHaveLength(1);
    expect(bundle.datasets.cashBankAccounts).toHaveLength(0);
    expect(bundle.datasets.cashBankMovements).toHaveLength(0);
    expect(bundle.datasets.customFields).toHaveLength(1);
    expect(bundle.datasets.savedFilters).toHaveLength(1);
    expect(bundle.datasets.notifications).toHaveLength(1);
    expect(bundle.storageManifest).toHaveLength(3);

    const validation = await validateBackupBundle(bundle, { requireMetadata: true });
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
  });

  it('keeps paging cleanly when PostgREST caps individual page size below requested pageSize', async () => {
    const rows = Array.from({ length: 620 }, (_, i) => ({
      id: `row-${String(i).padStart(4, '0')}`,
      business_id: BIZ_ID,
    }));
    const client = makeMockLiveClient({ invoices: rows }, { maxServerRows: 150 });
    const fetched = await fetchAllBusinessRows(client, 'invoices', BIZ_ID, { pageSize: 500 });
    expect(fetched).toHaveLength(620);
    expect(new Set(fetched.map((r) => r.id)).size).toBe(620);
  });

  it('fails loudly on page-2 query error, silent truncation, concurrent count change, or orphaned child rows', async () => {
    const tables = makeBaseLiveTables();
    tables.invoices = Array.from({ length: 800 }, (_, i) => ({
      id: `inv-${String(i).padStart(4, '0')}`,
      business_id: BIZ_ID,
      party_id: 'party-1',
    }));

    // 1. Page 2 error on invoices
    await expect(
      exportLiveBusinessBackup(
        makeMockLiveClient(tables, { failTable: 'invoices', failAtOffset: 500 }),
        BIZ_ID,
        { pageSize: 500 },
      ),
    ).rejects.toThrow(/Failed to export table "invoices" at offset 500/i);

    // 2. Failure on daily_expense_registers (never silently replaced with [])
    await expect(
      exportLiveBusinessBackup(
        makeMockLiveClient(tables, { failTable: 'daily_expense_registers' }),
        BIZ_ID,
        { pageSize: 500 },
      ),
    ).rejects.toThrow(/daily_expense_registers/i);

    // 3. Silent empty response before expected count reached
    await expect(
      exportLiveBusinessBackup(
        makeMockLiveClient(tables, { emptyAtOffset: { table: 'invoices', offset: 500 } }),
        BIZ_ID,
        { pageSize: 500 },
      ),
    ).rejects.toThrow(/Incomplete export for table "invoices"/i);

    // 4. Mid-export row count drift
    await expect(
      exportLiveBusinessBackup(
        makeMockLiveClient(tables, { mutateCountAtOffset: { table: 'invoices', offset: 500, delta: 2 } }),
        BIZ_ID,
        { pageSize: 500 },
      ),
    ).rejects.toThrow(/Concurrent modification detected/i);

    // 5. Orphaned child row (invoice_item references missing invoice)
    const orphanTables = makeBaseLiveTables();
    orphanTables.invoice_items.push({ id: 'ii-orphan', business_id: BIZ_ID, invoice_id: 'inv-missing' });
    await expect(
      exportLiveBusinessBackup(makeMockLiveClient(orphanTables), BIZ_ID, { pageSize: 500 }),
    ).rejects.toThrow(/missing invoices id "inv-missing"/i);
  });
});

describe('Backup Integrity Validation (Beyond Checksums)', () => {
  it('detects missing datasets, invalid structure, checksum mismatch, secret leaks, broken FKs, cross-tenant rows, and missing storage refs', async () => {
    const validBundle = await exportLiveBusinessBackup(makeMockLiveClient(makeBaseLiveTables()), BIZ_ID);

    // Invalid structure
    const badStruct = await validateBackupBundle({ hello: 'world' });
    expect(badStruct.valid).toBe(false);
    expect(badStruct.errors.length).toBeGreaterThan(0);

    // Missing metadata when required
    const noMeta = structuredClone(validBundle);
    delete noMeta.metadata;
    const noMetaRes = await validateBackupBundle(noMeta, { requireMetadata: true });
    expect(noMetaRes.valid).toBe(false);
    expect(noMetaRes.metadataValid).toBe(false);

    // Missing dataset (removed from BOTH datasets and recordCounts so checksum would otherwise pass!)
    const missingDs = structuredClone(validBundle);
    delete missingDs.datasets.dailyExpenseRegisters;
    const missingDsSigned = await reSignBundle(missingDs);
    const missingDsRes = await validateBackupBundle(missingDsSigned);
    expect(missingDsRes.valid).toBe(false);
    expect(missingDsRes.missingDatasets).toContain('dailyExpenseRegisters');

    // Secret leak guard (even with valid recomputed checksum!)
    const secretBundle = structuredClone(validBundle);
    (secretBundle.datasets.memberships[0] as Record<string, unknown>).encrypted_password = 'scrypt-hash-should-not-exist';
    const secretSigned = await reSignBundle(secretBundle);
    const secretRes = await validateBackupBundle(secretSigned);
    expect(secretRes.valid).toBe(false);
    expect(secretRes.secretLeakErrors.length).toBeGreaterThan(0);

    // Broken foreign keys (even with valid recomputed checksum!)
    const brokenFk = structuredClone(validBundle);
    (brokenFk.datasets.projectMilestones[0] as Record<string, unknown>).project_id = 'proj-does-not-exist';
    (brokenFk.datasets.expenses[0] as Record<string, unknown>).daily_register_id = 'reg-does-not-exist';
    (brokenFk.datasets.paymentRefunds[0] as Record<string, unknown>).payment_id = 'pay-does-not-exist';
    const brokenFkSigned = await reSignBundle(brokenFk);
    const brokenFkRes = await validateBackupBundle(brokenFkSigned);
    expect(brokenFkRes.valid).toBe(false);
    expect(brokenFkRes.foreignKeyErrors.length).toBeGreaterThanOrEqual(3);

    // Tenant isolation leak (even with valid recomputed checksum!)
    const crossTenant = structuredClone(validBundle);
    (crossTenant.datasets.invoices[0] as Record<string, unknown>).business_id = '22222222-2222-4222-8222-222222222222';
    const crossSigned = await reSignBundle(crossTenant);
    const crossRes = await validateBackupBundle(crossSigned);
    expect(crossRes.valid).toBe(false);
    expect(crossRes.errors.some((e) => /Tenant isolation violation/i.test(e))).toBe(true);

    // Missing storageManifest entry (even with valid recomputed checksum!)
    const missingAssetManifest = structuredClone(validBundle);
    missingAssetManifest.storageManifest = missingAssetManifest.storageManifest.filter(
      (e) => e.bucket !== 'business-assets',
    );
    const missingManifestSigned = await reSignBundle(missingAssetManifest);
    const missingManifestRes = await validateBackupBundle(missingManifestSigned);
    expect(missingManifestRes.valid).toBe(false);
    expect(missingManifestRes.storageManifestErrors.length).toBeGreaterThan(0);

    // Post-restore storage key check catches missing restored asset
    const storageCheck = verifyStorageManifestRestoration(
      validBundle,
      new Set([`${BIZ_ID}/invoice/inv-1/INV-1.pdf`].map((p) => `document-pdfs:${p}`)),
    );
    expect(storageCheck.valid).toBe(false);
    expect(storageCheck.missingEntries.some((m) => m.bucket === 'business-assets')).toBe(true);
  });

  it('verifies offline storage backup script catches missing or corrupted files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbiz-storage-test-'));
    try {
      const relPath = `${BIZ_ID}/logo/logo.png`;
      const bucketDir = path.join(tmpDir, 'business-assets', BIZ_ID, 'logo');
      fs.mkdirSync(bucketDir, { recursive: true });
      const fileContent = Buffer.from('fake-png-bytes-for-test');
      const fullFile = path.join(bucketDir, 'logo.png');
      fs.writeFileSync(fullFile, fileContent);
      const digest = crypto.createHash('sha256').update(fileContent).digest('hex');

      fs.writeFileSync(
        path.join(tmpDir, 'storage_manifest.json'),
        JSON.stringify({
          formatVersion: 'openbiz-storage-backup-v1',
          objects: [{ bucket: 'business-assets', storagePath: relPath, sha256Hex: digest }],
        }),
      );

      const bundlePath = path.join(tmpDir, 'bundle.json');
      fs.writeFileSync(
        bundlePath,
        JSON.stringify({
          storageManifest: [{ bucket: 'business-assets', storagePath: relPath }],
        }),
      );

      // Should succeed when file & SHA-256 match
      const okOut = execFileSync(
        process.execPath,
        ['scripts/backup_storage.mjs', '--mode=verify', `--dir=${tmpDir}`, `--bundle=${bundlePath}`],
        { encoding: 'utf8' },
      );
      expect(okOut).toContain('verified cleanly');

      // Corrupt file -> script MUST fail with non-zero exit
      fs.writeFileSync(fullFile, Buffer.from('corrupted-bytes'));
      expect(() =>
        execFileSync(
          process.execPath,
          ['scripts/backup_storage.mjs', '--mode=verify', `--dir=${tmpDir}`, `--bundle=${bundlePath}`],
          { encoding: 'utf8', stdio: 'pipe' },
        ),
      ).toThrow();

      // Missing object referenced by bundle -> script MUST fail
      fs.unlinkSync(fullFile);
      expect(() =>
        execFileSync(
          process.execPath,
          ['scripts/backup_storage.mjs', '--mode=verify', `--dir=${tmpDir}`, `--bundle=${bundlePath}`],
          { encoding: 'utf8', stdio: 'pipe' },
        ),
      ).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Demo Mode Full Backup & Safe Restore (Including Daily Expenses, Projects/Milestones, Payments/Refunds & Legacy Compatibility)', () => {
  beforeEach(() => {
    demoStore.reset();
  });

  it('round-trips daily expense registers, projects/milestones, partial payments, allocations, and refunds without touching other businesses', async () => {
    const [biz1, biz2] = demoStore.listBusinesses();
    const biz2PartiesBefore = demoStore.queryParties(biz2.id, { pageSize: 100 }).total;
    const customer = demoStore.queryParties(biz1.id, { role: 'customer', pageSize: 10 }).items[0];
    const cats = demoStore.listExpenseCategories(biz1.id);
    const baseCur = biz1.defaultCurrency;

    // 1. Project + Milestone + Draft/Issued Invoice + Milestone allocation
    const project = demoStore.saveProject(biz1.id, {
      name: 'Backup Recovery Project',
      partyId: customer.id,
      status: 'active',
      currency: baseCur,
      exchangeRate: '1',
      contractValue: '10000',
      estimatedRevenue: '10000',
      estimatedCost: '4000',
    });
    const milestone = demoStore.saveProjectMilestone(biz1.id, {
      projectId: project.id,
      name: 'Phase 1 Deposit',
      amountType: 'percent',
      percentageValue: '50',
      displayOrder: 0,
    });
    const invDraft = demoStore.saveInvoiceDraft(biz1.id, {
      partyId: customer.id,
      issueDate: '2026-12-10',
      dueDate: '2026-12-30',
      transactionCurrency: baseCur,
      exchangeRate: '1',
      items: [
        {
          itemType: 'service',
          description: 'Recovery Test Deliverable',
          quantity: '1',
          unitPrice: '5000',
          discountType: 'none',
          discountValue: '0',
          taxType: 'exclusive',
          taxRatePercent: '0',
        },
      ],
    });
    const issued = demoStore.issueInvoice(biz1.id, invDraft.id);
    demoStore.linkProjectInvoice(biz1.id, project.id, issued.id, 'Initial link');
    demoStore.linkInvoiceToMilestone(biz1.id, project.id, milestone.id, issued.id, '5000');

    // 2. Partial payment + allocation + partial refund
    const payment = demoStore.recordCustomerPayment(biz1.id, {
      partyId: customer.id,
      paymentDate: '2026-12-11',
      paymentMethod: 'bank_transfer',
      transactionCurrency: baseCur,
      exchangeRate: '1',
      amount: '3000',
      allocations: [{ invoiceId: issued.id, allocatedAmount: '3000' }],
    });
    const allocId = payment.allocations[0].id;
    demoStore.recordPaymentRefund(biz1.id, {
      paymentId: payment.id,
      refundType: 'refund',
      refundDate: '2026-12-12',
      paymentMethod: 'bank_transfer',
      amount: '500',
      reason: 'Overpayment adjustment',
      refundAllocations: [{ originalAllocationId: allocId, refundedAmount: '500' }],
    });

    // 3. Daily Expense Register
    const dailySave = demoStore.saveDailyExpenseRegister(biz1.id, {
      registerDate: '2026-12-18',
      clientRequestId: 'req-demo-backup-test',
      rows: [
        { description: 'Fuel slip', categoryId: cats[0].id, amount: '400', paymentMethod: 'cash' },
        { description: 'Postage', categoryId: cats[0].id, amount: '150', paymentMethod: 'cash' },
      ],
    });

    const expectedBal = demoStore.getInvoiceBalances(biz1.id, [issued.id])[issued.id];
    const bundle = await demoStore.exportBusinessBackup(biz1.id);
    expect(bundle.metadata?.schemaVersion).toBe('019_cash_bank_ledger');
    expect(bundle.metadata?.consistencyMode).toBe('single_state_snapshot');

    // Verify exported bundle passes strict validation
    const check = await demoStore.verifyBusinessBackupBundle(bundle);
    expect(check.valid).toBe(true);

    // Mutate state after backup (void one expense + add a new party)
    demoStore.voidExpense(biz1.id, dailySave.expenses[0].id, 'Post-backup change');
    demoStore.saveParty(biz1.id, {
      displayName: 'Should Disappear After Restore',
      paymentTermsDays: 15,
      isActive: true,
      roles: [{ role: 'customer', creditLimit: '0', openingBalance: '0' }],
    });

    // Restore rejects Live-mode bundle and tampered bundle cleanly
    const liveBundle = structuredClone(bundle);
    liveBundle.mode = 'live';
    await expect(demoStore.restoreBusinessBackup(liveBundle)).rejects.toThrow(/Live Supabase backup/i);

    const tampered = structuredClone(bundle);
    (tampered.datasets.projects as Array<{ name: string }>)[0].name = 'CORRUPTED';
    await expect(demoStore.restoreBusinessBackup(tampered)).rejects.toThrow(/integrity check failed/i);

    // Restore valid Demo backup
    const restoreRes = await demoStore.restoreBusinessBackup(bundle);
    expect(restoreRes.businessId).toBe(biz1.id);
    expect(restoreRes.validation.valid).toBe(true);

    // Verify restored data matches pre-mutation snapshot
    expect(demoStore.listDailyExpenseRegisters(biz1.id, '2026-12-18')).toHaveLength(1);
    expect(demoStore.queryExpenses(biz1.id, { source: 'daily_register', dailyRegisterIds: [dailySave.register.id] }).items.every((e) => e.status === 'recorded')).toBe(true);
    expect(demoStore.listProjectMilestones(biz1.id, project.id)).toHaveLength(1);
    expect(demoStore.listProjectMilestoneInvoices(biz1.id, project.id)).toHaveLength(1);
    expect(demoStore.getInvoiceBalances(biz1.id, [issued.id])[issued.id].netAmountPaid).toBe(expectedBal.netAmountPaid);
    expect(demoStore.getInvoiceBalances(biz1.id, [issued.id])[issued.id].balanceDue).toBe(expectedBal.balanceDue);
    expect(demoStore.queryParties(biz1.id, { search: 'Should Disappear After Restore' }).total).toBe(0);

    // Second Demo business untouched
    expect(demoStore.queryParties(biz2.id, { pageSize: 100 }).total).toBe(biz2PartiesBefore);
  });

  it('remains backward-compatible with legacy openbiz-backup-v1 bundles without metadata', async () => {
    const [biz1] = demoStore.listBusinesses();
    const modern = await demoStore.exportBusinessBackup(biz1.id);

    // Strip metadata and newer optional datasets to simulate an older v1 export
    const legacyDatasets: Record<string, unknown[]> = {};
    for (const key of CORE_REQUIRED_BACKUP_DATASETS) {
      legacyDatasets[key] = modern.datasets[key] ?? [];
    }
    const legacyBundle: BackupExportBundle = {
      formatVersion: 'openbiz-backup-v1',
      mode: 'demo',
      exportedAt: modern.exportedAt,
      business: modern.business,
      datasets: legacyDatasets,
      storageManifest: modern.storageManifest,
      verification: {
        checksumSha256: '',
        recordCounts: {},
        totalRecords: 0,
      },
    };
    const signedLegacy = await reSignBundle(legacyBundle);

    const validation = await demoStore.verifyBusinessBackupBundle(signedLegacy);
    expect(validation.valid).toBe(true);
    expect(validation.warnings.some((w) => /Legacy backup bundle/i.test(w))).toBe(true);

    const restored = await demoStore.restoreBusinessBackup(signedLegacy);
    expect(restored.businessId).toBe(biz1.id);
    expect(demoStore.listDailyExpenseRegisters(biz1.id)).toEqual([]);
  });
});
