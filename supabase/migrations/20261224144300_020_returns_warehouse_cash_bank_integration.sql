-- OpenBiz Manager migration 020: operational returns, stock ledger, source-linked cash and reconciliation.
-- Forward-only; does not rewrite or backfill existing financial records.

CREATE TABLE IF NOT EXISTS public.warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  location text,
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,id),
  UNIQUE (business_id,name)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_one_default
  ON public.warehouses(business_id) WHERE is_default AND is_active;

CREATE TABLE IF NOT EXISTS public.inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL,
  product_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN
    ('opening','receipt','issue','transfer_in','transfer_out','adjustment_in','adjustment_out')),
  quantity numeric(22,4) NOT NULL CHECK (quantity > 0),
  unit_cost numeric(22,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  movement_date date NOT NULL DEFAULT current_date,
  source_type text,
  source_id uuid,
  transfer_group_id uuid,
  client_request_id text,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','voided')),
  void_reason text,
  voided_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,id),
  FOREIGN KEY (business_id,warehouse_id) REFERENCES public.warehouses(business_id,id) ON DELETE RESTRICT,
  CHECK ((status='posted' AND void_reason IS NULL AND voided_at IS NULL)
      OR (status='voided' AND char_length(btrim(coalesce(void_reason,'')))>0 AND voided_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_stock
  ON public.inventory_movements(business_id,warehouse_id,product_id,movement_date,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_movement_request
  ON public.inventory_movements(business_id,client_request_id) WHERE client_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.customer_order_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL,
  adjustment_number text NOT NULL,
  adjustment_date date NOT NULL DEFAULT current_date,
  original_total numeric(22,4) NOT NULL CHECK (original_total >= 0),
  revised_total numeric(22,4) NOT NULL CHECK (revised_total >= 0 AND revised_total <= original_total),
  customer_payments_received numeric(22,4) NOT NULL DEFAULT 0 CHECK (customer_payments_received >= 0),
  previous_refunds numeric(22,4) NOT NULL DEFAULT 0 CHECK (previous_refunds >= 0 AND previous_refunds <= customer_payments_received),
  customer_credit_amount numeric(22,4) NOT NULL CHECK (customer_credit_amount >= 0),
  cash_refund_due numeric(22,4) NOT NULL CHECK (cash_refund_due >= 0),
  remaining_receivable numeric(22,4) NOT NULL CHECK (remaining_receivable >= 0),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  client_request_id text,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','voided')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,id),
  UNIQUE (business_id,adjustment_number)
);
CREATE INDEX IF NOT EXISTS idx_customer_order_adjustments_invoice
  ON public.customer_order_adjustments(business_id,invoice_id,adjustment_date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_order_adjustment_request
  ON public.customer_order_adjustments(business_id,client_request_id) WHERE client_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.vendor_return_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  vendor_id uuid NOT NULL,
  purchase_bill_id uuid,
  warehouse_id uuid,
  product_id uuid NOT NULL,
  return_number text NOT NULL,
  return_date date NOT NULL DEFAULT current_date,
  quantity numeric(22,4) NOT NULL CHECK (quantity > 0),
  disposition text NOT NULL CHECK (disposition IN ('accepted','refused')),
  vendor_credit_amount numeric(22,4) NOT NULL DEFAULT 0 CHECK (vendor_credit_amount >= 0),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  inventory_movement_id uuid,
  client_request_id text,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','voided')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,id),
  UNIQUE (business_id,return_number),
  FOREIGN KEY (business_id,warehouse_id) REFERENCES public.warehouses(business_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id,inventory_movement_id) REFERENCES public.inventory_movements(business_id,id) ON DELETE RESTRICT,
  CHECK ((disposition='refused' AND warehouse_id IS NOT NULL AND vendor_credit_amount=0 AND inventory_movement_id IS NOT NULL)
      OR (disposition='accepted' AND vendor_credit_amount>=0 AND inventory_movement_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_vendor_returns_vendor
  ON public.vendor_return_cases(business_id,vendor_id,return_date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_vendor_return_request
  ON public.vendor_return_cases(business_id,client_request_id) WHERE client_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.cash_bank_source_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('customer_payment','customer_refund','vendor_payment','vendor_refund','expense')),
  source_id uuid NOT NULL,
  account_id uuid NOT NULL,
  movement_id uuid NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,source_type,source_id),
  FOREIGN KEY (business_id,account_id) REFERENCES public.cash_bank_accounts(business_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id,movement_id) REFERENCES public.cash_bank_movements(business_id,id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.cash_bank_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  statement_start date NOT NULL,
  statement_end date NOT NULL,
  opening_balance numeric(22,4) NOT NULL,
  statement_closing_balance numeric(22,4) NOT NULL,
  ledger_closing_balance numeric(22,4),
  difference numeric(22,4),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','reconciled','voided')),
  notes text,
  reconciled_by uuid,
  reconciled_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id,id),
  FOREIGN KEY (business_id,account_id) REFERENCES public.cash_bank_accounts(business_id,id) ON DELETE RESTRICT,
  CHECK (statement_end >= statement_start),
  CHECK ((status='reconciled' AND reconciled_at IS NOT NULL AND reconciled_by IS NOT NULL)
      OR status<>'reconciled')
);
CREATE TABLE IF NOT EXISTS public.cash_bank_reconciliation_items (
  business_id uuid NOT NULL,
  reconciliation_id uuid NOT NULL,
  movement_id uuid NOT NULL,
  matched_at timestamptz NOT NULL DEFAULT now(),
  matched_by uuid,
  PRIMARY KEY (business_id,reconciliation_id,movement_id),
  FOREIGN KEY (business_id,reconciliation_id) REFERENCES public.cash_bank_reconciliations(business_id,id) ON DELETE CASCADE,
  FOREIGN KEY (business_id,movement_id) REFERENCES public.cash_bank_movements(business_id,id) ON DELETE RESTRICT
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['warehouses','inventory_movements','customer_order_adjustments','vendor_return_cases',
    'cash_bank_source_links','cash_bank_reconciliations','cash_bank_reconciliation_items'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_select',t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (public.auth_has_business_access(business_id))',t||'_select',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_insert',t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (false)',t||'_insert',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_update',t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (false) WITH CHECK (false)',t||'_update',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',t||'_delete',t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (false)',t||'_delete',t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon',t);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated',t);
  END LOOP;
END $$;



-- Apply accepted vendor return credits directly to purchase-bill balances.
CREATE OR REPLACE VIEW public.v_purchase_bill_balances AS
WITH alloc_totals AS (
  SELECT vpa.business_id,vpa.purchase_bill_id,COALESCE(sum(vpa.allocated_amount),0)::numeric(22,4) AS gross_paid
  FROM public.vendor_payment_allocations vpa GROUP BY vpa.business_id,vpa.purchase_bill_id
), refund_totals AS (
  SELECT vra.business_id,vra.purchase_bill_id,COALESCE(sum(vra.refunded_amount),0)::numeric(22,4) AS refunded_allocated
  FROM public.vendor_refund_allocations vra
  JOIN public.vendor_payment_refunds vpr ON vpr.id=vra.vendor_payment_refund_id AND vpr.business_id=vra.business_id
  WHERE vpr.status='recorded' GROUP BY vra.business_id,vra.purchase_bill_id
), return_totals AS (
  SELECT business_id,purchase_bill_id,COALESCE(sum(vendor_credit_amount),0)::numeric(22,4) AS vendor_credit_applied
  FROM public.vendor_return_cases WHERE disposition='accepted' AND status='posted' AND purchase_bill_id IS NOT NULL
  GROUP BY business_id,purchase_bill_id
), calc AS (
  SELECT pb.id AS purchase_bill_id,pb.business_id,pb.document_number,pb.status AS document_status,pb.party_id,
    pb.issue_date,pb.due_date,pb.transaction_currency,pb.grand_total,
    COALESCE(at.gross_paid,0)::numeric(22,4) AS gross_paid,
    COALESCE(rt.refunded_allocated,0)::numeric(22,4) AS refunded_allocated,
    (COALESCE(at.gross_paid,0)-COALESCE(rt.refunded_allocated,0))::numeric(22,4) AS net_amount_paid,
    COALESCE(vrt.vendor_credit_applied,0)::numeric(22,4) AS vendor_credit_applied,
    CASE WHEN pb.status='cancelled' THEN 0::numeric(22,4)
      ELSE (pb.grand_total-(COALESCE(at.gross_paid,0)-COALESCE(rt.refunded_allocated,0))-COALESCE(vrt.vendor_credit_applied,0))::numeric(22,4)
    END AS balance_due
  FROM public.purchase_bills pb
  LEFT JOIN alloc_totals at ON at.purchase_bill_id=pb.id AND at.business_id=pb.business_id
  LEFT JOIN refund_totals rt ON rt.purchase_bill_id=pb.id AND rt.business_id=pb.business_id
  LEFT JOIN return_totals vrt ON vrt.purchase_bill_id=pb.id AND vrt.business_id=pb.business_id
)
SELECT purchase_bill_id,business_id,document_number,document_status,party_id,issue_date,due_date,transaction_currency,
  grand_total,gross_paid,refunded_allocated,net_amount_paid,balance_due,
  CASE WHEN document_status='cancelled' THEN 'cancelled'
    WHEN document_status='draft' THEN 'draft'
    WHEN balance_due<=0 THEN 'paid'
    WHEN due_date IS NOT NULL AND due_date<CURRENT_DATE THEN 'overdue'
    WHEN net_amount_paid>0 OR vendor_credit_applied>0 THEN 'partially_paid'
    ELSE 'unpaid' END AS payment_status,
  vendor_credit_applied
FROM calc;

CREATE OR REPLACE FUNCTION public.rpc_record_customer_order_adjustment(
  p_business_id uuid,p_invoice_id uuid,p_adjustment_number text,p_adjustment_date date,
  p_original_total numeric,p_revised_total numeric,p_customer_payments_received numeric,
  p_previous_refunds numeric,p_reason text,p_client_request_id text DEFAULT NULL
) RETURNS public.customer_order_adjustments LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v public.customer_order_adjustments; v_net_paid numeric; v_credit numeric; v_refund numeric; v_receivable numeric; v_balance record;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN RAISE EXCEPTION 'Unauthorized to adjust customer orders.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.invoices WHERE business_id=p_business_id AND id=p_invoice_id AND status='issued') THEN
    RAISE EXCEPTION 'Issued invoice not found in this business.';
  END IF;
  IF p_original_total IS NULL OR p_revised_total IS NULL OR p_original_total<0 OR p_revised_total<0 OR p_revised_total>p_original_total THEN
    RAISE EXCEPTION 'Revised invoice total must be between zero and the original total.';
  END IF;
  IF p_customer_payments_received IS NULL OR p_previous_refunds IS NULL OR p_customer_payments_received<0 OR p_previous_refunds<0
     OR p_previous_refunds>p_customer_payments_received THEN RAISE EXCEPTION 'Invalid customer payment/refund totals.'; END IF;
  IF char_length(btrim(coalesce(p_reason,'')))=0 OR char_length(btrim(coalesce(p_adjustment_number,'')))=0 THEN
    RAISE EXCEPTION 'Adjustment number and reason are required.';
  END IF;
  IF p_client_request_id IS NOT NULL THEN
    SELECT * INTO v FROM public.customer_order_adjustments WHERE business_id=p_business_id AND client_request_id=p_client_request_id;
    IF FOUND THEN
      IF v.invoice_id<>p_invoice_id OR v.adjustment_number<>btrim(p_adjustment_number)
        OR v.original_total<>p_original_total OR v.revised_total<>p_revised_total
        OR v.customer_payments_received<>p_customer_payments_received OR v.previous_refunds<>p_previous_refunds
        OR v.adjustment_date<>coalesce(p_adjustment_date,current_date) OR v.reason<>btrim(p_reason) THEN
        RAISE EXCEPTION 'Idempotency key was already used for a different customer adjustment.';
      END IF;
      RETURN v;
    END IF;
  END IF;
  PERFORM 1 FROM public.invoices WHERE business_id=p_business_id AND id=p_invoice_id FOR UPDATE;
  SELECT * INTO v_balance FROM public.v_invoice_balances WHERE business_id=p_business_id AND invoice_id=p_invoice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice balance record not found.'; END IF;
  IF p_original_total<>(v_balance.grand_total-v_balance.credit_applied)
    OR p_customer_payments_received<>v_balance.gross_paid
    OR p_previous_refunds<>v_balance.refunded_allocated THEN
    RAISE EXCEPTION 'Customer adjustment baseline does not match the current invoice and allocated payment ledger. Refresh the invoice before retrying.';
  END IF;
  v_net_paid:=p_customer_payments_received-p_previous_refunds;
  v_credit:=p_original_total-p_revised_total;
  v_refund:=greatest(v_net_paid-p_revised_total,0);
  v_receivable:=greatest(p_revised_total-v_net_paid,0);
  INSERT INTO public.customer_order_adjustments(business_id,invoice_id,adjustment_number,adjustment_date,
    original_total,revised_total,customer_payments_received,previous_refunds,customer_credit_amount,cash_refund_due,remaining_receivable,reason,client_request_id,created_by)
  VALUES(p_business_id,p_invoice_id,btrim(p_adjustment_number),coalesce(p_adjustment_date,current_date),
    p_original_total,p_revised_total,p_customer_payments_received,p_previous_refunds,v_credit,v_refund,v_receivable,btrim(p_reason),p_client_request_id,auth.uid())
  RETURNING * INTO v;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'record_customer_order_adjustment','customer_order_adjustments',v.id,
    jsonb_build_object('invoice_id',p_invoice_id,'revised_total',p_revised_total,'customer_credit',v_credit,'cash_refund_due',v_refund));
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.rpc_void_customer_order_adjustment(
  p_business_id uuid,p_adjustment_id uuid,p_reason text
) RETURNS public.customer_order_adjustments LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $adjust_void$
DECLARE v_row public.customer_order_adjustments;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to reverse customer order adjustments.';
  END IF;
  IF char_length(btrim(coalesce(p_reason,'')))=0 THEN RAISE EXCEPTION 'Adjustment reversal reason is required.'; END IF;
  SELECT * INTO v_row FROM public.customer_order_adjustments
    WHERE business_id=p_business_id AND id=p_adjustment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer adjustment not found.'; END IF;
  IF v_row.status='voided' THEN RETURN v_row; END IF;
  UPDATE public.customer_order_adjustments SET status='voided'
    WHERE business_id=p_business_id AND id=v_row.id RETURNING * INTO v_row;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'void_customer_order_adjustment','customer_order_adjustments',v_row.id,
    jsonb_build_object('reason',btrim(p_reason),'invoice_id',v_row.invoice_id));
  RETURN v_row;
END $adjust_void$;

REVOKE ALL ON FUNCTION public.rpc_void_customer_order_adjustment(uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.rpc_void_customer_order_adjustment(uuid,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_create_warehouse(p_business_id uuid,p_name text,p_location text DEFAULT NULL,p_is_default boolean DEFAULT false)
RETURNS public.warehouses LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v public.warehouses;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager']) THEN RAISE EXCEPTION 'Unauthorized to manage warehouses.'; END IF;
  IF char_length(btrim(coalesce(p_name,'')))=0 THEN RAISE EXCEPTION 'Warehouse name is required.'; END IF;
  IF p_is_default THEN UPDATE public.warehouses SET is_default=false WHERE business_id=p_business_id AND is_default; END IF;
  INSERT INTO public.warehouses(business_id,name,location,is_default,created_by)
  VALUES(p_business_id,btrim(p_name),nullif(btrim(coalesce(p_location,'')),''),coalesce(p_is_default,false),auth.uid())
  RETURNING * INTO v;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'create_warehouse','warehouses',v.id,jsonb_build_object('name',v.name,'is_default',v.is_default));
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.rpc_record_inventory_movement(
  p_business_id uuid,p_warehouse_id uuid,p_product_id uuid,p_movement_type text,p_quantity numeric,
  p_movement_date date,p_reason text,p_unit_cost numeric DEFAULT 0,p_client_request_id text DEFAULT NULL
) RETURNS public.inventory_movements LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_warehouse public.warehouses; v_row public.inventory_movements; v_balance numeric; v_sign integer;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN RAISE EXCEPTION 'Unauthorized to record inventory movements.'; END IF;
  IF p_movement_type NOT IN ('opening','receipt','issue','adjustment_in','adjustment_out') THEN RAISE EXCEPTION 'Invalid inventory movement type. Transfers must use the paired warehouse transfer operation.'; END IF;
  IF p_quantity IS NULL OR p_quantity<=0 OR p_unit_cost IS NULL OR p_unit_cost<0 THEN RAISE EXCEPTION 'Quantity must be positive and unit cost non-negative.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.products WHERE business_id=p_business_id AND id=p_product_id AND deleted_at IS NULL) THEN RAISE EXCEPTION 'Product not found in this business.'; END IF;
  IF char_length(btrim(coalesce(p_reason,'')))=0 THEN RAISE EXCEPTION 'Inventory movement reason is required.'; END IF;
  IF p_client_request_id IS NOT NULL THEN
    SELECT * INTO v_row FROM public.inventory_movements WHERE business_id=p_business_id AND client_request_id=p_client_request_id;
    IF FOUND THEN
      IF v_row.warehouse_id<>p_warehouse_id OR v_row.product_id<>p_product_id OR v_row.movement_type<>p_movement_type
        OR v_row.quantity<>p_quantity OR v_row.unit_cost<>p_unit_cost
        OR v_row.movement_date<>coalesce(p_movement_date,current_date) OR v_row.reason<>btrim(p_reason) THEN
        RAISE EXCEPTION 'Idempotency key was already used for a different inventory movement.';
      END IF;
      RETURN v_row;
    END IF;
  END IF;
  SELECT * INTO v_warehouse FROM public.warehouses WHERE business_id=p_business_id AND id=p_warehouse_id AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active warehouse not found in this business.'; END IF;
  v_sign := CASE WHEN p_movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN 1 ELSE -1 END;
  IF v_sign=-1 THEN
    SELECT coalesce(sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END),0)
      INTO v_balance FROM public.inventory_movements
      WHERE business_id=p_business_id AND warehouse_id=p_warehouse_id AND product_id=p_product_id AND status='posted';
    IF v_balance<p_quantity THEN RAISE EXCEPTION 'Insufficient warehouse stock. Available: %, requested: %.',v_balance,p_quantity; END IF;
  END IF;
  INSERT INTO public.inventory_movements(business_id,warehouse_id,product_id,movement_type,quantity,unit_cost,movement_date,reason,client_request_id,created_by)
  VALUES(p_business_id,p_warehouse_id,p_product_id,p_movement_type,p_quantity,coalesce(p_unit_cost,0),coalesce(p_movement_date,current_date),btrim(p_reason),p_client_request_id,auth.uid())
  RETURNING * INTO v_row;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'record_inventory_movement','inventory_movements',v_row.id,
    jsonb_build_object('warehouse_id',p_warehouse_id,'product_id',p_product_id,'type',p_movement_type,'quantity',p_quantity));
  RETURN v_row;
END $$;

CREATE OR REPLACE FUNCTION public.rpc_transfer_inventory_between_warehouses(
  p_business_id uuid,p_from_warehouse_id uuid,p_to_warehouse_id uuid,p_product_id uuid,
  p_quantity numeric,p_transfer_date date,p_reason text,p_unit_cost numeric DEFAULT 0,
  p_client_request_id text DEFAULT NULL
) RETURNS SETOF public.inventory_movements LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $transfer$
DECLARE
  v_group uuid; v_out public.inventory_movements; v_in public.inventory_movements;
  v_balance numeric; v_existing public.inventory_movements;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to transfer inventory.';
  END IF;
  IF p_from_warehouse_id=p_to_warehouse_id THEN RAISE EXCEPTION 'Choose two different warehouses.'; END IF;
  IF p_quantity IS NULL OR p_quantity<=0 OR p_unit_cost IS NULL OR p_unit_cost<0 THEN
    RAISE EXCEPTION 'Transfer quantity must be positive and unit cost non-negative.';
  END IF;
  IF char_length(btrim(coalesce(p_reason,'')))=0 OR char_length(btrim(coalesce(p_client_request_id,'')))=0 THEN
    RAISE EXCEPTION 'Transfer reason and idempotency key are required.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.products WHERE business_id=p_business_id AND id=p_product_id) THEN
    RAISE EXCEPTION 'Product not found in this business.';
  END IF;
  PERFORM 1 FROM public.warehouses
    WHERE business_id=p_business_id AND id IN (p_from_warehouse_id,p_to_warehouse_id) AND is_active
    ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM public.warehouses WHERE business_id=p_business_id AND id IN (p_from_warehouse_id,p_to_warehouse_id) AND is_active)<>2 THEN
    RAISE EXCEPTION 'Both active warehouses must belong to this business.';
  END IF;
  SELECT * INTO v_existing FROM public.inventory_movements
    WHERE business_id=p_business_id AND client_request_id=p_client_request_id||':out';
  IF FOUND THEN
    SELECT * INTO v_in FROM public.inventory_movements
      WHERE business_id=p_business_id AND transfer_group_id=v_existing.transfer_group_id
        AND movement_type='transfer_in';
    IF v_existing.warehouse_id<>p_from_warehouse_id OR v_existing.product_id<>p_product_id
      OR v_existing.quantity<>p_quantity OR v_existing.unit_cost<>p_unit_cost
      OR v_existing.movement_date<>coalesce(p_transfer_date,current_date)
      OR v_existing.reason<>btrim(p_reason) OR NOT FOUND
      OR v_in.warehouse_id<>p_to_warehouse_id OR v_in.product_id<>p_product_id
      OR v_in.quantity<>p_quantity THEN
      RAISE EXCEPTION 'Idempotency key was already used for a different warehouse transfer.';
    END IF;
    RETURN QUERY SELECT * FROM public.inventory_movements
      WHERE business_id=p_business_id AND transfer_group_id=v_existing.transfer_group_id ORDER BY movement_type;
    RETURN;
  END IF;
  SELECT coalesce(sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END),0)
    INTO v_balance FROM public.inventory_movements
    WHERE business_id=p_business_id AND warehouse_id=p_from_warehouse_id AND product_id=p_product_id AND status='posted';
  IF v_balance<p_quantity THEN RAISE EXCEPTION 'Insufficient source stock. Available: %, requested: %.',v_balance,p_quantity; END IF;
  v_group:=gen_random_uuid();
  INSERT INTO public.inventory_movements(business_id,warehouse_id,product_id,movement_type,quantity,unit_cost,movement_date,transfer_group_id,client_request_id,reason,created_by)
  VALUES(p_business_id,p_from_warehouse_id,p_product_id,'transfer_out',p_quantity,coalesce(p_unit_cost,0),coalesce(p_transfer_date,current_date),v_group,p_client_request_id||':out',btrim(p_reason),auth.uid())
  RETURNING * INTO v_out;
  INSERT INTO public.inventory_movements(business_id,warehouse_id,product_id,movement_type,quantity,unit_cost,movement_date,transfer_group_id,client_request_id,reason,created_by)
  VALUES(p_business_id,p_to_warehouse_id,p_product_id,'transfer_in',p_quantity,coalesce(p_unit_cost,0),coalesce(p_transfer_date,current_date),v_group,p_client_request_id||':in',btrim(p_reason),auth.uid())
  RETURNING * INTO v_in;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'transfer_inventory','inventory_movements',v_group,
    jsonb_build_object('from_warehouse_id',p_from_warehouse_id,'to_warehouse_id',p_to_warehouse_id,'product_id',p_product_id,'quantity',p_quantity));
  RETURN NEXT v_out; RETURN NEXT v_in;
