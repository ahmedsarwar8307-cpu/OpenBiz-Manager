-- OpenBiz Manager — Stage 5 Migration 011
-- Authoritative reporting views (security_invoker = true, exclusive NUMERIC math)
-- for Top Products & Services Sales and Salespeople Performance, plus cross-module
-- B-tree and trigram search indexes across sales, payments, purchases, expenses, and projects.

-- 1. Line-level issued product/service sales view (supports arbitrary date-range & party filtering under caller RLS)
CREATE OR REPLACE VIEW public.v_product_sales_lines
WITH (security_invoker = true) AS
SELECT
  i.business_id,
  i.id AS invoice_id,
  i.document_number,
  i.issue_date,
  i.party_id,
  i.salesperson_id,
  ii.id AS invoice_item_id,
  ii.product_id,
  ii.item_type,
  COALESCE(NULLIF(ii.sku, ''), p.sku) AS sku,
  COALESCE(p.name, ii.description) AS product_name,
  ii.description AS line_description,
  ii.quantity::NUMERIC(20, 6) AS quantity,
  public.round_currency(
    ii.line_subtotal * i.exchange_rate,
    COALESCE(bs.decimal_places_override, c.decimal_places, 2),
    bs.rounding_mode
  )::NUMERIC(22, 4) AS ex_tax_base,
  public.round_currency(
    ii.line_tax_amount * i.exchange_rate,
    COALESCE(bs.decimal_places_override, c.decimal_places, 2),
    bs.rounding_mode
  )::NUMERIC(22, 4) AS tax_base,
  public.round_currency(
    ii.line_total * i.exchange_rate,
    COALESCE(bs.decimal_places_override, c.decimal_places, 2),
    bs.rounding_mode
  )::NUMERIC(22, 4) AS gross_base
FROM public.invoice_items ii
JOIN public.invoices i
  ON i.business_id = ii.business_id AND i.id = ii.invoice_id
JOIN public.businesses b
  ON b.id = i.business_id
JOIN public.business_settings bs
  ON bs.business_id = i.business_id
JOIN public.currencies c
  ON c.code = b.default_currency
LEFT JOIN public.products p
  ON p.business_id = ii.business_id AND p.id = ii.product_id
WHERE i.status = 'issued';

-- 2. Aggregated Product & Service Sales Summary view (all-time top sellers by ex-tax base revenue)
CREATE OR REPLACE VIEW public.v_product_sales_summary
WITH (security_invoker = true) AS
SELECT
  l.business_id,
  l.product_id,
  l.item_type,
  COALESCE(MAX(l.sku), '') AS sku,
  l.product_name,
  COUNT(DISTINCT l.invoice_id)::INT AS invoice_count,
  COALESCE(SUM(l.quantity), 0)::NUMERIC(20, 6) AS quantity_sold,
  COALESCE(SUM(l.ex_tax_base), 0)::NUMERIC(22, 4) AS ex_tax_base,
  COALESCE(SUM(l.tax_base), 0)::NUMERIC(22, 4) AS tax_base,
  COALESCE(SUM(l.gross_base), 0)::NUMERIC(22, 4) AS gross_base
FROM public.v_product_sales_lines l
GROUP BY l.business_id, l.product_id, l.item_type, l.product_name;

