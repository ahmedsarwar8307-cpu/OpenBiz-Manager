-- PostgreSQL acceptance checks for the canonical 019/020 + 00400 migration chain.
-- Run only in the disposable local Supabase stack created by CI.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(28);

SELECT ok(to_regclass('public.stock_dispatches') IS NOT NULL,
  '00400 creates stock_dispatches');
SELECT ok(to_regclass('public.stock_dispatch_items') IS NOT NULL,
  '00400 creates stock_dispatch_items');
SELECT ok(to_regclass('public.v_warehouse_stock_balances') IS NOT NULL,
  '00400 creates warehouse stock balance view');
SELECT ok(to_regclass('public.v_sales_cogs_summary') IS NOT NULL,
  '00400 creates sales COGS summary view');

SELECT ok(
  COALESCE((SELECT reloptions @> ARRAY['security_invoker=true']::text[]
    FROM pg_class WHERE oid = 'public.v_purchase_bill_balances'::regclass), FALSE),
  'purchase bill balance view executes with invoker security');
SELECT is(
  (SELECT count(*)::integer FROM information_schema.columns
   WHERE table_schema='public' AND table_name='v_purchase_bill_balances'),
  15,
  'purchase bill balance view preserves the 15-column contract');

SELECT ok(
  EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='customer_order_adjustments'
      AND column_name='credit_note_id'),
  'customer adjustments gain credit_note_id without replacing the canonical table');

SELECT ok(
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='rpc_create_stock_dispatch'),
  'stock dispatch creation RPC exists');
SELECT ok(
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='rpc_void_stock_dispatch'),
  'stock dispatch void RPC exists');

SELECT ok(
  position('ii.invoice_id = p_invoice_id' IN pg_get_functiondef(
    'public.rpc_create_stock_dispatch(uuid,uuid,uuid,date,jsonb,text,text)'::regprocedure
  )) > 0,
  'stock dispatch validates that invoice lines belong to the selected invoice');
SELECT ok(
  position('v_item_type <> ''product''' IN pg_get_functiondef(
    'public.rpc_create_stock_dispatch(uuid,uuid,uuid,date,jsonb,text,text)'::regprocedure
  )) > 0
  AND position('v_invoice_product_id <> v_product_id' IN pg_get_functiondef(
    'public.rpc_create_stock_dispatch(uuid,uuid,uuid,date,jsonb,text,text)'::regprocedure
  )) > 0,
  'stock dispatch rejects services and mismatched products');
SELECT ok(
  position('pg_advisory_xact_lock' IN pg_get_functiondef(
    'public.rpc_create_stock_dispatch(uuid,uuid,uuid,date,jsonb,text,text)'::regprocedure
  )) > 0
  AND position('v_already_dispatched + v_qty > v_invoice_qty' IN pg_get_functiondef(
    'public.rpc_create_stock_dispatch(uuid,uuid,uuid,date,jsonb,text,text)'::regprocedure
  )) > 0,
  'stock dispatch serializes stock use and caps dispatch quantity at invoice-line quantity');

SELECT ok(
  position('total_amount' IN pg_get_functiondef(
    'public.rpc_link_cash_bank_source(uuid,text,uuid,uuid)'::regprocedure
  )) > 0,
  'cash/bank source linking reads canonical expenses.total_amount');

SELECT ok(
  to_regclass('public.vendor_returns') IS NULL
  AND to_regclass('public.bank_reconciliation_sessions') IS NULL
  AND to_regclass('public.bank_statement_lines') IS NULL,
  'no parallel non-canonical returns or reconciliation tables are created');

SELECT ok(
  (SELECT relrowsecurity AND relforcerowsecurity
   FROM pg_class WHERE oid='public.stock_dispatches'::regclass),
  'stock_dispatches has RLS and FORCE RLS');
SELECT ok(
  (SELECT relrowsecurity AND relforcerowsecurity
   FROM pg_class WHERE oid='public.stock_dispatch_items'::regclass),
  'stock_dispatch_items has RLS and FORCE RLS');

