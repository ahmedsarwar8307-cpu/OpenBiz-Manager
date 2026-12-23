-- Fix pg_catalog.trim references in the already-deployed invoice cancellation function.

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
  WHERE dv.business_id = p_business_id
    AND dv.document_type = 'invoice'
    AND dv.document_id = p_invoice_id;

  INSERT INTO public.document_versions (
    business_id, document_type, document_id, version_number,
    event_type, snapshot_json, created_by
  ) VALUES (
    p_business_id, 'invoice', p_invoice_id, v_ver,
    'cancelled', pg_catalog.to_jsonb(v_inv), auth.uid()
  );

  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, after_json
  ) VALUES (
    p_business_id,
    auth.uid(),
    'cancel_invoice',
    'invoices',
    p_invoice_id,
    pg_catalog.jsonb_build_object(
      'document_number', v_inv.document_number,
      'reason', pg_catalog.btrim(p_reason)
    )
  );

  RETURN v_inv;
END;
$$;
