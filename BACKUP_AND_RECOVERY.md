# Backup and Recovery Runbook (Core 001–018 + Production 019/020 + Compatibility 20261226000400 + Security/Recovery Migrations 20261227000100–00400)

> **Verification Status Disclaimer**
> **Verified in GitHub Actions on a disposable local Supabase/PostgreSQL 17 stack (2026-12-27):** canonical migrations applied; 25/25 PostgreSQL/RLS tests passed; public-schema `pg_dump`/`pg_restore` passed while preserving `public`, `pg_trgm`, object ACLs, and target-managed default ACLs; and private Storage backup/delete/restore/verification passed. This is not the production Supabase project. A production-shaped staging clone, real Live database/Storage backup, Auth-user recovery, and Owner/Admin JWT backup-export validation remain outstanding.

---

## Overview

OpenBiz Manager supports two complementary backup layers covering all **63 business-owned tables** (`52` core business tables from `001`–`018` + `9` production `019`/`020` tables + `2` additive tables from `20261226000400`, plus root `public.businesses` = `64` public tables total):

1. **In-App Business JSON Backup + Integrity Verification** (**Settings → Audit Log & Backup**)
   - **Live Mode**: Calls `GET /api/businesses/:businessId/backup-export` using the signed-in Owner/Admin Bearer JWT (enforces PostgreSQL RLS; **never** uses `SUPABASE_SERVICE_ROLE_KEY`). Passes `{ includeExtendedTables: true }` to export all **63** business-owned tables flatly via deterministic pagination (`id ASC`, or `matched_at ASC` for composite-key `cash_bank_reconciliation_items`) with zero fixed row limits, validates metadata/counts/IDs/foreign keys/storage manifest/SHA-256 before returning HTTP 200, and fails loudly if any table is missing, errors, or returns inconsistent counts.
   - **Demo Mode**: Exports the selected Demo business from IndexedDB (`openbiz_demo_db`) as a single in-memory snapshot with full validation. Also supports validated **Demo-only** restore scoped strictly to the target business ID (other Demo businesses stay untouched).
2. **Logical PostgreSQL `pg_dump` / `pg_restore` + Private Storage Mirroring** (authoritative full-instance recovery for administrators)
   - `scripts/backup_db.sh` creates a compressed custom-format dump of the `public` schema inside a consistent PostgreSQL MVCC snapshot, verifies archive readability with `pg_restore --list`, and writes a mandatory `.sha256` checksum.
   - The canonical migration chain includes `20261227000100_restore_rls_auto_enable_event_trigger.sql`, which recreates/verifies the `ensure_rls` event trigger during recovery; the restore drill must verify that trigger remains enabled and its function is not executable by API roles.
   - `scripts/backup_storage.mjs` backs up, verifies (offline or remote), and restores objects from all three private Storage buckets without ever making them public.

> **Important Supabase Free-Tier Caveat**
> Supabase Free Tier projects do **not** include automated daily snapshots or Point-in-Time Recovery (PITR). Scheduled `pg_dump` backups and private Storage backups are your responsibility.

### Snapshot Consistency Limitation (Live JSON Export vs `pg_dump`)
- **Live JSON export (`backup-export`)** uses sequential paginated HTTP/PostgREST reads (`consistencyMode: "sequential_paginated_read"`). It detects mid-export row-count changes and missing parent rows, **but HTTP pagination cannot guarantee a single multi-table MVCC database snapshot**. Run Live JSON exports during quiet windows.
- **`pg_dump` (`scripts/backup_db.sh`)** runs inside a single PostgreSQL repeatable-read snapshot transaction and is the **authoritative** backup method for Live production disaster recovery.

---

## 1. Preparing a Clean Supabase Project

1. Create a fresh, isolated Supabase project (staging or recovery target).
2. Record the new **Project URL**, **Anon Key**, and **Database Connection String** (`SUPABASE_DB_URL`) in a password manager — never commit them to Git.
3. Verify that **Storage** is enabled and confirm you have PostgreSQL client tools (`pg_dump`, `pg_restore`, `psql`) and Node.js >= 22.18 installed locally for CLI scripts.
4. Keep **all** Storage buckets private.

---

## 2. Applying Migrations `001`–`018` in Order

