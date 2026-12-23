-- OpenBiz Manager — Final Upgrade Migration 013
-- Forward-only schema upgrade:
-- 1. Business-configurable multi-tax & withholding rates (categories, bases, order, precedence).
-- 2. Normalized multi-tax join/snapshot tables for products, quotations, invoices, and purchase bills.
-- 3. Separate totals breakdown (taxable_amount, additional_tax_total, gross_total, withholding_total, grand_total).
-- 4. One-time / unregistered recipient customer payments & credit notes without forced customer creation.
-- 5. Updated atomic issuance, conversion, payment, credit-note, and save-as-customer RPCs with forced RLS.

-- ---------------------------------------------------------------------------
-- 1. Extend tax_rates for configurable multi-tax & compound/withholding rules
-- ---------------------------------------------------------------------------
ALTER TABLE public.tax_rates
  ADD COLUMN IF NOT EXISTS tax_category TEXT NOT NULL DEFAULT 'standard' CHECK (
    tax_category IN ('standard', 'vat_gst', 'service', 'additional', 'withholding', 'zero_rated', 'exempt')
  ),
  ADD COLUMN IF NOT EXISTS taxable_base TEXT NOT NULL DEFAULT 'line_net' CHECK (
    taxable_base IN ('line_net', 'gross_with_preceding', 'preceding_specific')
  ),
  ADD COLUMN IF NOT EXISTS calculation_order INT NOT NULL DEFAULT 10 CHECK (calculation_order >= 0),
  ADD COLUMN IF NOT EXISTS preceding_tax_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS is_withholding BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public.tax_rates
SET tax_category = CASE
      WHEN tax_type = 'withholding' THEN 'withholding'
      WHEN rate_percent = 0 THEN 'zero_rated'
      ELSE tax_category
    END,
    is_withholding = (tax_type = 'withholding' OR tax_category = 'withholding'),
    taxable_base = CASE
      WHEN is_compound = TRUE THEN 'gross_with_preceding'
      ELSE taxable_base
    END;

-- ---------------------------------------------------------------------------
-- 2. Normalized product default taxes (many-to-many)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.product_default_taxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  tax_rate_id UUID NOT NULL,
  sort_order INT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE CASCADE,
  UNIQUE (business_id, product_id, tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_product_default_taxes_product
  ON public.product_default_taxes(business_id, product_id, sort_order);

INSERT INTO public.product_default_taxes (business_id, product_id, tax_rate_id, sort_order)
SELECT p.business_id, p.id, p.default_tax_rate_id, 0
FROM public.products p
WHERE p.default_tax_rate_id IS NOT NULL
ON CONFLICT (business_id, product_id, tax_rate_id) DO NOTHING;

ALTER TABLE public.product_default_taxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_default_taxes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS product_default_taxes_select ON public.product_default_taxes;
CREATE POLICY product_default_taxes_select ON public.product_default_taxes FOR SELECT
  USING (public.auth_has_business_access(business_id));

DROP POLICY IF EXISTS product_default_taxes_insert ON public.product_default_taxes;
CREATE POLICY product_default_taxes_insert ON public.product_default_taxes FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'core_crm_catalog')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
  );

DROP POLICY IF EXISTS product_default_taxes_update ON public.product_default_taxes;
CREATE POLICY product_default_taxes_update ON public.product_default_taxes FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'core_crm_catalog')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'core_crm_catalog')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
  );

DROP POLICY IF EXISTS product_default_taxes_delete ON public.product_default_taxes;
CREATE POLICY product_default_taxes_delete ON public.product_default_taxes FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'core_crm_catalog')
    AND public.auth_has_business_role(business_id, ARRAY['owner', 'admin', 'manager'])
  );

-- ---------------------------------------------------------------------------
-- 3. Extend sales & purchase header totals + document_tax_lines
-- ---------------------------------------------------------------------------
ALTER TABLE public.quotations
  ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS additional_tax_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gross_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_total NUMERIC(22, 4) NOT NULL DEFAULT 0;

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS additional_tax_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gross_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_total NUMERIC(22, 4) NOT NULL DEFAULT 0;

ALTER TABLE public.purchase_bills
  ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS additional_tax_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gross_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_total NUMERIC(22, 4) NOT NULL DEFAULT 0;

ALTER TABLE public.document_tax_lines
  ADD COLUMN IF NOT EXISTS tax_code TEXT,
  ADD COLUMN IF NOT EXISTS tax_category TEXT NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS taxable_base TEXT NOT NULL DEFAULT 'line_net',
  ADD COLUMN IF NOT EXISTS calculation_order INT NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS is_compound BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_withholding BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS base_taxable_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS base_tax_amount NUMERIC(22, 4) NOT NULL DEFAULT 0;

