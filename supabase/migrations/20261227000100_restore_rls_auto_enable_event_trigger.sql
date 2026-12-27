-- OpenBiz Manager — Restore the production RLS auto-enable event trigger.
--
-- Production already has public.rls_auto_enable() and event trigger ensure_rls.
-- This migration makes that security guard reproducible for fresh installations
-- and safely verifies/re-enables the existing production trigger.
-- It changes no business data and exposes no callable API RPC.

CREATE OR REPLACE FUNCTION public.rls_auto_enable()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
  tbl name;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
    IF cmd.schema_name IS NOT NULL
      AND cmd.schema_name IN ('public')
      AND cmd.schema_name NOT IN ('pg_catalog','information_schema')
      AND cmd.schema_name NOT LIKE 'pg_toast%'
      AND cmd.schema_name NOT LIKE 'pg_temp%'
    THEN
      BEGIN
        SELECT c.relname INTO tbl
        FROM pg_catalog.pg_class c
        WHERE c.oid = cmd.objid;

        EXECUTE format(
          'alter table if exists %I.%I enable row level security',
          cmd.schema_name,
          tbl
        );
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
    ELSE
      RAISE LOG
        'rls_auto_enable: skip % (either system schema or not in enforced list: %.)',
        cmd.object_identity,
        cmd.schema_name;
    END IF;
  END LOOP;
END;
$function$;
DO $ensure_event_trigger$
DECLARE
  existing_trigger RECORD;
BEGIN
  SELECT evtfoid, evtevent, evttags, evtenabled
  INTO existing_trigger
  FROM pg_catalog.pg_event_trigger
  WHERE evtname = 'ensure_rls';

  IF NOT FOUND THEN
    EXECUTE
      'CREATE EVENT TRIGGER ensure_rls
       ON ddl_command_end
       WHEN TAG IN (''CREATE TABLE'', ''CREATE TABLE AS'', ''SELECT INTO'')
       EXECUTE FUNCTION public.rls_auto_enable()';
  ELSE
    IF existing_trigger.evtfoid <> ('public.rls_auto_enable()'::REGPROCEDURE)::OID
      OR existing_trigger.evtevent <> 'ddl_command_end'
      OR existing_trigger.evttags IS DISTINCT FROM
        ARRAY['CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO']::TEXT[]
    THEN
      RAISE EXCEPTION
        'Existing ensure_rls event trigger does not match the expected production definition; refusing to replace it.';
    END IF;

    IF existing_trigger.evtenabled <> 'O' THEN
      EXECUTE 'ALTER EVENT TRIGGER ensure_rls ENABLE';
    END IF;
  END IF;
END;
$ensure_event_trigger$;

REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated, service_role;