SELECT is(
  (SELECT count(*)::integer FROM pg_class c
   JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind='r' AND c.relname <> 'currencies'),
  64,
  '64 business-scope public tables exist (excluding global currencies catalog)');

SELECT ok(
  EXISTS (SELECT 1 FROM pg_catalog.pg_event_trigger
    WHERE evtname='ensure_rls'
      AND evtfoid='public.rls_auto_enable()'::regprocedure
      AND evtevent='ddl_command_end'
      AND evtenabled='O'),
  'production RLS auto-enable event trigger exists and is enabled');
SELECT ok(
  NOT has_function_privilege('anon','public.rls_auto_enable()','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.rls_auto_enable()','EXECUTE')
  AND NOT has_function_privilege('service_role','public.rls_auto_enable()','EXECUTE'),
  'RLS event-trigger function is not executable by API roles');
SELECT ok(
  (SELECT proconfig @> ARRAY['search_path=pg_catalog']::text[]
   FROM pg_proc WHERE oid='public.rls_auto_enable()'::regprocedure),
  'RLS event-trigger function pins its search_path to pg_catalog');
SELECT is(
  (SELECT count(*)::integer FROM pg_class c
   JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind='r'
     AND has_table_privilege('authenticated',c.oid,'INSERT')),
  53,
  'authenticated has direct write grants only on the 53 core tables');
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM (VALUES
      ('cash_bank_accounts'), ('cash_bank_movements'), ('cash_bank_source_links'),
      ('cash_bank_reconciliations'), ('cash_bank_reconciliation_items'),
      ('warehouses'), ('inventory_movements'), ('vendor_return_cases'),
      ('customer_order_adjustments'), ('stock_dispatches'), ('stock_dispatch_items')
    ) AS extended(table_name)
    WHERE has_table_privilege('authenticated', format('public.%I', table_name), 'INSERT')
       OR has_table_privilege('authenticated', format('public.%I', table_name), 'UPDATE')
       OR has_table_privilege('authenticated', format('public.%I', table_name), 'DELETE')
  ),
  'all extended 019/020/00400 tables remain RPC-write-only');

SELECT ok(
  position('auth_has_business_access(id)' IN
    (SELECT qual FROM pg_policies WHERE schemaname='public' AND tablename='businesses' AND policyname='businesses_select')) > 0,
  'businesses_select requires active business membership and has no creator bypass');

SELECT is(
  (SELECT count(*)::integer FROM pg_policies
   WHERE schemaname='storage' AND tablename='objects'
     AND policyname IN ('tenant_storage_select','tenant_storage_insert','tenant_storage_update','tenant_storage_delete')),
  4,
  'all four tenant-isolated private Storage policies are installed');
SELECT is(
  (SELECT count(*)::integer FROM storage.buckets
   WHERE id IN ('business-assets','document-pdfs','expense-receipts')),
  3,
  'all three required private Storage buckets exist');

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prosecdef
      AND has_function_privilege('anon',p.oid,'EXECUTE')
  ),
  'no public SECURITY DEFINER function is executable by anon');
SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prosecdef
      AND has_function_privilege('authenticated',p.oid,'EXECUTE')
      AND lower(pg_get_functiondef(p.oid)) !~
        '(auth[.]uid|auth_has_business_access|auth_has_business_role|auth_has_permission|auth_is_module_enabled)'
  ),
  'authenticated-callable SECURITY DEFINER functions contain an auth or business-access guard');

