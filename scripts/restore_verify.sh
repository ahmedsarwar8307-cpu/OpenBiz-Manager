#!/usr/bin/env bash
set -euo pipefail

# OpenBiz Manager - Clean-Instance Restore Verification Script (53 core incl. businesses + 11 extended tables; 019/020 + 00400)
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

echo "Temporarily disabling the known ensure_rls event trigger before --clean restore..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $block$
DECLARE
  existing_function OID;
BEGIN
  SELECT evtfoid INTO existing_function
  FROM pg_catalog.pg_event_trigger
  WHERE evtname = 'ensure_rls';

  IF FOUND THEN
    IF existing_function <> ('public.rls_auto_enable()'::REGPROCEDURE)::OID THEN
      RAISE EXCEPTION 'Refusing to drop unexpected ensure_rls event trigger function.';
    END IF;
    EXECUTE 'DROP EVENT TRIGGER ensure_rls';
  END IF;
END $block$;
SQL

echo "Temporarily removing tenant Storage policies before public-schema restore..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DROP POLICY IF EXISTS tenant_storage_select ON storage.objects;
DROP POLICY IF EXISTS tenant_storage_insert ON storage.objects;
DROP POLICY IF EXISTS tenant_storage_update ON storage.objects;
DROP POLICY IF EXISTS tenant_storage_delete ON storage.objects;
SQL

echo "Building restore TOC while preserving the existing public schema and pg_trgm extension..."
TOC_LIST="$(mktemp)"
FILTERED_TOC_LIST="$(mktemp)"
pg_restore --list "$DUMP_FILE" > "$TOC_LIST"
awk '!/ SCHEMA - public / && !/ EXTENSION - pg_trgm / && !/ COMMENT - EXTENSION pg_trgm / && !/ DEFAULT ACL / && !/ DEFAULT PRIVILEGES /' "$TOC_LIST" > "$FILTERED_TOC_LIST"
if grep -q 'DEFAULT PRIVILEGES' "$FILTERED_TOC_LIST"; then
  echo "Default ACL entries remain in the restore TOC; refusing unsafe restore." >&2
  exit 1
fi

echo "Temporarily removing migration-created views that depend on tables replaced by pg_restore..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DROP VIEW IF EXISTS public.v_sales_cogs_summary;
DROP VIEW IF EXISTS public.v_warehouse_stock_balances;
DROP VIEW IF EXISTS public.v_cash_bank_account_balances;
SQL

echo "Temporarily detaching the migration-created stock-dispatch FK that references the warehouse composite key..."
# The disposable target has the additive stock-dispatch schema from local migrations.
# The production snapshot may predate that schema. pg_restore --clean must replace
# warehouses_business_id_id_key; detach only this known local FK (never CASCADE),
# then recreate it after the snapshot has restored the canonical warehouse key.
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $block$
BEGIN
  IF to_regclass('public.stock_dispatches') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatches'::regclass
         AND conname = 'stock_dispatches_business_id_warehouse_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatches
      DROP CONSTRAINT stock_dispatches_business_id_warehouse_id_fkey;
  END IF;
  -- The production snapshot may predate stock-dispatch tables. The local
  -- migration-created product FK also blocks replacement of products' unique
  -- business/id key during pg_restore --clean. Detach only that known FK.
  IF to_regclass('public.stock_dispatch_items') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatch_items'::regclass
         AND conname = 'stock_dispatch_items_business_id_product_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatch_items
      DROP CONSTRAINT stock_dispatch_items_business_id_product_id_fkey;
  END IF;
  -- The stock-dispatch invoice FK also depends on the invoices composite key
  -- that the older production snapshot replaces during the clean restore.
  IF to_regclass('public.stock_dispatches') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatches'::regclass
         AND conname = 'stock_dispatches_business_id_invoice_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatches
      DROP CONSTRAINT stock_dispatches_business_id_invoice_id_fkey;
  END IF;
  -- Stock-dispatch items also reference the invoice_items composite key.
  IF to_regclass('public.stock_dispatch_items') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatch_items'::regclass
         AND conname = 'stock_dispatch_items_business_id_invoice_item_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatch_items
      DROP CONSTRAINT stock_dispatch_items_business_id_invoice_item_id_fkey;
  END IF;
  -- A fifth dependency found in the latest production-shaped rehearsal:
  -- local-only stock dispatch items reference inventory_movements' composite key.
  IF to_regclass('public.stock_dispatch_items') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatch_items'::regclass
         AND conname = 'stock_dispatch_items_business_id_inventory_movement_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatch_items
      DROP CONSTRAINT stock_dispatch_items_business_id_inventory_movement_id_fkey;
  END IF;
  -- Local-only stock-dispatch tables also reference the businesses primary key.
  -- Detach these two known FKs so pg_restore can replace businesses_pkey safely.
  IF to_regclass('public.stock_dispatches') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatches'::regclass
         AND conname = 'stock_dispatches_business_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatches
      DROP CONSTRAINT stock_dispatches_business_id_fkey;
  END IF;
  IF to_regclass('public.stock_dispatch_items') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatch_items'::regclass
         AND conname = 'stock_dispatch_items_business_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatch_items
      DROP CONSTRAINT stock_dispatch_items_business_id_fkey;
  END IF;
  -- The compatibility migration adds a customer-adjustment FK to the credit-note
  -- composite key. Detach only this known FK so pg_restore can replace that key.
  IF to_regclass('public.customer_order_adjustments') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.customer_order_adjustments'::regclass
         AND conname = 'fk_customer_order_adjustments_credit_note'
     ) THEN
    ALTER TABLE public.customer_order_adjustments
      DROP CONSTRAINT fk_customer_order_adjustments_credit_note;
  END IF;
