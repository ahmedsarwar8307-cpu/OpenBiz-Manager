import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileCheck2, History, Lock, RotateCcw, Search } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { buildCsvContent, buildJsonExportContent, triggerTextDownload } from '../lib/csvExport';
import { hasRolePermission, ROLE_LABELS } from '../lib/rbac';
import type {
  AuditLogEntry,
  BackupExportBundle,
  BackupValidationResult,
  BusinessWorkspaceSnapshot,
  RoleKey,
  WorkspaceMode,
} from '../types/openbiz';

interface AuditBackupPanelProps {
  mode: WorkspaceMode;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefresh: () => Promise<void>;
  onSuccess: (msg: string) => void;
  onError: (err: unknown) => void;
}

export const AuditBackupPanel: React.FC<AuditBackupPanelProps> = ({
  mode,
  repo,
  snapshot,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const businessId = snapshot.business.id;
  const activeRole: RoleKey = snapshot.currentRole ?? 'owner';
  const rbacEnabled = Boolean(snapshot.modules.find((m) => m.moduleKey === 'employee_rbac')?.isEnabled);
  const canReadAudit = hasRolePermission(activeRole, 'audit.read', snapshot.rolePermissions, rbacEnabled);
  const canExportBackup = activeRole === 'owner' || activeRole === 'admin';

  // Audit Log state
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('all');
  const [entityFilter, setEntityFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [exportingAudit, setExportingAudit] = useState(false);

  // Backup Export & Integrity Verification state
  const [exporting, setExporting] = useState(false);
  const [lastBackupSummary, setLastBackupSummary] = useState<{
    exportedAt: string;
    totalRecords: number;
    manifestCount: number;
    checksumSha256: string;
    schemaVersion?: string;
    consistencyMode?: string;
  } | null>(null);
  const [verifyResult, setVerifyResult] = useState<({ fileName: string } & BackupValidationResult) | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{
    fileName: string;
    bundle: BackupExportBundle;
    validation: BackupValidationResult;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);

  const loadAuditLogs = useCallback(async () => {
    if (!canReadAudit) {
      setLogs([]);
      setTotalLogs(0);
      setTotalPages(1);
      return;
    }
    setLoadingLogs(true);
    try {
      const res = await repo.queryAuditLogs(businessId, {
        search,
        action: actionFilter,
        entityType: entityFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        page,
        pageSize: 20,
      });
      setLogs(res.items);
      setTotalLogs(res.total);
      setTotalPages(res.totalPages);
    } catch (err) {
      onError(err);
    } finally {
      setLoadingLogs(false);
    }
  }, [repo, businessId, canReadAudit, search, actionFilter, entityFilter, dateFrom, dateTo, page, onError]);

  useEffect(() => {
    loadAuditLogs();
  }, [loadAuditLogs]);

  const fetchAllFilteredLogs = async (): Promise<AuditLogEntry[]> => {
    const allEntries: AuditLogEntry[] = [];
    let currentPage = 1;
    while (true) {
      const res = await repo.queryAuditLogs(businessId, {
        search,
        action: actionFilter,
        entityType: entityFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        page: currentPage,
        pageSize: 200,
      });
      allEntries.push(...res.items);
      if (currentPage >= res.totalPages) break;
      currentPage += 1;
    }
    return allEntries;
  };

  const handleExportAuditCsv = async () => {
    setExportingAudit(true);
    try {
      const allLogs = await fetchAllFilteredLogs();
      const headers = ['Timestamp', 'Actor', 'Action', 'Entity Type', 'Entity ID', 'Summary'];
      const rows = allLogs.map((l) => [
        l.createdAt,
        l.actorLabel,
        l.action,
        l.entityType,
        l.entityId ?? '',
        l.summary,
      ]);
      triggerTextDownload(
        `audit-log-${snapshot.business.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`,
        buildCsvContent(headers, rows),
        'text/csv;charset=utf-8',
      );
    } catch (err) {
      onError(err);
    } finally {
      setExportingAudit(false);
    }
  };

  const handleExportAuditJson = async () => {
    setExportingAudit(true);
    try {
      const allLogs = await fetchAllFilteredLogs();
      const payload = buildJsonExportContent({
        businessId,
        businessName: snapshot.business.name,
        exportedAt: new Date().toISOString(),
        filters: { search, action: actionFilter, entityType: entityFilter, dateFrom, dateTo },
        rows: allLogs,
      });
      triggerTextDownload(
        `audit-log-${snapshot.business.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`,
        payload,
        'application/json;charset=utf-8',
      );
    } catch (err) {
      onError(err);
    } finally {
      setExportingAudit(false);
    }
  };

  const handleExportBackup = async () => {
    setExporting(true);
    try {
      const bundle = await repo.exportBusinessBackup(businessId);
      const preDownloadCheck = await repo.verifyBusinessBackupBundle(bundle);
      if (!preDownloadCheck.valid) {
        throw new Error(
          `Backup export failed integrity validation and was not downloaded: ${preDownloadCheck.errors.slice(0, 3).join(' | ')}`,
        );
      }
      const slug = snapshot.business.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'business';
      const dateStr = bundle.exportedAt.slice(0, 10);
      triggerTextDownload(
        `openbiz-backup-${slug}-${dateStr}.json`,
        JSON.stringify(bundle, null, 2),
        'application/json;charset=utf-8',
      );
      setLastBackupSummary({
        exportedAt: bundle.exportedAt,
        totalRecords: bundle.verification.totalRecords,
        manifestCount: bundle.storageManifest.length,
        checksumSha256: bundle.verification.checksumSha256,
        schemaVersion: bundle.metadata?.schemaVersion,
        consistencyMode: bundle.metadata?.consistencyMode,
      });
      await onRefresh();
      await loadAuditLogs();
      onSuccess(`Exported verified backup bundle (${bundle.verification.totalRecords} records).`);
    } catch (err) {
      onError(err);
    } finally {
      setExporting(false);
    }
  };

  const handleVerifyBackupFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BackupExportBundle;
      const result = await repo.verifyBusinessBackupBundle(parsed);
      setVerifyResult({ fileName: file.name, ...result });
      if (result.valid) {
        onSuccess(`Backup integrity verified cleanly for ${parsed.business?.name || 'business'}.`);
      } else {
        onError(
          new Error(
            `Backup integrity check failed: ${result.errors.slice(0, 2).join(' | ') || 'Checksum or structural mismatch.'}`,
          ),
        );
      }
    } catch (err) {
      onError(err);
    }
  };

  const handleSelectRestoreFile = async (file: File | null) => {
    if (!file || mode !== 'demo') return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BackupExportBundle;
      const validation = await repo.verifyBusinessBackupBundle(parsed);
      setVerifyResult({ fileName: file.name, ...validation });
      if (!validation.valid) {
        onError(
          new Error(
            `Restore blocked — backup failed validation: ${validation.errors.slice(0, 2).join(' | ') || 'Invalid backup file.'}`,
          ),
        );
        return;
      }
      if (parsed.mode !== 'demo') {
        onError(
          new Error(
            'Live Supabase backups cannot be restored in Demo mode. Follow BACKUP_AND_RECOVERY.md for Live recovery.',
          ),
        );
        return;
      }
      setPendingRestore({ fileName: file.name, bundle: parsed, validation });
    } catch (err) {
      onError(err);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore || mode !== 'demo') return;
    setRestoring(true);
    try {
      const res = await repo.restoreBusinessBackup(pendingRestore.bundle);
      setPendingRestore(null);
      await onRefresh();
      await loadAuditLogs();
      const warningNote = res.storageWarnings.length > 0
        ? ` (${res.storageWarnings.length} storage warning${res.storageWarnings.length === 1 ? '' : 's'} — see runbook)`
        : '';
      onSuccess(`Restored Demo backup for ${res.businessName} (${res.restoredRecords} records)${warningNote}.`);
    } catch (err) {
      onError(err);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Business Backup Export & Verification */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Manual Business Backup Export &amp; Checksum Verification
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {mode === 'demo'
                ? 'Exports all records, templates, assets, and audit logs for the active Demo business with SHA-256 verification.'
                : 'Uses your authenticated Owner/Admin JWT and PostgreSQL RLS (never service-role keys) to export your active business dataset and private Storage manifest.'}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              For full disaster recovery (logical PostgreSQL <code>pg_dump</code> and private Storage bucket mirroring), follow <code>BACKUP_AND_RECOVERY.md</code>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={exporting || !canExportBackup}
              onClick={handleExportBackup}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? 'Exporting...' : 'Export Business Backup (JSON)'}
            </button>

            <label className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap">
              <FileCheck2 className="h-3.5 w-3.5" />
              <span>Verify Backup JSON</span>
              <input
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  e.target.value = '';
                  handleVerifyBackupFile(file);
                }}
              />
            </label>

            {mode === 'demo' && canExportBackup ? (
              <label className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap">
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Restore Demo Backup</span>
                <input
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    e.target.value = '';
                    handleSelectRestoreFile(file);
                  }}
                />
              </label>
            ) : null}
          </div>
        </div>

        {!canExportBackup ? (
          <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" />
            <span>Role &ldquo;{ROLE_LABELS[activeRole]}&rdquo; cannot export full backups. Owner or Admin role required.</span>
          </div>
        ) : null}

        {lastBackupSummary ? (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-xs grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Records Exported</div>
              <div className="font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
                {lastBackupSummary.totalRecords} ({lastBackupSummary.manifestCount} storage refs)
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Schema Version</div>
              <div className="font-mono text-[11px] truncate text-slate-900 dark:text-slate-100">
                {lastBackupSummary.schemaVersion || 'legacy-v1'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Exported Timestamp</div>
              <div className="font-medium tabular-nums-mono text-slate-900 dark:text-slate-100">
                {lastBackupSummary.exportedAt.replace('T', ' ').slice(0, 19)} UTC
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">SHA-256 Digest</div>
              <div className="font-mono text-[11px] truncate text-slate-900 dark:text-slate-100">
                {lastBackupSummary.checksumSha256}
              </div>
            </div>
          </div>
        ) : null}

        {verifyResult ? (
          <div
            className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
              verifyResult.valid
                ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200'
                : 'border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
            }`}
          >
            {verifyResult.valid ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1">
              <div className="font-medium">
                {verifyResult.fileName}:{' '}
                {verifyResult.valid
                  ? 'Integrity Verified (SHA-256, Counts, IDs, Foreign Keys & Manifest Match)'
                  : 'Integrity Check Failed'}
              </div>
              <div className="font-mono text-[11px] break-all">
                Expected: {verifyResult.expectedSha256 || '—'} · Actual: {verifyResult.actualSha256 || '—'}
              </div>
              {verifyResult.errors.length > 0 ? (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                  {verifyResult.errors.slice(0, 6).map((msg, idx) => (
                    <li key={idx}>{msg}</li>
                  ))}
                </ul>
              ) : null}
              {verifyResult.warnings.length > 0 ? (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] opacity-80">
                  {verifyResult.warnings.slice(0, 4).map((msg, idx) => (
                    <li key={idx}>{msg}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        ) : null}

        {pendingRestore ? (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Restore Verified Demo Backup
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                This will replace records for <strong>{pendingRestore.bundle.business.name}</strong> in the local Demo IndexedDB store using <code>{pendingRestore.fileName}</code> ({pendingRestore.bundle.verification.totalRecords} records). Other Demo businesses will remain untouched.
              </p>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-[11px] space-y-1 font-mono">
                <div>Business ID: {pendingRestore.bundle.business.id}</div>
                <div>Exported: {pendingRestore.bundle.exportedAt}</div>
                <div className="truncate">SHA-256: {pendingRestore.validation.actualSha256}</div>
              </div>
              {pendingRestore.validation.warnings.length > 0 ? (
                <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 p-2.5 text-[11px] text-amber-800 dark:text-amber-200 space-y-0.5">
                  {pendingRestore.validation.warnings.map((w, idx) => (
                    <div key={idx}>{w}</div>
                  ))}
                </div>
              ) : null}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => setPendingRestore(null)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={restoring}
                  onClick={handleConfirmRestore}
                  className="rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
                >
                  {restoring ? 'Restoring...' : 'Confirm Restore'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Append-Only Audit Log Viewer */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-slate-700 dark:text-slate-300" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Immutable Audit Log</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Append-only history of business configuration, document issuance, payments, RBAC changes, and exports.
              </p>
            </div>
          </div>
          {canReadAudit ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportAuditCsv}
                disabled={logs.length === 0 || exportingAudit}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                {exportingAudit ? 'Exporting...' : 'Export CSV'}
              </button>
              <button
                type="button"
                onClick={handleExportAuditJson}
                disabled={logs.length === 0 || exportingAudit}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                {exportingAudit ? 'Exporting...' : 'Export JSON'}
              </button>
            </div>
          ) : null}
        </div>

        {!canReadAudit ? (
          <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" />
            <span>
              Access denied: role &ldquo;{ROLE_LABELS[activeRole]}&rdquo; does not hold <code>audit.read</code> permission.
            </span>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
              <div className="relative lg:col-span-2">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search action, entity, actor, or summary..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-3 py-2 text-xs"
                />
              </div>
              <select
                value={entityFilter}
                onChange={(e) => {
                  setEntityFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              >
                <option value="all">All Entities</option>
                <option value="businesses">Businesses</option>
                <option value="business_settings">Settings</option>
                <option value="business_modules">Modules</option>
                <option value="business_memberships">Team Members</option>
                <option value="business_invitations">Invitations</option>
                <option value="role_permissions">Role Permissions</option>
                <option value="quotations">Quotations</option>
                <option value="invoices">Invoices</option>
                <option value="payments">Customer Payments</option>
                <option value="purchase_bills">Purchase Bills</option>
                <option value="expenses">Expenses</option>
                <option value="projects">Projects</option>
              </select>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPage(1);
                }}
                aria-label="Audit date from"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs tabular-nums-mono"
              />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                }}
                aria-label="Audit date to"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs tabular-nums-mono"
              />
            </div>

            {actionFilter !== 'all' ? (
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <span>Action filter: <code>{actionFilter}</code></span>
                <button
                  type="button"
                  onClick={() => setActionFilter('all')}
                  className="text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Clear
                </button>
              </div>
            ) : null}

            {loadingLogs ? (
              <div className="py-8 text-center text-xs text-slate-500">Loading audit events...</div>
            ) : logs.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-800 py-8 text-center text-xs text-slate-500">
                No audit log events match the active filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2 pr-4 font-medium whitespace-nowrap">Timestamp (UTC)</th>
                      <th className="py-2 pr-4 font-medium">Actor</th>
                      <th className="py-2 pr-4 font-medium">Action</th>
                      <th className="py-2 pr-4 font-medium">Entity</th>
                      <th className="py-2 font-medium">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {logs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 pr-4 tabular-nums-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {log.createdAt.replace('T', ' ').slice(0, 19)}
                        </td>
                        <td className="py-2.5 pr-4 whitespace-nowrap font-medium text-slate-800 dark:text-slate-200">
                          {log.actorLabel}
                        </td>
                        <td className="py-2.5 pr-4 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setActionFilter(log.action);
                              setPage(1);
                            }}
                            className="font-mono text-[11px] text-blue-700 dark:text-blue-400 hover:underline"
                          >
                            {log.action}
                          </button>
                        </td>
                        <td className="py-2.5 pr-4 whitespace-nowrap font-mono text-[11px] text-slate-600 dark:text-slate-400">
                          {log.entityType}
                        </td>
                        <td className="py-2.5 text-slate-700 dark:text-slate-300">{log.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              <span className="tabular-nums-mono">
                {totalLogs} total events · Page {page} of {totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
