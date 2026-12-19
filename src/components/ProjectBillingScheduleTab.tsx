import React, { useMemo, useState } from 'react';
import Decimal from 'decimal.js';
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  Edit3,
  FilePlus2,
  Link2,
  Lock,
  Plus,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { formatCurrency, getEffectiveDecimalPlaces } from '../lib/currency';
import {
  computeMilestonePlannedAmount,
  deriveMilestoneScheduleRollup,
  deriveMilestoneSummaries,
  MILESTONE_STATUS_LABELS,
} from '../lib/projectMilestones';
import type { NavRoute } from './AppShell';
import { SearchableRecordPicker, type PickerOption } from './SearchableRecordPicker';
import type {
  BusinessWorkspaceSnapshot,
  DerivedInvoiceBalanceDetails,
  Invoice,
  MilestoneAmountType,
  MilestoneDerivedStatus,
  NavigationIntent,
  Project,
  ProjectInvoiceLink,
  ProjectMilestone,
  ProjectMilestoneInvoiceLink,
} from '../types/openbiz';

interface ProjectBillingScheduleTabProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  project: Project;
  milestones: ProjectMilestone[];
  milestoneLinks: ProjectMilestoneInvoiceLink[];
  allProjectInvoiceLinks: ProjectInvoiceLink[];
  allInvoices: Invoice[];
  invoiceBalances: Record<string, DerivedInvoiceBalanceDetails>;
  projectsEnabled: boolean;
  onChanged: () => Promise<void>;
  onNavigate?: (route: NavRoute, intent?: NavigationIntent) => void;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}

const STATUS_BADGE_CLASS: Record<MilestoneDerivedStatus, string> = {
  planned: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  partially_invoiced: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  invoiced: 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
  partially_paid: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  paid: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  overdue: 'bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300',
};

