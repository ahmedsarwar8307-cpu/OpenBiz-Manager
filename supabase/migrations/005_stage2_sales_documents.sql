-- OpenBiz Manager — Stage 2 Migration 005
-- Sales Documents: Quotations, Invoices, Line Items, Tax Breakdowns, Version Snapshots,
-- Generated Document Files, and Derived Stage 2 Balance View (zero mutable balance/status copies).

CREATE TABLE IF NOT EXISTS public.quotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'issued', 'sent', 'accepted', 'rejected', 'expired', 'cancelled')
  ),
  party_id UUID NOT NULL,
  salesperson_id UUID,
  template_id UUID,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  expiry_date DATE,
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  subtotal NUMERIC(22, 4) NOT NULL DEFAULT 0,
  discount_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  tax_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  grand_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  base_grand_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  notes TEXT,
  terms TEXT,
  business_snapshot JSONB,
  party_snapshot JSONB,
  converted_invoice_id UUID,
  locked_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, salesperson_id) REFERENCES public.salespeople(business_id, id) ON DELETE SET NULL (salesperson_id),
  FOREIGN KEY (business_id, template_id) REFERENCES public.document_templates(business_id, id) ON DELETE SET NULL (template_id),
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_quotations_business_doc_number
  ON public.quotations(business_id, document_number)
  WHERE document_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_quotations_business_status_date
  ON public.quotations(business_id, status, issue_date DESC);

CREATE INDEX IF NOT EXISTS idx_quotations_business_party
  ON public.quotations(business_id, party_id);

CREATE TRIGGER trg_quotations_updated_at
  BEFORE UPDATE ON public.quotations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.quotation_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL,
  quotation_id UUID NOT NULL,
  line_order INT NOT NULL DEFAULT 0 CHECK (line_order >= 0),
  product_id UUID,
  item_type TEXT NOT NULL DEFAULT 'product' CHECK (item_type IN ('product', 'service')),
  sku TEXT,
  description TEXT NOT NULL CHECK (char_length(trim(description)) > 0),
  quantity NUMERIC(20, 6) NOT NULL CHECK (quantity > 0),
  unit_id UUID,
  unit_symbol TEXT,
  unit_price NUMERIC(20, 6) NOT NULL CHECK (unit_price >= 0),
  discount_type TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percent', 'fixed')),
  discount_value NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  discount_amount NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_rate_id UUID,
  tax_rate_name TEXT,
  tax_type TEXT NOT NULL DEFAULT 'exclusive' CHECK (tax_type IN ('exclusive', 'inclusive', 'withholding')),
  tax_rate_percent NUMERIC(10, 6) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0 AND tax_rate_percent <= 100),
  line_subtotal NUMERIC(22, 4) NOT NULL DEFAULT 0,
  line_tax_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  line_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, quotation_id) REFERENCES public.quotations(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE SET NULL (product_id),
  FOREIGN KEY (business_id, unit_id) REFERENCES public.units(business_id, id) ON DELETE SET NULL (unit_id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_quotation_items_parent
  ON public.quotation_items(business_id, quotation_id, line_order);

CREATE TRIGGER trg_quotation_items_updated_at
  BEFORE UPDATE ON public.quotation_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Invoices store ONLY document lifecycle state ('draft', 'issued', 'cancelled') and rounded totals.
-- Payment statuses ('paid', 'partially_paid', 'overdue', 'unpaid') and balance_due are derived in v_invoice_balances.
CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'cancelled')),
  party_id UUID NOT NULL,
  salesperson_id UUID,
  source_quotation_id UUID,
  template_id UUID,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE,
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  subtotal NUMERIC(22, 4) NOT NULL DEFAULT 0,
  discount_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  tax_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  grand_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  base_grand_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  notes TEXT,
  terms TEXT,
  business_snapshot JSONB,
  party_snapshot JSONB,
  locked_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, salesperson_id) REFERENCES public.salespeople(business_id, id) ON DELETE SET NULL (salesperson_id),
  FOREIGN KEY (business_id, source_quotation_id) REFERENCES public.quotations(business_id, id) ON DELETE SET NULL (source_quotation_id),
  FOREIGN KEY (business_id, template_id) REFERENCES public.document_templates(business_id, id) ON DELETE SET NULL (template_id),
  UNIQUE (business_id, id)
);

ALTER TABLE public.quotations
  DROP CONSTRAINT IF EXISTS fk_quotations_converted_invoice;
