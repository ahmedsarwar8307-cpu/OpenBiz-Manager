-- OpenBiz Manager — Stage 2 Refinement Migration 007
-- 1. Support Unregistered / One-Time Recipients on Quotations and Invoices
--    without automatic permanent customer creation, with immutable issuance
--    snapshots, full quote-to-invoice carryover, and explicit "Save as Customer".
-- 2. Expand Document Templates with per-document-type Signature, Header/Footer,
--    Page Margin (mm), and Stamp/Signature Placement configuration.

-- ---------------------------------------------------------------------------
-- Part A: Quotations & Invoices nullable party_id + recipient_snapshot
-- ---------------------------------------------------------------------------
ALTER TABLE public.quotations
  ALTER COLUMN party_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS recipient_snapshot JSONB;

ALTER TABLE public.quotations
  DROP CONSTRAINT IF EXISTS chk_quotations_party_or_recipient;
ALTER TABLE public.quotations
  ADD CONSTRAINT chk_quotations_party_or_recipient
  CHECK (
    party_id IS NOT NULL
    OR (
      recipient_snapshot IS NOT NULL
      AND pg_catalog.char_length(pg_catalog.btrim(COALESCE(recipient_snapshot->>'displayName', ''))) > 0
    )
  );

ALTER TABLE public.invoices
  ALTER COLUMN party_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS recipient_snapshot JSONB;

ALTER TABLE public.invoices
  DROP CONSTRAINT IF EXISTS chk_invoices_party_or_recipient;
ALTER TABLE public.invoices
  ADD CONSTRAINT chk_invoices_party_or_recipient
  CHECK (
    party_id IS NOT NULL
    OR (
      recipient_snapshot IS NOT NULL
      AND pg_catalog.char_length(pg_catalog.btrim(COALESCE(recipient_snapshot->>'displayName', ''))) > 0
    )
  );

-- ---------------------------------------------------------------------------
-- Part B: Business Branding & Document Identity Template Controls
-- ---------------------------------------------------------------------------
ALTER TABLE public.document_templates
  ADD COLUMN IF NOT EXISTS show_signature BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS margin_top_mm NUMERIC(5, 2) NOT NULL DEFAULT 15 CHECK (margin_top_mm BETWEEN 5 AND 50),
  ADD COLUMN IF NOT EXISTS margin_right_mm NUMERIC(5, 2) NOT NULL DEFAULT 15 CHECK (margin_right_mm BETWEEN 5 AND 50),
  ADD COLUMN IF NOT EXISTS margin_bottom_mm NUMERIC(5, 2) NOT NULL DEFAULT 15 CHECK (margin_bottom_mm BETWEEN 5 AND 50),
  ADD COLUMN IF NOT EXISTS margin_left_mm NUMERIC(5, 2) NOT NULL DEFAULT 15 CHECK (margin_left_mm BETWEEN 5 AND 50),
  ADD COLUMN IF NOT EXISTS stamp_placement TEXT NOT NULL DEFAULT 'totals_left' CHECK (
    stamp_placement IN ('totals_left', 'totals_right', 'footer_left', 'footer_right')
  ),
  ADD COLUMN IF NOT EXISTS signature_placement TEXT NOT NULL DEFAULT 'totals_right' CHECK (
    signature_placement IN ('totals_left', 'totals_right', 'footer_left', 'footer_right')
  );

-- Ensure each existing business has default quotation & invoice templates
INSERT INTO public.document_templates (
  business_id, document_type, name, layout_key,
  header_config, footer_config,
  show_logo, show_letterhead, show_stamp, show_signature, is_default
)
SELECT
  b.id,
  'quotation',
  'Default Quotation Template',
  'classic_ledger',
  '{"customHeading":"","subtitleText":"","showTaxId":true,"showContact":true}'::jsonb,
  '{"footerText":"Thank you for considering our quotation.","showPageNumbers":true}'::jsonb,
  TRUE, FALSE, FALSE, FALSE, TRUE
