-- OpenBiz Manager — Forward-Only Migration 20261226000300
-- Phase 3: Cash & Bank Accounts, Immutable Source-Linked Movements, Transfers, and Bank Reconciliation.
-- IMPORTANT: Expense source linking reads public.expenses.total_amount (actual production column).
--            Partial unique index on (business_id, source_type, source_id) WHERE status = 'posted'
--            prevents duplicate posting from retries or double-entry.

INSERT INTO public.role_permissions (business_id, role_key, permission_key, is_allowed)
SELECT b.id, r.role_key, 'cash_bank.write', r.allowed
FROM public.businesses b
CROSS JOIN (VALUES
  ('owner', TRUE),
  ('admin', TRUE),
  ('manager', TRUE),
  ('accountant', TRUE),
  ('salesperson', FALSE),
  ('viewer', FALSE)
) AS r(role_key, allowed)
ON CONFLICT (business_id, role_key, permission_key) DO NOTHING;

-- 1. Cash & Bank Accounts
CREATE TABLE IF NOT EXISTS public.cash_bank_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(name)) > 0),
  account_type TEXT NOT NULL CHECK (account_type IN ('cash', 'bank')),
  currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  institution_name TEXT,
  account_number_last4 TEXT,
  opening_balance NUMERIC(22, 4) NOT NULL DEFAULT 0,
  opening_balance_date DATE NOT NULL DEFAULT CURRENT_DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, name),
  UNIQUE (business_id, id)
);

DROP TRIGGER IF EXISTS trg_cash_bank_accounts_updated_at ON public.cash_bank_accounts;
CREATE TRIGGER trg_cash_bank_accounts_updated_at
  BEFORE UPDATE ON public.cash_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.cash_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_bank_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_bank_accounts_select ON public.cash_bank_accounts;
CREATE POLICY cash_bank_accounts_select ON public.cash_bank_accounts FOR SELECT TO authenticated USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS cash_bank_accounts_insert ON public.cash_bank_accounts;
CREATE POLICY cash_bank_accounts_insert ON public.cash_bank_accounts FOR INSERT TO authenticated WITH CHECK (public.auth_has_permission(business_id, 'cash_bank.write') AND public.auth_is_module_enabled(business_id, 'cash_bank'));
DROP POLICY IF EXISTS cash_bank_accounts_update ON public.cash_bank_accounts;
CREATE POLICY cash_bank_accounts_update ON public.cash_bank_accounts FOR UPDATE TO authenticated USING (public.auth_has_permission(business_id, 'cash_bank.write')) WITH CHECK (public.auth_has_permission(business_id, 'cash_bank.write'));
DROP POLICY IF EXISTS cash_bank_accounts_delete ON public.cash_bank_accounts;
CREATE POLICY cash_bank_accounts_delete ON public.cash_bank_accounts FOR DELETE TO authenticated USING (FALSE);

-- 2. Immutable Cash & Bank Movements Ledger
CREATE TABLE IF NOT EXISTS public.cash_bank_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  account_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  movement_date DATE NOT NULL DEFAULT CURRENT_DATE,
  movement_type TEXT NOT NULL CHECK (
    movement_type IN (
      'opening_balance',
      'receipt',
      'refund_out',
      'vendor_payment',
      'vendor_refund_in',
      'expense',
      'deposit',
      'withdrawal',
      'transfer_out',
      'transfer_in',
      'adjustment'
    )
  ),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  amount NUMERIC(22, 4) NOT NULL CHECK (amount > 0),
  signed_amount NUMERIC(22, 4) NOT NULL CHECK (signed_amount <> 0),
  description TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(description)) > 0),
  reference_no TEXT,
  source_type TEXT CHECK (source_type IS NULL OR source_type IN ('customer_payment', 'payment_refund', 'vendor_payment', 'vendor_refund', 'expense')),
  source_id UUID,
  transfer_group_id UUID,
  idempotency_key TEXT,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, account_id) REFERENCES public.cash_bank_accounts(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, document_number),
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cb_movements_idempotency
  ON public.cash_bank_movements(business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_cb_movements_source_unique
  ON public.cash_bank_movements(business_id, source_type, source_id)
  WHERE source_type IS NOT NULL AND source_id IS NOT NULL AND status = 'posted';

ALTER TABLE public.cash_bank_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_bank_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_bank_movements_select ON public.cash_bank_movements;
CREATE POLICY cash_bank_movements_select ON public.cash_bank_movements FOR SELECT TO authenticated USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS cash_bank_movements_insert ON public.cash_bank_movements;
CREATE POLICY cash_bank_movements_insert ON public.cash_bank_movements FOR INSERT TO authenticated WITH CHECK (public.auth_has_permission(business_id, 'cash_bank.write') AND public.auth_is_module_enabled(business_id, 'cash_bank'));
DROP POLICY IF EXISTS cash_bank_movements_update ON public.cash_bank_movements;
CREATE POLICY cash_bank_movements_update ON public.cash_bank_movements FOR UPDATE TO authenticated USING (public.auth_has_permission(business_id, 'cash_bank.write')) WITH CHECK (public.auth_has_permission(business_id, 'cash_bank.write'));
DROP POLICY IF EXISTS cash_bank_movements_delete ON public.cash_bank_movements;
CREATE POLICY cash_bank_movements_delete ON public.cash_bank_movements FOR DELETE TO authenticated USING (FALSE);

-- 3. Bank Reconciliation Sessions & Statement Lines
CREATE TABLE IF NOT EXISTS public.bank_reconciliation_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  account_id UUID NOT NULL,
  statement_date DATE NOT NULL,
  statement_closing_balance NUMERIC(22, 4) NOT NULL,
  book_balance NUMERIC(22, 4) NOT NULL DEFAULT 0,
  matched_balance NUMERIC(22, 4) NOT NULL DEFAULT 0,
  difference_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized')),
  finalized_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, account_id) REFERENCES public.cash_bank_accounts(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, id)
);

