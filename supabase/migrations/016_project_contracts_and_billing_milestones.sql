-- OpenBiz Manager — Forward-Only Migration 016
-- Project Contracts, Optional Billing Milestones, Milestone-to-Invoice Allocations,
-- Extended Authoritative Profitability View, and Atomic Database RPCs.
-- Preserves all prior migrations (001–015) and existing Stage 4 project records.

-- 1. Extend public.projects with backward-compatible contract fields
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS contract_value NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (contract_value >= 0),
  ADD COLUMN IF NOT EXISTS contract_date DATE;

-- 2. Project Billing Milestones table
CREATE TABLE IF NOT EXISTS public.project_milestones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  description TEXT,
  amount_type TEXT NOT NULL CHECK (amount_type IN ('percent', 'fixed')),
  percentage_value NUMERIC(9, 4) CHECK (percentage_value IS NULL OR (percentage_value >= 0 AND percentage_value <= 100)),
  fixed_amount NUMERIC(22, 4) CHECK (fixed_amount IS NULL OR fixed_amount >= 0),
  planned_amount NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (planned_amount >= 0),
  expected_invoice_date DATE,
  expected_payment_date DATE,
  display_order INT NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, project_id) REFERENCES public.projects(business_id, id) ON DELETE CASCADE,
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_project_milestones_project_order
  ON public.project_milestones(business_id, project_id, display_order ASC, created_at ASC);

