-- OpenBiz Manager — Migration 014
-- Forward-only reliability & dashboard upgrade:
-- 1. Enforce tax_rates integrity trigger (reject inclusive+compound and invalid preceding_specific refs).
-- 2. Reconcile rpc_issue_quotation, rpc_issue_invoice, rpc_issue_purchase_bill with JS multi-tax engine:
--    - Authoritative lookup/sync of tax_rates when tax_rate_id is linked
--    - Exact inclusive residual handling on last line_net inclusive tax
--    - Accumulate non-withholding v_computed_taxes amounts instead of ABS() key overwrite
--    - Reject invalid unit prices, quantities, discounts, inclusive+compound, and withholding/circular preceding_specific refs
-- 3. Add full-dataset tenant-isolated rpc_get_dashboard_summary for accurate period-filtered KPIs with NUMERIC precision.

-- ---------------------------------------------------------------------------
-- 1. Tax Rate Rule Validation Trigger (tax_rates)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_fn_validate_tax_rate_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_wht BOOLEAN;
  v_bad_count INT := 0;
BEGIN
  v_is_wht := (NEW.is_withholding OR NEW.tax_type = 'withholding' OR NEW.tax_category = 'withholding');

  IF v_is_wht THEN
    NEW.is_withholding := TRUE;
    IF NEW.tax_type = 'inclusive' THEN
      RAISE EXCEPTION 'Withholding tax rates cannot use inclusive behavior.';
    END IF;
    NEW.tax_type := 'withholding';
    NEW.tax_category := 'withholding';
  END IF;

  IF NEW.tax_category IN ('zero_rated', 'exempt') AND NEW.rate_percent <> 0 THEN
    RAISE EXCEPTION 'Zero-rated and exempt tax rates must use a 0%% rate.';
  END IF;

  IF NEW.taxable_base = 'gross_with_preceding' THEN
    NEW.is_compound := TRUE;
  ELSIF NEW.is_compound AND NEW.taxable_base = 'line_net' THEN
    NEW.taxable_base := 'gross_with_preceding';
  END IF;

  IF NEW.tax_type = 'inclusive' AND (NEW.is_compound OR NEW.taxable_base <> 'line_net') THEN
    RAISE EXCEPTION 'Inclusive tax rates must apply to line_net and cannot be compound.';
  END IF;

  IF NEW.taxable_base = 'preceding_specific' THEN
    IF COALESCE(pg_catalog.cardinality(NEW.preceding_tax_ids), 0) = 0 THEN
      RAISE EXCEPTION 'preceding_specific tax rates require at least one preceding tax ID.';
    END IF;
    IF NEW.id = ANY(NEW.preceding_tax_ids) THEN
      RAISE EXCEPTION 'A tax rate cannot reference itself as a preceding tax.';
    END IF;

    SELECT COUNT(*) INTO v_bad_count
    FROM pg_catalog.unnest(NEW.preceding_tax_ids) AS tid
    LEFT JOIN public.tax_rates tr
      ON tr.id = tid AND tr.business_id = NEW.business_id AND tr.deleted_at IS NULL
    WHERE tr.id IS NULL
       OR tr.is_withholding
       OR tr.tax_type = 'withholding'
       OR tr.tax_category = 'withholding'
       OR tr.calculation_order >= NEW.calculation_order;

    IF v_bad_count > 0 THEN
      RAISE EXCEPTION 'Preceding taxes must be active non-withholding taxes in the same business with a lower calculation_order.';
    END IF;
  ELSE
    NEW.preceding_tax_ids := '{}'::UUID[];
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_tax_rate_rules ON public.tax_rates;
CREATE TRIGGER trg_validate_tax_rate_rules
  BEFORE INSERT OR UPDATE ON public.tax_rates
  FOR EACH ROW EXECUTE FUNCTION public.trg_fn_validate_tax_rate_rules();

