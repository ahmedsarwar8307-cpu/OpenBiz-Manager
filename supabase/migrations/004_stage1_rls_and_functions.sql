-- OpenBiz Manager — Stage 1 Migration 004
-- Safe SECURITY DEFINER functions (SET search_path = ''), comprehensive Stage 1 RLS policies,
-- atomic business bootstrap, atomic document sequencing, and private Storage policies.

CREATE OR REPLACE FUNCTION public.auth_has_business_access(p_business_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_memberships bm
    WHERE bm.business_id = p_business_id
      AND bm.user_id = auth.uid()
      AND bm.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.auth_has_business_role(p_business_id UUID, p_roles TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_memberships bm
    WHERE bm.business_id = p_business_id
      AND bm.user_id = auth.uid()
      AND bm.status = 'active'
      AND bm.role_key = ANY(p_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.auth_is_module_enabled(p_business_id UUID, p_module_key TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (
      SELECT bm.is_enabled
      FROM public.business_modules bm
      WHERE bm.business_id = p_business_id
        AND bm.module_key = p_module_key
    ),
    FALSE
  );
$$;

-- Atomic business creation RPC: creates business, settings, explicit default modules,
-- owner membership, default units, default numbering sequences, and initial audit log.
CREATE OR REPLACE FUNCTION public.rpc_create_business(
  p_name TEXT,
  p_business_type TEXT DEFAULT 'general',
  p_country_code CHAR(2) DEFAULT 'US',
  p_timezone TEXT DEFAULT 'UTC',
  p_default_currency CHAR(3) DEFAULT 'USD',
  p_rounding_mode TEXT DEFAULT 'half_up'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_business_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a business';
  END IF;

  INSERT INTO public.businesses (
    name, business_type, country_code, timezone, default_currency, created_by
  ) VALUES (
    pg_catalog.trim(p_name), p_business_type, p_country_code, p_timezone, p_default_currency, v_user_id
  ) RETURNING id INTO v_business_id;

  INSERT INTO public.business_settings (business_id, rounding_mode)
  VALUES (v_business_id, p_rounding_mode);

  INSERT INTO public.business_memberships (business_id, user_id, role_key, status)
  VALUES (v_business_id, v_user_id, 'owner', 'active');

  INSERT INTO public.business_modules (business_id, module_key, is_enabled, enabled_at)
  VALUES
    (v_business_id, 'core_crm_catalog', TRUE, pg_catalog.now()),
    (v_business_id, 'sales_invoices', TRUE, pg_catalog.now()),
    (v_business_id, 'sales_quotations', TRUE, pg_catalog.now()),
    (v_business_id, 'payments', TRUE, pg_catalog.now()),
    (v_business_id, 'purchases', TRUE, pg_catalog.now()),
    (v_business_id, 'expenses', TRUE, pg_catalog.now()),
    (v_business_id, 'projects', FALSE, NULL),
    (v_business_id, 'salespeople', FALSE, NULL),
    (v_business_id, 'employee_rbac', FALSE, NULL);

  INSERT INTO public.units (business_id, name, symbol, precision_scale)
  VALUES
    (v_business_id, 'Piece', 'pcs', 0),
    (v_business_id, 'Hour', 'hr', 2),
    (v_business_id, 'Kilogram', 'kg', 3),
    (v_business_id, 'Square Foot', 'sq.ft', 2);

  INSERT INTO public.document_sequences (business_id, document_type, prefix, next_number, padding, reset_policy)
  VALUES
    (v_business_id, 'quotation', 'QT-', 1, 4, 'yearly'),
    (v_business_id, 'invoice', 'INV-', 1, 4, 'yearly'),
    (v_business_id, 'payment', 'PAY-', 1, 4, 'yearly'),
    (v_business_id, 'credit_note', 'CN-', 1, 4, 'yearly'),
    (v_business_id, 'purchase_bill', 'BILL-', 1, 4, 'yearly'),
    (v_business_id, 'vendor_payment', 'VPAY-', 1, 4, 'yearly'),
    (v_business_id, 'expense', 'EXP-', 1, 4, 'yearly'),
    (v_business_id, 'project', 'PRJ-', 1, 4, 'never');

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    v_business_id,
    v_user_id,
    'create_business',
    'businesses',
    v_business_id,
    pg_catalog.jsonb_build_object('name', pg_catalog.trim(p_name), 'currency', p_default_currency)
  );

  RETURN v_business_id;
END;
$$;

-- Atomic per-business sequence generator with row-level lock.
CREATE OR REPLACE FUNCTION public.next_document_number(
  p_business_id UUID,
  p_document_type TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_seq RECORD;
  v_period TEXT;
  v_current_num BIGINT;
BEGIN
  IF NOT public.auth_has_business_access(p_business_id) THEN
    RAISE EXCEPTION 'Unauthorized business access';
  END IF;

  SELECT * INTO v_seq
  FROM public.document_sequences ds
  WHERE ds.business_id = p_business_id
    AND ds.document_type = p_document_type
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Document sequence not configured for %', p_document_type;
  END IF;

  v_period := CASE
    WHEN v_seq.reset_policy = 'yearly' THEN pg_catalog.to_char(pg_catalog.now(), 'YYYY')
    WHEN v_seq.reset_policy = 'monthly' THEN pg_catalog.to_char(pg_catalog.now(), 'YYYY-MM')
    ELSE NULL
  END;

  IF v_period IS NOT NULL AND v_seq.last_reset_period IS DISTINCT FROM v_period THEN
    v_current_num := 1;
  ELSE
    v_current_num := v_seq.next_number;
  END IF;

  UPDATE public.document_sequences
  SET next_number = v_current_num + 1,
      last_reset_period = v_period
  WHERE id = v_seq.id;

  IF v_period IS NOT NULL THEN
    RETURN v_seq.prefix || v_period || '-' || pg_catalog.lpad(v_current_num::TEXT, v_seq.padding, '0');
  END IF;

  RETURN v_seq.prefix || pg_catalog.lpad(v_current_num::TEXT, v_seq.padding, '0');
END;
$$;

REVOKE ALL ON FUNCTION public.auth_has_business_access(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auth_has_business_role(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auth_is_module_enabled(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_create_business(TEXT, TEXT, CHAR, TEXT, CHAR, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.next_document_number(UUID, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.auth_has_business_access(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.auth_has_business_role(UUID, TEXT[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.auth_is_module_enabled(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_business(TEXT, TEXT, CHAR, TEXT, CHAR, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.next_document_number(UUID, TEXT) TO authenticated;

-- Enable & force RLS on EVERY Stage 1 business-owned table
ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.businesses FORCE ROW LEVEL SECURITY;
ALTER TABLE public.business_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE public.business_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_modules FORCE ROW LEVEL SECURITY;
ALTER TABLE public.business_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tax_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_rates FORCE ROW LEVEL SECURITY;
ALTER TABLE public.document_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE public.document_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_assets FORCE ROW LEVEL SECURITY;
ALTER TABLE public.document_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_sequences FORCE ROW LEVEL SECURITY;
ALTER TABLE public.custom_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_fields FORCE ROW LEVEL SECURITY;
ALTER TABLE public.saved_filters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_filters FORCE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parties FORCE ROW LEVEL SECURITY;
ALTER TABLE public.party_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.party_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE public.party_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.party_addresses FORCE ROW LEVEL SECURITY;
ALTER TABLE public.product_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_categories FORCE ROW LEVEL SECURITY;
ALTER TABLE public.units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.units FORCE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
ALTER TABLE public.salespeople ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salespeople FORCE ROW LEVEL SECURITY;

-- Prevent disabling core modules directly via SQL or REST API
CREATE OR REPLACE FUNCTION public.prevent_core_module_disable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.module_key IN ('core_crm_catalog', 'sales_invoices') AND NEW.is_enabled = FALSE THEN
    RAISE EXCEPTION 'Core module "%" cannot be disabled.', NEW.module_key;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_core_module_disable ON public.business_modules;
CREATE TRIGGER trg_prevent_core_module_disable
  BEFORE UPDATE ON public.business_modules
  FOR EACH ROW EXECUTE FUNCTION public.prevent_core_module_disable();

-- Policies: businesses
CREATE POLICY businesses_select ON public.businesses FOR SELECT
  USING (
    public.auth_has_business_access(id)
    OR (
      created_by = auth.uid()
      AND NOT EXISTS (
        SELECT 1
        FROM public.business_memberships bm
        WHERE bm.business_id = id
      )
    )
  );
CREATE POLICY businesses_insert ON public.businesses FOR INSERT
  WITH CHECK (auth.uid() = created_by);
CREATE POLICY businesses_update ON public.businesses FOR UPDATE
  USING (public.auth_has_business_role(id, ARRAY['owner', 'admin']))
  WITH CHECK (public.auth_has_business_role(id, ARRAY['owner', 'admin']));
CREATE POLICY businesses_delete ON public.businesses FOR DELETE
  USING (public.auth_has_business_role(id, ARRAY['owner']));

-- Policies: business_settings
CREATE POLICY business_settings_select ON public.business_settings FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY business_settings_insert ON public.business_settings FOR INSERT
  WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY business_settings_update ON public.business_settings FOR UPDATE
  USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY business_settings_delete ON public.business_settings FOR DELETE
  USING (public.auth_has_business_role(business_id, ARRAY['owner']));

-- Policies: business_modules
CREATE POLICY business_modules_select ON public.business_modules FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY business_modules_insert ON public.business_modules FOR INSERT
  WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY business_modules_update ON public.business_modules FOR UPDATE
  USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY business_modules_delete ON public.business_modules FOR DELETE
  USING (FALSE);

-- Policies: business_memberships
CREATE POLICY business_memberships_select ON public.business_memberships FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY business_memberships_insert ON public.business_memberships FOR INSERT
  WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY business_memberships_update ON public.business_memberships FOR UPDATE
  USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY business_memberships_delete ON public.business_memberships FOR DELETE
  USING (public.auth_has_business_role(business_id, ARRAY['owner']));

-- Policies: configuration tables (tax_rates, document_templates, document_assets, document_sequences, custom_fields)
CREATE POLICY tax_rates_select ON public.tax_rates FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY tax_rates_insert ON public.tax_rates FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));
CREATE POLICY tax_rates_update ON public.tax_rates FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));
CREATE POLICY tax_rates_delete ON public.tax_rates FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY document_templates_select ON public.document_templates FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY document_templates_insert ON public.document_templates FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY document_templates_update ON public.document_templates FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY document_templates_delete ON public.document_templates FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY document_assets_select ON public.document_assets FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY document_assets_insert ON public.document_assets FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY document_assets_update ON public.document_assets FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY document_assets_delete ON public.document_assets FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY document_sequences_select ON public.document_sequences FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY document_sequences_insert ON public.document_sequences FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY document_sequences_update ON public.document_sequences FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY document_sequences_delete ON public.document_sequences FOR DELETE USING (FALSE);

CREATE POLICY custom_fields_select ON public.custom_fields FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY custom_fields_insert ON public.custom_fields FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY custom_fields_update ON public.custom_fields FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));
CREATE POLICY custom_fields_delete ON public.custom_fields FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

-- Policies: saved_filters, notifications, audit_logs
CREATE POLICY saved_filters_select ON public.saved_filters FOR SELECT
  USING (public.auth_has_business_access(business_id) AND (user_id = auth.uid() OR is_shared = TRUE));
CREATE POLICY saved_filters_insert ON public.saved_filters FOR INSERT
  WITH CHECK (public.auth_has_business_access(business_id) AND user_id = auth.uid());
CREATE POLICY saved_filters_update ON public.saved_filters FOR UPDATE
  USING (public.auth_has_business_access(business_id) AND user_id = auth.uid())
  WITH CHECK (public.auth_has_business_access(business_id) AND user_id = auth.uid());
CREATE POLICY saved_filters_delete ON public.saved_filters FOR DELETE
  USING (public.auth_has_business_access(business_id) AND user_id = auth.uid());

CREATE POLICY notifications_select ON public.notifications FOR SELECT
  USING (public.auth_has_business_access(business_id) AND (user_id IS NULL OR user_id = auth.uid()));
CREATE POLICY notifications_insert ON public.notifications FOR INSERT
  WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager']));
CREATE POLICY notifications_update ON public.notifications FOR UPDATE
  USING (public.auth_has_business_access(business_id) AND (user_id IS NULL OR user_id = auth.uid()))
  WITH CHECK (public.auth_has_business_access(business_id) AND (user_id IS NULL OR user_id = auth.uid()));
CREATE POLICY notifications_delete ON public.notifications FOR DELETE
  USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY audit_logs_select ON public.audit_logs FOR SELECT
  USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant']));
CREATE POLICY audit_logs_insert ON public.audit_logs FOR INSERT
  WITH CHECK (public.auth_has_business_access(business_id));
CREATE POLICY audit_logs_update ON public.audit_logs FOR UPDATE USING (FALSE);
CREATE POLICY audit_logs_delete ON public.audit_logs FOR DELETE USING (FALSE);

-- Policies: master records (parties, party_roles, party_addresses, product_categories, units, products)
CREATE POLICY parties_select ON public.parties FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY parties_insert ON public.parties FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']));
CREATE POLICY parties_update ON public.parties FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']));
CREATE POLICY parties_delete ON public.parties FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY party_roles_select ON public.party_roles FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY party_roles_insert ON public.party_roles FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']));
CREATE POLICY party_roles_update ON public.party_roles FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']));
CREATE POLICY party_roles_delete ON public.party_roles FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY party_addresses_select ON public.party_addresses FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY party_addresses_insert ON public.party_addresses FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']));
CREATE POLICY party_addresses_update ON public.party_addresses FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']));
CREATE POLICY party_addresses_delete ON public.party_addresses FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY product_categories_select ON public.product_categories FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY product_categories_insert ON public.product_categories FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager']));
CREATE POLICY product_categories_update ON public.product_categories FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager']));
CREATE POLICY product_categories_delete ON public.product_categories FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY units_select ON public.units FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY units_insert ON public.units FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager']));
CREATE POLICY units_update ON public.units FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager']));
CREATE POLICY units_delete ON public.units FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

CREATE POLICY products_select ON public.products FOR SELECT USING (public.auth_has_business_access(business_id));
CREATE POLICY products_insert ON public.products FOR INSERT WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager']));
CREATE POLICY products_update ON public.products FOR UPDATE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])) WITH CHECK (public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager']));
CREATE POLICY products_delete ON public.products FOR DELETE USING (public.auth_has_business_role(business_id, ARRAY['owner', 'admin']));

-- Salespeople: reads allowed for historical lookup even if module disabled;
-- writes strictly blocked when salespeople module is disabled!
CREATE POLICY salespeople_select ON public.salespeople FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY salespeople_insert ON public.salespeople FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'salespeople')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
  );
CREATE POLICY salespeople_update ON public.salespeople FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'salespeople')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'salespeople')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
  );
CREATE POLICY salespeople_delete ON public.salespeople FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'salespeople')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin'])
  );

-- Private Supabase Storage buckets & tenant-isolated object policies
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('business-assets', 'business-assets', FALSE),
  ('document-pdfs', 'document-pdfs', FALSE),
  ('expense-receipts', 'expense-receipts', FALSE)
ON CONFLICT (id) DO NOTHING;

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