CREATE TABLE IF NOT EXISTS public.bank_statement_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  session_id UUID NOT NULL,
  line_date DATE NOT NULL,
  description TEXT NOT NULL,
  reference_no TEXT,
  signed_amount NUMERIC(22, 4) NOT NULL,
  matched_movement_id UUID,
  FOREIGN KEY (business_id, session_id) REFERENCES public.bank_reconciliation_sessions(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, matched_movement_id) REFERENCES public.cash_bank_movements(business_id, id) ON DELETE SET NULL (matched_movement_id),
  UNIQUE (business_id, id)
);

ALTER TABLE public.bank_reconciliation_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_reconciliation_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bank_reconciliation_sessions_select ON public.bank_reconciliation_sessions;
CREATE POLICY bank_reconciliation_sessions_select ON public.bank_reconciliation_sessions FOR SELECT TO authenticated USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS bank_reconciliation_sessions_insert ON public.bank_reconciliation_sessions;
CREATE POLICY bank_reconciliation_sessions_insert ON public.bank_reconciliation_sessions FOR INSERT TO authenticated WITH CHECK (public.auth_has_permission(business_id, 'cash_bank.write') AND public.auth_is_module_enabled(business_id, 'cash_bank'));
DROP POLICY IF EXISTS bank_reconciliation_sessions_update ON public.bank_reconciliation_sessions;
CREATE POLICY bank_reconciliation_sessions_update ON public.bank_reconciliation_sessions FOR UPDATE TO authenticated USING (public.auth_has_permission(business_id, 'cash_bank.write')) WITH CHECK (public.auth_has_permission(business_id, 'cash_bank.write'));
DROP POLICY IF EXISTS bank_reconciliation_sessions_delete ON public.bank_reconciliation_sessions;
CREATE POLICY bank_reconciliation_sessions_delete ON public.bank_reconciliation_sessions FOR DELETE TO authenticated USING (FALSE);

ALTER TABLE public.bank_statement_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_statement_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bank_statement_lines_select ON public.bank_statement_lines;
CREATE POLICY bank_statement_lines_select ON public.bank_statement_lines FOR SELECT TO authenticated USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS bank_statement_lines_insert ON public.bank_statement_lines;
CREATE POLICY bank_statement_lines_insert ON public.bank_statement_lines FOR INSERT TO authenticated WITH CHECK (public.auth_has_permission(business_id, 'cash_bank.write') AND public.auth_is_module_enabled(business_id, 'cash_bank'));
DROP POLICY IF EXISTS bank_statement_lines_update ON public.bank_statement_lines;
CREATE POLICY bank_statement_lines_update ON public.bank_statement_lines FOR UPDATE TO authenticated USING (public.auth_has_permission(business_id, 'cash_bank.write')) WITH CHECK (public.auth_has_permission(business_id, 'cash_bank.write'));
DROP POLICY IF EXISTS bank_statement_lines_delete ON public.bank_statement_lines;
CREATE POLICY bank_statement_lines_delete ON public.bank_statement_lines FOR DELETE TO authenticated USING (FALSE);