-- Backfill new total breakdown columns safely under internal transition flag
DO $$
BEGIN
  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);

  UPDATE public.quotations q
  SET taxable_amount = q.subtotal,
      additional_tax_total = CASE WHEN q.tax_total > 0 THEN q.tax_total ELSE 0 END,
      withholding_total = CASE WHEN q.tax_total < 0 THEN ABS(q.tax_total) ELSE 0 END,
      gross_total = q.subtotal + CASE WHEN q.tax_total > 0 THEN q.tax_total ELSE 0 END
  WHERE q.taxable_amount = 0 AND q.subtotal <> 0;

  UPDATE public.invoices i
  SET taxable_amount = i.subtotal,
      additional_tax_total = CASE WHEN i.tax_total > 0 THEN i.tax_total ELSE 0 END,
      withholding_total = CASE WHEN i.tax_total < 0 THEN ABS(i.tax_total) ELSE 0 END,
      gross_total = i.subtotal + CASE WHEN i.tax_total > 0 THEN i.tax_total ELSE 0 END
  WHERE i.taxable_amount = 0 AND i.subtotal <> 0;

  UPDATE public.purchase_bills pb
  SET taxable_amount = pb.subtotal,
      additional_tax_total = CASE WHEN pb.tax_total > 0 THEN pb.tax_total ELSE 0 END,
      withholding_total = CASE WHEN pb.tax_total < 0 THEN ABS(pb.tax_total) ELSE 0 END,
      gross_total = pb.subtotal + CASE WHEN pb.tax_total > 0 THEN pb.tax_total ELSE 0 END
  WHERE pb.taxable_amount = 0 AND pb.subtotal <> 0;

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'false', TRUE);
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Normalized line-item multi-tax snapshot tables (0, 1, 2, 3+ taxes per line)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.quotation_item_taxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  quotation_id UUID NOT NULL,
  quotation_item_id UUID NOT NULL,
  tax_rate_id UUID,
  tax_name TEXT NOT NULL CHECK (char_length(trim(tax_name)) > 0),
  tax_code TEXT,
  tax_category TEXT NOT NULL DEFAULT 'standard' CHECK (
    tax_category IN ('standard', 'vat_gst', 'service', 'additional', 'withholding', 'zero_rated', 'exempt')
  ),
  tax_type TEXT NOT NULL DEFAULT 'exclusive' CHECK (tax_type IN ('exclusive', 'inclusive', 'withholding')),
  taxable_base TEXT NOT NULL DEFAULT 'line_net' CHECK (
    taxable_base IN ('line_net', 'gross_with_preceding', 'preceding_specific')
  ),
  rate_percent NUMERIC(10, 6) NOT NULL DEFAULT 0 CHECK (rate_percent >= 0 AND rate_percent <= 100),
  calculation_order INT NOT NULL DEFAULT 10 CHECK (calculation_order >= 0),
  preceding_tax_ids UUID[] NOT NULL DEFAULT '{}',
  is_compound BOOLEAN NOT NULL DEFAULT FALSE,
  is_withholding BOOLEAN NOT NULL DEFAULT FALSE,
  taxable_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, quotation_id) REFERENCES public.quotations(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, quotation_item_id) REFERENCES public.quotation_items(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_quotation_item_taxes_item
  ON public.quotation_item_taxes(business_id, quotation_item_id, sort_order, calculation_order);

CREATE TABLE IF NOT EXISTS public.invoice_item_taxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL,
  invoice_item_id UUID NOT NULL,
  tax_rate_id UUID,
  tax_name TEXT NOT NULL CHECK (char_length(trim(tax_name)) > 0),
  tax_code TEXT,
  tax_category TEXT NOT NULL DEFAULT 'standard' CHECK (
    tax_category IN ('standard', 'vat_gst', 'service', 'additional', 'withholding', 'zero_rated', 'exempt')
  ),
  tax_type TEXT NOT NULL DEFAULT 'exclusive' CHECK (tax_type IN ('exclusive', 'inclusive', 'withholding')),
  taxable_base TEXT NOT NULL DEFAULT 'line_net' CHECK (
    taxable_base IN ('line_net', 'gross_with_preceding', 'preceding_specific')
  ),
  rate_percent NUMERIC(10, 6) NOT NULL DEFAULT 0 CHECK (rate_percent >= 0 AND rate_percent <= 100),
  calculation_order INT NOT NULL DEFAULT 10 CHECK (calculation_order >= 0),
  preceding_tax_ids UUID[] NOT NULL DEFAULT '{}',
  is_compound BOOLEAN NOT NULL DEFAULT FALSE,
  is_withholding BOOLEAN NOT NULL DEFAULT FALSE,
  taxable_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, invoice_item_id) REFERENCES public.invoice_items(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_invoice_item_taxes_item
  ON public.invoice_item_taxes(business_id, invoice_item_id, sort_order, calculation_order);

CREATE TABLE IF NOT EXISTS public.purchase_bill_item_taxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  purchase_bill_id UUID NOT NULL,
  purchase_bill_item_id UUID NOT NULL,
  tax_rate_id UUID,
  tax_name TEXT NOT NULL CHECK (char_length(trim(tax_name)) > 0),
  tax_code TEXT,
  tax_category TEXT NOT NULL DEFAULT 'standard' CHECK (
    tax_category IN ('standard', 'vat_gst', 'service', 'additional', 'withholding', 'zero_rated', 'exempt')
  ),
  tax_type TEXT NOT NULL DEFAULT 'exclusive' CHECK (tax_type IN ('exclusive', 'inclusive', 'withholding')),
  taxable_base TEXT NOT NULL DEFAULT 'line_net' CHECK (
    taxable_base IN ('line_net', 'gross_with_preceding', 'preceding_specific')
  ),
  rate_percent NUMERIC(10, 6) NOT NULL DEFAULT 0 CHECK (rate_percent >= 0 AND rate_percent <= 100),
  calculation_order INT NOT NULL DEFAULT 10 CHECK (calculation_order >= 0),
  preceding_tax_ids UUID[] NOT NULL DEFAULT '{}',
  is_compound BOOLEAN NOT NULL DEFAULT FALSE,
  is_withholding BOOLEAN NOT NULL DEFAULT FALSE,
  taxable_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, purchase_bill_id) REFERENCES public.purchase_bills(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, purchase_bill_item_id) REFERENCES public.purchase_bill_items(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_purchase_bill_item_taxes_item
  ON public.purchase_bill_item_taxes(business_id, purchase_bill_item_id, sort_order, calculation_order);

-- Backfill existing item taxes
INSERT INTO public.quotation_item_taxes (
  business_id, quotation_id, quotation_item_id, tax_rate_id, tax_name, tax_code,
  tax_category, tax_type, taxable_base, rate_percent, calculation_order,
  is_compound, is_withholding, taxable_amount, tax_amount, sort_order
)
SELECT
  qi.business_id,
  qi.quotation_id,
  qi.id,
  qi.tax_rate_id,
  COALESCE(NULLIF(pg_catalog.btrim(qi.tax_rate_name), ''), tr.name, 'Tax'),
  tr.code,
  CASE
    WHEN qi.tax_type = 'withholding' THEN 'withholding'
    WHEN qi.tax_rate_percent = 0 THEN 'zero_rated'
    ELSE COALESCE(tr.tax_category, 'standard')
  END,
  qi.tax_type,
  COALESCE(tr.taxable_base, 'line_net'),
  qi.tax_rate_percent,
  COALESCE(tr.calculation_order, 10),
  COALESCE(tr.is_compound, FALSE),
  (qi.tax_type = 'withholding' OR COALESCE(tr.is_withholding, FALSE)),
  qi.line_subtotal,
  qi.line_tax_amount,
  0
FROM public.quotation_items qi
LEFT JOIN public.tax_rates tr ON tr.id = qi.tax_rate_id AND tr.business_id = qi.business_id
WHERE (qi.tax_rate_id IS NOT NULL OR qi.tax_rate_percent > 0)
  AND NOT EXISTS (
    SELECT 1 FROM public.quotation_item_taxes qit
    WHERE qit.quotation_item_id = qi.id AND qit.business_id = qi.business_id
  );

INSERT INTO public.invoice_item_taxes (
  business_id, invoice_id, invoice_item_id, tax_rate_id, tax_name, tax_code,
  tax_category, tax_type, taxable_base, rate_percent, calculation_order,
  is_compound, is_withholding, taxable_amount, tax_amount, sort_order
)
SELECT
  ii.business_id,
  ii.invoice_id,
  ii.id,
  ii.tax_rate_id,
  COALESCE(NULLIF(pg_catalog.btrim(ii.tax_rate_name), ''), tr.name, 'Tax'),
  tr.code,
  CASE
    WHEN ii.tax_type = 'withholding' THEN 'withholding'
    WHEN ii.tax_rate_percent = 0 THEN 'zero_rated'
    ELSE COALESCE(tr.tax_category, 'standard')
  END,
  ii.tax_type,
  COALESCE(tr.taxable_base, 'line_net'),
  ii.tax_rate_percent,
  COALESCE(tr.calculation_order, 10),
  COALESCE(tr.is_compound, FALSE),
  (ii.tax_type = 'withholding' OR COALESCE(tr.is_withholding, FALSE)),
  ii.line_subtotal,
  ii.line_tax_amount,
  0
FROM public.invoice_items ii
LEFT JOIN public.tax_rates tr ON tr.id = ii.tax_rate_id AND tr.business_id = ii.business_id
WHERE (ii.tax_rate_id IS NOT NULL OR ii.tax_rate_percent > 0)
  AND NOT EXISTS (
    SELECT 1 FROM public.invoice_item_taxes iit
    WHERE iit.invoice_item_id = ii.id AND iit.business_id = ii.business_id
  );

INSERT INTO public.purchase_bill_item_taxes (
  business_id, purchase_bill_id, purchase_bill_item_id, tax_rate_id, tax_name, tax_code,
  tax_category, tax_type, taxable_base, rate_percent, calculation_order,
  is_compound, is_withholding, taxable_amount, tax_amount, sort_order
)
SELECT
  pbi.business_id,
  pbi.purchase_bill_id,
  pbi.id,
  pbi.tax_rate_id,
  COALESCE(NULLIF(pg_catalog.btrim(pbi.tax_rate_name), ''), tr.name, 'Tax'),
  tr.code,
  CASE
    WHEN pbi.tax_type = 'withholding' THEN 'withholding'
    WHEN pbi.tax_rate_percent = 0 THEN 'zero_rated'
    ELSE COALESCE(tr.tax_category, 'standard')
  END,
  pbi.tax_type,
  COALESCE(tr.taxable_base, 'line_net'),
  pbi.tax_rate_percent,
  COALESCE(tr.calculation_order, 10),
  COALESCE(tr.is_compound, FALSE),
  (pbi.tax_type = 'withholding' OR COALESCE(tr.is_withholding, FALSE)),
  pbi.line_subtotal,
  pbi.line_tax_amount,
  0
FROM public.purchase_bill_items pbi
LEFT JOIN public.tax_rates tr ON tr.id = pbi.tax_rate_id AND tr.business_id = pbi.business_id
WHERE (pbi.tax_rate_id IS NOT NULL OR pbi.tax_rate_percent > 0)
  AND NOT EXISTS (
    SELECT 1 FROM public.purchase_bill_item_taxes pbit
    WHERE pbit.purchase_bill_item_id = pbi.id AND pbit.business_id = pbi.business_id
  );

-- Immutability triggers on line-item tax snapshots for locked documents
CREATE OR REPLACE FUNCTION public.prevent_locked_line_item_tax_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_locked TIMESTAMPTZ;
  v_doc_id UUID;
BEGIN
  IF pg_catalog.current_setting('openbiz.internal_doc_transition', TRUE) = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_TABLE_NAME = 'quotation_item_taxes' THEN
    v_doc_id := COALESCE(NEW.quotation_id, OLD.quotation_id);
    SELECT q.locked_at INTO v_locked FROM public.quotations q WHERE q.id = v_doc_id;
  ELSIF TG_TABLE_NAME = 'invoice_item_taxes' THEN
    v_doc_id := COALESCE(NEW.invoice_id, OLD.invoice_id);
    SELECT i.locked_at INTO v_locked FROM public.invoices i WHERE i.id = v_doc_id;
  ELSE
    v_doc_id := COALESCE(NEW.purchase_bill_id, OLD.purchase_bill_id);
    SELECT pb.locked_at INTO v_locked FROM public.purchase_bills pb WHERE pb.id = v_doc_id;
  END IF;

  IF v_locked IS NOT NULL THEN
    RAISE EXCEPTION 'Line-item tax snapshots on an issued/locked document are immutable.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_quotation_item_taxes_immutable ON public.quotation_item_taxes;
CREATE TRIGGER trg_quotation_item_taxes_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.quotation_item_taxes
  FOR EACH ROW EXECUTE FUNCTION public.prevent_locked_line_item_tax_mutation();

DROP TRIGGER IF EXISTS trg_invoice_item_taxes_immutable ON public.invoice_item_taxes;
CREATE TRIGGER trg_invoice_item_taxes_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_item_taxes
  FOR EACH ROW EXECUTE FUNCTION public.prevent_locked_line_item_tax_mutation();

DROP TRIGGER IF EXISTS trg_purchase_bill_item_taxes_immutable ON public.purchase_bill_item_taxes;
CREATE TRIGGER trg_purchase_bill_item_taxes_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_bill_item_taxes
  FOR EACH ROW EXECUTE FUNCTION public.prevent_locked_line_item_tax_mutation();

-- Force RLS on new line-item tax snapshot tables
ALTER TABLE public.quotation_item_taxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotation_item_taxes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_item_taxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_item_taxes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_bill_item_taxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_bill_item_taxes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS quotation_item_taxes_select ON public.quotation_item_taxes;
CREATE POLICY quotation_item_taxes_select ON public.quotation_item_taxes FOR SELECT
  USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS quotation_item_taxes_insert ON public.quotation_item_taxes;
CREATE POLICY quotation_item_taxes_insert ON public.quotation_item_taxes FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'sales_quotations')
    AND public.auth_has_permission(business_id, 'sales.write')
  );