SELECT ok(
  position('SELECT auth.uid()' IN
    (SELECT with_check FROM pg_policies WHERE schemaname='public' AND tablename='businesses' AND policyname='businesses_insert')) > 0
  AND position('SELECT auth.jwt()' IN
    (SELECT qual FROM pg_policies WHERE schemaname='public' AND tablename='business_invitations' AND policyname='business_invitations_select')) > 0
  AND position('SELECT auth.uid()' IN
    (SELECT qual FROM pg_policies WHERE schemaname='public' AND tablename='notifications' AND policyname='notifications_select')) > 0
  AND position('SELECT auth.uid()' IN
    (SELECT qual FROM pg_policies WHERE schemaname='public' AND tablename='notifications' AND policyname='notifications_update')) > 0
  AND position('SELECT auth.uid()' IN
    (SELECT with_check FROM pg_policies WHERE schemaname='public' AND tablename='notifications' AND policyname='notifications_update')) > 0
  AND position('SELECT auth.uid()' IN
    (SELECT qual FROM pg_policies WHERE schemaname='public' AND tablename='saved_filters' AND policyname='saved_filters_delete')) > 0
  AND position('SELECT auth.uid()' IN
    (SELECT with_check FROM pg_policies WHERE schemaname='public' AND tablename='saved_filters' AND policyname='saved_filters_insert')) > 0
  AND position('SELECT auth.uid()' IN
    (SELECT qual FROM pg_policies WHERE schemaname='public' AND tablename='saved_filters' AND policyname='saved_filters_select')) > 0
  AND position('SELECT auth.uid()' IN
    (SELECT qual FROM pg_policies WHERE schemaname='public' AND tablename='saved_filters' AND policyname='saved_filters_update')) > 0
  AND position('SELECT auth.uid()' IN
    (SELECT with_check FROM pg_policies WHERE schemaname='public' AND tablename='saved_filters' AND policyname='saved_filters_update')) > 0,
  'RLS policies wrap auth.uid/auth.jwt calls in statement-level subqueries');

-- Tenant-isolation smoke test using the same JWT claim mechanism as Supabase Auth.
INSERT INTO public.businesses
  (id, name, business_type, country_code, timezone, default_currency, created_by)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'RLS Tenant A', 'general', 'PK', 'Asia/Karachi', 'PKR',
   '20000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000002', 'RLS Tenant B', 'general', 'PK', 'Asia/Karachi', 'PKR',
   '20000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000003', 'RLS Legacy Tenant', 'general', 'PK', 'Asia/Karachi', 'PKR',
   '20000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000004', 'RLS Suspended Tenant', 'general', 'PK', 'Asia/Karachi', 'PKR',
   '20000000-0000-4000-8000-000000000001');

INSERT INTO public.business_memberships (business_id, user_id, role_key, status)
VALUES
  ('10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('10000000-0000-4000-8000-000000000002',
   '20000000-0000-4000-8000-000000000001', 'owner', 'active'),
  ('10000000-0000-4000-8000-000000000004',
   '20000000-0000-4000-8000-000000000001', 'owner', 'suspended');

SELECT set_config('request.jwt.claim.sub',
  '20000000-0000-4000-8000-000000000001', TRUE);
SET LOCAL ROLE authenticated;
DO $$
DECLARE visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM public.businesses
  WHERE id IN ('10000000-0000-4000-8000-000000000001',
               '10000000-0000-4000-8000-000000000002',
               '10000000-0000-4000-8000-000000000003',
               '10000000-0000-4000-8000-000000000004');
  IF visible_count <> 2 THEN
    RAISE EXCEPTION 'Tenant isolation failed: active member sees % businesses, expected 2', visible_count;
  END IF;
END $$;

SELECT set_config('request.jwt.claim.sub',
  '20000000-0000-4000-8000-000000000002', TRUE);
DO $$
DECLARE visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM public.businesses
  WHERE id IN ('10000000-0000-4000-8000-000000000001',
               '10000000-0000-4000-8000-000000000002',
               '10000000-0000-4000-8000-000000000003',
               '10000000-0000-4000-8000-000000000004');
  IF visible_count <> 0 THEN
    RAISE EXCEPTION 'Tenant isolation failed: non-member creator sees % businesses, expected 0', visible_count;
  END IF;
END $$;


SELECT * FROM finish();
ROLLBACK;