Apply the full forward-only migration sequence cleanly (never edit existing migration files `001`–`018`):

1. `001_stage1_extensions_and_helpers.sql`
2. `002_stage1_business_and_config.sql`
3. `003_stage1_master_records.sql`
4. `004_stage1_rls_and_functions.sql`
5. `005_stage2_sales_documents.sql`
6. `006_stage2_rls_and_functions.sql`
7. `007_stage2_unregistered_clients_and_branding.sql`
8. `008_stage3_payments_purchases_expenses.sql`
9. `009_stage3_rls_and_functions.sql`
10. `010_stage4_projects_and_reports.sql`
11. `011_stage5_search_and_reporting.sql`
12. `012_stage6_rbac_audit_and_backup.sql`
13. `013_final_upgrade_multitax_and_onetime_payments.sql`
14. `014_sandbox_financial_consistency_and_dashboard.sql`
15. `015_invoice_initial_payment_and_atomic_issue.sql`
16. `016_project_contracts_and_billing_milestones.sql`
17. `017_project_one_time_recipient_snapshot.sql`
18. `018_daily_expense_registers.sql`

```bash
# Read-only inspection only. Do NOT run a blind `supabase db push --remote` against production
# (or a staging clone of production) while superseded files 20261226000100–20261226000300
# remain in supabase/migrations/. See docs/DATABASE_MIGRATIONS.md and docs/PRODUCTION_READINESS.md.
npx supabase@latest link --project-ref <target-project-ref>
npx supabase@latest migration list --remote
```

For existing production clones where `001`–`018`, `20261223130829`, `019_cash_bank_ledger.sql`, `020_returns_warehouse_cash_bank_integration.sql`, and `20261224105322_revoke_public_rls_auto_enable` are already applied, apply `20261226000400_prod_019_020_compatibility_and_remediation.sql`, followed by `20261227000100` through `20261227000400`, in order on the isolated staging target — never apply `20261226000100`–`20261226000300`.

*(Migration `004` automatically provisions the three private buckets: `business-assets`, `document-pdfs`, and `expense-receipts` with RLS policies scoped by `{business_id}/...`.)*

---

## 3. Configuring Environment Variables Safely

Copy `.env.example` to `.env` locally (never commit `.env` or dump files):

- **Application runtime (`VITE_*` safe for browser bundle)**
  - `VITE_SUPABASE_URL` — Supabase project URL
  - `VITE_SUPABASE_ANON_KEY` — public anon key (strictly subject to RLS)
  - `PORT=3000`, `NODE_ENV=production`, `APP_URL=<your-app-url>`
- **Admin/CLI backup scripts ONLY (never prefixed with `VITE_`, never imported by browser or `server.ts`)**
  - `SUPABASE_DB_URL` — PostgreSQL connection string for `scripts/backup_db.sh`
  - `RESTORE_DB_URL` — isolated staging/target DB connection string for `scripts/restore_verify.sh`
  - `SUPABASE_SERVICE_ROLE_KEY` — optional CLI secret used **only** by `scripts/backup_storage.mjs` for private bucket mirroring/restoration

---

## 4. Restoring Business Database Records (`pg_dump` / `pg_restore`)

### Creating a Live Database Backup
```bash
export SUPABASE_DB_URL="postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require"
./scripts/backup_db.sh ./backups
```
Creates `openbiz_<timestamp>.dump` + `openbiz_<timestamp>.dump.sha256` and confirms readability with `pg_restore --list`.