END $transfer$;

CREATE OR REPLACE FUNCTION public.rpc_void_inventory_movement(
  p_business_id uuid,p_movement_id uuid,p_reason text
) RETURNS SETOF public.inventory_movements LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $transfer$
DECLARE v_row public.inventory_movements; v_pair public.inventory_movements; v_balance numeric;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to reverse inventory movements.';
  END IF;
  IF char_length(btrim(coalesce(p_reason,'')))=0 THEN RAISE EXCEPTION 'Reversal reason is required.'; END IF;
  SELECT * INTO v_row FROM public.inventory_movements
    WHERE business_id=p_business_id AND id=p_movement_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inventory movement not found.'; END IF;
  IF v_row.status='voided' THEN RETURN NEXT v_row; RETURN; END IF;
  IF v_row.transfer_group_id IS NOT NULL THEN
    PERFORM 1 FROM public.warehouses
      WHERE business_id=p_business_id AND id IN (v_row.warehouse_id,
        (SELECT warehouse_id FROM public.inventory_movements WHERE business_id=p_business_id AND transfer_group_id=v_row.transfer_group_id AND id<>v_row.id))
      ORDER BY id FOR UPDATE;
    SELECT * INTO v_pair FROM public.inventory_movements
      WHERE business_id=p_business_id AND transfer_group_id=v_row.transfer_group_id
        AND id<>v_row.id AND status='posted' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Transfer pair is incomplete; manual review is required.'; END IF;
    IF v_row.movement_type='transfer_out' THEN
      SELECT coalesce(sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END),0)
        INTO v_balance FROM public.inventory_movements
        WHERE business_id=p_business_id AND warehouse_id=v_pair.warehouse_id AND product_id=v_pair.product_id AND status='posted';
    ELSE
      SELECT coalesce(sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END),0)
        INTO v_balance FROM public.inventory_movements
        WHERE business_id=p_business_id AND warehouse_id=v_row.warehouse_id AND product_id=v_row.product_id AND status='posted';
    END IF;
    IF v_balance<v_row.quantity THEN RAISE EXCEPTION 'Cannot reverse transfer: destination stock has already been consumed.'; END IF;
    UPDATE public.inventory_movements SET status='voided',void_reason=btrim(p_reason),voided_at=now()
      WHERE business_id=p_business_id AND transfer_group_id=v_row.transfer_group_id AND status='posted';
    INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
    VALUES(p_business_id,auth.uid(),'void_inventory_transfer','inventory_movements',v_row.transfer_group_id,
      jsonb_build_object('reason',btrim(p_reason)));
    RETURN QUERY SELECT * FROM public.inventory_movements
      WHERE business_id=p_business_id AND transfer_group_id=v_row.transfer_group_id ORDER BY movement_type;
    RETURN;
  END IF;
  PERFORM 1 FROM public.warehouses WHERE business_id=p_business_id AND id=v_row.warehouse_id FOR UPDATE;
  IF v_row.movement_type IN ('opening','receipt','adjustment_in') THEN
    SELECT coalesce(sum(CASE WHEN movement_type IN ('opening','receipt','transfer_in','adjustment_in') THEN quantity ELSE -quantity END),0)
      INTO v_balance FROM public.inventory_movements
      WHERE business_id=p_business_id AND warehouse_id=v_row.warehouse_id AND product_id=v_row.product_id AND status='posted';
    IF v_balance<v_row.quantity THEN RAISE EXCEPTION 'Cannot reverse: the received stock has already been consumed.'; END IF;
  END IF;
  UPDATE public.inventory_movements SET status='voided',void_reason=btrim(p_reason),voided_at=now()
    WHERE business_id=p_business_id AND id=v_row.id RETURNING * INTO v_row;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'void_inventory_movement','inventory_movements',v_row.id,jsonb_build_object('reason',btrim(p_reason)));
  RETURN NEXT v_row;