DROP POLICY IF EXISTS quotation_item_taxes_update ON public.quotation_item_taxes;
CREATE POLICY quotation_item_taxes_update ON public.quotation_item_taxes FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'sales_quotations')
    AND public.auth_has_permission(business_id, 'sales.write')
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'sales_quotations')
    AND public.auth_has_permission(business_id, 'sales.write')
  );
DROP POLICY IF EXISTS quotation_item_taxes_delete ON public.quotation_item_taxes;
CREATE POLICY quotation_item_taxes_delete ON public.quotation_item_taxes FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'sales_quotations')
    AND public.auth_has_permission(business_id, 'sales.write')
  );

DROP POLICY IF EXISTS invoice_item_taxes_select ON public.invoice_item_taxes;
CREATE POLICY invoice_item_taxes_select ON public.invoice_item_taxes FOR SELECT
  USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS invoice_item_taxes_insert ON public.invoice_item_taxes;
CREATE POLICY invoice_item_taxes_insert ON public.invoice_item_taxes FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'sales_invoices')
    AND public.auth_has_permission(business_id, 'sales.write')
  );
DROP POLICY IF EXISTS invoice_item_taxes_update ON public.invoice_item_taxes;
CREATE POLICY invoice_item_taxes_update ON public.invoice_item_taxes FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'sales_invoices')
    AND public.auth_has_permission(business_id, 'sales.write')
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'sales_invoices')
    AND public.auth_has_permission(business_id, 'sales.write')
  );