### Restoring to an Isolated Target Database
```bash
export RESTORE_DB_URL="postgresql://postgres:<password>@<target-host>:5432/postgres?sslmode=require"
./scripts/restore_verify.sh ./backups/openbiz_YYYYMMDD_HHMMSS.dump
```
`restore_verify.sh`:
1. Verifies the `.sha256` checksum (fails if missing unless `--allow-no-checksum` is explicitly passed).
2. Checks `pg_restore --list` readability.
3. Builds a pg_restore TOC list that excludes the public-schema drop, the existing pg_trgm extension, and DEFAULT PRIVILEGES entries; restores individual objects with `--clean --exit-on-error --no-owner`, preserving per-object table/function ACLs while retaining target-managed default ACLs. It then reapplies the recorded grant/RLS/Storage policies.
4. Confirms **all 64 business-scope public tables** (`businesses` + `52` core tables from `001`–`018` + `9` tables from `019`/`020` + `2` tables from `20261226000400`) exist with **both** `rowsecurity = true` AND `relforcerowsecurity = true`.
5. Prints row counts across financial, daily-expense, project/milestone, cash/bank, reconciliation, warehouse, inventory, customer adjustment, vendor return, stock dispatch, RBAC, and audit tables.
6. Runs orphan foreign-key checks across `daily_expense_registers`, `project_milestones`, `project_milestone_invoices`, `payment_allocations`, `cash_bank_movements`, `cash_bank_source_links`, `cash_bank_reconciliation_items`, `inventory_movements`, `customer_order_adjustments`, `vendor_return_cases`, `stock_dispatches`, and `stock_dispatch_items`.

### Exact Foreign-Key Restore Order for Post-`018` Tables (`019`/`020` + `20261226000400`)
When restoring JSON or selective SQL snapshots manually, load parent tables before dependent tables:
1. Core `001`–`018` tables (`businesses`, `parties`, `products`, `invoices`, `invoice_items`, `credit_notes`, `purchase_bills`, `payments`, `payment_refunds`, `vendor_payments`, `vendor_payment_refunds`, `expenses`)
2. `cash_bank_accounts` → `cash_bank_movements` → `cash_bank_source_links`
3. `cash_bank_reconciliations` → `cash_bank_reconciliation_items`
4. `warehouses` → `inventory_movements`
5. `customer_order_adjustments` (references `invoices`, optional `credit_notes`)
6. `vendor_return_cases` (references `parties`, `products`, optional `purchase_bills`, `warehouses`, `inventory_movements`)
7. `stock_dispatches` → `stock_dispatch_items` (references `invoices`, `invoice_items`, `warehouses`, `products`, `inventory_movements`)

> **WARNING**: `restore_verify.sh` passes `--clean --if-exists` to `pg_restore`. Never point `RESTORE_DB_URL` at an active production database!

---

## 5. Private Storage Asset Backup & Recovery

OpenBiz Manager stores private business files under `{business_id}/...` inside three **private** Supabase Storage buckets:
1. `business-assets` — logos, letterheads, transparent PNG e-stamps, signatures.
2. `document-pdfs` — archived server-generated quotation/invoice PDFs.
3. `expense-receipts` — uploaded expense receipt attachments.

*(Note: `project_documents` stores metadata and an optional `storage_path`, but migrations `001`–`018` do not yet provision a separate bucket for project attachments.)*

**Never make private buckets public to simplify backup or recovery.**

### Back Up Private Buckets
```bash
export SUPABASE_URL="https://<source-project-ref>.supabase.co"
export SUPABASE_SERVICE_ROLE_KEY="<source-service-role-key>"
node scripts/backup_storage.mjs --mode=backup --dir=./backups/storage
```
*(Optional: add `--business-id=<uuid>` to back up a single business.)* Writes all files and SHA-256 digests into `./backups/storage/storage_manifest.json`.

### Verify Archive Offline Against a JSON Backup Bundle
```bash
unset SUPABASE_SERVICE_ROLE_KEY
node scripts/backup_storage.mjs --mode=verify --dir=./backups/storage --bundle=./backups/openbiz-backup.json
```

### Restore Private Buckets & Verify Every DB Asset Reference
```bash
export SUPABASE_URL="https://<target-project-ref>.supabase.co"
export SUPABASE_SERVICE_ROLE_KEY="<target-service-role-key>"
node scripts/backup_storage.mjs --mode=restore --dir=./backups/storage --bundle=./backups/openbiz-backup.json
```
After uploading, the script re-checks every entry in the JSON backup's `storageManifest` against target Supabase Storage and fails loudly if any referenced logo, letterhead, stamp, signature, PDF, or receipt is missing.

---

## 6. Authentication Users, Memberships & Employee Recovery

**`pg_dump --schema=public` (preserving table/function ACLs) does NOT back up Supabase Auth user accounts (`auth.users`, `auth.identities`, passwords, MFA factors, or active sessions).**

