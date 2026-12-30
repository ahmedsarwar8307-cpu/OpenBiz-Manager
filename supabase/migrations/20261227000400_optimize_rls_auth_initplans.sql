-- OpenBiz Manager — Optimize auth helper calls in frequently evaluated RLS policies.
--
-- Supabase's auth_rls_initplan advisor identified per-row evaluation of auth.uid()
-- and auth.jwt() in these policies. Scalar subqueries let PostgreSQL evaluate
-- these stable request claims once per statement without changing access rules.

DROP POLICY IF EXISTS businesses_insert ON public.businesses;
CREATE POLICY businesses_insert ON public.businesses FOR INSERT
  WITH CHECK ((SELECT auth.uid()) = created_by);

DROP POLICY IF EXISTS business_invitations_select ON public.business_invitations;
CREATE POLICY business_invitations_select ON public.business_invitations FOR SELECT
  USING (
    public.auth_has_permission(business_id, 'rbac.manage'::text)
    OR (
      status = 'pending'::text
      AND lower(invited_email) = lower(COALESCE(((SELECT auth.jwt()) ->> 'email'::text), ''::text))
    )
  );

DROP POLICY IF EXISTS notifications_select ON public.notifications;
CREATE POLICY notifications_select ON public.notifications FOR SELECT
  USING (
    public.auth_has_business_access(business_id)
    AND ((user_id IS NULL) OR (user_id = (SELECT auth.uid())))
  );

DROP POLICY IF EXISTS notifications_update ON public.notifications;
CREATE POLICY notifications_update ON public.notifications FOR UPDATE
  USING (
    public.auth_has_business_access(business_id)
    AND ((user_id IS NULL) OR (user_id = (SELECT auth.uid())))
  )
  WITH CHECK (
    public.auth_has_business_access(business_id)
    AND ((user_id IS NULL) OR (user_id = (SELECT auth.uid())))
  );

DROP POLICY IF EXISTS saved_filters_delete ON public.saved_filters;
CREATE POLICY saved_filters_delete ON public.saved_filters FOR DELETE
  USING (
    public.auth_has_business_access(business_id)
    AND (user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS saved_filters_insert ON public.saved_filters;
CREATE POLICY saved_filters_insert ON public.saved_filters FOR INSERT
  WITH CHECK (
    public.auth_has_business_access(business_id)
    AND (user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS saved_filters_select ON public.saved_filters;
CREATE POLICY saved_filters_select ON public.saved_filters FOR SELECT
  USING (
    public.auth_has_business_access(business_id)
    AND ((user_id = (SELECT auth.uid())) OR (is_shared = true))
  );

DROP POLICY IF EXISTS saved_filters_update ON public.saved_filters;
CREATE POLICY saved_filters_update ON public.saved_filters FOR UPDATE
  USING (
    public.auth_has_business_access(business_id)
    AND (user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    public.auth_has_business_access(business_id)
    AND (user_id = (SELECT auth.uid()))
  );
