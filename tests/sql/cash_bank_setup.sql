CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
END $$;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid $$;

CREATE TABLE public.businesses (id uuid PRIMARY KEY);
CREATE TABLE public.currencies (code char(3) PRIMARY KEY);
CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  actor_user_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  after_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.auth_has_business_access(p_business_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $test_role$
  SELECT p_business_id::text = coalesce(current_setting('test.allowed_business_id',true),p_business_id::text)
$test_role$;
CREATE OR REPLACE FUNCTION public.auth_has_business_role(p_business_id uuid, p_roles text[])
RETURNS boolean LANGUAGE sql STABLE AS $test_role$
  SELECT p_business_id::text = coalesce(current_setting('test.allowed_business_id',true),p_business_id::text)
    AND coalesce(current_setting('test.business_role',true),'owner') = ANY(p_roles)
$test_role$;
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END;
$$;

-- Simulate the internal event-trigger helper and ensure migrations never expose it as RPC.
CREATE OR REPLACE FUNCTION public.rls_auto_enable()
RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = 'pg_catalog'
AS $$ BEGIN NULL; END; $$;
CREATE EVENT TRIGGER test_rls_auto_enable
  ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();

-- Minimal source-document fixtures used by migration 020 linking tests.
CREATE TABLE public.payments (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, amount numeric(22,4) NOT NULL, transaction_currency char(3) NOT NULL DEFAULT 'PKR',
  payment_date date NOT NULL, status text NOT NULL DEFAULT 'recorded'
);
CREATE TABLE public.payment_refunds (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, original_payment_id uuid NOT NULL,
  amount numeric(22,4) NOT NULL, refund_date date NOT NULL, status text NOT NULL DEFAULT 'recorded'
);
CREATE TABLE public.vendor_payments (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, amount numeric(22,4) NOT NULL, transaction_currency char(3) NOT NULL DEFAULT 'PKR',
  payment_date date NOT NULL, status text NOT NULL DEFAULT 'recorded'
);
CREATE TABLE public.vendor_payment_refunds (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, original_vendor_payment_id uuid NOT NULL,
  amount numeric(22,4) NOT NULL, refund_date date NOT NULL, status text NOT NULL DEFAULT 'recorded'
);
CREATE TABLE public.expenses (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, total numeric(22,4) NOT NULL DEFAULT 0, total_amount numeric(22,4) NOT NULL DEFAULT 0, transaction_currency char(3) NOT NULL DEFAULT 'PKR',
  expense_date date NOT NULL, status text NOT NULL DEFAULT 'recorded'
);

CREATE TABLE public.products (id uuid PRIMARY KEY, business_id uuid NOT NULL, deleted_at timestamptz);
CREATE TABLE public.parties (id uuid PRIMARY KEY, business_id uuid NOT NULL, deleted_at timestamptz);
CREATE TABLE public.party_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL, party_id uuid NOT NULL, role text NOT NULL);
CREATE TABLE public.invoices (id uuid PRIMARY KEY, business_id uuid NOT NULL, status text NOT NULL DEFAULT 'issued', party_id uuid, transaction_currency char(3) NOT NULL DEFAULT 'PKR', exchange_rate numeric(22,8) NOT NULL DEFAULT 1, grand_total numeric(22,4) NOT NULL DEFAULT 1000);
CREATE VIEW public.v_invoice_balances AS
SELECT i.id AS invoice_id,i.business_id,i.grand_total,0::numeric(22,4) AS credit_applied,
  900::numeric(22,4) AS gross_paid,0::numeric(22,4) AS refunded_allocated
FROM public.invoices i;

CREATE TABLE public.purchase_bills (
  id uuid PRIMARY KEY, business_id uuid NOT NULL, document_number text NOT NULL, status text NOT NULL,
  party_id uuid NOT NULL, issue_date date NOT NULL, due_date date, transaction_currency char(3) NOT NULL, exchange_rate numeric(22,8) NOT NULL DEFAULT 1,
  grand_total numeric(22,4) NOT NULL
);
CREATE TABLE public.vendor_payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL, purchase_bill_id uuid NOT NULL,
  allocated_amount numeric(22,4) NOT NULL
);
CREATE TABLE public.purchase_bill_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL, purchase_bill_id uuid NOT NULL,
  product_id uuid NOT NULL, quantity numeric(22,4) NOT NULL, unit_cost numeric(22,4) NOT NULL
);
CREATE TABLE public.vendor_refund_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL, vendor_payment_refund_id uuid NOT NULL,
  purchase_bill_id uuid NOT NULL, refunded_amount numeric(22,4) NOT NULL
);
