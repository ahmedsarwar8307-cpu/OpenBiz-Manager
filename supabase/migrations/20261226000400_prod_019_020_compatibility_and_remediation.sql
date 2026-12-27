-- OpenBiz Manager — Forward-Only Migration 20261226000400
-- Production 019/020 Compatibility Bridge & Accounting Remediation
--
-- IMPORTANT SAFETY NOTES:
--   1. Target baseline: Production databases with migrations 001–018, 019_cash_bank_ledger.sql,
--      and 020_returns_warehouse_cash_bank_integration.sql already applied.
--   2. Safe/idempotent whether 021_fix_expense_cash_bank_source_link.sql or
--      20261224105322_revoke_public_rls_auto_enable.sql have already been applied.
--   3. SUPERSEDES 20261226000100, 20261226000200, and 20261226000300 for any database where
--      019/020 are already installed. Do NOT run 20261226000100–20261226000300 against prod 019/020.
--   4. Strictly forward-only and non-destructive: preserves and reuses all existing production
--      tables and rows (cash_bank_accounts, cash_bank_movements, cash_bank_source_links,
--      cash_bank_reconciliations, cash_bank_reconciliation_items, warehouses, inventory_movements,
--      customer_order_adjustments, vendor_return_cases). No DROP TABLE, TRUNCATE, or column renames.
--   5. DO NOT apply to production until verified in an isolated staging database restored from backup.

-- ---------------------------------------------------------------------------
-- 1. Conditional security hardening for public.rls_auto_enable()
--    (Matches 20261224105322_revoke_public_rls_auto_enable.sql; safe if absent)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Extend module & document sequence CHECK constraints (non-destructive)
--    Keeps salespeople, returns_warehouse, and cash_bank disabled by default.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  ALTER TABLE public.business_modules DROP CONSTRAINT IF EXISTS business_modules_module_key_check;
  ALTER TABLE public.business_modules ADD CONSTRAINT business_modules_module_key_check CHECK (
    module_key IN (
      'core_crm_catalog',
      'sales_invoices',
      'sales_quotations',
      'payments',
      'purchases',
      'expenses',
      'projects',
      'salespeople',
      'employee_rbac',
      'returns_warehouse',
      'cash_bank'
    )
  );

  ALTER TABLE public.document_sequences DROP CONSTRAINT IF EXISTS document_sequences_document_type_check;
  ALTER TABLE public.document_sequences ADD CONSTRAINT document_sequences_document_type_check CHECK (
    document_type IN (
      'quotation',
      'invoice',
      'payment',
      'credit_note',
      'purchase_bill',
      'vendor_payment',
      'expense',
      'project',
      'customer_adjustment',
      'vendor_return',
      'stock_dispatch',
      'cash_bank_movement'
    )
  );
END $$;

