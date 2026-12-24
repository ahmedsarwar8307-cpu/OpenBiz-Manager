-- OpenBiz Manager — security hardening migration
-- rls_auto_enable is an internal PostgreSQL event-trigger function, not a
-- client-callable RPC. Keep the event trigger attached while removing API access.
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM anon, authenticated;
