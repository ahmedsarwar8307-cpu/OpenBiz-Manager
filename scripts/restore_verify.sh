#!/usr/bin/env bash
set -euo pipefail

# OpenBiz Manager - Clean-Instance Restore Verification Script (Migrations 001–018)
# Usage:
#   export RESTORE_DB_URL="postgresql://postgres:postgres@localhost:5432/openbiz_restore_test"
#   ./scripts/restore_verify.sh ./backups/openbiz_YYYYMMDD_HHMMSS.dump [--allow-no-checksum]
#
# WARNING: This script passes --clean --if-exists to pg_restore.
# Run ONLY against an isolated staging or scratch verification database, NEVER production!

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <path-to-dump-file> [--allow-no-checksum]" >&2
  exit 1
fi

DUMP_FILE="$1"
ALLOW_NO_CHECKSUM="${2:-}"

if [[ ! -s "$DUMP_FILE" ]]; then
  echo "Error: Dump file not found or empty: $DUMP_FILE" >&2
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
  else
    echo "Error: Neither sha256sum nor shasum is installed to verify checksum." >&2
    exit 1
  fi
elif [[ "$ALLOW_NO_CHECKSUM" != "--allow-no-checksum" ]]; then
  echo "Error: Missing required checksum file ${DUMP_FILE}.sha256 (pass --allow-no-checksum to override)." >&2
  exit 1
fi

echo "Checking archive catalog readability..."
pg_restore --list "$DUMP_FILE" >/dev/null

echo "Restoring dump into target verification database..."
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  --dbname="$RESTORE_DB_URL" \
  "$DUMP_FILE"

echo "Verifying all 52 business-owned tables from migrations 001–018 exist and have RLS enabled..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
  expected_tables TEXT[] := ARRAY[
    'audit_logs',
    'businesses',
    'business_invitations',
    'business_memberships',
    'business_modules',
    'business_settings',
    'credit_notes',
    'custom_fields',
    'daily_expense_registers',
    'document_assets',
    'document_files',
    'document_sequences',
    'document_tax_lines',
    'document_templates',
    'document_versions',
    'expense_categories',
    'expenses',
    'invoice_items',
    'invoice_item_taxes',
    'invoices',
    'notifications',
    'parties',
    'party_addresses',
    'party_roles',
    'payment_allocations',
    'payment_refunds',
    'payments',
    'product_categories',
    'product_default_taxes',
    'products',
    'project_costs',
    'project_documents',
    'project_expenses',
    'project_invoices',
    'project_milestone_invoices',
    'project_milestones',
    'projects',
    'purchase_bill_items',
    'purchase_bill_item_taxes',
    'purchase_bills',
    'quotation_items',
    'quotation_item_taxes',
    'quotations',
    'refund_allocations',
    'role_permissions',
    'salespeople',
    'saved_filters',
    'tax_rates',
    'units',
    'vendor_payment_allocations',
    'vendor_payment_refunds',
    'vendor_payments',
    'vendor_refund_allocations'
  ];
  tbl TEXT;
  rls_enabled BOOLEAN;
  missing TEXT[] := ARRAY[]::TEXT[];
  rls_off TEXT[] := ARRAY[]::TEXT[];
