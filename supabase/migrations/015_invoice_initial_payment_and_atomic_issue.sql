-- OpenBiz Manager — Migration 015
-- Atomic Draft Invoice Issuance with Optional Initial Payment Collection (Full or Partial/Advance).
-- Forward-only migration: preserves all prior migrations, immutable document locks, numeric precision, and RLS.

CREATE OR REPLACE FUNCTION public.rpc_issue_invoice_with_payment(
  p_business_id UUID,
  p_invoice_id UUID,
  p_payment_mode TEXT DEFAULT 'none',
  p_payment_amount NUMERIC DEFAULT NULL,
  p_payment_date DATE DEFAULT NULL,
  p_payment_method TEXT DEFAULT 'bank_transfer',
  p_reference_no TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_mode TEXT := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_payment_mode, '')), ''), 'none');
  v_method TEXT := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_payment_method, '')), ''), 'bank_transfer');
  v_inv public.invoices;
  v_biz public.businesses;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_pay_amt NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_pay_date DATE;
  v_pay_doc_no TEXT;
  v_recipient_label TEXT := NULL;
  v_payment public.payments;
BEGIN
  IF v_mode NOT IN ('none', 'full', 'partial') THEN
    RAISE EXCEPTION 'Invalid initial payment mode (%). Allowed values: none, full, partial.', v_mode;
  END IF;

  IF NOT public.auth_has_permission(p_business_id, 'sales.write') THEN
    RAISE EXCEPTION 'Unauthorized to issue invoices in this business.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'sales_invoices') THEN
    RAISE EXCEPTION 'Invoices module is disabled for this business.';
  END IF;

  IF v_mode IN ('full', 'partial') THEN
    IF NOT public.auth_has_permission(p_business_id, 'payments.write') THEN
      RAISE EXCEPTION 'Unauthorized to record customer payments in this business.';
    END IF;
    IF NOT public.auth_is_module_enabled(p_business_id, 'payments') THEN
      RAISE EXCEPTION 'Payments module is disabled for this business.';
    END IF;
    IF v_method NOT IN ('bank_transfer', 'cash', 'card', 'cheque', 'online', 'other') THEN
      RAISE EXCEPTION 'Invalid payment method (%).', v_method;
    END IF;
  END IF;

  -- Lock draft row before issuing to prevent double-submission / duplicate numbering or payments
  SELECT * INTO v_inv
  FROM public.invoices i
  WHERE i.id = p_invoice_id AND i.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found in active business.';
  END IF;
  IF v_inv.status <> 'draft' OR v_inv.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only draft invoices can be issued.';
  END IF;

  -- Verify registered customer carries customer role if party_id is set
  IF v_mode IN ('full', 'partial') AND v_inv.party_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.parties p
      JOIN public.party_roles pr ON pr.party_id = p.id AND pr.business_id = p.business_id
      WHERE p.id = v_inv.party_id
        AND p.business_id = p_business_id
        AND p.deleted_at IS NULL
        AND pr.role = 'customer'
    ) THEN
      RAISE EXCEPTION 'Customer party not found or lacks customer role.';
    END IF;
  END IF;

  -- Atomically compute authoritative multi-tax/withholding totals, assign invoice number, freeze snapshots, and lock invoice
  v_inv := public.rpc_issue_invoice(p_business_id, p_invoice_id);

  IF v_mode = 'none' THEN
    RETURN pg_catalog.jsonb_build_object(
      'invoiceId', v_inv.id,
      'paymentId', NULL
    );
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_inv.transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;

  IF v_mode = 'full' THEN
    v_pay_amt := v_inv.grand_total;
  ELSE
    IF p_payment_amount IS NULL THEN
      RAISE EXCEPTION 'Partial payment amount is required.';
    END IF;
    v_pay_amt := public.round_currency(p_payment_amount, v_tx_decimals, v_set.rounding_mode);
  END IF;

  IF v_pay_amt IS NULL OR v_pay_amt <= 0 THEN
    RAISE EXCEPTION 'Initial payment amount must be greater than zero.';
  END IF;
  IF v_pay_amt > v_inv.grand_total THEN
    RAISE EXCEPTION 'Initial payment (%) cannot exceed final payable invoice amount (%).', v_pay_amt, v_inv.grand_total;
  END IF;

  v_pay_date := COALESCE(p_payment_date, v_inv.issue_date);
  v_base_amt := public.round_currency(v_pay_amt * v_inv.exchange_rate, v_base_decimals, v_set.rounding_mode);

  IF v_inv.party_id IS NULL THEN
    v_recipient_label := COALESCE(
      NULLIF(pg_catalog.btrim(v_inv.party_snapshot->>'displayName'), ''),
      NULLIF(pg_catalog.btrim(v_inv.recipient_snapshot->>'displayName'), ''),
      'One-Time Recipient'
    );
  END IF;

  v_pay_doc_no := public.next_document_number(p_business_id, 'payment');

  INSERT INTO public.payments (
    business_id, document_number, party_id, recipient_label, payment_date,
    transaction_currency, base_currency, exchange_rate,
    amount, base_amount, payment_method, reference_no, notes, status, created_by
  ) VALUES (
    p_business_id, v_pay_doc_no, v_inv.party_id, v_recipient_label, v_pay_date,
    v_inv.transaction_currency, v_biz.default_currency, v_inv.exchange_rate,
    v_pay_amt, v_base_amt, v_method,
    NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''),
    'recorded', auth.uid()
  )
  RETURNING * INTO v_payment;

  INSERT INTO public.payment_allocations (business_id, payment_id, invoice_id, allocated_amount)
  VALUES (p_business_id, v_payment.id, v_inv.id, v_pay_amt);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id,
    auth.uid(),
    'record_customer_payment',
    'payments',
    v_payment.id,
    pg_catalog.jsonb_build_object(
      'document_number', v_pay_doc_no,
      'invoice_id', v_inv.id,
      'invoice_document_number', v_inv.document_number,
      'payment_mode', v_mode,
      'amount', v_pay_amt,
      'allocated_total', v_pay_amt,
      'currency', v_inv.transaction_currency,
      'payment_method', v_method,
      'is_one_time_recipient', (v_inv.party_id IS NULL)
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'invoiceId', v_inv.id,
    'paymentId', v_payment.id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_issue_invoice_with_payment(UUID, UUID, TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_issue_invoice_with_payment(UUID, UUID, TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT) TO authenticated;
