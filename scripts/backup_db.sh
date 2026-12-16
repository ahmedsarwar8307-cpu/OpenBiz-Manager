#!/usr/bin/env bash
set -euo pipefail

# OpenBiz Manager - Logical PostgreSQL Backup Script
# Usage:
#   export SUPABASE_DB_URL="postgresql://..."
#   ./scripts/backup_db.sh [output_directory]

if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "Error: SUPABASE_DB_URL environment variable is not set." >&2
  exit 1
fi

OUT_DIR="${1:-./backups}"
mkdir -p "$OUT_DIR"

TIMESTAMP="$(date -u +%Y%m%d_%H%M%S)"
DUMP_FILE="${OUT_DIR}/openbiz_${TIMESTAMP}.dump"

echo "Starting logical backup of public schema -> ${DUMP_FILE}"
pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --schema=public \
  --file="$DUMP_FILE" \
  "$SUPABASE_DB_URL"

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$DUMP_FILE" > "${DUMP_FILE}.sha256"
  echo "Checksum written -> ${DUMP_FILE}.sha256"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$DUMP_FILE" > "${DUMP_FILE}.sha256"
  echo "Checksum written -> ${DUMP_FILE}.sha256"
fi

echo "Backup completed successfully: ${DUMP_FILE}"