FROM public.businesses b
WHERE NOT EXISTS (
  SELECT 1 FROM public.document_templates dt
  WHERE dt.business_id = b.id AND dt.document_type = 'quotation' AND dt.is_default = TRUE
);

INSERT INTO public.document_templates (
  business_id, document_type, name, layout_key,
  header_config, footer_config,
  show_logo, show_letterhead, show_stamp, show_signature, is_default
)
SELECT
  b.id,
  'invoice',
  'Default Invoice Template',
  'classic_ledger',
  '{"customHeading":"","subtitleText":"","showTaxId":true,"showContact":true}'::jsonb,
  '{"footerText":"Thank you for your business.","showPageNumbers":true}'::jsonb,
  TRUE, FALSE, FALSE, FALSE, TRUE
FROM public.businesses b
WHERE NOT EXISTS (
  SELECT 1 FROM public.document_templates dt
  WHERE dt.business_id = b.id AND dt.document_type = 'invoice' AND dt.is_default = TRUE
);

-- Update rpc_create_business to also seed default quotation & invoice templates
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
    (v_business_id, 'employee_rbac', FALSE, NULL);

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
    (v_business_id, 'project', 'PRJ-', 1, 4, 'never');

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

-- ---------------------------------------------------------------------------
-- Part C: Update Immutability Trigger & Snapshot Functions for One-Time Clients
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_locked_document_mutation()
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
      RAISE EXCEPTION 'Issued/locked % cannot be deleted. Cancel it with an audit reason instead.', TG_TABLE_NAME;
    END IF;
    RETURN OLD;
  END IF;

  -- Allow internal RPC transitions (issuance lock, quote conversion link, cancellation, save-as-customer link)
  IF v_internal = 'true' THEN
    RETURN NEW;
  END IF;

  IF OLD.locked_at IS NOT NULL THEN
    -- On locked quotations, allow non-financial workflow status updates only (issued -> sent/accepted/rejected/expired/cancelled)
    IF TG_TABLE_NAME = 'quotations'
      AND NEW.status IN ('issued', 'sent', 'accepted', 'rejected', 'expired', 'cancelled')
      AND OLD.status <> 'cancelled'
      AND NEW.document_number IS NOT DISTINCT FROM OLD.document_number
      AND NEW.party_id IS NOT DISTINCT FROM OLD.party_id
      AND NEW.salesperson_id IS NOT DISTINCT FROM OLD.salesperson_id
      AND NEW.issue_date IS NOT DISTINCT FROM OLD.issue_date
      AND NEW.expiry_date IS NOT DISTINCT FROM OLD.expiry_date
      AND NEW.transaction_currency IS NOT DISTINCT FROM OLD.transaction_currency
      AND NEW.base_currency IS NOT DISTINCT FROM OLD.base_currency
      AND NEW.exchange_rate IS NOT DISTINCT FROM OLD.exchange_rate
      AND NEW.subtotal IS NOT DISTINCT FROM OLD.subtotal
      AND NEW.discount_total IS NOT DISTINCT FROM OLD.discount_total
      AND NEW.tax_total IS NOT DISTINCT FROM OLD.tax_total
      AND NEW.grand_total IS NOT DISTINCT FROM OLD.grand_total
      AND NEW.base_grand_total IS NOT DISTINCT FROM OLD.base_grand_total
      AND NEW.business_snapshot IS NOT DISTINCT FROM OLD.business_snapshot
      AND NEW.party_snapshot IS NOT DISTINCT FROM OLD.party_snapshot
      AND NEW.recipient_snapshot IS NOT DISTINCT FROM OLD.recipient_snapshot
      AND NEW.converted_invoice_id IS NOT DISTINCT FROM OLD.converted_invoice_id
      AND NEW.locked_at IS NOT DISTINCT FROM OLD.locked_at
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Issued/locked % financial fields and snapshots are immutable.', TG_TABLE_NAME;
  END IF;

  -- Prevent bypassing rpc_issue_* by directly setting status <> 'draft' or locked_at
  IF NEW.status <> 'draft' OR NEW.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Use the atomic issuance function to issue %.', TG_TABLE_NAME;
  END IF;

  RETURN NEW;
