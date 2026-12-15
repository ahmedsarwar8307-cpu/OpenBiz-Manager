-- OpenBiz Manager — Stage 3 Migration 007
-- Authoritative Financial Ledger: Customer Payments, Payment Allocations, Refunds & Reversals,
-- Credit Notes, Vendor Purchase Bills, Vendor Payments & Refunds, General Expenses,
-- and Authoritative Derived Balance Views (v_invoice_balances, v_purchase_bill_balances).

-- Expand document_tax_lines to support purchase_bill alongside quotation and invoice
ALTER TABLE public.document_tax_lines
  DROP CONSTRAINT IF EXISTS document_tax_lines_document_type_check;
ALTER TABLE public.document_tax_lines
  ADD CONSTRAINT document_tax_lines_document_type_check
  CHECK (document_type IN ('quotation', 'invoice', 'purchase_bill'));

-- 1. Customer Payments (authoritative cash-in ledger)
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT NOT NULL,
  party_id UUID NOT NULL,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  amount NUMERIC(22, 4) NOT NULL CHECK (amount > 0),
  base_amount NUMERIC(22, 4) NOT NULL CHECK (base_amount >= 0),
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (
    payment_method IN ('bank_transfer', 'cash', 'card', 'cheque', 'online', 'other')
  ),
  reference_no TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'reversed')),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, document_number),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_payments_business_date
  ON public.payments(business_id, payment_date DESC);

CREATE INDEX IF NOT EXISTS idx_payments_business_party
  ON public.payments(business_id, party_id);

CREATE TRIGGER trg_payments_updated_at
  BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. Customer Payment Allocations (multi-invoice & partial payment allocations)
CREATE TABLE IF NOT EXISTS public.payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL,
  invoice_id UUID NOT NULL,
  allocated_amount NUMERIC(22, 4) NOT NULL CHECK (allocated_amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, payment_id) REFERENCES public.payments(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, payment_id, invoice_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_payment_allocations_invoice
  ON public.payment_allocations(business_id, invoice_id);

CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment
  ON public.payment_allocations(business_id, payment_id);

-- 3. Customer Payment Refunds & Reversals
CREATE TABLE IF NOT EXISTS public.payment_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  refund_number TEXT NOT NULL,
  original_payment_id UUID NOT NULL,
  refund_type TEXT NOT NULL DEFAULT 'refund' CHECK (refund_type IN ('refund', 'reversal')),
  refund_date DATE NOT NULL DEFAULT CURRENT_DATE,
  amount NUMERIC(22, 4) NOT NULL CHECK (amount > 0),
  base_amount NUMERIC(22, 4) NOT NULL CHECK (base_amount >= 0),
  unallocated_refund_amount NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (unallocated_refund_amount >= 0),
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (
    payment_method IN ('bank_transfer', 'cash', 'card', 'cheque', 'online', 'other')
  ),
  reference_no TEXT,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) > 0),
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'voided')),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, original_payment_id) REFERENCES public.payments(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, refund_number),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_payment_refunds_payment
  ON public.payment_refunds(business_id, original_payment_id);

CREATE TRIGGER trg_payment_refunds_updated_at
  BEFORE UPDATE ON public.payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. Customer Refund Allocations (linked to original payment_allocations)
-- Unallocated refunds carry zero rows here and never alter invoice balances.
CREATE TABLE IF NOT EXISTS public.refund_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  payment_refund_id UUID NOT NULL,
  original_payment_allocation_id UUID NOT NULL,
  invoice_id UUID NOT NULL,
  refunded_amount NUMERIC(22, 4) NOT NULL CHECK (refunded_amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, payment_refund_id) REFERENCES public.payment_refunds(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, original_payment_allocation_id) REFERENCES public.payment_allocations(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, payment_refund_id, original_payment_allocation_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_refund_allocations_invoice
  ON public.refund_allocations(business_id, invoice_id);

-- 5. Customer Credit Notes (controlled invoice balance reduction without editing issued invoices)
CREATE TABLE IF NOT EXISTS public.credit_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'voided')),
  party_id UUID NOT NULL,
  invoice_id UUID,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  total_amount NUMERIC(22, 4) NOT NULL CHECK (total_amount > 0),
  base_total_amount NUMERIC(22, 4) NOT NULL CHECK (base_total_amount >= 0),
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) > 0),
  locked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, invoice_id) REFERENCES public.invoices(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, document_number),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_credit_notes_invoice
  ON public.credit_notes(business_id, invoice_id);

CREATE TRIGGER trg_credit_notes_updated_at
  BEFORE UPDATE ON public.credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 6. Vendor Purchase Bills (zero mutable balance/payment-status copies)