END $transfer$;

CREATE OR REPLACE FUNCTION public.rpc_record_vendor_return(
  p_business_id uuid,p_vendor_id uuid,p_product_id uuid,p_quantity numeric,p_disposition text,
  p_vendor_credit_amount numeric,p_return_date date,p_reason text,p_warehouse_id uuid DEFAULT NULL,
  p_purchase_bill_id uuid DEFAULT NULL,p_client_request_id text DEFAULT NULL
) RETURNS public.vendor_return_cases LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_row public.vendor_return_cases; v_stock public.inventory_movements; v_number text; v_unit_cost numeric;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN RAISE EXCEPTION 'Unauthorized to record vendor returns.'; END IF;
  IF p_disposition NOT IN ('accepted','refused') THEN RAISE EXCEPTION 'Vendor decision must be accepted or refused.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.parties p JOIN public.party_roles pr ON pr.business_id=p.business_id AND pr.party_id=p.id AND pr.role='vendor' WHERE p.business_id=p_business_id AND p.id=p_vendor_id AND p.deleted_at IS NULL) THEN RAISE EXCEPTION 'Vendor not found or lacks the vendor role in this business.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.products WHERE business_id=p_business_id AND id=p_product_id AND deleted_at IS NULL) THEN RAISE EXCEPTION 'Product not found in this business.'; END IF;
  IF p_quantity IS NULL OR p_quantity<=0 OR p_vendor_credit_amount IS NULL OR p_vendor_credit_amount<0 THEN RAISE EXCEPTION 'Return quantity must be positive and credit non-negative.'; END IF;
  IF char_length(btrim(coalesce(p_reason,'')))=0 THEN RAISE EXCEPTION 'Vendor return reason is required.'; END IF;
  IF p_disposition='refused' AND (p_warehouse_id IS NULL OR p_vendor_credit_amount<>0 OR p_purchase_bill_id IS NULL) THEN RAISE EXCEPTION 'A refused return must go to a warehouse, link its original purchase bill for cost basis, and cannot change the vendor ledger.'; END IF;
  IF p_disposition='accepted' AND (p_warehouse_id IS NOT NULL OR p_purchase_bill_id IS NULL) THEN RAISE EXCEPTION 'Accepted vendor returns must be linked to a purchase bill and must not be received into warehouse stock.'; END IF;
  IF NOT EXISTS(
    SELECT 1 FROM public.purchase_bills pb JOIN public.purchase_bill_items pbi
      ON pbi.business_id=pb.business_id AND pbi.purchase_bill_id=pb.id
    WHERE pb.business_id=p_business_id AND pb.id=p_purchase_bill_id
      AND pb.party_id=p_vendor_id AND pb.status='issued' AND pbi.product_id=p_product_id
  ) THEN RAISE EXCEPTION 'Vendor return must reference an issued purchase bill for this vendor containing the returned product.'; END IF;
  IF p_client_request_id IS NOT NULL THEN
    SELECT * INTO v_row FROM public.vendor_return_cases WHERE business_id=p_business_id AND client_request_id=p_client_request_id;
    IF FOUND THEN
      IF v_row.vendor_id<>p_vendor_id OR v_row.product_id<>p_product_id OR v_row.quantity<>p_quantity
        OR v_row.disposition<>p_disposition OR (p_disposition='refused' AND v_row.vendor_credit_amount<>0)
        OR (p_disposition='accepted' AND v_row.vendor_credit_amount<>p_vendor_credit_amount)
        OR v_row.warehouse_id IS DISTINCT FROM p_warehouse_id OR v_row.purchase_bill_id IS DISTINCT FROM p_purchase_bill_id
        OR v_row.return_date<>coalesce(p_return_date,current_date) OR v_row.reason<>btrim(p_reason) THEN
        RAISE EXCEPTION 'Idempotency key was already used for a different vendor return.';
      END IF;
      RETURN v_row;
    END IF;
  END IF;
  PERFORM 1 FROM public.purchase_bills WHERE business_id=p_business_id AND id=p_purchase_bill_id FOR UPDATE;
  IF p_disposition='accepted' THEN
    IF p_vendor_credit_amount > COALESCE((SELECT balance_due FROM public.v_purchase_bill_balances
      WHERE business_id=p_business_id AND purchase_bill_id=p_purchase_bill_id),0) THEN
      RAISE EXCEPTION 'Agreed vendor credit exceeds the remaining purchase-bill payable.';
    END IF;
  END IF;
  v_number := 'VRET-'||to_char(coalesce(p_return_date,current_date),'YYYYMMDD')||'-'||substr(gen_random_uuid()::text,1,8);
  IF p_disposition='refused' THEN
    SELECT (sum(pbi.quantity*pbi.unit_cost)/NULLIF(sum(pbi.quantity),0))*pb.exchange_rate
      INTO v_unit_cost
    FROM public.purchase_bill_items pbi JOIN public.purchase_bills pb
      ON pb.business_id=pbi.business_id AND pb.id=pbi.purchase_bill_id
    WHERE pbi.business_id=p_business_id AND pbi.purchase_bill_id=p_purchase_bill_id AND pbi.product_id=p_product_id
    GROUP BY pb.exchange_rate;
    IF v_unit_cost IS NULL OR v_unit_cost<0 THEN RAISE EXCEPTION 'Could not derive a valid base-unit cost from the original purchase bill.'; END IF;
    v_stock := public.rpc_record_inventory_movement(p_business_id,p_warehouse_id,p_product_id,'receipt',p_quantity,p_return_date,'Vendor refused return: '||btrim(p_reason),v_unit_cost,coalesce(p_client_request_id,v_number)||':warehouse');
  END IF;
  INSERT INTO public.vendor_return_cases(business_id,vendor_id,purchase_bill_id,warehouse_id,product_id,return_number,return_date,quantity,disposition,vendor_credit_amount,reason,inventory_movement_id,client_request_id,created_by)
  VALUES(p_business_id,p_vendor_id,p_purchase_bill_id,p_warehouse_id,p_product_id,v_number,coalesce(p_return_date,current_date),p_quantity,p_disposition,
    CASE WHEN p_disposition='refused' THEN 0 ELSE p_vendor_credit_amount END,btrim(p_reason),CASE WHEN p_disposition='refused' THEN v_stock.id ELSE NULL END,p_client_request_id,auth.uid())
  RETURNING * INTO v_row;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'record_vendor_return','vendor_return_cases',v_row.id,
    jsonb_build_object('disposition',p_disposition,'vendor_credit_amount',v_row.vendor_credit_amount,'warehouse_id',v_row.warehouse_id));
  RETURN v_row;
