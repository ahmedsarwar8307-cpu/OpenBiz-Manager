-- OpenBiz Manager — Restore tenant-isolated private Storage object policies.
--
-- The public-schema database dump does not replace policies on storage.objects.
-- This forward-only migration codifies the tenant policies from the original
-- baseline so disaster recovery can safely recreate them after restoring the
-- public schema (whose auth_has_business_* helper functions are referenced here).

-- Extended 019/020/00400 tables are written through audited RPCs only.
-- Reassert that authenticated clients cannot bypass those RPCs with direct DML.
REVOKE INSERT, UPDATE, DELETE ON TABLE
  public.cash_bank_accounts,
  public.cash_bank_movements,
  public.cash_bank_source_links,
  public.cash_bank_reconciliations,
  public.cash_bank_reconciliation_items,
  public.warehouses,
  public.inventory_movements,
  public.vendor_return_cases,
  public.customer_order_adjustments,
  public.stock_dispatches,
  public.stock_dispatch_items
FROM authenticated;

DROP POLICY IF EXISTS tenant_storage_select ON storage.objects;
DROP POLICY IF EXISTS tenant_storage_insert ON storage.objects;
DROP POLICY IF EXISTS tenant_storage_update ON storage.objects;
DROP POLICY IF EXISTS tenant_storage_delete ON storage.objects;

CREATE POLICY tenant_storage_select ON storage.objects FOR SELECT
  USING (
    bucket_id IN ('business-assets', 'document-pdfs', 'expense-receipts')
    AND CASE
      WHEN pg_catalog.split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.auth_has_business_access((pg_catalog.split_part(name, '/', 1))::UUID)
      ELSE FALSE
    END
  );

CREATE POLICY tenant_storage_insert ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id IN ('business-assets', 'document-pdfs', 'expense-receipts')
    AND CASE
      WHEN pg_catalog.split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.auth_has_business_access((pg_catalog.split_part(name, '/', 1))::UUID)
      ELSE FALSE
    END
  );

CREATE POLICY tenant_storage_update ON storage.objects FOR UPDATE
  USING (
    bucket_id IN ('business-assets', 'document-pdfs', 'expense-receipts')
    AND CASE
      WHEN pg_catalog.split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.auth_has_business_role((pg_catalog.split_part(name, '/', 1))::UUID, ARRAY['owner', 'admin', 'manager'])
      ELSE FALSE
    END
  );

CREATE POLICY tenant_storage_delete ON storage.objects FOR DELETE
  USING (
    bucket_id IN ('business-assets', 'document-pdfs', 'expense-receipts')
    AND CASE
      WHEN pg_catalog.split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.auth_has_business_role((pg_catalog.split_part(name, '/', 1))::UUID, ARRAY['owner', 'admin'])
      ELSE FALSE
    END
  );
