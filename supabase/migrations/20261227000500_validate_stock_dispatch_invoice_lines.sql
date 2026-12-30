-- OpenBiz Manager — validate stock dispatch lines and serialize stock consumption.
--
-- The original dispatch RPC checked warehouse stock but did not prove that the
-- supplied invoice_item_id belonged to the selected invoice or that its product
-- matched the supplied product_id. It also allowed dispatch quantities to exceed
-- the issued invoice line quantity. This forward-only replacement closes those
-- gaps and serializes dispatches per invoice and warehouse/product stock key.
--
-- No existing business rows are changed.

CREATE OR REPLACE FUNCTION public.rpc_create_stock_dispatch(
  p_business_id UUID,
  p_invoice_id UUID,
  p_warehouse_id UUID,
  p_dispatch_date DATE,
  p_items JSONB,
  p_notes TEXT DEFAULT NULL,
  p_client_request_id TEXT DEFAULT NULL
)
RETURNS public.stock_dispatches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.stock_dispatches;
  v_dispatch public.stock_dispatches;
  v_inv public.invoices;
  v_doc_number TEXT;
  v_item JSONB;
  v_inv_item_id UUID;
  v_product_id UUID;
  v_invoice_product_id UUID;
  v_item_type TEXT;
  v_invoice_qty NUMERIC(22, 4);
  v_already_dispatched NUMERIC(22, 4);
  v_qty NUMERIC(22, 4);
  v_on_hand NUMERIC(22, 4);
  v_avg_cost NUMERIC(22, 4);
  v_line_cogs NUMERIC(22, 4);
  v_total_cogs NUMERIC(22, 4) := 0;
  v_move_id UUID;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to create stock dispatches.';
  END IF;

  IF p_client_request_id IS NOT NULL AND pg_catalog.char_length(pg_catalog.btrim(p_client_request_id)) > 0 THEN
    SELECT * INTO v_existing
    FROM public.stock_dispatches
    WHERE business_id = p_business_id
      AND client_request_id = pg_catalog.btrim(p_client_request_id);
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  -- Serialize dispatches for the same invoice so two requests cannot both
  -- consume the same invoice-line quantity concurrently.
  SELECT * INTO v_inv
  FROM public.invoices
  WHERE business_id = p_business_id
    AND id = p_invoice_id
    AND status = 'issued'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Issued invoice not found in this business.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses
    WHERE business_id = p_business_id
      AND id = p_warehouse_id
      AND is_active
  ) THEN
    RAISE EXCEPTION 'Active warehouse not found in this business.';
  END IF;

  IF pg_catalog.jsonb_typeof(p_items) <> 'array'
    OR pg_catalog.jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one dispatch line item is required.';
  END IF;

  v_doc_number := public.next_document_number(p_business_id, 'stock_dispatch');

  INSERT INTO public.stock_dispatches (
    business_id, document_number, invoice_id, warehouse_id, dispatch_date,
    total_cogs_base, notes, client_request_id, status, created_by
  ) VALUES (
    p_business_id, v_doc_number, p_invoice_id, p_warehouse_id,
    COALESCE(p_dispatch_date, CURRENT_DATE), 0,
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_client_request_id, '')), ''),
    'posted', auth.uid()
  ) RETURNING * INTO v_dispatch;

  FOR v_item IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(p_items) AS items(item)
    ORDER BY item ->> 'product_id', item ->> 'invoice_item_id'
  LOOP
    v_inv_item_id := (v_item ->> 'invoice_item_id')::UUID;
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := (v_item ->> 'quantity')::NUMERIC(22, 4);

    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Dispatch quantity must be greater than zero.';
    END IF;
    IF v_inv_item_id IS NULL OR v_product_id IS NULL THEN
      RAISE EXCEPTION 'Each dispatch line must identify an invoice item and product.';
    END IF;

    -- Only a physical product line on this exact invoice may be dispatched.
    SELECT ii.product_id, ii.item_type, ii.quantity
    INTO v_invoice_product_id, v_item_type, v_invoice_qty
    FROM public.invoice_items ii
    WHERE ii.business_id = p_business_id
      AND ii.invoice_id = p_invoice_id
      AND ii.id = v_inv_item_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice item does not belong to the selected invoice.';
    END IF;
    IF v_item_type <> 'product' OR v_invoice_product_id IS NULL THEN
      RAISE EXCEPTION 'Only physical product invoice lines can be dispatched from inventory.';
    END IF;
    IF v_invoice_product_id <> v_product_id THEN
      RAISE EXCEPTION 'Dispatch product does not match the selected invoice item.';
    END IF;

    SELECT COALESCE(SUM(sdi.quantity), 0)
    INTO v_already_dispatched
    FROM public.stock_dispatch_items sdi
    JOIN public.stock_dispatches sd
      ON sd.business_id = sdi.business_id
     AND sd.id = sdi.dispatch_id
    WHERE sdi.business_id = p_business_id
      AND sdi.invoice_item_id = v_inv_item_id
      AND sd.status = 'posted';

    IF v_already_dispatched + v_qty > v_invoice_qty THEN
      RAISE EXCEPTION 'Dispatch quantity exceeds the remaining invoiced quantity (% remaining).',
        GREATEST(0, v_invoice_qty - v_already_dispatched);
    END IF;

    -- Serialize consumption of the same warehouse/product stock across
    -- different invoices as well as repeated lines in this dispatch.
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext(p_business_id::TEXT || ':' || p_warehouse_id::TEXT || ':' || v_product_id::TEXT)::BIGINT
    );

    SELECT COALESCE(sb.quantity_on_hand, 0), COALESCE(sb.avg_unit_cost, 0)
    INTO v_on_hand, v_avg_cost
    FROM public.v_warehouse_stock_balances sb
    WHERE sb.business_id = p_business_id
      AND sb.warehouse_id = p_warehouse_id
      AND sb.product_id = v_product_id;

    IF COALESCE(v_on_hand, 0) < v_qty THEN
      RAISE EXCEPTION 'Insufficient stock on hand (% available, % requested).',
        COALESCE(v_on_hand, 0), v_qty;
    END IF;

    v_line_cogs := pg_catalog.round(v_qty * COALESCE(v_avg_cost, 0), 4);
    v_total_cogs := v_total_cogs + v_line_cogs;

    INSERT INTO public.inventory_movements (
      business_id, warehouse_id, product_id, movement_type, quantity, unit_cost,
      movement_date, source_type, source_id, reason, status, created_by
    ) VALUES (
      p_business_id, p_warehouse_id, v_product_id, 'issue', v_qty,
      COALESCE(v_avg_cost, 0), COALESCE(p_dispatch_date, CURRENT_DATE),
      'stock_dispatch', v_dispatch.id,
      'Stock dispatch ' || v_doc_number || ' for invoice ' || v_inv.document_number,
      'posted', auth.uid()
    ) RETURNING id INTO v_move_id;

    INSERT INTO public.stock_dispatch_items (
      business_id, dispatch_id, invoice_item_id, product_id,
      quantity, unit_cost, cogs_total, inventory_movement_id
    ) VALUES (
      p_business_id, v_dispatch.id, v_inv_item_id, v_product_id,
      v_qty, COALESCE(v_avg_cost, 0), v_line_cogs, v_move_id
    );
  END LOOP;

  UPDATE public.stock_dispatches
  SET total_cogs_base = v_total_cogs,
      updated_at = pg_catalog.now()
  WHERE id = v_dispatch.id
  RETURNING * INTO v_dispatch;

  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, after_json
  ) VALUES (
    p_business_id, auth.uid(), 'create_stock_dispatch',
    'stock_dispatches', v_dispatch.id,
    pg_catalog.jsonb_build_object(
      'document_number', v_doc_number,
      'invoice_id', p_invoice_id,
      'total_cogs_base', v_total_cogs
    )
  );

  RETURN v_dispatch;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_stock_dispatch(UUID, UUID, UUID, DATE, JSONB, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_create_stock_dispatch(UUID, UUID, UUID, DATE, JSONB, TEXT, TEXT) TO authenticated;
