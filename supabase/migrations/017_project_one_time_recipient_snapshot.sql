-- OpenBiz Manager — Forward-Only Migration 017
-- Project One-Time Customer Snapshot Support & Atomic Project Update RPC.
-- Preserves all prior migrations (001–016), existing party_id relationships,
-- and immutable snapshots on already-issued invoices.

-- 1. Add backward-compatible recipient_snapshot JSONB column to public.projects
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS recipient_snapshot JSONB;

-- Enforce the three valid project customer modes:
--   - Saved Customer:   party_id IS NOT NULL AND recipient_snapshot IS NULL
--   - One-Time Customer: party_id IS NULL AND recipient_snapshot IS NOT NULL (non-empty displayName)
--   - Internal Project: party_id IS NULL AND recipient_snapshot IS NULL
ALTER TABLE public.projects
  DROP CONSTRAINT IF EXISTS chk_projects_recipient_mode;
ALTER TABLE public.projects
  ADD CONSTRAINT chk_projects_recipient_mode
  CHECK (
    NOT (party_id IS NOT NULL AND recipient_snapshot IS NOT NULL)
    AND (
      recipient_snapshot IS NULL
      OR pg_catalog.char_length(pg_catalog.btrim(COALESCE(recipient_snapshot->>'displayName', ''))) > 0
    )
  );

-- Optional trigram search index on one-time project recipient displayName for large datasets
CREATE INDEX IF NOT EXISTS idx_projects_recipient_display_name_trgm
  ON public.projects
  USING gin ((recipient_snapshot->>'displayName') gin_trgm_ops)
  WHERE recipient_snapshot IS NOT NULL;

-- 2. Replace rpc_create_project with defaulted p_recipient_snapshot parameter
DROP FUNCTION IF EXISTS public.rpc_create_project(
  UUID, TEXT, TEXT, UUID, TEXT, DATE, DATE, CHAR, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, DATE
);

