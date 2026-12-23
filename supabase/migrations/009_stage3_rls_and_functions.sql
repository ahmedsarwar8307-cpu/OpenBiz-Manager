-- OpenBiz Manager — Stage 3 Migration 009
-- Immutability triggers for financial ledgers & purchase bills, atomic row-locked RPCs
-- for customer payments, allocations, refunds/reversals, credit notes, vendor purchase bills,
-- vendor payments/refunds, general expenses, and forced RLS across all 13 Stage 3 tables.

-- 1. Immutability trigger for locked purchase_bills & purchase_bill_items
CREATE OR REPLACE FUNCTION public.prevent_locked_purchase_bill_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_internal TEXT;
BEGIN
  v_internal := pg_catalog.current_setting('openbiz.internal_doc_transition', TRUE);

  IF TG_OP = 'DELETE' THEN
    IF OLD.locked_at IS NOT NULL THEN
      RAISE EXCEPTION 'Issued/locked purchase_bills cannot be deleted. Cancel with an audit reason instead.';
    END IF;
    RETURN OLD;
  END IF;

  IF v_internal = 'true' THEN
    RETURN NEW;
  END IF;

  IF OLD.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Issued/locked purchase_bills financial fields and snapshots are immutable.';
  END IF;

  IF NEW.status <> 'draft' OR NEW.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Use rpc_issue_purchase_bill to issue purchase bills.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_purchase_bills_immutable ON public.purchase_bills;
CREATE TRIGGER trg_purchase_bills_immutable
  BEFORE UPDATE OR DELETE ON public.purchase_bills
  FOR EACH ROW EXECUTE FUNCTION public.prevent_locked_purchase_bill_mutation();

CREATE OR REPLACE FUNCTION public.prevent_locked_purchase_bill_item_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_locked TIMESTAMPTZ;
  v_bill_id UUID;
BEGIN
  v_bill_id := COALESCE(NEW.purchase_bill_id, OLD.purchase_bill_id);
  SELECT pb.locked_at INTO v_locked FROM public.purchase_bills pb WHERE pb.id = v_bill_id;

  IF v_locked IS NOT NULL AND pg_catalog.current_setting('openbiz.internal_doc_transition', TRUE) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Line items of an issued/locked purchase bill are immutable.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_purchase_bill_items_immutable ON public.purchase_bill_items;
CREATE TRIGGER trg_purchase_bill_items_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_bill_items
  FOR EACH ROW EXECUTE FUNCTION public.prevent_locked_purchase_bill_item_mutation();

-- 2. Immutability trigger for completed financial transactions (payments, allocations, refunds, credit notes, expenses)
-- Blocks direct deletion or silent editing; only audited RPC transitions may set status to reversed/voided.
CREATE OR REPLACE FUNCTION public.prevent_financial_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Financial ledger table % is immutable and records cannot be deleted. Use a refund, reversal, or void RPC instead.', TG_TABLE_NAME;
  END IF;

  IF pg_catalog.current_setting('openbiz.internal_fin_transition', TRUE) = 'true' THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Financial ledger table % cannot be edited directly. Use audited reversal/void RPCs instead.', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_payments_immutable ON public.payments;
CREATE TRIGGER trg_payments_immutable
  BEFORE UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_payment_allocations_immutable ON public.payment_allocations;
CREATE TRIGGER trg_payment_allocations_immutable
  BEFORE UPDATE OR DELETE ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_payment_refunds_immutable ON public.payment_refunds;
CREATE TRIGGER trg_payment_refunds_immutable
  BEFORE UPDATE OR DELETE ON public.payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_refund_allocations_immutable ON public.refund_allocations;
CREATE TRIGGER trg_refund_allocations_immutable
  BEFORE UPDATE OR DELETE ON public.refund_allocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_credit_notes_immutable ON public.credit_notes;
CREATE TRIGGER trg_credit_notes_immutable
  BEFORE UPDATE OR DELETE ON public.credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_vendor_payments_immutable ON public.vendor_payments;
CREATE TRIGGER trg_vendor_payments_immutable
  BEFORE UPDATE OR DELETE ON public.vendor_payments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_vendor_payment_allocations_immutable ON public.vendor_payment_allocations;
CREATE TRIGGER trg_vendor_payment_allocations_immutable
  BEFORE UPDATE OR DELETE ON public.vendor_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_vendor_payment_refunds_immutable ON public.vendor_payment_refunds;
CREATE TRIGGER trg_vendor_payment_refunds_immutable
  BEFORE UPDATE OR DELETE ON public.vendor_payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_vendor_refund_allocations_immutable ON public.vendor_refund_allocations;
CREATE TRIGGER trg_vendor_refund_allocations_immutable
  BEFORE UPDATE OR DELETE ON public.vendor_refund_allocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

DROP TRIGGER IF EXISTS trg_expenses_immutable ON public.expenses;
CREATE TRIGGER trg_expenses_immutable
  BEFORE UPDATE OR DELETE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_ledger_mutation();

-- 3. Strengthen rpc_cancel_invoice to prevent cancelling invoices with active net payments or credit notes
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

  IF v_net_paid > 0 OR v_credit_applied > 0 THEN
    RAISE EXCEPTION 'Cannot cancel an invoice with active net payments or applied credit notes. Refund/reverse payments or void credit notes first.';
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

-- 4. Atomic Customer Payment + Multi-Invoice Allocation RPC
CREATE OR REPLACE FUNCTION public.rpc_record_customer_payment(
  p_business_id UUID,
  p_party_id UUID,
  p_payment_date DATE,
  p_transaction_currency CHAR(3),
  p_exchange_rate NUMERIC,
  p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'bank_transfer',
  p_reference_no TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_allocations JSONB DEFAULT '[]'::jsonb
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_rounded_amt NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_doc_no TEXT;
  v_payment public.payments;
  v_alloc RECORD;
  v_inv public.invoices;
  v_balance NUMERIC(22, 4);
  v_alloc_amt NUMERIC(22, 4);
  v_total_alloc NUMERIC(22, 4) := 0;
  v_dup_count INT;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant', 'manager']) THEN
    RAISE EXCEPTION 'Unauthorized to record customer payments.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'payments') THEN
    RAISE EXCEPTION 'Payments module is disabled for this business.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.parties p
    JOIN public.party_roles pr ON pr.party_id = p.id AND pr.business_id = p.business_id
    WHERE p.id = p_party_id AND p.business_id = p_business_id AND p.deleted_at IS NULL AND pr.role = 'customer'
  ) THEN
    RAISE EXCEPTION 'Customer party not found or lacks customer role.';
  END IF;

  IF p_exchange_rate IS NULL OR p_exchange_rate <= 0 THEN
    RAISE EXCEPTION 'Exchange rate must be greater than zero.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = p_transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;

  v_rounded_amt := public.round_currency(p_amount, v_tx_decimals, v_set.rounding_mode);
  IF v_rounded_amt <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.';
  END IF;
  v_base_amt := public.round_currency(v_rounded_amt * p_exchange_rate, v_base_decimals, v_set.rounding_mode);

  -- Reject duplicate invoice IDs in input allocation list
  SELECT COUNT(*) INTO v_dup_count
  FROM (
    SELECT (elem->>'invoiceId')::UUID AS inv_id
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb)) elem
    GROUP BY (elem->>'invoiceId')::UUID
    HAVING COUNT(*) > 1
  ) dups;
  IF v_dup_count > 0 THEN
    RAISE EXCEPTION 'Duplicate invoice allocations in a single payment are not allowed.';
  END IF;

  v_doc_no := public.next_document_number(p_business_id, 'payment');

  INSERT INTO public.payments (
    business_id, document_number, party_id, payment_date,
    transaction_currency, base_currency, exchange_rate,
    amount, base_amount, payment_method, reference_no, notes, status, created_by
  ) VALUES (
    p_business_id, v_doc_no, p_party_id, COALESCE(p_payment_date, CURRENT_DATE),
    p_transaction_currency, v_biz.default_currency, p_exchange_rate,
    v_rounded_amt, v_base_amt, COALESCE(p_payment_method, 'bank_transfer'),
    NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''),
    'recorded', auth.uid()
  )
  RETURNING * INTO v_payment;

  -- Lock target invoices in deterministic UUID order to prevent deadlocks and over-allocation
  FOR v_alloc IN
    SELECT
      (elem->>'invoiceId')::UUID AS invoice_id,
      public.round_currency((elem->>'allocatedAmount')::NUMERIC, v_tx_decimals, v_set.rounding_mode) AS alloc_amount
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb)) elem
    ORDER BY (elem->>'invoiceId')::UUID ASC
  LOOP
    v_alloc_amt := v_alloc.alloc_amount;
    IF v_alloc_amt IS NULL OR v_alloc_amt <= 0 THEN
      RAISE EXCEPTION 'Each allocation amount must be greater than zero.';
    END IF;

    SELECT * INTO v_inv
    FROM public.invoices i
    WHERE i.id = v_alloc.invoice_id AND i.business_id = p_business_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target invoice not found in active business.';
    END IF;
    IF v_inv.party_id <> p_party_id THEN
      RAISE EXCEPTION 'Invoice % belongs to a different customer.', v_inv.document_number;
    END IF;
    IF v_inv.status <> 'issued' THEN
      RAISE EXCEPTION 'Payments can only be allocated to issued invoices.';
    END IF;
    IF v_inv.transaction_currency <> p_transaction_currency THEN
      RAISE EXCEPTION 'Invoice currency (%) must match payment currency (%).', v_inv.transaction_currency, p_transaction_currency;
    END IF;

    SELECT (
      v_inv.grand_total
      - (
        COALESCE((SELECT SUM(pa.allocated_amount) FROM public.payment_allocations pa WHERE pa.business_id = p_business_id AND pa.invoice_id = v_inv.id), 0)
        - COALESCE((
          SELECT SUM(ra.refunded_amount)
          FROM public.refund_allocations ra
          JOIN public.payment_refunds pr ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
          WHERE ra.business_id = p_business_id AND ra.invoice_id = v_inv.id AND pr.status = 'recorded'
        ), 0)
      )
      - COALESCE((SELECT SUM(cn.total_amount) FROM public.credit_notes cn WHERE cn.business_id = p_business_id AND cn.invoice_id = v_inv.id AND cn.status = 'issued'), 0)
    )::NUMERIC(22, 4) INTO v_balance;

    IF v_alloc_amt > v_balance THEN
      RAISE EXCEPTION 'Allocation (%) exceeds remaining balance due (%) on invoice %.', v_alloc_amt, v_balance, v_inv.document_number;
    END IF;

    v_total_alloc := v_total_alloc + v_alloc_amt;
    IF v_total_alloc > v_rounded_amt THEN
      RAISE EXCEPTION 'Total allocations (%) cannot exceed payment amount (%).', v_total_alloc, v_rounded_amt;
    END IF;

    INSERT INTO public.payment_allocations (business_id, payment_id, invoice_id, allocated_amount)
    VALUES (p_business_id, v_payment.id, v_inv.id, v_alloc_amt);
  END LOOP;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id,
    auth.uid(),
    'record_customer_payment',
    'payments',
    v_payment.id,
    pg_catalog.jsonb_build_object(
      'document_number', v_doc_no,
      'amount', v_rounded_amt,
      'allocated_total', v_total_alloc,
      'currency', p_transaction_currency
    )
  );

  RETURN v_payment;