BEGIN
  FOREACH tbl IN ARRAY expected_tables LOOP
    SELECT rowsecurity INTO rls_enabled
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename = tbl;

    IF NOT FOUND THEN
      missing := array_append(missing, tbl);
    ELSIF NOT rls_enabled THEN
      rls_off := array_append(rls_off, tbl);
    END IF;
  END LOOP;

  IF array_length(missing, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'Missing restored table(s): %', array_to_string(missing, ', ');
  END IF;
  IF array_length(rls_off, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'Tables with Row Level Security DISABLED: %', array_to_string(rls_off, ', ');
  END IF;
  RAISE NOTICE 'Verified all % public application tables exist with RLS enabled.', array_length(expected_tables, 1);
END $$;
SQL

echo "Checking key record counts across migrations 001–018..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -c "
  SELECT 'businesses' AS table_name, count(*) FROM public.businesses
  UNION ALL SELECT 'business_memberships', count(*) FROM public.business_memberships
  UNION ALL SELECT 'role_permissions', count(*) FROM public.role_permissions
  UNION ALL SELECT 'business_invitations', count(*) FROM public.business_invitations
  UNION ALL SELECT 'parties', count(*) FROM public.parties
  UNION ALL SELECT 'products', count(*) FROM public.products
  UNION ALL SELECT 'quotations', count(*) FROM public.quotations
  UNION ALL SELECT 'invoices', count(*) FROM public.invoices
  UNION ALL SELECT 'document_tax_lines', count(*) FROM public.document_tax_lines
  UNION ALL SELECT 'document_versions', count(*) FROM public.document_versions
  UNION ALL SELECT 'document_assets', count(*) FROM public.document_assets
  UNION ALL SELECT 'document_files', count(*) FROM public.document_files
  UNION ALL SELECT 'payments', count(*) FROM public.payments
  UNION ALL SELECT 'payment_allocations', count(*) FROM public.payment_allocations
  UNION ALL SELECT 'payment_refunds', count(*) FROM public.payment_refunds
  UNION ALL SELECT 'credit_notes', count(*) FROM public.credit_notes
  UNION ALL SELECT 'purchase_bills', count(*) FROM public.purchase_bills
  UNION ALL SELECT 'vendor_payments', count(*) FROM public.vendor_payments
  UNION ALL SELECT 'expenses', count(*) FROM public.expenses
  UNION ALL SELECT 'daily_expense_registers', count(*) FROM public.daily_expense_registers
  UNION ALL SELECT 'projects', count(*) FROM public.projects
  UNION ALL SELECT 'project_milestones', count(*) FROM public.project_milestones
  UNION ALL SELECT 'project_milestone_invoices', count(*) FROM public.project_milestone_invoices
  UNION ALL SELECT 'project_invoices', count(*) FROM public.project_invoices
  UNION ALL SELECT 'project_expenses', count(*) FROM public.project_expenses
  UNION ALL SELECT 'audit_logs', count(*) FROM public.audit_logs
  ORDER BY table_name;
"

echo "Checking for orphaned relationships..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
  cnt BIGINT;
BEGIN
  SELECT count(*) INTO cnt FROM public.expenses e
    LEFT JOIN public.daily_expense_registers r ON r.business_id = e.business_id AND r.id = e.daily_register_id
    WHERE e.daily_register_id IS NOT NULL AND r.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % expenses referencing missing daily_expense_registers.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.project_milestones m
    LEFT JOIN public.projects p ON p.business_id = m.business_id AND p.id = m.project_id
    WHERE p.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % project_milestones referencing missing projects.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.project_milestone_invoices pmi
    LEFT JOIN public.project_milestones m ON m.business_id = pmi.business_id AND m.id = pmi.milestone_id
    LEFT JOIN public.invoices i ON i.business_id = pmi.business_id AND i.id = pmi.invoice_id
    WHERE m.id IS NULL OR i.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % project_milestone_invoices with broken milestone/invoice refs.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.payment_allocations pa
    LEFT JOIN public.payments p ON p.business_id = pa.business_id AND p.id = pa.payment_id
    LEFT JOIN public.invoices i ON i.business_id = pa.business_id AND i.id = pa.invoice_id
    WHERE p.id IS NULL OR i.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % payment_allocations with broken payment/invoice refs.', cnt; END IF;

  RAISE NOTICE 'Orphan relationship checks passed cleanly.';
END $$;
SQL

echo "Restore verification completed successfully."
echo "Reminder: verify private Storage objects with scripts/backup_storage.mjs --mode=verify"
echo "Reminder: verify Auth users & login permissions separately (see BACKUP_AND_RECOVERY.md Sections 5–8)."