DROP TRIGGER IF EXISTS trg_project_milestones_updated_at ON public.project_milestones;
CREATE TRIGGER trg_project_milestones_updated_at
  BEFORE UPDATE ON public.project_milestones
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3. Project Milestone <-> Invoice allocation table
-- Stores explicit allocated_amount in invoice transaction currency.
-- Separate from project_invoices so one invoice can be split across multiple milestones
-- while project_invoices continues enforcing UNIQUE (business_id, invoice_id) (1 invoice -> 1 project).
CREATE TABLE IF NOT EXISTS public.project_milestone_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  milestone_id UUID NOT NULL,
  invoice_id UUID NOT NULL,
  allocated_amount NUMERIC(22, 4) NOT NULL CHECK (allocated_amount > 0),
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, project_id) REFERENCES public.projects(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, milestone_id) REFERENCES public.project_milestones(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, milestone_id, invoice_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_project_milestone_invoices_milestone
  ON public.project_milestone_invoices(business_id, milestone_id);

CREATE INDEX IF NOT EXISTS idx_project_milestone_invoices_invoice
  ON public.project_milestone_invoices(business_id, invoice_id);

CREATE INDEX IF NOT EXISTS idx_project_milestone_invoices_project
  ON public.project_milestone_invoices(business_id, project_id);

-- 4. Enable & FORCE Row Level Security with module write-gating
ALTER TABLE public.project_milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_milestones FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS project_milestones_select ON public.project_milestones;
CREATE POLICY project_milestones_select
  ON public.project_milestones FOR SELECT
  USING (public.auth_has_business_access(business_id));

DROP POLICY IF EXISTS project_milestones_insert ON public.project_milestones;
CREATE POLICY project_milestones_insert
  ON public.project_milestones FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

DROP POLICY IF EXISTS project_milestones_update ON public.project_milestones;
CREATE POLICY project_milestones_update
  ON public.project_milestones FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

DROP POLICY IF EXISTS project_milestones_delete ON public.project_milestones;
CREATE POLICY project_milestones_delete
  ON public.project_milestones FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

ALTER TABLE public.project_milestone_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_milestone_invoices FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS project_milestone_invoices_select ON public.project_milestone_invoices;
CREATE POLICY project_milestone_invoices_select
  ON public.project_milestone_invoices FOR SELECT
  USING (public.auth_has_business_access(business_id));

DROP POLICY IF EXISTS project_milestone_invoices_insert ON public.project_milestone_invoices;
CREATE POLICY project_milestone_invoices_insert
  ON public.project_milestone_invoices FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

DROP POLICY IF EXISTS project_milestone_invoices_update ON public.project_milestone_invoices;
CREATE POLICY project_milestone_invoices_update
  ON public.project_milestone_invoices FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

DROP POLICY IF EXISTS project_milestone_invoices_delete ON public.project_milestone_invoices;
CREATE POLICY project_milestone_invoices_delete
  ON public.project_milestone_invoices FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

-- 5. Extend authoritative v_project_profitability view (preserves all Stage 4 columns in exact order)
-- Contract value and unbilled contract value are strictly separated from earned ex-tax revenue & profit.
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
),
ms_agg AS (
  SELECT
    pm.business_id,
    pm.project_id,
    COUNT(*)::INT AS milestone_count,
    COALESCE(SUM(
      public.round_currency(
        pm.planned_amount * p2.exchange_rate,
        COALESCE(bs.decimal_places_override, c.decimal_places, 2),
        bs.rounding_mode
      )
    ), 0)::NUMERIC(22, 4) AS milestone_planned_total
  FROM public.project_milestones pm
  JOIN public.projects p2
    ON p2.business_id = pm.business_id AND p2.id = pm.project_id
  JOIN public.businesses b
    ON b.id = pm.business_id
  JOIN public.business_settings bs
    ON bs.business_id = pm.business_id
  JOIN public.currencies c
    ON c.code = b.default_currency
  GROUP BY pm.business_id, pm.project_id
),
ms_inv_agg AS (
  SELECT
    pmi.business_id,
    pmi.project_id,
    COALESCE(SUM(
      CASE
        WHEN i.status = 'issued' THEN public.round_currency(
          pmi.allocated_amount * i.exchange_rate,
          COALESCE(bs.decimal_places_override, c.decimal_places, 2),
          bs.rounding_mode
        )
        ELSE 0
      END
    ), 0)::NUMERIC(22, 4) AS milestone_invoiced_total,
    COALESCE(SUM(
      CASE
        WHEN i.status = 'issued' AND i.grand_total > 0 THEN public.round_currency(
          (COALESCE(ib.net_amount_paid, 0) * (pmi.allocated_amount / i.grand_total)) * i.exchange_rate,
          COALESCE(bs.decimal_places_override, c.decimal_places, 2),
          bs.rounding_mode
        )
        ELSE 0
      END
    ), 0)::NUMERIC(22, 4) AS milestone_collected_total,
    COALESCE(SUM(
      CASE
        WHEN i.status = 'issued' AND i.grand_total > 0 AND i.due_date IS NOT NULL AND i.due_date < CURRENT_DATE
          AND COALESCE(ib.balance_due, i.grand_total) > 0
        THEN public.round_currency(
          (COALESCE(ib.balance_due, i.grand_total) * (pmi.allocated_amount / i.grand_total)) * i.exchange_rate,
          COALESCE(bs.decimal_places_override, c.decimal_places, 2),
          bs.rounding_mode
        )
        ELSE 0
      END
    ), 0)::NUMERIC(22, 4) AS milestone_overdue_total
  FROM public.project_milestone_invoices pmi
  JOIN public.invoices i
    ON i.business_id = pmi.business_id AND i.id = pmi.invoice_id
  JOIN public.businesses b
    ON b.id = pmi.business_id
  JOIN public.business_settings bs
    ON bs.business_id = pmi.business_id
  JOIN public.currencies c
    ON c.code = b.default_currency
  LEFT JOIN public.v_invoice_balances ib
    ON ib.business_id = i.business_id AND ib.invoice_id = i.id
  GROUP BY pmi.business_id, pmi.project_id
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
  END AS profit_margin_percent,
  public.round_currency(
    p.contract_value * p.exchange_rate,
    COALESCE(bs.decimal_places_override, c.decimal_places, 2),
    bs.rounding_mode
  )::NUMERIC(22, 4) AS contract_value_base,
  GREATEST(
    0::NUMERIC(22, 4),
    public.round_currency(
      p.contract_value * p.exchange_rate,
      COALESCE(bs.decimal_places_override, c.decimal_places, 2),
      bs.rounding_mode
    ) - COALESCE(ia.invoiced_gross_total, 0)
  )::NUMERIC(22, 4) AS unbilled_contract_value,
  COALESCE(ma.milestone_count, 0)::INT AS milestone_count,
  COALESCE(ma.milestone_planned_total, 0)::NUMERIC(22, 4) AS milestone_planned_total,
  COALESCE(mia.milestone_invoiced_total, 0)::NUMERIC(22, 4) AS milestone_invoiced_total,
  COALESCE(mia.milestone_collected_total, 0)::NUMERIC(22, 4) AS milestone_collected_total,
  COALESCE(mia.milestone_overdue_total, 0)::NUMERIC(22, 4) AS milestone_overdue_total
FROM public.projects p
JOIN public.businesses b ON b.id = p.business_id
JOIN public.business_settings bs ON bs.business_id = p.business_id
JOIN public.currencies c ON c.code = b.default_currency
LEFT JOIN inv_agg ia ON ia.business_id = p.business_id AND ia.project_id = p.id
LEFT JOIN cost_agg ca ON ca.business_id = p.business_id AND ca.project_id = p.id
LEFT JOIN exp_agg ea ON ea.business_id = p.business_id AND ea.project_id = p.id
LEFT JOIN ms_agg ma ON ma.business_id = p.business_id AND ma.project_id = p.id
LEFT JOIN ms_inv_agg mia ON mia.business_id = p.business_id AND mia.project_id = p.id
WHERE p.deleted_at IS NULL;

-- 6. Replace rpc_create_project with defaulted contract fields (drop old signature first to avoid overload ambiguity)
DROP FUNCTION IF EXISTS public.rpc_create_project(
  UUID, TEXT, TEXT, UUID, TEXT, DATE, DATE, CHAR, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT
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
  p_contract_date DATE DEFAULT NULL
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
    business_id, project_code, name, description, party_id, status,
    start_date, target_end_date, currency, exchange_rate,
    contract_value, contract_date, estimated_revenue, estimated_cost, notes, created_by
  ) VALUES (
    p_business_id, v_code, pg_catalog.btrim(p_name), NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), ''),
    p_party_id, COALESCE(p_status, 'planned'), p_start_date, p_target_end_date,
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
      'contract_value', v_proj.contract_value
    )
  );

  RETURN v_proj;