END;
$$;

-- 5. Allocate Remaining Unallocated Customer Payment Credit
CREATE OR REPLACE FUNCTION public.rpc_allocate_customer_payment(
  p_business_id UUID,
  p_payment_id UUID,
  p_allocations JSONB
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pay public.payments;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_already_allocated NUMERIC(22, 4);
  v_unallocated_refunded NUMERIC(22, 4);
  v_available_unalloc NUMERIC(22, 4);
  v_alloc RECORD;
  v_inv public.invoices;
  v_balance NUMERIC(22, 4);
  v_alloc_amt NUMERIC(22, 4);
  v_new_total NUMERIC(22, 4) := 0;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant', 'manager']) THEN
    RAISE EXCEPTION 'Unauthorized to allocate customer payments.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'payments') THEN
    RAISE EXCEPTION 'Payments module is disabled.';
  END IF;

  SELECT * INTO v_pay
  FROM public.payments p
  WHERE p.id = p_payment_id AND p.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer payment not found.';
  END IF;
  IF v_pay.status <> 'recorded' THEN
    RAISE EXCEPTION 'Cannot allocate a reversed payment.';
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_pay.transaction_currency;

  SELECT COALESCE(SUM(pa.allocated_amount), 0) INTO v_already_allocated
  FROM public.payment_allocations pa
  WHERE pa.business_id = p_business_id AND pa.payment_id = v_pay.id;

  SELECT COALESCE(SUM(pr.unallocated_refund_amount), 0) INTO v_unallocated_refunded
  FROM public.payment_refunds pr
  WHERE pr.business_id = p_business_id AND pr.original_payment_id = v_pay.id AND pr.status = 'recorded';

  v_available_unalloc := v_pay.amount - v_already_allocated - v_unallocated_refunded;

  FOR v_alloc IN
    SELECT
      (elem->>'invoiceId')::UUID AS invoice_id,
      public.round_currency((elem->>'allocatedAmount')::NUMERIC, v_tx_decimals, v_set.rounding_mode) AS alloc_amount
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb)) elem
    ORDER BY (elem->>'invoiceId')::UUID ASC
  LOOP
    v_alloc_amt := v_alloc.alloc_amount;
    IF v_alloc_amt IS NULL OR v_alloc_amt <= 0 THEN
      RAISE EXCEPTION 'Allocation amount must be greater than zero.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.payment_allocations pa
      WHERE pa.business_id = p_business_id AND pa.payment_id = v_pay.id AND pa.invoice_id = v_alloc.invoice_id
    ) THEN
      RAISE EXCEPTION 'This payment already has an allocation on the selected invoice.';
    END IF;

    SELECT * INTO v_inv
    FROM public.invoices i
    WHERE i.id = v_alloc.invoice_id AND i.business_id = p_business_id
    FOR UPDATE;
    IF NOT FOUND OR v_inv.party_id <> v_pay.party_id OR v_inv.status <> 'issued' OR v_inv.transaction_currency <> v_pay.transaction_currency THEN
      RAISE EXCEPTION 'Invalid target invoice for payment allocation.';
    END IF;

    SELECT (
      v_inv.grand_total
      - (
        COALESCE((SELECT SUM(pa.allocated_amount) FROM public.payment_allocations pa WHERE pa.business_id = p_business_id AND pa.invoice_id = v_inv.id), 0)
        - COALESCE((
          SELECT SUM(ra.refunded_amount)
          FROM public.refund_allocations ra
          JOIN public.payment_refunds pr ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
          WHERE ra.business_id = p_business_id AND ra.invoice_id = v_inv.id AND pr.status = 'recorded'
        ), 0)
      )
      - COALESCE((SELECT SUM(cn.total_amount) FROM public.credit_notes cn WHERE cn.business_id = p_business_id AND cn.invoice_id = v_inv.id AND cn.status = 'issued'), 0)
    )::NUMERIC(22, 4) INTO v_balance;

    IF v_alloc_amt > v_balance THEN
      RAISE EXCEPTION 'Allocation exceeds invoice remaining balance due.';
    END IF;

    v_new_total := v_new_total + v_alloc_amt;
    IF v_new_total > v_available_unalloc THEN
      RAISE EXCEPTION 'Allocations exceed remaining unallocated credit on payment %.', v_pay.document_number;
    END IF;

    INSERT INTO public.payment_allocations (business_id, payment_id, invoice_id, allocated_amount)
    VALUES (p_business_id, v_pay.id, v_inv.id, v_alloc_amt);
  END LOOP;

  IF v_new_total <= 0 THEN
    RAISE EXCEPTION 'At least one positive invoice allocation is required.';
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'allocate_customer_payment', 'payments', v_pay.id,
    pg_catalog.jsonb_build_object('document_number', v_pay.document_number, 'newly_allocated', v_new_total)
  );

  RETURN v_pay;
END;
$$;