-- ---------------------------------------------------------------------------
-- 3. Non-destructive link column on existing 020 customer_order_adjustments
--    Enables double-counting prevention when an adjustment is backed by a CN.
--    Rows with credit_note_id IS NULL are standalone adjustments.
-- ---------------------------------------------------------------------------
ALTER TABLE public.customer_order_adjustments
  ADD COLUMN IF NOT EXISTS credit_note_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conname = 'fk_customer_order_adjustments_credit_note'
      AND conrelid = 'public.customer_order_adjustments'::regclass
  ) THEN
    ALTER TABLE public.customer_order_adjustments
      ADD CONSTRAINT fk_customer_order_adjustments_credit_note
      FOREIGN KEY (business_id, credit_note_id)
      REFERENCES public.credit_notes(business_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_customer_order_adjustments_inv_status
  ON public.customer_order_adjustments (business_id, invoice_id, status);

CREATE INDEX IF NOT EXISTS idx_customer_order_adjustments_credit_note
  ON public.customer_order_adjustments (business_id, credit_note_id)
  WHERE credit_note_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Forward-only rpc_create_business fix: pg_catalog.btrim + Stage 2 defaults
--    Preserves document_templates seeding and disabled-by-default optional modules.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_create_business(
  p_name TEXT,
  p_business_type TEXT DEFAULT 'general',
  p_country_code CHAR(2) DEFAULT 'US',
  p_timezone TEXT DEFAULT 'UTC',
  p_default_currency CHAR(3) DEFAULT 'USD',
  p_rounding_mode TEXT DEFAULT 'half_up'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_business_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a business';
  END IF;

  INSERT INTO public.businesses (
    name, business_type, country_code, timezone, default_currency, created_by
  ) VALUES (
    pg_catalog.btrim(p_name), p_business_type, p_country_code, p_timezone, p_default_currency, v_user_id
  ) RETURNING id INTO v_business_id;

  INSERT INTO public.business_settings (business_id, rounding_mode)
  VALUES (v_business_id, p_rounding_mode);

  INSERT INTO public.business_memberships (business_id, user_id, role_key, status)
  VALUES (v_business_id, v_user_id, 'owner', 'active');

  INSERT INTO public.business_modules (business_id, module_key, is_enabled, enabled_at)
  VALUES
    (v_business_id, 'core_crm_catalog', TRUE, pg_catalog.now()),
    (v_business_id, 'sales_invoices', TRUE, pg_catalog.now()),
    (v_business_id, 'sales_quotations', TRUE, pg_catalog.now()),
    (v_business_id, 'payments', TRUE, pg_catalog.now()),
    (v_business_id, 'purchases', TRUE, pg_catalog.now()),
    (v_business_id, 'expenses', TRUE, pg_catalog.now()),
    (v_business_id, 'projects', FALSE, NULL),
    (v_business_id, 'salespeople', FALSE, NULL),
    (v_business_id, 'employee_rbac', FALSE, NULL),
    (v_business_id, 'returns_warehouse', FALSE, NULL),
    (v_business_id, 'cash_bank', FALSE, NULL)
  ON CONFLICT (business_id, module_key) DO NOTHING;

  INSERT INTO public.units (business_id, name, symbol, precision_scale)
  VALUES
    (v_business_id, 'Piece', 'pcs', 0),
    (v_business_id, 'Hour', 'hr', 2),
    (v_business_id, 'Kilogram', 'kg', 3),
    (v_business_id, 'Square Foot', 'sq.ft', 2);

  INSERT INTO public.document_sequences (business_id, document_type, prefix, next_number, padding, reset_policy)
  VALUES
    (v_business_id, 'quotation', 'QT-', 1, 4, 'yearly'),
    (v_business_id, 'invoice', 'INV-', 1, 4, 'yearly'),
    (v_business_id, 'payment', 'PAY-', 1, 4, 'yearly'),
    (v_business_id, 'credit_note', 'CN-', 1, 4, 'yearly'),
    (v_business_id, 'purchase_bill', 'BILL-', 1, 4, 'yearly'),
    (v_business_id, 'vendor_payment', 'VPAY-', 1, 4, 'yearly'),
    (v_business_id, 'expense', 'EXP-', 1, 4, 'yearly'),
    (v_business_id, 'project', 'PRJ-', 1, 4, 'never'),
    (v_business_id, 'customer_adjustment', 'ADJ-', 1, 4, 'yearly'),
    (v_business_id, 'vendor_return', 'VRET-', 1, 4, 'yearly'),
    (v_business_id, 'stock_dispatch', 'DSP-', 1, 4, 'yearly'),
    (v_business_id, 'cash_bank_movement', 'CB-', 1, 4, 'yearly')
  ON CONFLICT (business_id, document_type) DO NOTHING;

  INSERT INTO public.document_templates (
    business_id, document_type, name, layout_key,
    header_config, footer_config,
    show_logo, show_letterhead, show_stamp, show_signature, is_default
  )
  VALUES
    (
      v_business_id, 'quotation', 'Default Quotation Template', 'classic_ledger',
      '{"customHeading":"","subtitleText":"","showTaxId":true,"showContact":true}'::jsonb,
      '{"footerText":"Thank you for considering our quotation.","showPageNumbers":true}'::jsonb,
      TRUE, FALSE, FALSE, FALSE, TRUE
    ),
    (
      v_business_id, 'invoice', 'Default Invoice Template', 'classic_ledger',
      '{"customHeading":"","subtitleText":"","showTaxId":true,"showContact":true}'::jsonb,
      '{"footerText":"Thank you for your business.","showPageNumbers":true}'::jsonb,
      TRUE, FALSE, FALSE, FALSE, TRUE
    );

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    v_business_id,
    v_user_id,
    'create_business',
    'businesses',
    v_business_id,
    pg_catalog.jsonb_build_object('name', pg_catalog.btrim(p_name), 'currency', p_default_currency)
  );

  RETURN v_business_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_business(TEXT, TEXT, CHAR, TEXT, CHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_create_business(TEXT, TEXT, CHAR, TEXT, CHAR, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Restore rpc_cancel_invoice guard (net payments, issued credit notes,
--    and posted 020 customer_order_adjustments) while keeping pg_catalog.btrim
-- ---------------------------------------------------------------------------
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
  v_active_adjustments BIGINT;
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
    COALESCE((
      SELECT SUM(pa.allocated_amount)
      FROM public.payment_allocations pa
      WHERE pa.business_id = p_business_id AND pa.invoice_id = p_invoice_id
    ), 0)
    - COALESCE((
      SELECT SUM(ra.refunded_amount)
      FROM public.refund_allocations ra
      JOIN public.payment_refunds pr
        ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
      WHERE ra.business_id = p_business_id
        AND ra.invoice_id = p_invoice_id
        AND pr.status = 'recorded'
    ), 0)
  INTO v_net_paid;

  SELECT COALESCE(SUM(cn.total_amount), 0) INTO v_credit_applied
  FROM public.credit_notes cn
  WHERE cn.business_id = p_business_id
    AND cn.invoice_id = p_invoice_id
    AND cn.status = 'issued';

  SELECT COUNT(*) INTO v_active_adjustments
  FROM public.customer_order_adjustments coa
  WHERE coa.business_id = p_business_id
    AND coa.invoice_id = p_invoice_id
    AND coa.status = 'posted';

  IF v_net_paid > 0 OR v_credit_applied > 0 OR v_active_adjustments > 0 THEN
    RAISE EXCEPTION 'Cannot cancel an invoice with active net payments, applied credit notes, or posted customer order adjustments. Refund/reverse payments, void credit notes, or void adjustments first.';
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

REVOKE ALL ON FUNCTION public.rpc_cancel_invoice(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_cancel_invoice(UUID, UUID, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. Reconciled v_invoice_balances (exact 15 Stage 3 columns + appended
--    adjustment_applied as column 16; security_invoker = true).
--    Subtracts standalone posted customer_order_adjustments where
--    credit_note_id IS NULL so credit-note-backed adjustments are never
--    double-counted.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_invoice_balances
WITH (security_invoker = true) AS
WITH alloc_totals AS (
  SELECT
    pa.business_id,
    pa.invoice_id,
    COALESCE(SUM(pa.allocated_amount), 0)::NUMERIC(22, 4) AS gross_paid
  FROM public.payment_allocations pa
  GROUP BY pa.business_id, pa.invoice_id
),
refund_totals AS (
  SELECT
    ra.business_id,
    ra.invoice_id,
    COALESCE(SUM(ra.refunded_amount), 0)::NUMERIC(22, 4) AS refunded_allocated
  FROM public.refund_allocations ra
  JOIN public.payment_refunds pr
    ON pr.id = ra.payment_refund_id AND pr.business_id = ra.business_id
  WHERE pr.status = 'recorded'
  GROUP BY ra.business_id, ra.invoice_id
),
credit_totals AS (
  SELECT
    cn.business_id,
    cn.invoice_id,
    COALESCE(SUM(cn.total_amount), 0)::NUMERIC(22, 4) AS credit_applied
  FROM public.credit_notes cn
  WHERE cn.status = 'issued' AND cn.invoice_id IS NOT NULL
  GROUP BY cn.business_id, cn.invoice_id
),
adjustment_totals AS (
  SELECT
    coa.business_id,
    coa.invoice_id,
    COALESCE(SUM(coa.customer_credit_amount), 0)::NUMERIC(22, 4) AS adjustment_applied
  FROM public.customer_order_adjustments coa
  WHERE coa.status = 'posted'
    AND coa.credit_note_id IS NULL
  GROUP BY coa.business_id, coa.invoice_id
),
calc AS (
  SELECT
    i.id AS invoice_id,
    i.business_id,
    i.document_number,
    i.status AS document_status,
    i.party_id,
    i.issue_date,
    i.due_date,
    i.transaction_currency,
    i.grand_total,
    COALESCE(at.gross_paid, 0)::NUMERIC(22, 4) AS gross_paid,
    COALESCE(rt.refunded_allocated, 0)::NUMERIC(22, 4) AS refunded_allocated,
    GREATEST(0, COALESCE(at.gross_paid, 0) - COALESCE(rt.refunded_allocated, 0))::NUMERIC(22, 4) AS net_amount_paid,
    COALESCE(ct.credit_applied, 0)::NUMERIC(22, 4) AS credit_applied,
    COALESCE(adt.adjustment_applied, 0)::NUMERIC(22, 4) AS adjustment_applied,
    CASE
      WHEN i.status = 'cancelled' THEN 0::NUMERIC(22, 4)
      ELSE GREATEST(
        0,
        i.grand_total
        - GREATEST(0, COALESCE(at.gross_paid, 0) - COALESCE(rt.refunded_allocated, 0))
        - COALESCE(ct.credit_applied, 0)
        - COALESCE(adt.adjustment_applied, 0)
      )::NUMERIC(22, 4)
    END AS balance_due
  FROM public.invoices i
  LEFT JOIN alloc_totals at ON at.invoice_id = i.id AND at.business_id = i.business_id
  LEFT JOIN refund_totals rt ON rt.invoice_id = i.id AND rt.business_id = i.business_id
  LEFT JOIN credit_totals ct ON ct.invoice_id = i.id AND ct.business_id = i.business_id
  LEFT JOIN adjustment_totals adt ON adt.invoice_id = i.id AND adt.business_id = i.business_id
)
SELECT
  calc.invoice_id,
  calc.business_id,
  calc.document_number,
  calc.document_status,
  calc.party_id,
  calc.issue_date,
  calc.due_date,
  calc.transaction_currency,
  calc.grand_total,
  calc.gross_paid,
  calc.refunded_allocated,
  calc.net_amount_paid,
  calc.credit_applied,
  calc.balance_due,
  CASE
    WHEN calc.document_status = 'cancelled' THEN 'cancelled'
    WHEN calc.document_status = 'draft' THEN 'draft'
    WHEN calc.balance_due <= 0 THEN 'paid'
    WHEN calc.due_date IS NOT NULL AND calc.due_date < CURRENT_DATE THEN 'overdue'
    WHEN (calc.net_amount_paid + calc.credit_applied + calc.adjustment_applied) > 0 THEN 'partially_paid'
    ELSE 'unpaid'
  END AS payment_status,
  calc.adjustment_applied
FROM calc;

-- ---------------------------------------------------------------------------
-- 7. Preserved v_purchase_bill_balances reading existing 020 vendor_return_cases
--    Maintains exact 15-column order of 020_returns_warehouse_cash_bank_integration.sql
--    and adds WITH (security_invoker = true).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_purchase_bill_balances
WITH (security_invoker = true) AS
WITH alloc_totals AS (
  SELECT
    vpa.business_id,
    vpa.purchase_bill_id,
    COALESCE(SUM(vpa.allocated_amount), 0)::NUMERIC(22, 4) AS gross_paid
  FROM public.vendor_payment_allocations vpa
  GROUP BY vpa.business_id, vpa.purchase_bill_id
),
refund_totals AS (
  SELECT
    vra.business_id,
    vra.purchase_bill_id,
    COALESCE(SUM(vra.refunded_amount), 0)::NUMERIC(22, 4) AS refunded_allocated
  FROM public.vendor_refund_allocations vra
  JOIN public.vendor_payment_refunds vpr
    ON vpr.id = vra.vendor_payment_refund_id AND vpr.business_id = vra.business_id
  WHERE vpr.status = 'recorded'
  GROUP BY vra.business_id, vra.purchase_bill_id
),
return_totals AS (
  SELECT
    vrc.business_id,
    vrc.purchase_bill_id,
    COALESCE(SUM(vrc.vendor_credit_amount), 0)::NUMERIC(22, 4) AS vendor_credit_applied
  FROM public.vendor_return_cases vrc
  WHERE vrc.disposition = 'accepted'
    AND vrc.status = 'posted'
    AND vrc.purchase_bill_id IS NOT NULL
  GROUP BY vrc.business_id, vrc.purchase_bill_id
),
calc AS (
  SELECT
    pb.id AS purchase_bill_id,
    pb.business_id,
    pb.document_number,
    pb.status AS document_status,
    pb.party_id,
    pb.issue_date,
    pb.due_date,
    pb.transaction_currency,
    pb.grand_total,
    COALESCE(at.gross_paid, 0)::NUMERIC(22, 4) AS gross_paid,
    COALESCE(rt.refunded_allocated, 0)::NUMERIC(22, 4) AS refunded_allocated,
    GREATEST(0, COALESCE(at.gross_paid, 0) - COALESCE(rt.refunded_allocated, 0))::NUMERIC(22, 4) AS net_amount_paid,
    COALESCE(vrt.vendor_credit_applied, 0)::NUMERIC(22, 4) AS vendor_credit_applied,
    CASE
      WHEN pb.status = 'cancelled' THEN 0::NUMERIC(22, 4)
      ELSE GREATEST(
        0,
        pb.grand_total
        - GREATEST(0, COALESCE(at.gross_paid, 0) - COALESCE(rt.refunded_allocated, 0))
        - COALESCE(vrt.vendor_credit_applied, 0)
      )::NUMERIC(22, 4)
    END AS balance_due
  FROM public.purchase_bills pb
  LEFT JOIN alloc_totals at ON at.purchase_bill_id = pb.id AND at.business_id = pb.business_id
  LEFT JOIN refund_totals rt ON rt.purchase_bill_id = pb.id AND rt.business_id = pb.business_id
  LEFT JOIN return_totals vrt ON vrt.purchase_bill_id = pb.id AND vrt.business_id = pb.business_id
)
SELECT
  calc.purchase_bill_id,
  calc.business_id,
  calc.document_number,
  calc.document_status,
  calc.party_id,
  calc.issue_date,
  calc.due_date,
  calc.transaction_currency,
  calc.grand_total,
  calc.gross_paid,
  calc.refunded_allocated,
  calc.net_amount_paid,
  calc.balance_due,
  CASE
    WHEN calc.document_status = 'cancelled' THEN 'cancelled'
    WHEN calc.document_status = 'draft' THEN 'draft'
    WHEN calc.balance_due <= 0 THEN 'paid'
    WHEN calc.due_date IS NOT NULL AND calc.due_date < CURRENT_DATE THEN 'overdue'
    WHEN (calc.net_amount_paid + calc.vendor_credit_applied) > 0 THEN 'partially_paid'
    ELSE 'unpaid'
  END AS payment_status,
  calc.vendor_credit_applied
FROM calc;

-- ---------------------------------------------------------------------------
-- 8. Reconciled rpc_link_cash_bank_source (matches 021_fix_expense_cash_bank_source_link.sql)
--    Uses canonical expenses.total_amount and existing 020 cash_bank_source_links.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_link_cash_bank_source(
  p_business_id UUID,
  p_source_type TEXT,
  p_source_id UUID,
  p_account_id UUID
)
RETURNS public.cash_bank_movements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.cash_bank_accounts;
  v_row public.cash_bank_movements;
  v_amount NUMERIC(22, 4);
  v_date DATE;
  v_currency CHAR(3);
  v_table TEXT;
  v_amount_col TEXT;
  v_date_col TEXT;
  v_movement_type TEXT;
  v_link public.cash_bank_source_links;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to link financial sources.';
  END IF;

  CASE p_source_type
    WHEN 'customer_payment' THEN v_table := 'payments'; v_amount_col := 'amount'; v_date_col := 'payment_date'; v_movement_type := 'customer_receipt';
    WHEN 'customer_refund' THEN v_table := 'payment_refunds'; v_amount_col := 'amount'; v_date_col := 'refund_date'; v_movement_type := 'customer_refund';
    WHEN 'vendor_payment' THEN v_table := 'vendor_payments'; v_amount_col := 'amount'; v_date_col := 'payment_date'; v_movement_type := 'vendor_payment';
    WHEN 'vendor_refund' THEN v_table := 'vendor_payment_refunds'; v_amount_col := 'amount'; v_date_col := 'refund_date'; v_movement_type := 'vendor_refund';
    WHEN 'expense' THEN v_table := 'expenses'; v_amount_col := 'total_amount'; v_date_col := 'expense_date'; v_movement_type := 'expense';
    ELSE RAISE EXCEPTION 'Unsupported cash source type.';
  END CASE;

  IF p_source_type = 'customer_refund' THEN
    SELECT pr.amount, pr.refund_date, p.transaction_currency
    INTO v_amount, v_date, v_currency
    FROM public.payment_refunds pr
    JOIN public.payments p ON p.id = pr.original_payment_id AND p.business_id = pr.business_id
    WHERE pr.business_id = p_business_id AND pr.id = p_source_id AND pr.status = 'recorded';
  ELSIF p_source_type = 'vendor_refund' THEN
    SELECT vr.amount, vr.refund_date, vp.transaction_currency
    INTO v_amount, v_date, v_currency
    FROM public.vendor_payment_refunds vr
    JOIN public.vendor_payments vp ON vp.id = vr.original_vendor_payment_id AND vp.business_id = vr.business_id
    WHERE vr.business_id = p_business_id AND vr.id = p_source_id AND vr.status = 'recorded';
  ELSIF p_source_type IN ('customer_payment', 'vendor_payment') THEN
    EXECUTE pg_catalog.format(
      'SELECT %I::NUMERIC(22,4), %I::DATE, transaction_currency::CHAR(3) FROM public.%I WHERE business_id = $1 AND id = $2 AND status IN (''recorded'', ''reversed'')',
      v_amount_col, v_date_col, v_table
    ) INTO v_amount, v_date, v_currency USING p_business_id, p_source_id;
  ELSE
    EXECUTE pg_catalog.format(
      'SELECT %I::NUMERIC(22,4), %I::DATE, transaction_currency::CHAR(3) FROM public.%I WHERE business_id = $1 AND id = $2 AND status = ''recorded''',
      v_amount_col, v_date_col, v_table
    ) INTO v_amount, v_date, v_currency USING p_business_id, p_source_id;
  END IF;

  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'Recorded source transaction was not found or has no positive amount.';
  END IF;

  SELECT * INTO v_link
  FROM public.cash_bank_source_links
  WHERE business_id = p_business_id
    AND source_type = p_source_type
    AND source_id = p_source_id;

  IF FOUND THEN
    IF v_link.account_id <> p_account_id THEN
      RAISE EXCEPTION 'This source transaction is already linked to a different cash/bank account.';
    END IF;
    SELECT * INTO v_row
    FROM public.cash_bank_movements
    WHERE business_id = p_business_id AND id = v_link.movement_id;
    RETURN v_row;
  END IF;

  SELECT * INTO v_account
  FROM public.cash_bank_accounts
  WHERE business_id = p_business_id AND id = p_account_id AND is_active;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active cash/bank account not found in this business.';
  END IF;

  IF v_currency IS NULL OR v_currency <> v_account.currency THEN
    RAISE EXCEPTION 'Source transaction currency does not match the selected cash/bank account.';
  END IF;

  v_row := public.rpc_record_cash_bank_movement(
    p_business_id,
    p_account_id,
    v_movement_type,
    v_date,
    v_amount,
    'Linked source: ' || p_source_type || ' ' || p_source_id::TEXT,
    p_source_id::TEXT,
    'source:' || p_source_type || ':' || p_source_id::TEXT
  );

  INSERT INTO public.cash_bank_source_links (
    business_id, source_type, source_id, account_id, movement_id, created_by
  ) VALUES (
    p_business_id, p_source_type, p_source_id, p_account_id, v_row.id, auth.uid()
  );

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id,
    auth.uid(),
    'link_cash_bank_source',
    'cash_bank_source_links',
    v_row.id,
    pg_catalog.jsonb_build_object(
      'source_type', p_source_type,
      'source_id', p_source_id,
      'account_id', p_account_id
    )
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_link_cash_bank_source(UUID, TEXT, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_link_cash_bank_source(UUID, TEXT, UUID, UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- 9. Additive derived cash/bank account balances view (reads 019 columns)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_cash_bank_account_balances
WITH (security_invoker = true) AS
SELECT
  a.business_id,
  a.id AS account_id,
  a.name,
  a.account_type,
  a.currency,
  a.opening_balance,
  COALESCE(SUM(
    CASE
      WHEN m.status <> 'posted' OR m.id IS NULL THEN 0::NUMERIC(22, 4)
      WHEN m.movement_type IN ('customer_receipt', 'vendor_refund', 'deposit', 'transfer_in') THEN m.amount
      WHEN m.movement_type IN ('customer_refund', 'vendor_payment', 'expense', 'withdrawal', 'transfer_out') THEN -m.amount
      ELSE 0::NUMERIC(22, 4)
    END
  ), 0)::NUMERIC(22, 4) AS movement_net,
  (a.opening_balance + COALESCE(SUM(
    CASE
      WHEN m.status <> 'posted' OR m.id IS NULL THEN 0::NUMERIC(22, 4)
      WHEN m.movement_type IN ('customer_receipt', 'vendor_refund', 'deposit', 'transfer_in') THEN m.amount
      WHEN m.movement_type IN ('customer_refund', 'vendor_payment', 'expense', 'withdrawal', 'transfer_out') THEN -m.amount
      ELSE 0::NUMERIC(22, 4)
    END
  ), 0))::NUMERIC(22, 4) AS current_balance
FROM public.cash_bank_accounts a
LEFT JOIN public.cash_bank_movements m
  ON m.business_id = a.business_id AND m.account_id = a.id
GROUP BY a.business_id, a.id, a.name, a.account_type, a.currency, a.opening_balance;

-- ---------------------------------------------------------------------------
-- 10. Additive stock dispatches & warehouse/COGS views referencing existing
--     020 warehouses & inventory_movements columns (quantity, unit_cost, status)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stock_dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT NOT NULL,
  invoice_id UUID NOT NULL,
  warehouse_id UUID NOT NULL,
  dispatch_date DATE NOT NULL DEFAULT CURRENT_DATE,
  total_cogs_base NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (total_cogs_base >= 0),
  notes TEXT,
  client_request_id TEXT,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, document_number),
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, warehouse_id) REFERENCES public.warehouses(business_id, id) ON DELETE RESTRICT,
  CHECK (
    (status = 'posted' AND voided_at IS NULL AND void_reason IS NULL)
    OR (status = 'voided' AND voided_at IS NOT NULL AND pg_catalog.char_length(pg_catalog.btrim(COALESCE(void_reason, ''))) > 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_dispatches_request
  ON public.stock_dispatches (business_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.stock_dispatch_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  dispatch_id UUID NOT NULL,
  invoice_item_id UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity NUMERIC(22, 4) NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  cogs_total NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (cogs_total >= 0),
  inventory_movement_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, dispatch_id) REFERENCES public.stock_dispatches(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, invoice_item_id) REFERENCES public.invoice_items(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, inventory_movement_id) REFERENCES public.inventory_movements(business_id, id) ON DELETE RESTRICT
);

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_dispatches', 'stock_dispatch_items'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE pg_catalog.format('CREATE POLICY %I ON public.%I FOR SELECT USING (public.auth_has_business_access(business_id))', t || '_select', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON public.%I', t || '_insert', t);
    EXECUTE pg_catalog.format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (FALSE)', t || '_insert', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON public.%I', t || '_update', t);
    EXECUTE pg_catalog.format('CREATE POLICY %I ON public.%I FOR UPDATE USING (FALSE) WITH CHECK (FALSE)', t || '_update', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON public.%I', t || '_delete', t);
    EXECUTE pg_catalog.format('CREATE POLICY %I ON public.%I FOR DELETE USING (FALSE)', t || '_delete', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE public.%I TO authenticated', t);
  END LOOP;
END $$;

CREATE OR REPLACE VIEW public.v_warehouse_stock_balances
WITH (security_invoker = true) AS
WITH signed_moves AS (
  SELECT
    im.business_id,
    im.warehouse_id,
    im.product_id,
    CASE
      WHEN im.movement_type IN ('opening', 'receipt', 'transfer_in', 'adjustment_in') THEN im.quantity
      WHEN im.movement_type IN ('issue', 'transfer_out', 'adjustment_out') THEN -im.quantity
      ELSE 0::NUMERIC(22, 4)
    END AS qty_delta,
    CASE
      WHEN im.movement_type IN ('opening', 'receipt', 'transfer_in', 'adjustment_in') THEN (im.quantity * im.unit_cost)
      WHEN im.movement_type IN ('issue', 'transfer_out', 'adjustment_out') THEN -(im.quantity * im.unit_cost)
      ELSE 0::NUMERIC(22, 4)
    END AS value_delta
  FROM public.inventory_movements im
  WHERE im.status = 'posted'
)
SELECT
  sm.business_id,
  sm.warehouse_id,
  w.name AS warehouse_name,
  sm.product_id,
  p.name AS product_name,
  p.sku,
  SUM(sm.qty_delta)::NUMERIC(22, 4) AS quantity_on_hand,
  CASE
    WHEN SUM(sm.qty_delta) > 0 THEN GREATEST(0, SUM(sm.value_delta) / SUM(sm.qty_delta))::NUMERIC(22, 4)
    ELSE 0::NUMERIC(22, 4)
  END AS avg_unit_cost,
  GREATEST(0, SUM(sm.value_delta))::NUMERIC(22, 4) AS inventory_value
FROM signed_moves sm
JOIN public.warehouses w ON w.business_id = sm.business_id AND w.id = sm.warehouse_id
JOIN public.products p ON p.business_id = sm.business_id AND p.id = sm.product_id
GROUP BY sm.business_id, sm.warehouse_id, w.name, sm.product_id, p.name, p.sku;

CREATE OR REPLACE VIEW public.v_sales_cogs_summary
WITH (security_invoker = true) AS
SELECT
  sd.business_id,
  sd.id AS dispatch_id,
  sd.document_number,
  sd.invoice_id,
  sd.warehouse_id,
  sd.dispatch_date,
  sd.total_cogs_base,
  sd.status
FROM public.stock_dispatches sd
WHERE sd.status = 'posted';

-- ---------------------------------------------------------------------------
-- 11. Additive RPCs for stock dispatch & voiding (write into 020 inventory_movements)
-- ---------------------------------------------------------------------------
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
    WHERE business_id = p_business_id AND client_request_id = pg_catalog.btrim(p_client_request_id);
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  SELECT * INTO v_inv
  FROM public.invoices
  WHERE business_id = p_business_id AND id = p_invoice_id AND status = 'issued';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Issued invoice not found in this business.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses
    WHERE business_id = p_business_id AND id = p_warehouse_id AND is_active
  ) THEN
    RAISE EXCEPTION 'Active warehouse not found in this business.';
  END IF;

  IF pg_catalog.jsonb_typeof(p_items) <> 'array' OR pg_catalog.jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one dispatch line item is required.';
  END IF;

  v_doc_number := public.next_document_number(p_business_id, 'stock_dispatch');

  INSERT INTO public.stock_dispatches (
    business_id, document_number, invoice_id, warehouse_id, dispatch_date,
    total_cogs_base, notes, client_request_id, status, created_by
  ) VALUES (
    p_business_id, v_doc_number, p_invoice_id, p_warehouse_id, COALESCE(p_dispatch_date, CURRENT_DATE),
    0, NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), NULLIF(pg_catalog.btrim(COALESCE(p_client_request_id, '')), ''),
    'posted', auth.uid()
  ) RETURNING * INTO v_dispatch;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    v_inv_item_id := (v_item ->> 'invoice_item_id')::UUID;
    v_product_id := (v_item ->> 'product_id')::UUID;
    v_qty := (v_item ->> 'quantity')::NUMERIC(22, 4);

    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Dispatch quantity must be greater than zero.';
    END IF;

    SELECT COALESCE(sb.quantity_on_hand, 0), COALESCE(sb.avg_unit_cost, 0)
    INTO v_on_hand, v_avg_cost
    FROM public.v_warehouse_stock_balances sb
    WHERE sb.business_id = p_business_id
      AND sb.warehouse_id = p_warehouse_id
      AND sb.product_id = v_product_id;

    IF COALESCE(v_on_hand, 0) < v_qty THEN
      RAISE EXCEPTION 'Insufficient stock on hand (% available, % requested).', COALESCE(v_on_hand, 0), v_qty;
    END IF;

    v_line_cogs := pg_catalog.round(v_qty * COALESCE(v_avg_cost, 0), 4);
    v_total_cogs := v_total_cogs + v_line_cogs;

    INSERT INTO public.inventory_movements (
      business_id, warehouse_id, product_id, movement_type, quantity, unit_cost,
      movement_date, source_type, source_id, reason, status, created_by
    ) VALUES (
      p_business_id, p_warehouse_id, v_product_id, 'issue', v_qty, COALESCE(v_avg_cost, 0),
      COALESCE(p_dispatch_date, CURRENT_DATE), 'stock_dispatch', v_dispatch.id,
      'Stock dispatch ' || v_doc_number || ' for invoice ' || v_inv.document_number,
      'posted', auth.uid()
    ) RETURNING id INTO v_move_id;

    INSERT INTO public.stock_dispatch_items (
      business_id, dispatch_id, invoice_item_id, product_id, quantity, unit_cost, cogs_total, inventory_movement_id
    ) VALUES (
      p_business_id, v_dispatch.id, v_inv_item_id, v_product_id, v_qty, COALESCE(v_avg_cost, 0), v_line_cogs, v_move_id
    );
  END LOOP;

  UPDATE public.stock_dispatches
  SET total_cogs_base = v_total_cogs,
      updated_at = pg_catalog.now()
  WHERE id = v_dispatch.id
  RETURNING * INTO v_dispatch;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'create_stock_dispatch', 'stock_dispatches', v_dispatch.id,
    pg_catalog.jsonb_build_object('document_number', v_doc_number, 'invoice_id', p_invoice_id, 'total_cogs_base', v_total_cogs)
  );

  RETURN v_dispatch;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_stock_dispatch(UUID, UUID, UUID, DATE, JSONB, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_create_stock_dispatch(UUID, UUID, UUID, DATE, JSONB, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_void_stock_dispatch(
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
  v_clean_reason TEXT := pg_catalog.btrim(COALESCE(p_reason, ''));
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to void stock dispatches.';
  END IF;
  IF pg_catalog.char_length(v_clean_reason) = 0 THEN
    RAISE EXCEPTION 'Void reason is required.';
  END IF;

  SELECT * INTO v_dispatch
  FROM public.stock_dispatches
  WHERE business_id = p_business_id AND id = p_dispatch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stock dispatch not found.';
  END IF;
  IF v_dispatch.status <> 'posted' THEN
    RAISE EXCEPTION 'Stock dispatch is already voided.';
  END IF;

  UPDATE public.inventory_movements im
  SET status = 'voided',
      void_reason = 'Dispatch ' || v_dispatch.document_number || ' voided: ' || v_clean_reason,
      voided_at = pg_catalog.now()
  FROM public.stock_dispatch_items sdi
  WHERE sdi.business_id = p_business_id
    AND sdi.dispatch_id = p_dispatch_id
    AND im.business_id = p_business_id
    AND im.id = sdi.inventory_movement_id
    AND im.status = 'posted';

  UPDATE public.stock_dispatches
  SET status = 'voided',
      voided_at = pg_catalog.now(),
      void_reason = v_clean_reason,
      updated_at = pg_catalog.now()
  WHERE id = p_dispatch_id
  RETURNING * INTO v_dispatch;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'void_stock_dispatch', 'stock_dispatches', v_dispatch.id,
    pg_catalog.jsonb_build_object('document_number', v_dispatch.document_number, 'reason', v_clean_reason)
  );

  RETURN v_dispatch;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_void_stock_dispatch(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_void_stock_dispatch(UUID, UUID, TEXT) TO authenticated;
