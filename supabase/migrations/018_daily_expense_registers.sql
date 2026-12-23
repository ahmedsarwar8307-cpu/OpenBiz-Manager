-- OpenBiz Manager — Forward-Only Migration 018
-- Additive Daily Expenses Register table, source/register columns on public.expenses,
-- and atomic idempotent batch-save RPC.
-- Preserves all prior migrations (001–017) and existing expense records unchanged.

-- 1. Daily Expense Register header table (groups spreadsheet-entered daily rows
-- while every saved row lives canonically inside public.expenses).
CREATE TABLE IF NOT EXISTS public.daily_expense_registers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  register_date DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'saved' CHECK (status IN ('saved')),
  client_request_id TEXT,
  entry_count INTEGER NOT NULL DEFAULT 0 CHECK (entry_count >= 0),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_daily_expense_registers_business_date
  ON public.daily_expense_registers(business_id, register_date DESC, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_expense_registers_client_req
  ON public.daily_expense_registers(business_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_daily_expense_registers_updated_at ON public.daily_expense_registers;
CREATE TRIGGER trg_daily_expense_registers_updated_at
  BEFORE UPDATE ON public.daily_expense_registers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. Additive columns on public.expenses (backward compatible for all existing rows)
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'general';

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS daily_register_id UUID;

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS payee_name TEXT;

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS notes TEXT;

ALTER TABLE public.expenses
  DROP CONSTRAINT IF EXISTS chk_expenses_source;
ALTER TABLE public.expenses
  ADD CONSTRAINT chk_expenses_source
  CHECK (source IN ('general', 'daily_register'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_expenses_daily_register'
      AND conrelid = 'public.expenses'::regclass
  ) THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT fk_expenses_daily_register
      FOREIGN KEY (business_id, daily_register_id)
      REFERENCES public.daily_expense_registers(business_id, id)
      ON DELETE SET NULL (daily_register_id);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_expenses_business_source
  ON public.expenses(business_id, source, expense_date DESC);

CREATE INDEX IF NOT EXISTS idx_expenses_daily_register
  ON public.expenses(business_id, daily_register_id)
  WHERE daily_register_id IS NOT NULL;

-- 3. Row Level Security (forced, tenant-isolated, module- and permission-gated)
ALTER TABLE public.daily_expense_registers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_expense_registers FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS daily_expense_registers_select ON public.daily_expense_registers;
CREATE POLICY daily_expense_registers_select ON public.daily_expense_registers FOR SELECT
  USING (public.auth_has_business_access(business_id));

DROP POLICY IF EXISTS daily_expense_registers_insert ON public.daily_expense_registers;
CREATE POLICY daily_expense_registers_insert ON public.daily_expense_registers FOR INSERT
  WITH CHECK (
    public.auth_has_business_access(business_id)
    AND public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_permission(business_id, 'expenses.write')
  );

DROP POLICY IF EXISTS daily_expense_registers_update ON public.daily_expense_registers;
CREATE POLICY daily_expense_registers_update ON public.daily_expense_registers FOR UPDATE
  USING (
    public.auth_has_business_access(business_id)
    AND public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_permission(business_id, 'expenses.write')
  )
  WITH CHECK (
    public.auth_has_business_access(business_id)
    AND public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_permission(business_id, 'expenses.write')
  );

DROP POLICY IF EXISTS daily_expense_registers_delete ON public.daily_expense_registers;
CREATE POLICY daily_expense_registers_delete ON public.daily_expense_registers FOR DELETE
  USING (FALSE);

-- 4. Atomic, idempotent batch save for a daily expense register and its canonical expense rows
CREATE OR REPLACE FUNCTION public.rpc_save_daily_expense_register(
  p_business_id UUID,
  p_register_date DATE,
  p_rows JSONB,
  p_notes TEXT DEFAULT NULL,
  p_client_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_set public.business_settings;
  v_decimals SMALLINT;
  v_clean_req_id TEXT;
  v_existing_reg public.daily_expense_registers;
  v_existing_exps JSONB;
  v_reg public.daily_expense_registers;
  v_row JSONB;
  v_idx INT := 0;
  v_row_date DATE;
  v_cat_id UUID;
  v_desc TEXT;
  v_payee TEXT;
  v_amount NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_method TEXT;
  v_ref TEXT;
  v_note TEXT;
  v_doc_no TEXT;
  v_exp public.expenses;
  v_inserted_exps JSONB := '[]'::JSONB;
  v_total NUMERIC(28, 8) := 0;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant', 'manager'])
     AND NOT public.auth_has_permission(p_business_id, 'expenses.write') THEN
    RAISE EXCEPTION 'Unauthorized to record daily expenses.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'expenses') THEN
    RAISE EXCEPTION 'Expenses module is disabled for this business.';
  END IF;
  IF p_register_date IS NULL THEN
    RAISE EXCEPTION 'Register date is required.';
  END IF;
  IF p_rows IS NULL OR pg_catalog.jsonb_typeof(p_rows) <> 'array' OR pg_catalog.jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'Add at least one expense row before saving.';
  END IF;

  v_clean_req_id := NULLIF(pg_catalog.btrim(COALESCE(p_client_request_id, '')), '');

  -- Idempotency check: prevent duplicate entries on retries
  IF v_clean_req_id IS NOT NULL THEN
    SELECT * INTO v_existing_reg
    FROM public.daily_expense_registers r
    WHERE r.business_id = p_business_id AND r.client_request_id = v_clean_req_id;

    IF FOUND THEN
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) ORDER BY e.created_at ASC, e.document_number ASC), '[]'::JSONB)
      INTO v_existing_exps
      FROM public.expenses e
      WHERE e.business_id = p_business_id AND e.daily_register_id = v_existing_reg.id;

      RETURN pg_catalog.jsonb_build_object(
        'register', pg_catalog.to_jsonb(v_existing_reg),
        'expenses', v_existing_exps,
        'idempotent_replay', TRUE
      );
    END IF;
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business not found.';
  END IF;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places, 2)
  INTO v_decimals
  FROM public.currencies c
  WHERE c.code = v_biz.default_currency;

  -- Pass 1: Validate every row before inserting any record (all-or-nothing)
  FOR v_row IN SELECT * FROM pg_catalog.jsonb_array_elements(p_rows)
  LOOP
    v_idx := v_idx + 1;
    v_desc := pg_catalog.btrim(COALESCE(v_row->>'description', ''));
    IF pg_catalog.char_length(v_desc) = 0 THEN
      RAISE EXCEPTION 'Row %: Description is required.', v_idx;
    END IF;

    BEGIN
      v_cat_id := (v_row->>'categoryId')::UUID;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Row %: Valid expense category is required.', v_idx;
    END;

    IF NOT EXISTS (
      SELECT 1 FROM public.expense_categories ec
      WHERE ec.business_id = p_business_id AND ec.id = v_cat_id AND ec.is_active = TRUE
    ) THEN
      RAISE EXCEPTION 'Row %: Expense category not found in active business.', v_idx;
    END IF;

    BEGIN
      v_amount := public.round_currency((v_row->>'amount')::NUMERIC, v_decimals, v_set.rounding_mode);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Row %: Amount must be a valid number.', v_idx;
    END;

    IF v_amount IS NULL OR v_amount <= 0 THEN
      RAISE EXCEPTION 'Row %: Amount must be greater than zero.', v_idx;
    END IF;

    v_method := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(v_row->>'paymentMethod', '')), ''), 'cash');
    IF v_method NOT IN ('bank_transfer', 'cash', 'card', 'cheque', 'online', 'other') THEN
      RAISE EXCEPTION 'Row %: Unsupported payment method (%).', v_idx, v_method;
    END IF;

    BEGIN
      v_row_date := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(v_row->>'expenseDate', '')), '')::DATE, p_register_date);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Row %: Expense date must be a valid YYYY-MM-DD date.', v_idx;
    END;
  END LOOP;

  -- Pass 2: Create register header and canonical expense rows atomically
  INSERT INTO public.daily_expense_registers (
    business_id, register_date, currency, notes, status, client_request_id, entry_count, created_by
  ) VALUES (
    p_business_id, p_register_date, v_biz.default_currency,
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), 'saved', v_clean_req_id,
    pg_catalog.jsonb_array_length(p_rows), auth.uid()
  )
  RETURNING * INTO v_reg;

  FOR v_row IN SELECT * FROM pg_catalog.jsonb_array_elements(p_rows)
  LOOP
    v_desc := pg_catalog.btrim(COALESCE(v_row->>'description', ''));
    v_cat_id := (v_row->>'categoryId')::UUID;
    v_payee := NULLIF(pg_catalog.btrim(COALESCE(v_row->>'payeeName', '')), '');
    v_amount := public.round_currency((v_row->>'amount')::NUMERIC, v_decimals, v_set.rounding_mode);
    v_base_amt := v_amount;
    v_method := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(v_row->>'paymentMethod', '')), ''), 'cash');
    v_ref := NULLIF(pg_catalog.btrim(COALESCE(v_row->>'referenceNo', '')), '');
    v_note := NULLIF(pg_catalog.btrim(COALESCE(v_row->>'notes', '')), '');
    v_row_date := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(v_row->>'expenseDate', '')), '')::DATE, p_register_date);

    v_doc_no := public.next_document_number(p_business_id, 'expense');

    INSERT INTO public.expenses (
      business_id, document_number, category_id, party_id, expense_date,
      payment_method, reference_no, transaction_currency, base_currency, exchange_rate,
      subtotal, tax_rate_id, tax_rate_name, tax_amount, total_amount, base_total_amount,
      description, receipt_file_name, receipt_storage_path, status,
      source, daily_register_id, payee_name, notes, created_by
    ) VALUES (
      p_business_id, v_doc_no, v_cat_id, NULL, v_row_date,
      v_method, v_ref, v_biz.default_currency, v_biz.default_currency, 1,
      v_amount, NULL, NULL, 0, v_amount, v_base_amt,
      v_desc, NULL, NULL, 'recorded',
      'daily_register', v_reg.id, v_payee, v_note, auth.uid()
    )
    RETURNING * INTO v_exp;

    v_total := v_total + v_amount;
    v_inserted_exps := v_inserted_exps || pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(v_exp));
  END LOOP;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'save_daily_expense_register', 'daily_expense_registers', v_reg.id,
    pg_catalog.jsonb_build_object(
      'register_date', v_reg.register_date,
      'entry_count', v_reg.entry_count,
      'currency', v_reg.currency,
      'total_amount', public.round_currency(v_total, v_decimals, v_set.rounding_mode)
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'register', pg_catalog.to_jsonb(v_reg),
    'expenses', v_inserted_exps,
    'idempotent_replay', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_save_daily_expense_register(UUID, DATE, JSONB, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_save_daily_expense_register(UUID, DATE, JSONB, TEXT, TEXT) TO authenticated;