CREATE OR REPLACE FUNCTION public.rpc_create_project(
  p_business_id UUID,
  p_name TEXT,
  p_project_code TEXT DEFAULT NULL,
  p_party_id UUID DEFAULT NULL,
  p_status TEXT DEFAULT 'planned',
  p_start_date DATE DEFAULT NULL,
  p_target_end_date DATE DEFAULT NULL,
  p_currency CHAR(3) DEFAULT NULL,
  p_exchange_rate NUMERIC DEFAULT 1,
  p_estimated_revenue NUMERIC DEFAULT 0,
  p_estimated_cost NUMERIC DEFAULT 0,
  p_description TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_contract_value NUMERIC DEFAULT 0,
  p_contract_date DATE DEFAULT NULL,
  p_recipient_snapshot JSONB DEFAULT NULL
)
RETURNS public.projects
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_set public.business_settings;
  v_curr CHAR(3);
  v_decimals SMALLINT;
  v_code TEXT;
  v_contract_val NUMERIC(22, 4);
  v_est_rev NUMERIC(22, 4);
  v_est_cost NUMERIC(22, 4);
  v_rec_name TEXT;
  v_rec_snap JSONB := NULL;
  v_proj public.projects;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to create projects.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_name, ''))) = 0 THEN
    RAISE EXCEPTION 'Project name is required.';
  END IF;
  IF p_exchange_rate IS NULL OR p_exchange_rate <= 0 THEN
    RAISE EXCEPTION 'Exchange rate must be greater than zero.';
  END IF;
  IF COALESCE(p_contract_value, 0) < 0 THEN
    RAISE EXCEPTION 'Contract value cannot be negative.';
  END IF;
  IF p_party_id IS NOT NULL AND p_recipient_snapshot IS NOT NULL THEN
    RAISE EXCEPTION 'Choose either a saved customer or a one-time customer, not both.';
  END IF;

  IF p_recipient_snapshot IS NOT NULL THEN
    v_rec_name := pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'displayName', ''));
    IF pg_catalog.char_length(v_rec_name) = 0 THEN
      RAISE EXCEPTION 'Display name is required for a one-time customer.';
    END IF;
    v_rec_snap := pg_catalog.jsonb_build_object(
      'displayName', v_rec_name,
      'legalName', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'legalName', '')), ''),
      'email', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'email', '')), ''),
      'phone', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'phone', '')), ''),
      'taxId', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'taxId', '')), ''),
      'billingAddress', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'billingAddress', '')), '')
    );
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  v_curr := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_currency, '')), ''), v_biz.default_currency)::CHAR(3);

  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places, 2)
  INTO v_decimals
  FROM public.currencies c
  WHERE c.code = v_curr;

  IF p_party_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.parties pt WHERE pt.business_id = p_business_id AND pt.id = p_party_id AND pt.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Customer party not found in active business.';
  END IF;

  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_project_code, ''))) > 0 THEN
    v_code := pg_catalog.btrim(p_project_code);
  ELSE
    v_code := public.next_document_number(p_business_id, 'project');
  END IF;

  v_contract_val := public.round_currency(GREATEST(COALESCE(p_contract_value, 0), 0), COALESCE(v_decimals, 2), v_set.rounding_mode);
  v_est_rev := public.round_currency(GREATEST(COALESCE(p_estimated_revenue, 0), 0), COALESCE(v_decimals, 2), v_set.rounding_mode);
  v_est_cost := public.round_currency(GREATEST(COALESCE(p_estimated_cost, 0), 0), COALESCE(v_decimals, 2), v_set.rounding_mode);

  INSERT INTO public.projects (
    business_id, project_code, name, description, party_id, recipient_snapshot, status,
    start_date, target_end_date, currency, exchange_rate,
    contract_value, contract_date, estimated_revenue, estimated_cost, notes, created_by
  ) VALUES (
    p_business_id, v_code, pg_catalog.btrim(p_name), NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), ''),
    p_party_id, v_rec_snap, COALESCE(p_status, 'planned'), p_start_date, p_target_end_date,
    v_curr, p_exchange_rate, v_contract_val, p_contract_date, v_est_rev, v_est_cost,
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), auth.uid()
  )
  RETURNING * INTO v_proj;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'create_project', 'projects', v_proj.id,
    pg_catalog.jsonb_build_object(
      'project_code', v_proj.project_code,
      'name', v_proj.name,
      'customer_mode', CASE WHEN v_proj.party_id IS NOT NULL THEN 'customer' WHEN v_proj.recipient_snapshot IS NOT NULL THEN 'one_time' ELSE 'internal' END,
      'contract_value', v_proj.contract_value
    )
  );

  RETURN v_proj;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_project(
  UUID, TEXT, TEXT, UUID, TEXT, DATE, DATE, CHAR, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, DATE, JSONB
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_create_project(
  UUID, TEXT, TEXT, UUID, TEXT, DATE, DATE, CHAR, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, DATE, JSONB
) TO authenticated;

-- 3. Atomic project update helper that preserves issued invoice snapshots
CREATE OR REPLACE FUNCTION public.rpc_update_project(
  p_business_id UUID,
  p_project_id UUID,
  p_name TEXT,
  p_project_code TEXT DEFAULT NULL,
  p_party_id UUID DEFAULT NULL,
  p_recipient_snapshot JSONB DEFAULT NULL,
  p_status TEXT DEFAULT 'planned',
  p_start_date DATE DEFAULT NULL,
  p_target_end_date DATE DEFAULT NULL,
  p_actual_end_date DATE DEFAULT NULL,
  p_currency CHAR(3) DEFAULT NULL,
  p_exchange_rate NUMERIC DEFAULT 1,
  p_contract_value NUMERIC DEFAULT 0,
  p_contract_date DATE DEFAULT NULL,
  p_estimated_revenue NUMERIC DEFAULT 0,
  p_estimated_cost NUMERIC DEFAULT 0,
  p_description TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.projects
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.projects;
  v_set public.business_settings;
  v_curr CHAR(3);
  v_decimals SMALLINT;
  v_code TEXT;
  v_rec_name TEXT;
  v_rec_snap JSONB := NULL;
  v_proj public.projects;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to update projects.';
  END IF;

  SELECT * INTO v_existing
  FROM public.projects p
  WHERE p.business_id = p_business_id AND p.id = p_project_id AND p.deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found in active business.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_name, ''))) = 0 THEN
    RAISE EXCEPTION 'Project name is required.';
  END IF;
  IF p_exchange_rate IS NULL OR p_exchange_rate <= 0 THEN
    RAISE EXCEPTION 'Exchange rate must be greater than zero.';
  END IF;
  IF COALESCE(p_contract_value, 0) < 0 THEN
    RAISE EXCEPTION 'Contract value cannot be negative.';
  END IF;
  IF p_party_id IS NOT NULL AND p_recipient_snapshot IS NOT NULL THEN
    RAISE EXCEPTION 'Choose either a saved customer or a one-time customer, not both.';
  END IF;

  IF p_party_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.parties pt WHERE pt.business_id = p_business_id AND pt.id = p_party_id AND pt.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Customer party not found in active business.';
  END IF;

  IF p_recipient_snapshot IS NOT NULL THEN
    v_rec_name := pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'displayName', ''));
    IF pg_catalog.char_length(v_rec_name) = 0 THEN
      RAISE EXCEPTION 'Display name is required for a one-time customer.';
    END IF;
    v_rec_snap := pg_catalog.jsonb_build_object(
      'displayName', v_rec_name,
      'legalName', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'legalName', '')), ''),
      'email', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'email', '')), ''),
      'phone', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'phone', '')), ''),
      'taxId', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'taxId', '')), ''),
      'billingAddress', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'billingAddress', '')), '')
    );
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  v_curr := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_currency, '')), ''), v_existing.currency)::CHAR(3);
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places, 2)
  INTO v_decimals
  FROM public.currencies c
  WHERE c.code = v_curr;

  v_code := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_project_code, '')), ''), v_existing.project_code);

  -- Only update public.projects; never modify invoices or issued invoice snapshots.
  UPDATE public.projects
  SET
    project_code = v_code,
    name = pg_catalog.btrim(p_name),
    description = NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), ''),
    party_id = p_party_id,
    recipient_snapshot = v_rec_snap,
    status = COALESCE(p_status, v_existing.status),
    start_date = p_start_date,
    target_end_date = p_target_end_date,
    actual_end_date = p_actual_end_date,
    currency = v_curr,
    exchange_rate = p_exchange_rate,
    contract_value = public.round_currency(GREATEST(COALESCE(p_contract_value, 0), 0), COALESCE(v_decimals, 2), v_set.rounding_mode),
    contract_date = p_contract_date,
    estimated_revenue = public.round_currency(GREATEST(COALESCE(p_estimated_revenue, 0), 0), COALESCE(v_decimals, 2), v_set.rounding_mode),
    estimated_cost = public.round_currency(GREATEST(COALESCE(p_estimated_cost, 0), 0), COALESCE(v_decimals, 2), v_set.rounding_mode),
    notes = NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''),
    updated_at = now()
  WHERE business_id = p_business_id AND id = p_project_id
  RETURNING * INTO v_proj;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, before_json, after_json)
  VALUES (
    p_business_id, auth.uid(), 'update_project', 'projects', v_proj.id,
    pg_catalog.jsonb_build_object(
      'party_id', v_existing.party_id,
      'recipient_snapshot', v_existing.recipient_snapshot
    ),
    pg_catalog.jsonb_build_object(
      'project_code', v_proj.project_code,
      'name', v_proj.name,
      'party_id', v_proj.party_id,
      'recipient_snapshot', v_proj.recipient_snapshot,
      'contract_value', v_proj.contract_value
    )
  );

  RETURN v_proj;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_update_project(
  UUID, UUID, TEXT, TEXT, UUID, JSONB, TEXT, DATE, DATE, DATE, CHAR, NUMERIC, NUMERIC, DATE, NUMERIC, NUMERIC, TEXT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_update_project(
  UUID, UUID, TEXT, TEXT, UUID, JSONB, TEXT, DATE, DATE, DATE, CHAR, NUMERIC, NUMERIC, DATE, NUMERIC, NUMERIC, TEXT, TEXT
) TO authenticated;
