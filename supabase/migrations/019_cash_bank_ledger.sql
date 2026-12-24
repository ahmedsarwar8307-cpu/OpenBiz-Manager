-- OpenBiz Manager — Forward-only migration 019
-- Adds a separate, auditable cash/bank ledger. Existing payment, refund, vendor,
-- and expense rows will deliberately NOT be backfilled: doing so could double-count
-- historical movements because current records do not identify a specific account.

CREATE TABLE IF NOT EXISTS public.cash_bank_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  account_type TEXT NOT NULL CHECK (account_type IN ('cash', 'bank', 'mobile_wallet', 'other')),
  bank_name TEXT,
  account_number_masked TEXT,
  currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  opening_balance NUMERIC(22,4) NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, name)
);

CREATE INDEX IF NOT EXISTS idx_cash_bank_accounts_business_active
  ON public.cash_bank_accounts(business_id, is_active, name);

DROP TRIGGER IF EXISTS trg_cash_bank_accounts_updated_at ON public.cash_bank_accounts;
CREATE TRIGGER trg_cash_bank_accounts_updated_at
  BEFORE UPDATE ON public.cash_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.cash_bank_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  account_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'customer_receipt', 'customer_refund', 'vendor_payment', 'vendor_refund',
    'expense', 'deposit', 'withdrawal', 'adjustment', 'transfer_in', 'transfer_out'
  )),
  movement_date DATE NOT NULL DEFAULT CURRENT_DATE,
  amount NUMERIC(22,4) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL,
  description TEXT NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 500),
  reference_no TEXT,
  transfer_group_id UUID,
  client_request_id TEXT,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
  void_reason TEXT,
  voided_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, document_number),
  FOREIGN KEY (business_id, account_id)
    REFERENCES public.cash_bank_accounts(business_id, id) ON DELETE RESTRICT,
  CHECK (
    (status = 'posted' AND void_reason IS NULL AND voided_at IS NULL)
    OR (status = 'voided' AND char_length(btrim(COALESCE(void_reason, ''))) > 0 AND voided_at IS NOT NULL)
  ),
  CHECK (
    (movement_type IN ('transfer_in', 'transfer_out') AND transfer_group_id IS NOT NULL)
    OR (movement_type NOT IN ('transfer_in', 'transfer_out') AND transfer_group_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_cash_bank_movements_account_date
  ON public.cash_bank_movements(business_id, account_id, movement_date DESC, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_bank_movements_client_request
  ON public.cash_bank_movements(business_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cash_bank_movements_transfer
  ON public.cash_bank_movements(business_id, transfer_group_id)
  WHERE transfer_group_id IS NOT NULL;

ALTER TABLE public.cash_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_bank_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.cash_bank_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_bank_movements FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cash_bank_accounts_select ON public.cash_bank_accounts;
CREATE POLICY cash_bank_accounts_select ON public.cash_bank_accounts FOR SELECT
  USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS cash_bank_accounts_insert ON public.cash_bank_accounts;
-- Account creation is audited through rpc_create_cash_bank_account only.
CREATE POLICY cash_bank_accounts_insert ON public.cash_bank_accounts FOR INSERT WITH CHECK (FALSE);
DROP POLICY IF EXISTS cash_bank_accounts_update ON public.cash_bank_accounts;
-- Account metadata updates are intentionally disabled until a narrow RPC exists;
-- unrestricted UPDATE could rewrite opening balances or account currency after posting.
CREATE POLICY cash_bank_accounts_update ON public.cash_bank_accounts FOR UPDATE USING (FALSE) WITH CHECK (FALSE);
DROP POLICY IF EXISTS cash_bank_accounts_delete ON public.cash_bank_accounts;
CREATE POLICY cash_bank_accounts_delete ON public.cash_bank_accounts FOR DELETE USING (FALSE);

DROP POLICY IF EXISTS cash_bank_movements_select ON public.cash_bank_movements;
CREATE POLICY cash_bank_movements_select ON public.cash_bank_movements FOR SELECT
  USING (public.auth_has_business_access(business_id));
-- All writes go through audited, role-checked RPC functions. Direct client writes are denied.
DROP POLICY IF EXISTS cash_bank_movements_insert ON public.cash_bank_movements;
CREATE POLICY cash_bank_movements_insert ON public.cash_bank_movements FOR INSERT WITH CHECK (FALSE);
DROP POLICY IF EXISTS cash_bank_movements_update ON public.cash_bank_movements;
CREATE POLICY cash_bank_movements_update ON public.cash_bank_movements FOR UPDATE USING (FALSE) WITH CHECK (FALSE);
DROP POLICY IF EXISTS cash_bank_movements_delete ON public.cash_bank_movements;
CREATE POLICY cash_bank_movements_delete ON public.cash_bank_movements FOR DELETE USING (FALSE);

-- PostgREST may read these tables, but all writes are routed through audited RPCs.
REVOKE ALL ON TABLE public.cash_bank_accounts, public.cash_bank_movements FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.cash_bank_accounts, public.cash_bank_movements TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_create_cash_bank_account(
  p_business_id UUID,
  p_name TEXT,
  p_account_type TEXT,
  p_currency CHAR(3),
  p_opening_balance NUMERIC DEFAULT 0,
  p_bank_name TEXT DEFAULT NULL,
  p_account_number_masked TEXT DEFAULT NULL
)
RETURNS public.cash_bank_accounts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_account public.cash_bank_accounts;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to create cash/bank accounts.';
  END IF;
  IF p_account_type NOT IN ('cash','bank','mobile_wallet','other') THEN
    RAISE EXCEPTION 'Invalid cash/bank account type.';
  END IF;
  IF p_opening_balance IS NULL OR p_opening_balance < 0 THEN
    RAISE EXCEPTION 'Opening balance cannot be negative.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.currencies c WHERE c.code = p_currency) THEN
    RAISE EXCEPTION 'Account currency is not supported.';
  END IF;
  INSERT INTO public.cash_bank_accounts (
    business_id, name, account_type, currency, opening_balance,
    bank_name, account_number_masked, created_by
  ) VALUES (
    p_business_id, pg_catalog.btrim(p_name), p_account_type, p_currency,
    p_opening_balance, NULLIF(pg_catalog.btrim(COALESCE(p_bank_name,'')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_account_number_masked,'')), ''), auth.uid()
  ) RETURNING * INTO v_account;
  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'create_cash_bank_account', 'cash_bank_accounts', v_account.id,
    pg_catalog.jsonb_build_object('name',v_account.name,'type',v_account.account_type,'currency',v_account.currency));
  RETURN v_account;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_record_cash_bank_movement(
  p_business_id UUID,
  p_account_id UUID,
  p_movement_type TEXT,
  p_movement_date DATE,
  p_amount NUMERIC,
  p_description TEXT,
  p_reference_no TEXT DEFAULT NULL,
  p_client_request_id TEXT DEFAULT NULL
)
RETURNS public.cash_bank_movements
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_account public.cash_bank_accounts; v_movement public.cash_bank_movements;
  v_req TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_client_request_id,'')), '');
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to record cash/bank movements.';
  END IF;
  IF p_movement_type NOT IN ('customer_receipt','customer_refund','vendor_payment','vendor_refund','expense','deposit','withdrawal','adjustment') THEN
    RAISE EXCEPTION 'Invalid manual cash/bank movement type.';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Amount must be greater than zero.'; END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_description,''))) = 0 THEN
    RAISE EXCEPTION 'Movement description is required.';
  END IF;
  IF v_req IS NOT NULL THEN
    SELECT * INTO v_movement FROM public.cash_bank_movements
      WHERE business_id=p_business_id AND client_request_id=v_req;
    IF FOUND THEN RETURN v_movement; END IF;
  END IF;
  SELECT * INTO v_account FROM public.cash_bank_accounts
    WHERE business_id=p_business_id AND id=p_account_id AND is_active=TRUE FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active account not found in this business.'; END IF;

  INSERT INTO public.cash_bank_movements (
    business_id, account_id, document_number, movement_type, movement_date,
    amount, currency, description, reference_no, client_request_id, created_by
  ) VALUES (
    p_business_id, p_account_id, 'CBM-' || pg_catalog.to_char(COALESCE(p_movement_date,CURRENT_DATE),'YYYYMMDD') || '-' || pg_catalog.substr(gen_random_uuid()::TEXT,1,8),
    p_movement_type, COALESCE(p_movement_date,CURRENT_DATE), p_amount, v_account.currency,
    pg_catalog.btrim(p_description), NULLIF(pg_catalog.btrim(COALESCE(p_reference_no,'')), ''),
    v_req, auth.uid()
  ) RETURNING * INTO v_movement;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'record_cash_bank_movement', 'cash_bank_movements', v_movement.id,
    pg_catalog.jsonb_build_object('document_number',v_movement.document_number,'type',v_movement.movement_type,
      'amount',v_movement.amount,'currency',v_movement.currency,'account_id',v_account.id));
  RETURN v_movement;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_transfer_cash_bank(
  p_business_id UUID,
  p_from_account_id UUID,
  p_to_account_id UUID,
  p_transfer_date DATE,
  p_amount NUMERIC,
  p_description TEXT,
  p_reference_no TEXT DEFAULT NULL,
  p_client_request_id TEXT DEFAULT NULL
)
RETURNS SETOF public.cash_bank_movements
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_from public.cash_bank_accounts; v_to public.cash_bank_accounts;
  v_group UUID := gen_random_uuid(); v_out public.cash_bank_movements; v_in public.cash_bank_movements;
  v_req TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_client_request_id,'')), '');
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to transfer between cash/bank accounts.';
  END IF;
  IF p_from_account_id = p_to_account_id THEN RAISE EXCEPTION 'Choose two different accounts.'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Transfer amount must be greater than zero.'; END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_description,''))) = 0 THEN
    RAISE EXCEPTION 'Transfer description is required.';
  END IF;
  IF v_req IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.cash_bank_movements WHERE business_id=p_business_id AND client_request_id IN (v_req||':out',v_req||':in')
  ) THEN
    RETURN QUERY SELECT * FROM public.cash_bank_movements
      WHERE business_id=p_business_id AND transfer_group_id=(
        SELECT transfer_group_id FROM public.cash_bank_movements
        WHERE business_id=p_business_id AND client_request_id IN (v_req||':out',v_req||':in') LIMIT 1
      ) ORDER BY movement_type;
    RETURN;
  END IF;
  -- Deterministic lock ordering prevents concurrent transfer deadlocks.
  IF p_from_account_id::TEXT < p_to_account_id::TEXT THEN
    SELECT * INTO v_from FROM public.cash_bank_accounts WHERE business_id=p_business_id AND id=p_from_account_id AND is_active FOR UPDATE;
    SELECT * INTO v_to FROM public.cash_bank_accounts WHERE business_id=p_business_id AND id=p_to_account_id AND is_active FOR UPDATE;
  ELSE
    SELECT * INTO v_to FROM public.cash_bank_accounts WHERE business_id=p_business_id AND id=p_to_account_id AND is_active FOR UPDATE;
    SELECT * INTO v_from FROM public.cash_bank_accounts WHERE business_id=p_business_id AND id=p_from_account_id AND is_active FOR UPDATE;
  END IF;
  IF v_from.id IS NULL OR v_to.id IS NULL THEN RAISE EXCEPTION 'Both accounts must be active in this business.'; END IF;
  IF v_from.currency <> v_to.currency THEN RAISE EXCEPTION 'Transfers require matching currencies.'; END IF;

  INSERT INTO public.cash_bank_movements (
    business_id,account_id,document_number,movement_type,movement_date,amount,currency,
    description,reference_no,transfer_group_id,client_request_id,created_by
  ) VALUES (
    p_business_id,v_from.id,'CBM-' || pg_catalog.to_char(COALESCE(p_transfer_date,CURRENT_DATE),'YYYYMMDD') || '-' || pg_catalog.substr(gen_random_uuid()::TEXT,1,8),
    'transfer_out',COALESCE(p_transfer_date,CURRENT_DATE),p_amount,v_from.currency,
    pg_catalog.btrim(p_description),NULLIF(pg_catalog.btrim(COALESCE(p_reference_no,'')), ''),
    v_group,CASE WHEN v_req IS NULL THEN NULL ELSE v_req||':out' END,auth.uid()
  ) RETURNING * INTO v_out;

  INSERT INTO public.cash_bank_movements (
    business_id,account_id,document_number,movement_type,movement_date,amount,currency,
    description,reference_no,transfer_group_id,client_request_id,created_by
  ) VALUES (
    p_business_id,v_to.id,'CBM-' || pg_catalog.to_char(COALESCE(p_transfer_date,CURRENT_DATE),'YYYYMMDD') || '-' || pg_catalog.substr(gen_random_uuid()::TEXT,1,8),
    'transfer_in',COALESCE(p_transfer_date,CURRENT_DATE),p_amount,v_to.currency,
    pg_catalog.btrim(p_description),NULLIF(pg_catalog.btrim(COALESCE(p_reference_no,'')), ''),
    v_group,CASE WHEN v_req IS NULL THEN NULL ELSE v_req||':in' END,auth.uid()
  ) RETURNING * INTO v_in;

  INSERT INTO public.audit_logs (business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES (p_business_id,auth.uid(),'transfer_cash_bank','cash_bank_movements',v_group,
    pg_catalog.jsonb_build_object('from_account',v_from.id,'to_account',v_to.id,'amount',p_amount,'currency',v_from.currency));
  RETURN NEXT v_out; RETURN NEXT v_in;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_void_cash_bank_movement(
  p_business_id UUID, p_movement_id UUID, p_reason TEXT
)
RETURNS SETOF public.cash_bank_movements
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_row public.cash_bank_movements; v_group UUID;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to void cash/bank movements.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason,'')))=0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;
  SELECT * INTO v_row FROM public.cash_bank_movements
    WHERE business_id=p_business_id AND id=p_movement_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Movement not found.'; END IF;
  IF v_row.status='voided' THEN RAISE EXCEPTION 'Movement is already voided.'; END IF;
  v_group := v_row.transfer_group_id;
  IF v_group IS NOT NULL THEN
    PERFORM 1 FROM public.cash_bank_movements
      WHERE business_id=p_business_id AND transfer_group_id=v_group FOR UPDATE;
    UPDATE public.cash_bank_movements SET status='voided',void_reason=pg_catalog.btrim(p_reason),voided_at=now()
      WHERE business_id=p_business_id AND transfer_group_id=v_group AND status='posted';
    RETURN QUERY SELECT * FROM public.cash_bank_movements
      WHERE business_id=p_business_id AND transfer_group_id=v_group ORDER BY movement_type;
  ELSE
    UPDATE public.cash_bank_movements SET status='voided',void_reason=pg_catalog.btrim(p_reason),voided_at=now()
      WHERE business_id=p_business_id AND id=p_movement_id RETURNING * INTO v_row;
    RETURN NEXT v_row;
  END IF;
  INSERT INTO public.audit_logs (business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES (p_business_id,auth.uid(),'void_cash_bank_movement','cash_bank_movements',p_movement_id,
    pg_catalog.jsonb_build_object('reason',pg_catalog.btrim(p_reason),'transfer_group_id',v_group));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_cash_bank_account(UUID,TEXT,TEXT,CHAR,NUMERIC,TEXT,TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rpc_record_cash_bank_movement(UUID,UUID,TEXT,DATE,NUMERIC,TEXT,TEXT,TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rpc_transfer_cash_bank(UUID,UUID,UUID,DATE,NUMERIC,TEXT,TEXT,TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rpc_void_cash_bank_movement(UUID,UUID,TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_create_cash_bank_account(UUID,TEXT,TEXT,CHAR,NUMERIC,TEXT,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_cash_bank_movement(UUID,UUID,TEXT,DATE,NUMERIC,TEXT,TEXT,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_transfer_cash_bank(UUID,UUID,UUID,DATE,NUMERIC,TEXT,TEXT,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_void_cash_bank_movement(UUID,UUID,TEXT) TO authenticated;
