-- OpenBiz Manager — Forward-Only Migration 20261226000200
-- Phase 2: Warehouses, Immutable Inventory Movements (Weighted Average Cost),
--          Explicit Stock Dispatches & COGS, and Vendor Returns (Accepted vs Refused).
-- IMPORTANT: Forward-only; drafting/issuing an invoice NEVER deducts stock automatically.
--            Vendor refusal leaves vendor payable 100% unchanged and receives goods into warehouse.
--            Vendor acceptance reduces vendor payable by agreed credit and does NOT add goods to stock.

-- 1. Extend role_permissions CHECK constraint for inventory.write
DO $$
BEGIN
  ALTER TABLE public.role_permissions DROP CONSTRAINT IF EXISTS role_permissions_permission_key_check;
  ALTER TABLE public.role_permissions ADD CONSTRAINT role_permissions_permission_key_check CHECK (
    permission_key IN (
      'documents.read',
      'sales.write',
      'payments.write',
      'purchases.write',
      'expenses.write',
      'projects.write',
      'inventory.write',
      'cash_bank.write',
      'reports.export',
      'audit.read',
      'settings.manage',
      'rbac.manage'
    )
  );
EXCEPTION WHEN undefined_table THEN
  NULL;
END $$;

INSERT INTO public.role_permissions (business_id, role_key, permission_key, is_allowed)
SELECT b.id, r.role_key, 'inventory.write', r.allowed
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

-- 2. Warehouses
CREATE TABLE IF NOT EXISTS public.warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(code)) > 0),
  name TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(name)) > 0),
  location TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, code),
  UNIQUE (business_id, id)
);

DROP TRIGGER IF EXISTS trg_warehouses_updated_at ON public.warehouses;
CREATE TRIGGER trg_warehouses_updated_at
  BEFORE UPDATE ON public.warehouses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouses FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS warehouses_select ON public.warehouses;
CREATE POLICY warehouses_select ON public.warehouses
  FOR SELECT TO authenticated
  USING (public.auth_has_business_access(business_id));

DROP POLICY IF EXISTS warehouses_insert ON public.warehouses;
CREATE POLICY warehouses_insert ON public.warehouses
  FOR INSERT TO authenticated
  WITH CHECK (
    public.auth_has_permission(business_id, 'inventory.write')
    AND public.auth_is_module_enabled(business_id, 'returns_warehouse')
  );

DROP POLICY IF EXISTS warehouses_update ON public.warehouses;
CREATE POLICY warehouses_update ON public.warehouses
  FOR UPDATE TO authenticated
  USING (public.auth_has_permission(business_id, 'inventory.write'))
  WITH CHECK (public.auth_has_permission(business_id, 'inventory.write'));

DROP POLICY IF EXISTS warehouses_delete ON public.warehouses;
CREATE POLICY warehouses_delete ON public.warehouses
  FOR DELETE TO authenticated
  USING (FALSE);

