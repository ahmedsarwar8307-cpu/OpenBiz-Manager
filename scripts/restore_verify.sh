#!/usr/bin/env bash
set -euo pipefail

# OpenBiz Manager - Clean-Instance Restore Verification Script
# Usage:
#   export RESTORE_DB_URL="postgresql://postgres:postgres@localhost:5432/openbiz_restore_test"
#   ./scripts/restore_verify.sh ./backups/openbiz_YYYYMMDD_HHMMSS.dump

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <path-to-dump-file>" >&2
  exit 1
fi

DUMP_FILE="$1"
if [[ ! -f "$DUMP_FILE" ]]; then
  echo "Error: Dump file not found: $DUMP_FILE" >&2
  exit 1
fi

if [[ -z "${RESTORE_DB_URL:-}" ]]; then
  echo "Error: RESTORE_DB_URL environment variable is not set." >&2
  exit 1
fi

if [[ -f "${DUMP_FILE}.sha256" ]]; then
  echo "Verifying SHA-256 checksum..."
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "${DUMP_FILE}.sha256"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 -c "${DUMP_FILE}.sha256"
  fi
fi

echo "Restoring dump into target verification database..."
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --dbname="$RESTORE_DB_URL" \
  "$DUMP_FILE"

echo "Running schema, RLS, and record count sanity checks..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -c "
  SELECT tablename, rowsecurity
  FROM pg_tables
  WHERE schemaname = 'public'
    AND tablename IN (
      'businesses', 'business_members', 'role_permissions', 'business_invitations',
      'quotations', 'invoices', 'payments', 'purchase_bills', 'expenses',
      'projects', 'audit_logs'
    )
  ORDER BY tablename;
"

psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -c "
  SELECT
    (SELECT count(*) FROM public.businesses) AS businesses_count,
    (SELECT count(*) FROM public.invoices) AS invoices_count,
    (SELECT count(*) FROM public.payments) AS payments_count,
    (SELECT count(*) FROM public.audit_logs) AS audit_logs_count;
"

echo "Restore verification completed successfully."