END;
$$;

DROP FUNCTION IF EXISTS public._build_document_snapshots(UUID, UUID);
CREATE OR REPLACE FUNCTION public._build_document_snapshots(
  p_business_id UUID,
  p_party_id UUID,
  p_recipient_snapshot JSONB DEFAULT NULL
)
RETURNS TABLE(business_snap JSONB, party_snap JSONB)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz RECORD;
  v_set RECORD;
  v_party RECORD;
  v_addr RECORD;
  v_display_name TEXT;
BEGIN
  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;
  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;

  business_snap := pg_catalog.jsonb_build_object(
    'name', v_biz.name,
    'legalName', v_biz.legal_name,
    'email', v_biz.email,
    'phone', v_biz.phone,
    'website', v_biz.website,
    'taxRegistrationNo', v_biz.tax_registration_no,
    'countryCode', v_biz.country_code,
    'addressLine1', v_set.address_line1,
    'city', v_set.city,
    'postalCode', v_set.postal_code
  );

  IF p_party_id IS NOT NULL THEN
    SELECT * INTO v_party FROM public.parties p WHERE p.id = p_party_id AND p.business_id = p_business_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected customer not found in active business.';
    END IF;
    SELECT * INTO v_addr
    FROM public.party_addresses pa
    WHERE pa.business_id = p_business_id AND pa.party_id = p_party_id
    ORDER BY pa.is_default DESC, pa.created_at ASC
    LIMIT 1;

    party_snap := pg_catalog.jsonb_build_object(
      'id', v_party.id,
      'displayName', v_party.display_name,
      'legalName', v_party.legal_name,
      'email', v_party.email,
      'phone', v_party.phone,
      'taxId', v_party.tax_id,
      'paymentTermsDays', v_party.payment_terms_days,
      'billingAddress', CASE
        WHEN v_addr.id IS NOT NULL THEN pg_catalog.concat_ws(', ', v_addr.line1, v_addr.city, v_addr.postal_code, v_addr.country_code)
        ELSE NULL
      END,
      'isOneTimeRecipient', FALSE
    );
  ELSE
    v_display_name := pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'displayName', ''));
    IF pg_catalog.char_length(v_display_name) = 0 THEN
      RAISE EXCEPTION 'Recipient name is required before issuing a document.';
    END IF;

    party_snap := pg_catalog.jsonb_build_object(
      'id', NULL,
      'displayName', v_display_name,
      'legalName', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'legalName', '')), ''),
      'email', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'email', '')), ''),
      'phone', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'phone', '')), ''),
      'taxId', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'taxId', '')), ''),
      'paymentTermsDays', 30,
      'billingAddress', NULLIF(pg_catalog.btrim(COALESCE(p_recipient_snapshot->>'billingAddress', '')), ''),
      'isOneTimeRecipient', TRUE
    );
  END IF;

  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_issue_quotation(
  p_business_id UUID,
  p_quotation_id UUID
)
RETURNS public.quotations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_q public.quotations;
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
  v_ver INT;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to issue quotations in this business.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'sales_quotations') THEN
    RAISE EXCEPTION 'Quotations module is disabled for this business.';
  END IF;

  SELECT * INTO v_q
  FROM public.quotations q
  WHERE q.id = p_quotation_id AND q.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quotation not found.';
  END IF;
  IF v_q.status <> 'draft' OR v_q.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only draft quotations can be issued.';
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_q.transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_q.base_currency;

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);

  FOR v_item IN
    SELECT * FROM public.quotation_items qi
    WHERE qi.business_id = p_business_id AND qi.quotation_id = p_quotation_id
    ORDER BY qi.line_order ASC
  LOOP
    v_count := v_count + 1;
    v_gross := v_item.quantity * v_item.unit_price;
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

    UPDATE public.quotation_items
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
    RAISE EXCEPTION 'Quotation must have at least one line item before issuance.';
  END IF;

  v_doc_no := public.next_document_number(p_business_id, 'quotation');
  SELECT s.business_snap, s.party_snap INTO v_biz_snap, v_party_snap
  FROM public._build_document_snapshots(p_business_id, v_q.party_id, v_q.recipient_snapshot) s;

  UPDATE public.quotations
  SET document_number = v_doc_no,
      status = 'issued',
      subtotal = public.round_currency(v_sum_sub, v_tx_decimals, v_set.rounding_mode),
      discount_total = public.round_currency(v_sum_disc, v_tx_decimals, v_set.rounding_mode),
      tax_total = public.round_currency(v_sum_tax, v_tx_decimals, v_set.rounding_mode),
      grand_total = public.round_currency(v_sum_tot, v_tx_decimals, v_set.rounding_mode),
      base_grand_total = public.round_currency(v_sum_tot * v_q.exchange_rate, v_base_decimals, v_set.rounding_mode),
      business_snapshot = v_biz_snap,
      party_snapshot = v_party_snap,
      locked_at = pg_catalog.now()
  WHERE id = p_quotation_id
  RETURNING * INTO v_q;

  DELETE FROM public.document_tax_lines
  WHERE business_id = p_business_id AND document_type = 'quotation' AND document_id = p_quotation_id;

  INSERT INTO public.document_tax_lines (
    business_id, document_type, document_id, tax_rate_id, tax_name, tax_type, rate_percent, taxable_amount, tax_amount
  )
  SELECT
    p_business_id,
    'quotation',
    p_quotation_id,
    qi.tax_rate_id,
    COALESCE(qi.tax_rate_name, 'Tax'),
    qi.tax_type,
    qi.tax_rate_percent,
    public.round_currency(SUM(qi.line_subtotal), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(qi.line_tax_amount), v_tx_decimals, v_set.rounding_mode)
  FROM public.quotation_items qi
  WHERE qi.business_id = p_business_id AND qi.quotation_id = p_quotation_id AND qi.tax_rate_percent > 0
  GROUP BY qi.tax_rate_id, qi.tax_rate_name, qi.tax_type, qi.tax_rate_percent;

  SELECT COALESCE(MAX(dv.version_number), 0) + 1 INTO v_ver
  FROM public.document_versions dv
  WHERE dv.business_id = p_business_id AND dv.document_type = 'quotation' AND dv.document_id = p_quotation_id;

  INSERT INTO public.document_versions (
    business_id, document_type, document_id, version_number, event_type, snapshot_json, created_by
  ) VALUES (
    p_business_id, 'quotation', p_quotation_id, v_ver, 'issued', pg_catalog.to_jsonb(v_q), auth.uid()
  );

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id,
    auth.uid(),
    'issue_quotation',
    'quotations',
    p_quotation_id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'grand_total', v_q.grand_total, 'currency', v_q.transaction_currency)
  );

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);
  RETURN v_q;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_issue_invoice(
  p_business_id UUID,
  p_invoice_id UUID
)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv public.invoices;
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
  v_ver INT;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to issue invoices in this business.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'sales_invoices') THEN
    RAISE EXCEPTION 'Invoices module is disabled for this business.';
  END IF;

  SELECT * INTO v_inv
  FROM public.invoices i
  WHERE i.id = p_invoice_id AND i.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found.';
  END IF;
  IF v_inv.status <> 'draft' OR v_inv.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only draft invoices can be issued.';
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_tx_decimals
  FROM public.currencies c WHERE c.code = v_inv.transaction_currency;
  SELECT c.decimal_places INTO v_base_decimals
  FROM public.currencies c WHERE c.code = v_inv.base_currency;

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);

  FOR v_item IN
    SELECT * FROM public.invoice_items ii
    WHERE ii.business_id = p_business_id AND ii.invoice_id = p_invoice_id
    ORDER BY ii.line_order ASC
  LOOP
    v_count := v_count + 1;
    v_gross := v_item.quantity * v_item.unit_price;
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

    UPDATE public.invoice_items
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
    RAISE EXCEPTION 'Invoice must have at least one line item before issuance.';
  END IF;

  v_doc_no := public.next_document_number(p_business_id, 'invoice');
  SELECT s.business_snap, s.party_snap INTO v_biz_snap, v_party_snap
  FROM public._build_document_snapshots(p_business_id, v_inv.party_id, v_inv.recipient_snapshot) s;

  UPDATE public.invoices
  SET document_number = v_doc_no,
      status = 'issued',
      subtotal = public.round_currency(v_sum_sub, v_tx_decimals, v_set.rounding_mode),
      discount_total = public.round_currency(v_sum_disc, v_tx_decimals, v_set.rounding_mode),
      tax_total = public.round_currency(v_sum_tax, v_tx_decimals, v_set.rounding_mode),
      grand_total = public.round_currency(v_sum_tot, v_tx_decimals, v_set.rounding_mode),
      base_grand_total = public.round_currency(v_sum_tot * v_inv.exchange_rate, v_base_decimals, v_set.rounding_mode),
      business_snapshot = v_biz_snap,
      party_snapshot = v_party_snap,
      locked_at = pg_catalog.now()
  WHERE id = p_invoice_id
  RETURNING * INTO v_inv;

  DELETE FROM public.document_tax_lines
  WHERE business_id = p_business_id AND document_type = 'invoice' AND document_id = p_invoice_id;

  INSERT INTO public.document_tax_lines (
    business_id, document_type, document_id, tax_rate_id, tax_name, tax_type, rate_percent, taxable_amount, tax_amount
  )
  SELECT
    p_business_id,
    'invoice',
    p_invoice_id,
    ii.tax_rate_id,
    COALESCE(ii.tax_rate_name, 'Tax'),
    ii.tax_type,
    ii.tax_rate_percent,
    public.round_currency(SUM(ii.line_subtotal), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(ii.line_tax_amount), v_tx_decimals, v_set.rounding_mode)
  FROM public.invoice_items ii
  WHERE ii.business_id = p_business_id AND ii.invoice_id = p_invoice_id AND ii.tax_rate_percent > 0
  GROUP BY ii.tax_rate_id, ii.tax_rate_name, ii.tax_type, ii.tax_rate_percent;

  SELECT COALESCE(MAX(dv.version_number), 0) + 1 INTO v_ver
  FROM public.document_versions dv
  WHERE dv.business_id = p_business_id AND dv.document_type = 'invoice' AND dv.document_id = p_invoice_id;

  INSERT INTO public.document_versions (
    business_id, document_type, document_id, version_number, event_type, snapshot_json, created_by
  ) VALUES (
    p_business_id, 'invoice', p_invoice_id, v_ver, 'issued', pg_catalog.to_jsonb(v_inv), auth.uid()
  );

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id,
    auth.uid(),
    'issue_invoice',
    'invoices',
    p_invoice_id,
    pg_catalog.jsonb_build_object('document_number', v_doc_no, 'grand_total', v_inv.grand_total, 'currency', v_inv.transaction_currency)
  );

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);
  RETURN v_inv;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_convert_quotation_to_invoice(
  p_business_id UUID,
  p_quotation_id UUID,
  p_issue_immediately BOOLEAN DEFAULT FALSE
)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_q public.quotations;
  v_inv public.invoices;
  v_inv_id UUID;
  v_set public.business_settings;
  v_inv_tmpl_id UUID;
  v_terms_days INT := 30;
  v_recipient_carry JSONB := NULL;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to convert quotations in this business.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'sales_invoices') THEN
    RAISE EXCEPTION 'Invoices module is disabled for this business.';
  END IF;

  SELECT * INTO v_q
  FROM public.quotations q
  WHERE q.id = p_quotation_id AND q.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quotation not found.';
  END IF;
  IF v_q.status IN ('draft', 'cancelled', 'rejected') THEN
    RAISE EXCEPTION 'Only issued, sent, or accepted quotations can be converted to an invoice.';
  END IF;
  IF v_q.converted_invoice_id IS NOT NULL THEN
    RAISE EXCEPTION 'This quotation has already been converted to an invoice.';
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  IF v_q.party_id IS NOT NULL THEN
    SELECT COALESCE(p.payment_terms_days, 30) INTO v_terms_days
    FROM public.parties p WHERE p.id = v_q.party_id AND p.business_id = p_business_id;
  ELSE
    v_terms_days := 30;
    v_recipient_carry := COALESCE(v_q.recipient_snapshot, v_q.party_snapshot);
  END IF;

  SELECT dt.id INTO v_inv_tmpl_id
  FROM public.document_templates dt
  WHERE dt.business_id = p_business_id AND dt.document_type = 'invoice' AND dt.is_default = TRUE
  LIMIT 1;

  INSERT INTO public.invoices (
    business_id, status, party_id, recipient_snapshot, salesperson_id, source_quotation_id, template_id,
    issue_date, due_date, transaction_currency, base_currency, exchange_rate,
    subtotal, discount_total, tax_total, grand_total, base_grand_total,
    notes, terms, created_by
  ) VALUES (
    p_business_id, 'draft', v_q.party_id, v_recipient_carry, v_q.salesperson_id, v_q.id, COALESCE(v_inv_tmpl_id, v_q.template_id),
    CURRENT_DATE, CURRENT_DATE + COALESCE(v_terms_days, 30), v_q.transaction_currency, v_q.base_currency, v_q.exchange_rate,
    v_q.subtotal, v_q.discount_total, v_q.tax_total, v_q.grand_total, v_q.base_grand_total,
    v_q.notes, COALESCE(NULLIF(v_set.default_invoice_terms, ''), v_q.terms), auth.uid()
  )
  RETURNING * INTO v_inv;
  v_inv_id := v_inv.id;

  INSERT INTO public.invoice_items (
    business_id, invoice_id, line_order, product_id, item_type, sku, description,
    quantity, unit_id, unit_symbol, unit_price, discount_type, discount_value, discount_amount,
    tax_rate_id, tax_rate_name, tax_type, tax_rate_percent, line_subtotal, line_tax_amount, line_total
  )
  SELECT
    p_business_id, v_inv_id, qi.line_order, qi.product_id, qi.item_type, qi.sku, qi.description,
    qi.quantity, qi.unit_id, qi.unit_symbol, qi.unit_price, qi.discount_type, qi.discount_value, qi.discount_amount,
    qi.tax_rate_id, qi.tax_rate_name, qi.tax_type, qi.tax_rate_percent, qi.line_subtotal, qi.line_tax_amount, qi.line_total
  FROM public.quotation_items qi
  WHERE qi.business_id = p_business_id AND qi.quotation_id = p_quotation_id
  ORDER BY qi.line_order ASC;

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);
  UPDATE public.quotations
  SET converted_invoice_id = v_inv_id,
      status = CASE WHEN status IN ('issued', 'sent') THEN 'accepted' ELSE status END
  WHERE id = p_quotation_id;
  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id,
    auth.uid(),
    'convert_quotation_to_invoice',
    'quotations',
    p_quotation_id,
    pg_catalog.jsonb_build_object('invoice_id', v_inv_id)
  );

  IF p_issue_immediately THEN
    v_inv := public.rpc_issue_invoice(p_business_id, v_inv_id);
  END IF;

  RETURN v_inv;