CREATE TABLE IF NOT EXISTS public.purchase_bills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT,
  vendor_bill_number TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'cancelled')),
  party_id UUID NOT NULL,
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
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_bills_business_doc_number
  ON public.purchase_bills(business_id, document_number)
  WHERE document_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_bills_business_status_date
  ON public.purchase_bills(business_id, status, issue_date DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_bills_business_party
  ON public.purchase_bills(business_id, party_id);

CREATE TRIGGER trg_purchase_bills_updated_at
  BEFORE UPDATE ON public.purchase_bills
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 7. Vendor Purchase Bill Line Items
CREATE TABLE IF NOT EXISTS public.purchase_bill_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL,
  purchase_bill_id UUID NOT NULL,
  line_order INT NOT NULL DEFAULT 0 CHECK (line_order >= 0),
  product_id UUID,
  item_type TEXT NOT NULL DEFAULT 'product' CHECK (item_type IN ('product', 'service')),
  sku TEXT,
  description TEXT NOT NULL CHECK (char_length(trim(description)) > 0),
  quantity NUMERIC(20, 6) NOT NULL CHECK (quantity > 0),
  unit_id UUID,
  unit_symbol TEXT,
  unit_cost NUMERIC(20, 6) NOT NULL CHECK (unit_cost >= 0),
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
  FOREIGN KEY (business_id, purchase_bill_id) REFERENCES public.purchase_bills(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE SET NULL (product_id),
  FOREIGN KEY (business_id, unit_id) REFERENCES public.units(business_id, id) ON DELETE SET NULL (unit_id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_purchase_bill_items_parent
  ON public.purchase_bill_items(business_id, purchase_bill_id, line_order);

CREATE TRIGGER trg_purchase_bill_items_updated_at
  BEFORE UPDATE ON public.purchase_bill_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 8. Vendor Payments (strictly separate from customer payments)
CREATE TABLE IF NOT EXISTS public.vendor_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT NOT NULL,
  party_id UUID NOT NULL,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  amount NUMERIC(22, 4) NOT NULL CHECK (amount > 0),
  base_amount NUMERIC(22, 4) NOT NULL CHECK (base_amount >= 0),
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (
    payment_method IN ('bank_transfer', 'cash', 'card', 'cheque', 'online', 'other')
  ),
  reference_no TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'reversed')),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, document_number),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_vendor_payments_business_date
  ON public.vendor_payments(business_id, payment_date DESC);

CREATE TRIGGER trg_vendor_payments_updated_at
  BEFORE UPDATE ON public.vendor_payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 9. Vendor Payment Allocations
CREATE TABLE IF NOT EXISTS public.vendor_payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  vendor_payment_id UUID NOT NULL,
  purchase_bill_id UUID NOT NULL,
  allocated_amount NUMERIC(22, 4) NOT NULL CHECK (allocated_amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, vendor_payment_id) REFERENCES public.vendor_payments(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, purchase_bill_id) REFERENCES public.purchase_bills(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, vendor_payment_id, purchase_bill_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_vendor_payment_allocations_bill
  ON public.vendor_payment_allocations(business_id, purchase_bill_id);

-- 10. Vendor Payment Refunds & Reversals
CREATE TABLE IF NOT EXISTS public.vendor_payment_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  refund_number TEXT NOT NULL,
  original_vendor_payment_id UUID NOT NULL,
  refund_type TEXT NOT NULL DEFAULT 'refund' CHECK (refund_type IN ('refund', 'reversal')),
  refund_date DATE NOT NULL DEFAULT CURRENT_DATE,
  amount NUMERIC(22, 4) NOT NULL CHECK (amount > 0),
  base_amount NUMERIC(22, 4) NOT NULL CHECK (base_amount >= 0),
  unallocated_refund_amount NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (unallocated_refund_amount >= 0),
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (
    payment_method IN ('bank_transfer', 'cash', 'card', 'cheque', 'online', 'other')
  ),
  reference_no TEXT,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) > 0),
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'voided')),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, original_vendor_payment_id) REFERENCES public.vendor_payments(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, refund_number),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_vendor_payment_refunds_payment
  ON public.vendor_payment_refunds(business_id, original_vendor_payment_id);

CREATE TRIGGER trg_vendor_payment_refunds_updated_at
  BEFORE UPDATE ON public.vendor_payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 11. Vendor Refund Allocations