END;
$$;

-- 7. Atomic Milestone RPCs
CREATE OR REPLACE FUNCTION public.rpc_upsert_project_milestone(
  p_business_id UUID,
  p_project_id UUID,
  p_milestone_id UUID DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_amount_type TEXT DEFAULT 'fixed',
  p_percentage_value NUMERIC DEFAULT NULL,
  p_fixed_amount NUMERIC DEFAULT NULL,
  p_expected_invoice_date DATE DEFAULT NULL,
  p_expected_payment_date DATE DEFAULT NULL,
  p_display_order INT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.project_milestones
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_proj public.projects;
  v_set public.business_settings;
  v_decimals SMALLINT;
  v_planned NUMERIC(22, 4);
  v_pct NUMERIC(9, 4);
  v_fix NUMERIC(22, 4);
  v_order INT;
  v_has_issued BOOLEAN := FALSE;
  v_existing public.project_milestones;
  v_result public.project_milestones;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to manage project billing milestones.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_name, ''))) = 0 THEN
    RAISE EXCEPTION 'Milestone name is required.';
  END IF;
  IF p_amount_type NOT IN ('percent', 'fixed') THEN
    RAISE EXCEPTION 'Milestone amount type must be percent or fixed.';
  END IF;

  SELECT * INTO v_proj
  FROM public.projects p
  WHERE p.business_id = p_business_id AND p.id = p_project_id AND p.deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found in active business.';
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places, 2)
  INTO v_decimals
  FROM public.currencies c
  WHERE c.code = v_proj.currency;

  IF p_amount_type = 'percent' THEN
    IF p_percentage_value IS NULL OR p_percentage_value <= 0 OR p_percentage_value > 100 THEN
      RAISE EXCEPTION 'Percentage milestone must be greater than 0 and at most 100.';
    END IF;
    IF v_proj.contract_value <= 0 THEN
      RAISE EXCEPTION 'Set a positive contract value on the project before creating percentage milestones.';
    END IF;
    v_pct := pg_catalog.round(p_percentage_value::NUMERIC, 4);
    v_fix := NULL;
    v_planned := public.round_currency(
      (v_proj.contract_value * v_pct) / 100,
      COALESCE(v_decimals, 2),
      v_set.rounding_mode
    );
  ELSE
    IF p_fixed_amount IS NULL OR p_fixed_amount <= 0 THEN
      RAISE EXCEPTION 'Fixed milestone amount must be greater than zero.';
    END IF;
    v_pct := NULL;
    v_fix := public.round_currency(p_fixed_amount, COALESCE(v_decimals, 2), v_set.rounding_mode);
    v_planned := v_fix;
  END IF;

  IF p_milestone_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.project_milestones pm
    WHERE pm.business_id = p_business_id AND pm.project_id = p_project_id AND pm.id = p_milestone_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Billing milestone not found in active project.';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.project_milestone_invoices pmi
      JOIN public.invoices i ON i.business_id = pmi.business_id AND i.id = pmi.invoice_id
      WHERE pmi.business_id = p_business_id
        AND pmi.milestone_id = p_milestone_id
        AND i.status = 'issued'
    ) INTO v_has_issued;

    IF v_has_issued AND (
      v_existing.amount_type IS DISTINCT FROM p_amount_type
      OR v_existing.planned_amount IS DISTINCT FROM v_planned
      OR v_existing.percentage_value IS DISTINCT FROM v_pct
    ) THEN
      RAISE EXCEPTION 'Cannot change the amount of a milestone linked to issued invoices. Add an adjustment milestone or unlink unissued drafts instead.';
    END IF;

    v_order := COALESCE(p_display_order, v_existing.display_order);

    UPDATE public.project_milestones
    SET
      name = pg_catalog.btrim(p_name),
      description = NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), ''),
      amount_type = p_amount_type,
      percentage_value = v_pct,
      fixed_amount = v_fix,
      planned_amount = v_planned,
      expected_invoice_date = p_expected_invoice_date,
      expected_payment_date = p_expected_payment_date,
      display_order = GREATEST(0, v_order),
      notes = NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), '')
    WHERE business_id = p_business_id AND id = p_milestone_id
    RETURNING * INTO v_result;

    INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
    VALUES (
      p_business_id, auth.uid(), 'update_project_milestone', 'project_milestones', v_result.id,
      pg_catalog.jsonb_build_object(
        'project_id', p_project_id,
        'name', v_result.name,
        'planned_amount', v_result.planned_amount
      )
    );
  ELSE
    SELECT COALESCE(MAX(pm.display_order) + 1, 0)
    INTO v_order
    FROM public.project_milestones pm
    WHERE pm.business_id = p_business_id AND pm.project_id = p_project_id;

    INSERT INTO public.project_milestones (
      business_id, project_id, name, description, amount_type, percentage_value,
      fixed_amount, planned_amount, expected_invoice_date, expected_payment_date,
      display_order, notes, created_by
    ) VALUES (
      p_business_id, p_project_id, pg_catalog.btrim(p_name),
      NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), ''),
      p_amount_type, v_pct, v_fix, v_planned,
      p_expected_invoice_date, p_expected_payment_date,
      GREATEST(0, COALESCE(p_display_order, v_order)),
      NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''),
      auth.uid()
    )
    RETURNING * INTO v_result;

    INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
    VALUES (
      p_business_id, auth.uid(), 'create_project_milestone', 'project_milestones', v_result.id,
      pg_catalog.jsonb_build_object(
        'project_id', p_project_id,
        'name', v_result.name,
        'planned_amount', v_result.planned_amount
      )
    );
  END IF;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_delete_project_milestone(
  p_business_id UUID,
  p_project_id UUID,
  p_milestone_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_has_issued BOOLEAN := FALSE;
  v_name TEXT;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to delete project billing milestones.';
  END IF;

  SELECT pm.name INTO v_name
  FROM public.project_milestones pm
  WHERE pm.business_id = p_business_id AND pm.project_id = p_project_id AND pm.id = p_milestone_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Billing milestone not found in active project.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.project_milestone_invoices pmi
    JOIN public.invoices i ON i.business_id = pmi.business_id AND i.id = pmi.invoice_id
    WHERE pmi.business_id = p_business_id
      AND pmi.milestone_id = p_milestone_id
      AND i.status = 'issued'
  ) INTO v_has_issued;

  IF v_has_issued THEN
    RAISE EXCEPTION 'Cannot delete a milestone linked to issued invoices.';
  END IF;

  DELETE FROM public.project_milestones
  WHERE business_id = p_business_id AND project_id = p_project_id AND id = p_milestone_id;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'delete_project_milestone', 'project_milestones', p_milestone_id,
    pg_catalog.jsonb_build_object('project_id', p_project_id, 'name', v_name)
  );

  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_reorder_project_milestones(
  p_business_id UUID,
  p_project_id UUID,
  p_ordered_milestone_ids UUID[]
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_idx INT := 0;
  v_ms_id UUID;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to reorder project billing milestones.';
  END IF;

  PERFORM 1 FROM public.projects p
  WHERE p.business_id = p_business_id AND p.id = p_project_id AND p.deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found in active business.';
  END IF;

  FOREACH v_ms_id IN ARRAY COALESCE(p_ordered_milestone_ids, ARRAY[]::UUID[])
  LOOP
    UPDATE public.project_milestones
    SET display_order = v_idx
    WHERE business_id = p_business_id
      AND project_id = p_project_id
      AND id = v_ms_id;
    v_idx := v_idx + 1;
  END LOOP;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'reorder_project_milestones', 'projects', p_project_id,
    pg_catalog.jsonb_build_object('milestone_count', v_idx)
  );

  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_link_invoice_to_milestone(
  p_business_id UUID,
  p_project_id UUID,
  p_milestone_id UUID,
  p_invoice_id UUID,
  p_allocated_amount NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.project_milestone_invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv public.invoices;
  v_set public.business_settings;
  v_decimals SMALLINT;
  v_existing_proj_id UUID;
  v_other_alloc NUMERIC(22, 4);
  v_alloc NUMERIC(22, 4);
  v_link public.project_milestone_invoices;
BEGIN
  IF NOT public.auth_is_module_enabled(p_business_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled for this business.';
  END IF;
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Insufficient permissions to link invoices to billing milestones.';
  END IF;

  PERFORM 1 FROM public.projects p
  WHERE p.business_id = p_business_id AND p.id = p_project_id AND p.deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found in active business.';
  END IF;

  PERFORM 1 FROM public.project_milestones pm
  WHERE pm.business_id = p_business_id AND pm.project_id = p_project_id AND pm.id = p_milestone_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Billing milestone not found in active project.';
  END IF;

  SELECT * INTO v_inv
  FROM public.invoices i
  WHERE i.business_id = p_business_id AND i.id = p_invoice_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found in active business.';
  END IF;
  IF v_inv.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled invoices cannot be linked to billing milestones.';
  END IF;

  SELECT pi.project_id INTO v_existing_proj_id
  FROM public.project_invoices pi
  WHERE pi.business_id = p_business_id AND pi.invoice_id = p_invoice_id;

  IF v_existing_proj_id IS NOT NULL AND v_existing_proj_id <> p_project_id THEN
    RAISE EXCEPTION 'This invoice is already linked to a different project.';
  END IF;

  IF v_existing_proj_id IS NULL THEN
    INSERT INTO public.project_invoices (business_id, project_id, invoice_id, notes, created_by)
    VALUES (p_business_id, p_project_id, p_invoice_id, NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), auth.uid());
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places, 2)
  INTO v_decimals
  FROM public.currencies c
  WHERE c.code = v_inv.transaction_currency;

  SELECT COALESCE(SUM(pmi.allocated_amount), 0)
  INTO v_other_alloc
  FROM public.project_milestone_invoices pmi
  WHERE pmi.business_id = p_business_id
    AND pmi.invoice_id = p_invoice_id
    AND pmi.milestone_id <> p_milestone_id;

  v_alloc := public.round_currency(
    COALESCE(p_allocated_amount, GREATEST(0, v_inv.grand_total - v_other_alloc)),
    COALESCE(v_decimals, 2),
    v_set.rounding_mode
  );

  IF v_alloc <= 0 THEN
    RAISE EXCEPTION 'Allocated invoice amount must be greater than zero.';
  END IF;
  IF (v_other_alloc + v_alloc) > v_inv.grand_total THEN
    RAISE EXCEPTION 'Total milestone allocations (%) cannot exceed the invoice amount (%).',
      (v_other_alloc + v_alloc), v_inv.grand_total;
  END IF;

  INSERT INTO public.project_milestone_invoices (
    business_id, project_id, milestone_id, invoice_id, allocated_amount, notes, created_by
  ) VALUES (
    p_business_id, p_project_id, p_milestone_id, p_invoice_id, v_alloc,
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), auth.uid()
  )
  ON CONFLICT (business_id, milestone_id, invoice_id)
  DO UPDATE SET
    allocated_amount = EXCLUDED.allocated_amount,
    notes = EXCLUDED.notes
  RETURNING * INTO v_link;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'link_invoice_to_milestone', 'project_milestone_invoices', v_link.id,
    pg_catalog.jsonb_build_object(
      'project_id', p_project_id,
      'milestone_id', p_milestone_id,
      'invoice_id', p_invoice_id,
      'allocated_amount', v_alloc
    )
  );

  RETURN v_link;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_unlink_invoice_from_milestone(
  p_business_id UUID,
  p_project_id UUID,
  p_milestone_id UUID,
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
    RAISE EXCEPTION 'Insufficient permissions to unlink invoices from billing milestones.';
  END IF;

  DELETE FROM public.project_milestone_invoices pmi
  WHERE pmi.business_id = p_business_id
    AND pmi.project_id = p_project_id
    AND pmi.milestone_id = p_milestone_id
    AND pmi.invoice_id = p_invoice_id
  RETURNING id INTO v_deleted_id;

  IF v_deleted_id IS NULL THEN
    RAISE EXCEPTION 'Milestone invoice allocation not found.';
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'unlink_invoice_from_milestone', 'project_milestone_invoices', v_deleted_id,
    pg_catalog.jsonb_build_object(
      'project_id', p_project_id,
      'milestone_id', p_milestone_id,
      'invoice_id', p_invoice_id
    )
  );

  RETURN TRUE;
