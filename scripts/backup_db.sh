#!/usr/bin/env bash
set -euo pipefail

# OpenBiz Manager - Logical PostgreSQL Backup Script
# Usage:
#   export SUPABASE_DB_URL="postgresql://..."
#   ./scripts/backup_db.sh [output_directory]
#
# IMPORTANT:
#   pg_dump --schema=public captures the full public schema in one consistent PostgreSQL MVCC
#   snapshot: 52 core business tables (001–018), 9 tables from production 019/020,
#   2 additive tables from 00400, root public.businesses, global reference tables,
#   views, functions, triggers, and RLS policies (64 business-scope tables plus currencies).
#   It does NOT include:
#     - Supabase Auth user accounts (auth.users, identities, passwords, sessions)
#     - Private Supabase Storage object binaries (use scripts/backup_storage.mjs)

if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "Error: SUPABASE_DB_URL environment variable is not set." >&2
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "Error: pg_dump is not installed or not in PATH." >&2
  exit 1
fi

if ! command -v pg_restore >/dev/null 2>&1; then
  echo "Error: pg_restore is not installed or not in PATH (needed to verify archive readability)." >&2
  exit 1
fi

OUT_DIR="${1:-./backups}"
mkdir -p "$OUT_DIR"

TIMESTAMP="$(date -u +%Y%m%d_%H%M%S)"
DUMP_FILE="${OUT_DIR}/openbiz_${TIMESTAMP}.dump"

echo "Starting consistent logical backup of public schema -> ${DUMP_FILE}"
pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --schema=public \
  --file="$DUMP_FILE" \
  "$SUPABASE_DB_URL"

if [[ ! -s "$DUMP_FILE" ]]; then
  echo "Error: Generated dump file is missing or empty: ${DUMP_FILE}" >&2
  rm -f "$DUMP_FILE"
  exit 1
fi

echo "Verifying archive catalog readability with pg_restore --list..."
if ! pg_restore --list "$DUMP_FILE" >/dev/null; then
  echo "Error: Dump archive failed pg_restore --list integrity check: ${DUMP_FILE}" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$DUMP_FILE" > "${DUMP_FILE}.sha256"
  echo "Checksum written -> ${DUMP_FILE}.sha256"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$DUMP_FILE" > "${DUMP_FILE}.sha256"
  echo "Checksum written -> ${DUMP_FILE}.sha256"
else
  echo "Error: Neither sha256sum nor shasum is available to write a required backup checksum." >&2
  exit 1
fi

echo "Database backup completed and archive-checked: ${DUMP_FILE}"
echo "Reminder: back up private Storage buckets separately with scripts/backup_storage.mjs"
echo "Reminder: auth.users is NOT included in --schema=public dumps; see BACKUP_AND_RECOVERY.md Section 5."
