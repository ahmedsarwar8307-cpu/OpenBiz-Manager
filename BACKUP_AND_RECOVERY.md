# Backup and Recovery Runbook

## Overview

OpenBiz Manager protects your accounting and operational records through two complementary backup layers:

1. **In-App Business JSON Backup + SHA-256 Checksum Verification** (self-service per business from **Settings → Audit Log & Backup**)
2. **Logical PostgreSQL `pg_dump` / `pg_restore` + Storage Mirroring** (full database & private file recovery for administrators)

> **Important Supabase Free-Tier Caveat**
> Supabase Free Tier projects do **not** include automated daily snapshots or Point-in-Time Recovery (PITR). If you run OpenBiz Manager on a free-tier project, **scheduled logical database backups (`pg_dump`) and private Storage bucket backups are your responsibility**.

---

## 1. Manual Business JSON Backup (In-App)

Authorized `owner` and `admin` users can export a single business snapshot as a verified JSON bundle (`openbiz-backup-v1`) directly from **Settings → Audit Log & Backup → Backup & Integrity Verification**:

- **Live Mode**: Calls `GET /api/businesses/:businessId/backup-export` with the signed-in user's Bearer JWT (enforcing PostgreSQL RLS — never `SUPABASE_SERVICE_ROLE_KEY`).
- **Demo Mode**: Exports the selected Demo business cleanly from IndexedDB (`openbiz_demo_db`) without mixing other businesses.
- **Checksum Verification**: Every bundle computes a canonical **SHA-256** digest (`checksumSha256`) over its metadata, record counts, storage manifest, and business data payload. Use **Verify Backup File Checksum** in the UI to detect truncation or tampering before archiving or restoring data.

*Note*: The JSON bundle records a `storageManifest` listing paths in private buckets (`business-assets`, `document-pdfs`, `expense-receipts`), while binary files themselves must be backed up separately via Storage download/sync.

---

## 2. Automated Logical PostgreSQL Backup (`pg_dump`)

Use `scripts/backup_db.sh` (or run `pg_dump` directly) against your Supabase PostgreSQL connection string (`SUPABASE_DB_URL`):

```bash
export SUPABASE_DB_URL="postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require"
./scripts/backup_db.sh ./backups
```

This creates a compressed custom-format dump (`openbiz_<timestamp>.dump`) plus a `.sha256` checksum file using:

```bash
pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --schema=public \
  --file="$OUT_FILE" \
  "$SUPABASE_DB_URL"
```

### Recommended Cadence & Storage
- **Daily** `pg_dump` for active businesses; **weekly** minimum for low-volume instances.
- Store `.dump` and `.sha256` files in encrypted off-site storage (never commit dumps into Git).

---

## 3. Private Storage Bucket Backup

Back up objects inside these three private buckets (`supabase/migrations/004_stage1_rls_and_functions.sql` & `007`/`009`):
1. `business-assets` (logos, letterheads, transparent PNG stamps, signatures)
2. `document-pdfs` (archived server-generated quotation/invoice PDFs)
3. `expense-receipts` (expense supporting receipts)

All objects are stored under `{business_id}/...`. Mirror these buckets with Supabase CLI / S3-compatible sync on the same schedule as `pg_dump`.

---

## 4. Disaster Recovery & Clean-Instance Restore Procedure

Test your backups periodically against a **clean staging/scratch database** using `scripts/restore_verify.sh`:

```bash
export RESTORE_DB_URL="postgresql://postgres:<password>@localhost:5432/openbiz_restore_test"
./scripts/restore_verify.sh ./backups/openbiz_20261215_070000.dump
```

### Manual Step-by-Step Recovery Checklist
1. **Verify Dump Checksum**:
   ```bash
   sha256sum -c openbiz_YYYYMMDD_HHMMSS.dump.sha256
   ```
2. **Prepare Clean Target Database**:
   - Provision a fresh PostgreSQL / Supabase project and apply migrations `001` through `013` (or restore into an empty `public` schema after enabling required extensions from `001_stage1_extensions_and_helpers.sql`).
3. **Restore Data**:
   ```bash
   pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$TARGET_DB_URL" openbiz_YYYYMMDD_HHMMSS.dump
   ```
4. **Verify Schema, RLS & Row Counts**:
   - Confirm `pg_tables` shows `rowsecurity = true` on `businesses`, `quotations`, `invoices`, `payments`, `purchase_bills`, `expenses`, `projects`, `role_permissions`, `business_invitations`, and `audit_logs`.
   - Spot-check business totals (`businesses`, `invoices`, `payments`, `audit_logs`).
5. **Restore Private Storage Objects & Environment Variables**:
   - Re-upload mirrored `{business_id}/...` objects to `business-assets`, `document-pdfs`, and `expense-receipts`.
   - Point `.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) to the recovered project and restart the server.
6. **Post-Restore Application Sanity Check**:
   - Verify `GET /api/health` returns `{"ok":true,"stage":6,...}`.
   - Sign in as the business owner, run **Verify Backup File Checksum** against your latest JSON bundle, and confirm branding previews and PDF exports render cleanly.
