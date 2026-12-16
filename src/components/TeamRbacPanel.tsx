import React, { useCallback, useEffect, useState } from 'react';
import { Shield, UserPlus, XCircle } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import {
  ALL_PERMISSION_KEYS,
  ALL_ROLE_KEYS,
  hasRolePermission,
  PERMISSION_LABELS,
  ROLE_LABELS,
} from '../lib/rbac';
import type {
  BusinessInvitationRecord,
  BusinessMemberRecord,
  BusinessWorkspaceSnapshot,
  MemberStatus,
  PermissionKey,
  RoleKey,
  RolePermissionRule,
  WorkspaceMode,
} from '../types/openbiz';

interface TeamRbacPanelProps {
  mode: WorkspaceMode;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefresh: () => Promise<void>;
  onSuccess: (msg: string) => void;
  onError: (err: unknown) => void;
}

export const TeamRbacPanel: React.FC<TeamRbacPanelProps> = ({
  mode,
  repo,
  snapshot,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const businessId = snapshot.business.id;
  const rbacEnabled = Boolean(snapshot.modules.find((m) => m.moduleKey === 'employee_rbac')?.isEnabled);
  const activeRole: RoleKey = snapshot.currentRole ?? 'owner';
  const [members, setMembers] = useState<BusinessMemberRecord[]>([]);
  const [invitations, setInvitations] = useState<BusinessInvitationRecord[]>([]);
  const [rules, setRules] = useState<RolePermissionRule[]>(snapshot.rolePermissions ?? []);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Exclude<RoleKey, 'owner'>>('salesperson');

  const canManageRbac = hasRolePermission(activeRole, 'rbac.manage', rules, rbacEnabled);

  const loadRbacData = useCallback(async () => {
    setLoading(true);
    try {
      const [mList, iList, rList] = await Promise.all([
        repo.listTeamMembers(businessId),
        repo.listTeamInvitations(businessId),
        repo.listRolePermissions(businessId),
      ]);
      setMembers(mList);
      setInvitations(iList);
      setRules(rList);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [repo, businessId, onError]);

  useEffect(() => {
    loadRbacData();
  }, [loadRbacData]);

  const handleEnableRbacModule = async () => {
    setBusy(true);
    try {
      await repo.setModuleEnabled(businessId, 'employee_rbac', true);
      await onRefresh();
      await loadRbacData();
      onSuccess('Enabled Employee Accounts & Permissions module.');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleDemoRoleSwitch = async (nextRole: RoleKey) => {
    setBusy(true);
    try {
      await repo.setActiveDemoRole(businessId, nextRole);
      await onRefresh();
      onSuccess(`Switched active Demo workspace actor role to ${ROLE_LABELS[nextRole]}.`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await repo.inviteTeamMember(businessId, inviteEmail, inviteRole);
      setInviteEmail('');
      await onRefresh();
      await loadRbacData();
      onSuccess(`Sent invitation for ${ROLE_LABELS[inviteRole]}.`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeInvitation = async (invitationId: string) => {
    setBusy(true);
    try {
      await repo.revokeTeamInvitation(businessId, invitationId);
      await onRefresh();
      await loadRbacData();
      onSuccess('Invitation revoked.');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptDemoInvitation = async (invitationId: string) => {
    setBusy(true);
    try {
      await repo.acceptInvitation(businessId, invitationId);
      await onRefresh();
      await loadRbacData();
      onSuccess('Demo invitation accepted and member activated.');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateMember = async (membershipId: string, roleKey: RoleKey, status: MemberStatus) => {
    setBusy(true);
    try {
      await repo.updateMemberRoleStatus(businessId, membershipId, roleKey, status);
      await onRefresh();
      await loadRbacData();
      onSuccess('Updated team member role & status.');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRule = async (roleKey: RoleKey, permissionKey: PermissionKey, nextVal: boolean) => {
    setBusy(true);
    try {
      await repo.updateRolePermission(businessId, roleKey, permissionKey, nextVal);
      await onRefresh();
      await loadRbacData();
      onSuccess(`Updated ${ROLE_LABELS[roleKey]} permission (${permissionKey}).`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Module & Active Role Status */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-slate-700 dark:text-slate-300" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Employee Accounts &amp; Role-Based Access Control
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {rbacEnabled
              ? 'RBAC module is active. Permissions are enforced at the database/repository layer for every write and audit read.'
              : 'Single-owner mode active. Enable the Employee Accounts & Permissions module to invite team members and customize role permissions.'}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Active Role: <strong className="text-slate-900 dark:text-slate-100">{ROLE_LABELS[activeRole]}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {mode === 'demo' ? (
            <label className="flex items-center gap-2 text-xs">
              <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">Preview as Role:</span>
              <select
                value={activeRole}
                disabled={busy}
                onChange={(e) => handleDemoRoleSwitch(e.target.value as RoleKey)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                {ALL_ROLE_KEYS.map((rk) => (
                  <option key={rk} value={rk}>
                    {ROLE_LABELS[rk]}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {!rbacEnabled && (activeRole === 'owner' || activeRole === 'admin') ? (
            <button
              type="button"
              disabled={busy}
              onClick={handleEnableRbacModule}
              className="rounded-lg bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap"
            >
              Enable Employee RBAC
            </button>
          ) : null}
        </div>
      </div>

      {/* Team Members */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Business Members</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            At least one active Owner must remain assigned at all times.
          </p>
        </div>
        {loading ? (
          <div className="py-6 text-xs text-slate-500">Loading team members...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-4 font-medium">Member</th>
                  <th className="py-2 pr-4 font-medium">Email</th>
                  <th className="py-2 pr-4 font-medium">Role</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {members.map((m) => (
                  <tr key={m.id} className="h-11">
                    <td className="pr-4 font-medium text-slate-900 dark:text-slate-100">{m.displayName}</td>
                    <td className="pr-4 text-slate-600 dark:text-slate-400">{m.email || '—'}</td>
                    <td className="pr-4">
                      <select
                        value={m.roleKey}
                        disabled={busy || !rbacEnabled || !canManageRbac}
                        onChange={(e) => handleUpdateMember(m.id, e.target.value as RoleKey, m.status)}
                        className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs disabled:opacity-50"
                      >
                        {ALL_ROLE_KEYS.map((rk) => (
                          <option key={rk} value={rk}>
                            {ROLE_LABELS[rk]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        value={m.status}
                        disabled={busy || !rbacEnabled || !canManageRbac}
                        onChange={(e) => handleUpdateMember(m.id, m.roleKey, e.target.value as MemberStatus)}
                        className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs disabled:opacity-50"
                      >
                        <option value="active">Active</option>
                        <option value="suspended">Suspended</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Invite Employee & Pending Invitations */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Team Invitations</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Invited users authenticate with their matching email address to activate membership.
          </p>
        </div>

        <form onSubmit={handleInviteSubmit} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Employee Email</label>
            <input
              type="email"
              required
              value={inviteEmail}
              disabled={busy || !rbacEnabled || !canManageRbac}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="staff@company.example"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs disabled:opacity-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Assigned Role</label>
            <select
              value={inviteRole}
              disabled={busy || !rbacEnabled || !canManageRbac}
              onChange={(e) => setInviteRole(e.target.value as Exclude<RoleKey, 'owner'>)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs disabled:opacity-50"
            >
              {(['admin', 'manager', 'salesperson', 'accountant', 'viewer'] as const).map((rk) => (
                <option key={rk} value={rk}>
                  {ROLE_LABELS[rk]}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={busy || !rbacEnabled || !canManageRbac}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap"
          >
            <UserPlus className="h-3.5 w-3.5" />
            Invite Member
          </button>
        </form>

        {invitations.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-800 py-5 text-center text-xs text-slate-500">
            No team invitations recorded for this business yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-4 font-medium">Invited Email</th>
                  <th className="py-2 pr-4 font-medium">Role</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 pr-4 font-medium">Expires</th>
                  <th className="py-2 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {invitations.map((inv) => (
                  <tr key={inv.id} className="h-10">
                    <td className="pr-4 font-medium text-slate-900 dark:text-slate-100">{inv.invitedEmail}</td>
                    <td className="pr-4">{ROLE_LABELS[inv.roleKey]}</td>
                    <td className="pr-4 capitalize text-slate-600 dark:text-slate-300">{inv.status}</td>
                    <td className="pr-4 tabular-nums-mono text-slate-500">{inv.expiresAt.slice(0, 10)}</td>
                    <td className="text-right space-x-2">
                      {inv.status === 'pending' && mode === 'demo' ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleAcceptDemoInvitation(inv.id)}
                          className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          Simulate Accept
                        </button>
                      ) : null}
                      {inv.status === 'pending' && canManageRbac ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRevokeInvitation(inv.id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Revoke
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Role Permission Matrix */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Role Permission Matrix</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Enforced directly by PostgreSQL RLS &amp; RPC checks in Live Mode and repository guards in Demo Mode.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-2 pr-4 font-medium min-w-[220px]">Permission Capability</th>
                {ALL_ROLE_KEYS.map((rk) => (
                  <th key={rk} className="py-2 px-3 font-medium text-center whitespace-nowrap">
                    {ROLE_LABELS[rk]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {ALL_PERMISSION_KEYS.map((pk) => {
                const meta = PERMISSION_LABELS[pk];
                return (
                  <tr key={pk} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 pr-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{meta.label}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{meta.description}</div>
                    </td>
                    {ALL_ROLE_KEYS.map((rk) => {
                      const rule = rules.find((r) => r.roleKey === rk && r.permissionKey === pk);
                      const checked = rule ? rule.isAllowed : rk === 'owner' || rk === 'admin';
                      const locked = rk === 'owner' || !rbacEnabled || !canManageRbac || busy;
                      return (
                        <td key={rk} className="px-3 text-center">
                          <input
                            type="checkbox"
                            aria-label={`${ROLE_LABELS[rk]} ${pk}`}
                            checked={checked}
                            disabled={locked}
                            onChange={(e) => handleToggleRule(rk, pk, e.target.checked)}
                            className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 disabled:opacity-50"
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