DROP POLICY IF EXISTS invoice_item_taxes_delete ON public.invoice_item_taxes;
CREATE POLICY invoice_item_taxes_delete ON public.invoice_item_taxes FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'sales_invoices')
    AND public.auth_has_permission(business_id, 'sales.write')
  );

DROP POLICY IF EXISTS purchase_bill_item_taxes_select ON public.purchase_bill_item_taxes;
CREATE POLICY purchase_bill_item_taxes_select ON public.purchase_bill_item_taxes FOR SELECT
  USING (public.auth_has_business_access(business_id));
DROP POLICY IF EXISTS purchase_bill_item_taxes_insert ON public.purchase_bill_item_taxes;
CREATE POLICY purchase_bill_item_taxes_insert ON public.purchase_bill_item_taxes FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_permission(business_id, 'purchases.write')
  );
DROP POLICY IF EXISTS purchase_bill_item_taxes_update ON public.purchase_bill_item_taxes;
CREATE POLICY purchase_bill_item_taxes_update ON public.purchase_bill_item_taxes FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_permission(business_id, 'purchases.write')
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_permission(business_id, 'purchases.write')
  );
DROP POLICY IF EXISTS purchase_bill_item_taxes_delete ON public.purchase_bill_item_taxes;
CREATE POLICY purchase_bill_item_taxes_delete ON public.purchase_bill_item_taxes FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_permission(business_id, 'purchases.write')
  );

