DO $$
DECLARE
  b1 uuid := '11111111-1111-4111-8111-111111111111';
  b2 uuid := '22222222-2222-4222-8222-222222222222';
  a_cash public.cash_bank_accounts;
  a_bank public.cash_bank_accounts;
  a_usd public.cash_bank_accounts;
  m1 public.cash_bank_movements;
  m2 public.cash_bank_movements;
  retry public.cash_bank_movements;
  transfer_rows integer;
  balance numeric;
  failed boolean;
BEGIN
  INSERT INTO public.businesses(id) VALUES (b1),(b2);
  INSERT INTO public.currencies(code) VALUES ('PKR'),('USD');

  a_cash := public.rpc_create_cash_bank_account(b1,'Cash Drawer','cash','PKR',1000,NULL,NULL);
  a_bank := public.rpc_create_cash_bank_account(b1,'Main Bank','bank','PKR',200,'Demo Bank','****1234');
  a_usd := public.rpc_create_cash_bank_account(b1,'USD Account','bank','USD',10,'Demo Bank','****9876');

  m1 := public.rpc_record_cash_bank_movement(b1,a_cash.id,'customer_receipt',DATE '2026-12-24',500,'Customer payment',NULL,'req-receipt');
  retry := public.rpc_record_cash_bank_movement(b1,a_cash.id,'customer_receipt',DATE '2026-12-24',500,'Customer payment',NULL,'req-receipt');
  IF m1.id <> retry.id THEN RAISE EXCEPTION 'Movement idempotency failed.'; END IF;

  m2 := public.rpc_record_cash_bank_movement(b1,a_cash.id,'expense',DATE '2026-12-24',200,'Petty cash expense',NULL,'req-expense');
  IF m2.currency <> 'PKR' THEN RAISE EXCEPTION 'Movement currency was not copied from account.'; END IF;

  SELECT count(*) INTO transfer_rows
  FROM public.rpc_transfer_cash_bank(b1,a_cash.id,a_bank.id,DATE '2026-12-24',100,'Cash to bank',NULL,'req-transfer');
  IF transfer_rows <> 2 THEN RAISE EXCEPTION 'Transfer did not create two linked entries.'; END IF;

  SELECT count(*) INTO transfer_rows
  FROM public.rpc_transfer_cash_bank(b1,a_cash.id,a_bank.id,DATE '2026-12-24',100,'Cash to bank',NULL,'req-transfer');
  IF transfer_rows <> 2 THEN RAISE EXCEPTION 'Transfer idempotency did not return the existing pair.'; END IF;

  SELECT * INTO m1 FROM public.cash_bank_movements
  WHERE business_id=b1 AND client_request_id='req-transfer:out';
  SELECT count(*) INTO transfer_rows
  FROM public.rpc_void_cash_bank_movement(b1,m1.id,'Duplicate transfer entry');
  IF transfer_rows <> 2 THEN RAISE EXCEPTION 'Voiding one transfer side did not void both sides.'; END IF;

  SELECT a.opening_balance + COALESCE(SUM(
    CASE WHEN m.status <> 'posted' THEN 0
      WHEN m.movement_type IN ('customer_receipt','vendor_refund','deposit','transfer_in','adjustment') THEN m.amount
      ELSE -m.amount END
  ),0) INTO balance
  FROM public.cash_bank_accounts a LEFT JOIN public.cash_bank_movements m
    ON m.business_id=a.business_id AND m.account_id=a.id
  WHERE a.id=a_cash.id GROUP BY a.id;
  IF balance <> 1300 THEN RAISE EXCEPTION 'Unexpected cash balance after voided transfer: %',balance; END IF;

  failed := false;
  BEGIN
    PERFORM public.rpc_record_cash_bank_movement(b2,a_cash.id,'deposit',DATE '2026-12-24',1,'Cross tenant');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Cross-business account reference was accepted.'; END IF;

  failed := false;
  BEGIN
    PERFORM public.rpc_transfer_cash_bank(b1,a_cash.id,a_usd.id,DATE '2026-12-24',1,'Cross currency');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Cross-currency transfer was accepted.'; END IF;

  failed := false;
  BEGIN
    PERFORM public.rpc_void_cash_bank_movement(b1,m2.id,' ');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Blank void reason was accepted.'; END IF;

  IF has_table_privilege('authenticated','public.cash_bank_movements','INSERT') THEN
    RAISE EXCEPTION 'Authenticated role unexpectedly has direct movement INSERT privilege.';
  END IF;
  IF NOT has_table_privilege('authenticated','public.cash_bank_movements','SELECT') THEN
    RAISE EXCEPTION 'Authenticated role lacks movement SELECT privilege.';
  END IF;
  IF has_function_privilege('anon','public.rls_auto_enable()','EXECUTE')
     OR has_function_privilege('authenticated','public.rls_auto_enable()','EXECUTE') THEN
    RAISE EXCEPTION 'Internal RLS event-trigger function is exposed to API roles.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtfoid='public.rls_auto_enable()'::regprocedure) THEN
    RAISE EXCEPTION 'Internal RLS event trigger was detached during hardening.';
  END IF;
END $$;