END $$;

CREATE OR REPLACE FUNCTION public.rpc_void_vendor_return_case(
  p_business_id uuid,p_return_id uuid,p_reason text
) RETURNS public.vendor_return_cases LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $vendor_void$
DECLARE v_row public.vendor_return_cases;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to reverse vendor returns.';
  END IF;
  IF char_length(btrim(coalesce(p_reason,'')))=0 THEN RAISE EXCEPTION 'Vendor return reversal reason is required.'; END IF;
  SELECT * INTO v_row FROM public.vendor_return_cases
    WHERE business_id=p_business_id AND id=p_return_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vendor return record not found.'; END IF;
  IF v_row.status='voided' THEN RETURN v_row; END IF;
  IF v_row.disposition='accepted' AND v_row.purchase_bill_id IS NOT NULL THEN
    PERFORM 1 FROM public.purchase_bills
      WHERE business_id=p_business_id AND id=v_row.purchase_bill_id FOR UPDATE;
  END IF;
  IF v_row.inventory_movement_id IS NOT NULL THEN
    PERFORM * FROM public.rpc_void_inventory_movement(p_business_id,v_row.inventory_movement_id,
      'Vendor return reversed: '||btrim(p_reason));
  END IF;
  UPDATE public.vendor_return_cases SET status='voided'
    WHERE business_id=p_business_id AND id=v_row.id RETURNING * INTO v_row;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'void_vendor_return','vendor_return_cases',v_row.id,
    jsonb_build_object('reason',btrim(p_reason),'disposition',v_row.disposition,'purchase_bill_id',v_row.purchase_bill_id));
  RETURN v_row;
