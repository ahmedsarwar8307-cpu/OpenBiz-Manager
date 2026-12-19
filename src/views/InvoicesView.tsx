import React, { useCallback, useEffect, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import {
  Ban,
  Briefcase,
  CheckCircle2,
  CreditCard,
  Download,
  Edit2,
  Eye,
  Link2,
  Lock,
  Plus,
  Printer,
  Search,
  Trash2,
  Unlink,
  UserPlus,
} from 'lucide-react';
import { DocumentPrintPreviewModal } from '../components/DocumentPrintPreviewModal';
import { SalesDocumentModal } from '../components/SalesDocumentModal';
import { SearchableRecordPicker, type PickerOption } from '../components/SearchableRecordPicker';
import type { NavRoute } from '../components/AppShell';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import { formatCurrency } from '../lib/currency';
import { triggerBlobDownload } from '../lib/pdfDownload';
import type {
  BusinessWorkspaceSnapshot,
  CustomerPayment,
  DerivedInvoiceBalanceDetails,
  DerivedPaymentStatus,
  Invoice,
  InvoiceLifecycleStatus,
  InvoiceQueryParams,
  NavigationIntent,
  PaginatedResult,
  Party,
  Project,
  ProjectInvoiceLink,
} from '../types/openbiz';

interface InvoicesViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<void>;
  onNavigate?: (route: NavRoute, intent?: NavigationIntent) => void;
  onRecordPayment?: (invoice: Invoice) => void;
  onManageTaxRates?: () => void;
  navigationIntent?: NavigationIntent | null;
}

const DERIVED_STATUS_STYLE: Record<DerivedPaymentStatus, string> = {
  draft: 'text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50',
  unpaid: 'text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50',
  partially_paid: 'text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50',
  paid: 'text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50',
  overdue: 'text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50',
  cancelled: 'text-red-700 dark:text-red-300 border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50',
};

