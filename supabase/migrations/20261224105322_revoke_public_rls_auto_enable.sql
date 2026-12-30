-- Safe source for production migration 20261224105322.
-- On clean installs the event-trigger function does not exist yet, so this is
-- intentionally a no-op. Migration 20261227000100 creates the function and
-- applies the revoke after the full schema is present.
DO $revoke_rls_function$
BEGIN
  IF pg_catalog.to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$revoke_rls_function$;