ALTER TABLE public.quotations
  ADD CONSTRAINT fk_quotations_converted_invoice
  FOREIGN KEY (business_id, converted_invoice_id) REFERENCES public.invoices(business_id, id)
  ON DELETE SET NULL (converted_invoice_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_business_doc_number
  ON public.invoices(business_id, document_number)
  WHERE document_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_business_status_date
  ON public.invoices(business_id, status, issue_date DESC);

CREATE INDEX IF NOT EXISTS idx_invoices_business_party
  ON public.invoices(business_id, party_id);

CREATE TRIGGER trg_invoices_updated_at
  BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL,
  invoice_id UUID NOT NULL,
  line_order INT NOT NULL DEFAULT 0 CHECK (line_order >= 0),
  product_id UUID,
  item_type TEXT NOT NULL DEFAULT 'product' CHECK (item_type IN ('product', 'service')),
  sku TEXT,
  description TEXT NOT NULL CHECK (char_length(trim(description)) > 0),
  quantity NUMERIC(20, 6) NOT NULL CHECK (quantity > 0),
  unit_id UUID,
  unit_symbol TEXT,
  unit_price NUMERIC(20, 6) NOT NULL CHECK (unit_price >= 0),
  discount_type TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percent', 'fixed')),
  discount_value NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  discount_amount NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_rate_id UUID,
  tax_rate_name TEXT,
  tax_type TEXT NOT NULL DEFAULT 'exclusive' CHECK (tax_type IN ('exclusive', 'inclusive', 'withholding')),
  tax_rate_percent NUMERIC(10, 6) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0 AND tax_rate_percent <= 100),
  line_subtotal NUMERIC(22, 4) NOT NULL DEFAULT 0,
  line_tax_amount NUMERIC(22, 4) NOT NULL DEFAULT 0,
  line_total NUMERIC(22, 4) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE SET NULL (product_id),
  FOREIGN KEY (business_id, unit_id) REFERENCES public.units(business_id, id) ON DELETE SET NULL (unit_id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_invoice_items_parent
  ON public.invoice_items(business_id, invoice_id, line_order);

CREATE TRIGGER trg_invoice_items_updated_at
  BEFORE UPDATE ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.document_tax_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type IN ('quotation', 'invoice')),
  document_id UUID NOT NULL,
  tax_rate_id UUID,
  tax_name TEXT NOT NULL,
  tax_type TEXT NOT NULL CHECK (tax_type IN ('exclusive', 'inclusive', 'withholding')),
  rate_percent NUMERIC(10, 6) NOT NULL,
  taxable_amount NUMERIC(22, 4) NOT NULL,
  tax_amount NUMERIC(22, 4) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_document_tax_lines_doc
  ON public.document_tax_lines(business_id, document_type, document_id);

CREATE TABLE IF NOT EXISTS public.document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type IN ('quotation', 'invoice')),
  document_id UUID NOT NULL,
  version_number INT NOT NULL CHECK (version_number >= 1),
  event_type TEXT NOT NULL CHECK (event_type IN ('issued', 'converted', 'cancelled')),
  snapshot_json JSONB NOT NULL,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, document_type, document_id, version_number),
  UNIQUE (business_id, id)
);

CREATE TABLE IF NOT EXISTS public.document_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type IN ('quotation', 'invoice')),
  document_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  template_key TEXT NOT NULL DEFAULT 'classic_ledger',
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
  storage_path TEXT NOT NULL,
  sha256_hex TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_document_files_doc
  ON public.document_files(business_id, document_type, document_id, created_at DESC);

-- Authoritative Stage 2 derived invoice balance & payment_status view.
-- Stage 3 will extend this view with payment_allocations, refund_allocations, and credit_notes.
CREATE OR REPLACE VIEW public.v_invoice_balances
WITH (security_invoker = true) AS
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
  0::NUMERIC(22, 4) AS gross_paid,
  0::NUMERIC(22, 4) AS refunded_allocated,
  0::NUMERIC(22, 4) AS net_amount_paid,
  0::NUMERIC(22, 4) AS credit_applied,
  CASE
    WHEN i.status = 'cancelled' THEN 0::NUMERIC(22, 4)
    ELSE i.grand_total
  END AS balance_due,
  CASE
    WHEN i.status = 'cancelled' THEN 'cancelled'
    WHEN i.status = 'draft' THEN 'draft'
    WHEN i.due_date IS NOT NULL AND i.due_date < CURRENT_DATE AND i.grand_total > 0 THEN 'overdue'
    WHEN i.grand_total <= 0 THEN 'paid'
    ELSE 'unpaid'
  END AS payment_status
FROM public.invoices i;