-- 6. Explicit Customer Payment Refund / Reversal RPC (with allocation-level linking & unallocated safety)
CREATE OR REPLACE FUNCTION public.rpc_record_payment_refund(
  p_business_id UUID,
  p_payment_id UUID,
  p_refund_type TEXT,
  p_refund_date DATE,
  p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'bank_transfer',
  p_reference_no TEXT DEFAULT NULL,
  p_reason TEXT DEFAULT '',
  p_refund_allocations JSONB DEFAULT '[]'::jsonb
)
RETURNS public.payment_refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pay public.payments;
  v_biz public.businesses;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_refund_amt NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_prev_refunds NUMERIC(22, 4);
  v_total_allocated_on_pay NUMERIC(22, 4);
  v_prev_unalloc_refunds NUMERIC(22, 4);
  v_available_unalloc NUMERIC(22, 4);
  v_sum_alloc_refund NUMERIC(22, 4) := 0;
  v_unalloc_refund NUMERIC(22, 4);
  v_refund_no TEXT;
  v_refund public.payment_refunds;
  v_ra RECORD;
  v_orig_alloc public.payment_allocations;
  v_prev_alloc_refunded NUMERIC(22, 4);
  v_ra_amt NUMERIC(22, 4);
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Only owners, admins, or accountants can record payment refunds or reversals.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'payments') THEN
    RAISE EXCEPTION 'Payments module is disabled.';
  END IF;
  IF p_refund_type NOT IN ('refund', 'reversal') THEN
    RAISE EXCEPTION 'Invalid refund type. Must be refund or reversal.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Refund or reversal reason is required.';
  END IF;

  SELECT * INTO v_pay
  FROM public.payments p
  WHERE p.id = p_payment_id AND p.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original customer payment not found.';
  END IF;
  IF v_pay.status = 'reversed' THEN
    RAISE EXCEPTION 'Payment % has already been fully reversed.', v_pay.document_number;
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_pay.transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;

  v_refund_amt := public.round_currency(p_amount, v_tx_decimals, v_set.rounding_mode);
  IF v_refund_amt <= 0 THEN
    RAISE EXCEPTION 'Refund amount must be greater than zero.';
  END IF;
  v_base_amt := public.round_currency(v_refund_amt * v_pay.exchange_rate, v_base_decimals, v_set.rounding_mode);

  SELECT COALESCE(SUM(pr.amount), 0) INTO v_prev_refunds
  FROM public.payment_refunds pr
  WHERE pr.business_id = p_business_id AND pr.original_payment_id = v_pay.id AND pr.status = 'recorded';

  IF v_prev_refunds + v_refund_amt > v_pay.amount THEN
    RAISE EXCEPTION 'Over-refund rejected: total refunds (%) would exceed original payment amount (%).', v_prev_refunds + v_refund_amt, v_pay.amount;
  END IF;

  SELECT COALESCE(SUM(pa.allocated_amount), 0) INTO v_total_allocated_on_pay
  FROM public.payment_allocations pa
  WHERE pa.business_id = p_business_id AND pa.payment_id = v_pay.id;

  SELECT COALESCE(SUM(pr.unallocated_refund_amount), 0) INTO v_prev_unalloc_refunds
  FROM public.payment_refunds pr
  WHERE pr.business_id = p_business_id AND pr.original_payment_id = v_pay.id AND pr.status = 'recorded';

  v_available_unalloc := v_pay.amount - v_total_allocated_on_pay - v_prev_unalloc_refunds;

  SELECT COALESCE(SUM(public.round_currency((elem->>'refundedAmount')::NUMERIC, v_tx_decimals, v_set.rounding_mode)), 0)
  INTO v_sum_alloc_refund
  FROM pg_catalog.jsonb_array_elements(COALESCE(p_refund_allocations, '[]'::jsonb)) elem;

  IF v_sum_alloc_refund > v_refund_amt THEN
    RAISE EXCEPTION 'Allocated refund breakdown (%) exceeds total refund amount (%).', v_sum_alloc_refund, v_refund_amt;
  END IF;

  v_unalloc_refund := v_refund_amt - v_sum_alloc_refund;
  IF v_unalloc_refund > v_available_unalloc THEN
    RAISE EXCEPTION 'Unallocated refund portion (%) exceeds remaining unallocated payment amount (%). Link invoice allocations to reverse applied funds.', v_unalloc_refund, v_available_unalloc;
  END IF;

  v_refund_no := 'RFD-' || v_pay.document_number || '-' || pg_catalog.lpad(
    ((SELECT COUNT(*) FROM public.payment_refunds pr WHERE pr.business_id = p_business_id AND pr.original_payment_id = v_pay.id) + 1)::TEXT,
    2, '0'
  );

  INSERT INTO public.payment_refunds (
    business_id, refund_number, original_payment_id, refund_type, refund_date,
    amount, base_amount, unallocated_refund_amount, payment_method, reference_no, reason, status, created_by
  ) VALUES (
    p_business_id, v_refund_no, v_pay.id, p_refund_type, COALESCE(p_refund_date, CURRENT_DATE),
    v_refund_amt, v_base_amt, v_unalloc_refund, COALESCE(p_payment_method, v_pay.payment_method),
    NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''), pg_catalog.btrim(p_reason), 'recorded', auth.uid()
  )
  RETURNING * INTO v_refund;

  FOR v_ra IN
    SELECT
      (elem->>'originalAllocationId')::UUID AS orig_alloc_id,
      public.round_currency((elem->>'refundedAmount')::NUMERIC, v_tx_decimals, v_set.rounding_mode) AS ref_amt
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_refund_allocations, '[]'::jsonb)) elem
    ORDER BY (elem->>'originalAllocationId')::UUID ASC
  LOOP
    v_ra_amt := v_ra.ref_amt;
    IF v_ra_amt IS NULL OR v_ra_amt <= 0 THEN
      RAISE EXCEPTION 'Each refund allocation amount must be greater than zero.';
    END IF;

    SELECT * INTO v_orig_alloc
    FROM public.payment_allocations pa
    WHERE pa.id = v_ra.orig_alloc_id AND pa.business_id = p_business_id AND pa.payment_id = v_pay.id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Original payment allocation not found on this payment.';
    END IF;

    SELECT COALESCE(SUM(ra.refunded_amount), 0) INTO v_prev_alloc_refunded
    FROM public.refund_allocations ra
    JOIN public.payment_refunds pr ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
    WHERE ra.business_id = p_business_id AND ra.original_payment_allocation_id = v_orig_alloc.id AND pr.status = 'recorded';

    IF v_prev_alloc_refunded + v_ra_amt > v_orig_alloc.allocated_amount THEN
      RAISE EXCEPTION 'Over-refund rejected: allocation refund exceeds originally allocated invoice amount.';
    END IF;

    INSERT INTO public.refund_allocations (
      business_id, payment_refund_id, original_payment_allocation_id, invoice_id, refunded_amount
    ) VALUES (
      p_business_id, v_refund.id, v_orig_alloc.id, v_orig_alloc.invoice_id, v_ra_amt
    );
  END LOOP;

  IF p_refund_type = 'reversal' AND (v_prev_refunds + v_refund_amt) = v_pay.amount THEN
    PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'true', TRUE);
    UPDATE public.payments SET status = 'reversed' WHERE id = v_pay.id;
    PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'false', TRUE);
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'record_payment_refund', 'payment_refunds', v_refund.id,
    pg_catalog.jsonb_build_object(
      'refund_number', v_refund_no,
      'original_payment_id', v_pay.id,
      'refund_type', p_refund_type,
      'amount', v_refund_amt,
      'unallocated_refund_amount', v_unalloc_refund,
      'reason', pg_catalog.btrim(p_reason)
    )
  );

  RETURN v_refund;
END;
$$;

