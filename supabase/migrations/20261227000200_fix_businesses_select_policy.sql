-- OpenBiz Manager — Correct businesses_select tenant-correlation bug.
--
-- The original fallback subquery used "bm.business_id = id". Inside the
-- subquery, PostgreSQL resolves the unqualified id to business_memberships.id,
-- not the outer businesses.id. That makes the NOT EXISTS condition effectively
-- true for every creator and lets a removed/suspended creator continue seeing
-- the business row. Correlate explicitly to public.businesses.id instead.
--
-- Existing active members retain access through auth_has_business_access().
-- The creator fallback remains only for legacy businesses with no membership
-- row at all. No business data is changed.

DROP POLICY IF EXISTS businesses_select ON public.businesses;

CREATE POLICY businesses_select
ON public.businesses
FOR SELECT
TO authenticated
USING (
  public.auth_has_business_access(id)
  OR (
    created_by = auth.uid()
    AND NOT EXISTS (
      SELECT 1
      FROM public.business_memberships bm
      WHERE bm.business_id = public.businesses.id
    )
  )
);