-- 4. Authoritative Account Balance View (security_invoker = true)
CREATE OR REPLACE VIEW public.v_cash_bank_account_balances
WITH (security_invoker = true) AS
SELECT
  a.business_id,
  a.id AS account_id,
  a.name,
  a.account_type,
  a.currency,
  a.opening_balance,
  COALESCE(SUM(CASE WHEN m.status = 'posted' THEN m.signed_amount ELSE 0 END), 0)::NUMERIC(22, 4) AS movement_net,
  (a.opening_balance + COALESCE(SUM(CASE WHEN m.status = 'posted' THEN m.signed_amount ELSE 0 END), 0))::NUMERIC(22, 4) AS current_balance
FROM public.cash_bank_accounts a
LEFT JOIN public.cash_bank_movements m ON m.account_id = a.id AND m.business_id = a.business_id
GROUP BY a.business_id, a.id, a.name, a.account_type, a.currency, a.opening_balance;

-- 5. Source-linked idempotent Cash & Bank sync RPC (uses expenses.total_amount!)
CREATE OR REPLACE FUNCTION public.rpc_sync_source_cash_movement(
  p_business_id UUID,
  p_account_id UUID,
  p_source_type TEXT,
  p_source_id UUID,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.cash_bank_movements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.cash_bank_movements;
  v_acc public.cash_bank_accounts;
  v_amt NUMERIC(22, 4);
  v_curr CHAR(3);
  v_date DATE;
  v_desc TEXT;
  v_ref TEXT;
  v_mtype TEXT;
  v_dir TEXT;
  v_doc_no TEXT;
  v_row public.cash_bank_movements;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'cash_bank.write') THEN
    RAISE EXCEPTION 'Permission denied: cash_bank.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'cash_bank') THEN
    RAISE EXCEPTION 'Cash & Bank module is disabled.';
  END IF;

  SELECT * INTO v_existing FROM public.cash_bank_movements
  WHERE business_id = p_business_id AND source_type = p_source_type AND source_id = p_source_id AND status = 'posted';
  IF FOUND THEN RETURN v_existing; END IF;

  SELECT * INTO v_acc FROM public.cash_bank_accounts WHERE id = p_account_id AND business_id = p_business_id AND is_active = TRUE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active Cash & Bank account not found in business.'; END IF;

  IF p_source_type = 'customer_payment' THEN
    SELECT p.amount, p.transaction_currency, p.payment_date, 'Customer Payment ' || p.document_number, p.reference_no
    INTO v_amt, v_curr, v_date, v_desc, v_ref
    FROM public.payments p WHERE p.id = p_source_id AND p.business_id = p_business_id AND p.status = 'recorded';
    v_mtype := 'receipt'; v_dir := 'in';
  ELSIF p_source_type = 'payment_refund' THEN
    SELECT r.amount, p.transaction_currency, r.refund_date, 'Customer Refund ' || r.refund_number, r.reference_no
    INTO v_amt, v_curr, v_date, v_desc, v_ref
    FROM public.payment_refunds r
    JOIN public.payments p ON p.id = r.original_payment_id AND p.business_id = r.business_id
    WHERE r.id = p_source_id AND r.business_id = p_business_id AND r.status = 'recorded';
    v_mtype := 'refund_out'; v_dir := 'out';
  ELSIF p_source_type = 'vendor_payment' THEN
    SELECT vp.amount, vp.transaction_currency, vp.payment_date, 'Vendor Payment ' || vp.document_number, vp.reference_no
    INTO v_amt, v_curr, v_date, v_desc, v_ref
    FROM public.vendor_payments vp WHERE vp.id = p_source_id AND vp.business_id = p_business_id AND vp.status = 'recorded';
    v_mtype := 'vendor_payment'; v_dir := 'out';
  ELSIF p_source_type = 'vendor_refund' THEN
    SELECT vr.amount, vp.transaction_currency, vr.refund_date, 'Vendor Refund ' || vr.refund_number, vr.reference_no
    INTO v_amt, v_curr, v_date, v_desc, v_ref
    FROM public.vendor_payment_refunds vr
    JOIN public.vendor_payments vp ON vp.id = vr.original_vendor_payment_id AND vp.business_id = vr.business_id
    WHERE vr.id = p_source_id AND vr.business_id = p_business_id AND vr.status = 'recorded';
    v_mtype := 'vendor_refund_in'; v_dir := 'in';
  ELSIF p_source_type = 'expense' THEN
    -- Uses actual production expenses.total_amount column
    SELECT e.total_amount, e.transaction_currency, e.expense_date, 'Expense ' || e.document_number || ': ' || e.description, e.reference_no
    INTO v_amt, v_curr, v_date, v_desc, v_ref
    FROM public.expenses e WHERE e.id = p_source_id AND e.business_id = p_business_id AND e.status = 'recorded';
    v_mtype := 'expense'; v_dir := 'out';
  ELSE
    RAISE EXCEPTION 'Unsupported source type: %.', p_source_type;
  END IF;

  IF v_amt IS NULL THEN
    RAISE EXCEPTION 'Active source transaction (% / %) not found.', p_source_type, p_source_id;
  END IF;
  IF v_curr <> v_acc.currency THEN
    RAISE EXCEPTION 'Currency mismatch: transaction currency (%) does not match account currency (%).', v_curr, v_acc.currency;
  END IF;

  INSERT INTO public.document_sequences (business_id, document_type, prefix, next_number, padding, reset_policy)
  VALUES (p_business_id, 'cash_movement', 'CASH-', 1, 4, 'yearly')
  ON CONFLICT (business_id, document_type) DO NOTHING;

  v_doc_no := public.next_document_number(p_business_id, 'cash_movement');

  INSERT INTO public.cash_bank_movements (
    business_id, account_id, document_number, movement_date, movement_type, direction,
    currency, amount, signed_amount, description, reference_no,
    source_type, source_id, idempotency_key, created_by
  ) VALUES (
    p_business_id, p_account_id, v_doc_no, v_date, v_mtype, v_dir,
    v_curr, v_amt, CASE WHEN v_dir = 'in' THEN v_amt ELSE -v_amt END, v_desc, v_ref,
    p_source_type, p_source_id,
    COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), ''), p_source_type || ':' || p_source_id::TEXT),
    auth.uid()
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'sync_source_cash_movement', 'cash_bank_movements', v_row.id,
    pg_catalog.jsonb_build_object('source_type', p_source_type, 'source_id', p_source_id, 'amount', v_amt, 'direction', v_dir));

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_sync_source_cash_movement(UUID, UUID, TEXT, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_sync_source_cash_movement(UUID, UUID, TEXT, UUID, TEXT) TO authenticated;

-- 6. Paired same-currency internal transfer RPC
CREATE OR REPLACE FUNCTION public.rpc_transfer_cash_bank(
  p_business_id UUID,
  p_from_account_id UUID,
  p_to_account_id UUID,
  p_transfer_date DATE,
  p_amount NUMERIC,
  p_description TEXT,
  p_reference_no TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_from public.cash_bank_accounts;
  v_to public.cash_bank_accounts;
  v_group_id UUID := gen_random_uuid();
  v_existing UUID;
  v_out_no TEXT;
  v_in_no TEXT;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'cash_bank.write') THEN
    RAISE EXCEPTION 'Permission denied: cash_bank.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'cash_bank') THEN
    RAISE EXCEPTION 'Cash & Bank module is disabled.';
  END IF;
  IF p_from_account_id = p_to_account_id THEN
    RAISE EXCEPTION 'Source and destination accounts must differ.';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Transfer amount must be greater than zero.';
  END IF;
  IF p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN
    SELECT transfer_group_id INTO v_existing FROM public.cash_bank_movements
    WHERE business_id = p_business_id AND idempotency_key = pg_catalog.btrim(p_idempotency_key) || ':out';
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_from FROM public.cash_bank_accounts WHERE id = p_from_account_id AND business_id = p_business_id AND is_active = TRUE;
  SELECT * INTO v_to FROM public.cash_bank_accounts WHERE id = p_to_account_id AND business_id = p_business_id AND is_active = TRUE;
  IF v_from.id IS NULL OR v_to.id IS NULL THEN
    RAISE EXCEPTION 'Both source and destination accounts must be active in this business.';
  END IF;
  IF v_from.currency <> v_to.currency THEN
    RAISE EXCEPTION 'Cross-currency transfers require explicit FX conversion; accounts must share currency (% vs %).', v_from.currency, v_to.currency;
  END IF;

  INSERT INTO public.document_sequences (business_id, document_type, prefix, next_number, padding, reset_policy)
  VALUES (p_business_id, 'cash_movement', 'CASH-', 1, 4, 'yearly')
  ON CONFLICT (business_id, document_type) DO NOTHING;

  v_out_no := public.next_document_number(p_business_id, 'cash_movement');
  v_in_no := public.next_document_number(p_business_id, 'cash_movement');

  INSERT INTO public.cash_bank_movements (
    business_id, account_id, document_number, movement_date, movement_type, direction,
    currency, amount, signed_amount, description, reference_no, transfer_group_id, idempotency_key, created_by
  ) VALUES
    (p_business_id, p_from_account_id, v_out_no, COALESCE(p_transfer_date, CURRENT_DATE), 'transfer_out', 'out',
     v_from.currency, p_amount, -p_amount, pg_catalog.btrim(p_description), p_reference_no, v_group_id,
     CASE WHEN p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN pg_catalog.btrim(p_idempotency_key) || ':out' ELSE NULL END, auth.uid()),
    (p_business_id, p_to_account_id, v_in_no, COALESCE(p_transfer_date, CURRENT_DATE), 'transfer_in', 'in',
     v_to.currency, p_amount, p_amount, pg_catalog.btrim(p_description), p_reference_no, v_group_id,
     CASE WHEN p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN pg_catalog.btrim(p_idempotency_key) || ':in' ELSE NULL END, auth.uid());

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'transfer_cash_bank', 'cash_bank_movements', v_group_id,
    pg_catalog.jsonb_build_object('from', p_from_account_id, 'to', p_to_account_id, 'amount', p_amount, 'currency', v_from.currency));

  RETURN v_group_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_transfer_cash_bank(UUID, UUID, UUID, DATE, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_transfer_cash_bank(UUID, UUID, UUID, DATE, NUMERIC, TEXT, TEXT, TEXT) TO authenticated;

-- 7. Account management, manual movements, safe voiding, and bank reconciliation RPCs
CREATE OR REPLACE FUNCTION public.rpc_upsert_cash_bank_account(
  p_business_id UUID,
  p_account_id UUID,
  p_name TEXT,
  p_account_type TEXT,
  p_currency CHAR(3),
  p_institution_name TEXT,
  p_account_number_last4 TEXT,
  p_opening_balance NUMERIC,
  p_opening_balance_date DATE,
  p_is_active BOOLEAN
)
RETURNS public.cash_bank_accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.cash_bank_accounts;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'cash_bank.write') THEN
    RAISE EXCEPTION 'Permission denied: cash_bank.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'cash_bank') THEN
    RAISE EXCEPTION 'Cash & Bank module is disabled.';
  END IF;
  IF p_account_type NOT IN ('cash', 'bank') THEN
    RAISE EXCEPTION 'Invalid account type: %.', p_account_type;
  END IF;

  IF p_account_id IS NULL THEN
    INSERT INTO public.cash_bank_accounts (
      business_id, name, account_type, currency, institution_name, account_number_last4,
      opening_balance, opening_balance_date, is_active
    ) VALUES (
      p_business_id, pg_catalog.btrim(p_name), p_account_type, pg_catalog.upper(pg_catalog.btrim(p_currency)),
      NULLIF(pg_catalog.btrim(COALESCE(p_institution_name, '')), ''),
      NULLIF(pg_catalog.btrim(COALESCE(p_account_number_last4, '')), ''),
      COALESCE(p_opening_balance, 0), COALESCE(p_opening_balance_date, CURRENT_DATE), COALESCE(p_is_active, TRUE)
    ) RETURNING * INTO v_row;
  ELSE
    UPDATE public.cash_bank_accounts
    SET name = pg_catalog.btrim(p_name),
        account_type = p_account_type,
        institution_name = NULLIF(pg_catalog.btrim(COALESCE(p_institution_name, '')), ''),
        account_number_last4 = NULLIF(pg_catalog.btrim(COALESCE(p_account_number_last4, '')), ''),
        opening_balance = COALESCE(p_opening_balance, opening_balance),
        opening_balance_date = COALESCE(p_opening_balance_date, opening_balance_date),
        is_active = COALESCE(p_is_active, is_active)
    WHERE id = p_account_id AND business_id = p_business_id
    RETURNING * INTO v_row;
    IF NOT FOUND THEN RAISE EXCEPTION 'Cash & Bank account not found.'; END IF;
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'upsert_cash_bank_account', 'cash_bank_accounts', v_row.id,
    pg_catalog.jsonb_build_object('name', v_row.name, 'account_type', v_row.account_type, 'currency', v_row.currency));

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_upsert_cash_bank_account(UUID, UUID, TEXT, TEXT, CHAR(3), TEXT, TEXT, NUMERIC, DATE, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_upsert_cash_bank_account(UUID, UUID, TEXT, TEXT, CHAR(3), TEXT, TEXT, NUMERIC, DATE, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_record_cash_bank_movement(
  p_business_id UUID,
  p_account_id UUID,
  p_movement_date DATE,
  p_movement_type TEXT,
  p_direction TEXT,
  p_amount NUMERIC,
  p_description TEXT,
  p_reference_no TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.cash_bank_movements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.cash_bank_movements;
  v_acc public.cash_bank_accounts;
  v_dir TEXT;
  v_doc_no TEXT;
  v_row public.cash_bank_movements;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'cash_bank.write') THEN
    RAISE EXCEPTION 'Permission denied: cash_bank.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'cash_bank') THEN
    RAISE EXCEPTION 'Cash & Bank module is disabled.';
  END IF;
  IF p_movement_type NOT IN ('deposit', 'withdrawal', 'adjustment') THEN
    RAISE EXCEPTION 'Unsupported manual movement type: %.', p_movement_type;
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Movement amount must be greater than zero.';
  END IF;
  IF p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN
    SELECT * INTO v_existing FROM public.cash_bank_movements
    WHERE business_id = p_business_id AND idempotency_key = pg_catalog.btrim(p_idempotency_key);
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_acc FROM public.cash_bank_accounts WHERE id = p_account_id AND business_id = p_business_id AND is_active = TRUE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active Cash & Bank account not found.'; END IF;

  v_dir := CASE
    WHEN p_movement_type = 'deposit' THEN 'in'
    WHEN p_movement_type = 'withdrawal' THEN 'out'
    ELSE COALESCE(NULLIF(p_direction, ''), 'in')
  END;
  IF v_dir NOT IN ('in', 'out') THEN
    RAISE EXCEPTION 'Direction must be in or out.';
  END IF;

  INSERT INTO public.document_sequences (business_id, document_type, prefix, next_number, padding, reset_policy)
  VALUES (p_business_id, 'cash_movement', 'CASH-', 1, 4, 'yearly')
  ON CONFLICT (business_id, document_type) DO NOTHING;

  v_doc_no := public.next_document_number(p_business_id, 'cash_movement');

  INSERT INTO public.cash_bank_movements (
    business_id, account_id, document_number, movement_date, movement_type, direction,
    currency, amount, signed_amount, description, reference_no, idempotency_key, created_by
  ) VALUES (
    p_business_id, v_acc.id, v_doc_no, COALESCE(p_movement_date, CURRENT_DATE), p_movement_type, v_dir,
    v_acc.currency, p_amount, CASE WHEN v_dir = 'in' THEN p_amount ELSE -p_amount END,
    pg_catalog.btrim(p_description), NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), ''), auth.uid()
  ) RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'record_cash_bank_movement', 'cash_bank_movements', v_row.id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'movement_type', p_movement_type, 'amount', p_amount, 'direction', v_dir));

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_record_cash_bank_movement(UUID, UUID, DATE, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_record_cash_bank_movement(UUID, UUID, DATE, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_void_cash_bank_movement(
  p_business_id UUID,
  p_movement_id UUID,
  p_reason TEXT
)
RETURNS public.cash_bank_movements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_mov public.cash_bank_movements;
  v_source_active BOOLEAN := FALSE;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'cash_bank.write') THEN
    RAISE EXCEPTION 'Permission denied: cash_bank.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'cash_bank') THEN
    RAISE EXCEPTION 'Cash & Bank module is disabled.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;

  SELECT * INTO v_mov FROM public.cash_bank_movements WHERE id = p_movement_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cash & Bank movement not found.'; END IF;
  IF v_mov.status = 'voided' THEN RAISE EXCEPTION 'Cash & Bank movement is already voided.'; END IF;

  -- Block manual voiding while the linked source transaction is still active
  IF v_mov.source_type IS NOT NULL AND v_mov.source_id IS NOT NULL THEN
    IF v_mov.source_type = 'customer_payment' THEN
      SELECT EXISTS(SELECT 1 FROM public.payments WHERE id = v_mov.source_id AND business_id = p_business_id AND status = 'recorded') INTO v_source_active;
    ELSIF v_mov.source_type = 'payment_refund' THEN
      SELECT EXISTS(SELECT 1 FROM public.payment_refunds WHERE id = v_mov.source_id AND business_id = p_business_id AND status = 'recorded') INTO v_source_active;
    ELSIF v_mov.source_type = 'vendor_payment' THEN
      SELECT EXISTS(SELECT 1 FROM public.vendor_payments WHERE id = v_mov.source_id AND business_id = p_business_id AND status = 'recorded') INTO v_source_active;
    ELSIF v_mov.source_type = 'vendor_refund' THEN
      SELECT EXISTS(SELECT 1 FROM public.vendor_payment_refunds WHERE id = v_mov.source_id AND business_id = p_business_id AND status = 'recorded') INTO v_source_active;
    ELSIF v_mov.source_type = 'expense' THEN
      SELECT EXISTS(SELECT 1 FROM public.expenses WHERE id = v_mov.source_id AND business_id = p_business_id AND status = 'recorded') INTO v_source_active;
    END IF;
    IF v_source_active THEN
      RAISE EXCEPTION 'Cannot manually void a source-linked cash movement while the source % is still active. Void/reverse the source transaction first.', v_mov.source_type;
    END IF;
  END IF;

  IF v_mov.transfer_group_id IS NOT NULL THEN
    UPDATE public.cash_bank_movements
    SET status = 'voided', voided_at = now(), void_reason = pg_catalog.btrim(p_reason)
    WHERE business_id = p_business_id AND transfer_group_id = v_mov.transfer_group_id AND status = 'posted';
    SELECT * INTO v_mov FROM public.cash_bank_movements WHERE id = v_mov.id;
  ELSE
    UPDATE public.cash_bank_movements
    SET status = 'voided', voided_at = now(), void_reason = pg_catalog.btrim(p_reason)
    WHERE id = v_mov.id RETURNING * INTO v_mov;
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'void_cash_bank_movement', 'cash_bank_movements', v_mov.id,
    pg_catalog.jsonb_build_object('document_number', v_mov.document_number, 'transfer_group_id', v_mov.transfer_group_id, 'reason', pg_catalog.btrim(p_reason)));

  RETURN v_mov;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_void_cash_bank_movement(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_void_cash_bank_movement(UUID, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_create_bank_reconciliation(
  p_business_id UUID,
  p_account_id UUID,
  p_statement_date DATE,
  p_statement_closing_balance NUMERIC,
  p_lines JSONB,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.bank_reconciliation_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_acc public.cash_bank_accounts;
  v_book NUMERIC(22, 4);
  v_diff NUMERIC(22, 4);
  v_sess public.bank_reconciliation_sessions;
  v_elem JSONB;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'cash_bank.write') THEN
    RAISE EXCEPTION 'Permission denied: cash_bank.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'cash_bank') THEN
    RAISE EXCEPTION 'Cash & Bank module is disabled.';
  END IF;

  SELECT * INTO v_acc FROM public.cash_bank_accounts WHERE id = p_account_id AND business_id = p_business_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cash & Bank account not found.'; END IF;

  SELECT v_acc.opening_balance + COALESCE(SUM(m.signed_amount), 0) INTO v_book
  FROM public.cash_bank_movements m
  WHERE m.business_id = p_business_id AND m.account_id = v_acc.id AND m.status = 'posted' AND m.movement_date <= p_statement_date;

  v_diff := p_statement_closing_balance - COALESCE(v_book, v_acc.opening_balance);

  INSERT INTO public.bank_reconciliation_sessions (
    business_id, account_id, statement_date, statement_closing_balance,
    book_balance, matched_balance, difference_amount, notes, status, created_by
  ) VALUES (
    p_business_id, v_acc.id, p_statement_date, p_statement_closing_balance,
    COALESCE(v_book, v_acc.opening_balance), v_acc.opening_balance, v_diff, p_notes, 'draft', auth.uid()
  ) RETURNING * INTO v_sess;

  IF p_lines IS NOT NULL AND pg_catalog.jsonb_typeof(p_lines) = 'array' THEN
    FOR v_elem IN SELECT * FROM pg_catalog.jsonb_array_elements(p_lines) LOOP
      INSERT INTO public.bank_statement_lines (
        business_id, session_id, line_date, description, reference_no, signed_amount
      ) VALUES (
        p_business_id, v_sess.id, (v_elem->>'line_date')::DATE,
        COALESCE(NULLIF(pg_catalog.btrim(v_elem->>'description'), ''), 'Statement Line'),
        NULLIF(pg_catalog.btrim(COALESCE(v_elem->>'reference_no', '')), ''),
        (v_elem->>'signed_amount')::NUMERIC(22, 4)
      );
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'create_bank_reconciliation', 'bank_reconciliation_sessions', v_sess.id,
    pg_catalog.jsonb_build_object('account_id', v_acc.id, 'statement_date', p_statement_date, 'difference_amount', v_diff));

  RETURN v_sess;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_bank_reconciliation(UUID, UUID, DATE, NUMERIC, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_create_bank_reconciliation(UUID, UUID, DATE, NUMERIC, JSONB, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_match_statement_line(
  p_business_id UUID,
  p_session_id UUID,
  p_line_id UUID,
  p_movement_id UUID
)
RETURNS public.bank_reconciliation_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sess public.bank_reconciliation_sessions;
  v_acc public.cash_bank_accounts;
  v_mov public.cash_bank_movements;
  v_matched NUMERIC(22, 4);
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'cash_bank.write') THEN
    RAISE EXCEPTION 'Permission denied: cash_bank.write required.';
  END IF;
  SELECT * INTO v_sess FROM public.bank_reconciliation_sessions WHERE id = p_session_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reconciliation session not found.'; END IF;
  IF v_sess.status = 'finalized' THEN RAISE EXCEPTION 'Finalized reconciliation session cannot be modified.'; END IF;

  IF p_movement_id IS NOT NULL THEN
    SELECT * INTO v_mov FROM public.cash_bank_movements
    WHERE id = p_movement_id AND business_id = p_business_id AND account_id = v_sess.account_id AND status = 'posted';
    IF NOT FOUND THEN RAISE EXCEPTION 'Matching posted movement not found in this account.'; END IF;
  END IF;

  UPDATE public.bank_statement_lines
  SET matched_movement_id = p_movement_id
  WHERE id = p_line_id AND session_id = v_sess.id AND business_id = p_business_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Statement line not found in session.'; END IF;

  SELECT * INTO v_acc FROM public.cash_bank_accounts WHERE id = v_sess.account_id;
  SELECT v_acc.opening_balance + COALESCE(SUM(m.signed_amount), 0) INTO v_matched
  FROM public.bank_statement_lines l
  JOIN public.cash_bank_movements m ON m.id = l.matched_movement_id AND m.business_id = l.business_id
  WHERE l.session_id = v_sess.id AND l.business_id = p_business_id;

  UPDATE public.bank_reconciliation_sessions
  SET matched_balance = COALESCE(v_matched, v_acc.opening_balance)
  WHERE id = v_sess.id RETURNING * INTO v_sess;

  RETURN v_sess;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_match_statement_line(UUID, UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_match_statement_line(UUID, UUID, UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_finalize_bank_reconciliation(
  p_business_id UUID,
  p_session_id UUID
)
RETURNS public.bank_reconciliation_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sess public.bank_reconciliation_sessions;
  v_unmatched INT;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'cash_bank.write') THEN
    RAISE EXCEPTION 'Permission denied: cash_bank.write required.';
  END IF;
  SELECT * INTO v_sess FROM public.bank_reconciliation_sessions WHERE id = p_session_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reconciliation session not found.'; END IF;
  IF v_sess.status = 'finalized' THEN RAISE EXCEPTION 'Reconciliation session is already finalized.'; END IF;

  SELECT COUNT(*) INTO v_unmatched
  FROM public.bank_statement_lines
  WHERE session_id = v_sess.id AND business_id = p_business_id AND matched_movement_id IS NULL;

  IF v_unmatched > 0 THEN
    RAISE EXCEPTION 'All statement lines must be matched before finalizing (% unmatched).', v_unmatched;
  END IF;
  IF v_sess.difference_amount <> 0 THEN
    RAISE EXCEPTION 'Statement closing balance does not equal book balance (difference %).', v_sess.difference_amount;
  END IF;

  UPDATE public.bank_reconciliation_sessions
  SET status = 'finalized', finalized_at = now()
  WHERE id = v_sess.id RETURNING * INTO v_sess;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'finalize_bank_reconciliation', 'bank_reconciliation_sessions', v_sess.id,
    pg_catalog.jsonb_build_object('account_id', v_sess.account_id, 'statement_date', v_sess.statement_date));

  RETURN v_sess;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_finalize_bank_reconciliation(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_finalize_bank_reconciliation(UUID, UUID) TO authenticated;