-- ---------------------------------------------------------------------------
-- 2. Reconciled Multi-Tax Issuance RPCs (Authoritative Server Calculation)
-- ---------------------------------------------------------------------------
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
  v_tax_row RECORD;
  v_tr public.tax_rates;
  v_gross NUMERIC(28, 8);
  v_disc NUMERIC(22, 4);
  v_net NUMERIC(28, 8);
  v_net_rounded NUMERIC(22, 4);
  v_sub NUMERIC(22, 4);
  v_incl_pct NUMERIC(18, 6);
  v_has_incl BOOLEAN;
  v_incl_target NUMERIC(22, 4);
  v_incl_acc NUMERIC(22, 4);
  v_last_incl_id UUID;
  v_running_excl NUMERIC(28, 8);
  v_tax_base NUMERIC(28, 8);
  v_spec_sum NUMERIC(28, 8);
  v_tax_amt NUMERIC(22, 4);
  v_add_tax_line NUMERIC(28, 8);
  v_wht_line NUMERIC(28, 8);
  v_net_tax_line NUMERIC(22, 4);
  v_tot NUMERIC(22, 4);
  v_sum_sub NUMERIC(28, 8) := 0;
  v_sum_disc NUMERIC(28, 8) := 0;
  v_sum_add_tax NUMERIC(28, 8) := 0;
  v_sum_wht NUMERIC(28, 8) := 0;
  v_sum_tot NUMERIC(28, 8) := 0;
  v_count INT := 0;
  v_tax_count INT := 0;
  v_doc_no TEXT;
  v_biz_snap JSONB;
  v_party_snap JSONB;
  v_ver INT;
  v_computed_taxes JSONB;
  v_eff_withholding BOOLEAN;
  v_eff_rate NUMERIC(10, 6);
  v_eff_base TEXT;
  v_eff_compound BOOLEAN;
  v_bad_prec_count INT := 0;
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
    IF v_item.quantity <= 0 OR v_item.unit_price < 0 OR v_item.discount_value < 0 THEN
      RAISE EXCEPTION 'Invalid quantity, unit price, or discount on quotation item "%".', v_item.description;
    END IF;
    IF v_item.discount_type = 'percent' AND v_item.discount_value > 100 THEN
      RAISE EXCEPTION 'Percent discount cannot exceed 100%% on quotation item "%".', v_item.description;
    END IF;

    v_gross := v_item.quantity * v_item.unit_price;
    IF v_item.discount_type = 'percent' THEN
      v_disc := public.round_currency(v_gross * (v_item.discount_value / 100), v_tx_decimals, v_set.rounding_mode);
    ELSIF v_item.discount_type = 'fixed' THEN
      v_disc := public.round_currency(LEAST(v_item.discount_value, v_gross), v_tx_decimals, v_set.rounding_mode);
    ELSE
      v_disc := 0;
    END IF;
    v_net := v_gross - v_disc;

    SELECT COUNT(*) INTO v_tax_count
    FROM public.quotation_item_taxes qit
    WHERE qit.business_id = p_business_id AND qit.quotation_item_id = v_item.id;

    IF v_tax_count = 0 AND (v_item.tax_rate_id IS NOT NULL OR v_item.tax_rate_percent > 0) THEN
      INSERT INTO public.quotation_item_taxes (
        business_id, quotation_id, quotation_item_id, tax_rate_id, tax_name,
        tax_category, tax_type, taxable_base, rate_percent, calculation_order,
        is_compound, is_withholding, sort_order
      ) VALUES (
        p_business_id, p_quotation_id, v_item.id, v_item.tax_rate_id,
        COALESCE(NULLIF(pg_catalog.btrim(v_item.tax_rate_name), ''), 'Tax'),
        CASE WHEN v_item.tax_type = 'withholding' THEN 'withholding' WHEN v_item.tax_rate_percent = 0 THEN 'zero_rated' ELSE 'standard' END,
        v_item.tax_type, 'line_net', v_item.tax_rate_percent, 10,
        FALSE, (v_item.tax_type = 'withholding'), 0
      );
    END IF;

    -- Authoritatively sync linked tax_rates definitions before computing totals
    FOR v_tax_row IN
      SELECT * FROM public.quotation_item_taxes qit
      WHERE qit.business_id = p_business_id AND qit.quotation_item_id = v_item.id
    LOOP
      IF v_tax_row.tax_rate_id IS NOT NULL THEN
        SELECT * INTO v_tr
        FROM public.tax_rates tr
        WHERE tr.id = v_tax_row.tax_rate_id AND tr.business_id = p_business_id AND tr.deleted_at IS NULL;
        IF FOUND THEN
          UPDATE public.quotation_item_taxes
          SET tax_name = v_tr.name,
              tax_code = v_tr.code,
              tax_category = v_tr.tax_category,
              tax_type = v_tr.tax_type,
              taxable_base = v_tr.taxable_base,
              rate_percent = CASE WHEN v_tr.tax_category IN ('zero_rated', 'exempt') THEN 0 ELSE v_tr.rate_percent END,
              calculation_order = v_tr.calculation_order,
              preceding_tax_ids = v_tr.preceding_tax_ids,
              is_compound = v_tr.is_compound,
              is_withholding = v_tr.is_withholding
          WHERE id = v_tax_row.id;
        END IF;
      END IF;
    END LOOP;

    -- Validate multi-tax rules on the item
    FOR v_tax_row IN
      SELECT * FROM public.quotation_item_taxes qit
      WHERE qit.business_id = p_business_id AND qit.quotation_item_id = v_item.id
    LOOP
      v_eff_withholding := (v_tax_row.is_withholding OR v_tax_row.tax_type = 'withholding' OR v_tax_row.tax_category = 'withholding');
      v_eff_base := COALESCE(v_tax_row.taxable_base, CASE WHEN v_tax_row.is_compound THEN 'gross_with_preceding' ELSE 'line_net' END);
      v_eff_compound := (v_tax_row.is_compound OR v_eff_base = 'gross_with_preceding');
      IF v_tax_row.tax_type = 'inclusive' AND (v_eff_compound OR v_eff_base <> 'line_net') THEN
        RAISE EXCEPTION 'Inclusive tax "%" cannot be compound or depend on preceding taxes.', v_tax_row.tax_name;
      END IF;
      IF v_eff_withholding AND v_tax_row.tax_type = 'inclusive' THEN
        RAISE EXCEPTION 'Withholding tax "%" cannot use inclusive behavior.', v_tax_row.tax_name;
      END IF;
      IF v_eff_base = 'preceding_specific' THEN
        SELECT COUNT(*) INTO v_bad_prec_count
        FROM pg_catalog.unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid
        JOIN public.quotation_item_taxes ref
          ON ref.business_id = p_business_id
         AND ref.quotation_item_id = v_item.id
         AND ref.tax_rate_id = tid
        WHERE (v_tax_row.tax_rate_id IS NOT NULL AND ref.tax_rate_id = v_tax_row.tax_rate_id)
           OR ref.is_withholding
           OR ref.tax_type = 'withholding'
           OR ref.tax_category = 'withholding'
           OR ref.calculation_order >= v_tax_row.calculation_order;
        IF v_bad_prec_count > 0 THEN
          RAISE EXCEPTION 'Tax "%" references an invalid, withholding, or non-preceding tax.', v_tax_row.tax_name;
        END IF;
      END IF;
    END LOOP;

    SELECT
      COALESCE(SUM(
        CASE WHEN qit.tax_type = 'inclusive'
          AND qit.taxable_base = 'line_net'
          AND NOT qit.is_compound
          AND qit.tax_category NOT IN ('zero_rated', 'exempt')
          AND NOT (qit.is_withholding OR qit.tax_type = 'withholding' OR qit.tax_category = 'withholding')
        THEN qit.rate_percent ELSE 0 END
      ), 0),
      BOOL_OR(
        qit.tax_type = 'inclusive'
        AND qit.taxable_base = 'line_net'
        AND NOT qit.is_compound
        AND qit.tax_category NOT IN ('zero_rated', 'exempt')
        AND NOT (qit.is_withholding OR qit.tax_type = 'withholding' OR qit.tax_category = 'withholding')
      )
    INTO v_incl_pct, v_has_incl
    FROM public.quotation_item_taxes qit
    WHERE qit.business_id = p_business_id AND qit.quotation_item_id = v_item.id;

    SELECT qit.id INTO v_last_incl_id
    FROM public.quotation_item_taxes qit
    WHERE qit.business_id = p_business_id
      AND qit.quotation_item_id = v_item.id
      AND qit.tax_type = 'inclusive'
      AND qit.taxable_base = 'line_net'
      AND NOT qit.is_compound
      AND qit.tax_category NOT IN ('zero_rated', 'exempt')
      AND NOT (qit.is_withholding OR qit.tax_type = 'withholding' OR qit.tax_category = 'withholding')
      AND qit.rate_percent > 0
    ORDER BY qit.calculation_order DESC, qit.sort_order DESC, qit.id DESC
    LIMIT 1;

    v_net_rounded := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
    IF COALESCE(v_has_incl, FALSE) AND v_incl_pct > 0 THEN
      v_sub := public.round_currency(v_net_rounded / (1 + (v_incl_pct / 100)), v_tx_decimals, v_set.rounding_mode);
      v_incl_target := v_net_rounded - v_sub;
    ELSE
      v_sub := v_net_rounded;
      v_incl_target := 0;
    END IF;

    v_incl_acc := 0;
    v_running_excl := v_sub;
    v_add_tax_line := 0;
    v_wht_line := 0;
    v_computed_taxes := '{}'::jsonb;

    FOR v_tax_row IN
      SELECT *
      FROM public.quotation_item_taxes qit
      WHERE qit.business_id = p_business_id AND qit.quotation_item_id = v_item.id
      ORDER BY qit.calculation_order ASC, qit.sort_order ASC, qit.id ASC
    LOOP
      v_eff_withholding := (v_tax_row.is_withholding OR v_tax_row.tax_type = 'withholding' OR v_tax_row.tax_category = 'withholding');
      v_eff_rate := CASE WHEN v_tax_row.tax_category IN ('zero_rated', 'exempt') THEN 0 ELSE v_tax_row.rate_percent END;

      IF v_tax_row.taxable_base = 'gross_with_preceding' OR (v_tax_row.is_compound AND v_tax_row.taxable_base = 'line_net') THEN
        v_tax_base := v_running_excl;
      ELSIF v_tax_row.taxable_base = 'preceding_specific' THEN
        SELECT COALESCE(SUM((v_computed_taxes->>tid::TEXT)::NUMERIC), 0) INTO v_spec_sum
        FROM pg_catalog.unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid;
        v_tax_base := v_sub + v_spec_sum;
      ELSE
        v_tax_base := v_sub;
      END IF;

      IF NOT v_eff_withholding
         AND v_tax_row.tax_type = 'inclusive'
         AND v_tax_row.taxable_base = 'line_net'
         AND v_tax_row.tax_category NOT IN ('zero_rated', 'exempt')
         AND v_eff_rate > 0 THEN
        IF v_tax_row.id = v_last_incl_id THEN
          v_tax_amt := GREATEST(0, v_incl_target - v_incl_acc);
        ELSE
          v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
          v_incl_acc := v_incl_acc + v_tax_amt;
        END IF;
      ELSE
        v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
      END IF;

      IF v_eff_withholding THEN
        v_wht_line := v_wht_line + v_tax_amt;
        v_tax_amt := v_tax_amt * -1;
      ELSE
        v_add_tax_line := v_add_tax_line + v_tax_amt;
        v_running_excl := v_running_excl + v_tax_amt;
        IF v_tax_row.tax_rate_id IS NOT NULL THEN
          v_computed_taxes := pg_catalog.jsonb_set(
            v_computed_taxes,
            ARRAY[v_tax_row.tax_rate_id::TEXT],
            pg_catalog.to_jsonb(COALESCE((v_computed_taxes->>v_tax_row.tax_rate_id::TEXT)::NUMERIC, 0) + v_tax_amt),
            TRUE
          );
        END IF;
      END IF;

      UPDATE public.quotation_item_taxes
      SET taxable_amount = public.round_currency(v_tax_base, v_tx_decimals, v_set.rounding_mode),
          tax_amount = v_tax_amt,
          rate_percent = v_eff_rate,
          is_withholding = v_eff_withholding
      WHERE id = v_tax_row.id;
    END LOOP;

    v_net_tax_line := public.round_currency(v_add_tax_line - v_wht_line, v_tx_decimals, v_set.rounding_mode);
    v_tot := public.round_currency(v_sub + v_net_tax_line, v_tx_decimals, v_set.rounding_mode);

    UPDATE public.quotation_items
    SET discount_amount = v_disc,
        line_subtotal = v_sub,
        line_tax_amount = v_net_tax_line,
        line_total = v_tot
    WHERE id = v_item.id;

    v_sum_sub := v_sum_sub + v_sub;
    v_sum_disc := v_sum_disc + v_disc;
    v_sum_add_tax := v_sum_add_tax + v_add_tax_line;
    v_sum_wht := v_sum_wht + v_wht_line;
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
      taxable_amount = public.round_currency(v_sum_sub, v_tx_decimals, v_set.rounding_mode),
      additional_tax_total = public.round_currency(v_sum_add_tax, v_tx_decimals, v_set.rounding_mode),
      gross_total = public.round_currency(v_sum_sub + v_sum_add_tax, v_tx_decimals, v_set.rounding_mode),
      withholding_total = public.round_currency(v_sum_wht, v_tx_decimals, v_set.rounding_mode),
      tax_total = public.round_currency(v_sum_add_tax - v_sum_wht, v_tx_decimals, v_set.rounding_mode),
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
    business_id, document_type, document_id, tax_rate_id, tax_name, tax_code,
    tax_category, tax_type, taxable_base, rate_percent, calculation_order,
    is_compound, is_withholding, taxable_amount, tax_amount,
    base_taxable_amount, base_tax_amount
  )
  SELECT
    p_business_id,
    'quotation',
    p_quotation_id,
    qit.tax_rate_id,
    qit.tax_name,
    qit.tax_code,
    qit.tax_category,
    qit.tax_type,
    qit.taxable_base,
    qit.rate_percent,
    MIN(qit.calculation_order),
    BOOL_OR(qit.is_compound),
    qit.is_withholding,
    public.round_currency(SUM(qit.taxable_amount), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(qit.tax_amount), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(qit.taxable_amount) * v_q.exchange_rate, v_base_decimals, v_set.rounding_mode),
    public.round_currency(SUM(qit.tax_amount) * v_q.exchange_rate, v_base_decimals, v_set.rounding_mode)
  FROM public.quotation_item_taxes qit
  WHERE qit.business_id = p_business_id AND qit.quotation_id = p_quotation_id
  GROUP BY qit.tax_rate_id, qit.tax_name, qit.tax_code, qit.tax_category, qit.tax_type, qit.taxable_base, qit.rate_percent, qit.is_withholding;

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
    pg_catalog.jsonb_build_object(
      'document_number', v_doc_no,
      'gross_total', v_q.gross_total,
      'withholding_total', v_q.withholding_total,
      'grand_total', v_q.grand_total,
      'currency', v_q.transaction_currency
    )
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
  v_tax_row RECORD;
  v_tr public.tax_rates;
  v_gross NUMERIC(28, 8);
  v_disc NUMERIC(22, 4);
  v_net NUMERIC(28, 8);
  v_net_rounded NUMERIC(22, 4);
  v_sub NUMERIC(22, 4);
  v_incl_pct NUMERIC(18, 6);
  v_has_incl BOOLEAN;
  v_incl_target NUMERIC(22, 4);
  v_incl_acc NUMERIC(22, 4);
  v_last_incl_id UUID;
  v_running_excl NUMERIC(28, 8);
  v_tax_base NUMERIC(28, 8);
  v_spec_sum NUMERIC(28, 8);
  v_tax_amt NUMERIC(22, 4);
  v_add_tax_line NUMERIC(28, 8);
  v_wht_line NUMERIC(28, 8);
  v_net_tax_line NUMERIC(22, 4);
  v_tot NUMERIC(22, 4);
  v_sum_sub NUMERIC(28, 8) := 0;
  v_sum_disc NUMERIC(28, 8) := 0;
  v_sum_add_tax NUMERIC(28, 8) := 0;
  v_sum_wht NUMERIC(28, 8) := 0;
  v_sum_tot NUMERIC(28, 8) := 0;
  v_count INT := 0;
  v_tax_count INT := 0;
  v_doc_no TEXT;
  v_biz_snap JSONB;
  v_party_snap JSONB;
  v_ver INT;
  v_computed_taxes JSONB;
  v_eff_withholding BOOLEAN;
  v_eff_rate NUMERIC(10, 6);
  v_eff_base TEXT;
  v_eff_compound BOOLEAN;
  v_bad_prec_count INT := 0;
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
    IF v_item.quantity <= 0 OR v_item.unit_price < 0 OR v_item.discount_value < 0 THEN
      RAISE EXCEPTION 'Invalid quantity, unit price, or discount on invoice item "%".', v_item.description;
    END IF;
    IF v_item.discount_type = 'percent' AND v_item.discount_value > 100 THEN
      RAISE EXCEPTION 'Percent discount cannot exceed 100%% on invoice item "%".', v_item.description;
    END IF;

    v_gross := v_item.quantity * v_item.unit_price;
    IF v_item.discount_type = 'percent' THEN
      v_disc := public.round_currency(v_gross * (v_item.discount_value / 100), v_tx_decimals, v_set.rounding_mode);
    ELSIF v_item.discount_type = 'fixed' THEN
      v_disc := public.round_currency(LEAST(v_item.discount_value, v_gross), v_tx_decimals, v_set.rounding_mode);
    ELSE
      v_disc := 0;
    END IF;
    v_net := v_gross - v_disc;

    SELECT COUNT(*) INTO v_tax_count
    FROM public.invoice_item_taxes iit
    WHERE iit.business_id = p_business_id AND iit.invoice_item_id = v_item.id;

    IF v_tax_count = 0 AND (v_item.tax_rate_id IS NOT NULL OR v_item.tax_rate_percent > 0) THEN
      INSERT INTO public.invoice_item_taxes (
        business_id, invoice_id, invoice_item_id, tax_rate_id, tax_name,
        tax_category, tax_type, taxable_base, rate_percent, calculation_order,
        is_compound, is_withholding, sort_order
      ) VALUES (
        p_business_id, p_invoice_id, v_item.id, v_item.tax_rate_id,
        COALESCE(NULLIF(pg_catalog.btrim(v_item.tax_rate_name), ''), 'Tax'),
        CASE WHEN v_item.tax_type = 'withholding' THEN 'withholding' WHEN v_item.tax_rate_percent = 0 THEN 'zero_rated' ELSE 'standard' END,
        v_item.tax_type, 'line_net', v_item.tax_rate_percent, 10,
        FALSE, (v_item.tax_type = 'withholding'), 0
      );
    END IF;

    FOR v_tax_row IN
      SELECT * FROM public.invoice_item_taxes iit
      WHERE iit.business_id = p_business_id AND iit.invoice_item_id = v_item.id
    LOOP
      IF v_tax_row.tax_rate_id IS NOT NULL THEN
        SELECT * INTO v_tr
        FROM public.tax_rates tr
        WHERE tr.id = v_tax_row.tax_rate_id AND tr.business_id = p_business_id AND tr.deleted_at IS NULL;
        IF FOUND THEN
          UPDATE public.invoice_item_taxes
          SET tax_name = v_tr.name,
              tax_code = v_tr.code,
              tax_category = v_tr.tax_category,
              tax_type = v_tr.tax_type,
              taxable_base = v_tr.taxable_base,
              rate_percent = CASE WHEN v_tr.tax_category IN ('zero_rated', 'exempt') THEN 0 ELSE v_tr.rate_percent END,
              calculation_order = v_tr.calculation_order,
              preceding_tax_ids = v_tr.preceding_tax_ids,
              is_compound = v_tr.is_compound,
              is_withholding = v_tr.is_withholding
          WHERE id = v_tax_row.id;
        END IF;
      END IF;
    END LOOP;

    FOR v_tax_row IN
      SELECT * FROM public.invoice_item_taxes iit
      WHERE iit.business_id = p_business_id AND iit.invoice_item_id = v_item.id
    LOOP
      v_eff_withholding := (v_tax_row.is_withholding OR v_tax_row.tax_type = 'withholding' OR v_tax_row.tax_category = 'withholding');
      v_eff_base := COALESCE(v_tax_row.taxable_base, CASE WHEN v_tax_row.is_compound THEN 'gross_with_preceding' ELSE 'line_net' END);
      v_eff_compound := (v_tax_row.is_compound OR v_eff_base = 'gross_with_preceding');
      IF v_tax_row.tax_type = 'inclusive' AND (v_eff_compound OR v_eff_base <> 'line_net') THEN
        RAISE EXCEPTION 'Inclusive tax "%" cannot be compound or depend on preceding taxes.', v_tax_row.tax_name;
      END IF;
      IF v_eff_withholding AND v_tax_row.tax_type = 'inclusive' THEN
        RAISE EXCEPTION 'Withholding tax "%" cannot use inclusive behavior.', v_tax_row.tax_name;
      END IF;
      IF v_eff_base = 'preceding_specific' THEN
        SELECT COUNT(*) INTO v_bad_prec_count
        FROM pg_catalog.unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid
        JOIN public.invoice_item_taxes ref
          ON ref.business_id = p_business_id
         AND ref.invoice_item_id = v_item.id
         AND ref.tax_rate_id = tid
        WHERE (v_tax_row.tax_rate_id IS NOT NULL AND ref.tax_rate_id = v_tax_row.tax_rate_id)
           OR ref.is_withholding
           OR ref.tax_type = 'withholding'
           OR ref.tax_category = 'withholding'
           OR ref.calculation_order >= v_tax_row.calculation_order;
        IF v_bad_prec_count > 0 THEN
          RAISE EXCEPTION 'Tax "%" references an invalid, withholding, or non-preceding tax.', v_tax_row.tax_name;
        END IF;
      END IF;
    END LOOP;

    SELECT
      COALESCE(SUM(
        CASE WHEN iit.tax_type = 'inclusive'
          AND iit.taxable_base = 'line_net'
          AND NOT iit.is_compound
          AND iit.tax_category NOT IN ('zero_rated', 'exempt')
          AND NOT (iit.is_withholding OR iit.tax_type = 'withholding' OR iit.tax_category = 'withholding')
        THEN iit.rate_percent ELSE 0 END
      ), 0),
      BOOL_OR(
        iit.tax_type = 'inclusive'
        AND iit.taxable_base = 'line_net'
        AND NOT iit.is_compound
        AND iit.tax_category NOT IN ('zero_rated', 'exempt')
        AND NOT (iit.is_withholding OR iit.tax_type = 'withholding' OR iit.tax_category = 'withholding')
      )
    INTO v_incl_pct, v_has_incl
    FROM public.invoice_item_taxes iit
    WHERE iit.business_id = p_business_id AND iit.invoice_item_id = v_item.id;

    SELECT iit.id INTO v_last_incl_id
    FROM public.invoice_item_taxes iit
    WHERE iit.business_id = p_business_id
      AND iit.invoice_item_id = v_item.id
      AND iit.tax_type = 'inclusive'
      AND iit.taxable_base = 'line_net'
      AND NOT iit.is_compound
      AND iit.tax_category NOT IN ('zero_rated', 'exempt')
      AND NOT (iit.is_withholding OR iit.tax_type = 'withholding' OR iit.tax_category = 'withholding')
      AND iit.rate_percent > 0
    ORDER BY iit.calculation_order DESC, iit.sort_order DESC, iit.id DESC
    LIMIT 1;

    v_net_rounded := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
    IF COALESCE(v_has_incl, FALSE) AND v_incl_pct > 0 THEN
      v_sub := public.round_currency(v_net_rounded / (1 + (v_incl_pct / 100)), v_tx_decimals, v_set.rounding_mode);
      v_incl_target := v_net_rounded - v_sub;
    ELSE
      v_sub := v_net_rounded;
      v_incl_target := 0;
    END IF;

    v_incl_acc := 0;
    v_running_excl := v_sub;
    v_add_tax_line := 0;
    v_wht_line := 0;
    v_computed_taxes := '{}'::jsonb;

    FOR v_tax_row IN
      SELECT *
      FROM public.invoice_item_taxes iit
      WHERE iit.business_id = p_business_id AND iit.invoice_item_id = v_item.id
      ORDER BY iit.calculation_order ASC, iit.sort_order ASC, iit.id ASC
    LOOP
      v_eff_withholding := (v_tax_row.is_withholding OR v_tax_row.tax_type = 'withholding' OR v_tax_row.tax_category = 'withholding');
      v_eff_rate := CASE WHEN v_tax_row.tax_category IN ('zero_rated', 'exempt') THEN 0 ELSE v_tax_row.rate_percent END;

      IF v_tax_row.taxable_base = 'gross_with_preceding' OR (v_tax_row.is_compound AND v_tax_row.taxable_base = 'line_net') THEN
        v_tax_base := v_running_excl;
      ELSIF v_tax_row.taxable_base = 'preceding_specific' THEN
        SELECT COALESCE(SUM((v_computed_taxes->>tid::TEXT)::NUMERIC), 0) INTO v_spec_sum
        FROM pg_catalog.unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid;
        v_tax_base := v_sub + v_spec_sum;
      ELSE
        v_tax_base := v_sub;
      END IF;

      IF NOT v_eff_withholding
         AND v_tax_row.tax_type = 'inclusive'
         AND v_tax_row.taxable_base = 'line_net'
         AND v_tax_row.tax_category NOT IN ('zero_rated', 'exempt')
         AND v_eff_rate > 0 THEN
        IF v_tax_row.id = v_last_incl_id THEN
          v_tax_amt := GREATEST(0, v_incl_target - v_incl_acc);
        ELSE
          v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
          v_incl_acc := v_incl_acc + v_tax_amt;
        END IF;
      ELSE
        v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
      END IF;

      IF v_eff_withholding THEN
        v_wht_line := v_wht_line + v_tax_amt;
        v_tax_amt := v_tax_amt * -1;
      ELSE
        v_add_tax_line := v_add_tax_line + v_tax_amt;
        v_running_excl := v_running_excl + v_tax_amt;
        IF v_tax_row.tax_rate_id IS NOT NULL THEN
          v_computed_taxes := pg_catalog.jsonb_set(
            v_computed_taxes,
            ARRAY[v_tax_row.tax_rate_id::TEXT],
            pg_catalog.to_jsonb(COALESCE((v_computed_taxes->>v_tax_row.tax_rate_id::TEXT)::NUMERIC, 0) + v_tax_amt),
            TRUE
          );
        END IF;
      END IF;

      UPDATE public.invoice_item_taxes
      SET taxable_amount = public.round_currency(v_tax_base, v_tx_decimals, v_set.rounding_mode),
          tax_amount = v_tax_amt,
          rate_percent = v_eff_rate,
          is_withholding = v_eff_withholding
      WHERE id = v_tax_row.id;
    END LOOP;

    v_net_tax_line := public.round_currency(v_add_tax_line - v_wht_line, v_tx_decimals, v_set.rounding_mode);
    v_tot := public.round_currency(v_sub + v_net_tax_line, v_tx_decimals, v_set.rounding_mode);

    UPDATE public.invoice_items
    SET discount_amount = v_disc,
        line_subtotal = v_sub,
        line_tax_amount = v_net_tax_line,
        line_total = v_tot
    WHERE id = v_item.id;

    v_sum_sub := v_sum_sub + v_sub;
    v_sum_disc := v_sum_disc + v_disc;
    v_sum_add_tax := v_sum_add_tax + v_add_tax_line;
    v_sum_wht := v_sum_wht + v_wht_line;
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
      taxable_amount = public.round_currency(v_sum_sub, v_tx_decimals, v_set.rounding_mode),
      additional_tax_total = public.round_currency(v_sum_add_tax, v_tx_decimals, v_set.rounding_mode),
      gross_total = public.round_currency(v_sum_sub + v_sum_add_tax, v_tx_decimals, v_set.rounding_mode),
      withholding_total = public.round_currency(v_sum_wht, v_tx_decimals, v_set.rounding_mode),
      tax_total = public.round_currency(v_sum_add_tax - v_sum_wht, v_tx_decimals, v_set.rounding_mode),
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
    business_id, document_type, document_id, tax_rate_id, tax_name, tax_code,
    tax_category, tax_type, taxable_base, rate_percent, calculation_order,
    is_compound, is_withholding, taxable_amount, tax_amount,
    base_taxable_amount, base_tax_amount
  )
  SELECT
    p_business_id,
    'invoice',
    p_invoice_id,
    iit.tax_rate_id,
    iit.tax_name,
    iit.tax_code,
    iit.tax_category,
    iit.tax_type,
    iit.taxable_base,
    iit.rate_percent,
    MIN(iit.calculation_order),
    BOOL_OR(iit.is_compound),
    iit.is_withholding,
    public.round_currency(SUM(iit.taxable_amount), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(iit.tax_amount), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(iit.taxable_amount) * v_inv.exchange_rate, v_base_decimals, v_set.rounding_mode),
    public.round_currency(SUM(iit.tax_amount) * v_inv.exchange_rate, v_base_decimals, v_set.rounding_mode)
  FROM public.invoice_item_taxes iit
  WHERE iit.business_id = p_business_id AND iit.invoice_id = p_invoice_id
  GROUP BY iit.tax_rate_id, iit.tax_name, iit.tax_code, iit.tax_category, iit.tax_type, iit.taxable_base, iit.rate_percent, iit.is_withholding;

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
    pg_catalog.jsonb_build_object(
      'document_number', v_doc_no,
      'gross_total', v_inv.gross_total,
      'withholding_total', v_inv.withholding_total,
      'grand_total', v_inv.grand_total,
      'currency', v_inv.transaction_currency
    )
  );

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);
  RETURN v_inv;