-- 3. Authoritative Salesperson Performance view (derived strictly from issued invoices & derived balances)
CREATE OR REPLACE VIEW public.v_salesperson_performance
WITH (security_invoker = true) AS
SELECT
  sp.business_id,
  sp.id AS salesperson_id,
  sp.name,
  sp.email,
  sp.is_active,
  sp.commission_rate::NUMERIC(10, 4) AS commission_rate,
  COUNT(i.id)::INT AS invoice_count,
  COALESCE(SUM(
    public.round_currency(
      i.subtotal * i.exchange_rate,
      COALESCE(bs.decimal_places_override, c.decimal_places, 2),
      bs.rounding_mode
    )
  ), 0)::NUMERIC(22, 4) AS revenue_ex_tax_base,
  COALESCE(SUM(
    public.round_currency(
      i.tax_total * i.exchange_rate,
      COALESCE(bs.decimal_places_override, c.decimal_places, 2),
      bs.rounding_mode
    )
  ), 0)::NUMERIC(22, 4) AS tax_total_base,
  COALESCE(SUM(i.base_grand_total), 0)::NUMERIC(22, 4) AS gross_invoiced_base,
  COALESCE(SUM(
    public.round_currency(
      COALESCE(ib.net_amount_paid, 0) * i.exchange_rate,
      COALESCE(bs.decimal_places_override, c.decimal_places, 2),
      bs.rounding_mode
    )
  ), 0)::NUMERIC(22, 4) AS cash_collected_base,
  COALESCE(SUM(
    public.round_currency(
      COALESCE(ib.balance_due, i.grand_total) * i.exchange_rate,
      COALESCE(bs.decimal_places_override, c.decimal_places, 2),
      bs.rounding_mode
    )
  ), 0)::NUMERIC(22, 4) AS outstanding_base,
  public.round_currency(
    COALESCE(SUM(
      public.round_currency(
        i.subtotal * i.exchange_rate,
        COALESCE(bs.decimal_places_override, c.decimal_places, 2),
        bs.rounding_mode
      )
    ), 0) * (sp.commission_rate / 100),
    COALESCE(bs.decimal_places_override, c.decimal_places, 2),
    bs.rounding_mode
  )::NUMERIC(22, 4) AS estimated_commission_base
FROM public.salespeople sp
JOIN public.businesses b
  ON b.id = sp.business_id
JOIN public.business_settings bs
  ON bs.business_id = sp.business_id
JOIN public.currencies c
  ON c.code = b.default_currency
LEFT JOIN public.invoices i
  ON i.business_id = sp.business_id
  AND i.salesperson_id = sp.id
  AND i.status = 'issued'
LEFT JOIN public.v_invoice_balances ib
  ON ib.business_id = i.business_id
  AND ib.invoice_id = i.id
WHERE sp.deleted_at IS NULL
GROUP BY
  sp.business_id,
  sp.id,
  sp.name,
  sp.email,
  sp.is_active,
  sp.commission_rate,
  bs.decimal_places_override,
  c.decimal_places,
  bs.rounding_mode;

-- 4. Stage 5 Cross-Module Reporting & Search Indexes
CREATE INDEX IF NOT EXISTS idx_invoices_business_salesperson_date
  ON public.invoices(business_id, salesperson_id, issue_date DESC)
  WHERE status = 'issued';

CREATE INDEX IF NOT EXISTS idx_invoice_items_business_product_invoice
  ON public.invoice_items(business_id, product_id, invoice_id);

CREATE INDEX IF NOT EXISTS idx_payments_business_party_date
  ON public.payments(business_id, party_id, payment_date DESC);

CREATE INDEX IF NOT EXISTS idx_payment_refunds_business_date
  ON public.payment_refunds(business_id, refund_date DESC);

CREATE INDEX IF NOT EXISTS idx_credit_notes_business_party_date
  ON public.credit_notes(business_id, party_id, issue_date DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_bills_business_party_date
  ON public.purchase_bills(business_id, party_id, issue_date DESC);

CREATE INDEX IF NOT EXISTS idx_vendor_payments_business_party_date
  ON public.vendor_payments(business_id, party_id, payment_date DESC);

CREATE INDEX IF NOT EXISTS idx_expenses_business_cat_date
  ON public.expenses(business_id, category_id, expense_date DESC);

CREATE INDEX IF NOT EXISTS idx_project_costs_business_date
  ON public.project_costs(business_id, cost_date DESC);

CREATE INDEX IF NOT EXISTS idx_quotations_doc_number_trgm
  ON public.quotations USING gin (document_number gin_trgm_ops)
  WHERE document_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_doc_number_trgm
  ON public.invoices USING gin (document_number gin_trgm_ops)
  WHERE document_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_bills_doc_number_trgm
  ON public.purchase_bills USING gin (document_number gin_trgm_ops)
  WHERE document_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_expenses_description_trgm
  ON public.expenses USING gin (description gin_trgm_ops);
