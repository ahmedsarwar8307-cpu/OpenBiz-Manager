-- OpenBiz Manager — Reconstructed production grant migration 20261224142616
--
-- The original SQL source for this already-applied production migration was not
-- present in the Git branches. This forward-compatible source reproduces the
-- verified production privilege snapshot at that point in the migration chain:
--   * authenticated receives CRUD on the 53 core public business tables
--   * global reference table currencies remains read-only
--   * later 019/020/00400 tables are created afterward and remain RPC-write-only
-- No default privileges are changed, so future tables do not inherit CRUD grants.

GRANT USAGE ON SCHEMA public TO authenticated;

DO $grant_core_tables$
DECLARE
  t RECORD;
BEGIN
  FOR t IN
    SELECT c.relname
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND c.relname <> 'currencies'
  LOOP
    EXECUTE pg_catalog.format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated',
      t.relname
    );
  END LOOP;
END;
$grant_core_tables$;