-- 7. Void Customer Payment Refund (controlled correction)
CREATE OR REPLACE FUNCTION public.rpc_void_payment_refund(
  p_business_id UUID,
  p_refund_id UUID,
  p_reason TEXT
)
RETURNS public.payment_refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ref public.payment_refunds;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to void payment refunds.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;

  SELECT * INTO v_ref
  FROM public.payment_refunds pr
  WHERE pr.id = p_refund_id AND pr.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment refund not found.';
  END IF;
  IF v_ref.status <> 'recorded' THEN
    RAISE EXCEPTION 'Only recorded refunds can be voided.';
  END IF;

  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'true', TRUE);
  UPDATE public.payment_refunds
  SET status = 'voided', voided_at = pg_catalog.now(), void_reason = pg_catalog.btrim(p_reason)
  WHERE id = v_ref.id
  RETURNING * INTO v_ref;

  UPDATE public.payments
  SET status = 'recorded'
  WHERE id = v_ref.original_payment_id AND status = 'reversed';
  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'false', TRUE);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'void_payment_refund', 'payment_refunds', v_ref.id,
    pg_catalog.jsonb_build_object('refund_number', v_ref.refund_number, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_ref;
END;
$$;

-- 8. Issue & Void Customer Credit Notes
CREATE OR REPLACE FUNCTION public.rpc_issue_credit_note(
  p_business_id UUID,
  p_party_id UUID,
  p_invoice_id UUID,
  p_issue_date DATE,
  p_transaction_currency CHAR(3),
  p_exchange_rate NUMERIC,
  p_total_amount NUMERIC,
  p_reason TEXT
)
RETURNS public.credit_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_amt NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_inv public.invoices;
  v_balance NUMERIC(22, 4);
  v_doc_no TEXT;
  v_cn public.credit_notes;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Only owners, admins, or accountants can issue credit notes.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'payments') THEN
    RAISE EXCEPTION 'Payments module is disabled.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Credit note reason is required.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.parties p
    JOIN public.party_roles pr ON pr.party_id = p.id AND pr.business_id = p.business_id
    WHERE p.id = p_party_id AND p.business_id = p_business_id AND p.deleted_at IS NULL AND pr.role = 'customer'
  ) THEN
    RAISE EXCEPTION 'Customer party not found or lacks customer role.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = p_transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;

  v_amt := public.round_currency(p_total_amount, v_tx_decimals, v_set.rounding_mode);
  IF v_amt <= 0 THEN
    RAISE EXCEPTION 'Credit note amount must be greater than zero.';
  END IF;
  v_base_amt := public.round_currency(v_amt * p_exchange_rate, v_base_decimals, v_set.rounding_mode);

  IF p_invoice_id IS NOT NULL THEN
    SELECT * INTO v_inv
    FROM public.invoices i
    WHERE i.id = p_invoice_id AND i.business_id = p_business_id
    FOR UPDATE;
    IF NOT FOUND OR v_inv.party_id <> p_party_id OR v_inv.status <> 'issued' OR v_inv.transaction_currency <> p_transaction_currency THEN
      RAISE EXCEPTION 'Linked invoice must be an issued invoice for the same customer and currency.';
    END IF;

    SELECT (
      v_inv.grand_total
      - (
        COALESCE((SELECT SUM(pa.allocated_amount) FROM public.payment_allocations pa WHERE pa.business_id = p_business_id AND pa.invoice_id = v_inv.id), 0)
        - COALESCE((
          SELECT SUM(ra.refunded_amount)
          FROM public.refund_allocations ra
          JOIN public.payment_refunds pr ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
          WHERE ra.business_id = p_business_id AND ra.invoice_id = v_inv.id AND pr.status = 'recorded'
        ), 0)
      )
      - COALESCE((SELECT SUM(cn.total_amount) FROM public.credit_notes cn WHERE cn.business_id = p_business_id AND cn.invoice_id = v_inv.id AND cn.status = 'issued'), 0)
    )::NUMERIC(22, 4) INTO v_balance;

    IF v_amt > v_balance THEN
      RAISE EXCEPTION 'Credit note amount (%) exceeds invoice remaining balance due (%).', v_amt, v_balance;
    END IF;
  END IF;

  v_doc_no := public.next_document_number(p_business_id, 'credit_note');

  INSERT INTO public.credit_notes (
    business_id, document_number, status, party_id, invoice_id, issue_date,
    transaction_currency, base_currency, exchange_rate, total_amount, base_total_amount, reason, created_by
  ) VALUES (
    p_business_id, v_doc_no, 'issued', p_party_id, p_invoice_id, COALESCE(p_issue_date, CURRENT_DATE),
    p_transaction_currency, v_biz.default_currency, p_exchange_rate, v_amt, v_base_amt, pg_catalog.btrim(p_reason), auth.uid()
  )
  RETURNING * INTO v_cn;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'issue_credit_note', 'credit_notes', v_cn.id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'amount', v_amt, 'invoice_id', p_invoice_id)
  );

  RETURN v_cn;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_void_credit_note(
  p_business_id UUID,
  p_credit_note_id UUID,
  p_reason TEXT
)
RETURNS public.credit_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cn public.credit_notes;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to void credit notes.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;

  SELECT * INTO v_cn
  FROM public.credit_notes cn
  WHERE cn.id = p_credit_note_id AND cn.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit note not found.';
  END IF;
  IF v_cn.status <> 'issued' THEN
    RAISE EXCEPTION 'Only issued credit notes can be voided.';
  END IF;

  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'true', TRUE);
  UPDATE public.credit_notes
  SET status = 'voided', voided_at = pg_catalog.now(), void_reason = pg_catalog.btrim(p_reason)
  WHERE id = v_cn.id
  RETURNING * INTO v_cn;
  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'false', TRUE);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'void_credit_note', 'credit_notes', v_cn.id,
    pg_catalog.jsonb_build_object('document_number', v_cn.document_number, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_cn;
END;
$$;

-- 9. Atomic Vendor Purchase Bill Issuance & Controlled Cancellation
CREATE OR REPLACE FUNCTION public.rpc_issue_purchase_bill(
  p_business_id UUID,
  p_bill_id UUID
)
RETURNS public.purchase_bills
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bill public.purchase_bills;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_item RECORD;
  v_gross NUMERIC(28, 8);
  v_disc NUMERIC(22, 4);
  v_net NUMERIC(28, 8);
  v_sub NUMERIC(22, 4);
  v_tax NUMERIC(22, 4);
  v_tot NUMERIC(22, 4);
  v_sum_sub NUMERIC(28, 8) := 0;
  v_sum_disc NUMERIC(28, 8) := 0;
  v_sum_tax NUMERIC(28, 8) := 0;
  v_sum_tot NUMERIC(28, 8) := 0;
  v_count INT := 0;
  v_doc_no TEXT;
  v_biz_snap JSONB;
  v_party_snap JSONB;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to issue purchase bills.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'purchases') THEN
    RAISE EXCEPTION 'Purchases module is disabled.';
  END IF;

  SELECT * INTO v_bill
  FROM public.purchase_bills pb
  WHERE pb.id = p_bill_id AND pb.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase bill not found.';
  END IF;
  IF v_bill.status <> 'draft' OR v_bill.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only draft purchase bills can be issued.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.party_roles pr
    WHERE pr.business_id = p_business_id AND pr.party_id = v_bill.party_id AND pr.role = 'vendor'
  ) THEN
    RAISE EXCEPTION 'Purchase bill party must carry the vendor role.';
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_bill.transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_bill.base_currency;

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);

  FOR v_item IN
    SELECT * FROM public.purchase_bill_items pbi
    WHERE pbi.business_id = p_business_id AND pbi.purchase_bill_id = p_bill_id
    ORDER BY pbi.line_order ASC
  LOOP
    v_count := v_count + 1;
    v_gross := v_item.quantity * v_item.unit_cost;
    IF v_item.discount_type = 'percent' THEN
      v_disc := public.round_currency(v_gross * (v_item.discount_value / 100), v_tx_decimals, v_set.rounding_mode);
    ELSIF v_item.discount_type = 'fixed' THEN
      v_disc := public.round_currency(LEAST(v_item.discount_value, v_gross), v_tx_decimals, v_set.rounding_mode);
    ELSE
      v_disc := 0;
    END IF;
    v_net := v_gross - v_disc;

    IF v_item.tax_type = 'inclusive' THEN
      v_tot := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
      v_sub := public.round_currency(v_tot / (1 + (v_item.tax_rate_percent / 100)), v_tx_decimals, v_set.rounding_mode);
      v_tax := v_tot - v_sub;
    ELSIF v_item.tax_type = 'withholding' THEN
      v_sub := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
      v_tax := public.round_currency(v_sub * (v_item.tax_rate_percent / 100), v_tx_decimals, v_set.rounding_mode) * -1;
      v_tot := v_sub + v_tax;
    ELSE
      v_sub := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
      v_tax := public.round_currency(v_sub * (v_item.tax_rate_percent / 100), v_tx_decimals, v_set.rounding_mode);
      v_tot := v_sub + v_tax;
    END IF;

    UPDATE public.purchase_bill_items
    SET discount_amount = v_disc,
        line_subtotal = v_sub,
        line_tax_amount = v_tax,
        line_total = v_tot
    WHERE id = v_item.id;

    v_sum_sub := v_sum_sub + v_sub;
    v_sum_disc := v_sum_disc + v_disc;
    v_sum_tax := v_sum_tax + v_tax;
    v_sum_tot := v_sum_tot + v_tot;
  END LOOP;

  IF v_count = 0 THEN
    RAISE EXCEPTION 'Purchase bill must have at least one line item before issuance.';
  END IF;

  v_doc_no := public.next_document_number(p_business_id, 'purchase_bill');
  SELECT s.business_snap, s.party_snap INTO v_biz_snap, v_party_snap
  FROM public._build_document_snapshots(p_business_id, v_bill.party_id) s;

  UPDATE public.purchase_bills
  SET document_number = v_doc_no,
      status = 'issued',
      subtotal = public.round_currency(v_sum_sub, v_tx_decimals, v_set.rounding_mode),
      discount_total = public.round_currency(v_sum_disc, v_tx_decimals, v_set.rounding_mode),
      tax_total = public.round_currency(v_sum_tax, v_tx_decimals, v_set.rounding_mode),
      grand_total = public.round_currency(v_sum_tot, v_tx_decimals, v_set.rounding_mode),
      base_grand_total = public.round_currency(v_sum_tot * v_bill.exchange_rate, v_base_decimals, v_set.rounding_mode),
      business_snapshot = v_biz_snap,
      party_snapshot = v_party_snap,
      locked_at = pg_catalog.now()
  WHERE id = p_bill_id
  RETURNING * INTO v_bill;

  DELETE FROM public.document_tax_lines
  WHERE business_id = p_business_id AND document_type = 'purchase_bill' AND document_id = p_bill_id;

  INSERT INTO public.document_tax_lines (
    business_id, document_type, document_id, tax_rate_id, tax_name, tax_type, rate_percent, taxable_amount, tax_amount
  )
  SELECT
    p_business_id,
    'purchase_bill',
    p_bill_id,
    pbi.tax_rate_id,
    COALESCE(pbi.tax_rate_name, 'Tax'),
    pbi.tax_type,
    pbi.tax_rate_percent,
    public.round_currency(SUM(pbi.line_subtotal), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(pbi.line_tax_amount), v_tx_decimals, v_set.rounding_mode)
  FROM public.purchase_bill_items pbi
  WHERE pbi.business_id = p_business_id AND pbi.purchase_bill_id = p_bill_id AND pbi.tax_rate_percent > 0
  GROUP BY pbi.tax_rate_id, pbi.tax_rate_name, pbi.tax_type, pbi.tax_rate_percent;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'issue_purchase_bill', 'purchase_bills', p_bill_id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'grand_total', v_bill.grand_total, 'currency', v_bill.transaction_currency)
  );

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);
  RETURN v_bill;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_cancel_purchase_bill(
  p_business_id UUID,
  p_bill_id UUID,
  p_reason TEXT
)
RETURNS public.purchase_bills
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bill public.purchase_bills;
  v_net_paid NUMERIC(22, 4);
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Only owners, admins, or accountants can cancel issued purchase bills.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Cancellation reason is required.';
  END IF;

  SELECT * INTO v_bill
  FROM public.purchase_bills pb
  WHERE pb.id = p_bill_id AND pb.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase bill not found.';
  END IF;
  IF v_bill.status <> 'issued' THEN
    RAISE EXCEPTION 'Only issued purchase bills can be cancelled.';
  END IF;

  SELECT
    COALESCE((SELECT SUM(vpa.allocated_amount) FROM public.vendor_payment_allocations vpa WHERE vpa.business_id = p_business_id AND vpa.purchase_bill_id = p_bill_id), 0)
    - COALESCE((
      SELECT SUM(vra.refunded_amount)
      FROM public.vendor_refund_allocations vra
      JOIN public.vendor_payment_refunds vpr ON vpr.id = vra.vendor_payment_refund_id AND vpr.business_id = vra.business_id
      WHERE vra.business_id = p_business_id AND vra.purchase_bill_id = p_bill_id AND vpr.status = 'recorded'
    ), 0)
  INTO v_net_paid;

  IF v_net_paid > 0 THEN
    RAISE EXCEPTION 'Cannot cancel a purchase bill with active vendor payments. Refund or reverse vendor payments first.';
  END IF;

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);
  UPDATE public.purchase_bills
  SET status = 'cancelled',
      cancelled_at = pg_catalog.now(),
      cancel_reason = pg_catalog.btrim(p_reason)
  WHERE id = p_bill_id
  RETURNING * INTO v_bill;
  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'cancel_purchase_bill', 'purchase_bills', p_bill_id,
    pg_catalog.jsonb_build_object('document_number', v_bill.document_number, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_bill;
END;
$$;

-- 10. Atomic Vendor Payment + Multi-Bill Allocation RPC
CREATE OR REPLACE FUNCTION public.rpc_record_vendor_payment(
  p_business_id UUID,
  p_party_id UUID,
  p_payment_date DATE,
  p_transaction_currency CHAR(3),
  p_exchange_rate NUMERIC,
  p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'bank_transfer',
  p_reference_no TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_allocations JSONB DEFAULT '[]'::jsonb
)
RETURNS public.vendor_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_rounded_amt NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_doc_no TEXT;
  v_vp public.vendor_payments;
  v_alloc RECORD;
  v_bill public.purchase_bills;
  v_balance NUMERIC(22, 4);
  v_alloc_amt NUMERIC(22, 4);
  v_total_alloc NUMERIC(22, 4) := 0;
  v_dup_count INT;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant', 'manager']) THEN
    RAISE EXCEPTION 'Unauthorized to record vendor payments.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'purchases') THEN
    RAISE EXCEPTION 'Purchases module is disabled for this business.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.parties p
    JOIN public.party_roles pr ON pr.party_id = p.id AND pr.business_id = p.business_id
    WHERE p.id = p_party_id AND p.business_id = p_business_id AND p.deleted_at IS NULL AND pr.role = 'vendor'
  ) THEN
    RAISE EXCEPTION 'Vendor party not found or lacks vendor role.';
  END IF;

  IF p_exchange_rate IS NULL OR p_exchange_rate <= 0 THEN
    RAISE EXCEPTION 'Exchange rate must be greater than zero.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = p_transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;

  v_rounded_amt := public.round_currency(p_amount, v_tx_decimals, v_set.rounding_mode);
  IF v_rounded_amt <= 0 THEN
    RAISE EXCEPTION 'Vendor payment amount must be greater than zero.';
  END IF;
  v_base_amt := public.round_currency(v_rounded_amt * p_exchange_rate, v_base_decimals, v_set.rounding_mode);

  SELECT COUNT(*) INTO v_dup_count
  FROM (
    SELECT (elem->>'purchaseBillId')::UUID AS bill_id
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb)) elem
    GROUP BY (elem->>'purchaseBillId')::UUID
    HAVING COUNT(*) > 1
  ) dups;
  IF v_dup_count > 0 THEN
    RAISE EXCEPTION 'Duplicate purchase bill allocations in a single vendor payment are not allowed.';
  END IF;

  v_doc_no := public.next_document_number(p_business_id, 'vendor_payment');

  INSERT INTO public.vendor_payments (
    business_id, document_number, party_id, payment_date,
    transaction_currency, base_currency, exchange_rate,
    amount, base_amount, payment_method, reference_no, notes, status, created_by
  ) VALUES (
    p_business_id, v_doc_no, p_party_id, COALESCE(p_payment_date, CURRENT_DATE),
    p_transaction_currency, v_biz.default_currency, p_exchange_rate,
    v_rounded_amt, v_base_amt, COALESCE(p_payment_method, 'bank_transfer'),
    NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''),
    'recorded', auth.uid()
  )
  RETURNING * INTO v_vp;

  FOR v_alloc IN
    SELECT
      (elem->>'purchaseBillId')::UUID AS bill_id,
      public.round_currency((elem->>'allocatedAmount')::NUMERIC, v_tx_decimals, v_set.rounding_mode) AS alloc_amount
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb)) elem
    ORDER BY (elem->>'purchaseBillId')::UUID ASC
  LOOP
    v_alloc_amt := v_alloc.alloc_amount;
    IF v_alloc_amt IS NULL OR v_alloc_amt <= 0 THEN
      RAISE EXCEPTION 'Each bill allocation amount must be greater than zero.';
    END IF;

    SELECT * INTO v_bill
    FROM public.purchase_bills pb
    WHERE pb.id = v_alloc.bill_id AND pb.business_id = p_business_id
    FOR UPDATE;

    IF NOT FOUND OR v_bill.party_id <> p_party_id OR v_bill.status <> 'issued' OR v_bill.transaction_currency <> p_transaction_currency THEN
      RAISE EXCEPTION 'Target purchase bill must be an issued bill for the same vendor and currency.';
    END IF;

    SELECT (
      v_bill.grand_total
      - (
        COALESCE((SELECT SUM(vpa.allocated_amount) FROM public.vendor_payment_allocations vpa WHERE vpa.business_id = p_business_id AND vpa.purchase_bill_id = v_bill.id), 0)
        - COALESCE((
          SELECT SUM(vra.refunded_amount)
          FROM public.vendor_refund_allocations vra
          JOIN public.vendor_payment_refunds vpr ON vpr.id = vra.vendor_payment_refund_id AND vpr.business_id = vra.business_id
          WHERE vra.business_id = p_business_id AND vra.purchase_bill_id = v_bill.id AND vpr.status = 'recorded'
        ), 0)
      )
    )::NUMERIC(22, 4) INTO v_balance;

    IF v_alloc_amt > v_balance THEN
      RAISE EXCEPTION 'Allocation (%) exceeds remaining payable (%) on bill %.', v_alloc_amt, v_balance, v_bill.document_number;
    END IF;

    v_total_alloc := v_total_alloc + v_alloc_amt;
    IF v_total_alloc > v_rounded_amt THEN
      RAISE EXCEPTION 'Total bill allocations (%) cannot exceed vendor payment amount (%).', v_total_alloc, v_rounded_amt;
    END IF;

    INSERT INTO public.vendor_payment_allocations (business_id, vendor_payment_id, purchase_bill_id, allocated_amount)
    VALUES (p_business_id, v_vp.id, v_bill.id, v_alloc_amt);
  END LOOP;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'record_vendor_payment', 'vendor_payments', v_vp.id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'amount', v_rounded_amt, 'allocated_total', v_total_alloc)
  );

  RETURN v_vp;