-- Update locked document mutation guards to include the new financial breakdown columns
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

  IF v_internal = 'true' THEN
    RETURN NEW;
  END IF;

  IF OLD.locked_at IS NOT NULL THEN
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
      AND NEW.taxable_amount IS NOT DISTINCT FROM OLD.taxable_amount
      AND NEW.additional_tax_total IS NOT DISTINCT FROM OLD.additional_tax_total
      AND NEW.gross_total IS NOT DISTINCT FROM OLD.gross_total
      AND NEW.withholding_total IS NOT DISTINCT FROM OLD.withholding_total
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

  IF NEW.status <> 'draft' OR NEW.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Use the atomic issuance function to issue %.', TG_TABLE_NAME;
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Allow One-Time / Unregistered Recipients on Payments & Credit Notes
-- ---------------------------------------------------------------------------
ALTER TABLE public.payments
  ALTER COLUMN party_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS recipient_label TEXT;

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS chk_payments_party_or_recipient;
ALTER TABLE public.payments
  ADD CONSTRAINT chk_payments_party_or_recipient
  CHECK (
    party_id IS NOT NULL
    OR pg_catalog.char_length(pg_catalog.btrim(COALESCE(recipient_label, ''))) > 0
  );

ALTER TABLE public.credit_notes
  ALTER COLUMN party_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS recipient_label TEXT;

ALTER TABLE public.credit_notes
  DROP CONSTRAINT IF EXISTS chk_credit_notes_party_or_invoice;
ALTER TABLE public.credit_notes
  ADD CONSTRAINT chk_credit_notes_party_or_invoice
  CHECK (
    party_id IS NOT NULL
    OR invoice_id IS NOT NULL
  );

