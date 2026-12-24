DO $$
DECLARE
  cash_id uuid;
  restored_balance numeric;
BEGIN
  IF (SELECT count(*) FROM public.businesses) <> 2 THEN
    RAISE EXCEPTION 'Restored fixture business count mismatch.';
  END IF;
  IF (SELECT count(*) FROM public.cash_bank_accounts) <> 3 THEN
    RAISE EXCEPTION 'Restored cash/bank account count mismatch.';
  END IF;
  IF (SELECT count(*) FROM public.cash_bank_movements) <> 10 THEN
    RAISE EXCEPTION 'Restored movement count mismatch.';
  END IF;
  IF (SELECT count(*) FROM public.cash_bank_movements WHERE status='voided') <> 3 THEN
    RAISE EXCEPTION 'Restored transfer void state mismatch.';
  END IF;
  IF (SELECT count(*) FROM public.warehouses) <> 2 THEN RAISE EXCEPTION 'Restored warehouse count mismatch.'; END IF;
  IF (SELECT count(*) FROM public.inventory_movements) <> 7 THEN RAISE EXCEPTION 'Restored inventory movement count mismatch.'; END IF;
  IF (SELECT count(*) FROM public.inventory_movements WHERE status='voided') <> 3 THEN RAISE EXCEPTION 'Restored inventory reversal status mismatch.'; END IF;
  IF (SELECT count(*) FROM public.vendor_return_cases WHERE status='voided') <> 2 THEN RAISE EXCEPTION 'Restored vendor return reversal status mismatch.'; END IF;
  IF (SELECT count(*) FROM public.vendor_return_cases) <> 2 THEN RAISE EXCEPTION 'Restored vendor return count mismatch.'; END IF;
  IF (SELECT count(*) FROM public.customer_order_adjustments) <> 1 THEN RAISE EXCEPTION 'Restored customer adjustment count mismatch.'; END IF;
  IF (SELECT count(*) FROM public.customer_order_adjustments WHERE status='voided') <> 1 THEN RAISE EXCEPTION 'Restored customer adjustment reversal status mismatch.'; END IF;
  IF (SELECT count(*) FROM public.cash_bank_source_links) <> 6 THEN RAISE EXCEPTION 'Restored source link count mismatch.'; END IF;
  IF (SELECT count(*) FROM public.cash_bank_reconciliations WHERE status='reconciled') <> 1 THEN RAISE EXCEPTION 'Restored reconciliation count mismatch.'; END IF;
  IF (SELECT count(*) FROM public.cash_bank_reconciliation_items) <> 1 THEN RAISE EXCEPTION 'Restored reconciliation item count mismatch.'; END IF;
  SELECT id INTO cash_id FROM public.cash_bank_accounts WHERE name='Cash Drawer';
  SELECT a.opening_balance + COALESCE(SUM(
    CASE WHEN m.status <> 'posted' THEN 0
      WHEN m.movement_type IN ('customer_receipt','vendor_refund','deposit','transfer_in','adjustment') THEN m.amount
      ELSE -m.amount END
  ),0) INTO restored_balance
  FROM public.cash_bank_accounts a LEFT JOIN public.cash_bank_movements m
    ON m.business_id=a.business_id AND m.account_id=a.id
  WHERE a.id=cash_id GROUP BY a.id;
  IF restored_balance <> 1295 THEN
    RAISE EXCEPTION 'Restored cash account balance mismatch: %', restored_balance;
  END IF;
  IF has_function_privilege('anon','public.rls_auto_enable()','EXECUTE')
     OR has_function_privilege('authenticated','public.rls_auto_enable()','EXECUTE') THEN
    RAISE EXCEPTION 'Restored database re-exposed the internal event-trigger function.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtfoid='public.rls_auto_enable()'::regprocedure) THEN
    RAISE EXCEPTION 'Restored database lost the internal event trigger.';
  END IF;
END $$;