END;
$$;

-- 11. Allocate Remaining Unallocated Vendor Payment
CREATE OR REPLACE FUNCTION public.rpc_allocate_vendor_payment(
  p_business_id UUID,
  p_vendor_payment_id UUID,
  p_allocations JSONB
)
RETURNS public.vendor_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_vp public.vendor_payments;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_already_allocated NUMERIC(22, 4);
  v_unalloc_refunded NUMERIC(22, 4);
  v_available_unalloc NUMERIC(22, 4);
  v_alloc RECORD;
  v_bill public.purchase_bills;
  v_balance NUMERIC(22, 4);
  v_alloc_amt NUMERIC(22, 4);
  v_new_total NUMERIC(22, 4) := 0;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant', 'manager']) THEN
    RAISE EXCEPTION 'Unauthorized to allocate vendor payments.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'purchases') THEN
    RAISE EXCEPTION 'Purchases module is disabled.';
  END IF;

  SELECT * INTO v_vp
  FROM public.vendor_payments vp
  WHERE vp.id = p_vendor_payment_id AND vp.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND OR v_vp.status <> 'recorded' THEN
    RAISE EXCEPTION 'Vendor payment not found or already reversed.';
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_vp.transaction_currency;

  SELECT COALESCE(SUM(vpa.allocated_amount), 0) INTO v_already_allocated
  FROM public.vendor_payment_allocations vpa
  WHERE vpa.business_id = p_business_id AND vpa.vendor_payment_id = v_vp.id;

  SELECT COALESCE(SUM(vpr.unallocated_refund_amount), 0) INTO v_unalloc_refunded
  FROM public.vendor_payment_refunds vpr
  WHERE vpr.business_id = p_business_id AND vpr.original_vendor_payment_id = v_vp.id AND vpr.status = 'recorded';

  v_available_unalloc := v_vp.amount - v_already_allocated - v_unalloc_refunded;

  FOR v_alloc IN
    SELECT
      (elem->>'purchaseBillId')::UUID AS bill_id,
      public.round_currency((elem->>'allocatedAmount')::NUMERIC, v_tx_decimals, v_set.rounding_mode) AS alloc_amount
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb)) elem
    ORDER BY (elem->>'purchaseBillId')::UUID ASC
  LOOP
    v_alloc_amt := v_alloc.alloc_amount;
    IF v_alloc_amt IS NULL OR v_alloc_amt <= 0 THEN
      RAISE EXCEPTION 'Allocation amount must be greater than zero.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.vendor_payment_allocations vpa
      WHERE vpa.business_id = p_business_id AND vpa.vendor_payment_id = v_vp.id AND vpa.purchase_bill_id = v_alloc.bill_id
    ) THEN
      RAISE EXCEPTION 'This vendor payment already has an allocation on the selected bill.';
    END IF;

    SELECT * INTO v_bill
    FROM public.purchase_bills pb
    WHERE pb.id = v_alloc.bill_id AND pb.business_id = p_business_id
    FOR UPDATE;

    IF NOT FOUND OR v_bill.party_id <> v_vp.party_id OR v_bill.status <> 'issued' OR v_bill.transaction_currency <> v_vp.transaction_currency THEN
      RAISE EXCEPTION 'Invalid target purchase bill.';
    END IF;

    SELECT (
      v_bill.grand_total
      - (
        COALESCE((SELECT SUM(vpa.allocated_amount) FROM public.vendor_payment_allocations vpa WHERE vpa.business_id = p_business_id AND vpa.purchase_bill_id = v_bill.id), 0)
        - COALESCE((
          SELECT SUM(vra.refunded_amount)
          FROM public.vendor_refund_allocations vra
          JOIN public.vendor_payment_refunds vpr ON vpr.id = vra.vendor_payment_refund_id AND vpr.business_id = vra.business_id
          WHERE vra.business_id = p_business_id AND vra.purchase_bill_id = v_bill.id AND vpr.status = 'recorded'
        ), 0)
      )
    )::NUMERIC(22, 4) INTO v_balance;

    IF v_alloc_amt > v_balance THEN
      RAISE EXCEPTION 'Allocation exceeds purchase bill remaining payable.';
    END IF;

    v_new_total := v_new_total + v_alloc_amt;
    IF v_new_total > v_available_unalloc THEN
      RAISE EXCEPTION 'Allocations exceed remaining unallocated vendor payment credit.';
    END IF;

    INSERT INTO public.vendor_payment_allocations (business_id, vendor_payment_id, purchase_bill_id, allocated_amount)
    VALUES (p_business_id, v_vp.id, v_bill.id, v_alloc_amt);
  END LOOP;

  IF v_new_total <= 0 THEN
    RAISE EXCEPTION 'At least one positive bill allocation is required.';
  END IF;

  RETURN v_vp;
