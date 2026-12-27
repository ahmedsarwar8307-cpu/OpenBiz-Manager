-- OpenBiz Manager — Forward-Only Migration 20261226000100
-- Phase 1: Restore rpc_cancel_invoice payment/credit-note guard, fix pg_catalog.trim in rpc_create_business,
--          add customer_order_adjustments, and coordinate credit-note & refund-due accounting.
-- IMPORTANT: Forward-only; does not alter or delete any historical financial records or existing migrations.
-- SAFETY CHECK: Compare against production schema history before applying if earlier PR #8/#9 migrations were run.

-- 1. Forward-only fix for pg_catalog.trim -> pg_catalog.btrim in rpc_create_business (004_stage1_rls_and_functions.sql)
CREATE OR REPLACE FUNCTION public.rpc_create_business(
  p_name TEXT,
  p_business_type TEXT DEFAULT 'general',
  p_country_code CHAR(2) DEFAULT 'PK',
  p_timezone TEXT DEFAULT 'UTC',
  p_default_currency CHAR(3) DEFAULT 'PKR',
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
    pg_catalog.btrim(p_name), p_business_type, p_country_code, p_timezone, p_default_currency, v_user_id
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
    (v_business_id, 'projects', TRUE, pg_catalog.now()),
    (v_business_id, 'salespeople', FALSE, NULL),
    (v_business_id, 'employee_rbac', FALSE, NULL)
  ON CONFLICT (business_id, module_key) DO NOTHING;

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
    (v_business_id, 'project', 'PRJ-', 1, 4, 'never')
  ON CONFLICT (business_id, document_type) DO NOTHING;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    v_business_id,
    v_user_id,
    'create_business',
    'businesses',
    v_business_id,
    pg_catalog.jsonb_build_object('name', pg_catalog.btrim(p_name), 'currency', p_default_currency)
  );

  RETURN v_business_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_business(TEXT, TEXT, CHAR, TEXT, CHAR, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_create_business(TEXT, TEXT, CHAR, TEXT, CHAR, TEXT) TO authenticated;

-- 2. Forward-only fix restoring active net-payment and applied credit-note cancellation guard
--    dropped by 20261223130829_fix_invoice_cancellation_trim.sql.
CREATE OR REPLACE FUNCTION public.rpc_cancel_invoice(
  p_business_id UUID,
  p_invoice_id UUID,
  p_reason TEXT
)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv public.invoices;
  v_net_paid NUMERIC(22, 4);
  v_credit_applied NUMERIC(22, 4);
  v_active_adjustments INT;
  v_ver INT;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Only owners, admins, or accountants can cancel issued invoices.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Cancellation reason is required.';
  END IF;

  SELECT * INTO v_inv
  FROM public.invoices i
  WHERE i.id = p_invoice_id AND i.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found.';
  END IF;
  IF v_inv.status <> 'issued' THEN
    RAISE EXCEPTION 'Only issued invoices can be cancelled.';
  END IF;

  SELECT
    COALESCE((SELECT SUM(pa.allocated_amount) FROM public.payment_allocations pa WHERE pa.business_id = p_business_id AND pa.invoice_id = p_invoice_id), 0)
    - COALESCE((
      SELECT SUM(ra.refunded_amount)
      FROM public.refund_allocations ra
      JOIN public.payment_refunds pr ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
      WHERE ra.business_id = p_business_id AND ra.invoice_id = p_invoice_id AND pr.status = 'recorded'
    ), 0)
  INTO v_net_paid;

  SELECT COALESCE(SUM(cn.total_amount), 0) INTO v_credit_applied
  FROM public.credit_notes cn
  WHERE cn.business_id = p_business_id AND cn.invoice_id = p_invoice_id AND cn.status = 'issued';

  SELECT COUNT(*) INTO v_active_adjustments
  FROM public.customer_order_adjustments coa
  WHERE coa.business_id = p_business_id AND coa.invoice_id = p_invoice_id AND coa.status = 'recorded';

  IF v_net_paid > 0 OR v_credit_applied > 0 OR v_active_adjustments > 0 THEN
    RAISE EXCEPTION 'Cannot cancel an invoice with active net payments, applied credit notes, or recorded order adjustments. Refund/reverse payments or void credit notes/adjustments first.';
  END IF;

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);
  UPDATE public.invoices
  SET status = 'cancelled',
      cancelled_at = pg_catalog.now(),
      cancel_reason = pg_catalog.btrim(p_reason)
  WHERE id = p_invoice_id
  RETURNING * INTO v_inv;
  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);

  SELECT COALESCE(MAX(dv.version_number), 0) + 1 INTO v_ver
  FROM public.document_versions dv
  WHERE dv.business_id = p_business_id AND dv.document_type = 'invoice' AND dv.document_id = p_invoice_id;

  INSERT INTO public.document_versions (
    business_id, document_type, document_id, version_number, event_type, snapshot_json, created_by
  ) VALUES (
    p_business_id, 'invoice', p_invoice_id, v_ver, 'cancelled', pg_catalog.to_jsonb(v_inv), auth.uid()
  );

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id,
    auth.uid(),
    'cancel_invoice',
    'invoices',
    p_invoice_id,
    pg_catalog.jsonb_build_object('document_number', v_inv.document_number, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_inv;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_cancel_invoice(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_cancel_invoice(UUID, UUID, TEXT) TO authenticated;

-- 3. Extend business_modules & document_sequences CHECK constraints for Phase 1–3 modules
DO $$
BEGIN
  ALTER TABLE public.business_modules DROP CONSTRAINT IF EXISTS business_modules_module_key_check;
  ALTER TABLE public.business_modules ADD CONSTRAINT business_modules_module_key_check CHECK (
    module_key IN (
      'core_crm_catalog',
      'sales_invoices',
      'sales_quotations',
      'payments',
      'purchases',
      'expenses',
      'projects',
      'salespeople',
      'employee_rbac',
      'returns_warehouse',
      'cash_bank'
    )
  );
EXCEPTION WHEN undefined_table THEN
  NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.document_sequences DROP CONSTRAINT IF EXISTS document_sequences_document_type_check;
  ALTER TABLE public.document_sequences ADD CONSTRAINT document_sequences_document_type_check CHECK (
    document_type IN (
      'quotation',
      'invoice',
      'payment',
      'credit_note',
      'purchase_bill',
      'vendor_payment',
      'expense',
      'project',
      'customer_adjustment',
      'vendor_return',
      'stock_dispatch',
      'warehouse_transfer',
      'cash_movement'
    )
  );
EXCEPTION WHEN undefined_table THEN
  NULL;
END $$;

-- 4. Customer Order Adjustments Table (keeps original invoice snapshot completely intact)
CREATE TABLE IF NOT EXISTS public.customer_order_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT NOT NULL,
  invoice_id UUID NOT NULL,
  party_id UUID,
  recipient_label TEXT,
  adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('partial', 'full_cancellation', 'price_adjustment')),
  adjustment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  original_invoice_total NUMERIC(22, 4) NOT NULL CHECK (original_invoice_total >= 0),
  adjustment_amount NUMERIC(22, 4) NOT NULL CHECK (adjustment_amount > 0),
  base_adjustment_amount NUMERIC(22, 4) NOT NULL CHECK (base_adjustment_amount >= 0),
  revised_invoice_total NUMERIC(22, 4) NOT NULL CHECK (revised_invoice_total >= 0),
  net_paid_at_adjustment NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (net_paid_at_adjustment >= 0),
  excess_paid_refund_due NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (excess_paid_refund_due >= 0),
  credit_note_id UUID,
  reason TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(reason)) > 0),
  client_request_id TEXT,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'voided')),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE SET NULL (party_id),
  FOREIGN KEY (business_id, credit_note_id) REFERENCES public.credit_notes(business_id, id) ON DELETE SET NULL (credit_note_id),
  UNIQUE (business_id, document_number),
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_order_adj_idempotency
  ON public.customer_order_adjustments(business_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customer_order_adj_invoice
  ON public.customer_order_adjustments(business_id, invoice_id, status);

DROP TRIGGER IF EXISTS trg_customer_order_adjustments_updated_at ON public.customer_order_adjustments;
CREATE TRIGGER trg_customer_order_adjustments_updated_at
  BEFORE UPDATE ON public.customer_order_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.customer_order_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_order_adjustments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS customer_order_adjustments_select ON public.customer_order_adjustments;
CREATE POLICY customer_order_adjustments_select ON public.customer_order_adjustments
  FOR SELECT TO authenticated
  USING (public.auth_has_business_access(business_id));

DROP POLICY IF EXISTS customer_order_adjustments_insert ON public.customer_order_adjustments;
CREATE POLICY customer_order_adjustments_insert ON public.customer_order_adjustments
  FOR INSERT TO authenticated
  WITH CHECK (
    public.auth_has_permission(business_id, 'payments.write')
    AND public.auth_is_module_enabled(business_id, 'payments')
  );

DROP POLICY IF EXISTS customer_order_adjustments_update ON public.customer_order_adjustments;
CREATE POLICY customer_order_adjustments_update ON public.customer_order_adjustments
  FOR UPDATE TO authenticated
  USING (public.auth_has_permission(business_id, 'payments.write'))
  WITH CHECK (public.auth_has_permission(business_id, 'payments.write'));

DROP POLICY IF EXISTS customer_order_adjustments_delete ON public.customer_order_adjustments;
CREATE POLICY customer_order_adjustments_delete ON public.customer_order_adjustments
  FOR DELETE TO authenticated
  USING (FALSE);

-- 5. Atomic idempotent Customer Order Adjustment RPC
--    Never mutates the original invoice grand_total; optionally creates a linked credit note
--    (which can cover the adjusted amount up to grand_total - existing_credits when backed by an adjustment),
--    and computes excess_paid_refund_due separately from actual cash refunds.
CREATE OR REPLACE FUNCTION public.rpc_record_customer_adjustment(
  p_business_id UUID,
  p_invoice_id UUID,
  p_adjustment_type TEXT,
  p_adjustment_date DATE,
  p_adjustment_amount NUMERIC,
  p_reason TEXT,
  p_issue_credit_note BOOLEAN DEFAULT TRUE,
  p_client_request_id TEXT DEFAULT NULL
)
RETURNS public.customer_order_adjustments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.customer_order_adjustments;
  v_biz public.businesses;
  v_set public.business_settings;
  v_inv public.invoices;
  v_tx_decimals INT;
  v_base_decimals INT;
  v_adj_amt NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_prior_adj NUMERIC(22, 4);
  v_net_paid NUMERIC(22, 4);
  v_existing_credits NUMERIC(22, 4);
  v_revised_total NUMERIC(22, 4);
  v_refund_due NUMERIC(22, 4);
  v_cn_id UUID := NULL;
  v_cn_no TEXT;
  v_doc_no TEXT;
  v_rec_label TEXT;
  v_row public.customer_order_adjustments;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'payments.write') THEN
    RAISE EXCEPTION 'Permission denied: payments.write required to record customer adjustments.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'payments') THEN
    RAISE EXCEPTION 'Payments module is disabled.';
  END IF;
  IF p_adjustment_type NOT IN ('partial', 'full_cancellation', 'price_adjustment') THEN
    RAISE EXCEPTION 'Invalid customer adjustment type: %.', p_adjustment_type;
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Adjustment reason is required.';
  END IF;

  IF p_client_request_id IS NOT NULL AND pg_catalog.btrim(p_client_request_id) <> '' THEN
    SELECT * INTO v_existing
    FROM public.customer_order_adjustments coa
    WHERE coa.business_id = p_business_id AND coa.client_request_id = pg_catalog.btrim(p_client_request_id);
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings WHERE business_id = p_business_id;
  SELECT * INTO v_inv FROM public.invoices WHERE id = p_invoice_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_inv.status <> 'issued' THEN
    RAISE EXCEPTION 'Customer adjustment requires an issued invoice in the active business.';
  END IF;

  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places)::INT INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_inv.transaction_currency;
  SELECT c.decimal_places::INT INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;

  v_adj_amt := public.round_currency(p_adjustment_amount, v_tx_decimals, v_set.rounding_mode);
  IF v_adj_amt <= 0 THEN
    RAISE EXCEPTION 'Adjustment amount must be greater than zero.';
  END IF;

  SELECT COALESCE(SUM(coa.adjustment_amount), 0) INTO v_prior_adj
  FROM public.customer_order_adjustments coa
  WHERE coa.business_id = p_business_id AND coa.invoice_id = v_inv.id AND coa.status = 'recorded';

  IF v_prior_adj + v_adj_amt > v_inv.grand_total THEN
    RAISE EXCEPTION 'Total adjustments (% + %) cannot exceed original invoice total (%).',
      v_prior_adj, v_adj_amt, v_inv.grand_total;
  END IF;

  IF p_adjustment_type = 'full_cancellation' AND (v_prior_adj + v_adj_amt) <> v_inv.grand_total THEN
    RAISE EXCEPTION 'Full cancellation adjustment must bring revised invoice total to zero.';
  END IF;

  SELECT
    COALESCE((SELECT SUM(pa.allocated_amount) FROM public.payment_allocations pa WHERE pa.business_id = p_business_id AND pa.invoice_id = v_inv.id), 0)
    - COALESCE((
      SELECT SUM(ra.refunded_amount)
      FROM public.refund_allocations ra
      JOIN public.payment_refunds pr ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
      WHERE ra.business_id = p_business_id AND ra.invoice_id = v_inv.id AND pr.status = 'recorded'
    ), 0)
  INTO v_net_paid;

  SELECT COALESCE(SUM(cn.total_amount), 0) INTO v_existing_credits
  FROM public.credit_notes cn
  WHERE cn.business_id = p_business_id AND cn.invoice_id = v_inv.id AND cn.status = 'issued';

  v_revised_total := public.round_currency(v_inv.grand_total - v_prior_adj - v_adj_amt, v_tx_decimals, v_set.rounding_mode);
  v_refund_due := GREATEST(0::NUMERIC(22, 4), public.round_currency(v_net_paid - v_revised_total, v_tx_decimals, v_set.rounding_mode));
  v_base_amt := public.round_currency(v_adj_amt * v_inv.exchange_rate, v_base_decimals, v_set.rounding_mode);
  v_rec_label := COALESCE(
    NULLIF(pg_catalog.btrim(v_inv.party_snapshot->>'displayName'), ''),
    NULLIF(pg_catalog.btrim(v_inv.recipient_snapshot->>'displayName'), '')
  );

  IF COALESCE(p_issue_credit_note, FALSE) THEN
    IF v_existing_credits + v_adj_amt > v_inv.grand_total THEN
      RAISE EXCEPTION 'Linked credit note would exceed original invoice total (%).', v_inv.grand_total;
    END IF;
    v_cn_no := public.next_document_number(p_business_id, 'credit_note');
    INSERT INTO public.credit_notes (
      business_id, document_number, status, party_id, recipient_label, invoice_id, issue_date,
      transaction_currency, base_currency, exchange_rate, total_amount, base_total_amount, reason, created_by
    ) VALUES (
      p_business_id, v_cn_no, 'issued', v_inv.party_id,
      CASE WHEN v_inv.party_id IS NULL THEN v_rec_label ELSE NULL END,
      v_inv.id, COALESCE(p_adjustment_date, CURRENT_DATE),
      v_inv.transaction_currency, v_biz.default_currency, v_inv.exchange_rate,
      v_adj_amt, v_base_amt, pg_catalog.btrim(p_reason), auth.uid()
    )
    RETURNING id INTO v_cn_id;
  END IF;

  INSERT INTO public.document_sequences (business_id, document_type, prefix, next_number, padding, reset_policy)
  VALUES (p_business_id, 'customer_adjustment', 'CADJ-', 1, 4, 'yearly')
  ON CONFLICT (business_id, document_type) DO NOTHING;

  v_doc_no := public.next_document_number(p_business_id, 'customer_adjustment');

  INSERT INTO public.customer_order_adjustments (
    business_id, document_number, invoice_id, party_id, recipient_label, adjustment_type,
    adjustment_date, transaction_currency, base_currency, exchange_rate,
    original_invoice_total, adjustment_amount, base_adjustment_amount, revised_invoice_total,
    net_paid_at_adjustment, excess_paid_refund_due, credit_note_id, reason, client_request_id, created_by
  ) VALUES (
    p_business_id, v_doc_no, v_inv.id, v_inv.party_id,
    CASE WHEN v_inv.party_id IS NULL THEN v_rec_label ELSE NULL END,
    p_adjustment_type, COALESCE(p_adjustment_date, CURRENT_DATE),
    v_inv.transaction_currency, v_biz.default_currency, v_inv.exchange_rate,
    v_inv.grand_total, v_adj_amt, v_base_amt, v_revised_total,
    v_net_paid, v_refund_due, v_cn_id, pg_catalog.btrim(p_reason),
    NULLIF(pg_catalog.btrim(COALESCE(p_client_request_id, '')), ''), auth.uid()
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'record_customer_adjustment', 'customer_order_adjustments', v_row.id,
    pg_catalog.jsonb_build_object(
      'document_number', v_doc_no,
      'invoice_id', v_inv.id,
      'adjustment_amount', v_adj_amt,
      'revised_invoice_total', v_revised_total,
      'excess_paid_refund_due', v_refund_due,
      'credit_note_id', v_cn_id
    )
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_record_customer_adjustment(UUID, UUID, TEXT, DATE, NUMERIC, TEXT, BOOLEAN, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_record_customer_adjustment(UUID, UUID, TEXT, DATE, NUMERIC, TEXT, BOOLEAN, TEXT) TO authenticated;

-- 6. Safe voiding of customer adjustments (never silently erases completed refunds)
CREATE OR REPLACE FUNCTION public.rpc_void_customer_adjustment(
  p_business_id UUID,
  p_adjustment_id UUID,
  p_reason TEXT
)
RETURNS public.customer_order_adjustments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_adj public.customer_order_adjustments;
  v_active_refunds NUMERIC(22, 4);
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'payments.write') THEN
    RAISE EXCEPTION 'Permission denied: payments.write required to void customer adjustments.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;

  SELECT * INTO v_adj
  FROM public.customer_order_adjustments
  WHERE id = p_adjustment_id AND business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer adjustment not found.';
  END IF;
  IF v_adj.status = 'voided' THEN
    RAISE EXCEPTION 'Customer adjustment % is already voided.', v_adj.document_number;
  END IF;

  SELECT COALESCE(SUM(ra.refunded_amount), 0) INTO v_active_refunds
  FROM public.refund_allocations ra
  JOIN public.payment_refunds pr ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
  WHERE ra.business_id = p_business_id
    AND ra.invoice_id = v_adj.invoice_id
    AND pr.status = 'recorded'
    AND pr.created_at >= v_adj.created_at;

  IF v_active_refunds > 0 THEN
    RAISE EXCEPTION 'Cannot void adjustment % while completed payment refund(s) (%) recorded after it remain active. Reverse/void those refunds explicitly first.',
      v_adj.document_number, v_active_refunds;
  END IF;

  IF v_adj.credit_note_id IS NOT NULL THEN
    PERFORM public.rpc_void_credit_note(p_business_id, v_adj.credit_note_id, 'Voided with customer adjustment ' || v_adj.document_number || ': ' || pg_catalog.btrim(p_reason));
  END IF;

  UPDATE public.customer_order_adjustments
  SET status = 'voided',
      voided_at = pg_catalog.now(),
      void_reason = pg_catalog.btrim(p_reason)
  WHERE id = v_adj.id
  RETURNING * INTO v_adj;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'void_customer_adjustment', 'customer_order_adjustments', v_adj.id,
    pg_catalog.jsonb_build_object('document_number', v_adj.document_number, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_adj;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_void_customer_adjustment(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_void_customer_adjustment(UUID, UUID, TEXT) TO authenticated;