export const ProjectBillingScheduleTab: React.FC<ProjectBillingScheduleTabProps> = ({
  repo,
  snapshot,
  project,
  milestones,
  milestoneLinks,
  allProjectInvoiceLinks,
  allInvoices,
  invoiceBalances,
  projectsEnabled,
  onChanged,
  onNavigate,
  onError,
  onNotice,
}) => {
  const today = new Date().toISOString().slice(0, 10);
  const currencyOpts = useMemo(
    () => ({
      decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
      roundingMode: snapshot.settings.roundingMode,
    }),
    [snapshot.settings.decimalPlacesOverride, snapshot.settings.roundingMode],
  );
  const projectDecimals = getEffectiveDecimalPlaces(
    project.currency,
    snapshot.settings.decimalPlacesOverride,
  );
  const projectStep = String(10 ** -projectDecimals);
  const contractValDec = new Decimal(project.contractValue || 0);

  const [busy, setBusy] = useState(false);

  // Milestone create/edit modal
  const [formOpen, setFormOpen] = useState(false);
  const [editingMs, setEditingMs] = useState<ProjectMilestone | null>(null);
  const [msName, setMsName] = useState('');
  const [msDesc, setMsDesc] = useState('');
  const [msAmountType, setMsAmountType] = useState<MilestoneAmountType>('fixed');
  const [msPercent, setMsPercent] = useState('');
  const [msFixed, setMsFixed] = useState('');
  const [msExpectedInvDate, setMsExpectedInvDate] = useState('');
  const [msExpectedPayDate, setMsExpectedPayDate] = useState('');
  const [msNotes, setMsNotes] = useState('');
  const [msLockedAmount, setMsLockedAmount] = useState(false);

  // Link invoice modal
  const [linkingMs, setLinkingMs] = useState<ProjectMilestone | null>(null);
  const [linkInvoiceId, setLinkInvoiceId] = useState('');
  const [linkAllocAmount, setLinkAllocAmount] = useState('');
  const [linkNotes, setLinkNotes] = useState('');

  // Delete confirmation modal
  const [deletingMs, setDeletingMs] = useState<ProjectMilestone | null>(null);

  const summaries = useMemo(
    () =>
      deriveMilestoneSummaries({
        project,
        milestones,
        links: milestoneLinks,
        invoices: allInvoices,
        invoiceBalances,
        roundingMode: snapshot.settings.roundingMode,
        decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
        today,
      }),
    [
      project,
      milestones,
      milestoneLinks,
      allInvoices,
      invoiceBalances,
      snapshot.settings.roundingMode,
      snapshot.settings.decimalPlacesOverride,
      today,
    ],
  );

  const rollup = useMemo(
    () =>
      deriveMilestoneScheduleRollup({
        project,
        summaries,
        roundingMode: snapshot.settings.roundingMode,
        decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
      }),
    [project, summaries, snapshot.settings.roundingMode, snapshot.settings.decimalPlacesOverride],
  );

  // Invoices eligible to link to THIS project (not linked to another project, not cancelled)
  const invoiceProjectOwner = useMemo(() => {
    const map = new Map<string, string>();
    for (const l of allProjectInvoiceLinks) {
      map.set(l.invoiceId, l.projectId);
    }
    return map;
  }, [allProjectInvoiceLinks]);

  const allocatedByInvoice = useMemo(() => {
    const map = new Map<string, Decimal>();
    for (const l of milestoneLinks) {
      map.set(l.invoiceId, (map.get(l.invoiceId) ?? new Decimal(0)).plus(l.allocatedAmount || 0));
    }
    return map;
  }, [milestoneLinks]);

  const livePlannedPreview = useMemo(() => {
    try {
      return computeMilestonePlannedAmount({
        amountType: msAmountType,
        percentageValue: msPercent,
        fixedAmount: msFixed,
        contractValue: project.contractValue,
        currency: project.currency,
        roundingMode: snapshot.settings.roundingMode,
        decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
      });
    } catch {
      return null;
    }
  }, [
    msAmountType,
    msPercent,
    msFixed,
    project.contractValue,
    project.currency,
    snapshot.settings.roundingMode,
    snapshot.settings.decimalPlacesOverride,
  ]);

  const openCreateMilestone = () => {
    setEditingMs(null);
    setMsLockedAmount(false);
    setMsName('');
    setMsDesc('');
    setMsAmountType(contractValDec.gt(0) ? 'percent' : 'fixed');
    setMsPercent('');
    setMsFixed('');
    setMsExpectedInvDate('');
    setMsExpectedPayDate('');
    setMsNotes('');
    setFormOpen(true);
  };

  const openEditMilestone = (ms: ProjectMilestone, isLocked: boolean) => {
    setEditingMs(ms);
    setMsLockedAmount(isLocked);
    setMsName(ms.name);
    setMsDesc(ms.description ?? '');
    setMsAmountType(ms.amountType);
    setMsPercent(ms.percentageValue ? String(Number(ms.percentageValue)) : '');
    setMsFixed(ms.fixedAmount ?? ms.plannedAmount);
    setMsExpectedInvDate(ms.expectedInvoiceDate ?? '');
    setMsExpectedPayDate(ms.expectedPaymentDate ?? '');
    setMsNotes(ms.notes ?? '');
    setFormOpen(true);
  };

  const handleSaveMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    onNotice(null);
    setBusy(true);
    try {
      const saved = await repo.saveProjectMilestone(
        snapshot.business.id,
        {
          projectId: project.id,
          name: msName.trim(),
          description: msDesc.trim() || null,
          amountType: msAmountType,
          percentageValue: msAmountType === 'percent' ? msPercent : null,
          fixedAmount: msAmountType === 'fixed' ? msFixed : null,
          expectedInvoiceDate: msExpectedInvDate || null,
          expectedPaymentDate: msExpectedPayDate || null,
          notes: msNotes.trim() || null,
        },
        editingMs?.id,
      );
      setFormOpen(false);
      onNotice(`${editingMs ? 'Updated' : 'Added'} billing milestone "${saved.name}".`);
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save billing milestone.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteMilestone = async () => {
    if (!deletingMs) return;
    setBusy(true);
    onError(null);
    try {
      await repo.deleteProjectMilestone(snapshot.business.id, project.id, deletingMs.id);
      onNotice(`Deleted billing milestone "${deletingMs.name}".`);
      setDeletingMs(null);
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to delete billing milestone.');
    } finally {
      setBusy(false);
    }
  };

  const handleMoveMilestone = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= summaries.length) return;
    const ids = summaries.map((s) => s.milestone.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    setBusy(true);
    onError(null);
    try {
      await repo.reorderProjectMilestones(snapshot.business.id, project.id, ids);
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to reorder billing milestones.');
    } finally {
      setBusy(false);
    }
  };

  const openLinkInvoiceModal = (ms: ProjectMilestone) => {
    setLinkingMs(ms);
    setLinkInvoiceId('');
    setLinkAllocAmount('');
    setLinkNotes('');
  };

  const handleSelectInvoiceToLink = async (invId: string) => {
    setLinkInvoiceId(invId);
    if (!invId) {
      setLinkAllocAmount('');
      return;
    }
    let inv = allInvoices.find((i) => i.id === invId);
    if (!inv) {
      try {
        inv = await repo.getInvoice(snapshot.business.id, invId);
      } catch {
        setLinkAllocAmount('');
        return;
      }
    }
    const alreadyAllocated = allocatedByInvoice.get(invId) ?? new Decimal(0);
    const remaining = Decimal.max(0, new Decimal(inv.grandTotal || 0).minus(alreadyAllocated));
    const dec = getEffectiveDecimalPlaces(
      inv.transactionCurrency,
      snapshot.settings.decimalPlacesOverride,
    );
    setLinkAllocAmount(remaining.toFixed(dec));
  };

  const handleConfirmLinkInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkingMs || !linkInvoiceId) return;
    setBusy(true);
    onError(null);
    try {
      await repo.linkInvoiceToMilestone(
        snapshot.business.id,
        project.id,
        linkingMs.id,
        linkInvoiceId,
        linkAllocAmount || null,
        linkNotes.trim() || null,
      );
      setLinkingMs(null);
      onNotice(`Linked invoice allocation to milestone "${linkingMs.name}".`);
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to link invoice to milestone.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlinkInvoice = async (milestoneId: string, invoiceId: string) => {
    setBusy(true);
    onError(null);
    try {
      await repo.unlinkInvoiceFromMilestone(
        snapshot.business.id,
        project.id,
        milestoneId,
        invoiceId,
      );
      onNotice('Removed invoice allocation from milestone (invoice remains intact).');
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to unlink invoice allocation.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvoiceFromMilestone = (ms: ProjectMilestone) => {
    if (!onNavigate) return;
    onNavigate('invoices', {
      action: 'create',
      projectId: project.id,
      milestoneId: ms.id,
      preselectedPartyId: project.partyId,
      preselectedRecipientSnapshot: project.partyId ? null : project.recipientSnapshot,
      preselectedCurrency: project.currency,
      sourceLabel: `${project.projectCode} · ${ms.name}`,
      token: Date.now(),
    });
  };

  return (
    <div className="space-y-4">
      {/* Header & Rollup KPIs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
            Optional Billing Schedule ({project.currency})
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Planned milestones never count as earned revenue or profit. Payments are derived strictly from linked invoices and the Customer Payments ledger.
          </p>
        </div>
        <button
          type="button"
          disabled={!projectsEnabled || busy}
          onClick={openCreateMilestone}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Milestone
        </button>
      </div>

      {/* Rollup Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5 text-xs">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-2.5">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Contract Value</div>
          <div className="mt-0.5 font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
            {formatCurrency(project.contractValue || '0', project.currency, currencyOpts)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-2.5">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Scheduled</div>
          <div className="mt-0.5 font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
            {formatCurrency(rollup.plannedTotal, project.currency, currencyOpts)}
          </div>
          {contractValDec.gt(0) ? (
            <div className="text-[10px] text-slate-500 tabular-nums-mono">
              {rollup.scheduledPercentOfContract}% of contract
            </div>
          ) : null}
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-2.5">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Invoiced</div>
          <div className="mt-0.5 font-semibold tabular-nums-mono text-blue-700 dark:text-blue-400">
            {formatCurrency(rollup.invoicedTotal, project.currency, currencyOpts)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-2.5">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Cash Collected</div>
          <div className="mt-0.5 font-semibold tabular-nums-mono text-emerald-700 dark:text-emerald-400">
            {formatCurrency(rollup.cashCollectedTotal, project.currency, currencyOpts)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-2.5">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Unbilled</div>
          <div className="mt-0.5 font-semibold tabular-nums-mono text-slate-700 dark:text-slate-300">
            {formatCurrency(rollup.unbilledTotal, project.currency, currencyOpts)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-2.5">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Overdue</div>
          <div
            className={`mt-0.5 font-semibold tabular-nums-mono ${
              new Decimal(rollup.overdueTotal).gt(0)
                ? 'text-red-700 dark:text-red-400'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            {formatCurrency(rollup.overdueTotal, project.currency, currencyOpts)}
          </div>
        </div>
      </div>

      {/* Milestone Progress Bar */}
      {summaries.length > 0 ? (
        <div className="space-y-1">
          <div className="flex justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              Billing Schedule Progress: {rollup.invoicedPercentOfContract}% invoiced · {rollup.collectedPercentOfContract}% collected
            </span>
            <span>
              {rollup.paidCount}/{rollup.totalMilestones} paid
              {rollup.overdueCount > 0 ? ` · ${rollup.overdueCount} overdue` : ''}
            </span>
          </div>
          <div className="relative h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="absolute inset-y-0 left-0 bg-blue-300 dark:bg-blue-700/70 transition-all"
              style={{ width: `${Math.min(100, Number(rollup.invoicedPercentOfContract))}%` }}
            />
            <div
              className="absolute inset-y-0 left-0 bg-emerald-500 dark:bg-emerald-500 transition-all"
              style={{ width: `${Math.min(100, Number(rollup.collectedPercentOfContract))}%` }}
            />
          </div>
        </div>
      ) : null}

      {/* Milestone Cards / Table */}
      {summaries.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-2">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
            No billing milestones configured yet.
          </div>
          <p className="text-[11px] text-slate-500 max-w-md mx-auto">
            Break this project into optional phased milestones (percentage of contract value or fixed amounts) to plan invoicing and track actual collections per phase.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {summaries.map((s, idx) => {
            const ms = s.milestone;
            return (
              <div
                key={ms.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-[200px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold text-slate-400 tabular-nums-mono">
                        #{idx + 1}
                      </span>
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {ms.name}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${STATUS_BADGE_CLASS[s.derivedStatus]}`}
                      >
                        {MILESTONE_STATUS_LABELS[s.derivedStatus]}
                      </span>
                      {s.isLockedByIssuedInvoice ? (
                        <span
                          title="Linked to issued invoice — amount locked to protect historical records"
                          className="inline-flex items-center gap-1 rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-400"
                        >
                          <Lock className="h-2.5 w-2.5" />
                          Amount locked
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>
                        {ms.amountType === 'percent' && ms.percentageValue
                          ? `${Number(ms.percentageValue)}% of contract`
                          : 'Fixed amount'}
                      </span>
                      {ms.expectedInvoiceDate ? (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          Inv: {ms.expectedInvoiceDate}
                        </span>
                      ) : null}
                      {ms.expectedPaymentDate ? (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          Pay: {ms.expectedPaymentDate}
                        </span>
                      ) : null}
                      {s.isBillingDateOverdue ? (
                        <span className="text-red-600 dark:text-red-400 font-medium">
                          Billing date passed
                        </span>
                      ) : null}
                    </div>
                    {ms.description ? (
                      <p className="text-xs text-slate-600 dark:text-slate-400">{ms.description}</p>
                    ) : null}
                  </div>

                  {/* Row Actions */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!projectsEnabled || busy || idx === 0}
                      onClick={() => handleMoveMilestone(idx, -1)}
                      title="Move up"
                      className="rounded-md border border-slate-200 dark:border-slate-700 p-1.5 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={!projectsEnabled || busy || idx === summaries.length - 1}
                      onClick={() => handleMoveMilestone(idx, 1)}
                      title="Move down"
                      className="rounded-md border border-slate-200 dark:border-slate-700 p-1.5 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    {onNavigate ? (
                      <button
                        type="button"
                        disabled={!projectsEnabled || busy}
                        onClick={() => handleCreateInvoiceFromMilestone(ms)}
                        className="inline-flex items-center gap-1 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 px-2.5 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-300 disabled:opacity-50"
                      >
                        <FilePlus2 className="h-3 w-3" />
                        Create Invoice
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={!projectsEnabled || busy}
                      onClick={() => openLinkInvoiceModal(ms)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50"
                    >
                      <Link2 className="h-3 w-3" />
                      Link Invoice
                    </button>
                    <button
                      type="button"
                      disabled={!projectsEnabled || busy}
                      onClick={() => openEditMilestone(ms, s.isLockedByIssuedInvoice)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50"
                    >
                      <Edit3 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={!projectsEnabled || busy || s.isLockedByIssuedInvoice}
                      title={
                        s.isLockedByIssuedInvoice
                          ? 'Cannot delete a milestone linked to issued invoices'
                          : 'Delete milestone'
                      }
                      onClick={() => setDeletingMs(ms)}
                      className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900/60 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400 disabled:opacity-30"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Derived Financial Columns */}
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 rounded-lg bg-slate-50/70 dark:bg-slate-950/40 p-2.5 text-[11px]">
                  <div>
                    <div className="text-slate-500">Planned</div>
                    <div className="font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
                      {formatCurrency(s.plannedAmount, project.currency, currencyOpts)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Invoiced (Issued)</div>
                    <div className="font-semibold tabular-nums-mono text-blue-700 dark:text-blue-400">
                      {formatCurrency(s.invoicedAmount, project.currency, currencyOpts)}
                    </div>
                    {new Decimal(s.draftLinkedAmount).gt(0) ? (
                      <div className="text-[10px] text-slate-400 tabular-nums-mono">
                        +{formatCurrency(s.draftLinkedAmount, project.currency, currencyOpts)} draft
                      </div>
                    ) : null}
                  </div>
                  <div>
                    <div className="text-slate-500">Cash Collected</div>
                    <div className="font-semibold tabular-nums-mono text-emerald-700 dark:text-emerald-400">
                      {formatCurrency(s.cashCollectedAmount, project.currency, currencyOpts)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Outstanding</div>
                    <div className="font-semibold tabular-nums-mono text-amber-700 dark:text-amber-400">
                      {formatCurrency(s.outstandingAmount, project.currency, currencyOpts)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Unbilled</div>
                    <div className="font-semibold tabular-nums-mono text-slate-700 dark:text-slate-300">
                      {formatCurrency(s.unbilledAmount, project.currency, currencyOpts)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Overdue</div>
                    <div
                      className={`font-semibold tabular-nums-mono ${
                        new Decimal(s.overdueAmount).gt(0)
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-500'
                      }`}
                    >
                      {formatCurrency(s.overdueAmount, project.currency, currencyOpts)}
                    </div>
                  </div>
                </div>

                {/* Linked Invoices Sub-table */}
                {s.linkedInvoices.length > 0 ? (
                  <div className="border-t border-slate-100 dark:border-slate-800 pt-2 space-y-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      Linked Invoice Allocations
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-[11px]">
                        <thead className="text-slate-500 border-b border-slate-100 dark:border-slate-800">
                          <tr>
                            <th className="py-1 text-left font-medium">Invoice</th>
                            <th className="py-1 text-left font-medium">Status</th>
                            <th className="py-1 text-right font-medium">Allocated</th>
                            <th className="py-1 text-right font-medium">Collected</th>
                            <th className="py-1 text-right font-medium">Outstanding</th>
                            <th className="py-1 text-right font-medium">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                          {s.linkedInvoices.map((li) => (
                            <tr key={li.link.id}>
                              <td className="py-1.5 font-medium text-slate-800 dark:text-slate-200">
                                {li.invoice.documentNumber || 'Draft Invoice'}
                                <span className="ml-1.5 text-[10px] text-slate-400">
                                  ({li.invoice.issueDate})
                                </span>
                              </td>
                              <td className="py-1.5">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    li.isCancelled
                                      ? 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                                      : li.isDraft
                                        ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                                        : li.isOverdue
                                          ? 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                                          : 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
                                  }`}
                                >
                                  {li.invoice.status}
                                  {li.isOverdue ? ' · overdue' : ''}
                                </span>
                              </td>
                              <td className="py-1.5 text-right tabular-nums-mono">
                                {formatCurrency(li.link.allocatedAmount, li.invoice.transactionCurrency, currencyOpts)}
                              </td>
                              <td className="py-1.5 text-right tabular-nums-mono text-emerald-700 dark:text-emerald-400">
                                {formatCurrency(li.collectedInProjectCurrency, project.currency, currencyOpts)}
                              </td>
                              <td className="py-1.5 text-right tabular-nums-mono text-amber-700 dark:text-amber-400">
                                {formatCurrency(li.outstandingInProjectCurrency, project.currency, currencyOpts)}
                              </td>
                              <td className="py-1.5 text-right">
                                <button
                                  type="button"
                                  disabled={!projectsEnabled || busy}
                                  onClick={() => handleUnlinkInvoice(ms.id, li.invoice.id)}
                                  className="inline-flex items-center gap-1 text-[10px] text-slate-500 hover:text-red-600 disabled:opacity-40"
                                >
                                  <Unlink className="h-3 w-3" />
                                  Unlink
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Milestone Modal */}
      {formOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveMilestone}
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 my-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {editingMs ? `Edit Milestone: ${editingMs.name}` : 'Add Billing Milestone'}
              </h3>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {msLockedAmount ? (
              <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                This milestone is linked to issued invoices. Its amount type and value are locked to preserve historical billing records. You can still update its name, dates, description, and notes.
              </div>
            ) : null}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Milestone Name *
                </label>
                <input
                  type="text"
                  required
                  value={msName}
                  onChange={(e) => setMsName(e.target.value)}
                  placeholder="e.g., 30% Advance Deposit"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Amount Type
                </label>
                <select
                  value={msAmountType}
                  disabled={msLockedAmount}
                  onChange={(e) => setMsAmountType(e.target.value as MilestoneAmountType)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 disabled:opacity-50"
                >
                  <option value="fixed">Fixed Amount ({project.currency})</option>
                  <option value="percent">% of Contract Value</option>
                </select>
              </div>
              <div>
                {msAmountType === 'percent' ? (
                  <>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Percentage (0–100%) *
                    </label>
                    <input
                      type="number"
                      required
                      min="0.0001"
                      max="100"
                      step="any"
                      disabled={msLockedAmount}
                      value={msPercent}
                      onChange={(e) => setMsPercent(e.target.value)}
                      placeholder="30"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono disabled:opacity-50"
                    />
                  </>
                ) : (
                  <>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Amount ({project.currency}) *
                    </label>
                    <input
                      type="number"
                      required
                      min={projectStep}
                      step={projectStep}
                      disabled={msLockedAmount}
                      value={msFixed}
                      onChange={(e) => setMsFixed(e.target.value)}
                      placeholder="50000"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono disabled:opacity-50"
                    />
                  </>
                )}
              </div>

              <div className="sm:col-span-2 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center justify-between">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  Calculated Planned Amount
                </span>
                <span className="font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
                  {livePlannedPreview
                    ? formatCurrency(livePlannedPreview, project.currency, currencyOpts)
                    : msAmountType === 'percent' && contractValDec.lte(0)
                      ? 'Set project contract value first'
                      : '—'}
                </span>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Expected Invoice Date
                </label>
                <input
                  type="date"
                  value={msExpectedInvDate}
                  onChange={(e) => setMsExpectedInvDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Expected Payment Date
                </label>
                <input
                  type="date"
                  value={msExpectedPayDate}
                  onChange={(e) => setMsExpectedPayDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={msDesc}
                  onChange={(e) => setMsDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Notes
                </label>
                <input
                  type="text"
                  value={msNotes}
                  onChange={(e) => setMsNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Saving...' : editingMs ? 'Save Milestone' : 'Add Milestone'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Link Existing Invoice to Milestone Modal */}
      {linkingMs ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmLinkInvoice}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Link Invoice to &ldquo;{linkingMs.name}&rdquo;
              </h3>
              <button
                type="button"
                onClick={() => setLinkingMs(null)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Select Invoice *
                  </label>
                  <SearchableRecordPicker
                    value={linkInvoiceId}
                    selectedLabel={(() => {
                      const inv = allInvoices.find((i) => i.id === linkInvoiceId);
                      if (!inv) return null;
                      const used = allocatedByInvoice.get(inv.id) ?? new Decimal(0);
                      const avail = Decimal.max(0, new Decimal(inv.grandTotal || 0).minus(used));
                      return `${inv.documentNumber || 'Draft'} · ${inv.status} · ${inv.transactionCurrency} ${avail.toFixed(2)} available`;
                    })()}
                    onChange={(id) => handleSelectInvoiceToLink(id)}
                    placeholder="Search & choose an invoice..."
                    searchPlaceholder="Search invoice number, recipient, or notes..."
                    emptyText="No eligible invoices match your search."
                    onSearch={async (q, p) => {
                      const res = await repo.queryInvoices(snapshot.business.id, {
                        search: q || undefined,
                        page: p,
                        pageSize: 20,
                      });
                      const items: PickerOption[] = res.items
                        .filter((inv) => {
                          if (inv.status === 'cancelled') return false;
                          const ownerProj = invoiceProjectOwner.get(inv.id);
                          if (ownerProj && ownerProj !== project.id) return false;
                          const existingOnThisMs = milestoneLinks.find(
                            (l) => l.milestoneId === linkingMs.id && l.invoiceId === inv.id,
                          );
                          if (existingOnThisMs) return false;
                          const used = allocatedByInvoice.get(inv.id) ?? new Decimal(0);
                          return new Decimal(inv.grandTotal || 0).minus(used).gt(0);
                        })
                        .map((inv) => {
                          const used = allocatedByInvoice.get(inv.id) ?? new Decimal(0);
                          const avail = Decimal.max(0, new Decimal(inv.grandTotal || 0).minus(used));
                          const recName = inv.partySnapshot?.displayName || inv.recipientSnapshot?.displayName || 'Recipient';
                          return {
                            id: inv.id,
                            label: `${inv.documentNumber || 'Draft'} · ${recName}`,
                            sublabel: `${inv.status} · ${inv.transactionCurrency} ${avail.toFixed(2)} available`,
                          };
                        });
                      return { items, total: res.total, page: res.page, totalPages: res.totalPages };
                    }}
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Allocated Amount (Invoice Currency) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0.0001"
                    step="any"
                    value={linkAllocAmount}
                    onChange={(e) => setLinkAllocAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Allocation Notes
                  </label>
                  <input
                    type="text"
                    value={linkNotes}
                    onChange={(e) => setLinkNotes(e.target.value)}
                    placeholder="Optional note"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                  />
                </div>
              </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setLinkingMs(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !linkInvoiceId}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Linking...' : 'Link Allocation'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Delete Milestone Confirmation */}
      {deletingMs ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Delete Milestone &ldquo;{deletingMs.name}&rdquo;?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              This removes the unbilled milestone and any unissued draft links. Invoices themselves are never deleted.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingMs(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleDeleteMilestone}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