END;
$$;

-- 12. Explicit Vendor Payment Refund / Reversal RPC
CREATE OR REPLACE FUNCTION public.rpc_record_vendor_refund(
  p_business_id UUID,
  p_vendor_payment_id UUID,
  p_refund_type TEXT,
  p_refund_date DATE,
  p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'bank_transfer',
  p_reference_no TEXT DEFAULT NULL,
  p_reason TEXT DEFAULT '',
  p_refund_allocations JSONB DEFAULT '[]'::jsonb
)
RETURNS public.vendor_payment_refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_vp public.vendor_payments;
  v_biz public.businesses;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_refund_amt NUMERIC(22, 4);
  v_base_amt NUMERIC(22, 4);
  v_prev_refunds NUMERIC(22, 4);
  v_total_allocated NUMERIC(22, 4);
  v_prev_unalloc_refunds NUMERIC(22, 4);
  v_available_unalloc NUMERIC(22, 4);
  v_sum_alloc_refund NUMERIC(22, 4) := 0;
  v_unalloc_refund NUMERIC(22, 4);
  v_refund_no TEXT;
  v_refund public.vendor_payment_refunds;
  v_ra RECORD;
  v_orig_alloc public.vendor_payment_allocations;
  v_prev_alloc_refunded NUMERIC(22, 4);
  v_ra_amt NUMERIC(22, 4);
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Only owners, admins, or accountants can record vendor refunds or reversals.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'purchases') THEN
    RAISE EXCEPTION 'Purchases module is disabled.';
  END IF;
  IF p_refund_type NOT IN ('refund', 'reversal') THEN
    RAISE EXCEPTION 'Invalid refund type.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Vendor refund or reversal reason is required.';
  END IF;

  SELECT * INTO v_vp
  FROM public.vendor_payments vp
  WHERE vp.id = p_vendor_payment_id AND vp.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original vendor payment not found.';
  END IF;
  IF v_vp.status = 'reversed' THEN
    RAISE EXCEPTION 'Vendor payment has already been reversed.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_vp.transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;

  v_refund_amt := public.round_currency(p_amount, v_tx_decimals, v_set.rounding_mode);
  IF v_refund_amt <= 0 THEN
    RAISE EXCEPTION 'Vendor refund amount must be greater than zero.';
  END IF;
  v_base_amt := public.round_currency(v_refund_amt * v_vp.exchange_rate, v_base_decimals, v_set.rounding_mode);

  SELECT COALESCE(SUM(vpr.amount), 0) INTO v_prev_refunds
  FROM public.vendor_payment_refunds vpr
  WHERE vpr.business_id = p_business_id AND vpr.original_vendor_payment_id = v_vp.id AND vpr.status = 'recorded';

  IF v_prev_refunds + v_refund_amt > v_vp.amount THEN
    RAISE EXCEPTION 'Over-refund rejected: total vendor refunds exceed original vendor payment.';
  END IF;

  SELECT COALESCE(SUM(vpa.allocated_amount), 0) INTO v_total_allocated
  FROM public.vendor_payment_allocations vpa
  WHERE vpa.business_id = p_business_id AND vpa.vendor_payment_id = v_vp.id;

  SELECT COALESCE(SUM(vpr.unallocated_refund_amount), 0) INTO v_prev_unalloc_refunds
  FROM public.vendor_payment_refunds vpr
  WHERE vpr.business_id = p_business_id AND vpr.original_vendor_payment_id = v_vp.id AND vpr.status = 'recorded';

  v_available_unalloc := v_vp.amount - v_total_allocated - v_prev_unalloc_refunds;

  SELECT COALESCE(SUM(public.round_currency((elem->>'refundedAmount')::NUMERIC, v_tx_decimals, v_set.rounding_mode)), 0)
  INTO v_sum_alloc_refund
  FROM pg_catalog.jsonb_array_elements(COALESCE(p_refund_allocations, '[]'::jsonb)) elem;

  IF v_sum_alloc_refund > v_refund_amt THEN
    RAISE EXCEPTION 'Allocated vendor refund breakdown exceeds total refund amount.';
  END IF;

  v_unalloc_refund := v_refund_amt - v_sum_alloc_refund;
  IF v_unalloc_refund > v_available_unalloc THEN
    RAISE EXCEPTION 'Unallocated vendor refund portion exceeds remaining unallocated vendor payment amount.';
  END IF;

  v_refund_no := 'VRFD-' || v_vp.document_number || '-' || pg_catalog.lpad(
    ((SELECT COUNT(*) FROM public.vendor_payment_refunds vpr WHERE vpr.business_id = p_business_id AND vpr.original_vendor_payment_id = v_vp.id) + 1)::TEXT,
    2, '0'
  );

  INSERT INTO public.vendor_payment_refunds (
    business_id, refund_number, original_vendor_payment_id, refund_type, refund_date,
    amount, base_amount, unallocated_refund_amount, payment_method, reference_no, reason, status, created_by
  ) VALUES (
    p_business_id, v_refund_no, v_vp.id, p_refund_type, COALESCE(p_refund_date, CURRENT_DATE),
    v_refund_amt, v_base_amt, v_unalloc_refund, COALESCE(p_payment_method, v_vp.payment_method),
    NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''), pg_catalog.btrim(p_reason), 'recorded', auth.uid()
  )
  RETURNING * INTO v_refund;

  FOR v_ra IN
    SELECT
      (elem->>'originalAllocationId')::UUID AS orig_alloc_id,
      public.round_currency((elem->>'refundedAmount')::NUMERIC, v_tx_decimals, v_set.rounding_mode) AS ref_amt
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_refund_allocations, '[]'::jsonb)) elem
    ORDER BY (elem->>'originalAllocationId')::UUID ASC
  LOOP
    v_ra_amt := v_ra.ref_amt;
    IF v_ra_amt IS NULL OR v_ra_amt <= 0 THEN
      RAISE EXCEPTION 'Each vendor refund allocation amount must be greater than zero.';
    END IF;

    SELECT * INTO v_orig_alloc
    FROM public.vendor_payment_allocations vpa
    WHERE vpa.id = v_ra.orig_alloc_id AND vpa.business_id = p_business_id AND vpa.vendor_payment_id = v_vp.id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Original vendor payment allocation not found.';
    END IF;

    SELECT COALESCE(SUM(vra.refunded_amount), 0) INTO v_prev_alloc_refunded
    FROM public.vendor_refund_allocations vra
    JOIN public.vendor_payment_refunds vpr ON vpr.id = vra.vendor_payment_refund_id AND vpr.business_id = vra.business_id
    WHERE vra.business_id = p_business_id AND vra.original_vendor_payment_allocation_id = v_orig_alloc.id AND vpr.status = 'recorded';

    IF v_prev_alloc_refunded + v_ra_amt > v_orig_alloc.allocated_amount THEN
      RAISE EXCEPTION 'Over-refund rejected: vendor allocation refund exceeds originally allocated bill payment.';
    END IF;

    INSERT INTO public.vendor_refund_allocations (
      business_id, vendor_payment_refund_id, original_vendor_payment_allocation_id, purchase_bill_id, refunded_amount
    ) VALUES (
      p_business_id, v_refund.id, v_orig_alloc.id, v_orig_alloc.purchase_bill_id, v_ra_amt
    );
  END LOOP;

  IF p_refund_type = 'reversal' AND (v_prev_refunds + v_refund_amt) = v_vp.amount THEN
    PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'true', TRUE);
    UPDATE public.vendor_payments SET status = 'reversed' WHERE id = v_vp.id;
    PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'false', TRUE);
  END IF;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'record_vendor_refund', 'vendor_payment_refunds', v_refund.id,
    pg_catalog.jsonb_build_object('refund_number', v_refund_no, 'amount', v_refund_amt, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_refund;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_void_vendor_refund(
  p_business_id UUID,
  p_refund_id UUID,
  p_reason TEXT
)
RETURNS public.vendor_payment_refunds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ref public.vendor_payment_refunds;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to void vendor refunds.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;

  SELECT * INTO v_ref
  FROM public.vendor_payment_refunds vpr
  WHERE vpr.id = p_refund_id AND vpr.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND OR v_ref.status <> 'recorded' THEN
    RAISE EXCEPTION 'Recorded vendor refund not found.';
  END IF;

  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'true', TRUE);
  UPDATE public.vendor_payment_refunds
  SET status = 'voided', voided_at = pg_catalog.now(), void_reason = pg_catalog.btrim(p_reason)
  WHERE id = v_ref.id
  RETURNING * INTO v_ref;

  UPDATE public.vendor_payments
  SET status = 'recorded'
  WHERE id = v_ref.original_vendor_payment_id AND status = 'reversed';
  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'false', TRUE);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'void_vendor_refund', 'vendor_payment_refunds', v_ref.id,
    pg_catalog.jsonb_build_object('refund_number', v_ref.refund_number, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_ref;
END;
$$;

-- 13. Record & Void General Expenses
CREATE OR REPLACE FUNCTION public.rpc_record_expense(
  p_business_id UUID,
  p_category_id UUID,
  p_party_id UUID,
  p_expense_date DATE,
  p_payment_method TEXT,
  p_reference_no TEXT,
  p_transaction_currency CHAR(3),
  p_exchange_rate NUMERIC,
  p_subtotal NUMERIC,
  p_tax_rate_id UUID,
  p_tax_amount NUMERIC,
  p_description TEXT,
  p_receipt_file_name TEXT DEFAULT NULL,
  p_receipt_storage_path TEXT DEFAULT NULL
)
RETURNS public.expenses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_set public.business_settings;
  v_tx_decimals SMALLINT;
  v_base_decimals SMALLINT;
  v_sub NUMERIC(22, 4);
  v_tax NUMERIC(22, 4);
  v_tot NUMERIC(22, 4);
  v_base_tot NUMERIC(22, 4);
  v_tax_name TEXT;
  v_doc_no TEXT;
  v_exp public.expenses;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant', 'manager']) THEN
    RAISE EXCEPTION 'Unauthorized to record expenses.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'expenses') THEN
    RAISE EXCEPTION 'Expenses module is disabled for this business.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_description, ''))) = 0 THEN
    RAISE EXCEPTION 'Expense description is required.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.expense_categories ec WHERE ec.id = p_category_id AND ec.business_id = p_business_id
  ) THEN
    RAISE EXCEPTION 'Expense category not found.';
  END IF;

  IF p_tax_rate_id IS NOT NULL THEN
    SELECT tr.name INTO v_tax_name FROM public.tax_rates tr WHERE tr.id = p_tax_rate_id AND tr.business_id = p_business_id;
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = p_transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;

  v_sub := public.round_currency(COALESCE(p_subtotal, 0), v_tx_decimals, v_set.rounding_mode);
  v_tax := public.round_currency(COALESCE(p_tax_amount, 0), v_tx_decimals, v_set.rounding_mode);
  v_tot := public.round_currency(v_sub + v_tax, v_tx_decimals, v_set.rounding_mode);
  IF v_tot <= 0 THEN
    RAISE EXCEPTION 'Expense total must be greater than zero.';
  END IF;
  v_base_tot := public.round_currency(v_tot * p_exchange_rate, v_base_decimals, v_set.rounding_mode);

  v_doc_no := public.next_document_number(p_business_id, 'expense');

  INSERT INTO public.expenses (
    business_id, document_number, category_id, party_id, expense_date,
    payment_method, reference_no, transaction_currency, base_currency, exchange_rate,
    subtotal, tax_rate_id, tax_rate_name, tax_amount, total_amount, base_total_amount,
    description, receipt_file_name, receipt_storage_path, status, created_by
  ) VALUES (
    p_business_id, v_doc_no, p_category_id, p_party_id, COALESCE(p_expense_date, CURRENT_DATE),
    COALESCE(p_payment_method, 'bank_transfer'), NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''),
    p_transaction_currency, v_biz.default_currency, p_exchange_rate,
    v_sub, p_tax_rate_id, v_tax_name, v_tax, v_tot, v_base_tot,
    pg_catalog.btrim(p_description), p_receipt_file_name, p_receipt_storage_path, 'recorded', auth.uid()
  )
  RETURNING * INTO v_exp;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'record_expense', 'expenses', v_exp.id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'total_amount', v_tot, 'currency', p_transaction_currency)
  );

  RETURN v_exp;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_void_expense(
  p_business_id UUID,
  p_expense_id UUID,
  p_reason TEXT
)
RETURNS public.expenses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_exp public.expenses;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to void expenses.';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;

  SELECT * INTO v_exp
  FROM public.expenses e
  WHERE e.id = p_expense_id AND e.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND OR v_exp.status <> 'recorded' THEN
    RAISE EXCEPTION 'Recorded expense not found.';
  END IF;

  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'true', TRUE);
  UPDATE public.expenses
  SET status = 'voided', voided_at = pg_catalog.now(), void_reason = pg_catalog.btrim(p_reason)
  WHERE id = v_exp.id
  RETURNING * INTO v_exp;
  PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'false', TRUE);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'void_expense', 'expenses', v_exp.id,
    pg_catalog.jsonb_build_object('document_number', v_exp.document_number, 'reason', pg_catalog.btrim(p_reason))
  );

  RETURN v_exp;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_record_customer_payment(UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_allocate_customer_payment(UUID, UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_record_payment_refund(UUID, UUID, TEXT, DATE, NUMERIC, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_void_payment_refund(UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_credit_note(UUID, UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_void_credit_note(UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_purchase_bill(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_cancel_purchase_bill(UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_record_vendor_payment(UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_allocate_vendor_payment(UUID, UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_record_vendor_refund(UUID, UUID, TEXT, DATE, NUMERIC, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_void_vendor_refund(UUID, UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_record_expense(UUID, UUID, UUID, DATE, TEXT, TEXT, CHAR, NUMERIC, NUMERIC, UUID, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_void_expense(UUID, UUID, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.rpc_record_customer_payment(UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_allocate_customer_payment(UUID, UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_payment_refund(UUID, UUID, TEXT, DATE, NUMERIC, TEXT, TEXT, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_void_payment_refund(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_credit_note(UUID, UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_void_credit_note(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_purchase_bill(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_cancel_purchase_bill(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_vendor_payment(UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_allocate_vendor_payment(UUID, UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_vendor_refund(UUID, UUID, TEXT, DATE, NUMERIC, TEXT, TEXT, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_void_vendor_refund(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_expense(UUID, UUID, UUID, DATE, TEXT, TEXT, CHAR, NUMERIC, NUMERIC, UUID, NUMERIC, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_void_expense(UUID, UUID, TEXT) TO authenticated;

-- Enable & Force RLS across ALL 13 Stage 3 business-owned tables
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_refunds FORCE ROW LEVEL SECURITY;
ALTER TABLE public.refund_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_notes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_bills FORCE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_bill_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_bill_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_payments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_payment_allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_payment_refunds FORCE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_refund_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_refund_allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_categories FORCE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses FORCE ROW LEVEL SECURITY;

-- Payments & Customer Receivables Policies (module: payments)
CREATE POLICY payments_select ON public.payments FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY payments_insert ON public.payments FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'payments')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'manager'])
  );
CREATE POLICY payments_update ON public.payments FOR UPDATE
  USING (FALSE);
CREATE POLICY payments_delete ON public.payments FOR DELETE
  USING (FALSE);

CREATE POLICY payment_allocations_select ON public.payment_allocations FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY payment_allocations_insert ON public.payment_allocations FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'payments')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'manager'])
  );
CREATE POLICY payment_allocations_update ON public.payment_allocations FOR UPDATE
  USING (FALSE);
CREATE POLICY payment_allocations_delete ON public.payment_allocations FOR DELETE
  USING (FALSE);

CREATE POLICY payment_refunds_select ON public.payment_refunds FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY payment_refunds_insert ON public.payment_refunds FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'payments')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])
  );
CREATE POLICY payment_refunds_update ON public.payment_refunds FOR UPDATE
  USING (FALSE);
CREATE POLICY payment_refunds_delete ON public.payment_refunds FOR DELETE
  USING (FALSE);

CREATE POLICY refund_allocations_select ON public.refund_allocations FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY refund_allocations_insert ON public.refund_allocations FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'payments')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])
  );
CREATE POLICY refund_allocations_update ON public.refund_allocations FOR UPDATE
  USING (FALSE);
CREATE POLICY refund_allocations_delete ON public.refund_allocations FOR DELETE
  USING (FALSE);

CREATE POLICY credit_notes_select ON public.credit_notes FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY credit_notes_insert ON public.credit_notes FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'payments')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])
  );
CREATE POLICY credit_notes_update ON public.credit_notes FOR UPDATE
  USING (FALSE);
CREATE POLICY credit_notes_delete ON public.credit_notes FOR DELETE
  USING (FALSE);

-- Purchases, Vendor Bills & Vendor Payments Policies (module: purchases)
CREATE POLICY purchase_bills_select ON public.purchase_bills FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY purchase_bills_insert ON public.purchase_bills FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY purchase_bills_update ON public.purchase_bills FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY purchase_bills_delete ON public.purchase_bills FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
    AND locked_at IS NULL
  );

CREATE POLICY purchase_bill_items_select ON public.purchase_bill_items FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY purchase_bill_items_insert ON public.purchase_bill_items FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY purchase_bill_items_update ON public.purchase_bill_items FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY purchase_bill_items_delete ON public.purchase_bill_items FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );

CREATE POLICY vendor_payments_select ON public.vendor_payments FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY vendor_payments_insert ON public.vendor_payments FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'manager'])
  );
CREATE POLICY vendor_payments_update ON public.vendor_payments FOR UPDATE
  USING (FALSE);
CREATE POLICY vendor_payments_delete ON public.vendor_payments FOR DELETE
  USING (FALSE);

CREATE POLICY vendor_payment_allocations_select ON public.vendor_payment_allocations FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY vendor_payment_allocations_insert ON public.vendor_payment_allocations FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'manager'])
  );