- **Never** export passwords, password hashes, access tokens, refresh tokens, or service-role keys into ordinary business JSON backups (OpenBiz backup validation actively rejects bundles containing any of those fields).
- **What IS preserved in OpenBiz backups**:
  - `business_memberships` (`user_id`, `role_key`, `status`, business link)
  - `role_permissions` (per-role permission matrix)
  - `business_invitations` (pending/accepted/revoked email invitations)
  - `audit_logs` (actor IDs and historical actions)
- **How to recover Auth accounts on a clean Supabase project**:
  1. **Preferred (platform-level)**: Use Supabase's native project backups / PITR if available on your plan to preserve `auth.users` UUIDs intact.
  2. **Clean-project manual re-provisioning**:
     - Create/invite each employee user in Supabase Auth (or let users register with their original email addresses).
     - **Important**: On a fresh project, newly created Auth users receive **new UUIDs**. Map each old `business_memberships.user_id` to the user's new `auth.users.id` (verified by owner email matching) inside a controlled administrative SQL transaction before granting access.
     - Re-send any pending invitations from **Settings → Team & Permissions**.
     - Owners/Admins should confirm the `employee_rbac` module state and review the role permission matrix immediately after access restoration.

---

## 7. Verifying Restored Record Counts & Relationships

1. Compare the table counts printed by `scripts/restore_verify.sh` against your latest pre-disaster JSON backup manifest (`verification.recordCounts` and `metadata.childRecordCounts`).
2. Confirm `invoices`, `quotations`, `purchase_bills`, `payments`, `payment_refunds`, `credit_notes`, `expenses`, `daily_expense_registers`, `projects`, `project_milestones`, `project_milestone_invoices`, `document_tax_lines`, and `document_versions` match expected totals.
3. Confirm `v_invoice_balances`, `v_purchase_bill_balances`, and `v_project_profitability` return consistent derived totals (no orphaned allocations or missing parents).
4. Verify every `document_assets` row (logo, letterhead, e-stamp, signature) resolves in `business-assets` using `scripts/backup_storage.mjs --mode=verify --bundle=<backup.json>`.

---

## 8. Post-Recovery Login & Access Permission Testing

1. Verify `GET /api/health` returns `{"ok":true,"service":"openbiz-manager","stage":6,"supabaseConfigured":true}`.
2. Sign in as the **Owner** account and verify:
   - Dashboard KPIs, Receivables, Payables, Expenses (including Daily Registers), and Projects match pre-backup figures.
   - Branding assets (logo, letterhead, signature, e-stamp) render in Print Preview and server-generated A4 PDF download.
   - Existing issued invoices keep immutable snapshots and payment summaries.
   - Export a fresh **Business Backup (JSON)** from **Settings → Audit Log & Backup** and verify it passes integrity validation.
3. Sign in as a **restricted employee role** (e.g., Viewer or Salesperson) and verify:
   - Unauthorized modules/writes are blocked by both UI and PostgreSQL RLS.
   - Cross-business data remains completely isolated.
   - Audit log viewer respects `audit.read` permission.

---

## 9. Demo-Mode Backup & Restore

Demo Mode stores all workspaces locally in browser IndexedDB (`openbiz_demo_db`).

- **Backup**: Open **Settings → Audit Log & Backup → Export Business Backup (JSON)**. OpenBiz validates metadata, counts, unique IDs, foreign keys, storage manifest, and SHA-256 before downloading.
- **Verify**: Click **Verify Backup JSON** and select the file. Validation checks checksum, metadata, all required datasets, bidirectional record counts, unique IDs, tenant isolation, foreign keys, secret-leak guard, and storage manifest completeness.
- **Restore**: Click **Restore Demo Backup** (Demo mode only), review the confirmation dialog (business ID, timestamp, SHA-256, and any storage warnings), and confirm.
  - Restores **only** that business ID in IndexedDB — other Demo businesses remain untouched.
  - Refuses tampered files, broken foreign keys, missing datasets, or Live-mode backups.
  - Appends a `restore_business_backup` audit log entry.
  - Exports and restores the 8 extended Phase 1–3 datasets (`customerOrderAdjustments`, `warehouses`, `inventoryMovements`, `stockDispatches`, `vendorReturns`, `cashBankAccounts`, `cashBankMovements`, `bankReconciliations`) via `PHASE1_EXTENDED_BACKUP_DATASETS` while remaining backward compatible with legacy `openbiz-backup-v1` bundles (`ALL_V1_BACKUP_DATASETS` unchanged for existing Live 52-table export compatibility; missing optional arrays hydrate cleanly to `[]`).
  - **Live Mode Note**: `server.ts` invokes `exportLiveBusinessBackup(..., { includeExtendedTables: true })`, exporting all **63 business-owned tables** (`52` core `001`–`018` tables + `11` extended tables from `019`/`020` and `20261226000400`: `cash_bank_accounts`, `cash_bank_movements`, `cash_bank_source_links`, `cash_bank_reconciliations`, `cash_bank_reconciliation_items`, `warehouses`, `inventory_movements`, `customer_order_adjustments`, `vendor_return_cases`, `stock_dispatches`, `stock_dispatch_items`). Still use `scripts/backup_db.sh` (`pg_dump --schema=public`) as the authoritative single-snapshot Live database backup covering all **64 public tables**.

