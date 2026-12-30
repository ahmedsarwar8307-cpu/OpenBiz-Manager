-- OpenBiz Manager — Require an active business membership for business-row reads.
--
-- The original creator fallback used "bm.business_id = id". PostgreSQL resolved
-- the unqualified id to business_memberships.id, so the fallback could bypass
-- membership status. Production currently has no businesses without a
-- membership, and rpc_create_business creates the owner membership in the same
-- transaction. Remove the unnecessary fallback: an active membership is the
-- sole authority for reading a business row.

DROP POLICY IF EXISTS businesses_select ON public.businesses;

CREATE POLICY businesses_select
ON public.businesses
FOR SELECT
TO authenticated
USING (public.auth_has_business_access(id));