-- ---------------------------------------------------------------------------
-- 6. Atomic Multi-Tax Calculation & Issuance RPCs (Quotations, Invoices, Bills)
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
  v_gross NUMERIC(28, 8);
  v_disc NUMERIC(22, 4);
  v_net NUMERIC(28, 8);
  v_sub NUMERIC(22, 4);
  v_incl_pct NUMERIC(18, 6);
  v_has_incl BOOLEAN;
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

    SELECT COUNT(*) INTO v_tax_count
    FROM public.quotation_item_taxes qit
    WHERE qit.business_id = p_business_id AND qit.quotation_item_id = v_item.id;

    -- Backfill synthetic tax snapshot row if draft came from legacy single-tax columns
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

    SELECT
      COALESCE(SUM(CASE WHEN qit.tax_type = 'inclusive' AND NOT (qit.is_withholding OR qit.tax_type = 'withholding' OR qit.tax_category = 'withholding') THEN qit.rate_percent ELSE 0 END), 0),
      BOOL_OR(qit.tax_type = 'inclusive' AND NOT (qit.is_withholding OR qit.tax_type = 'withholding' OR qit.tax_category = 'withholding'))
    INTO v_incl_pct, v_has_incl
    FROM public.quotation_item_taxes qit
    WHERE qit.business_id = p_business_id AND qit.quotation_item_id = v_item.id;

    IF COALESCE(v_has_incl, FALSE) AND v_incl_pct > 0 THEN
      v_sub := public.round_currency(v_net / (1 + (v_incl_pct / 100)), v_tx_decimals, v_set.rounding_mode);
    ELSE
      v_sub := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
    END IF;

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
        FROM unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid;
        v_tax_base := v_sub + v_spec_sum;
      ELSE
        v_tax_base := v_sub;
      END IF;

      v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
      IF v_eff_withholding THEN
        v_wht_line := v_wht_line + v_tax_amt;
        v_tax_amt := v_tax_amt * -1;
      ELSE
        v_add_tax_line := v_add_tax_line + v_tax_amt;
        v_running_excl := v_running_excl + v_tax_amt;
      END IF;

      UPDATE public.quotation_item_taxes
      SET taxable_amount = public.round_currency(v_tax_base, v_tx_decimals, v_set.rounding_mode),
          tax_amount = v_tax_amt,
          rate_percent = v_eff_rate,
          is_withholding = v_eff_withholding
      WHERE id = v_tax_row.id;

      IF v_tax_row.tax_rate_id IS NOT NULL THEN
        v_computed_taxes := jsonb_set(v_computed_taxes, ARRAY[v_tax_row.tax_rate_id::TEXT], to_jsonb(ABS(v_tax_amt)), TRUE);
      END IF;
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
  v_gross NUMERIC(28, 8);
  v_disc NUMERIC(22, 4);
  v_net NUMERIC(28, 8);
  v_sub NUMERIC(22, 4);
  v_incl_pct NUMERIC(18, 6);
  v_has_incl BOOLEAN;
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

    SELECT
      COALESCE(SUM(CASE WHEN iit.tax_type = 'inclusive' AND NOT (iit.is_withholding OR iit.tax_type = 'withholding' OR iit.tax_category = 'withholding') THEN iit.rate_percent ELSE 0 END), 0),
      BOOL_OR(iit.tax_type = 'inclusive' AND NOT (iit.is_withholding OR iit.tax_type = 'withholding' OR iit.tax_category = 'withholding'))
    INTO v_incl_pct, v_has_incl
    FROM public.invoice_item_taxes iit
    WHERE iit.business_id = p_business_id AND iit.invoice_item_id = v_item.id;

    IF COALESCE(v_has_incl, FALSE) AND v_incl_pct > 0 THEN
      v_sub := public.round_currency(v_net / (1 + (v_incl_pct / 100)), v_tx_decimals, v_set.rounding_mode);
    ELSE
      v_sub := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
    END IF;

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
        FROM unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid;
        v_tax_base := v_sub + v_spec_sum;
      ELSE
        v_tax_base := v_sub;
      END IF;

      v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
      IF v_eff_withholding THEN
        v_wht_line := v_wht_line + v_tax_amt;
        v_tax_amt := v_tax_amt * -1;
      ELSE
        v_add_tax_line := v_add_tax_line + v_tax_amt;
        v_running_excl := v_running_excl + v_tax_amt;
      END IF;

      UPDATE public.invoice_item_taxes
      SET taxable_amount = public.round_currency(v_tax_base, v_tx_decimals, v_set.rounding_mode),
          tax_amount = v_tax_amt,
          rate_percent = v_eff_rate,
          is_withholding = v_eff_withholding
      WHERE id = v_tax_row.id;

      IF v_tax_row.tax_rate_id IS NOT NULL THEN
        v_computed_taxes := jsonb_set(v_computed_taxes, ARRAY[v_tax_row.tax_rate_id::TEXT], to_jsonb(ABS(v_tax_amt)), TRUE);
      END IF;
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
  v_qi RECORD;
  v_new_item_id UUID;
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
    subtotal, discount_total, taxable_amount, additional_tax_total, gross_total, withholding_total,
    tax_total, grand_total, base_grand_total, notes, terms, created_by
  ) VALUES (
    p_business_id, 'draft', v_q.party_id, v_recipient_carry, v_q.salesperson_id, v_q.id, COALESCE(v_inv_tmpl_id, v_q.template_id),
    CURRENT_DATE, CURRENT_DATE + COALESCE(v_terms_days, 30), v_q.transaction_currency, v_q.base_currency, v_q.exchange_rate,
    v_q.subtotal, v_q.discount_total, v_q.taxable_amount, v_q.additional_tax_total, v_q.gross_total, v_q.withholding_total,
    v_q.tax_total, v_q.grand_total, v_q.base_grand_total,
    v_q.notes, COALESCE(NULLIF(v_set.default_invoice_terms, ''), v_q.terms), auth.uid()
  )
  RETURNING * INTO v_inv;
  v_inv_id := v_inv.id;

  FOR v_qi IN
    SELECT * FROM public.quotation_items qi
    WHERE qi.business_id = p_business_id AND qi.quotation_id = p_quotation_id
    ORDER BY qi.line_order ASC
  LOOP
    INSERT INTO public.invoice_items (
      business_id, invoice_id, line_order, product_id, item_type, sku, description,
      quantity, unit_id, unit_symbol, unit_price, discount_type, discount_value, discount_amount,
      tax_rate_id, tax_rate_name, tax_type, tax_rate_percent, line_subtotal, line_tax_amount, line_total
    ) VALUES (
      p_business_id, v_inv_id, v_qi.line_order, v_qi.product_id, v_qi.item_type, v_qi.sku, v_qi.description,
      v_qi.quantity, v_qi.unit_id, v_qi.unit_symbol, v_qi.unit_price, v_qi.discount_type, v_qi.discount_value, v_qi.discount_amount,
      v_qi.tax_rate_id, v_qi.tax_rate_name, v_qi.tax_type, v_qi.tax_rate_percent, v_qi.line_subtotal, v_qi.line_tax_amount, v_qi.line_total
    )
    RETURNING id INTO v_new_item_id;

    INSERT INTO public.invoice_item_taxes (
      business_id, invoice_id, invoice_item_id, tax_rate_id, tax_name, tax_code,
      tax_category, tax_type, taxable_base, rate_percent, calculation_order,
      preceding_tax_ids, is_compound, is_withholding, taxable_amount, tax_amount, sort_order
    )
    SELECT
      p_business_id, v_inv_id, v_new_item_id, qit.tax_rate_id, qit.tax_name, qit.tax_code,
      qit.tax_category, qit.tax_type, qit.taxable_base, qit.rate_percent, qit.calculation_order,
      qit.preceding_tax_ids, qit.is_compound, qit.is_withholding, qit.taxable_amount, qit.tax_amount, qit.sort_order
    FROM public.quotation_item_taxes qit
    WHERE qit.business_id = p_business_id AND qit.quotation_item_id = v_qi.id
    ORDER BY qit.sort_order ASC;
  END LOOP;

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
  v_gross NUMERIC(28, 8);
  v_disc NUMERIC(22, 4);
  v_net NUMERIC(28, 8);
  v_sub NUMERIC(22, 4);
  v_incl_pct NUMERIC(18, 6);
  v_has_incl BOOLEAN;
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

    SELECT
      COALESCE(SUM(CASE WHEN pbit.tax_type = 'inclusive' AND NOT (pbit.is_withholding OR pbit.tax_type = 'withholding' OR pbit.tax_category = 'withholding') THEN pbit.rate_percent ELSE 0 END), 0),
      BOOL_OR(pbit.tax_type = 'inclusive' AND NOT (pbit.is_withholding OR pbit.tax_type = 'withholding' OR pbit.tax_category = 'withholding'))
    INTO v_incl_pct, v_has_incl
    FROM public.purchase_bill_item_taxes pbit
    WHERE pbit.business_id = p_business_id AND pbit.purchase_bill_item_id = v_item.id;

    IF COALESCE(v_has_incl, FALSE) AND v_incl_pct > 0 THEN
      v_sub := public.round_currency(v_net / (1 + (v_incl_pct / 100)), v_tx_decimals, v_set.rounding_mode);
    ELSE
      v_sub := public.round_currency(v_net, v_tx_decimals, v_set.rounding_mode);
    END IF;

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
        FROM unnest(COALESCE(v_tax_row.preceding_tax_ids, '{}'::UUID[])) AS tid;
        v_tax_base := v_sub + v_spec_sum;
      ELSE
        v_tax_base := v_sub;
      END IF;

      v_tax_amt := public.round_currency(v_tax_base * (v_eff_rate / 100), v_tx_decimals, v_set.rounding_mode);
      IF v_eff_withholding THEN
        v_wht_line := v_wht_line + v_tax_amt;
        v_tax_amt := v_tax_amt * -1;
      ELSE
        v_add_tax_line := v_add_tax_line + v_tax_amt;
        v_running_excl := v_running_excl + v_tax_amt;
      END IF;

      UPDATE public.purchase_bill_item_taxes
      SET taxable_amount = public.round_currency(v_tax_base, v_tx_decimals, v_set.rounding_mode),
          tax_amount = v_tax_amt,
          rate_percent = v_eff_rate,
          is_withholding = v_eff_withholding
      WHERE id = v_tax_row.id;

      IF v_tax_row.tax_rate_id IS NOT NULL THEN
        v_computed_taxes := jsonb_set(v_computed_taxes, ARRAY[v_tax_row.tax_rate_id::TEXT], to_jsonb(ABS(v_tax_amt)), TRUE);
      END IF;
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
-- 7. Support One-Time Recipient Payments, Allocations, Credit Notes & Promotion
-- ---------------------------------------------------------------------------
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
  v_recipient_label TEXT := NULL;
  v_alloc_count INT := 0;
