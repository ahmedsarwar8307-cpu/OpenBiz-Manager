-- OpenBiz Manager — Stage 1 Migration 001
-- Extensions, deterministic currency rounding, currency catalog, and timestamp triggers.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

-- Deterministic currency rounding matching the frontend/demo Decimal engine.
-- Supports half_up, half_even (banker's rounding), and half_down for 0-4+ decimals.
CREATE OR REPLACE FUNCTION public.round_currency(
  p_amount NUMERIC,
  p_decimal_places SMALLINT,
  p_rounding_mode TEXT DEFAULT 'half_up'
)
RETURNS NUMERIC
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
  v_scale NUMERIC;
  v_scaled NUMERIC;
  v_sign NUMERIC;
  v_abs NUMERIC;
  v_floor NUMERIC;
  v_frac NUMERIC;
  v_rounded NUMERIC;
BEGIN
  IF p_decimal_places < 0 OR p_decimal_places > 6 THEN
    RAISE EXCEPTION 'Unsupported decimal precision: %', p_decimal_places;
  END IF;

  v_scale := pg_catalog.power(10::NUMERIC, p_decimal_places);
  v_scaled := p_amount * v_scale;
  v_sign := CASE WHEN v_scaled < 0 THEN -1 ELSE 1 END;
  v_abs := pg_catalog.abs(v_scaled);
  v_floor := pg_catalog.floor(v_abs);
  v_frac := v_abs - v_floor;

  IF p_rounding_mode = 'half_up' THEN
    IF v_frac >= 0.5 THEN
      v_rounded := v_floor + 1;
    ELSE
      v_rounded := v_floor;
    END IF;
  ELSIF p_rounding_mode = 'half_down' THEN
    IF v_frac > 0.5 THEN
      v_rounded := v_floor + 1;
    ELSE
      v_rounded := v_floor;
    END IF;
  ELSIF p_rounding_mode = 'half_even' THEN
    IF v_frac > 0.5 THEN
      v_rounded := v_floor + 1;
    ELSIF v_frac < 0.5 THEN
      v_rounded := v_floor;
    ELSE
      IF pg_catalog.mod(v_floor::NUMERIC, 2) = 0 THEN
        v_rounded := v_floor;
      ELSE
        v_rounded := v_floor + 1;
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported rounding mode: %', p_rounding_mode;
  END IF;

  RETURN (v_sign * v_rounded) / v_scale;
END;
$$;

CREATE TABLE IF NOT EXISTS public.currencies (
  code CHAR(3) PRIMARY KEY,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  decimal_places SMALLINT NOT NULL CHECK (decimal_places BETWEEN 0 AND 4),
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

INSERT INTO public.currencies (code, name, symbol, decimal_places)
VALUES
  ('PKR', 'Pakistani Rupee', 'Rs.', 2),
  ('USD', 'US Dollar', '$', 2),
  ('EUR', 'Euro', '€', 2),
  ('GBP', 'British Pound', '£', 2),
  ('JPY', 'Japanese Yen', '¥', 0),
  ('KWD', 'Kuwaiti Dinar', 'KD', 3),
  ('BHD', 'Bahraini Dinar', 'BD', 3),
  ('OMR', 'Omani Rial', 'OMR', 3),
  ('AED', 'UAE Dirham', 'AED', 2),
  ('SAR', 'Saudi Riyal', 'SAR', 2),
  ('INR', 'Indian Rupee', '₹', 2),
  ('CAD', 'Canadian Dollar', 'CA$', 2),
  ('AUD', 'Australian Dollar', 'A$', 2),
  ('CHF', 'Swiss Franc', 'CHF', 2),
  ('CNY', 'Chinese Yuan', '¥', 2)
ON CONFLICT (code) DO NOTHING;