CREATE TABLE IF NOT EXISTS public.vendor_refund_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  vendor_payment_refund_id UUID NOT NULL,
  original_vendor_payment_allocation_id UUID NOT NULL,
  purchase_bill_id UUID NOT NULL,
  refunded_amount NUMERIC(22, 4) NOT NULL CHECK (refunded_amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, vendor_payment_refund_id) REFERENCES public.vendor_payment_refunds(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, original_vendor_payment_allocation_id) REFERENCES public.vendor_payment_allocations(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, purchase_bill_id) REFERENCES public.purchase_bills(business_id, id) ON DELETE RESTRICT,
  UNIQUE (business_id, vendor_payment_refund_id, original_vendor_payment_allocation_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_vendor_refund_allocations_bill
  ON public.vendor_refund_allocations(business_id, purchase_bill_id);

-- 12. Expense Categories
CREATE TABLE IF NOT EXISTS public.expense_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, name),
  UNIQUE (business_id, id)
);

CREATE TRIGGER trg_expense_categories_updated_at
  BEFORE UPDATE ON public.expense_categories
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 13. General Operating Expenses
CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  document_number TEXT NOT NULL,
  category_id UUID NOT NULL,
  party_id UUID,
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (
    payment_method IN ('bank_transfer', 'cash', 'card', 'cheque', 'online', 'other')
  ),
  reference_no TEXT,
  transaction_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  base_currency CHAR(3) NOT NULL REFERENCES public.currencies(code),
  exchange_rate NUMERIC(20, 8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  subtotal NUMERIC(22, 4) NOT NULL CHECK (subtotal >= 0),
  tax_rate_id UUID,
  tax_rate_name TEXT,
  tax_amount NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount NUMERIC(22, 4) NOT NULL CHECK (total_amount > 0),
  base_total_amount NUMERIC(22, 4) NOT NULL CHECK (base_total_amount >= 0),
  description TEXT NOT NULL CHECK (char_length(trim(description)) > 0),
  receipt_file_name TEXT,
  receipt_storage_path TEXT,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'voided')),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, category_id) REFERENCES public.expense_categories(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE SET NULL (party_id),
  FOREIGN KEY (business_id, tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (tax_rate_id),
  UNIQUE (business_id, document_number),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_expenses_business_date
  ON public.expenses(business_id, expense_date DESC);

CREATE INDEX IF NOT EXISTS idx_expenses_business_category
  ON public.expenses(business_id, category_id);

CREATE TRIGGER trg_expenses_updated_at
  BEFORE UPDATE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Authoritative Stage 3 derived invoice balance view (extends Stage 2 v_invoice_balances)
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
    (COALESCE(at.gross_paid, 0) - COALESCE(rt.refunded_allocated, 0))::NUMERIC(22, 4) AS net_amount_paid,
    COALESCE(ct.credit_applied, 0)::NUMERIC(22, 4) AS credit_applied,
    CASE
      WHEN i.status = 'cancelled' THEN 0::NUMERIC(22, 4)
      ELSE (
        i.grand_total
        - (COALESCE(at.gross_paid, 0) - COALESCE(rt.refunded_allocated, 0))
        - COALESCE(ct.credit_applied, 0)
      )::NUMERIC(22, 4)
    END AS balance_due
  FROM public.invoices i
  LEFT JOIN alloc_totals at ON at.invoice_id = i.id AND at.business_id = i.business_id
  LEFT JOIN refund_totals rt ON rt.invoice_id = i.id AND rt.business_id = i.business_id
  LEFT JOIN credit_totals ct ON ct.invoice_id = i.id AND ct.business_id = i.business_id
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
    WHEN (calc.net_amount_paid + calc.credit_applied) > 0 THEN 'partially_paid'
    ELSE 'unpaid'
  END AS payment_status
FROM calc;

-- Authoritative Stage 3 derived vendor purchase bill balance view (strictly separate from customer receivables)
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
    (COALESCE(at.gross_paid, 0) - COALESCE(rt.refunded_allocated, 0))::NUMERIC(22, 4) AS net_amount_paid,
    CASE
      WHEN pb.status = 'cancelled' THEN 0::NUMERIC(22, 4)
      ELSE (
        pb.grand_total
        - (COALESCE(at.gross_paid, 0) - COALESCE(rt.refunded_allocated, 0))
      )::NUMERIC(22, 4)
    END AS balance_due
  FROM public.purchase_bills pb
  LEFT JOIN alloc_totals at ON at.purchase_bill_id = pb.id AND at.business_id = pb.business_id
  LEFT JOIN refund_totals rt ON rt.purchase_bill_id = pb.id AND rt.business_id = pb.business_id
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
    WHEN calc.net_amount_paid > 0 THEN 'partially_paid'
    ELSE 'unpaid'
  END AS payment_status
FROM calc;