BEGIN
  IF NOT public.auth_has_business_role(p_business_id, ARRAY['owner', 'admin', 'accountant', 'manager']) THEN
    RAISE EXCEPTION 'Unauthorized to record customer payments.';
  END IF;
  IF NOT public.auth_is_module_enabled(p_business_id, 'payments') THEN
    RAISE EXCEPTION 'Payments module is disabled for this business.';
  END IF;

  IF p_party_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.parties p
      JOIN public.party_roles pr ON pr.party_id = p.id AND pr.business_id = p.business_id
      WHERE p.id = p_party_id AND p.business_id = p_business_id AND p.deleted_at IS NULL AND pr.role = 'customer'
    ) THEN
      RAISE EXCEPTION 'Customer party not found or lacks customer role.';
    END IF;
  ELSE
    SELECT COUNT(*) INTO v_alloc_count
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb));
    IF v_alloc_count = 0 THEN
      RAISE EXCEPTION 'One-time recipient payments must be allocated directly to at least one issued invoice.';
    END IF;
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

  -- If one-time recipient payment, resolve recipient_label from first allocated invoice before insert
  IF p_party_id IS NULL THEN
    SELECT COALESCE(
      NULLIF(pg_catalog.btrim(i.party_snapshot->>'displayName'), ''),
      NULLIF(pg_catalog.btrim(i.recipient_snapshot->>'displayName'), ''),
      'One-Time Recipient'
    ) INTO v_recipient_label
    FROM public.invoices i
    WHERE i.business_id = p_business_id
      AND i.id = (SELECT (elem->>'invoiceId')::UUID FROM pg_catalog.jsonb_array_elements(p_allocations) elem LIMIT 1);
  END IF;

  v_doc_no := public.next_document_number(p_business_id, 'payment');

  INSERT INTO public.payments (
    business_id, document_number, party_id, recipient_label, payment_date,
    transaction_currency, base_currency, exchange_rate,
    amount, base_amount, payment_method, reference_no, notes, status, created_by
  ) VALUES (
    p_business_id, v_doc_no, p_party_id, v_recipient_label, COALESCE(p_payment_date, CURRENT_DATE),
    p_transaction_currency, v_biz.default_currency, p_exchange_rate,
    v_rounded_amt, v_base_amt, COALESCE(p_payment_method, 'bank_transfer'),
    NULLIF(pg_catalog.btrim(COALESCE(p_reference_no, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''),
    'recorded', auth.uid()
  )
  RETURNING * INTO v_payment;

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
    IF p_party_id IS NOT NULL AND v_inv.party_id IS DISTINCT FROM p_party_id THEN
      RAISE EXCEPTION 'Invoice % belongs to a different customer.', v_inv.document_number;
    END IF;
    IF p_party_id IS NULL AND v_inv.party_id IS NOT NULL THEN
      RAISE EXCEPTION 'Invoice % belongs to a registered customer.', v_inv.document_number;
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
      'currency', p_transaction_currency,
      'is_one_time_recipient', (p_party_id IS NULL)
    )
  );

  RETURN v_payment;
