-- OpenBiz Manager — Stage 6 Migration 012
-- Employee RBAC (role_permissions, business_invitations, database-enforced permission helpers & RPCs),
-- Audit Log query indexes, and enforced RLS policies.

CREATE TABLE IF NOT EXISTS public.role_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  role_key TEXT NOT NULL CHECK (
    role_key IN ('owner', 'admin', 'manager', 'salesperson', 'accountant', 'viewer')
  ),
  permission_key TEXT NOT NULL CHECK (
    permission_key IN (
      'documents.read',
      'sales.write',
      'payments.write',
      'purchases.write',
      'expenses.write',
      'projects.write',
      'reports.export',
      'audit.read',
      'settings.manage',
      'rbac.manage'
    )
  ),
  is_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, role_key, permission_key),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_role_permissions_business_role
  ON public.role_permissions(business_id, role_key);

CREATE TRIGGER trg_role_permissions_updated_at
  BEFORE UPDATE ON public.role_permissions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.business_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  invited_email TEXT NOT NULL CHECK (char_length(trim(invited_email)) > 3),
  role_key TEXT NOT NULL CHECK (
    role_key IN ('admin', 'manager', 'salesperson', 'accountant', 'viewer')
  ),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'accepted', 'revoked', 'expired')
  ),
  invited_by UUID NOT NULL,
  accepted_by UUID,
  accepted_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '14 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_business_invitations_pending_email
  ON public.business_invitations(business_id, lower(trim(invited_email)))
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_business_invitations_business_status
  ON public.business_invitations(business_id, status, created_at DESC);

CREATE TRIGGER trg_business_invitations_updated_at
  BEFORE UPDATE ON public.business_invitations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Audit log search & filter indexes
