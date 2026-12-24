-- Fix source linking for production expenses. The canonical expenses column is
-- total_amount; the earlier migration's test fixture accidentally used "total".
CREATE OR REPLACE FUNCTION public.rpc_link_cash_bank_source(
  p_business_id uuid,p_source_type text,p_source_id uuid,p_account_id uuid
) RETURNS public.cash_bank_movements LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_account public.cash_bank_accounts;
  v_row public.cash_bank_movements;
  v_amount numeric;
  v_date date;
  v_currency char(3);
  v_table text;
  v_amount_col text;
  v_date_col text;
  v_movement_type text;
  v_link public.cash_bank_source_links;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to link financial sources.';
  END IF;
  CASE p_source_type
    WHEN 'customer_payment' THEN v_table:='payments'; v_amount_col:='amount'; v_date_col:='payment_date'; v_movement_type:='customer_receipt';
    WHEN 'customer_refund' THEN v_table:='payment_refunds'; v_amount_col:='amount'; v_date_col:='refund_date'; v_movement_type:='customer_refund';
    WHEN 'vendor_payment' THEN v_table:='vendor_payments'; v_amount_col:='amount'; v_date_col:='payment_date'; v_movement_type:='vendor_payment';
    WHEN 'vendor_refund' THEN v_table:='vendor_payment_refunds'; v_amount_col:='amount'; v_date_col:='refund_date'; v_movement_type:='vendor_refund';
    WHEN 'expense' THEN v_table:='expenses'; v_amount_col:='total_amount'; v_date_col:='expense_date'; v_movement_type:='expense';
    ELSE RAISE EXCEPTION 'Unsupported cash source type.';
  END CASE;
  IF p_source_type='customer_refund' THEN
    SELECT pr.amount,pr.refund_date,p.transaction_currency INTO v_amount,v_date,v_currency
    FROM public.payment_refunds pr
    JOIN public.payments p ON p.id=pr.original_payment_id AND p.business_id=pr.business_id
    WHERE pr.business_id=p_business_id AND pr.id=p_source_id AND pr.status='recorded';
  ELSIF p_source_type='vendor_refund' THEN
    SELECT vr.amount,vr.refund_date,vp.transaction_currency INTO v_amount,v_date,v_currency
    FROM public.vendor_payment_refunds vr
    JOIN public.vendor_payments vp ON vp.id=vr.original_vendor_payment_id AND vp.business_id=vr.business_id
    WHERE vr.business_id=p_business_id AND vr.id=p_source_id AND vr.status='recorded';
  ELSIF p_source_type IN ('customer_payment','vendor_payment') THEN
    EXECUTE format('SELECT %I::numeric,%I::date,transaction_currency::char(3) FROM public.%I WHERE business_id=$1 AND id=$2 AND status IN (''recorded'',''reversed'')',v_amount_col,v_date_col,v_table)
      INTO v_amount,v_date,v_currency USING p_business_id,p_source_id;
  ELSE
    EXECUTE format('SELECT %I::numeric,%I::date,transaction_currency::char(3) FROM public.%I WHERE business_id=$1 AND id=$2 AND status=''recorded''',v_amount_col,v_date_col,v_table)
      INTO v_amount,v_date,v_currency USING p_business_id,p_source_id;
  END IF;
  IF v_amount IS NULL OR v_amount<=0 THEN
    RAISE EXCEPTION 'Recorded source transaction was not found or has no positive amount.';
  END IF;
  SELECT * INTO v_link FROM public.cash_bank_source_links
    WHERE business_id=p_business_id AND source_type=p_source_type AND source_id=p_source_id;
  IF FOUND THEN
    IF v_link.account_id<>p_account_id THEN
      RAISE EXCEPTION 'This source transaction is already linked to a different cash/bank account.';
    END IF;
    SELECT * INTO v_row FROM public.cash_bank_movements WHERE business_id=p_business_id AND id=v_link.movement_id;
    RETURN v_row;
  END IF;
  SELECT * INTO v_account FROM public.cash_bank_accounts
    WHERE business_id=p_business_id AND id=p_account_id AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active cash/bank account not found in this business.'; END IF;
  IF v_currency IS NULL OR v_currency<>v_account.currency THEN
    RAISE EXCEPTION 'Source transaction currency does not match the selected cash/bank account.';
  END IF;
  v_row := public.rpc_record_cash_bank_movement(p_business_id,p_account_id,v_movement_type,v_date,v_amount,
    'Linked source: '||p_source_type||' '||p_source_id,p_source_id::text,'source:'||p_source_type||':'||p_source_id);
  INSERT INTO public.cash_bank_source_links(business_id,source_type,source_id,account_id,movement_id,created_by)
  VALUES(p_business_id,p_source_type,p_source_id,p_account_id,v_row.id,auth.uid());
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'link_cash_bank_source','cash_bank_source_links',v_row.id,
    jsonb_build_object('source_type',p_source_type,'source_id',p_source_id,'account_id',p_account_id));
  RETURN v_row;
END $$;
REVOKE ALL ON FUNCTION public.rpc_link_cash_bank_source(uuid,text,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.rpc_link_cash_bank_source(uuid,text,uuid,uuid) TO authenticated;