---

## 10. Live-Mode Backup & Restore Summary

- **Automated / Scheduled (Recommended)**:
  - Daily `scripts/backup_db.sh` (`pg_dump --schema=public` + `.sha256`).
  - Daily `scripts/backup_storage.mjs --mode=backup` (private buckets + SHA-256 manifest).
  - Encrypt dumps and storage archives at rest in off-site storage. Never commit backups into Git.
- **Self-Service Per-Business Snapshot**:
  - **Settings → Audit Log & Backup → Export Business Backup (JSON)** (Owner/Admin JWT + RLS, zero service-role key).
  - Browser-based restore is intentionally **disabled** in Live mode to prevent unsafe partial overwrites. Use `scripts/restore_verify.sh` + `pg_restore` + `scripts/backup_storage.mjs --mode=restore`.

---

## 11. What Cannot Be Recovered Automatically

- **Supabase Auth credentials & sessions**: passwords, password hashes, MFA enrollments, OAuth tokens, active refresh tokens.
- **Active environment secrets**: `.env` values (`SUPABASE_DB_URL`, `SUPABASE_SERVICE_ROLE_KEY`, anon keys).
- **Binary files omitted from JSON backups**: JSON exports store only `storageManifest` references for `business-assets`, `document-pdfs`, and `expense-receipts`. Without a matching Storage backup, database references remain orphaned.
- **Changes made after the last backup timestamp** on projects without PITR.
- **Live `document_versions` history inside Demo backups**: Demo mode does not persist a separate `document_versions` table (`documentVersions` exports as `[]` in Demo mode, while Live exports all rows from `public.document_versions`).
- **Project attachments (`project_documents`)**: metadata is backed up, but migrations `001`–`018` do not yet define a dedicated Storage bucket for project file binaries.

---

## 12. Periodic Recovery Drill Checklist

Run quarterly (or before any major release):
1. Take a fresh DB dump (`scripts/backup_db.sh`), private Storage archive (`scripts/backup_storage.mjs --mode=backup`), and one in-app JSON backup.
2. Verify offline checksums (`sha256sum -c` and `scripts/backup_storage.mjs --mode=verify --bundle=...`).
3. Spin up an **isolated** staging PostgreSQL / Supabase instance matching production (`001`–`018`, `20261223130829`, `20261223142616`, `019`, `020`, and the already-applied `20261224105322` security state). Then apply `20261226000400`, `20261227000100`, `20261227000200`, `20261227000300`, and `20261227000400` in order. Do **not** apply archived `20261226000100`–`20261226000300` or the archived original non-conditional `20261224105322` SQL.
4. Run `scripts/restore_verify.sh` against the isolated DB and confirm all **64 business-scope public tables** (`businesses` + 63 business-owned tables; global `currencies` is separate), `rowsecurity`, `relforcerowsecurity`, the `ensure_rls` event trigger, the corrected `businesses_select` policy, row counts, and orphan FK checks pass.
5. Restore private Storage into the staging project and re-verify every DB asset reference.
6. Provision a test Owner user and one restricted role user, map memberships, sign in, and confirm invoices, payments, daily expenses, projects/milestones, branding assets, PDFs, and RBAC restrictions work properly.
7. Record the drill date, dump checksum, restored row counts, recovery duration, and issues found — then tear down the temporary staging database.
