-- OpenBiz Manager — Stage 4 Migration 010
-- Group E Project Management tables (projects, project_invoices, project_costs, project_expenses, project_documents),
-- authoritative v_project_profitability view (security_invoker = true), immutable project_costs audit triggers,
-- atomic RPCs with explicit search_path isolation, and forced RLS with projects module write-gating.

-- 1. Projects master table
CREATE TABLE IF NOT EXISTS public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  project_code TEXT NOT NULL CHECK (char_length(trim(project_code)) > 0),
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  description TEXT,
  party_id UUID,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (
    status IN ('planned', 'active', 'on_hold', 'completed', 'cancelled')
  ),
  start_date DATE,
  target_end_date DATE,
  actual_end_date DATE,
  currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  estimated_revenue NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (estimated_revenue >= 0),
  estimated_cost NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (estimated_cost >= 0),
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE SET NULL (party_id),
  UNIQUE (business_id, project_code),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_projects_business_status
  ON public.projects(business_id, status)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_projects_business_party
  ON public.projects(business_id, party_id)
  WHERE deleted_at IS NULL;

CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. Project <-> Invoice associations (one invoice links to at most one project to prevent revenue double-counting)
CREATE TABLE IF NOT EXISTS public.project_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  invoice_id UUID NOT NULL,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, project_id) REFERENCES public.projects(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, invoice_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_project_invoices_project
  ON public.project_invoices(business_id, project_id);

-- 3. Categorized Project-Specific Costs (materials, installation, carriage, labour, other)
CREATE TABLE IF NOT EXISTS public.project_costs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  cost_category TEXT NOT NULL CHECK (
    cost_category IN ('materials', 'installation', 'carriage', 'labour', 'other')
  ),
  cost_date DATE NOT NULL DEFAULT CURRENT_DATE,
  description TEXT NOT NULL CHECK (char_length(trim(description)) > 0),
  party_id UUID,
  purchase_bill_id UUID,
  reference_no TEXT,
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  amount NUMERIC(22, 4) NOT NULL CHECK (amount > 0),
  base_amount NUMERIC(22, 4) NOT NULL CHECK (base_amount >= 0),
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'voided')),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, project_id) REFERENCES public.projects(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE SET NULL (party_id),
  FOREIGN KEY (business_id, purchase_bill_id) REFERENCES public.purchase_bills(business_id, id) ON DELETE SET NULL (purchase_bill_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_project_costs_project_date
  ON public.project_costs(business_id, project_id, cost_date DESC);

CREATE TRIGGER trg_project_costs_updated_at
  BEFORE UPDATE ON public.project_costs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. Project <-> Expense associations (links operating expenses to at most one project)
CREATE TABLE IF NOT EXISTS public.project_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  expense_id UUID NOT NULL,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, project_id) REFERENCES public.projects(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, expense_id) REFERENCES public.expenses(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, expense_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_project_expenses_project
  ON public.project_expenses(business_id, project_id);

-- 5. Project Documents (attachments / files metadata)
CREATE TABLE IF NOT EXISTS public.project_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  title TEXT NOT NULL CHECK (char_length(trim(title)) > 0),
  document_type TEXT NOT NULL DEFAULT 'general' CHECK (
    document_type IN ('contract', 'boq', 'drawing', 'delivery_note', 'site_photo', 'general')
  ),
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  file_size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (file_size_bytes >= 0),
  storage_path TEXT,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, project_id) REFERENCES public.projects(business_id, id) ON DELETE CASCADE,
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_project_documents_project
  ON public.project_documents(business_id, project_id);

-- Compatibility overload: accept integer decimal precision and delegate
-- to the existing smallint implementation without changing rounding logic.
CREATE OR REPLACE FUNCTION public.round_currency(
  p_amount NUMERIC,
  p_decimal_places INTEGER,
  p_rounding_mode TEXT DEFAULT 'half_up'
)
RETURNS NUMERIC
LANGUAGE SQL
IMMUTABLE
STRICT
SET search_path = ''
AS $function$
  SELECT public.round_currency(
    p_amount,
    p_decimal_places::SMALLINT,
    p_rounding_mode
  );
$function$;
-- 6. Authoritative Project Profitability View (security_invoker = true, exclusive NUMERIC math)
-- Separates ex-tax invoiced revenue from cash collected, and derives profit + margin % from authoritative records.
CREATE OR REPLACE VIEW public.v_project_profitability
WITH (security_invoker = true) AS
WITH inv_agg AS (
  SELECT
    pi.business_id,
    pi.project_id,
    COUNT(*) FILTER (WHERE i.status = 'issued')::INT AS linked_invoice_count,
    COALESCE(SUM(
      CASE
        WHEN i.status = 'issued' THEN public.round_currency(
          i.subtotal * i.exchange_rate,
          COALESCE(bs.decimal_places_override, c.decimal_places, 2),
          bs.rounding_mode
        )
        ELSE 0
      END
    ), 0)::NUMERIC(22, 4) AS revenue_ex_tax,
    COALESCE(SUM(
      CASE
        WHEN i.status = 'issued' THEN public.round_currency(
          i.tax_total * i.exchange_rate,
          COALESCE(bs.decimal_places_override, c.decimal_places, 2),
          bs.rounding_mode
        )
        ELSE 0
      END
    ), 0)::NUMERIC(22, 4) AS invoiced_tax_total,
    COALESCE(SUM(CASE WHEN i.status = 'issued' THEN i.base_grand_total ELSE 0 END), 0)::NUMERIC(22, 4) AS invoiced_gross_total,
    COALESCE(SUM(
      CASE
        WHEN i.status = 'issued' THEN public.round_currency(
          COALESCE(ib.net_amount_paid, 0) * i.exchange_rate,
          COALESCE(bs.decimal_places_override, c.decimal_places, 2),
          bs.rounding_mode
        )
        ELSE 0
      END
    ), 0)::NUMERIC(22, 4) AS cash_collected,
    COALESCE(SUM(
      CASE
        WHEN i.status = 'issued' THEN public.round_currency(
          COALESCE(ib.balance_due, i.grand_total) * i.exchange_rate,
          COALESCE(bs.decimal_places_override, c.decimal_places, 2),
          bs.rounding_mode
        )
        ELSE 0
      END
    ), 0)::NUMERIC(22, 4) AS receivable_due
  FROM public.project_invoices pi
  JOIN public.invoices i
    ON i.business_id = pi.business_id AND i.id = pi.invoice_id
  JOIN public.businesses b
    ON b.id = pi.business_id
  JOIN public.business_settings bs
    ON bs.business_id = pi.business_id
  JOIN public.currencies c
    ON c.code = b.default_currency
  LEFT JOIN public.v_invoice_balances ib
    ON ib.business_id = i.business_id AND ib.invoice_id = i.id
  GROUP BY pi.business_id, pi.project_id
),
cost_agg AS (
  SELECT
    pc.business_id,
    pc.project_id,
    COALESCE(SUM(CASE WHEN pc.status = 'recorded' AND pc.cost_category = 'materials' THEN pc.base_amount ELSE 0 END), 0)::NUMERIC(22, 4) AS materials_cost,
    COALESCE(SUM(CASE WHEN pc.status = 'recorded' AND pc.cost_category = 'installation' THEN pc.base_amount ELSE 0 END), 0)::NUMERIC(22, 4) AS installation_cost,
    COALESCE(SUM(CASE WHEN pc.status = 'recorded' AND pc.cost_category = 'carriage' THEN pc.base_amount ELSE 0 END), 0)::NUMERIC(22, 4) AS carriage_cost,
    COALESCE(SUM(CASE WHEN pc.status = 'recorded' AND pc.cost_category = 'labour' THEN pc.base_amount ELSE 0 END), 0)::NUMERIC(22, 4) AS labour_cost,
    COALESCE(SUM(CASE WHEN pc.status = 'recorded' AND pc.cost_category = 'other' THEN pc.base_amount ELSE 0 END), 0)::NUMERIC(22, 4) AS other_cost,
    COALESCE(SUM(CASE WHEN pc.status = 'recorded' THEN pc.base_amount ELSE 0 END), 0)::NUMERIC(22, 4) AS direct_costs_total
  FROM public.project_costs pc
  GROUP BY pc.business_id, pc.project_id
),
exp_agg AS (
  SELECT
    pe.business_id,
    pe.project_id,
    COALESCE(SUM(CASE WHEN e.status = 'recorded' THEN e.base_total_amount ELSE 0 END), 0)::NUMERIC(22, 4) AS linked_expenses_total
  FROM public.project_expenses pe
  JOIN public.expenses e
    ON e.business_id = pe.business_id AND e.id = pe.expense_id
  GROUP BY pe.business_id, pe.project_id
)
SELECT
  p.business_id,
  p.id AS project_id,
  p.project_code,
  p.name,
  p.status,
  b.default_currency AS base_currency,
  public.round_currency(
    p.estimated_revenue * p.exchange_rate,
    COALESCE(bs.decimal_places_override, c.decimal_places, 2),
    bs.rounding_mode
  )::NUMERIC(22, 4) AS estimated_revenue_base,
  public.round_currency(
    p.estimated_cost * p.exchange_rate,
    COALESCE(bs.decimal_places_override, c.decimal_places, 2),
    bs.rounding_mode
  )::NUMERIC(22, 4) AS estimated_cost_base,
  COALESCE(ia.linked_invoice_count, 0) AS linked_invoice_count,
  COALESCE(ia.revenue_ex_tax, 0)::NUMERIC(22, 4) AS revenue_ex_tax,
  COALESCE(ia.invoiced_tax_total, 0)::NUMERIC(22, 4) AS invoiced_tax_total,
  COALESCE(ia.invoiced_gross_total, 0)::NUMERIC(22, 4) AS invoiced_gross_total,
  COALESCE(ia.cash_collected, 0)::NUMERIC(22, 4) AS cash_collected,
  COALESCE(ia.receivable_due, 0)::NUMERIC(22, 4) AS receivable_due,
  COALESCE(ca.materials_cost, 0)::NUMERIC(22, 4) AS materials_cost,
  COALESCE(ca.installation_cost, 0)::NUMERIC(22, 4) AS installation_cost,
  COALESCE(ca.carriage_cost, 0)::NUMERIC(22, 4) AS carriage_cost,
  COALESCE(ca.labour_cost, 0)::NUMERIC(22, 4) AS labour_cost,
  COALESCE(ca.other_cost, 0)::NUMERIC(22, 4) AS other_cost,
  COALESCE(ca.direct_costs_total, 0)::NUMERIC(22, 4) AS direct_costs_total,
  COALESCE(ea.linked_expenses_total, 0)::NUMERIC(22, 4) AS linked_expenses_total,
  (COALESCE(ca.direct_costs_total, 0) + COALESCE(ea.linked_expenses_total, 0))::NUMERIC(22, 4) AS actual_cost,
  (
    public.round_currency(
      p.estimated_cost * p.exchange_rate,
      COALESCE(bs.decimal_places_override, c.decimal_places, 2),
      bs.rounding_mode
    ) - (COALESCE(ca.direct_costs_total, 0) + COALESCE(ea.linked_expenses_total, 0))
  )::NUMERIC(22, 4) AS cost_variance,
  (
    COALESCE(ia.revenue_ex_tax, 0) - (COALESCE(ca.direct_costs_total, 0) + COALESCE(ea.linked_expenses_total, 0))
  )::NUMERIC(22, 4) AS profit,
  CASE
    WHEN COALESCE(ia.revenue_ex_tax, 0) > 0 THEN public.round_currency(
      ((COALESCE(ia.revenue_ex_tax, 0) - (COALESCE(ca.direct_costs_total, 0) + COALESCE(ea.linked_expenses_total, 0))) / ia.revenue_ex_tax) * 100,
      2,
      bs.rounding_mode
    )
    ELSE 0::NUMERIC(22, 4)
  END AS profit_margin_percent
FROM public.projects p
JOIN public.businesses b ON b.id = p.business_id
JOIN public.business_settings bs ON bs.business_id = p.business_id
JOIN public.currencies c ON c.code = b.default_currency
LEFT JOIN inv_agg ia ON ia.business_id = p.business_id AND ia.project_id = p.id
LEFT JOIN cost_agg ca ON ca.business_id = p.business_id AND ca.project_id = p.id
LEFT JOIN exp_agg ea ON ea.business_id = p.business_id AND ea.project_id = p.id
WHERE p.deleted_at IS NULL;

-- 7. Immutability trigger on project_costs (uses shared Stage 3 prevent_financial_ledger_mutation)
DROP TRIGGER IF EXISTS trg_project_costs_immutable ON public.project_costs;
CREATE TRIGGER trg_project_costs_immutable
  BEFORE UPDATE OR DELETE ON public.project_costs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

-- 8. Atomic Stage 4 RPCs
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
  p_notes TEXT DEFAULT NULL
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
  v_est_rev NUMERIC(22, 4);
  v_est_cost NUMERIC(22, 4);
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

  v_est_rev := public.round_currency(GREATEST(COALESCE(p_estimated_revenue, 0), 0), COALESCE(v_decimals, 2), v_set.rounding_mode);
  v_est_cost := public.round_currency(GREATEST(COALESCE(p_estimated_cost, 0), 0), COALESCE(v_decimals, 2), v_set.rounding_mode);

  INSERT INTO public.projects (
    business_id, project_code, name, description, party_id, status,
    start_date, target_end_date, currency, exchange_rate,
    estimated_revenue, estimated_cost, notes, created_by
  ) VALUES (
    p_business_id, v_code, pg_catalog.btrim(p_name), NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), ''),
    p_party_id, COALESCE(p_status, 'planned'), p_start_date, p_target_end_date,
    v_curr, p_exchange_rate, v_est_rev, v_est_cost,
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), auth.uid()
  )
  RETURNING * INTO v_proj;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'create_project', 'projects', v_proj.id,
    pg_catalog.jsonb_build_object('project_code', v_proj.project_code, 'name', v_proj.name)
  );

  RETURN v_proj;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_link_project_invoice(
  p_business_id UUID,
  p_project_id UUID,
  p_invoice_id UUID,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.project_invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.project_invoices;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to link invoices to projects.';
  END IF;

  PERFORM 1 FROM public.projects p
  WHERE p.business_id = p_business_id AND p.id = p_project_id AND p.deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found in active business.';
  END IF;

  PERFORM 1 FROM public.invoices i
  WHERE i.business_id = p_business_id AND i.id = p_invoice_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found in active business.';
  END IF;

  INSERT INTO public.project_invoices (business_id, project_id, invoice_id, notes, created_by)
  VALUES (p_business_id, p_project_id, p_invoice_id, NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), auth.uid())
  RETURNING * INTO v_link;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'link_project_invoice', 'project_invoices', v_link.id,
    pg_catalog.jsonb_build_object('project_id', p_project_id, 'invoice_id', p_invoice_id)
  );

  RETURN v_link;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_unlink_project_invoice(
  p_business_id UUID,
  p_project_id UUID,
  p_invoice_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted_id UUID;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to unlink invoices from projects.';
  END IF;

  DELETE FROM public.project_invoices pi
  WHERE pi.business_id = p_business_id AND pi.project_id = p_project_id AND pi.invoice_id = p_invoice_id
  RETURNING id INTO v_deleted_id;

  IF v_deleted_id IS NULL THEN
    RAISE EXCEPTION 'Project invoice link not found.';
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'unlink_project_invoice', 'project_invoices', v_deleted_id,
    pg_catalog.jsonb_build_object('project_id', p_project_id, 'invoice_id', p_invoice_id)
  );

  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_record_project_cost(
  p_business_id UUID,
  p_project_id UUID,
  p_cost_category TEXT,
  p_cost_date DATE,
  p_description TEXT,
  p_transaction_currency CHAR(3),
  p_exchange_rate NUMERIC,
  p_amount NUMERIC,
  p_party_id UUID DEFAULT NULL,
  p_purchase_bill_id UUID DEFAULT NULL,
  p_reference_no TEXT DEFAULT NULL
)
RETURNS public.project_costs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_rounded_amt NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_cost public.project_costs;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to record project costs.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_description, ''))) = 0 THEN
    RAISE EXCEPTION 'Cost description is required.';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Project cost amount must be greater than zero.';
  END IF;
  IF p_exchange_rate IS NULL OR p_exchange_rate <= 0 THEN
    RAISE EXCEPTION 'Exchange rate must be greater than zero.';
  END IF;

  PERFORM 1 FROM public.projects p
  WHERE p.business_id = p_business_id AND p.id = p_project_id AND p.deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found in active business.';
  END IF;

  IF p_party_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.parties pt WHERE pt.business_id = p_business_id AND pt.id = p_party_id AND pt.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Vendor/party not found in active business.';
  END IF;

  IF p_purchase_bill_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.purchase_bills pb WHERE pb.business_id = p_business_id AND pb.id = p_purchase_bill_id
  ) THEN
    RAISE EXCEPTION 'Purchase bill not found in active business.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;

  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places, 2)
  INTO v_tx_decimals FROM public.currencies c WHERE c.code = p_transaction_currency;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places, 2)
  INTO v_base_decimals FROM public.currencies c WHERE c.code = v_biz.default_currency;

  v_rounded_amt := public.round_currency(p_amount, COALESCE(v_tx_decimals, 2), v_set.rounding_mode);
  IF v_rounded_amt <= 0 THEN
    RAISE EXCEPTION 'Rounded project cost amount must be greater than zero.';
  END IF;
  v_base_amt := public.round_currency(v_rounded_amt * p_exchange_rate, COALESCE(v_base_decimals, 2), v_set.rounding_mode);

  INSERT INTO public.project_costs (
    business_id, project_id, cost_category, cost_date, description,
    party_id, purchase_bill_id, reference_no,
    transaction_currency, base_currency, exchange_rate, amount, base_amount,
    status, created_by
  ) VALUES (
    p_business_id, p_project_id, p_cost_category, COALESCE(p_cost_date, CURRENT_DATE), pg_catalog.btrim(p_description),
    p_party_id, p_purchase_bill_id, NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''),
    p_transaction_currency, v_biz.default_currency, p_exchange_rate, v_rounded_amt, v_base_amt,
    'recorded', auth.uid()
  )
  RETURNING * INTO v_cost;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'record_project_cost', 'project_costs', v_cost.id,
    pg_catalog.jsonb_build_object('project_id', p_project_id, 'category', p_cost_category, 'amount', v_rounded_amt)
  );

  RETURN v_cost;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_void_project_cost(
  p_business_id UUID,
  p_project_cost_id UUID,
  p_reason TEXT
)
RETURNS public.project_costs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cost public.project_costs;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Only owners, admins, or accountants can void project costs.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;

  SELECT * INTO v_cost
  FROM public.project_costs pc
  WHERE pc.business_id = p_business_id AND pc.id = p_project_cost_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project cost not found.';
  END IF;
  IF v_cost.status <> 'recorded' THEN
    RAISE EXCEPTION 'Only recorded project costs can be voided.';
  END IF;

  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'true', TRUE);
  UPDATE public.project_costs
  SET status = 'voided',
      voided_at = pg_catalog.now(),
      void_reason = pg_catalog.btrim(p_reason)
  WHERE id = p_project_cost_id
  RETURNING * INTO v_cost;
  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'false', TRUE);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'void_project_cost', 'project_costs', v_cost.id,
    pg_catalog.jsonb_build_object('project_id', v_cost.project_id, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_cost;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_link_project_expense(
  p_business_id UUID,
  p_project_id UUID,
  p_expense_id UUID,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.project_expenses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.project_expenses;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to link expenses to projects.';
  END IF;

  PERFORM 1 FROM public.projects p
  WHERE p.business_id = p_business_id AND p.id = p_project_id AND p.deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found in active business.';
  END IF;

  PERFORM 1 FROM public.expenses e
  WHERE e.business_id = p_business_id AND e.id = p_expense_id AND e.status = 'recorded';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active recorded expense not found in active business.';
  END IF;

  INSERT INTO public.project_expenses (business_id, project_id, expense_id, notes, created_by)
  VALUES (p_business_id, p_project_id, p_expense_id, NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), auth.uid())
  RETURNING * INTO v_link;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'link_project_expense', 'project_expenses', v_link.id,
    pg_catalog.jsonb_build_object('project_id', p_project_id, 'expense_id', p_expense_id)
  );

  RETURN v_link;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_unlink_project_expense(
  p_business_id UUID,
  p_project_id UUID,
  p_expense_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted_id UUID;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to unlink expenses from projects.';
  END IF;

  DELETE FROM public.project_expenses pe
  WHERE pe.business_id = p_business_id AND pe.project_id = p_project_id AND pe.expense_id = p_expense_id
  RETURNING id INTO v_deleted_id;

  IF v_deleted_id IS NULL THEN
    RAISE EXCEPTION 'Project expense link not found.';
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'unlink_project_expense', 'project_expenses', v_deleted_id,
    pg_catalog.jsonb_build_object('project_id', p_project_id, 'expense_id', p_expense_id)
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_project(UUID, TEXT, TEXT, UUID, TEXT, DATE, DATE, CHAR, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_link_project_invoice(UUID, UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_unlink_project_invoice(UUID, UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_record_project_cost(UUID, UUID, TEXT, DATE, TEXT, CHAR, NUMERIC, NUMERIC, UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_void_project_cost(UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_link_project_expense(UUID, UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_unlink_project_expense(UUID, UUID, UUID) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.rpc_create_project(UUID, TEXT, TEXT, UUID, TEXT, DATE, DATE, CHAR, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_link_project_invoice(UUID, UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_unlink_project_invoice(UUID, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_project_cost(UUID, UUID, TEXT, DATE, TEXT, CHAR, NUMERIC, NUMERIC, UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_void_project_cost(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_link_project_expense(UUID, UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_unlink_project_expense(UUID, UUID, UUID) TO authenticated;

-- 9. Enable & Force RLS across ALL 5 Stage 4 business-owned tables
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_invoices FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_costs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_expenses FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_documents FORCE ROW LEVEL SECURITY;

-- Projects RLS Policies (SELECT preserved if disabled; all writes require projects module enabled + role)
CREATE POLICY projects_select ON public.projects FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY projects_insert ON public.projects FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY projects_update ON public.projects FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY projects_delete ON public.projects FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin'])
  );

CREATE POLICY project_invoices_select ON public.project_invoices FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY project_invoices_insert ON public.project_invoices FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY project_invoices_update ON public.project_invoices FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY project_invoices_delete ON public.project_invoices FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

CREATE POLICY project_costs_select ON public.project_costs FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY project_costs_insert ON public.project_costs FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY project_costs_update ON public.project_costs FOR UPDATE
  USING (FALSE);
CREATE POLICY project_costs_delete ON public.project_costs FOR DELETE
  USING (FALSE);

CREATE POLICY project_expenses_select ON public.project_expenses FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY project_expenses_insert ON public.project_expenses FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY project_expenses_update ON public.project_expenses FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY project_expenses_delete ON public.project_expenses FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

CREATE POLICY project_documents_select ON public.project_documents FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY project_documents_insert ON public.project_documents FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY project_documents_update ON public.project_documents FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY project_documents_delete ON public.project_documents FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
  );