END $block$;
SQL

echo "Restoring dump into target verification database without dropping public or pg_trgm..."
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --exit-on-error \
  --use-list="$FILTERED_TOC_LIST" \
  --dbname="$RESTORE_DB_URL" \
  "$DUMP_FILE"
rm -f "$TOC_LIST" "$FILTERED_TOC_LIST"

echo "Reinstating the stock-dispatch warehouse FK against the restored composite key..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $block$
BEGIN
  IF to_regclass('public.stock_dispatches') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatches'::regclass
         AND conname = 'stock_dispatches_business_id_warehouse_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatches
      ADD CONSTRAINT stock_dispatches_business_id_warehouse_id_fkey
      FOREIGN KEY (business_id, warehouse_id)
      REFERENCES public.warehouses(business_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF to_regclass('public.stock_dispatch_items') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatch_items'::regclass
         AND conname = 'stock_dispatch_items_business_id_product_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatch_items
      ADD CONSTRAINT stock_dispatch_items_business_id_product_id_fkey
      FOREIGN KEY (business_id, product_id)
      REFERENCES public.products(business_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF to_regclass('public.stock_dispatches') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatches'::regclass
         AND conname = 'stock_dispatches_business_id_invoice_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatches
      ADD CONSTRAINT stock_dispatches_business_id_invoice_id_fkey
      FOREIGN KEY (business_id, invoice_id)
      REFERENCES public.invoices(business_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF to_regclass('public.stock_dispatch_items') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatch_items'::regclass
         AND conname = 'stock_dispatch_items_business_id_invoice_item_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatch_items
      ADD CONSTRAINT stock_dispatch_items_business_id_invoice_item_id_fkey
      FOREIGN KEY (business_id, invoice_item_id)
      REFERENCES public.invoice_items(business_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF to_regclass('public.stock_dispatch_items') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatch_items'::regclass
         AND conname = 'stock_dispatch_items_business_id_inventory_movement_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatch_items
      ADD CONSTRAINT stock_dispatch_items_business_id_inventory_movement_id_fkey
      FOREIGN KEY (business_id, inventory_movement_id)
      REFERENCES public.inventory_movements(business_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF to_regclass('public.customer_order_adjustments') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.customer_order_adjustments'::regclass
         AND conname = 'fk_customer_order_adjustments_credit_note'
     ) THEN
    ALTER TABLE public.customer_order_adjustments
      ADD CONSTRAINT fk_customer_order_adjustments_credit_note
      FOREIGN KEY (business_id, credit_note_id)
      REFERENCES public.credit_notes(business_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF to_regclass('public.stock_dispatches') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatches'::regclass
         AND conname = 'stock_dispatches_business_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatches
      ADD CONSTRAINT stock_dispatches_business_id_fkey
      FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;
  END IF;
  IF to_regclass('public.stock_dispatch_items') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.stock_dispatch_items'::regclass
         AND conname = 'stock_dispatch_items_business_id_fkey'
     ) THEN
    ALTER TABLE public.stock_dispatch_items
      ADD CONSTRAINT stock_dispatch_items_business_id_fkey
      FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;
  END IF;
END $block$;
SQL

echo "Restoring authenticated core-table grants..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -f "$(dirname "$0")/../supabase/migrations/20261223142616_grant_authenticated_table_access.sql"

echo "Applying the forward-only 019/020 production compatibility bridge..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -f "$(dirname "$0")/../supabase/migrations/20261226000400_prod_019_020_compatibility_and_remediation.sql"

echo "Applying stock-dispatch invoice-line and concurrency safeguards..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -f "$(dirname "$0")/../supabase/migrations/20261227000500_validate_stock_dispatch_invoice_lines.sql"

echo "Recreating/verifying the RLS auto-enable event trigger..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -f "$(dirname "$0")/../supabase/migrations/20261227000100_restore_rls_auto_enable_event_trigger.sql"
echo "Reapplying the corrected business tenant SELECT policy..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -f "$(dirname "$0")/../supabase/migrations/20261227000200_fix_businesses_select_policy.sql"
echo "Recreating tenant-isolated Storage policies..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -f "$(dirname "$0")/../supabase/migrations/20261227000300_restore_tenant_storage_policies.sql"

echo "Optimizing RLS auth initplans..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 -f "$(dirname "$0")/../supabase/migrations/20261227000400_optimize_rls_auth_initplans.sql"

echo "Checking core 53 tables (001–018) and extended 11 tables (019/020 + 20261226000400) with RLS & FORCE RLS..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
  core_tables TEXT[] := ARRAY[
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
  extended_tables TEXT[] := ARRAY[
    'cash_bank_accounts',
    'cash_bank_movements',
    'cash_bank_reconciliation_items',
    'cash_bank_reconciliations',
    'cash_bank_source_links',
    'customer_order_adjustments',
    'inventory_movements',
    'stock_dispatch_items',
    'stock_dispatches',
    'vendor_return_cases',
    'warehouses'
  ];
  tbl TEXT;
  rls_enabled BOOLEAN;
  rls_forced BOOLEAN;
  missing TEXT[] := ARRAY[]::TEXT[];
  rls_off TEXT[] := ARRAY[]::TEXT[];
  force_off TEXT[] := ARRAY[]::TEXT[];
  ext_missing TEXT[] := ARRAY[]::TEXT[];
BEGIN
  FOREACH tbl IN ARRAY core_tables LOOP
    SELECT t.rowsecurity, c.relforcerowsecurity INTO rls_enabled, rls_forced
    FROM pg_tables t
    JOIN pg_class c ON c.relname = t.tablename
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = t.schemaname
    WHERE t.schemaname = 'public' AND t.tablename = tbl;

    IF NOT FOUND THEN
      missing := array_append(missing, tbl);
    ELSIF NOT rls_enabled THEN
      rls_off := array_append(rls_off, tbl);
    ELSIF NOT rls_forced THEN
      force_off := array_append(force_off, tbl);
    END IF;
  END LOOP;

  FOREACH tbl IN ARRAY extended_tables LOOP
    SELECT t.rowsecurity, c.relforcerowsecurity INTO rls_enabled, rls_forced
    FROM pg_tables t
    JOIN pg_class c ON c.relname = t.tablename
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = t.schemaname
    WHERE t.schemaname = 'public' AND t.tablename = tbl;

    IF NOT FOUND THEN
      ext_missing := array_append(ext_missing, tbl);
    ELSIF NOT rls_enabled THEN
      rls_off := array_append(rls_off, tbl);
    ELSIF NOT rls_forced THEN
      force_off := array_append(force_off, tbl);
    END IF;
  END LOOP;

  IF array_length(missing, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'Missing core restored table(s): %', array_to_string(missing, ', ');
  END IF;
  IF array_length(ext_missing, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'Missing extended 019/020/20261226000400 table(s): %', array_to_string(ext_missing, ', ');
  END IF;
  IF array_length(rls_off, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'Tables with Row Level Security DISABLED: %', array_to_string(rls_off, ', ');
  END IF;
  IF array_length(force_off, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'Tables with FORCE ROW LEVEL SECURITY DISABLED: %', array_to_string(force_off, ', ');
  END IF;
  RAISE NOTICE 'Verified all % core + % extended public tables exist with RLS + FORCE RLS enabled.',
    array_length(core_tables, 1), array_length(extended_tables, 1);
END $$;
SQL

echo "Checking key record counts across migrations 001–018, 019/020, and 20261226000400..."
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
  UNION ALL SELECT 'cash_bank_accounts', count(*) FROM public.cash_bank_accounts
  UNION ALL SELECT 'cash_bank_movements', count(*) FROM public.cash_bank_movements
  UNION ALL SELECT 'cash_bank_source_links', count(*) FROM public.cash_bank_source_links
  UNION ALL SELECT 'cash_bank_reconciliations', count(*) FROM public.cash_bank_reconciliations
  UNION ALL SELECT 'cash_bank_reconciliation_items', count(*) FROM public.cash_bank_reconciliation_items
  UNION ALL SELECT 'warehouses', count(*) FROM public.warehouses
  UNION ALL SELECT 'inventory_movements', count(*) FROM public.inventory_movements
  UNION ALL SELECT 'customer_order_adjustments', count(*) FROM public.customer_order_adjustments
  UNION ALL SELECT 'vendor_return_cases', count(*) FROM public.vendor_return_cases
  UNION ALL SELECT 'stock_dispatches', count(*) FROM public.stock_dispatches
  UNION ALL SELECT 'stock_dispatch_items', count(*) FROM public.stock_dispatch_items
  UNION ALL SELECT 'audit_logs', count(*) FROM public.audit_logs
  ORDER BY table_name;
"

echo "Checking for orphaned relationships across core and 019/020/20261226000400 tables..."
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

  SELECT count(*) INTO cnt FROM public.cash_bank_movements m
    LEFT JOIN public.cash_bank_accounts a ON a.business_id = m.business_id AND a.id = m.account_id
    WHERE a.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % cash_bank_movements referencing missing cash_bank_accounts.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.cash_bank_source_links l
    LEFT JOIN public.cash_bank_accounts a ON a.business_id = l.business_id AND a.id = l.account_id
    LEFT JOIN public.cash_bank_movements m ON m.business_id = l.business_id AND m.id = l.movement_id
    WHERE a.id IS NULL OR m.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % cash_bank_source_links with broken account/movement refs.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.cash_bank_reconciliation_items ri
    LEFT JOIN public.cash_bank_reconciliations r ON r.business_id = ri.business_id AND r.id = ri.reconciliation_id
    LEFT JOIN public.cash_bank_movements m ON m.business_id = ri.business_id AND m.id = ri.movement_id
    WHERE r.id IS NULL OR m.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % cash_bank_reconciliation_items with broken refs.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.inventory_movements im
    LEFT JOIN public.warehouses w ON w.business_id = im.business_id AND w.id = im.warehouse_id
    LEFT JOIN public.products p ON p.business_id = im.business_id AND p.id = im.product_id
    WHERE w.id IS NULL OR p.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % inventory_movements with broken warehouse/product refs.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.customer_order_adjustments coa
    LEFT JOIN public.invoices i ON i.business_id = coa.business_id AND i.id = coa.invoice_id
    WHERE i.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % customer_order_adjustments referencing missing invoices.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.vendor_return_cases vrc
    LEFT JOIN public.warehouses w ON w.business_id = vrc.business_id AND w.id = vrc.warehouse_id
    LEFT JOIN public.inventory_movements im ON im.business_id = vrc.business_id AND im.id = vrc.inventory_movement_id
    WHERE (vrc.warehouse_id IS NOT NULL AND w.id IS NULL)
       OR (vrc.inventory_movement_id IS NOT NULL AND im.id IS NULL);
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % vendor_return_cases with broken warehouse/movement refs.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.stock_dispatches sd
    LEFT JOIN public.invoices i ON i.business_id = sd.business_id AND i.id = sd.invoice_id
    LEFT JOIN public.warehouses w ON w.business_id = sd.business_id AND w.id = sd.warehouse_id
    WHERE i.id IS NULL OR w.id IS NULL;
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % stock_dispatches with broken invoice/warehouse refs.', cnt; END IF;

  SELECT count(*) INTO cnt FROM public.stock_dispatch_items sdi
    LEFT JOIN public.stock_dispatches sd ON sd.business_id = sdi.business_id AND sd.id = sdi.dispatch_id
    LEFT JOIN public.invoice_items ii ON ii.business_id = sdi.business_id AND ii.id = sdi.invoice_item_id
    LEFT JOIN public.products p ON p.business_id = sdi.business_id AND p.id = sdi.product_id
    LEFT JOIN public.inventory_movements im ON im.business_id = sdi.business_id AND im.id = sdi.inventory_movement_id
    WHERE sd.id IS NULL OR ii.id IS NULL OR p.id IS NULL OR (sdi.inventory_movement_id IS NOT NULL AND im.id IS NULL);
  IF cnt > 0 THEN RAISE EXCEPTION 'Found % stock_dispatch_items with broken refs.', cnt; END IF;

  RAISE NOTICE 'Orphan relationship checks passed cleanly.';
END $$;
SQL

echo "Verifying RLS event trigger and API-role function restrictions..."
psql "$RESTORE_DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $block$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pg_trgm' AND n.nspname='public'
  ) THEN
    RAISE EXCEPTION 'The pg_trgm extension in public was not preserved during restore.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_event_trigger
    WHERE evtname = 'ensure_rls'
      AND evtfoid = 'public.rls_auto_enable()'::REGPROCEDURE
      AND evtevent = 'ddl_command_end'
      AND evtenabled = 'O'
      AND evttags = ARRAY['CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO']::TEXT[]
  ) THEN
    RAISE EXCEPTION 'ensure_rls event trigger is missing, disabled, or mismatched.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = 'public.rls_auto_enable()'::REGPROCEDURE
      AND prosecdef
      AND proconfig @> ARRAY['search_path=pg_catalog']::TEXT[]
  ) THEN
    RAISE EXCEPTION 'rls_auto_enable must be SECURITY DEFINER with search_path=pg_catalog.';
  END IF;

  IF has_function_privilege('anon', 'public.rls_auto_enable()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rls_auto_enable()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.rls_auto_enable()', 'EXECUTE') THEN
    RAISE EXCEPTION 'rls_auto_enable is executable by an API role.';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r'
        AND has_table_privilege('authenticated',c.oid,'INSERT')) <> 53 THEN
    RAISE EXCEPTION 'Expected authenticated CRUD grants on exactly 53 core tables.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('cash_bank_accounts'), ('cash_bank_movements'), ('cash_bank_source_links'),
      ('cash_bank_reconciliations'), ('cash_bank_reconciliation_items'),
      ('warehouses'), ('inventory_movements'), ('vendor_return_cases'),
      ('customer_order_adjustments'), ('stock_dispatches'), ('stock_dispatch_items')
    ) AS extended(table_name)
    WHERE has_table_privilege('authenticated', format('public.%I', table_name), 'INSERT')
       OR has_table_privilege('authenticated', format('public.%I', table_name), 'UPDATE')
       OR has_table_privilege('authenticated', format('public.%I', table_name), 'DELETE')
  ) THEN
    RAISE EXCEPTION 'Extended ledger/inventory tables must remain RPC-write-only.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname='public' AND tablename='businesses'
      AND policyname='businesses_select'
      AND position('auth_has_business_access(id)' IN qual) > 0
      AND position('created_by' IN qual) = 0
  ) THEN
    RAISE EXCEPTION 'businesses_select policy is missing the corrected outer-row correlation.';
  END IF;

  IF (SELECT count(*) FROM pg_catalog.pg_policies
      WHERE schemaname='storage' AND tablename='objects'
        AND policyname IN ('tenant_storage_select','tenant_storage_insert','tenant_storage_update','tenant_storage_delete')) <> 4 THEN
    RAISE EXCEPTION 'Expected all four tenant Storage policies after restore.';
  END IF;

  IF (SELECT count(*) FROM storage.buckets
      WHERE id IN ('business-assets','document-pdfs','expense-receipts')) <> 3 THEN
    RAISE EXCEPTION 'Expected all three private Storage buckets after restore.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname='public' AND tablename='businesses'
      AND policyname='businesses_insert'
      AND position('SELECT auth.uid()' IN with_check) > 0
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname='public' AND tablename='business_invitations'
      AND policyname='business_invitations_select'
      AND position('SELECT auth.jwt()' IN qual) > 0
  ) THEN
    RAISE EXCEPTION 'RLS auth helper calls are not initplan-optimized after restore.';
  END IF;
END $block$;
SQL

echo "Restore verification completed successfully."
echo "Reminder: verify private Storage objects with scripts/backup_storage.mjs --mode=verify"
echo "Reminder: verify Auth users & login permissions separately (see BACKUP_AND_RECOVERY.md Sections 5–8)."