END $vendor_void$;

REVOKE ALL ON FUNCTION public.rpc_void_vendor_return_case(uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.rpc_void_vendor_return_case(uuid,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_link_cash_bank_source(
  p_business_id uuid,p_source_type text,p_source_id uuid,p_account_id uuid
) RETURNS public.cash_bank_movements LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_account public.cash_bank_accounts; v_row public.cash_bank_movements; v_amount numeric; v_date date; v_currency char(3);
  v_table text; v_amount_col text; v_date_col text; v_movement_type text; v_link public.cash_bank_source_links;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN RAISE EXCEPTION 'Unauthorized to link financial sources.'; END IF;
  CASE p_source_type
    WHEN 'customer_payment' THEN v_table:='payments'; v_amount_col:='amount'; v_date_col:='payment_date'; v_movement_type:='customer_receipt';
    WHEN 'customer_refund' THEN v_table:='payment_refunds'; v_amount_col:='amount'; v_date_col:='refund_date'; v_movement_type:='customer_refund';
    WHEN 'vendor_payment' THEN v_table:='vendor_payments'; v_amount_col:='amount'; v_date_col:='payment_date'; v_movement_type:='vendor_payment';
    WHEN 'vendor_refund' THEN v_table:='vendor_payment_refunds'; v_amount_col:='amount'; v_date_col:='refund_date'; v_movement_type:='vendor_refund';
    WHEN 'expense' THEN v_table:='expenses'; v_amount_col:='total'; v_date_col:='expense_date'; v_movement_type:='expense';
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
  IF v_amount IS NULL OR v_amount<=0 THEN RAISE EXCEPTION 'Recorded source transaction was not found or has no positive amount.'; END IF;
  SELECT * INTO v_link FROM public.cash_bank_source_links WHERE business_id=p_business_id AND source_type=p_source_type AND source_id=p_source_id;
  IF FOUND THEN
    IF v_link.account_id<>p_account_id THEN RAISE EXCEPTION 'This source transaction is already linked to a different cash/bank account.'; END IF;
    SELECT * INTO v_row FROM public.cash_bank_movements WHERE business_id=p_business_id AND id=v_link.movement_id;
    RETURN v_row;
  END IF;
  SELECT * INTO v_account FROM public.cash_bank_accounts WHERE business_id=p_business_id AND id=p_account_id AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active cash/bank account not found in this business.'; END IF;
  IF v_currency IS NULL OR v_currency<>v_account.currency THEN RAISE EXCEPTION 'Source transaction currency does not match the selected cash/bank account.'; END IF;
  v_row := public.rpc_record_cash_bank_movement(p_business_id,p_account_id,v_movement_type,v_date,v_amount,
    'Linked source: '||p_source_type||' '||p_source_id,p_source_id::text,'source:'||p_source_type||':'||p_source_id);
  INSERT INTO public.cash_bank_source_links(business_id,source_type,source_id,account_id,movement_id,created_by)
  VALUES(p_business_id,p_source_type,p_source_id,p_account_id,v_row.id,auth.uid());
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'link_cash_bank_source','cash_bank_source_links',v_row.id,
    jsonb_build_object('source_type',p_source_type,'source_id',p_source_id,'account_id',p_account_id));
  RETURN v_row;
END $$;

CREATE OR REPLACE FUNCTION public.trg_guard_linked_cash_bank_void()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $cash_void_guard$
DECLARE v_link public.cash_bank_source_links; v_status text; v_table text; v_id_col text;
BEGIN
  IF OLD.status='posted' AND NEW.status='voided' THEN
    SELECT * INTO v_link FROM public.cash_bank_source_links
      WHERE business_id=NEW.business_id AND movement_id=NEW.id;
    IF FOUND THEN
      CASE v_link.source_type
        WHEN 'customer_payment' THEN v_table:='payments';
        WHEN 'customer_refund' THEN v_table:='payment_refunds';
        WHEN 'vendor_payment' THEN v_table:='vendor_payments';
        WHEN 'vendor_refund' THEN v_table:='vendor_payment_refunds';
        WHEN 'expense' THEN v_table:='expenses';
        ELSE RAISE EXCEPTION 'Unknown linked cash source type.';
      END CASE;
      EXECUTE format('SELECT status FROM public.%I WHERE business_id=$1 AND id=$2',v_table)
        INTO v_status USING NEW.business_id,v_link.source_id;
      IF v_status IS DISTINCT FROM 'voided' AND v_status IS DISTINCT FROM 'cancelled' THEN
        RAISE EXCEPTION 'Void the linked source transaction in its own module; Cash & Bank follows its status automatically.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $cash_void_guard$;

DROP TRIGGER IF EXISTS trg_guard_linked_cash_bank_void ON public.cash_bank_movements;
CREATE TRIGGER trg_guard_linked_cash_bank_void BEFORE UPDATE OF status ON public.cash_bank_movements
  FOR EACH ROW EXECUTE FUNCTION public.trg_guard_linked_cash_bank_void();
REVOKE ALL ON FUNCTION public.trg_guard_linked_cash_bank_void() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.trg_sync_cash_bank_source_void()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $source_void$
DECLARE v_source_type text; v_link public.cash_bank_source_links; v_movement public.cash_bank_movements;
BEGIN
  IF OLD.status='recorded' AND NEW.status IN ('voided','cancelled') THEN
    CASE TG_TABLE_NAME
      WHEN 'payments' THEN v_source_type:='customer_payment';
      WHEN 'payment_refunds' THEN v_source_type:='customer_refund';
      WHEN 'vendor_payments' THEN v_source_type:='vendor_payment';
      WHEN 'vendor_payment_refunds' THEN v_source_type:='vendor_refund';
      WHEN 'expenses' THEN v_source_type:='expense';
      ELSE RAISE EXCEPTION 'Unsupported financial source table for cash-link synchronization.';
    END CASE;
    SELECT * INTO v_link FROM public.cash_bank_source_links
      WHERE business_id=NEW.business_id AND source_type=v_source_type AND source_id=NEW.id;
    IF FOUND THEN
      SELECT * INTO v_movement FROM public.cash_bank_movements
        WHERE business_id=NEW.business_id AND id=v_link.movement_id;
      IF FOUND AND v_movement.status='posted' THEN
        PERFORM * FROM public.rpc_void_cash_bank_movement(NEW.business_id,v_movement.id,
          'Source transaction was '||NEW.status||'.');
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $source_void$;

DO $source_void$
BEGIN
  DROP TRIGGER IF EXISTS trg_cash_bank_void_payment_source ON public.payments;
  CREATE TRIGGER trg_cash_bank_void_payment_source AFTER UPDATE OF status ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.trg_sync_cash_bank_source_void();
  DROP TRIGGER IF EXISTS trg_cash_bank_void_customer_refund_source ON public.payment_refunds;
  CREATE TRIGGER trg_cash_bank_void_customer_refund_source AFTER UPDATE OF status ON public.payment_refunds
    FOR EACH ROW EXECUTE FUNCTION public.trg_sync_cash_bank_source_void();
  DROP TRIGGER IF EXISTS trg_cash_bank_void_vendor_payment_source ON public.vendor_payments;
  CREATE TRIGGER trg_cash_bank_void_vendor_payment_source AFTER UPDATE OF status ON public.vendor_payments
    FOR EACH ROW EXECUTE FUNCTION public.trg_sync_cash_bank_source_void();
  DROP TRIGGER IF EXISTS trg_cash_bank_void_vendor_refund_source ON public.vendor_payment_refunds;
  CREATE TRIGGER trg_cash_bank_void_vendor_refund_source AFTER UPDATE OF status ON public.vendor_payment_refunds
    FOR EACH ROW EXECUTE FUNCTION public.trg_sync_cash_bank_source_void();
  DROP TRIGGER IF EXISTS trg_cash_bank_void_expense_source ON public.expenses;
  CREATE TRIGGER trg_cash_bank_void_expense_source AFTER UPDATE OF status ON public.expenses
    FOR EACH ROW EXECUTE FUNCTION public.trg_sync_cash_bank_source_void();
END $source_void$;

REVOKE ALL ON FUNCTION public.trg_sync_cash_bank_source_void() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.rpc_create_cash_bank_reconciliation(
  p_business_id uuid,p_account_id uuid,p_statement_start date,p_statement_end date,
  p_opening_balance numeric,p_statement_closing_balance numeric,p_notes text DEFAULT NULL
) RETURNS public.cash_bank_reconciliations LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v public.cash_bank_reconciliations;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN RAISE EXCEPTION 'Unauthorized to reconcile accounts.'; END IF;
  IF p_statement_start IS NULL OR p_statement_end IS NULL OR p_statement_end<p_statement_start THEN RAISE EXCEPTION 'Invalid statement period.'; END IF;
  IF EXISTS(SELECT 1 FROM public.cash_bank_reconciliations r WHERE r.business_id=p_business_id AND r.account_id=p_account_id
    AND r.status IN ('draft','reconciled') AND daterange(r.statement_start,r.statement_end,'[]') && daterange(p_statement_start,p_statement_end,'[]')) THEN
    RAISE EXCEPTION 'Statement period overlaps an existing reconciliation for this account.';
  END IF;
  IF p_opening_balance IS NULL OR p_statement_closing_balance IS NULL THEN RAISE EXCEPTION 'Statement balances are required.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.cash_bank_accounts WHERE business_id=p_business_id AND id=p_account_id AND is_active) THEN RAISE EXCEPTION 'Active account not found.'; END IF;
  INSERT INTO public.cash_bank_reconciliations(business_id,account_id,statement_start,statement_end,opening_balance,statement_closing_balance,notes,created_by)
  VALUES(p_business_id,p_account_id,p_statement_start,p_statement_end,p_opening_balance,p_statement_closing_balance,nullif(btrim(coalesce(p_notes,'')),''),auth.uid())
  RETURNING * INTO v;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.rpc_match_cash_bank_reconciliation(p_business_id uuid,p_reconciliation_id uuid,p_movement_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v public.cash_bank_reconciliations; v_m public.cash_bank_movements;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN RAISE EXCEPTION 'Unauthorized to match statement lines.'; END IF;
  SELECT * INTO v FROM public.cash_bank_reconciliations WHERE business_id=p_business_id AND id=p_reconciliation_id AND status='draft' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Open reconciliation not found.'; END IF;
  SELECT * INTO v_m FROM public.cash_bank_movements WHERE business_id=p_business_id AND id=p_movement_id AND account_id=v.account_id AND status='posted'
    AND movement_date BETWEEN v.statement_start AND v.statement_end;
  IF NOT FOUND THEN RAISE EXCEPTION 'Movement is outside this account statement period.'; END IF;
  INSERT INTO public.cash_bank_reconciliation_items(business_id,reconciliation_id,movement_id,matched_by)
  VALUES(p_business_id,p_reconciliation_id,p_movement_id,auth.uid()) ON CONFLICT DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION public.rpc_finalize_cash_bank_reconciliation(p_business_id uuid,p_reconciliation_id uuid)
RETURNS public.cash_bank_reconciliations LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v public.cash_bank_reconciliations; v_balance numeric; v_unmatched integer;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id,ARRAY['owner','admin','manager','accountant']) THEN RAISE EXCEPTION 'Unauthorized to finalize reconciliation.'; END IF;
  SELECT * INTO v FROM public.cash_bank_reconciliations WHERE business_id=p_business_id AND id=p_reconciliation_id AND status='draft' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Open reconciliation not found.'; END IF;
  SELECT v.opening_balance+coalesce(sum(CASE WHEN m.movement_type IN ('customer_receipt','vendor_refund','deposit','transfer_in','adjustment') THEN m.amount ELSE -m.amount END),0)
    INTO v_balance FROM public.cash_bank_movements m
    WHERE m.business_id=p_business_id AND m.account_id=v.account_id AND m.status='posted'
      AND m.movement_date BETWEEN v.statement_start AND v.statement_end;
  SELECT count(*) INTO v_unmatched FROM public.cash_bank_movements m
    WHERE m.business_id=p_business_id AND m.account_id=v.account_id AND m.status='posted'
      AND m.movement_date BETWEEN v.statement_start AND v.statement_end
      AND NOT EXISTS(SELECT 1 FROM public.cash_bank_reconciliation_items i WHERE i.business_id=p_business_id AND i.reconciliation_id=v.id AND i.movement_id=m.id);
  IF v_unmatched>0 THEN RAISE EXCEPTION 'Cannot finalize: % posted movements remain unmatched.',v_unmatched; END IF;
  IF v_balance<>v.statement_closing_balance THEN RAISE EXCEPTION 'Cannot finalize: statement and ledger balances differ by %.',v.statement_closing_balance-v_balance; END IF;
  UPDATE public.cash_bank_reconciliations SET ledger_closing_balance=v_balance,difference=statement_closing_balance-v_balance,
    status='reconciled',reconciled_by=auth.uid(),reconciled_at=now()
    WHERE business_id=p_business_id AND id=v.id RETURNING * INTO v;
  INSERT INTO public.audit_logs(business_id,actor_user_id,action,entity_type,entity_id,after_json)
  VALUES(p_business_id,auth.uid(),'finalize_cash_bank_reconciliation','cash_bank_reconciliations',v.id,
    jsonb_build_object('ledger_closing_balance',v.ledger_closing_balance,'statement_closing_balance',v.statement_closing_balance,'difference',v.difference));
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION public.rpc_record_customer_order_adjustment(uuid,uuid,text,date,numeric,numeric,numeric,numeric,text,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.rpc_create_warehouse(uuid,text,text,boolean) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.rpc_record_inventory_movement(uuid,uuid,uuid,text,numeric,date,text,numeric,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.rpc_transfer_inventory_between_warehouses(uuid,uuid,uuid,uuid,numeric,date,text,numeric,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.rpc_void_inventory_movement(uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.rpc_transfer_inventory_between_warehouses(uuid,uuid,uuid,uuid,numeric,date,text,numeric,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_void_inventory_movement(uuid,uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.rpc_record_vendor_return(uuid,uuid,uuid,numeric,text,numeric,date,text,uuid,uuid,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.rpc_link_cash_bank_source(uuid,text,uuid,uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.rpc_create_cash_bank_reconciliation(uuid,uuid,date,date,numeric,numeric,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.rpc_match_cash_bank_reconciliation(uuid,uuid,uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.rpc_finalize_cash_bank_reconciliation(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.rpc_record_customer_order_adjustment(uuid,uuid,text,date,numeric,numeric,numeric,numeric,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_warehouse(uuid,text,text,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_inventory_movement(uuid,uuid,uuid,text,numeric,date,text,numeric,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_vendor_return(uuid,uuid,uuid,numeric,text,numeric,date,text,uuid,uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_link_cash_bank_source(uuid,text,uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_cash_bank_reconciliation(uuid,uuid,date,date,numeric,numeric,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_match_cash_bank_reconciliation(uuid,uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_finalize_cash_bank_reconciliation(uuid,uuid) TO authenticated;
