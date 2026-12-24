DO $$
DECLARE
  b uuid := '11111111-1111-4111-8111-111111111111';
  a public.cash_bank_accounts;
  a_cash public.cash_bank_accounts;
  w public.warehouses;
  w2 public.warehouses;
  transfer_out public.inventory_movements;
  vref public.vendor_return_cases;
  vaccept public.vendor_return_cases;
  linked public.cash_bank_movements;
  linked_retry public.cash_bank_movements;
  rec public.cash_bank_reconciliations;
  stock numeric;
  adjustment public.customer_order_adjustments;
  failed boolean := false;
BEGIN
  INSERT INTO public.products(id,business_id) VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001',b);
  INSERT INTO public.parties(id,business_id) VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002',b);
  INSERT INTO public.party_roles(business_id,party_id,role)
  VALUES(b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002'::uuid,'vendor');
  INSERT INTO public.invoices(id,business_id,status) VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0003',b,'issued');
  INSERT INTO public.purchase_bills(id,business_id,document_number,status,party_id,issue_date,transaction_currency,exchange_rate,grand_total)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020',b,'BILL-TEST-001','issued',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002',DATE '2026-12-24','PKR',1,1000);
  INSERT INTO public.purchase_bill_items(business_id,purchase_bill_id,product_id,quantity,unit_cost)
  VALUES(b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020'::uuid,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,10,100);

  PERFORM set_config('test.business_role','viewer',true);
  failed := false;
  BEGIN
    PERFORM public.rpc_create_warehouse(b,'Unauthorized Warehouse','Should fail',false);
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Viewer role was allowed to create a warehouse.'; END IF;
  PERFORM set_config('test.business_role','owner',true);
  PERFORM set_config('test.allowed_business_id','22222222-2222-4222-8222-222222222222',true);
  failed := false;
  BEGIN
    PERFORM public.rpc_create_warehouse(b,'Cross-Tenant Warehouse','Should fail',false);
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Cross-tenant warehouse creation was allowed.'; END IF;
  PERFORM set_config('test.allowed_business_id',b::text,true);

  adjustment := public.rpc_record_customer_order_adjustment(b,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0003'::uuid,'ADJ-TEST-001',DATE '2026-12-24',
    1000,700,900,0,'Customer order reduced','customer-adjustment-1');
  IF adjustment.customer_credit_amount<>300 OR adjustment.cash_refund_due<>200 OR adjustment.remaining_receivable<>0 THEN
    RAISE EXCEPTION 'Customer order adjustment calculation is incorrect.';
  END IF;
  IF (SELECT count(*) FROM public.customer_order_adjustments WHERE business_id=b AND client_request_id='customer-adjustment-1')<>1 THEN
    RAISE EXCEPTION 'Customer adjustment idempotency failed.';
  END IF;
  failed := false;
  BEGIN
    PERFORM public.rpc_record_customer_order_adjustment(b,
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0003'::uuid,'ADJ-TEST-TAMPER',DATE '2026-12-24',
      1000,700,901,0,'Tampered payment baseline','customer-adjustment-tamper');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Customer adjustment accepted client-supplied payment totals that differ from the ledger.'; END IF;
  PERFORM public.rpc_void_customer_order_adjustment(b,adjustment.id,'Test customer adjustment reversal');
  IF (SELECT status FROM public.customer_order_adjustments WHERE id=adjustment.id)<>'voided' THEN
    RAISE EXCEPTION 'Customer adjustment reversal did not mark the adjustment voided.';
  END IF;
  SELECT * INTO a FROM public.cash_bank_accounts WHERE business_id=b AND name='Main Bank';
  SELECT * INTO a_cash FROM public.cash_bank_accounts WHERE business_id=b AND name='Cash Drawer';
  w := public.rpc_create_warehouse(b,'Returns Warehouse','Test fixture',true);
  PERFORM public.rpc_record_inventory_movement(b,w.id,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,
    'opening',10,DATE '2026-12-24','Initial test stock',100,'stock-opening-1');
  failed := false;
  BEGIN
    PERFORM public.rpc_record_inventory_movement(b,w.id,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,
      'opening',11,DATE '2026-12-24','Initial test stock',100,'stock-opening-1');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Changed inventory movement retry payload was accepted.'; END IF;
  failed := false;
  BEGIN
    PERFORM public.rpc_record_inventory_movement(b,w.id,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,
      'transfer_in',1,DATE '2026-12-24','Orphan transfer',100,'orphan-transfer');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Unpaired transfer movement was accepted.'; END IF;
  w2 := public.rpc_create_warehouse(b,'Secondary Warehouse','Transfer test',false);
  PERFORM * FROM public.rpc_transfer_inventory_between_warehouses(b,w.id,w2.id,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,3,DATE '2026-12-24','Test warehouse transfer',100,'stock-transfer-1');
  PERFORM * FROM public.rpc_transfer_inventory_between_warehouses(b,w.id,w2.id,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,3,DATE '2026-12-24','Test warehouse transfer',100,'stock-transfer-1');
  failed := false;
  BEGIN
    PERFORM * FROM public.rpc_transfer_inventory_between_warehouses(b,w.id,w2.id,
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,4,DATE '2026-12-24','Test warehouse transfer',100,'stock-transfer-1');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Changed warehouse transfer retry payload was accepted.'; END IF;
  SELECT * INTO transfer_out FROM public.inventory_movements
    WHERE business_id=b AND client_request_id='stock-transfer-1:out';
  IF (SELECT count(*) FROM public.inventory_movements WHERE business_id=b AND transfer_group_id=transfer_out.transfer_group_id)<>2 THEN
    RAISE EXCEPTION 'Warehouse transfer did not create exactly two linked movements.';
  END IF;
  PERFORM * FROM public.rpc_void_inventory_movement(b,transfer_out.id,'Reverse test transfer');
  IF (SELECT count(*) FROM public.inventory_movements WHERE business_id=b AND transfer_group_id=transfer_out.transfer_group_id AND status='voided')<>2 THEN
    RAISE EXCEPTION 'Voiding one transfer side did not reverse both sides.';
  END IF;
  SELECT coalesce(sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END),0)
    INTO stock FROM public.inventory_movements WHERE business_id=b AND warehouse_id=w.id
      AND product_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid AND status='posted';
  IF stock<>10 THEN RAISE EXCEPTION 'Source stock was not restored after transfer reversal.'; END IF;
  SELECT coalesce(sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END),0)
    INTO stock FROM public.inventory_movements WHERE business_id=b AND warehouse_id=w2.id
      AND product_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid AND status='posted';
  IF stock<>0 THEN RAISE EXCEPTION 'Destination stock was not restored after transfer reversal.'; END IF;
  PERFORM * FROM public.rpc_transfer_inventory_between_warehouses(b,w.id,w2.id,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,2,DATE '2026-12-24','Transfer later consumed',100,'stock-transfer-consumed');
  PERFORM public.rpc_record_inventory_movement(b,w2.id,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,
    'issue',1,DATE '2026-12-24','Consume destination stock',100,'stock-destination-issue');
  SELECT * INTO transfer_out FROM public.inventory_movements
    WHERE business_id=b AND client_request_id='stock-transfer-consumed:out';
  failed := false;
  BEGIN
    PERFORM * FROM public.rpc_void_inventory_movement(b,transfer_out.id,'Should not reverse consumed transfer');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Transfer reversal was allowed after destination stock was consumed.'; END IF;

  -- Vendor refusal: physical goods return to warehouse; vendor credit remains zero.
  vref := public.rpc_record_vendor_return(b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002'::uuid,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,2,'refused',0,DATE '2026-12-24',
    'Vendor refused the return',w.id,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020'::uuid,'vendor-return-refused-1');
  IF vref.vendor_credit_amount<>0 OR vref.inventory_movement_id IS NULL OR vref.warehouse_id<>w.id THEN
    RAISE EXCEPTION 'Refused vendor return did not preserve vendor ledger and receive stock.';
  END IF;
  IF (SELECT unit_cost FROM public.inventory_movements WHERE id=vref.inventory_movement_id)<>100 THEN
    RAISE EXCEPTION 'Refused return did not preserve the original purchase unit cost.';
  END IF;
  IF (SELECT balance_due FROM public.v_purchase_bill_balances WHERE purchase_bill_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020')<>1000 THEN
    RAISE EXCEPTION 'Refused vendor return incorrectly reduced the vendor payable.';
  END IF;
  -- Idempotent retry must not create a second return or stock movement.
  IF (SELECT count(*) FROM public.vendor_return_cases WHERE business_id=b AND client_request_id='vendor-return-refused-1')<>1 THEN
    RAISE EXCEPTION 'Vendor return idempotency failed.';
  END IF;
  SELECT sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END)
    INTO stock FROM public.inventory_movements WHERE business_id=b AND warehouse_id=w.id
      AND product_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid AND status='posted';
  IF stock<>10 THEN RAISE EXCEPTION 'Refused return stock receipt mismatch: %',stock; END IF;
  PERFORM public.rpc_void_vendor_return_case(b,vref.id,'Test refused return reversal');
  IF (SELECT status FROM public.inventory_movements WHERE id=vref.inventory_movement_id)<>'voided' THEN
    RAISE EXCEPTION 'Voiding refused vendor return did not reverse its warehouse receipt.';
  END IF;
  SELECT sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END)
    INTO stock FROM public.inventory_movements WHERE business_id=b AND warehouse_id=w.id
      AND product_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid AND status='posted';
  IF stock<>8 THEN RAISE EXCEPTION 'Refused return reversal did not restore warehouse stock: %',stock; END IF;

  -- Accepted vendor return records credit and must not add warehouse stock.
  vaccept := public.rpc_record_vendor_return(b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002'::uuid,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,1,'accepted',350,DATE '2026-12-24',
    'Vendor accepted the return',NULL,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020'::uuid,'vendor-return-accepted-1');
  IF vaccept.vendor_credit_amount<>350 OR vaccept.inventory_movement_id IS NOT NULL THEN
    RAISE EXCEPTION 'Accepted vendor return must record vendor credit without warehouse receipt.';
  END IF;
  PERFORM public.rpc_record_vendor_return(b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002'::uuid,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,1,'accepted',350,DATE '2026-12-24',
    'Vendor accepted the return',NULL,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020'::uuid,'vendor-return-accepted-1');
  failed := false;
  BEGIN
    PERFORM public.rpc_record_vendor_return(b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002'::uuid,
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,1,'accepted',351,DATE '2026-12-24',
      'Vendor accepted the return',NULL,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020'::uuid,'vendor-return-accepted-1');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Changed vendor return retry payload was accepted.'; END IF;
  IF (SELECT balance_due FROM public.v_purchase_bill_balances WHERE purchase_bill_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020')<>650 THEN
    RAISE EXCEPTION 'Accepted vendor credit was not applied to the purchase-bill payable.';
  END IF;
  PERFORM public.rpc_void_vendor_return_case(b,vaccept.id,'Test accepted return reversal');
  IF (SELECT balance_due FROM public.v_purchase_bill_balances WHERE purchase_bill_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0020')<>1000 THEN
    RAISE EXCEPTION 'Voiding accepted vendor return did not restore the purchase-bill payable.';
  END IF;

  -- Source-linking uses the existing payment row exactly once.
  INSERT INTO public.payments(id,business_id,amount,payment_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0010',b,125,DATE '2026-12-24');
  linked := public.rpc_link_cash_bank_source(b,'customer_payment',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0010'::uuid,a.id);
  linked_retry := public.rpc_link_cash_bank_source(b,'customer_payment',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0010'::uuid,a.id);
  IF linked.id<>linked_retry.id OR linked.movement_type<>'customer_receipt' OR linked.amount<>125 THEN
    RAISE EXCEPTION 'Cash source link did not create/reuse one matching movement.';
  END IF;
  IF (SELECT count(*) FROM public.cash_bank_source_links WHERE business_id=b AND source_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0010')<>1 THEN
    RAISE EXCEPTION 'Duplicate cash source link was created.';
  END IF;
  failed := false;
  BEGIN
    PERFORM * FROM public.rpc_void_cash_bank_movement(b,linked.id,'Manual source-linked void');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Cash movement linked to an active source was manually voided.'; END IF;
  failed := false;
  BEGIN
    PERFORM public.rpc_link_cash_bank_source(b,'customer_payment',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0010'::uuid,a_cash.id);
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Existing source link was silently moved to another cash account.'; END IF;

  INSERT INTO public.payment_refunds(id,business_id,original_payment_id,amount,refund_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0011',b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0010'::uuid,25,DATE '2026-12-24');
  INSERT INTO public.vendor_payments(id,business_id,amount,payment_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0012',b,40,DATE '2026-12-24');
  INSERT INTO public.vendor_payment_refunds(id,business_id,original_vendor_payment_id,amount,refund_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0013',b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0012'::uuid,10,DATE '2026-12-24');
  INSERT INTO public.expenses(id,business_id,total,total_amount,expense_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0014',b,15,15,DATE '2026-12-24');
  PERFORM public.rpc_link_cash_bank_source(b,'customer_refund','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0011'::uuid,a_cash.id);
  PERFORM public.rpc_link_cash_bank_source(b,'vendor_payment','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0012'::uuid,a_cash.id);
  PERFORM public.rpc_link_cash_bank_source(b,'vendor_refund','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0013'::uuid,a_cash.id);
  linked := public.rpc_link_cash_bank_source(b,'expense','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0014'::uuid,a_cash.id);
  IF linked.movement_type<>'expense' OR linked.amount<>15 THEN
    RAISE EXCEPTION 'Expense Cash & Bank link did not use expenses.total_amount.';
  END IF;
  INSERT INTO public.payments(id,business_id,amount,transaction_currency,payment_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0015',b,50,'USD',DATE '2026-12-24');
  INSERT INTO public.payment_refunds(id,business_id,original_payment_id,amount,refund_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0017',b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0015'::uuid,10,DATE '2026-12-24');
  failed := false;
  BEGIN
    PERFORM public.rpc_link_cash_bank_source(b,'customer_refund','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0017'::uuid,a_cash.id);
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Refund inherited currency mismatch was accepted.'; END IF;
  INSERT INTO public.vendor_payments(id,business_id,amount,transaction_currency,payment_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0018',b,50,'USD',DATE '2026-12-24');
  INSERT INTO public.vendor_payment_refunds(id,business_id,original_vendor_payment_id,amount,refund_date)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0019',b,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0018'::uuid,10,DATE '2026-12-24');
  failed := false;
  BEGIN
    PERFORM public.rpc_link_cash_bank_source(b,'vendor_refund','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0019'::uuid,a_cash.id);
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Vendor refund inherited currency mismatch was accepted.'; END IF;
  failed := false;
  BEGIN
    PERFORM public.rpc_link_cash_bank_source(b,'customer_payment','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0015'::uuid,a_cash.id);
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Source/account currency mismatch was accepted.'; END IF;
  INSERT INTO public.payments(id,business_id,amount,payment_date,status)
  VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0016',b,50,DATE '2026-12-24','reversed');
  linked_retry := public.rpc_link_cash_bank_source(b,'customer_payment',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0016'::uuid,a_cash.id);
  IF linked_retry.movement_type<>'customer_receipt' OR linked_retry.amount<>50 THEN
    RAISE EXCEPTION 'Reversed payment was not retained as a historical cash receipt.';
  END IF;

  -- Reconcile the bank account whose only test transfer was voided.
  rec := public.rpc_create_cash_bank_reconciliation(b,a.id,DATE '2026-12-24',DATE '2026-12-24',200,325,'Fixture statement');
  PERFORM public.rpc_match_cash_bank_reconciliation(b,rec.id,linked.id);
  rec := public.rpc_finalize_cash_bank_reconciliation(b,rec.id);
  IF rec.status<>'reconciled' OR rec.difference<>0 THEN
    RAISE EXCEPTION 'Cash/bank reconciliation did not finalize at zero difference.';
  END IF;
  failed := false;
  BEGIN
    PERFORM public.rpc_create_cash_bank_reconciliation(b,a.id,DATE '2026-12-24',DATE '2026-12-24',325,325,'Duplicate overlapping statement');
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'Overlapping bank reconciliation period was accepted.'; END IF;
  UPDATE public.expenses SET status='voided' WHERE business_id=b AND id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0014';
  IF (SELECT m.status FROM public.cash_bank_movements m JOIN public.cash_bank_source_links l
      ON l.business_id=m.business_id AND l.movement_id=m.id
      WHERE l.business_id=b AND l.source_type='expense' AND l.source_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0014')<>'voided' THEN
    RAISE EXCEPTION 'Voiding a source expense did not void its linked Cash & Bank movement.';
  END IF;

  IF has_table_privilege('authenticated','public.inventory_movements','INSERT')
     OR has_table_privilege('authenticated','public.vendor_return_cases','INSERT')
     OR has_table_privilege('authenticated','public.cash_bank_source_links','INSERT') THEN
    RAISE EXCEPTION 'Direct authenticated table writes must remain denied.';
  END IF;
END $$;