export const InvoicesView: React.FC<InvoicesViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
  onNavigate,
  onRecordPayment,
  onManageTaxRates,
  navigationIntent,
}) => {
  const paymentsEnabled = snapshot.modules.some((m) => m.moduleKey === 'payments' && m.isEnabled);
  const projectsEnabled = snapshot.modules.some((m) => m.moduleKey === 'projects' && m.isEnabled);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<InvoiceLifecycleStatus | 'all'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<InvoiceQueryParams['sortBy']>('issueDate');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<PaginatedResult<Invoice> | null>(null);
  const [balanceMap, setBalanceMap] = useState<Record<string, DerivedInvoiceBalanceDetails>>({});
  const [partyMap, setPartyMap] = useState<Map<string, Party>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null);
  const [previewInvoice, setPreviewInvoice] = useState<Invoice | null>(null);
  const [previewAutoPrint, setPreviewAutoPrint] = useState(false);
  const [postIssueBanner, setPostIssueBanner] = useState<{
    invoice: Invoice;
    payment: CustomerPayment | null;
  } | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Invoice | null>(null);
  const [cancellingInvoice, setCancellingInvoice] = useState<Invoice | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [projectLinkByInvoice, setProjectLinkByInvoice] = useState<Map<string, ProjectInvoiceLink>>(new Map());
  const [projectsById, setProjectsById] = useState<Map<string, Project>>(new Map());
  const [linkingInvoice, setLinkingInvoice] = useState<Invoice | null>(null);
  const [linkProjectId, setLinkProjectId] = useState('');
  const [linkProjectLabel, setLinkProjectLabel] = useState('');
  const [linkProjectPreview, setLinkProjectPreview] = useState<Project | null>(null);
  const [linkProjectNotes, setLinkProjectNotes] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [unlinkingProjectRef, setUnlinkingProjectRef] = useState<{ invoice: Invoice; project: Project } | null>(null);

  const getRecipientDisplayName = (inv: Invoice): string =>
    inv.partySnapshot?.displayName ||
    inv.recipientSnapshot?.displayName ||
    (inv.partyId ? partyMap.get(inv.partyId)?.displayName : undefined) ||
    'One-Time Recipient';

  const loadInvoices = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, partiesRes, projLinksRes, projectsRes] = await Promise.all([
        repo.queryInvoices(snapshot.business.id, {
          search,
          status,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          sortBy,
          sortDir,
          page,
          pageSize: 12,
        }),
        repo.queryParties(snapshot.business.id, { role: 'all', status: 'all', pageSize: 200 }),
        projectsEnabled ? repo.listProjectInvoices(snapshot.business.id).catch(() => [] as ProjectInvoiceLink[]) : Promise.resolve([] as ProjectInvoiceLink[]),
        projectsEnabled
          ? repo.queryProjects(snapshot.business.id, { pageSize: 200 }).catch(() => null)
          : Promise.resolve(null),
      ]);
      const balances = await repo.getInvoiceBalances(
        snapshot.business.id,
        res.items.map((i) => i.id),
      );
      const linkMap = new Map<string, ProjectInvoiceLink>();
      projLinksRes.forEach((l) => linkMap.set(l.invoiceId, l));
      const pMap = new Map<string, Project>();
      projectsRes?.items.forEach((p) => pMap.set(p.id, p));
      const missingProjIds = Array.from(
        new Set(
          res.items
            .map((inv) => linkMap.get(inv.id)?.projectId)
            .filter((pid): pid is string => Boolean(pid) && !pMap.has(pid!)),
        ),
      );
      if (missingProjIds.length > 0) {
        const fetched = await Promise.all(
          missingProjIds.map((pid) => repo.getProject(snapshot.business.id, pid).catch(() => null)),
        );
        fetched.forEach((p) => {
          if (p) pMap.set(p.id, p);
        });
      }
      setProjectLinkByInvoice(linkMap);
      setProjectsById(pMap);
      setResult(res);
      setBalanceMap(balances);
      const map = new Map<string, Party>();
      partiesRes.items.forEach((p) => map.set(p.id, p));
      setPartyMap(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load invoices.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, projectsEnabled, search, status, dateFrom, dateTo, sortBy, sortDir, page]);

  useEffect(() => {
    loadInvoices();
  }, [loadInvoices]);

  const [pendingProjectLink, setPendingProjectLink] = useState<{
    projectId: string;
    milestoneId?: string | null;
    partyId?: string | null;
    recipientSnapshot?: Invoice['recipientSnapshot'];
    currency?: string | null;
    notes?: string | null;
    sourceLabel?: string | null;
  } | null>(null);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    if (navigationIntent.action === 'create') {
      handledIntentRef.current = navigationIntent.token;
      setEditingInvoice(null);
      if (navigationIntent.projectId) {
        setPendingProjectLink({
          projectId: navigationIntent.projectId,
          milestoneId: navigationIntent.milestoneId ?? null,
          partyId: navigationIntent.preselectedPartyId ?? null,
          recipientSnapshot: navigationIntent.preselectedRecipientSnapshot ?? null,
          currency: navigationIntent.preselectedCurrency ?? null,
          notes: navigationIntent.preselectedNotes ?? null,
          sourceLabel: navigationIntent.sourceLabel ?? null,
        });
      } else {
        setPendingProjectLink(null);
      }
      setEditorOpen(true);
    } else if (navigationIntent.recordId) {
      let cancelled = false;
      const intentToken = navigationIntent.token;
      repo
        .getInvoice(snapshot.business.id, navigationIntent.recordId)
        .then((inv) => {
          if (cancelled) return;
          handledIntentRef.current = intentToken;
          if (inv.status === 'draft') {
            setEditingInvoice(inv);
            setEditorOpen(true);
          } else {
            setPreviewInvoice(inv);
          }
        })
        .catch(() => {
          if (!cancelled) handledIntentRef.current = intentToken;
        });
      return () => {
        cancelled = true;
      };
    }
  }, [navigationIntent, repo, snapshot.business.id]);

  const handleIssue = async (inv: Invoice) => {
    setBusyId(inv.id);
    setError(null);
    try {
      const issued = await repo.issueInvoice(snapshot.business.id, inv.id);
      setNotice(null);
      setPostIssueBanner({ invoice: issued, payment: null });
      await Promise.all([loadInvoices(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue invoice.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveAsCustomer = async (inv: Invoice) => {
    setBusyId(inv.id);
    setError(null);
    try {
      const savedParty = await repo.saveRecipientAsCustomer(snapshot.business.id, 'invoice', inv.id);
      setNotice(
        `Saved "${savedParty.displayName}" as a permanent customer and linked existing payments/credit notes without altering the locked invoice snapshot or totals.`,
      );
      await Promise.all([loadInvoices(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save recipient as customer.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancellingInvoice) return;
    if (!cancelReason.trim()) {
      setError('A cancellation reason is required for the audit log.');
      return;
    }
    setBusyId(cancellingInvoice.id);
    setError(null);
    try {
      const cancelled = await repo.cancelInvoice(snapshot.business.id, cancellingInvoice.id, cancelReason);
      setCancellingInvoice(null);
      setCancelReason('');
      setNotice(`Cancelled invoice ${cancelled.documentNumber}.`);
      await Promise.all([loadInvoices(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel invoice.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteDraft = async () => {
    if (!confirmDelete) return;
    setBusyId(confirmDelete.id);
    setError(null);
    try {
      await repo.deleteInvoiceDraft(snapshot.business.id, confirmDelete.id);
      setConfirmDelete(null);
      await Promise.all([loadInvoices(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete draft invoice.');
    } finally {
      setBusyId(null);
    }
  };

  const openLinkToProjectModal = (inv: Invoice) => {
    setLinkingInvoice(inv);
    setLinkProjectId('');
    setLinkProjectLabel('');
    setLinkProjectPreview(null);
    setLinkProjectNotes('');
    setError(null);
  };

  const handleConfirmLinkToProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkingInvoice || !linkProjectId) return;
    if (projectLinkByInvoice.has(linkingInvoice.id)) {
      setError('This invoice is already linked to a project. Unlink it first before linking it elsewhere.');
      return;
    }
    setLinkBusy(true);
    setError(null);
    try {
      await repo.linkProjectInvoice(
        snapshot.business.id,
        linkProjectId,
        linkingInvoice.id,
        linkProjectNotes.trim() || undefined,
      );
      const projLabel = linkProjectPreview ? `${linkProjectPreview.projectCode} · ${linkProjectPreview.name}` : 'project';
      setNotice(`Linked ${linkingInvoice.documentNumber || 'draft invoice'} to ${projLabel}. Invoice financials and snapshots were not modified.`);
      setLinkingInvoice(null);
      setLinkProjectId('');
      setLinkProjectLabel('');
      setLinkProjectPreview(null);
      setLinkProjectNotes('');
      await Promise.all([loadInvoices(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link invoice to project.');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleConfirmUnlinkProject = async () => {
    if (!unlinkingProjectRef) return;
    setLinkBusy(true);
    setError(null);
    try {
      await repo.unlinkProjectInvoice(
        snapshot.business.id,
        unlinkingProjectRef.project.id,
        unlinkingProjectRef.invoice.id,
      );
      setNotice(
        `Unlinked ${unlinkingProjectRef.invoice.documentNumber || 'draft invoice'} from ${unlinkingProjectRef.project.projectCode}. The invoice record remains unchanged.`,
      );
      setUnlinkingProjectRef(null);
      await Promise.all([loadInvoices(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlink invoice from project.');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleQuickPdf = async (inv: Invoice) => {
    setBusyId(inv.id);
    setError(null);
    try {
      const { blob, fileName } = await repo.generateAndFetchDocumentPdf(snapshot.business.id, 'invoice', inv.id);
      triggerBlobDownload(blob, fileName);
      await onRefreshSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF generation failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleExportCsv = async () => {
    if (!result || result.total === 0) return;
    setExportingCsv(true);
    setError(null);
    try {
      const allItems: Invoice[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const pageRes = await repo.queryInvoices(snapshot.business.id, {
          search,
          status,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          sortBy,
          sortDir,
          page: currentPage,
          pageSize: 200,
        });
        allItems.push(...pageRes.items);
        totalPages = pageRes.totalPages;
        currentPage += 1;
      } while (currentPage <= totalPages);

      const allBalances = await repo.getInvoiceBalances(
        snapshot.business.id,
        allItems.map((inv) => inv.id),
      );

      exportRowsToCsv(
        `invoices-${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}.csv`,
        [
          'Invoice Number',
          'Lifecycle Status',
          'Derived Payment Status',
          'Recipient',
          'Client Type',
          'Issue Date',
          'Due Date',
          'Currency',
          'Subtotal',
          'Discount',
          'Taxable Amount',
          'Additional Taxes',
          'Gross Amount',
          'Withholding Deductions',
          'Final Amount Payable',
          'Net Paid',
          'Credit Applied',
          'Derived Balance Due',
        ],
        allItems.map((inv) => {
          const derived = allBalances[inv.id];
          return [
            inv.documentNumber ?? 'DRAFT',
            inv.status,
            derived?.paymentStatus ?? inv.status,
            getRecipientDisplayName(inv),
            inv.partyId ? 'Saved Customer' : 'One-Time Recipient',
            inv.issueDate,
            inv.dueDate ?? '',
            inv.transactionCurrency,
            inv.subtotal,
            inv.discountTotal,
            inv.taxableAmount ?? inv.subtotal,
            inv.additionalTaxTotal ?? inv.taxTotal,
            inv.grossTotal ?? inv.grandTotal,
            inv.withholdingTotal ?? '0',
            inv.grandTotal,
            derived?.netAmountPaid ?? '0',
            derived?.creditApplied ?? '0',
            derived?.balanceDue ?? (inv.status === 'cancelled' ? '0' : inv.grandTotal),
          ];
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export invoices CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Invoices</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Atomic numbering, immutable issued snapshots, payment-derived balance statuses, and server-rendered PDFs.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!result || result.total === 0 || exportingCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {exportingCsv ? 'Exporting...' : 'Export CSV'}
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingInvoice(null);
              setEditorOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500"
          >
            <Plus className="h-3.5 w-3.5" />
            New Invoice
          </button>
        </div>
      </div>

      {postIssueBanner ? (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/90 dark:bg-emerald-950/40 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-emerald-900 dark:text-emerald-100">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">
                Invoice {postIssueBanner.invoice.documentNumber} issued
              </div>
              <div className="text-[11px] text-emerald-800 dark:text-emerald-200 mt-0.5">
                {postIssueBanner.payment
                  ? `Recorded payment ${postIssueBanner.payment.documentNumber} (${formatCurrency(postIssueBanner.payment.amount, postIssueBanner.payment.transactionCurrency, { decimalPlacesOverride: snapshot.settings.decimalPlacesOverride, roundingMode: snapshot.settings.roundingMode })}).`
                  : 'Financial totals and customer snapshot are locked.'}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setPreviewAutoPrint(false);
                setPreviewInvoice(postIssueBanner.invoice);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500"
            >
              <Eye className="h-3.5 w-3.5" />
              View A4 / Print Invoice
            </button>
            <button
              type="button"
              onClick={() => {
                setPreviewAutoPrint(true);
                setPreviewInvoice(postIssueBanner.invoice);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
            <button
              type="button"
              disabled={busyId === postIssueBanner.invoice.id}
              onClick={() => handleQuickPdf(postIssueBanner.invoice)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Download PDF
            </button>
            <button
              type="button"
              onClick={() => setPostIssueBanner(null)}
              className="px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 flex items-center justify-between gap-4 text-xs text-emerald-800 dark:text-emerald-200">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-600">
            Dismiss
          </button>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="relative lg:col-span-2">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search invoice number, customer, notes..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
          />
        </div>
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as InvoiceLifecycleStatus | 'all');
            setPage(1);
          }}
          aria-label="Filter by lifecycle status"
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="all">All Lifecycle States</option>
          <option value="draft">Draft</option>
          <option value="issued">Issued</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <input
          type="date"
          value={dateFrom}
          onChange={(e) => {
            setDateFrom(e.target.value);
            setPage(1);
          }}
          aria-label="Issue date from"
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        />
        <input
          type="date"
          value={dateTo}
          onChange={(e) => {
            setDateTo(e.target.value);
            setPage(1);
          }}
          aria-label="Issue date to"
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        />
        <select
          value={`${sortBy}:${sortDir}`}
          onChange={(e) => {
            const [sb, sd] = e.target.value.split(':');
            setSortBy(sb as InvoiceQueryParams['sortBy']);
            setSortDir(sd as 'asc' | 'desc');
          }}
          aria-label="Sort invoices"
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="issueDate:desc">Newest First</option>
          <option value="dueDate:asc">Earliest Due Date</option>
          <option value="grandTotal:desc">Highest Total</option>
          <option value="documentNumber:asc">Document Number</option>
        </select>
      </div>

      {/* Invoices Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading invoices...</div>
        ) : !result || result.items.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No invoices found</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Create a new invoice or convert an issued quotation to begin billing.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-3 px-4">Invoice #</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Issue / Due</th>
                  <th className="py-3 px-4">Derived Status</th>
                  <th className="py-3 px-4 text-right">Total</th>
                  <th className="py-3 px-4 text-right">Net Paid</th>
                  <th className="py-3 px-4 text-right">Balance Due</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {result.items.map((inv) => {
                  const customerName = getRecipientDisplayName(inv);
                  const isOneTime = inv.partyId === null;
                  const recipientMeta = inv.partySnapshot ?? inv.recipientSnapshot;
                  const derived = balanceMap[inv.id];
                  const paymentStatus: DerivedPaymentStatus =
                    derived?.paymentStatus ??
                    (inv.status === 'draft' ? 'draft' : inv.status === 'cancelled' ? 'cancelled' : 'unpaid');
                  const netPaid = derived?.netAmountPaid ?? '0';
                  const creditApplied = derived?.creditApplied ?? '0';
                  const balanceDue = derived?.balanceDue ?? (inv.status === 'cancelled' ? '0' : inv.grandTotal);
                  const isLocked = inv.lockedAt !== null;
                  const isBusy = busyId === inv.id;
                  const canQuickPay =
                    paymentsEnabled &&
                    Boolean(onRecordPayment) &&
                    inv.status === 'issued' &&
                    new Decimal(balanceDue).gt(0);

                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono flex items-center gap-1.5">
                          {inv.documentNumber ?? 'DRAFT'}
                          {isLocked ? (
                            <span title="Immutable issued snapshot">
                              <Lock className="h-3 w-3 text-slate-400" />
                            </span>
                          ) : null}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {inv.sourceQuotationId ? 'From Quotation · ' : ''}
                          {inv.items.length} line{inv.items.length === 1 ? '' : 's'}
                        </div>
                        {(() => {
                          const pLink = projectLinkByInvoice.get(inv.id);
                          const proj = pLink ? projectsById.get(pLink.projectId) : null;
                          if (!pLink || !proj) return null;
                          return (
                            <div className="mt-1 inline-flex items-center gap-1 rounded border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
                              <Briefcase className="h-2.5 w-2.5" />
                              {onNavigate ? (
                                <button
                                  type="button"
                                  title={`Open project ${proj.projectCode} · ${proj.name}`}
                                  onClick={() => onNavigate('projects', { recordId: proj.id, token: Date.now() })}
                                  className="hover:underline"
                                >
                                  {proj.projectCode}
                                </button>
                              ) : (
                                <span>{proj.projectCode}</span>
                              )}
                              <button
                                type="button"
                                title={`Unlink from ${proj.projectCode}`}
                                aria-label={`Unlink ${inv.documentNumber ?? 'draft invoice'} from ${proj.projectCode}`}
                                onClick={() => setUnlinkingProjectRef({ invoice: inv, project: proj })}
                                className="ml-0.5 text-indigo-500 hover:text-red-600 dark:hover:text-red-400"
                              >
                                <Unlink className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          );
                        })()}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-slate-900 dark:text-slate-100">{customerName}</span>
                          {isOneTime ? (
                            <span className="text-[10px] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 rounded px-1.5 py-0.5">
                              One-time
                            </span>
                          ) : null}
                        </div>
                        {isOneTime && (recipientMeta?.phone || recipientMeta?.email) ? (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {[recipientMeta.phone, recipientMeta.email].filter(Boolean).join(' · ')}
                          </div>
                        ) : null}
                        {inv.status === 'cancelled' && inv.cancelReason ? (
                          <div className="text-[11px] text-red-600 dark:text-red-400 truncate max-w-[220px]">
                            Reason: {inv.cancelReason}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap tabular-nums-mono text-slate-600 dark:text-slate-300">
                        <div>{inv.issueDate}</div>
                        <div className="text-[11px] text-slate-400">
                          {inv.dueDate ? `Due: ${inv.dueDate}` : 'No due date'}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${DERIVED_STATUS_STYLE[paymentStatus]}`}
                        >
                          {paymentStatus.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {formatCurrency(inv.grandTotal, inv.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </div>
                        {inv.transactionCurrency !== inv.baseCurrency ? (
                          <div className="text-[11px] text-slate-400">
                            {formatCurrency(inv.baseGrandTotal, inv.baseCurrency, {
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono text-slate-600 dark:text-slate-300">
                        <div>
                          {formatCurrency(netPaid, inv.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </div>
                        {new Decimal(creditApplied).gt(0) ? (
                          <div className="text-[11px] text-blue-600 dark:text-blue-400">
                            Credit:{' '}
                            {formatCurrency(creditApplied, inv.transactionCurrency, {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono font-medium text-slate-800 dark:text-slate-200">
                        {formatCurrency(balanceDue, inv.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            title="Preview, Print & Share"
                            aria-label={`View A4 for ${inv.documentNumber ?? 'draft invoice'}`}
                            onClick={() => {
                              setPreviewAutoPrint(false);
                              setPreviewInvoice(inv);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">View A4</span>
                          </button>
                          <button
                            type="button"
                            title="Print A4"
                            aria-label={`Print ${inv.documentNumber ?? 'draft invoice'}`}
                            onClick={() => {
                              setPreviewAutoPrint(true);
                              setPreviewInvoice(inv);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            <span className="hidden lg:inline">Print</span>
                          </button>
                          <button
                            type="button"
                            title="Download Server PDF"
                            aria-label={`Download PDF for ${inv.documentNumber ?? 'draft invoice'}`}
                            disabled={isBusy}
                            onClick={() => handleQuickPdf(inv)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span className="hidden xl:inline">PDF</span>
                          </button>
                          {isOneTime ? (
                            <button
                              type="button"
                              title="Save one-time recipient as a permanent customer"
                              disabled={isBusy}
                              onClick={() => handleSaveAsCustomer(inv)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                            >
                              <UserPlus className="h-3 w-3" />
                              Save Customer
                            </button>
                          ) : null}
                          {projectsEnabled && inv.status !== 'cancelled' && !projectLinkByInvoice.has(inv.id) ? (
                            <button
                              type="button"
                              title="Link invoice to a project"
                              aria-label={`Link ${inv.documentNumber ?? 'draft invoice'} to project`}
                              disabled={isBusy}
                              onClick={() => openLinkToProjectModal(inv)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                            >
                              <Link2 className="h-3 w-3" />
                              <span className="hidden xl:inline">Link Project</span>
                            </button>
                          ) : null}
                          {canQuickPay ? (
                            <button
                              type="button"
                              title="Record customer payment"
                              onClick={() => onRecordPayment?.(inv)}
                              className="inline-flex items-center gap-1 rounded-md bg-slate-900 dark:bg-blue-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500"
                            >
                              <CreditCard className="h-3 w-3" />
                              Pay
                            </button>
                          ) : null}
                          {!isLocked ? (
                            <>
                              <button
                                type="button"
                                title="Edit draft"
                                onClick={() => {
                                  setEditingInvoice(inv);
                                  setEditorOpen(true);
                                }}
                                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                <Edit2 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleIssue(inv)}
                                className="rounded-md bg-slate-900 dark:bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
                              >
                                Issue
                              </button>
                              <button
                                type="button"
                                title="Delete draft"
                                onClick={() => setConfirmDelete(inv)}
                                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-red-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : inv.status === 'issued' ? (
                            <button
                              type="button"
                              title="Cancel issued invoice"
                              disabled={isBusy}
                              onClick={() => {
                                setCancellingInvoice(inv);
                                setCancelReason('');
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2 py-1 text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50"
                            >
                              <Ban className="h-3 w-3" />
                              Cancel
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {result && result.totalPages > 1 ? (
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
            <span>
              Page {result.page} of {result.totalPages} ({result.total} total)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= result.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {editorOpen ? (
        <SalesDocumentModal
          documentType="invoice"
          repo={repo}
          snapshot={snapshot}
          existingDocument={editingInvoice}
          initialPartyId={pendingProjectLink?.partyId ?? null}
          initialRecipientSnapshot={pendingProjectLink?.recipientSnapshot ?? null}
          initialCurrency={pendingProjectLink?.currency ?? null}
          initialNotes={pendingProjectLink?.notes ?? null}
          contextBannerLabel={pendingProjectLink?.sourceLabel ?? null}
          onRefreshSnapshot={onRefreshSnapshot}
          onManageTaxRates={onManageTaxRates}
          onClose={() => {
            setEditorOpen(false);
            setEditingInvoice(null);
            setPendingProjectLink(null);
          }}
          onSaved={async (saved, issuedNow, initialPayment) => {
            const pIntent = pendingProjectLink;
            setEditorOpen(false);
            setEditingInvoice(null);
            setPendingProjectLink(null);
            let linkError: string | null = null;
            if (pIntent) {
              try {
                if (pIntent.milestoneId) {
                  await repo.linkInvoiceToMilestone(
                    snapshot.business.id,
                    pIntent.projectId,
                    pIntent.milestoneId,
                    saved.id,
                    (saved as Invoice).grandTotal,
                    pIntent.sourceLabel ? `Created from ${pIntent.sourceLabel}` : 'Created from billing milestone',
                  );
                } else {
                  await repo.linkProjectInvoice(
                    snapshot.business.id,
                    pIntent.projectId,
                    saved.id,
                    pIntent.sourceLabel ? `Created from ${pIntent.sourceLabel}` : 'Created from project',
                  );
                }
              } catch (err) {
                linkError = err instanceof Error ? err.message : 'Invoice saved, but linking to project failed.';
              }
            }
            await Promise.all([loadInvoices(), onRefreshSnapshot()]);
            const targetDesc = pIntent?.milestoneId ? 'billing milestone' : 'project';
            if (linkError) {
              setError(`Invoice saved, but linking to ${targetDesc} failed: ${linkError}`);
            }
            if (issuedNow) {
              setNotice(
                pIntent && !linkError
                  ? `Invoice issued and linked to ${pIntent.sourceLabel || targetDesc}.`
                  : null,
              );
              setPostIssueBanner({
                invoice: saved as Invoice,
                payment: initialPayment ?? null,
              });
            } else {
              setPostIssueBanner(null);
              setNotice(
                pIntent && !linkError
                  ? `Saved draft invoice and linked to ${pIntent.sourceLabel || targetDesc}.`
                  : linkError
                    ? `Saved draft invoice (not linked to ${targetDesc}).`
                    : 'Saved draft invoice.',
              );
            }
          }}
        />
      ) : null}

      {previewInvoice ? (
        <DocumentPrintPreviewModal
          documentType="invoice"
          document={previewInvoice}
          party={previewInvoice.partyId ? partyMap.get(previewInvoice.partyId) : undefined}
          repo={repo}
          snapshot={snapshot}
          autoPrint={previewAutoPrint}
          onClose={() => {
            setPreviewInvoice(null);
            setPreviewAutoPrint(false);
          }}
          onPdfGenerated={onRefreshSnapshot}
        />
      ) : null}

      {cancellingInvoice ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmCancel}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Cancel Issued Invoice {cancellingInvoice.documentNumber}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Issued invoices are never deleted so numbering and audit history remain intact. Enter a reason for cancellation.
            </p>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Cancellation Reason *</span>
              <textarea
                rows={3}
                required
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g., Customer order revised before dispatch"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancellingInvoice(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Keep Invoice
              </button>
              <button
                type="submit"
                disabled={busyId === cancellingInvoice.id}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                Confirm Cancellation
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {confirmDelete ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Delete Draft Invoice?</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              This removes the unissued draft invoice permanently. Issued invoices cannot be deleted.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteDraft}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500"
              >
                Delete Draft
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {linkingInvoice ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmLinkToProject}
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Link Invoice to Project
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Invoice <strong>{linkingInvoice.documentNumber ?? 'DRAFT'}</strong> ({getRecipientDisplayName(linkingInvoice)} ·{' '}
                {formatCurrency(linkingInvoice.grandTotal, linkingInvoice.transactionCurrency, {
                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                  roundingMode: snapshot.settings.roundingMode,
                })}
                ). Linking never alters invoice totals, taxes, snapshots, dates, numbering, or payment balances.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Select Project *
              </label>
              <SearchableRecordPicker
                value={linkProjectId}
                selectedLabel={linkProjectLabel}
                disabled={linkBusy}
                placeholder="Search & choose a project..."
                searchPlaceholder="Search by project code, name, or customer..."
                emptyText="No active projects match your search."
                allowClear
                onChange={async (id, opt) => {
                  setLinkProjectId(id);
                  setLinkProjectLabel(opt?.label ?? '');
                  if (!id) {
                    setLinkProjectPreview(null);
                    return;
                  }
                  const cached = projectsById.get(id);
                  if (cached) {
                    setLinkProjectPreview(cached);
                  } else {
                    const fetched = await repo.getProject(snapshot.business.id, id).catch(() => null);
                    setLinkProjectPreview(fetched);
                  }
                }}
                onSearch={async (q, p) => {
                  const res = await repo.queryProjects(snapshot.business.id, {
                    search: q || undefined,
                    page: p,
                    pageSize: 20,
                  });
                  const items: PickerOption[] = res.items.map((proj) => {
                    const cust = proj.partyId
                      ? partyMap.get(proj.partyId)?.displayName || 'Saved Customer'
                      : proj.recipientSnapshot?.displayName
                        ? `${proj.recipientSnapshot.displayName} (One-Time)`
                        : 'Internal Project';
                    return {
                      id: proj.id,
                      label: `${proj.projectCode} · ${proj.name}`,
                      sublabel: `${cust} · ${proj.status} · ${proj.currency}`,
                    };
                  });
                  return { items, total: res.total, page: res.page, totalPages: res.totalPages };
                }}
              />
            </div>

            {linkProjectPreview ? (
              <div className="rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/30 p-3 text-xs space-y-1">
                <div className="font-semibold text-indigo-900 dark:text-indigo-200">
                  {linkProjectPreview.projectCode} · {linkProjectPreview.name}
                </div>
                <div className="text-indigo-800/80 dark:text-indigo-300/80">
                  Customer:{' '}
                  {linkProjectPreview.partyId
                    ? partyMap.get(linkProjectPreview.partyId)?.displayName || 'Saved Customer'
                    : linkProjectPreview.recipientSnapshot?.displayName
                      ? `${linkProjectPreview.recipientSnapshot.displayName} (One-Time)`
                      : 'Internal Project'}{' '}
                  · Status: <span className="capitalize">{linkProjectPreview.status.replace('_', ' ')}</span> · Currency: {linkProjectPreview.currency}
                </div>
              </div>
            ) : null}

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Link Note (optional)</span>
              <input
                type="text"
                value={linkProjectNotes}
                onChange={(e) => setLinkProjectNotes(e.target.value)}
                disabled={linkBusy}
                placeholder="e.g., Phase 1 delivery billing"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={linkBusy}
                onClick={() => {
                  setLinkingInvoice(null);
                  setLinkProjectPreview(null);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={linkBusy || !linkProjectId}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
              >
                {linkBusy ? 'Linking...' : 'Confirm Link'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {unlinkingProjectRef ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Unlink Invoice from {unlinkingProjectRef.project.projectCode}?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Removing the link between{' '}
              <strong>{unlinkingProjectRef.invoice.documentNumber ?? 'Draft Invoice'}</strong> and{' '}
              <strong>
                {unlinkingProjectRef.project.projectCode} · {unlinkingProjectRef.project.name}
              </strong>{' '}
              will also remove any milestone allocations for this invoice on that project.
              Invoice totals, snapshots, numbering, and payments remain completely unchanged. This action is audited.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={linkBusy}
                onClick={() => setUnlinkingProjectRef(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={linkBusy}
                onClick={handleConfirmUnlinkProject}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                {linkBusy ? 'Unlinking...' : 'Confirm Unlink'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