CREATE INDEX IF NOT EXISTS idx_audit_logs_business_action
  ON public.audit_logs(business_id, action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_business_entity
  ON public.audit_logs(business_id, entity_type, created_at DESC);

-- Seed canonical role permissions for a business
CREATE OR REPLACE FUNCTION public.seed_default_role_permissions(p_business_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.role_permissions (business_id, role_key, permission_key, is_allowed)
  VALUES
    -- owner
    (p_business_id, 'owner', 'documents.read', TRUE),
    (p_business_id, 'owner', 'sales.write', TRUE),
    (p_business_id, 'owner', 'payments.write', TRUE),
    (p_business_id, 'owner', 'purchases.write', TRUE),
    (p_business_id, 'owner', 'expenses.write', TRUE),
    (p_business_id, 'owner', 'projects.write', TRUE),
    (p_business_id, 'owner', 'reports.export', TRUE),
    (p_business_id, 'owner', 'audit.read', TRUE),
    (p_business_id, 'owner', 'settings.manage', TRUE),
    (p_business_id, 'owner', 'rbac.manage', TRUE),
    -- admin
    (p_business_id, 'admin', 'documents.read', TRUE),
    (p_business_id, 'admin', 'sales.write', TRUE),
    (p_business_id, 'admin', 'payments.write', TRUE),
    (p_business_id, 'admin', 'purchases.write', TRUE),
    (p_business_id, 'admin', 'expenses.write', TRUE),
    (p_business_id, 'admin', 'projects.write', TRUE),
    (p_business_id, 'admin', 'reports.export', TRUE),
    (p_business_id, 'admin', 'audit.read', TRUE),
    (p_business_id, 'admin', 'settings.manage', TRUE),
    (p_business_id, 'admin', 'rbac.manage', TRUE),
    -- manager
    (p_business_id, 'manager', 'documents.read', TRUE),
    (p_business_id, 'manager', 'sales.write', TRUE),
    (p_business_id, 'manager', 'payments.write', TRUE),
    (p_business_id, 'manager', 'purchases.write', TRUE),
    (p_business_id, 'manager', 'expenses.write', TRUE),
    (p_business_id, 'manager', 'projects.write', TRUE),
    (p_business_id, 'manager', 'reports.export', TRUE),
    (p_business_id, 'manager', 'audit.read', FALSE),
    (p_business_id, 'manager', 'settings.manage', FALSE),
    (p_business_id, 'manager', 'rbac.manage', FALSE),
    -- salesperson
    (p_business_id, 'salesperson', 'documents.read', TRUE),
    (p_business_id, 'salesperson', 'sales.write', TRUE),
    (p_business_id, 'salesperson', 'payments.write', FALSE),
    (p_business_id, 'salesperson', 'purchases.write', FALSE),
    (p_business_id, 'salesperson', 'expenses.write', FALSE),
    (p_business_id, 'salesperson', 'projects.write', FALSE),
    (p_business_id, 'salesperson', 'reports.export', FALSE),
    (p_business_id, 'salesperson', 'audit.read', FALSE),
    (p_business_id, 'salesperson', 'settings.manage', FALSE),
    (p_business_id, 'salesperson', 'rbac.manage', FALSE),
    -- accountant
    (p_business_id, 'accountant', 'documents.read', TRUE),
    (p_business_id, 'accountant', 'sales.write', FALSE),
    (p_business_id, 'accountant', 'payments.write', TRUE),
    (p_business_id, 'accountant', 'purchases.write', TRUE),
    (p_business_id, 'accountant', 'expenses.write', TRUE),
    (p_business_id, 'accountant', 'projects.write', FALSE),
    (p_business_id, 'accountant', 'reports.export', TRUE),
    (p_business_id, 'accountant', 'audit.read', TRUE),
    (p_business_id, 'accountant', 'settings.manage', FALSE),
    (p_business_id, 'accountant', 'rbac.manage', FALSE),
    -- viewer
    (p_business_id, 'viewer', 'documents.read', TRUE),
    (p_business_id, 'viewer', 'sales.write', FALSE),
    (p_business_id, 'viewer', 'payments.write', FALSE),
    (p_business_id, 'viewer', 'purchases.write', FALSE),
    (p_business_id, 'viewer', 'expenses.write', FALSE),
    (p_business_id, 'viewer', 'projects.write', FALSE),
    (p_business_id, 'viewer', 'reports.export', FALSE),
    (p_business_id, 'viewer', 'audit.read', FALSE),
    (p_business_id, 'viewer', 'settings.manage', FALSE),
    (p_business_id, 'viewer', 'rbac.manage', FALSE)
  ON CONFLICT (business_id, role_key, permission_key) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_seed_business_role_permissions()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.seed_default_role_permissions(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_businesses_seed_role_permissions ON public.businesses;
CREATE TRIGGER trg_businesses_seed_role_permissions
  AFTER INSERT ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.trg_fn_seed_business_role_permissions();

-- Backfill existing businesses
DO $$
DECLARE
  v_biz RECORD;
BEGIN
  FOR v_biz IN SELECT id FROM public.businesses LOOP
    PERFORM public.seed_default_role_permissions(v_biz.id);
  END LOOP;
END;
$$;

-- Database-enforced permission check honoring role_permissions & employee_rbac module
CREATE OR REPLACE FUNCTION public.auth_has_permission(
  p_business_id UUID,
  p_permission_key TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role TEXT;
  v_allowed BOOLEAN;
BEGIN
  SELECT bm.role_key INTO v_role
  FROM public.business_memberships bm
  WHERE bm.business_id = p_business_id
    AND bm.user_id = auth.uid()
    AND bm.status = 'active';

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_role IN ('owner', 'admin') THEN
    RETURN TRUE;
  END IF;

  IF NOT public.auth_is_module_enabled(p_business_id, 'employee_rbac') THEN
    RETURN p_permission_key = 'documents.read';
  END IF;

  SELECT rp.is_allowed INTO v_allowed
  FROM public.role_permissions rp
  WHERE rp.business_id = p_business_id
    AND rp.role_key = v_role
    AND rp.permission_key = p_permission_key;

  RETURN COALESCE(v_allowed, FALSE);
END;
$$;

-- Invite an employee by email (requires employee_rbac module enabled + rbac.manage)
CREATE OR REPLACE FUNCTION public.rpc_invite_business_member(
  p_business_id UUID,
  p_invited_email TEXT,
  p_role_key TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_email TEXT;
  v_inv_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.auth_is_module_enabled(p_business_id, 'employee_rbac') THEN
    RAISE EXCEPTION 'Employee Accounts & Permissions module is disabled for this business.';
  END IF;

  IF NOT public.auth_has_permission(p_business_id, 'rbac.manage') THEN
    RAISE EXCEPTION 'Insufficient permissions to invite team members.';
  END IF;

  IF p_role_key NOT IN ('admin', 'manager', 'salesperson', 'accountant', 'viewer') THEN
    RAISE EXCEPTION 'Invalid invitation role: %', p_role_key;
  END IF;

  v_email := lower(pg_catalog.btrim(p_invited_email));
  IF pg_catalog.char_length(v_email) < 4 OR v_email NOT LIKE '%@%.%' THEN
    RAISE EXCEPTION 'A valid email address is required.';
  END IF;

  INSERT INTO public.business_invitations (
    business_id, invited_email, role_key, status, invited_by
  ) VALUES (
    p_business_id, v_email, p_role_key, 'pending', v_user_id
  )
  RETURNING id INTO v_inv_id;

  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, after_json
  ) VALUES (
    p_business_id,
    v_user_id,
    'invite_team_member',
    'business_invitations',
    v_inv_id,
    pg_catalog.jsonb_build_object('invited_email', v_email, 'role_key', p_role_key)
  );

  RETURN v_inv_id;
END;
$$;

-- Revoke a pending invitation
CREATE OR REPLACE FUNCTION public.rpc_revoke_business_invitation(
  p_business_id UUID,
  p_invitation_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_inv RECORD;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.auth_has_permission(p_business_id, 'rbac.manage') THEN
    RAISE EXCEPTION 'Insufficient permissions to revoke invitations.';
  END IF;

  SELECT * INTO v_inv
  FROM public.business_invitations bi
  WHERE bi.id = p_invitation_id
    AND bi.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found in active business.';
  END IF;

  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending invitations can be revoked.';
  END IF;

  UPDATE public.business_invitations
  SET status = 'revoked'
  WHERE id = v_inv.id;

  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, before_json, after_json
  ) VALUES (
    p_business_id,
    v_user_id,
    'revoke_team_invitation',
    'business_invitations',
    v_inv.id,
    pg_catalog.jsonb_build_object('status', v_inv.status, 'invited_email', v_inv.invited_email),
    pg_catalog.jsonb_build_object('status', 'revoked')
  );
END;
$$;

-- Accept a pending invitation matching authenticated user JWT email
CREATE OR REPLACE FUNCTION public.rpc_accept_business_invitation(
  p_invitation_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_jwt_email TEXT;
  v_inv RECORD;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  v_jwt_email := lower(pg_catalog.btrim(COALESCE(auth.jwt() ->> 'email', '')));
  IF v_jwt_email = '' THEN
    RAISE EXCEPTION 'Verified user email is required to accept an invitation.';
  END IF;

  SELECT * INTO v_inv
  FROM public.business_invitations bi
  WHERE bi.id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found.';
  END IF;

  IF v_inv.status <> 'pending' OR v_inv.expires_at < pg_catalog.now() THEN
    RAISE EXCEPTION 'Invitation is no longer active.';
  END IF;

  IF lower(pg_catalog.btrim(v_inv.invited_email)) <> v_jwt_email THEN
    RAISE EXCEPTION 'Invitation email does not match the signed-in account.';
  END IF;

  INSERT INTO public.business_memberships (
    business_id, user_id, role_key, status, invited_email, joined_at
  ) VALUES (
    v_inv.business_id, v_user_id, v_inv.role_key, 'active', v_jwt_email, pg_catalog.now()
  )
  ON CONFLICT (business_id, user_id)
  DO UPDATE SET
    role_key = EXCLUDED.role_key,
    status = 'active',
    invited_email = EXCLUDED.invited_email;

  UPDATE public.business_invitations
  SET status = 'accepted',
      accepted_by = v_user_id,
      accepted_at = pg_catalog.now()
  WHERE id = v_inv.id;

  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, after_json
  ) VALUES (
    v_inv.business_id,
    v_user_id,
    'accept_team_invitation',
    'business_invitations',
    v_inv.id,
    pg_catalog.jsonb_build_object('role_key', v_inv.role_key, 'email', v_jwt_email)
  );

  RETURN v_inv.business_id;
END;
$$;

-- Update member role/status with last-owner lock protection
CREATE OR REPLACE FUNCTION public.rpc_update_member_role_status(
  p_business_id UUID,
  p_membership_id UUID,
  p_role_key TEXT,
  p_status TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_member RECORD;
  v_other_owners INT;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.auth_is_module_enabled(p_business_id, 'employee_rbac') THEN
    RAISE EXCEPTION 'Employee Accounts & Permissions module is disabled for this business.';
  END IF;

  IF NOT public.auth_has_permission(p_business_id, 'rbac.manage') THEN
    RAISE EXCEPTION 'Insufficient permissions to modify team members.';
  END IF;

  IF p_role_key NOT IN ('owner', 'admin', 'manager', 'salesperson', 'accountant', 'viewer') THEN
    RAISE EXCEPTION 'Invalid role key: %', p_role_key;
  END IF;

  IF p_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'Invalid member status: %', p_status;
  END IF;

  SELECT * INTO v_member
  FROM public.business_memberships bm
  WHERE bm.id = p_membership_id
    AND bm.business_id = p_business_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team membership not found.';
  END IF;

  IF v_member.role_key = 'owner' AND (p_role_key <> 'owner' OR p_status <> 'active') THEN
    SELECT pg_catalog.count(*)::INT INTO v_other_owners
    FROM public.business_memberships bm
    WHERE bm.business_id = p_business_id
      AND bm.id <> v_member.id
      AND bm.role_key = 'owner'
      AND bm.status = 'active';

    IF v_other_owners = 0 THEN
      RAISE EXCEPTION 'Cannot demote or suspend the last active business owner.';
    END IF;
  END IF;

  UPDATE public.business_memberships
  SET role_key = p_role_key,
      status = p_status
  WHERE id = v_member.id;

  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, before_json, after_json
  ) VALUES (
    p_business_id,
    v_user_id,
    'update_member_role',
    'business_memberships',
    v_member.id,
    pg_catalog.jsonb_build_object('role_key', v_member.role_key, 'status', v_member.status),
    pg_catalog.jsonb_build_object('role_key', p_role_key, 'status', p_status)
  );
END;
$$;

-- Update single role permission flag
CREATE OR REPLACE FUNCTION public.rpc_update_role_permission(
  p_business_id UUID,
  p_role_key TEXT,
  p_permission_key TEXT,
  p_is_allowed BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.auth_is_module_enabled(p_business_id, 'employee_rbac') THEN
    RAISE EXCEPTION 'Employee Accounts & Permissions module is disabled for this business.';
  END IF;

  IF NOT public.auth_has_permission(p_business_id, 'rbac.manage') THEN
    RAISE EXCEPTION 'Insufficient permissions to edit role permissions.';
  END IF;

  IF p_role_key = 'owner' AND NOT p_is_allowed THEN
    RAISE EXCEPTION 'Owner permissions cannot be revoked.';
  END IF;

  INSERT INTO public.role_permissions (business_id, role_key, permission_key, is_allowed)
  VALUES (p_business_id, p_role_key, p_permission_key, p_is_allowed)
  ON CONFLICT (business_id, role_key, permission_key)
  DO UPDATE SET is_allowed = EXCLUDED.is_allowed;

  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, after_json
  ) VALUES (
    p_business_id,
    v_user_id,
    'update_role_permission',
    'role_permissions',
    p_business_id,
    pg_catalog.jsonb_build_object('role_key', p_role_key, 'permission_key', p_permission_key, 'is_allowed', p_is_allowed)
  );
END;
$$;

-- Toggle module safely with audit trail
CREATE OR REPLACE FUNCTION public.rpc_set_module_enabled(
  p_business_id UUID,
  p_module_key TEXT,
  p_is_enabled BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_mod RECORD;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.auth_has_permission(p_business_id, 'settings.manage') THEN
    RAISE EXCEPTION 'Insufficient permissions to manage modules.';
  END IF;

  SELECT * INTO v_mod
  FROM public.business_modules bm
  WHERE bm.business_id = p_business_id
    AND bm.module_key = p_module_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Module % not found for business.', p_module_key;
  END IF;

  UPDATE public.business_modules
  SET is_enabled = p_is_enabled,
      enabled_at = CASE WHEN p_is_enabled THEN pg_catalog.now() ELSE enabled_at END,
      disabled_at = CASE WHEN NOT p_is_enabled THEN pg_catalog.now() ELSE disabled_at END
  WHERE id = v_mod.id;

  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, before_json, after_json
  ) VALUES (
    p_business_id,
    v_user_id,
    'toggle_module',
    'business_modules',
    v_mod.id,
    pg_catalog.jsonb_build_object('module_key', p_module_key, 'is_enabled', v_mod.is_enabled),
    pg_catalog.jsonb_build_object('module_key', p_module_key, 'is_enabled', p_is_enabled)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.seed_default_role_permissions(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.trg_fn_seed_business_role_permissions() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auth_has_permission(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_invite_business_member(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_revoke_business_invitation(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_accept_business_invitation(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_update_member_role_status(UUID, UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_update_role_permission(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_set_module_enabled(UUID, TEXT, BOOLEAN) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.auth_has_permission(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_invite_business_member(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_revoke_business_invitation(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_accept_business_invitation(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_update_member_role_status(UUID, UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_update_role_permission(UUID, TEXT, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_set_module_enabled(UUID, TEXT, BOOLEAN) TO authenticated;

-- Enable & force RLS on Stage 6 tables
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.business_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_invitations FORCE ROW LEVEL SECURITY;

-- Policies: role_permissions
CREATE POLICY role_permissions_select ON public.role_permissions FOR SELECT
  USING (public.auth_has_business_access(business_id));
CREATE POLICY role_permissions_insert ON public.role_permissions FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'employee_rbac')
    AND public.auth_has_permission(business_id, 'rbac.manage')
  );
CREATE POLICY role_permissions_update ON public.role_permissions FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'employee_rbac')
    AND public.auth_has_permission(business_id, 'rbac.manage')
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'employee_rbac')
    AND public.auth_has_permission(business_id, 'rbac.manage')
  );
CREATE POLICY role_permissions_delete ON public.role_permissions FOR DELETE
  USING (FALSE);

-- Policies: business_invitations
CREATE POLICY business_invitations_select ON public.business_invitations FOR SELECT
  USING (
    public.auth_has_permission(business_id, 'rbac.manage')
    OR (
      status = 'pending'
      AND lower(invited_email) = lower(COALESCE(auth.jwt() ->> 'email', ''))
    )
  );
CREATE POLICY business_invitations_insert ON public.business_invitations FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'employee_rbac')
    AND public.auth_has_permission(business_id, 'rbac.manage')
  );
CREATE POLICY business_invitations_update ON public.business_invitations FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'employee_rbac')
    AND public.auth_has_permission(business_id, 'rbac.manage')
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'employee_rbac')
    AND public.auth_has_permission(business_id, 'rbac.manage')
  );
CREATE POLICY business_invitations_delete ON public.business_invitations FOR DELETE
  USING (
    public.auth_is_module_enabled(business_id, 'employee_rbac')
    AND public.auth_has_permission(business_id, 'rbac.manage')
  );

-- Upgrade audit_logs_select to honor auth_has_permission('audit.read')
DROP POLICY IF EXISTS audit_logs_select ON public.audit_logs;
CREATE POLICY audit_logs_select ON public.audit_logs FOR SELECT
  USING (public.auth_has_permission(business_id, 'audit.read'));

-- Enforce role_permissions in write policies on transactional tables while keeping module gating
DROP POLICY IF EXISTS quotations_insert ON public.quotations;
CREATE POLICY quotations_insert ON public.quotations FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'sales_quotations')
    AND public.auth_has_permission(business_id, 'sales.write')
  );

DROP POLICY IF EXISTS quotations_update ON public.quotations;
CREATE POLICY quotations_update ON public.quotations FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'sales_quotations')
    AND public.auth_has_permission(business_id, 'sales.write')
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'sales_quotations')
    AND public.auth_has_permission(business_id, 'sales.write')
  );

DROP POLICY IF EXISTS invoices_insert ON public.invoices;
CREATE POLICY invoices_insert ON public.invoices FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'sales_invoices')
    AND public.auth_has_permission(business_id, 'sales.write')
  );

DROP POLICY IF EXISTS invoices_update ON public.invoices;
CREATE POLICY invoices_update ON public.invoices FOR UPDATE
  USING (
    public.auth_is_module_enabled(business_id, 'sales_invoices')
    AND public.auth_has_permission(business_id, 'sales.write')
  )
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'sales_invoices')
    AND public.auth_has_permission(business_id, 'sales.write')
  );

DROP POLICY IF EXISTS payments_insert ON public.payments;
CREATE POLICY payments_insert ON public.payments FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'payments')
    AND public.auth_has_permission(business_id, 'payments.write')
  );

DROP POLICY IF EXISTS purchase_bills_insert ON public.purchase_bills;
CREATE POLICY purchase_bills_insert ON public.purchase_bills FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'purchases')
    AND public.auth_has_permission(business_id, 'purchases.write')
  );

DROP POLICY IF EXISTS expenses_insert ON public.expenses;
CREATE POLICY expenses_insert ON public.expenses FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'expenses')
    AND public.auth_has_permission(business_id, 'expenses.write')
  );

DROP POLICY IF EXISTS projects_insert ON public.projects;
CREATE POLICY projects_insert ON public.projects FOR INSERT
  WITH CHECK (
    public.auth_is_module_enabled(business_id, 'projects')
    AND public.auth_has_permission(business_id, 'projects.write')
  );