END;
$$;

-- 8. Explicit least-privilege grants
REVOKE ALL ON FUNCTION public.rpc_create_project(
  UUID, TEXT, TEXT, UUID, TEXT, DATE, DATE, CHAR, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, DATE
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_create_project(
  UUID, TEXT, TEXT, UUID, TEXT, DATE, DATE, CHAR, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, DATE
) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_upsert_project_milestone(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, DATE, DATE, INT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_upsert_project_milestone(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, DATE, DATE, INT, TEXT
) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_delete_project_milestone(UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_delete_project_milestone(UUID, UUID, UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_reorder_project_milestones(UUID, UUID, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_reorder_project_milestones(UUID, UUID, UUID[]) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_link_invoice_to_milestone(UUID, UUID, UUID, UUID, NUMERIC, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_link_invoice_to_milestone(UUID, UUID, UUID, UUID, NUMERIC, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_unlink_invoice_from_milestone(UUID, UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_unlink_invoice_from_milestone(UUID, UUID, UUID, UUID) TO authenticated;

-- Keep unlink_project_invoice consistent: clean up milestone allocations on the same project/invoice
-- (Note: project_invoices unlink leaves invoices untouched in the Invoices ledger)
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

  DELETE FROM public.project_milestone_invoices pmi
  WHERE pmi.business_id = p_business_id AND pmi.project_id = p_project_id AND pmi.invoice_id = p_invoice_id;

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

REVOKE ALL ON FUNCTION public.rpc_unlink_project_invoice(UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_unlink_project_invoice(UUID, UUID, UUID) TO authenticated;