CREATE POLICY vendor_payment_allocations_update ON public.vendor_payment_allocations FOR UPDATE
  USING (FALSE);
CREATE POLICY vendor_payment_allocations_delete ON public.vendor_payment_allocations FOR DELETE
  USING (FALSE);

CREATE POLICY vendor_payment_refunds_select ON public.vendor_payment_refunds FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY vendor_payment_refunds_insert ON public.vendor_payment_refunds FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])
  );
CREATE POLICY vendor_payment_refunds_update ON public.vendor_payment_refunds FOR UPDATE
  USING (FALSE);
CREATE POLICY vendor_payment_refunds_delete ON public.vendor_payment_refunds FOR DELETE
  USING (FALSE);

CREATE POLICY vendor_refund_allocations_select ON public.vendor_refund_allocations FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY vendor_refund_allocations_insert ON public.vendor_refund_allocations FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'accountant'])
  );
CREATE POLICY vendor_refund_allocations_update ON public.vendor_refund_allocations FOR UPDATE
  USING (FALSE);
CREATE POLICY vendor_refund_allocations_delete ON public.vendor_refund_allocations FOR DELETE
  USING (FALSE);

-- Expenses Policies (module: expenses)
CREATE POLICY expense_categories_select ON public.expense_categories FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY expense_categories_insert ON public.expense_categories FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY expense_categories_update ON public.expense_categories FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY expense_categories_delete ON public.expense_categories FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin'])
  );

CREATE POLICY expenses_select ON public.expenses FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY expenses_insert ON public.expenses FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager', 'accountant'])
  );
CREATE POLICY expenses_update ON public.expenses FOR UPDATE
  USING (FALSE);
CREATE POLICY expenses_delete ON public.expenses FOR DELETE
  USING (FALSE);