END;
$$;

-- Optional explicit action: save a one-time recipient on a quotation or invoice
-- as a permanent customer record without mutating issued snapshots or totals.
CREATE OR REPLACE FUNCTION public.rpc_save_one_time_recipient_as_customer(
  p_business_id UUID,
  p_document_type TEXT,
  p_document_id UUID
)
RETURNS public.parties
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_q public.quotations;
  v_inv public.invoices;
  v_existing_party_id UUID;
  v_snap JSONB;
  v_display_name TEXT;
  v_billing_addr TEXT;
  v_party public.parties;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'manager', 'salesperson', 'accountant']) THEN
    RAISE EXCEPTION 'Unauthorized to create customer records in this business.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'core_crm_catalog') THEN
    RAISE EXCEPTION 'Customers & Catalog module is disabled for this business.';
  END IF;
  IF p_document_type NOT IN ('quotation', 'invoice') THEN
    RAISE EXCEPTION 'Document type must be quotation or invoice.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id;

  IF p_document_type = 'quotation' THEN
    SELECT * INTO v_q FROM public.quotations q WHERE q.id = p_document_id AND q.business_id = p_business_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Quotation not found in active business.';
    END IF;
    v_existing_party_id := v_q.party_id;
    v_snap := COALESCE(v_q.recipient_snapshot, v_q.party_snapshot);
  ELSE
    SELECT * INTO v_inv FROM public.invoices i WHERE i.id = p_document_id AND i.business_id = p_business_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice not found in active business.';
    END IF;
    v_existing_party_id := v_inv.party_id;
    v_snap := COALESCE(v_inv.recipient_snapshot, v_inv.party_snapshot);
  END IF;

  IF v_existing_party_id IS NOT NULL THEN
    SELECT * INTO v_party FROM public.parties p WHERE p.id = v_existing_party_id AND p.business_id = p_business_id;
    IF FOUND THEN
      RETURN v_party;
    END IF;
  END IF;

  v_display_name := pg_catalog.btrim(COALESCE(v_snap->>'displayName', ''));
  IF pg_catalog.char_length(v_display_name) = 0 THEN
    RAISE EXCEPTION 'No one-time recipient details found on this document.';
  END IF;

  INSERT INTO public.parties (
    business_id, display_name, legal_name, email, phone, tax_id,
    default_currency, payment_terms_days, is_active
  ) VALUES (
    p_business_id,
    v_display_name,
    NULLIF(pg_catalog.btrim(COALESCE(v_snap->>'legalName', '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(v_snap->>'email', '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(v_snap->>'phone', '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(v_snap->>'taxId', '')), ''),
    v_biz.default_currency,
    30,
    TRUE
  )
  RETURNING * INTO v_party;

  INSERT INTO public.party_roles (business_id, party_id, role, credit_limit, opening_balance)
  VALUES (p_business_id, v_party.id, 'customer', 0, 0);

  v_billing_addr := pg_catalog.btrim(COALESCE(v_snap->>'billingAddress', ''));
  IF pg_catalog.char_length(v_billing_addr) > 0 THEN
    INSERT INTO public.party_addresses (
      business_id, party_id, address_type, line1, country_code, is_default
    ) VALUES (
      p_business_id, v_party.id, 'billing', v_billing_addr, v_biz.country_code, TRUE
    );
  END IF;

  -- Link party_id while keeping issued party_snapshot, totals, and line items 100% immutable
  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);
  IF p_document_type = 'quotation' THEN
    UPDATE public.quotations SET party_id = v_party.id WHERE id = p_document_id AND party_id IS NULL;
  ELSE
    UPDATE public.invoices SET party_id = v_party.id WHERE id = p_document_id AND party_id IS NULL;
  END IF;
  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id,
    auth.uid(),
    'save_one_time_recipient_as_customer',
    'parties',
    v_party.id,
    pg_catalog.jsonb_build_object(
      'display_name', v_party.display_name,
      'source_document_type', p_document_type,
      'source_document_id', p_document_id
    )
  );

  RETURN v_party;
END;
$$;

REVOKE ALL ON FUNCTION public._build_document_snapshots(UUID, UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_create_business(TEXT, TEXT, CHAR, TEXT, CHAR, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_quotation(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_invoice(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_convert_quotation_to_invoice(UUID, UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_save_one_time_recipient_as_customer(UUID, TEXT, UUID) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.rpc_create_business(TEXT, TEXT, CHAR, TEXT, CHAR, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_quotation(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_invoice(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_convert_quotation_to_invoice(UUID, UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_save_one_time_recipient_as_customer(UUID, TEXT, UUID) TO authenticated;