-- 3. Immutable Inventory Movements Ledger (Weighted Average Cost per business + warehouse + product)
CREATE TABLE IF NOT EXISTS public.inventory_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL,
  product_id UUID NOT NULL,
  movement_date DATE NOT NULL DEFAULT CURRENT_DATE,
  movement_type TEXT NOT NULL CHECK (
    movement_type IN (
      'opening_stock',
      'purchase_receipt',
      'sale_dispatch',
      'warehouse_transfer_out',
      'warehouse_transfer_in',
      'vendor_refusal_receipt',
      'vendor_accepted_return',
      'adjustment_in',
      'adjustment_out',
      'reversal'
    )
  ),
  quantity_delta NUMERIC(22, 4) NOT NULL CHECK (quantity_delta <> 0),
  unit_cost_base NUMERIC(22, 6) NOT NULL CHECK (unit_cost_base >= 0),
  total_cost_base NUMERIC(22, 4) NOT NULL,
  source_type TEXT,
  source_id UUID,
  transfer_group_id UUID,
  reversed_movement_id UUID,
  idempotency_key TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, warehouse_id) REFERENCES public.warehouses(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_inv_movements_idempotency
  ON public.inventory_movements(business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inv_movements_lookup
  ON public.inventory_movements(business_id, warehouse_id, product_id, movement_date);

ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS inventory_movements_select ON public.inventory_movements;
CREATE POLICY inventory_movements_select ON public.inventory_movements
  FOR SELECT TO authenticated
  USING (public.auth_has_business_access(business_id));

DROP POLICY IF EXISTS inventory_movements_insert ON public.inventory_movements;
CREATE POLICY inventory_movements_insert ON public.inventory_movements
  FOR INSERT TO authenticated
  WITH CHECK (
    public.auth_has_permission(business_id, 'inventory.write')
    AND public.auth_is_module_enabled(business_id, 'returns_warehouse')
  );

DROP POLICY IF EXISTS inventory_movements_update ON public.inventory_movements;
CREATE POLICY inventory_movements_update ON public.inventory_movements
  FOR UPDATE TO authenticated
  USING (public.auth_has_permission(business_id, 'inventory.write'))
  WITH CHECK (public.auth_has_permission(business_id, 'inventory.write'));

DROP POLICY IF EXISTS inventory_movements_delete ON public.inventory_movements;
CREATE POLICY inventory_movements_delete ON public.inventory_movements
  FOR DELETE TO authenticated
  USING (FALSE);

-- 4. Explicit Stock Dispatches (Fulfilment linked to issued Invoices; locks COGS at dispatch time)
CREATE TABLE IF NOT EXISTS public.stock_dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT NOT NULL,
  invoice_id UUID NOT NULL,
  warehouse_id UUID NOT NULL,
  dispatch_date DATE NOT NULL DEFAULT CURRENT_DATE,
  total_cogs_base NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (total_cogs_base >= 0),
  notes TEXT,
  idempotency_key TEXT,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  reversed_at TIMESTAMPTZ,
  reverse_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, warehouse_id) REFERENCES public.warehouses(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, document_number),
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_dispatches_idempotency
  ON public.stock_dispatches(business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.stock_dispatch_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  dispatch_id UUID NOT NULL,
  invoice_item_id UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity NUMERIC(22, 4) NOT NULL CHECK (quantity > 0),
  unit_cost_base NUMERIC(22, 6) NOT NULL CHECK (unit_cost_base >= 0),
  cogs_total_base NUMERIC(22, 4) NOT NULL CHECK (cogs_total_base >= 0),
  inventory_movement_id UUID,
  FOREIGN KEY (business_id, dispatch_id) REFERENCES public.stock_dispatches(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, inventory_movement_id) REFERENCES public.inventory_movements(business_id, id) ON DELETE SET NULL (inventory_movement_id),
  UNIQUE (business_id, id)
);

ALTER TABLE public.stock_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_dispatches FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_dispatches_select ON public.stock_dispatches;
CREATE POLICY stock_dispatches_select ON public.stock_dispatches FOR SELECT TO authenticated USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS stock_dispatches_insert ON public.stock_dispatches;
CREATE POLICY stock_dispatches_insert ON public.stock_dispatches FOR INSERT TO authenticated WITH CHECK (public.auth_has_permission(business_id, 'inventory.write') AND public.auth_is_module_enabled(business_id, 'returns_warehouse'));
DROP POLICY IF EXISTS stock_dispatches_update ON public.stock_dispatches;
CREATE POLICY stock_dispatches_update ON public.stock_dispatches FOR UPDATE TO authenticated USING (public.auth_has_permission(business_id, 'inventory.write')) WITH CHECK (public.auth_has_permission(business_id, 'inventory.write'));
DROP POLICY IF EXISTS stock_dispatches_delete ON public.stock_dispatches;
CREATE POLICY stock_dispatches_delete ON public.stock_dispatches FOR DELETE TO authenticated USING (FALSE);

ALTER TABLE public.stock_dispatch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_dispatch_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_dispatch_items_select ON public.stock_dispatch_items;
CREATE POLICY stock_dispatch_items_select ON public.stock_dispatch_items FOR SELECT TO authenticated USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS stock_dispatch_items_insert ON public.stock_dispatch_items;
CREATE POLICY stock_dispatch_items_insert ON public.stock_dispatch_items FOR INSERT TO authenticated WITH CHECK (public.auth_has_permission(business_id, 'inventory.write') AND public.auth_is_module_enabled(business_id, 'returns_warehouse'));
DROP POLICY IF EXISTS stock_dispatch_items_update ON public.stock_dispatch_items;
CREATE POLICY stock_dispatch_items_update ON public.stock_dispatch_items FOR UPDATE TO authenticated USING (FALSE);
DROP POLICY IF EXISTS stock_dispatch_items_delete ON public.stock_dispatch_items;
CREATE POLICY stock_dispatch_items_delete ON public.stock_dispatch_items FOR DELETE TO authenticated USING (FALSE);

-- 5. Vendor Returns (Strictly separated Accepted vs Refused outcomes)
CREATE TABLE IF NOT EXISTS public.vendor_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT NOT NULL,
  purchase_bill_id UUID NOT NULL,
  purchase_bill_item_id UUID NOT NULL,
  party_id UUID NOT NULL,
  product_id UUID NOT NULL,
  return_date DATE NOT NULL DEFAULT CURRENT_DATE,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'refused')),
  quantity NUMERIC(22, 4) NOT NULL CHECK (quantity > 0),
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  agreed_credit_amount NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (agreed_credit_amount >= 0),
  base_credit_amount NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (base_credit_amount >= 0),
  unit_cost_base NUMERIC(22, 6) NOT NULL DEFAULT 0 CHECK (unit_cost_base >= 0),
  warehouse_id UUID,
  inventory_movement_id UUID,
  reason TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(reason)) > 0),
  idempotency_key TEXT,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'reversed')),
  reversed_at TIMESTAMPTZ,
  reverse_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (decision = 'accepted' AND warehouse_id IS NULL)
    OR (decision = 'refused' AND agreed_credit_amount = 0 AND base_credit_amount = 0 AND warehouse_id IS NOT NULL)
  ),
  FOREIGN KEY (business_id, purchase_bill_id) REFERENCES public.purchase_bills(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, warehouse_id) REFERENCES public.warehouses(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, inventory_movement_id) REFERENCES public.inventory_movements(business_id, id) ON DELETE SET NULL (inventory_movement_id),
  UNIQUE (business_id, document_number),
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_vendor_returns_idempotency
  ON public.vendor_returns(business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.vendor_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_returns FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vendor_returns_select ON public.vendor_returns;
CREATE POLICY vendor_returns_select ON public.vendor_returns FOR SELECT TO authenticated USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS vendor_returns_insert ON public.vendor_returns;
CREATE POLICY vendor_returns_insert ON public.vendor_returns FOR INSERT TO authenticated WITH CHECK (public.auth_has_permission(business_id, 'purchases.write') AND public.auth_is_module_enabled(business_id, 'returns_warehouse'));
DROP POLICY IF EXISTS vendor_returns_update ON public.vendor_returns;
CREATE POLICY vendor_returns_update ON public.vendor_returns FOR UPDATE TO authenticated USING (public.auth_has_permission(business_id, 'purchases.write')) WITH CHECK (public.auth_has_permission(business_id, 'purchases.write'));
DROP POLICY IF EXISTS vendor_returns_delete ON public.vendor_returns;
CREATE POLICY vendor_returns_delete ON public.vendor_returns FOR DELETE TO authenticated USING (FALSE);

-- 6. Authoritative Reporting Views (security_invoker = true, exclusive NUMERIC math)
CREATE OR REPLACE VIEW public.v_warehouse_stock_balances
WITH (security_invoker = true) AS
SELECT
  im.business_id,
  im.warehouse_id,
  w.name AS warehouse_name,
  im.product_id,
  p.name AS product_name,
  p.sku,
  COALESCE(SUM(im.quantity_delta), 0)::NUMERIC(22, 4) AS quantity_on_hand,
  COALESCE(SUM(im.total_cost_base), 0)::NUMERIC(22, 4) AS inventory_value_base,
  CASE
    WHEN COALESCE(SUM(im.quantity_delta), 0) > 0
      THEN (COALESCE(SUM(im.total_cost_base), 0) / SUM(im.quantity_delta))::NUMERIC(22, 6)
    ELSE 0::NUMERIC(22, 6)
  END AS avg_unit_cost_base
FROM public.inventory_movements im
JOIN public.warehouses w ON w.id = im.warehouse_id AND w.business_id = im.business_id
JOIN public.products p ON p.id = im.product_id AND p.business_id = im.business_id
GROUP BY im.business_id, im.warehouse_id, w.name, im.product_id, p.name, p.sku;

CREATE OR REPLACE VIEW public.v_sales_cogs_summary
WITH (security_invoker = true) AS
SELECT
  sd.business_id,
  sd.invoice_id,
  sd.dispatch_date,
  SUM(sd.total_cogs_base)::NUMERIC(22, 4) AS total_cogs_base
FROM public.stock_dispatches sd
WHERE sd.status = 'posted'
GROUP BY sd.business_id, sd.invoice_id, sd.dispatch_date;

-- 7. Update v_purchase_bill_balances so active accepted vendor_returns reduce payable balance
CREATE OR REPLACE VIEW public.v_purchase_bill_balances
WITH (security_invoker = true) AS
SELECT
  pb.id AS purchase_bill_id,
  pb.business_id,
  pb.grand_total,
  COALESCE(paid.gross_paid, 0)::NUMERIC(22, 4) AS gross_paid,
  COALESCE(ref.refunded_allocated, 0)::NUMERIC(22, 4) AS refunded_allocated,
  (COALESCE(paid.gross_paid, 0) - COALESCE(ref.refunded_allocated, 0))::NUMERIC(22, 4) AS net_amount_paid,
  COALESCE(vret.accepted_credit, 0)::NUMERIC(22, 4) AS vendor_credit_applied,
  (pb.grand_total - (COALESCE(paid.gross_paid, 0) - COALESCE(ref.refunded_allocated, 0)) - COALESCE(vret.accepted_credit, 0))::NUMERIC(22, 4) AS balance_due,
  CASE
    WHEN pb.status = 'cancelled' THEN 'cancelled'
    WHEN (pb.grand_total - (COALESCE(paid.gross_paid, 0) - COALESCE(ref.refunded_allocated, 0)) - COALESCE(vret.accepted_credit, 0)) <= 0 THEN 'paid'
    WHEN (COALESCE(paid.gross_paid, 0) - COALESCE(ref.refunded_allocated, 0)) > 0 OR COALESCE(vret.accepted_credit, 0) > 0 THEN 'partially_paid'
    WHEN pb.due_date IS NOT NULL AND pb.due_date < CURRENT_DATE THEN 'overdue'
    ELSE 'unpaid'
  END AS payment_status
FROM public.purchase_bills pb
LEFT JOIN (
  SELECT vpa.business_id, vpa.purchase_bill_id, SUM(vpa.allocated_amount) AS gross_paid
  FROM public.vendor_payment_allocations vpa
  JOIN public.vendor_payments vp ON vp.id = vpa.vendor_payment_id AND vp.business_id = vpa.business_id
  WHERE vp.status = 'recorded'
  GROUP BY vpa.business_id, vpa.purchase_bill_id
) paid ON paid.purchase_bill_id = pb.id AND paid.business_id = pb.business_id
LEFT JOIN (
  SELECT vra.business_id, vra.purchase_bill_id, SUM(vra.refunded_amount) AS refunded_allocated
  FROM public.vendor_refund_allocations vra
  JOIN public.vendor_payment_refunds vpr ON vpr.id = vra.vendor_payment_refund_id AND vpr.business_id = vra.business_id
  WHERE vpr.status = 'recorded'
  GROUP BY vra.business_id, vra.purchase_bill_id
) ref ON ref.purchase_bill_id = pb.id AND ref.business_id = pb.business_id
LEFT JOIN (
  SELECT vr.business_id, vr.purchase_bill_id, SUM(vr.agreed_credit_amount) AS accepted_credit
  FROM public.vendor_returns vr
  WHERE vr.status = 'recorded' AND vr.decision = 'accepted'
  GROUP BY vr.business_id, vr.purchase_bill_id
) vret ON vret.purchase_bill_id = pb.id AND vret.business_id = pb.business_id;

-- 8. Core SECURITY DEFINER RPCs (SET search_path = '', explicit REVOKE/GRANT)
CREATE OR REPLACE FUNCTION public.rpc_upsert_warehouse(
  p_business_id UUID,
  p_warehouse_id UUID,
  p_code TEXT,
  p_name TEXT,
  p_location TEXT,
  p_is_default BOOLEAN,
  p_is_active BOOLEAN
)
RETURNS public.warehouses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.warehouses;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'inventory.write') THEN
    RAISE EXCEPTION 'Permission denied: inventory.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'returns_warehouse') THEN
    RAISE EXCEPTION 'Returns & Warehouse module is disabled.';
  END IF;

  IF COALESCE(p_is_default, FALSE) THEN
    UPDATE public.warehouses SET is_default = FALSE WHERE business_id = p_business_id AND is_default = TRUE;
  END IF;

  IF p_warehouse_id IS NULL THEN
    INSERT INTO public.warehouses (business_id, code, name, location, is_default, is_active)
    VALUES (p_business_id, pg_catalog.btrim(p_code), pg_catalog.btrim(p_name), NULLIF(pg_catalog.btrim(COALESCE(p_location, '')), ''), COALESCE(p_is_default, FALSE), COALESCE(p_is_active, TRUE))
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.warehouses
    SET code = pg_catalog.btrim(p_code),
        name = pg_catalog.btrim(p_name),
        location = NULLIF(pg_catalog.btrim(COALESCE(p_location, '')), ''),
        is_default = COALESCE(p_is_default, FALSE),
        is_active = COALESCE(p_is_active, TRUE)
    WHERE id = p_warehouse_id AND business_id = p_business_id
    RETURNING * INTO v_row;
    IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse not found.'; END IF;
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'upsert_warehouse', 'warehouses', v_row.id, pg_catalog.jsonb_build_object('code', v_row.code, 'name', v_row.name));

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_upsert_warehouse(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_upsert_warehouse(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_record_inventory_movement(
  p_business_id UUID,
  p_warehouse_id UUID,
  p_product_id UUID,
  p_movement_date DATE,
  p_movement_type TEXT,
  p_quantity NUMERIC,
  p_unit_cost_base NUMERIC,
  p_notes TEXT,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.inventory_movements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.inventory_movements;
  v_on_hand NUMERIC(22, 4);
  v_val NUMERIC(22, 4);
  v_delta NUMERIC(22, 4);
  v_cost NUMERIC(22, 6);
  v_total NUMERIC(22, 4);
  v_row public.inventory_movements;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'inventory.write') THEN
    RAISE EXCEPTION 'Permission denied: inventory.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'returns_warehouse') THEN
    RAISE EXCEPTION 'Returns & Warehouse module is disabled.';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Movement quantity must be greater than zero.';
  END IF;
  IF p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN
    SELECT * INTO v_existing FROM public.inventory_movements WHERE business_id = p_business_id AND idempotency_key = pg_catalog.btrim(p_idempotency_key);
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;

  IF p_movement_type NOT IN ('opening_stock', 'purchase_receipt', 'adjustment_in', 'adjustment_out') THEN
    RAISE EXCEPTION 'Unsupported direct movement type: %.', p_movement_type;
  END IF;

  SELECT COALESCE(SUM(quantity_delta), 0), COALESCE(SUM(total_cost_base), 0)
  INTO v_on_hand, v_val
  FROM public.inventory_movements
  WHERE business_id = p_business_id AND warehouse_id = p_warehouse_id AND product_id = p_product_id;

  IF p_movement_type = 'adjustment_out' THEN
    IF p_quantity > v_on_hand THEN
      RAISE EXCEPTION 'Insufficient stock: requested %, available %.', p_quantity, v_on_hand;
    END IF;
    v_delta := -p_quantity;
    v_cost := CASE WHEN v_on_hand > 0 THEN v_val / v_on_hand ELSE 0 END;
    v_total := -(ROUND(p_quantity * v_cost, 4));
  ELSE
    v_delta := p_quantity;
    v_cost := GREATEST(0::NUMERIC(22, 6), COALESCE(p_unit_cost_base, 0));
    v_total := ROUND(p_quantity * v_cost, 4);
  END IF;

  INSERT INTO public.inventory_movements (
    business_id, warehouse_id, product_id, movement_date, movement_type,
    quantity_delta, unit_cost_base, total_cost_base, idempotency_key, notes, created_by
  ) VALUES (
    p_business_id, p_warehouse_id, p_product_id, COALESCE(p_movement_date, CURRENT_DATE), p_movement_type,
    v_delta, v_cost, v_total, NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), ''), p_notes, auth.uid()
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'record_inventory_movement', 'inventory_movements', v_row.id,
    pg_catalog.jsonb_build_object('movement_type', p_movement_type, 'quantity_delta', v_delta, 'total_cost_base', v_total));

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_record_inventory_movement(UUID, UUID, UUID, DATE, TEXT, NUMERIC, NUMERIC, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_record_inventory_movement(UUID, UUID, UUID, DATE, TEXT, NUMERIC, NUMERIC, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_transfer_warehouse_stock(
  p_business_id UUID,
  p_from_warehouse_id UUID,
  p_to_warehouse_id UUID,
  p_product_id UUID,
  p_quantity NUMERIC,
  p_transfer_date DATE,
  p_notes TEXT,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing UUID;
  v_on_hand NUMERIC(22, 4);
  v_val NUMERIC(22, 4);
  v_cost NUMERIC(22, 6);
  v_total NUMERIC(22, 4);
  v_group_id UUID := gen_random_uuid();
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'inventory.write') THEN
    RAISE EXCEPTION 'Permission denied: inventory.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'returns_warehouse') THEN
    RAISE EXCEPTION 'Returns & Warehouse module is disabled.';
  END IF;
  IF p_from_warehouse_id = p_to_warehouse_id THEN
    RAISE EXCEPTION 'Source and destination warehouses must differ.';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Transfer quantity must be greater than zero.';
  END IF;
  IF p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN
    SELECT transfer_group_id INTO v_existing FROM public.inventory_movements
    WHERE business_id = p_business_id AND idempotency_key = pg_catalog.btrim(p_idempotency_key) || ':out';
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;

  SELECT COALESCE(SUM(quantity_delta), 0), COALESCE(SUM(total_cost_base), 0)
  INTO v_on_hand, v_val
  FROM public.inventory_movements
  WHERE business_id = p_business_id AND warehouse_id = p_from_warehouse_id AND product_id = p_product_id;

  IF p_quantity > v_on_hand THEN
    RAISE EXCEPTION 'Insufficient stock in source warehouse: requested %, available %.', p_quantity, v_on_hand;
  END IF;

  v_cost := CASE WHEN v_on_hand > 0 THEN v_val / v_on_hand ELSE 0 END;
  v_total := ROUND(p_quantity * v_cost, 4);

  INSERT INTO public.inventory_movements (
    business_id, warehouse_id, product_id, movement_date, movement_type,
    quantity_delta, unit_cost_base, total_cost_base, transfer_group_id, idempotency_key, notes, created_by
  ) VALUES
    (p_business_id, p_from_warehouse_id, p_product_id, COALESCE(p_transfer_date, CURRENT_DATE), 'warehouse_transfer_out',
     -p_quantity, v_cost, -v_total, v_group_id,
     CASE WHEN p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN pg_catalog.btrim(p_idempotency_key) || ':out' ELSE NULL END,
     p_notes, auth.uid()),
    (p_business_id, p_to_warehouse_id, p_product_id, COALESCE(p_transfer_date, CURRENT_DATE), 'warehouse_transfer_in',
     p_quantity, v_cost, v_total, v_group_id,
     CASE WHEN p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN pg_catalog.btrim(p_idempotency_key) || ':in' ELSE NULL END,
     p_notes, auth.uid());

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'transfer_warehouse_stock', 'inventory_movements', v_group_id,
    pg_catalog.jsonb_build_object('from', p_from_warehouse_id, 'to', p_to_warehouse_id, 'product_id', p_product_id, 'quantity', p_quantity, 'total_cost_base', v_total));

  RETURN v_group_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_transfer_warehouse_stock(UUID, UUID, UUID, UUID, NUMERIC, DATE, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_transfer_warehouse_stock(UUID, UUID, UUID, UUID, NUMERIC, DATE, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_record_vendor_return(
  p_business_id UUID,
  p_purchase_bill_id UUID,
  p_purchase_bill_item_id UUID,
  p_decision TEXT,
  p_quantity NUMERIC,
  p_agreed_credit_amount NUMERIC,
  p_warehouse_id UUID,
  p_return_date DATE,
  p_reason TEXT,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.vendor_returns
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.vendor_returns;
  v_bill public.purchase_bills;
  v_item public.purchase_bill_items;
  v_returned_qty NUMERIC(22, 4);
  v_bill_bal NUMERIC(22, 4);
  v_unit_cost_base NUMERIC(22, 6);
  v_credit NUMERIC(22, 4) := 0;
  v_base_credit NUMERIC(22, 4) := 0;
  v_mov_id UUID := NULL;
  v_doc_no TEXT;
  v_row public.vendor_returns;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'purchases.write') THEN
    RAISE EXCEPTION 'Permission denied: purchases.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'returns_warehouse') THEN
    RAISE EXCEPTION 'Returns & Warehouse module is disabled.';
  END IF;
  IF p_decision NOT IN ('accepted', 'refused') THEN
    RAISE EXCEPTION 'Invalid vendor return decision: %. Must be accepted or refused.', p_decision;
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Vendor return reason is required.';
  END IF;
  IF p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN
    SELECT * INTO v_existing FROM public.vendor_returns WHERE business_id = p_business_id AND idempotency_key = pg_catalog.btrim(p_idempotency_key);
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_bill FROM public.purchase_bills WHERE id = p_purchase_bill_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_bill.status <> 'issued' THEN
    RAISE EXCEPTION 'Vendor return requires an issued purchase bill.';
  END IF;
  SELECT * INTO v_item FROM public.purchase_bill_items WHERE id = p_purchase_bill_item_id AND purchase_bill_id = v_bill.id AND business_id = p_business_id;
  IF NOT FOUND OR v_item.product_id IS NULL THEN
    RAISE EXCEPTION 'Matching purchase bill product line not found.';
  END IF;

  SELECT COALESCE(SUM(vr.quantity), 0) INTO v_returned_qty
  FROM public.vendor_returns vr
  WHERE vr.business_id = p_business_id AND vr.purchase_bill_item_id = v_item.id AND vr.status = 'recorded';

  IF p_quantity <= 0 OR v_returned_qty + p_quantity > v_item.quantity THEN
    RAISE EXCEPTION 'Return quantity (%) exceeds eligible remaining billed quantity (%).', p_quantity, (v_item.quantity - v_returned_qty);
  END IF;

  v_unit_cost_base := CASE WHEN v_item.quantity > 0 THEN ((v_item.line_subtotal / v_item.quantity) * v_bill.exchange_rate)::NUMERIC(22, 6) ELSE 0 END;

  IF p_decision = 'accepted' THEN
    SELECT balance_due INTO v_bill_bal FROM public.v_purchase_bill_balances WHERE business_id = p_business_id AND purchase_bill_id = v_bill.id;
    v_credit := COALESCE(p_agreed_credit_amount, 0);
    IF v_credit <= 0 OR v_credit > COALESCE(v_bill_bal, v_bill.grand_total) THEN
      RAISE EXCEPTION 'Accepted vendor credit (%) must be > 0 and <= remaining bill payable (%).', v_credit, v_bill_bal;
    END IF;
    v_base_credit := ROUND(v_credit * v_bill.exchange_rate, 4);
    IF p_warehouse_id IS NOT NULL THEN
      RAISE EXCEPTION 'Accepted vendor return must not add returned goods into available warehouse stock.';
    END IF;
  ELSE
    IF p_warehouse_id IS NULL THEN
      RAISE EXCEPTION 'Refused vendor return requires a destination warehouse to receive returned goods.';
    END IF;
    v_credit := 0;
    v_base_credit := 0;
    INSERT INTO public.inventory_movements (
      business_id, warehouse_id, product_id, movement_date, movement_type,
      quantity_delta, unit_cost_base, total_cost_base, source_type, idempotency_key, notes, created_by
    ) VALUES (
      p_business_id, p_warehouse_id, v_item.product_id, COALESCE(p_return_date, CURRENT_DATE), 'vendor_refusal_receipt',
      p_quantity, v_unit_cost_base, ROUND(p_quantity * v_unit_cost_base, 4), 'vendor_return',
      CASE WHEN p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN pg_catalog.btrim(p_idempotency_key) || ':refusal_in' ELSE NULL END,
      'Refused vendor return received: ' || pg_catalog.btrim(p_reason), auth.uid()
    )
    RETURNING id INTO v_mov_id;
  END IF;

  INSERT INTO public.document_sequences (business_id, document_type, prefix, next_number, padding, reset_policy)
  VALUES (p_business_id, 'vendor_return', 'VRET-', 1, 4, 'yearly')
  ON CONFLICT (business_id, document_type) DO NOTHING;

  v_doc_no := public.next_document_number(p_business_id, 'vendor_return');

  INSERT INTO public.vendor_returns (
    business_id, document_number, purchase_bill_id, purchase_bill_item_id, party_id, product_id,
    return_date, decision, quantity, transaction_currency, base_currency, exchange_rate,
    agreed_credit_amount, base_credit_amount, unit_cost_base, warehouse_id, inventory_movement_id,
    reason, idempotency_key, created_by
  ) VALUES (
    p_business_id, v_doc_no, v_bill.id, v_item.id, v_bill.party_id, v_item.product_id,
    COALESCE(p_return_date, CURRENT_DATE), p_decision, p_quantity, v_bill.transaction_currency, v_bill.base_currency, v_bill.exchange_rate,
    v_credit, v_base_credit, v_unit_cost_base,
    CASE WHEN p_decision = 'refused' THEN p_warehouse_id ELSE NULL END,
    v_mov_id, pg_catalog.btrim(p_reason),
    NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), ''), auth.uid()
  )
  RETURNING * INTO v_row;

  IF v_mov_id IS NOT NULL THEN
    UPDATE public.inventory_movements SET source_id = v_row.id WHERE id = v_mov_id;
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'record_vendor_return', 'vendor_returns', v_row.id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'decision', p_decision, 'quantity', p_quantity, 'agreed_credit_amount', v_credit));

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_record_vendor_return(UUID, UUID, UUID, TEXT, NUMERIC, NUMERIC, UUID, DATE, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_record_vendor_return(UUID, UUID, UUID, TEXT, NUMERIC, NUMERIC, UUID, DATE, TEXT, TEXT) TO authenticated;

-- 9. Reversal & Stock Dispatch RPCs
CREATE OR REPLACE FUNCTION public.rpc_reverse_inventory_movement(
  p_business_id UUID,
  p_movement_id UUID,
  p_reason TEXT
)
RETURNS public.inventory_movements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orig public.inventory_movements;
  v_on_hand NUMERIC(22, 4);
  v_rev public.inventory_movements;
  v_leg public.inventory_movements;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'inventory.write') THEN
    RAISE EXCEPTION 'Permission denied: inventory.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'returns_warehouse') THEN
    RAISE EXCEPTION 'Returns & Warehouse module is disabled.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Reversal reason is required.';
  END IF;

  SELECT * INTO v_orig FROM public.inventory_movements
  WHERE id = p_movement_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory movement not found.';
  END IF;
  IF v_orig.status = 'reversed' THEN
    RAISE EXCEPTION 'Inventory movement is already reversed.';
  END IF;
  IF v_orig.movement_type = 'reversal' THEN
    RAISE EXCEPTION 'A reversal movement cannot be reversed again.';
  END IF;
  IF v_orig.source_type IN ('stock_dispatch', 'vendor_return') THEN
    RAISE EXCEPTION 'Reverse the linked % record instead of manually reversing this ledger line.', v_orig.source_type;
  END IF;

  IF v_orig.transfer_group_id IS NOT NULL THEN
    -- Validate destination leg still has sufficient stock before reversing both transfer legs
    FOR v_leg IN
      SELECT * FROM public.inventory_movements
      WHERE business_id = p_business_id AND transfer_group_id = v_orig.transfer_group_id AND status = 'posted'
      FOR UPDATE
    LOOP
      IF v_leg.quantity_delta > 0 THEN
        SELECT COALESCE(SUM(quantity_delta), 0) INTO v_on_hand
        FROM public.inventory_movements
        WHERE business_id = p_business_id AND warehouse_id = v_leg.warehouse_id AND product_id = v_leg.product_id;
        IF v_on_hand - v_leg.quantity_delta < 0 THEN
          RAISE EXCEPTION 'Cannot reverse transfer: destination warehouse lacks sufficient stock (available %).', v_on_hand;
        END IF;
      END IF;
    END LOOP;

    FOR v_leg IN
      SELECT * FROM public.inventory_movements
      WHERE business_id = p_business_id AND transfer_group_id = v_orig.transfer_group_id AND status = 'posted'
    LOOP
      UPDATE public.inventory_movements SET status = 'reversed' WHERE id = v_leg.id;
      INSERT INTO public.inventory_movements (
        business_id, warehouse_id, product_id, movement_date, movement_type,
        quantity_delta, unit_cost_base, total_cost_base, transfer_group_id, reversed_movement_id, notes, created_by
      ) VALUES (
        p_business_id, v_leg.warehouse_id, v_leg.product_id, CURRENT_DATE, 'reversal',
        -v_leg.quantity_delta, v_leg.unit_cost_base, -v_leg.total_cost_base, v_leg.transfer_group_id, v_leg.id,
        'Transfer reversal: ' || pg_catalog.btrim(p_reason), auth.uid()
      ) RETURNING * INTO v_rev;
    END LOOP;
  ELSE
    IF v_orig.quantity_delta > 0 THEN
      SELECT COALESCE(SUM(quantity_delta), 0) INTO v_on_hand
      FROM public.inventory_movements
      WHERE business_id = p_business_id AND warehouse_id = v_orig.warehouse_id AND product_id = v_orig.product_id;
      IF v_on_hand - v_orig.quantity_delta < 0 THEN
        RAISE EXCEPTION 'Cannot reverse receipt: insufficient remaining stock (available %).', v_on_hand;
      END IF;
    END IF;

    UPDATE public.inventory_movements SET status = 'reversed' WHERE id = v_orig.id;
    INSERT INTO public.inventory_movements (
      business_id, warehouse_id, product_id, movement_date, movement_type,
      quantity_delta, unit_cost_base, total_cost_base, reversed_movement_id, notes, created_by
    ) VALUES (
      p_business_id, v_orig.warehouse_id, v_orig.product_id, CURRENT_DATE, 'reversal',
      -v_orig.quantity_delta, v_orig.unit_cost_base, -v_orig.total_cost_base, v_orig.id,
      'Reversal: ' || pg_catalog.btrim(p_reason), auth.uid()
    ) RETURNING * INTO v_rev;
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'reverse_inventory_movement', 'inventory_movements', v_rev.id,
    pg_catalog.jsonb_build_object('reversed_movement_id', v_orig.id, 'reason', pg_catalog.btrim(p_reason)));

  RETURN v_rev;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_reverse_inventory_movement(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_reverse_inventory_movement(UUID, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_create_stock_dispatch(
  p_business_id UUID,
  p_invoice_id UUID,
  p_warehouse_id UUID,
  p_dispatch_date DATE,
  p_items JSONB,
  p_notes TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.stock_dispatches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.stock_dispatches;
  v_inv public.invoices;
  v_wh public.warehouses;
  v_doc_no TEXT;
  v_dispatch public.stock_dispatches;
  v_elem JSONB;
  v_inv_item public.invoice_items;
  v_qty NUMERIC(22, 4);
  v_dispatched_qty NUMERIC(22, 4);
  v_on_hand NUMERIC(22, 4);
  v_val NUMERIC(22, 4);
  v_unit_cost NUMERIC(22, 6);
  v_cogs NUMERIC(22, 4);
  v_total_cogs NUMERIC(22, 4) := 0;
  v_mov_id UUID;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'inventory.write') THEN
    RAISE EXCEPTION 'Permission denied: inventory.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'returns_warehouse') THEN
    RAISE EXCEPTION 'Returns & Warehouse module is disabled.';
  END IF;
  IF p_items IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array' OR pg_catalog.jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one dispatch line item is required.';
  END IF;
  IF p_idempotency_key IS NOT NULL AND pg_catalog.btrim(p_idempotency_key) <> '' THEN
    SELECT * INTO v_existing FROM public.stock_dispatches
    WHERE business_id = p_business_id AND idempotency_key = pg_catalog.btrim(p_idempotency_key);
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_inv FROM public.invoices WHERE id = p_invoice_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_inv.status <> 'issued' THEN
    RAISE EXCEPTION 'Stock dispatch requires an issued invoice.';
  END IF;
  SELECT * INTO v_wh FROM public.warehouses WHERE id = p_warehouse_id AND business_id = p_business_id AND is_active = TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active warehouse not found.';
  END IF;

  INSERT INTO public.document_sequences (business_id, document_type, prefix, next_number, padding, reset_policy)
  VALUES (p_business_id, 'stock_dispatch', 'DSP-', 1, 4, 'yearly')
  ON CONFLICT (business_id, document_type) DO NOTHING;

  v_doc_no := public.next_document_number(p_business_id, 'stock_dispatch');

  INSERT INTO public.stock_dispatches (
    business_id, document_number, invoice_id, warehouse_id, dispatch_date, total_cogs_base, notes, idempotency_key, created_by
  ) VALUES (
    p_business_id, v_doc_no, v_inv.id, v_wh.id, COALESCE(p_dispatch_date, CURRENT_DATE), 0, p_notes,
    NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), ''), auth.uid()
  ) RETURNING * INTO v_dispatch;

  FOR v_elem IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    v_qty := (v_elem->>'quantity')::NUMERIC(22, 4);
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Dispatch item quantity must be greater than zero.';
    END IF;

    SELECT * INTO v_inv_item FROM public.invoice_items
    WHERE id = (v_elem->>'invoice_item_id')::UUID AND invoice_id = v_inv.id AND business_id = p_business_id;
    IF NOT FOUND OR v_inv_item.product_id IS NULL THEN
      RAISE EXCEPTION 'Matching product invoice line not found for dispatch.';
    END IF;

    SELECT COALESCE(SUM(sdi.quantity), 0) INTO v_dispatched_qty
    FROM public.stock_dispatch_items sdi
    JOIN public.stock_dispatches sd ON sd.id = sdi.dispatch_id AND sd.business_id = sdi.business_id
    WHERE sdi.business_id = p_business_id AND sdi.invoice_item_id = v_inv_item.id AND sd.status = 'posted';

    IF v_dispatched_qty + v_qty > v_inv_item.quantity THEN
      RAISE EXCEPTION 'Dispatch quantity (%) exceeds remaining undispatched quantity (%).', v_qty, (v_inv_item.quantity - v_dispatched_qty);
    END IF;

    SELECT COALESCE(SUM(quantity_delta), 0), COALESCE(SUM(total_cost_base), 0)
    INTO v_on_hand, v_val
    FROM public.inventory_movements
    WHERE business_id = p_business_id AND warehouse_id = v_wh.id AND product_id = v_inv_item.product_id;

    IF v_qty > v_on_hand THEN
      RAISE EXCEPTION 'Insufficient stock in warehouse % for dispatch: requested %, available %.', v_wh.name, v_qty, v_on_hand;
    END IF;

    v_unit_cost := CASE WHEN v_on_hand > 0 THEN (v_val / v_on_hand)::NUMERIC(22, 6) ELSE 0 END;
    v_cogs := ROUND(v_qty * v_unit_cost, 4);
    v_total_cogs := v_total_cogs + v_cogs;

    INSERT INTO public.inventory_movements (
      business_id, warehouse_id, product_id, movement_date, movement_type,
      quantity_delta, unit_cost_base, total_cost_base, source_type, source_id, notes, created_by
    ) VALUES (
      p_business_id, v_wh.id, v_inv_item.product_id, COALESCE(p_dispatch_date, CURRENT_DATE), 'sale_dispatch',
      -v_qty, v_unit_cost, -v_cogs, 'stock_dispatch', v_dispatch.id,
      'Stock dispatch ' || v_doc_no || ' for invoice ' || COALESCE(v_inv.document_number, v_inv.id::TEXT), auth.uid()
    ) RETURNING id INTO v_mov_id;

    INSERT INTO public.stock_dispatch_items (
      business_id, dispatch_id, invoice_item_id, product_id, quantity, unit_cost_base, cogs_total_base, inventory_movement_id
    ) VALUES (
      p_business_id, v_dispatch.id, v_inv_item.id, v_inv_item.product_id, v_qty, v_unit_cost, v_cogs, v_mov_id
    );
  END LOOP;

  UPDATE public.stock_dispatches SET total_cogs_base = v_total_cogs WHERE id = v_dispatch.id RETURNING * INTO v_dispatch;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'create_stock_dispatch', 'stock_dispatches', v_dispatch.id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'invoice_id', v_inv.id, 'total_cogs_base', v_total_cogs));

  RETURN v_dispatch;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_stock_dispatch(UUID, UUID, UUID, DATE, JSONB, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_create_stock_dispatch(UUID, UUID, UUID, DATE, JSONB, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_reverse_stock_dispatch(
  p_business_id UUID,
  p_dispatch_id UUID,
  p_reason TEXT
)
RETURNS public.stock_dispatches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_dispatch public.stock_dispatches;
  v_item public.stock_dispatch_items;
  v_orig_mov public.inventory_movements;
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'inventory.write') THEN
    RAISE EXCEPTION 'Permission denied: inventory.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'returns_warehouse') THEN
    RAISE EXCEPTION 'Returns & Warehouse module is disabled.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Reversal reason is required.';
  END IF;

  SELECT * INTO v_dispatch FROM public.stock_dispatches WHERE id = p_dispatch_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Stock dispatch not found.'; END IF;
  IF v_dispatch.status = 'reversed' THEN RAISE EXCEPTION 'Stock dispatch is already reversed.'; END IF;

  FOR v_item IN SELECT * FROM public.stock_dispatch_items WHERE dispatch_id = v_dispatch.id AND business_id = p_business_id LOOP
    IF v_item.inventory_movement_id IS NOT NULL THEN
      SELECT * INTO v_orig_mov FROM public.inventory_movements WHERE id = v_item.inventory_movement_id FOR UPDATE;
      IF FOUND AND v_orig_mov.status = 'posted' THEN
        UPDATE public.inventory_movements SET status = 'reversed' WHERE id = v_orig_mov.id;
        INSERT INTO public.inventory_movements (
          business_id, warehouse_id, product_id, movement_date, movement_type,
          quantity_delta, unit_cost_base, total_cost_base, source_type, source_id, reversed_movement_id, notes, created_by
        ) VALUES (
          p_business_id, v_orig_mov.warehouse_id, v_orig_mov.product_id, CURRENT_DATE, 'reversal',
          -v_orig_mov.quantity_delta, v_orig_mov.unit_cost_base, -v_orig_mov.total_cost_base,
          'stock_dispatch', v_dispatch.id, v_orig_mov.id,
          'Dispatch reversal ' || v_dispatch.document_number || ': ' || pg_catalog.btrim(p_reason), auth.uid()
        );
      END IF;
    END IF;
  END LOOP;

  UPDATE public.stock_dispatches
  SET status = 'reversed', reversed_at = now(), reverse_reason = pg_catalog.btrim(p_reason)
  WHERE id = v_dispatch.id RETURNING * INTO v_dispatch;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'reverse_stock_dispatch', 'stock_dispatches', v_dispatch.id,
    pg_catalog.jsonb_build_object('document_number', v_dispatch.document_number, 'reason', pg_catalog.btrim(p_reason)));

  RETURN v_dispatch;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_reverse_stock_dispatch(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_reverse_stock_dispatch(UUID, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_reverse_vendor_return(
  p_business_id UUID,
  p_vendor_return_id UUID,
  p_reason TEXT
)
RETURNS public.vendor_returns
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ret public.vendor_returns;
  v_orig_mov public.inventory_movements;
  v_on_hand NUMERIC(22, 4);
BEGIN
  IF NOT public.auth_has_permission(p_business_id, 'purchases.write') THEN
    RAISE EXCEPTION 'Permission denied: purchases.write required.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'returns_warehouse') THEN
    RAISE EXCEPTION 'Returns & Warehouse module is disabled.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Reversal reason is required.';
  END IF;

  SELECT * INTO v_ret FROM public.vendor_returns WHERE id = p_vendor_return_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vendor return not found.'; END IF;
  IF v_ret.status = 'reversed' THEN RAISE EXCEPTION 'Vendor return is already reversed.'; END IF;

  IF v_ret.decision = 'refused' AND v_ret.inventory_movement_id IS NOT NULL THEN
    SELECT * INTO v_orig_mov FROM public.inventory_movements WHERE id = v_ret.inventory_movement_id FOR UPDATE;
    IF FOUND AND v_orig_mov.status = 'posted' THEN
      SELECT COALESCE(SUM(quantity_delta), 0) INTO v_on_hand
      FROM public.inventory_movements
      WHERE business_id = p_business_id AND warehouse_id = v_orig_mov.warehouse_id AND product_id = v_orig_mov.product_id;
      IF v_on_hand - v_orig_mov.quantity_delta < 0 THEN
        RAISE EXCEPTION 'Cannot reverse refused vendor return: returned goods have already been moved or dispatched (available %).', v_on_hand;
      END IF;
      UPDATE public.inventory_movements SET status = 'reversed' WHERE id = v_orig_mov.id;
      INSERT INTO public.inventory_movements (
        business_id, warehouse_id, product_id, movement_date, movement_type,
        quantity_delta, unit_cost_base, total_cost_base, source_type, source_id, reversed_movement_id, notes, created_by
      ) VALUES (
        p_business_id, v_orig_mov.warehouse_id, v_orig_mov.product_id, CURRENT_DATE, 'reversal',
        -v_orig_mov.quantity_delta, v_orig_mov.unit_cost_base, -v_orig_mov.total_cost_base,
        'vendor_return', v_ret.id, v_orig_mov.id,
        'Vendor return reversal ' || v_ret.document_number || ': ' || pg_catalog.btrim(p_reason), auth.uid()
      );
    END IF;
  END IF;

  UPDATE public.vendor_returns
  SET status = 'reversed', reversed_at = now(), reverse_reason = pg_catalog.btrim(p_reason)
  WHERE id = v_ret.id RETURNING * INTO v_ret;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (p_business_id, auth.uid(), 'reverse_vendor_return', 'vendor_returns', v_ret.id,
    pg_catalog.jsonb_build_object('document_number', v_ret.document_number, 'decision', v_ret.decision, 'reason', pg_catalog.btrim(p_reason)));

  RETURN v_ret;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_reverse_vendor_return(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_reverse_vendor_return(UUID, UUID, TEXT) TO authenticated;

