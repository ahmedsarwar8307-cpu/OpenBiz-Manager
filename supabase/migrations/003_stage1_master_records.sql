-- OpenBiz Manager — Stage 1 Migration 003
-- Normalized master records: unified parties (customers/vendors), addresses, categories, units, products/services, and salespeople.

CREATE TABLE IF NOT EXISTS public.parties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) > 0),
  legal_name TEXT,
  email TEXT,
  phone TEXT,
  tax_id TEXT,
  default_currency CHAR(3) REFERENCES public.currencies(code),
  payment_terms_days INT NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_parties_business_active
  ON public.parties(business_id, is_active) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_parties_display_name_trgm
  ON public.parties USING GIN (display_name gin_trgm_ops);

CREATE TRIGGER trg_parties_updated_at
  BEFORE UPDATE ON public.parties
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.party_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL,
  party_id UUID NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('customer', 'vendor')),
  credit_limit NUMERIC(22, 4) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  opening_balance NUMERIC(22, 4) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE CASCADE,
  UNIQUE (business_id, party_id, role),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_party_roles_lookup
  ON public.party_roles(business_id, role, party_id);

CREATE TRIGGER trg_party_roles_updated_at
  BEFORE UPDATE ON public.party_roles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.party_addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL,
  party_id UUID NOT NULL,
  address_type TEXT NOT NULL DEFAULT 'billing' CHECK (address_type IN ('billing', 'shipping', 'registered')),
  line1 TEXT NOT NULL,
  line2 TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  country_code CHAR(2) NOT NULL DEFAULT 'US',
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, party_id) REFERENCES public.parties(business_id, id) ON DELETE CASCADE,
  UNIQUE (business_id, id)
);

CREATE TRIGGER trg_party_addresses_updated_at
  BEFORE UPDATE ON public.party_addresses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.product_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  parent_id UUID,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, parent_id) REFERENCES public.product_categories(business_id, id) ON DELETE SET NULL (parent_id),
  UNIQUE (business_id, name),
  UNIQUE (business_id, id)
);

CREATE TRIGGER trg_product_categories_updated_at
  BEFORE UPDATE ON public.product_categories
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  symbol TEXT NOT NULL CHECK (char_length(trim(symbol)) > 0),
  precision_scale SMALLINT NOT NULL DEFAULT 2 CHECK (precision_scale BETWEEN 0 AND 6),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, symbol),
  UNIQUE (business_id, id)
);

CREATE TRIGGER trg_units_updated_at
  BEFORE UPDATE ON public.units
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL CHECK (item_type IN ('product', 'service')),
  sku TEXT,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  description TEXT,
  category_id UUID,
  unit_id UUID,
  default_price NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (default_price >= 0),
  default_cost NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (default_cost >= 0),
  default_tax_rate_id UUID,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (business_id, category_id) REFERENCES public.product_categories(business_id, id) ON DELETE SET NULL (category_id),
  FOREIGN KEY (business_id, unit_id) REFERENCES public.units(business_id, id) ON DELETE SET NULL (unit_id),
  FOREIGN KEY (business_id, default_tax_rate_id) REFERENCES public.tax_rates(business_id, id) ON DELETE SET NULL (default_tax_rate_id),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_products_business_type
  ON public.products(business_id, item_type, is_active) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_products_name_trgm
  ON public.products USING GIN (name gin_trgm_ops);

CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.salespeople (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  membership_id UUID,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  email TEXT,
  phone TEXT,
  commission_rate NUMERIC(8, 4) NOT NULL DEFAULT 0 CHECK (commission_rate >= 0 AND commission_rate <= 100),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (business_id, membership_id) REFERENCES public.business_memberships(business_id, id) ON DELETE SET NULL (membership_id),
  UNIQUE (business_id, id)
);

CREATE TRIGGER trg_salespeople_updated_at
  BEFORE UPDATE ON public.salespeople
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