END;
$$;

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
  v_recipient_label TEXT := NULL;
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

  IF p_party_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.parties p
      JOIN public.party_roles pr ON pr.party_id = p.id AND pr.business_id = p.business_id
      WHERE p.id = p_party_id AND p.business_id = p_business_id AND p.deleted_at IS NULL AND pr.role = 'customer'
    ) THEN
      RAISE EXCEPTION 'Customer party not found or lacks customer role.';
    END IF;
  ELSIF p_invoice_id IS NULL THEN
    RAISE EXCEPTION 'Either a customer or a target one-time invoice must be specified for a credit note.';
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
    IF NOT FOUND OR v_inv.status <> 'issued' OR v_inv.transaction_currency <> p_transaction_currency THEN
      RAISE EXCEPTION 'Linked invoice must be an issued invoice in the same currency.';
    END IF;
    IF p_party_id IS NOT NULL AND v_inv.party_id IS DISTINCT FROM p_party_id THEN
      RAISE EXCEPTION 'Linked invoice belongs to a different customer.';
    END IF;
    IF p_party_id IS NULL AND v_inv.party_id IS NOT NULL THEN
      RAISE EXCEPTION 'Linked invoice belongs to a registered customer.';
    END IF;

    v_recipient_label := COALESCE(
      NULLIF(pg_catalog.btrim(v_inv.party_snapshot->>'displayName'), ''),
      NULLIF(pg_catalog.btrim(v_inv.recipient_snapshot->>'displayName'), '')
    );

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
    business_id, document_number, status, party_id, recipient_label, invoice_id, issue_date,
    transaction_currency, base_currency, exchange_rate, total_amount, base_total_amount, reason, created_by
  ) VALUES (
    p_business_id, v_doc_no, 'issued', p_party_id, v_recipient_label, p_invoice_id, COALESCE(p_issue_date, CURRENT_DATE),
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

-- Promote one-time recipient on a document to a permanent customer and link related one-time payments/credits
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

  PERFORM pg_catalog.set_config('openbiz.internal_doc_transition', 'true', TRUE);
  IF p_document_type = 'quotation' THEN
    UPDATE public.quotations SET party_id = v_party.id WHERE id = p_document_id AND party_id IS NULL;
  ELSE
    UPDATE public.invoices SET party_id = v_party.id WHERE id = p_document_id AND party_id IS NULL;

    PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'true', TRUE);
    UPDATE public.payments p
    SET party_id = v_party.id
    WHERE p.business_id = p_business_id
      AND p.party_id IS NULL
      AND EXISTS (
        SELECT 1 FROM public.payment_allocations pa
        WHERE pa.business_id = p_business_id AND pa.payment_id = p.id AND pa.invoice_id = p_document_id
      );

    UPDATE public.credit_notes cn
    SET party_id = v_party.id
    WHERE cn.business_id = p_business_id
      AND cn.party_id IS NULL
      AND cn.invoice_id = p_document_id;
    PERFORM pg_catalog.set_config('openbiz.internal_fin_transition', 'false', TRUE);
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
    IF NOT FOUND
      OR v_inv.party_id IS DISTINCT FROM v_pay.party_id
      OR v_inv.status <> 'issued'
      OR v_inv.transaction_currency <> v_pay.transaction_currency
    THEN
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

REVOKE ALL ON FUNCTION public.rpc_issue_quotation(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_invoice(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_convert_quotation_to_invoice(UUID, UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_purchase_bill(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_record_customer_payment(UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_allocate_customer_payment(UUID, UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_issue_credit_note(UUID, UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_save_one_time_recipient_as_customer(UUID, TEXT, UUID) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.rpc_issue_quotation(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_invoice(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_convert_quotation_to_invoice(UUID, UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_purchase_bill(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_customer_payment(UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_allocate_customer_payment(UUID, UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_credit_note(UUID, UUID, UUID, DATE, CHAR, NUMERIC, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_save_one_time_recipient_as_customer(UUID, TEXT, UUID) TO authenticated;