END;
$$;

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
  v_tax_row RECORD;
  v_tr public.tax_rates;
  v_gross NUMERIC(28, 8);
  v_disc NUMERIC(22, 4);
  v_net NUMERIC(28, 8);
  v_net_rounded NUMERIC(22, 4);
  v_sub NUMERIC(22, 4);
  v_incl_pct NUMERIC(18, 6);
  v_has_incl BOOLEAN;
  v_incl_target NUMERIC(22, 4);
  v_incl_acc NUMERIC(22, 4);
  v_last_incl_id UUID;
  v_running_excl NUMERIC(28, 8);
  v_tax_base NUMERIC(28, 8);
  v_spec_sum NUMERIC(28, 8);
  v_tax_amt NUMERIC(22, 4);
  v_add_tax_line NUMERIC(28, 8);
  v_wht_line NUMERIC(28, 8);
  v_net_tax_line NUMERIC(22, 4);
  v_tot NUMERIC(22, 4);
  v_sum_sub NUMERIC(28, 8) := 0;
  v_sum_disc NUMERIC(28, 8) := 0;
  v_sum_add_tax NUMERIC(28, 8) := 0;
  v_sum_wht NUMERIC(28, 8) := 0;
  v_sum_tot NUMERIC(28, 8) := 0;
  v_count INT := 0;
  v_tax_count INT := 0;
  v_doc_no TEXT;
  v_biz_snap JSONB;
  v_party_snap JSONB;
  v_computed_taxes JSONB;
  v_eff_withholding BOOLEAN;
  v_eff_rate NUMERIC(10, 6);
  v_eff_base TEXT;
  v_eff_compound BOOLEAN;
  v_bad_prec_count INT := 0;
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
    IF v_item.quantity <= 0 OR v_item.unit_cost < 0 OR v_item.discount_value < 0 THEN
      RAISE EXCEPTION 'Invalid quantity, unit cost, or discount on purchase bill item "%".', v_item.description;
    END IF;
    IF v_item.discount_type = 'percent' AND v_item.discount_value > 100 THEN
      RAISE EXCEPTION 'Percent discount cannot exceed 100%% on purchase bill item "%".', v_item.description;
    END IF;

    v_gross := v_item.quantity * v_item.unit_cost;
    IF v_item.discount_type = 'percent' THEN
      v_disc := public.round_currency(v_gross * (v_item.discount_value / 100), v_tx_decimals, v_set.rounding_mode);
    ELSIF v_item.discount_type = 'fixed' THEN
      v_disc := public.round_currency(LEAST(v_item.discount_value, v_gross), v_tx_decimals, v_set.rounding_mode);
    ELSE
      v_disc := 0;
    END IF;
    v_net := v_gross - v_disc;

    SELECT COUNT(*) INTO v_tax_count
    FROM public.purchase_bill_item_taxes pbit
    WHERE pbit.business_id = p_business_id AND pbit.purchase_bill_item_id = v_item.id;

    IF v_tax_count = 0 AND (v_item.tax_rate_id IS NOT NULL OR v_item.tax_rate_percent > 0) THEN
      INSERT INTO public.purchase_bill_item_taxes (
        business_id, purchase_bill_id, purchase_bill_item_id, tax_rate_id, tax_name,
        tax_category, tax_type, taxable_base, rate_percent, calculation_order,
        is_compound, is_withholding, sort_order
      ) VALUES (
        p_business_id, p_bill_id, v_item.id, v_item.tax_rate_id,
        COALESCE(NULLIF(pg_catalog.btrim(v_item.tax_rate_name), ''), 'Tax'),
        CASE WHEN v_item.tax_type = 'withholding' THEN 'withholding' WHEN v_item.tax_rate_percent = 0 THEN 'zero_rated' ELSE 'standard' END,
        v_item.tax_type, 'line_net', v_item.tax_rate_percent, 10,
        FALSE, (v_item.tax_type = 'withholding'), 0
      );
    END IF;

    FOR v_tax_row IN
      SELECT * FROM public.purchase_bill_item_taxes pbit
      WHERE pbit.business_id = p_business_id AND pbit.purchase_bill_item_id = v_item.id
    LOOP
      IF v_tax_row.tax_rate_id IS NOT NULL THEN
        SELECT * INTO v_tr
        FROM public.tax_rates tr
        WHERE tr.id = v_tax_row.tax_rate_id AND tr.business_id = p_business_id AND tr.deleted_at IS NULL;
        IF FOUND THEN
          UPDATE public.purchase_bill_item_taxes
          SET tax_name = v_tr.name,
              tax_code = v_tr.code,
              tax_category = v_tr.tax_category,
              tax_type = v_tr.tax_type,
              taxable_base = v_tr.taxable_base,
              rate_percent = CASE WHEN v_tr.tax_category IN ('zero_rated', 'exempt') THEN 0 ELSE v_tr.rate_percent END,
              calculation_order = v_tr.calculation_order,
              preceding_tax_ids = v_tr.preceding_tax_ids,
              is_compound = v_tr.is_compound,
              is_withholding = v_tr.is_withholding
          WHERE id = v_tax_row.id;
        END IF;
      END IF;
    END LOOP;

    FOR v_tax_row IN
      SELECT * FROM public.purchase_bill_item_taxes pbit
      WHERE pbit.business_id = p_business_id AND pbit.purchase_bill_item_id = v_item.id
    LOOP
      v_eff_withholding := (v_tax_row.is_withholding OR v_tax_row.tax_type = 'withholding' OR v_tax_row.tax_category = 'withholding');
      v_eff_base := COALESCE(v_tax_row.taxable_base, CASE WHEN v_tax_row.is_compound THEN 'gross_with_preceding' ELSE 'line_net' END);
      v_eff_compound := (v_tax_row.is_compound OR v_eff_base = 'gross_with_preceding');
      IF v_tax_row.tax_type = 'inclusive' AND (v_eff_compound OR v_eff_base <> 'line_net') THEN
        RAISE EXCEPTION 'Inclusive tax "%" cannot be compound or depend on preceding taxes.', v_tax_row.tax_name;
      END IF;
      IF v_eff_withholding AND v_tax_row.tax_type = 'inclusive' THEN
        RAISE EXCEPTION 'Withholding tax "%" cannot use inclusive behavior.', v_tax_row.tax_name;
      END IF;
      IF v_eff_base = 'preceding_specific' THEN
        SELECT COUNT(*) INTO v_bad_prec_count
        FROM pg_catalog.unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid
        JOIN public.purchase_bill_item_taxes ref
          ON ref.business_id = p_business_id
         AND ref.purchase_bill_item_id = v_item.id
         AND ref.tax_rate_id = tid
        WHERE (v_tax_row.tax_rate_id IS NOT NULL AND ref.tax_rate_id = v_tax_row.tax_rate_id)
           OR ref.is_withholding
           OR ref.tax_type = 'withholding'
           OR ref.tax_category = 'withholding'
           OR ref.calculation_order >= v_tax_row.calculation_order;
        IF v_bad_prec_count > 0 THEN
          RAISE EXCEPTION 'Tax "%" references an invalid, withholding, or non-preceding tax.', v_tax_row.tax_name;
        END IF;
      END IF;
    END LOOP;

    SELECT
      COALESCE(SUM(
        CASE WHEN pbit.tax_type = 'inclusive'
          AND pbit.taxable_base = 'line_net'
          AND NOT pbit.is_compound
          AND pbit.tax_category NOT IN ('zero_rated', 'exempt')
          AND NOT (pbit.is_withholding OR pbit.tax_type = 'withholding' OR pbit.tax_category = 'withholding')
        THEN pbit.rate_percent ELSE 0 END
      ), 0),
      BOOL_OR(
        pbit.tax_type = 'inclusive'
        AND pbit.taxable_base = 'line_net'
        AND NOT pbit.is_compound
        AND pbit.tax_category NOT IN ('zero_rated', 'exempt')
        AND NOT (pbit.is_withholding OR pbit.tax_type = 'withholding' OR pbit.tax_category = 'withholding')
      )
    INTO v_incl_pct, v_has_incl
    FROM public.purchase_bill_item_taxes pbit
    WHERE pbit.business_id = p_business_id AND pbit.purchase_bill_item_id = v_item.id;

    SELECT pbit.id INTO v_last_incl_id
    FROM public.purchase_bill_item_taxes pbit
    WHERE pbit.business_id = p_business_id
      AND pbit.purchase_bill_item_id = v_item.id
      AND pbit.tax_type = 'inclusive'
      AND pbit.taxable_base = 'line_net'
      AND NOT pbit.is_compound
      AND pbit.tax_category NOT IN ('zero_rated', 'exempt')
      AND NOT (pbit.is_withholding OR pbit.tax_type = 'withholding' OR pbit.tax_category = 'withholding')
      AND pbit.rate_percent > 0
    ORDER BY pbit.calculation_order DESC, pbit.sort_order DESC, pbit.id DESC
    LIMIT 1;

    v_net_rounded := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
    IF COALESCE(v_has_incl, FALSE) AND v_incl_pct > 0 THEN
      v_sub := public.round_currency(v_net_rounded / (1 + (v_incl_pct / 100)), v_tx_decimals, v_set.rounding_mode);
      v_incl_target := v_net_rounded - v_sub;
    ELSE
      v_sub := v_net_rounded;
      v_incl_target := 0;
    END IF;

    v_incl_acc := 0;
    v_running_excl := v_sub;
    v_add_tax_line := 0;
    v_wht_line := 0;
    v_computed_taxes := '{}'::jsonb;

    FOR v_tax_row IN
      SELECT *
      FROM public.purchase_bill_item_taxes pbit
      WHERE pbit.business_id = p_business_id AND pbit.purchase_bill_item_id = v_item.id
      ORDER BY pbit.calculation_order ASC, pbit.sort_order ASC, pbit.id ASC
    LOOP
      v_eff_withholding := (v_tax_row.is_withholding OR v_tax_row.tax_type = 'withholding' OR v_tax_row.tax_category = 'withholding');
      v_eff_rate := CASE WHEN v_tax_row.tax_category IN ('zero_rated', 'exempt') THEN 0 ELSE v_tax_row.rate_percent END;

      IF v_tax_row.taxable_base = 'gross_with_preceding' OR (v_tax_row.is_compound AND v_tax_row.taxable_base = 'line_net') THEN
        v_tax_base := v_running_excl;
      ELSIF v_tax_row.taxable_base = 'preceding_specific' THEN
        SELECT COALESCE(SUM((v_computed_taxes->>tid::TEXT)::NUMERIC), 0) INTO v_spec_sum
        FROM pg_catalog.unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid;
        v_tax_base := v_sub + v_spec_sum;
      ELSE
        v_tax_base := v_sub;
      END IF;

      IF NOT v_eff_withholding
         AND v_tax_row.tax_type = 'inclusive'
         AND v_tax_row.taxable_base = 'line_net'
         AND v_tax_row.tax_category NOT IN ('zero_rated', 'exempt')
         AND v_eff_rate > 0 THEN
        IF v_tax_row.id = v_last_incl_id THEN
          v_tax_amt := GREATEST(0, v_incl_target - v_incl_acc);
        ELSE
          v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
          v_incl_acc := v_incl_acc + v_tax_amt;
        END IF;
      ELSE
        v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
      END IF;

      IF v_eff_withholding THEN
        v_wht_line := v_wht_line + v_tax_amt;
        v_tax_amt := v_tax_amt * -1;
      ELSE
        v_add_tax_line := v_add_tax_line + v_tax_amt;
        v_running_excl := v_running_excl + v_tax_amt;
        IF v_tax_row.tax_rate_id IS NOT NULL THEN
          v_computed_taxes := pg_catalog.jsonb_set(
            v_computed_taxes,
            ARRAY[v_tax_row.tax_rate_id::TEXT],
            pg_catalog.to_jsonb(COALESCE((v_computed_taxes->>v_tax_row.tax_rate_id::TEXT)::NUMERIC, 0) + v_tax_amt),
            TRUE
          );
        END IF;
      END IF;

      UPDATE public.purchase_bill_item_taxes
      SET taxable_amount = public.round_currency(v_tax_base, v_tx_decimals, v_set.rounding_mode),
          tax_amount = v_tax_amt,
          rate_percent = v_eff_rate,
          is_withholding = v_eff_withholding
      WHERE id = v_tax_row.id;
    END LOOP;

    v_net_tax_line := public.round_currency(v_add_tax_line - v_wht_line, v_tx_decimals, v_set.rounding_mode);
    v_tot := public.round_currency(v_sub + v_net_tax_line, v_tx_decimals, v_set.rounding_mode);

    UPDATE public.purchase_bill_items
    SET discount_amount = v_disc,
        line_subtotal = v_sub,
        line_tax_amount = v_net_tax_line,
        line_total = v_tot
    WHERE id = v_item.id;

    v_sum_sub := v_sum_sub + v_sub;
    v_sum_disc := v_sum_disc + v_disc;
    v_sum_add_tax := v_sum_add_tax + v_add_tax_line;
    v_sum_wht := v_sum_wht + v_wht_line;
    v_sum_tot := v_sum_tot + v_tot;
  END LOOP;

  IF v_count = 0 THEN
    RAISE EXCEPTION 'Purchase bill must have at least one line item before issuance.';
  END IF;

  v_doc_no := public.next_document_number(p_business_id, 'purchase_bill');
  SELECT s.business_snap, s.party_snap INTO v_biz_snap, v_party_snap
  FROM public._build_document_snapshots(p_business_id, v_bill.party_id, NULL) s;

  UPDATE public.purchase_bills
  SET document_number = v_doc_no,
      status = 'issued',
      subtotal = public.round_currency(v_sum_sub, v_tx_decimals, v_set.rounding_mode),
      discount_total = public.round_currency(v_sum_disc, v_tx_decimals, v_set.rounding_mode),
      taxable_amount = public.round_currency(v_sum_sub, v_tx_decimals, v_set.rounding_mode),
      additional_tax_total = public.round_currency(v_sum_add_tax, v_tx_decimals, v_set.rounding_mode),
      gross_total = public.round_currency(v_sum_sub + v_sum_add_tax, v_tx_decimals, v_set.rounding_mode),
      withholding_total = public.round_currency(v_sum_wht, v_tx_decimals, v_set.rounding_mode),
      tax_total = public.round_currency(v_sum_add_tax - v_sum_wht, v_tx_decimals, v_set.rounding_mode),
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
    business_id, document_type, document_id, tax_rate_id, tax_name, tax_code,
    tax_category, tax_type, taxable_base, rate_percent, calculation_order,
    is_compound, is_withholding, taxable_amount, tax_amount,
    base_taxable_amount, base_tax_amount
  )
  SELECT
    p_business_id,
    'purchase_bill',
    p_bill_id,
    pbit.tax_rate_id,
    pbit.tax_name,
    pbit.tax_code,
    pbit.tax_category,
    pbit.tax_type,
    pbit.taxable_base,
    pbit.rate_percent,
    MIN(pbit.calculation_order),
    BOOL_OR(pbit.is_compound),
    pbit.is_withholding,
    public.round_currency(SUM(pbit.taxable_amount), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(pbit.tax_amount), v_tx_decimals, v_set.rounding_mode),
    public.round_currency(SUM(pbit.taxable_amount) * v_bill.exchange_rate, v_base_decimals, v_set.rounding_mode),
    public.round_currency(SUM(pbit.tax_amount) * v_bill.exchange_rate, v_base_decimals, v_set.rounding_mode)
  FROM public.purchase_bill_item_taxes pbit
  WHERE pbit.business_id = p_business_id AND pbit.purchase_bill_id = p_bill_id
  GROUP BY pbit.tax_rate_id, pbit.tax_name, pbit.tax_code, pbit.tax_category, pbit.tax_type, pbit.taxable_base, pbit.rate_percent, pbit.is_withholding;

  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after_json)
  VALUES (
    p_business_id, auth.uid(), 'issue_purchase_bill', 'purchase_bills', p_bill_id,
    pg_catalog.jsonb_build_object(
      'document_number', v_doc_no,
      'gross_total', v_bill.gross_total,
      'withholding_total', v_bill.withholding_total,
      'grand_total', v_bill.grand_total,
      'currency', v_bill.transaction_currency
    )
  );

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);
  RETURN v_bill;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Full-Dataset Server-Side Dashboard Summary RPC (No 500-Row Truncation)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_get_dashboard_summary(
  p_business_id UUID,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_biz public.businesses;
  v_set public.business_settings;
  v_decimals SMALLINT;
  v_rounding TEXT;
  v_customers INT := 0;
  v_vendors INT := 0;
  v_dual_role INT := 0;
  v_products INT := 0;
  v_services INT := 0;
  v_quotations_total INT := 0;
  v_quotations_open INT := 0;
  v_invoices_total INT := 0;
  v_invoices_draft INT := 0;
  v_invoices_overdue INT := 0;
  v_sales_ex_tax NUMERIC(28, 8) := 0;
  v_issued_gross NUMERIC(28, 8) := 0;
  v_receivables_due NUMERIC(28, 8) := 0;
  v_payments_in NUMERIC(28, 8) := 0;
  v_refunds_out NUMERIC(28, 8) := 0;
  v_cash_received NUMERIC(28, 8) := 0;
  v_bills_total INT := 0;
  v_bills_draft INT := 0;
  v_bills_overdue INT := 0;
  v_payables_due NUMERIC(28, 8) := 0;
  v_purchases_ex_tax NUMERIC(28, 8) := 0;
  v_purchases_gross NUMERIC(28, 8) := 0;
  v_expenses_count INT := 0;
  v_expenses_ex_tax NUMERIC(28, 8) := 0;
  v_expenses_gross NUMERIC(28, 8) := 0;
  v_net_profit NUMERIC(28, 8) := 0;
  v_projects_total INT := 0;
  v_projects_active INT := 0;
  v_audit_logs JSONB := '[]'::JSONB;
BEGIN
  IF NOT public.auth_has_business_access(p_business_id) THEN
    RAISE EXCEPTION 'Access denied for the requested business.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses b WHERE b.id = p_business_id AND b.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business not found.';
  END IF;

  SELECT * INTO v_set FROM public.business_settings bs WHERE bs.business_id = p_business_id;
  SELECT COALESCE(v_set.decimal_places_override, c.decimal_places) INTO v_decimals
  FROM public.currencies c WHERE c.code = v_biz.default_currency;
  v_decimals := COALESCE(v_decimals, 2);
  v_rounding := COALESCE(v_set.rounding_mode, 'half_up');

  SELECT
    COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.party_roles pr WHERE pr.business_id = p.business_id AND pr.party_id = p.id AND pr.role = 'customer')),
    COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.party_roles pr WHERE pr.business_id = p.business_id AND pr.party_id = p.id AND pr.role = 'vendor')),
    COUNT(*) FILTER (
      WHERE EXISTS (SELECT 1 FROM public.party_roles pr WHERE pr.business_id = p.business_id AND pr.party_id = p.id AND pr.role = 'customer')
        AND EXISTS (SELECT 1 FROM public.party_roles pr WHERE pr.business_id = p.business_id AND pr.party_id = p.id AND pr.role = 'vendor')
    )
  INTO v_customers, v_vendors, v_dual_role
  FROM public.parties p
  WHERE p.business_id = p_business_id AND p.deleted_at IS NULL;

  SELECT
    COUNT(*) FILTER (WHERE pr.item_type = 'product'),
    COUNT(*) FILTER (WHERE pr.item_type = 'service')
  INTO v_products, v_services
  FROM public.products pr
  WHERE pr.business_id = p_business_id AND pr.deleted_at IS NULL;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE q.status IN ('draft', 'issued', 'sent'))
  INTO v_quotations_total, v_quotations_open
  FROM public.quotations q
  WHERE q.business_id = p_business_id
    AND (p_date_from IS NULL OR q.issue_date >= p_date_from)
    AND (p_date_to IS NULL OR q.issue_date <= p_date_to);

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE i.status = 'draft'),
    COUNT(*) FILTER (WHERE i.status = 'issued' AND vb.payment_status = 'overdue'),
    COALESCE(SUM(CASE WHEN i.status = 'issued' THEN public.round_currency(i.subtotal * i.exchange_rate, v_decimals, v_rounding) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN i.status = 'issued' THEN i.base_grand_total ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN i.status = 'issued' THEN public.round_currency(COALESCE(vb.balance_due, i.grand_total) * i.exchange_rate, v_decimals, v_rounding) ELSE 0 END), 0)
  INTO v_invoices_total, v_invoices_draft, v_invoices_overdue, v_sales_ex_tax, v_issued_gross, v_receivables_due
  FROM public.invoices i
  LEFT JOIN public.v_invoice_balances vb ON vb.invoice_id = i.id AND vb.business_id = i.business_id
  WHERE i.business_id = p_business_id
    AND (p_date_from IS NULL OR i.issue_date >= p_date_from)
    AND (p_date_to IS NULL OR i.issue_date <= p_date_to);

  SELECT COALESCE(SUM(p.base_amount), 0) INTO v_payments_in
  FROM public.payments p
  WHERE p.business_id = p_business_id
    AND p.status = 'recorded'
    AND (p_date_from IS NULL OR p.payment_date >= p_date_from)
    AND (p_date_to IS NULL OR p.payment_date <= p_date_to);

  SELECT COALESCE(SUM(pr.base_amount), 0) INTO v_refunds_out
  FROM public.payment_refunds pr
  WHERE pr.business_id = p_business_id
    AND pr.status = 'recorded'
    AND (p_date_from IS NULL OR pr.refund_date >= p_date_from)
    AND (p_date_to IS NULL OR pr.refund_date <= p_date_to);

  v_cash_received := GREATEST(0, v_payments_in - v_refunds_out);

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE pb.status = 'draft'),
    COUNT(*) FILTER (WHERE pb.status = 'issued' AND pb_bal.payment_status = 'overdue'),
    COALESCE(SUM(CASE WHEN pb.status = 'issued' THEN public.round_currency(COALESCE(pb_bal.balance_due, pb.grand_total) * pb.exchange_rate, v_decimals, v_rounding) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN pb.status = 'issued' THEN public.round_currency(pb.subtotal * pb.exchange_rate, v_decimals, v_rounding) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN pb.status = 'issued' THEN pb.base_grand_total ELSE 0 END), 0)
  INTO v_bills_total, v_bills_draft, v_bills_overdue, v_payables_due, v_purchases_ex_tax, v_purchases_gross
  FROM public.purchase_bills pb
  LEFT JOIN public.v_purchase_bill_balances pb_bal ON pb_bal.purchase_bill_id = pb.id AND pb_bal.business_id = pb.business_id
  WHERE pb.business_id = p_business_id
    AND (p_date_from IS NULL OR pb.issue_date >= p_date_from)
    AND (p_date_to IS NULL OR pb.issue_date <= p_date_to);

  SELECT
    COUNT(*),
    COALESCE(SUM(public.round_currency(e.subtotal * e.exchange_rate, v_decimals, v_rounding)), 0),
    COALESCE(SUM(e.base_total_amount), 0)
  INTO v_expenses_count, v_expenses_ex_tax, v_expenses_gross
  FROM public.expenses e
  WHERE e.business_id = p_business_id
    AND e.status = 'recorded'
    AND (p_date_from IS NULL OR e.expense_date >= p_date_from)
    AND (p_date_to IS NULL OR e.expense_date <= p_date_to);

  v_net_profit := v_sales_ex_tax - v_purchases_ex_tax - v_expenses_ex_tax;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE p.status = 'active')
  INTO v_projects_total, v_projects_active
  FROM public.projects p
  WHERE p.business_id = p_business_id AND p.deleted_at IS NULL;

  IF public.auth_has_permission(p_business_id, 'audit.read') THEN
    SELECT COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', sub.id,
          'businessId', sub.business_id,
          'actorLabel', CASE WHEN sub.actor_user_id IS NULL THEN 'System' ELSE pg_catalog.left(sub.actor_user_id::TEXT, 8) END,
          'actorUserId', sub.actor_user_id,
          'action', sub.action,
          'entityType', sub.entity_type,
          'entityId', sub.entity_id,
          'summary', sub.action || ' on ' || sub.entity_type,
          'afterJson', sub.after_json,
          'createdAt', sub.created_at
        )
        ORDER BY sub.created_at DESC
      ),
      '[]'::JSONB
    ) INTO v_audit_logs
    FROM (
      SELECT al.*
      FROM public.audit_logs al
      WHERE al.business_id = p_business_id
      ORDER BY al.created_at DESC
      LIMIT 6
    ) sub;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'baseCurrency', v_biz.default_currency,
    'dateFrom', p_date_from,
    'dateTo', p_date_to,
    'customers', v_customers,
    'vendors', v_vendors,
    'dualRole', v_dual_role,
    'products', v_products,
    'services', v_services,
    'quotationsTotal', v_quotations_total,
    'quotationsOpen', v_quotations_open,
    'invoicesTotal', v_invoices_total,
    'invoicesDraft', v_invoices_draft,
    'invoicesOverdue', v_invoices_overdue,
    'salesExTaxBaseTotal', public.round_currency(v_sales_ex_tax, v_decimals, v_rounding)::TEXT,
    'issuedBaseTotal', public.round_currency(v_issued_gross, v_decimals, v_rounding)::TEXT,
    'cashReceivedBaseTotal', public.round_currency(v_cash_received, v_decimals, v_rounding)::TEXT,
    'receivablesBaseDue', public.round_currency(v_receivables_due, v_decimals, v_rounding)::TEXT,
    'billsTotal', v_bills_total,
    'billsDraft', v_bills_draft,
    'billsOverdue', v_bills_overdue,
    'payablesBaseDue', public.round_currency(v_payables_due, v_decimals, v_rounding)::TEXT,
    'purchasesExTaxBaseTotal', public.round_currency(v_purchases_ex_tax, v_decimals, v_rounding)::TEXT,
    'purchasesBaseTotal', public.round_currency(v_purchases_gross, v_decimals, v_rounding)::TEXT,
    'expensesCount', v_expenses_count,
    'expensesExTaxBaseTotal', public.round_currency(v_expenses_ex_tax, v_decimals, v_rounding)::TEXT,
    'expensesBaseTotal', public.round_currency(v_expenses_gross, v_decimals, v_rounding)::TEXT,
    'netOperatingProfitBase', public.round_currency(v_net_profit, v_decimals, v_rounding)::TEXT,
    'projectsTotal', v_projects_total,
    'projectsActive', v_projects_active,
    'recentAuditLogs', v_audit_logs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_validate_tax_rate_rules() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_quotation(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_invoice(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_purchase_bill(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_get_dashboard_summary(UUID, DATE, DATE) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.rpc_issue_quotation(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_invoice(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_purchase_bill(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_dashboard_summary(UUID, DATE, DATE) TO authenticated;
