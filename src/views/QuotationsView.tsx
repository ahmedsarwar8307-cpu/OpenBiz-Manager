import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRightCircle,
  CheckCircle2,
  Download,
  Edit2,
  Eye,
  Lock,
  Plus,
  Printer,
  Search,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { DocumentPrintPreviewModal } from '../components/DocumentPrintPreviewModal';
import { SalesDocumentModal } from '../components/SalesDocumentModal';
import type { NavRoute } from '../components/AppShell';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import { formatCurrency } from '../lib/currency';
import { triggerBlobDownload } from '../lib/pdfDownload';
import type {
  BusinessWorkspaceSnapshot,
  Invoice,
  NavigationIntent,
  PaginatedResult,
  Party,
  Quotation,
  QuotationQueryParams,
  QuotationStatus,
} from '../types/openbiz';

interface QuotationsViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<void>;
  onNavigate: (route: NavRoute, intent?: NavigationIntent) => void;
  onManageTaxRates?: () => void;
  navigationIntent?: NavigationIntent | null;
}

const STATUS_STYLE: Record<QuotationStatus, string> = {
  draft: 'text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50',
  issued: 'text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50',
  sent: 'text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50',
  accepted: 'text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50',
  rejected: 'text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50',
  expired: 'text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/40',
  cancelled: 'text-red-700 dark:text-red-300 border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50',
};

export const QuotationsView: React.FC<QuotationsViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
  onNavigate,
  onManageTaxRates,
  navigationIntent,
}) => {
  const moduleEnabled = snapshot.modules.some((m) => m.moduleKey === 'sales_quotations' && m.isEnabled);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<QuotationStatus | 'all'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<QuotationQueryParams['sortBy']>('issueDate');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<PaginatedResult<Quotation> | null>(null);
  const [partyMap, setPartyMap] = useState<Map<string, Party>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingQuotation, setEditingQuotation] = useState<Quotation | null>(null);
  const [previewQuotation, setPreviewQuotation] = useState<Quotation | null>(null);
  const [previewAutoPrint, setPreviewAutoPrint] = useState(false);
  const [postIssueBanner, setPostIssueBanner] = useState<
    | { kind: 'quotation'; quotation: Quotation }
    | { kind: 'invoice'; invoice: Invoice; sourceNumber: string }
    | null
  >(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Quotation | null>(null);
  const [convertingQuote, setConvertingQuote] = useState<Quotation | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const getRecipientDisplayName = (q: Quotation): string =>
    q.partySnapshot?.displayName ||
    q.recipientSnapshot?.displayName ||
    (q.partyId ? partyMap.get(q.partyId)?.displayName : undefined) ||
    'One-Time Recipient';

  const loadQuotations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, partiesRes] = await Promise.all([
        repo.queryQuotations(snapshot.business.id, {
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
      ]);
      setResult(res);
      const map = new Map<string, Party>();
      partiesRes.items.forEach((p) => map.set(p.id, p));
      setPartyMap(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load quotations.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, search, status, dateFrom, dateTo, sortBy, sortDir, page]);

  useEffect(() => {
    loadQuotations();
  }, [loadQuotations]);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    if (navigationIntent.action === 'create') {
      handledIntentRef.current = navigationIntent.token;
      setEditingQuotation(null);
      setEditorOpen(true);
    } else if (navigationIntent.recordId) {
      let cancelled = false;
      const intentToken = navigationIntent.token;
      repo
        .getQuotation(snapshot.business.id, navigationIntent.recordId)
        .then((q) => {
          if (cancelled) return;
          handledIntentRef.current = intentToken;
          if (q.status === 'draft') {
            setEditingQuotation(q);
            setEditorOpen(true);
          } else {
            setPreviewQuotation(q);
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

  const handleIssue = async (q: Quotation) => {
    setBusyId(q.id);
    setError(null);
    try {
      const issued = await repo.issueQuotation(snapshot.business.id, q.id);
      setNotice(null);
      setPostIssueBanner({ kind: 'quotation', quotation: issued });
      await Promise.all([loadQuotations(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue quotation.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveAsCustomer = async (q: Quotation) => {
    setBusyId(q.id);
    setError(null);
    try {
      const savedParty = await repo.saveRecipientAsCustomer(snapshot.business.id, 'quotation', q.id);
      setNotice(
        `Saved "${savedParty.displayName}" as a permanent customer without changing the quotation snapshot or totals.`,
      );
      await Promise.all([loadQuotations(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save recipient as customer.');
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusChange = async (q: Quotation, nextStatus: Exclude<QuotationStatus, 'draft'>) => {
    setBusyId(q.id);
    setError(null);
    try {
      await repo.updateQuotationStatus(snapshot.business.id, q.id, nextStatus);
      await Promise.all([loadQuotations(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update quotation status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConvert = async (issueImmediately: boolean) => {
    if (!convertingQuote) return;
    setBusyId(convertingQuote.id);
    setError(null);
    try {
      const sourceNum = convertingQuote.documentNumber ?? 'quotation';
      const invoice = await repo.convertQuotationToInvoice(
        snapshot.business.id,
        convertingQuote.id,
        issueImmediately,
      );
      setConvertingQuote(null);
      setNotice(null);
      setPostIssueBanner({ kind: 'invoice', invoice, sourceNumber: sourceNum });
      await Promise.all([loadQuotations(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to convert quotation.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteDraft = async () => {
    if (!confirmDelete) return;
    setBusyId(confirmDelete.id);
    setError(null);
    try {
      await repo.deleteQuotationDraft(snapshot.business.id, confirmDelete.id);
      setConfirmDelete(null);
      await Promise.all([loadQuotations(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete draft quotation.');
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickPdf = async (q: Quotation) => {
    setBusyId(q.id);
    setError(null);
    try {
      const { blob, fileName } = await repo.generateAndFetchDocumentPdf(snapshot.business.id, 'quotation', q.id);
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
      const allItems: Quotation[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const pageRes = await repo.queryQuotations(snapshot.business.id, {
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

      exportRowsToCsv(
        `quotations-${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}.csv`,
        [
          'Document Number',
          'Status',
          'Recipient',
          'Client Type',
          'Issue Date',
          'Valid Until',
          'Currency',
          'Subtotal',
          'Discount',
          'Taxable Amount',
          'Additional Taxes',
          'Gross Amount',
          'Withholding Deductions',
          'Final Amount Payable',
        ],
        allItems.map((q) => [
          q.documentNumber ?? 'DRAFT',
          q.status,
          getRecipientDisplayName(q),
          q.partyId ? 'Saved Customer' : 'One-Time Recipient',
          q.issueDate,
          q.expiryDate ?? '',
          q.transactionCurrency,
          q.subtotal,
          q.discountTotal,
          q.taxableAmount ?? q.subtotal,
          q.additionalTaxTotal ?? q.taxTotal,
          q.grossTotal ?? q.grandTotal,
          q.withholdingTotal ?? '0',
          q.grandTotal,
        ]),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export quotations CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Quotations</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Create draft estimates, lock immutable customer snapshots on issuance, and convert to invoices in one click.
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
            disabled={!moduleEnabled}
            onClick={() => {
              setEditingQuotation(null);
              setEditorOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            New Quotation
          </button>
        </div>
      </div>

      {!moduleEnabled ? (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-xs text-amber-900 dark:text-amber-100">
          The Quotations module is currently disabled in Settings. Historical quotations remain readable, and new writes are blocked until re-enabled.
        </div>
      ) : null}

      {postIssueBanner ? (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/90 dark:bg-emerald-950/40 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-emerald-900 dark:text-emerald-100">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div>
              {postIssueBanner.kind === 'quotation' ? (
                <>
                  <div className="font-semibold">
                    Quotation {postIssueBanner.quotation.documentNumber} issued
                  </div>
                  <div className="text-[11px] text-emerald-800 dark:text-emerald-200 mt-0.5">
                    Pricing and customer snapshot are locked. Ready to preview, print, or export as PDF.
                  </div>
                </>
              ) : (
                <>
                  <div className="font-semibold">
                    {postIssueBanner.invoice.documentNumber
                      ? `Converted ${postIssueBanner.sourceNumber} to issued invoice ${postIssueBanner.invoice.documentNumber}`
                      : `Converted ${postIssueBanner.sourceNumber} to a new draft invoice`}
                  </div>
                  <div className="text-[11px] text-emerald-800 dark:text-emerald-200 mt-0.5">
                    Open the new invoice in Invoices to preview A4, print, or record payment.
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {postIssueBanner.kind === 'quotation' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewAutoPrint(false);
                    setPreviewQuotation(postIssueBanner.quotation);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500"
                >
                  <Eye className="h-3.5 w-3.5" />
                  View A4 / Print Quotation
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewAutoPrint(true);
                    setPreviewQuotation(postIssueBanner.quotation);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print
                </button>
                <button
                  type="button"
                  disabled={busyId === postIssueBanner.quotation.id}
                  onClick={() => handleQuickPdf(postIssueBanner.quotation)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download PDF
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() =>
                  onNavigate('invoices', {
                    recordId: postIssueBanner.invoice.id,
                    token: Date.now(),
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500"
              >
                Open Converted Invoice
              </button>
            )}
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
          <div className="flex items-center gap-3 shrink-0">
            <button type="button" onClick={() => onNavigate('invoices')} className="font-semibold underline">
              Go to Invoices
            </button>
            <button type="button" onClick={() => setNotice(null)} className="text-emerald-600">
              Dismiss
            </button>
          </div>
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
            placeholder="Search number, customer, notes..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
          />
        </div>
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as QuotationStatus | 'all');
            setPage(1);
          }}
          aria-label="Filter by status"
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="all">All Statuses</option>
          <option value="draft">Draft</option>
          <option value="issued">Issued</option>
          <option value="sent">Sent</option>
          <option value="accepted">Accepted</option>
          <option value="rejected">Rejected</option>
          <option value="expired">Expired</option>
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
            setSortBy(sb as QuotationQueryParams['sortBy']);
            setSortDir(sd as 'asc' | 'desc');
          }}
          aria-label="Sort quotations"
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="issueDate:desc">Newest First</option>
          <option value="issueDate:asc">Oldest First</option>
          <option value="grandTotal:desc">Highest Total</option>
          <option value="documentNumber:asc">Document Number</option>
        </select>
      </div>

      {/* Quotations Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading quotations...</div>
        ) : !result || result.items.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No quotations found</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Create a new quotation or adjust your search and date filters.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-3 px-4">Number</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Issue / Valid Until</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Total</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {result.items.map((q) => {
                  const customerName = getRecipientDisplayName(q);
                  const isOneTime = q.partyId === null;
                  const recipientMeta = q.partySnapshot ?? q.recipientSnapshot;
                  const isLocked = q.lockedAt !== null;
                  const isBusy = busyId === q.id;
                  const canConvert =
                    isLocked && !q.convertedInvoiceId && q.status !== 'cancelled' && q.status !== 'rejected';

                  return (
                    <tr key={q.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono flex items-center gap-1.5">
                          {q.documentNumber ?? 'DRAFT'}
                          {isLocked ? (
                            <span title="Immutable issued snapshot">
                              <Lock className="h-3 w-3 text-slate-400" />
                            </span>
                          ) : null}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {q.items.length} line{q.items.length === 1 ? '' : 's'}
                        </div>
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
                        {q.convertedInvoiceId ? (
                          <button
                            type="button"
                            onClick={() => onNavigate('invoices')}
                            className="text-[11px] text-emerald-700 dark:text-emerald-400 hover:underline"
                          >
                            Converted to Invoice →
                          </button>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap tabular-nums-mono text-slate-600 dark:text-slate-300">
                        <div>{q.issueDate}</div>
                        <div className="text-[11px] text-slate-400">
                          {q.expiryDate ? `Exp: ${q.expiryDate}` : 'No expiry'}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {isLocked && q.status !== 'cancelled' && moduleEnabled ? (
                          <select
                            aria-label={`Status for ${q.documentNumber}`}
                            disabled={isBusy}
                            value={q.status}
                            onChange={(e) =>
                              handleStatusChange(q, e.target.value as Exclude<QuotationStatus, 'draft'>)
                            }
                            className={`rounded-md border px-2 py-1 text-[11px] font-medium capitalize ${STATUS_STYLE[q.status]}`}
                          >
                            <option value="issued">Issued</option>
                            <option value="sent">Sent</option>
                            <option value="accepted">Accepted</option>
                            <option value="rejected">Rejected</option>
                            <option value="expired">Expired</option>
                            <option value="cancelled">Cancelled</option>
                          </select>
                        ) : (
                          <span
                            className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${STATUS_STYLE[q.status]}`}
                          >
                            {q.status}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {formatCurrency(q.grandTotal, q.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </div>
                        {q.transactionCurrency !== q.baseCurrency ? (
                          <div className="text-[11px] text-slate-400">
                            {formatCurrency(q.baseGrandTotal, q.baseCurrency, {
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            title="Preview, Print & Share"
                            aria-label={`View A4 for ${q.documentNumber ?? 'draft quotation'}`}
                            onClick={() => {
                              setPreviewAutoPrint(false);
                              setPreviewQuotation(q);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">View A4</span>
                          </button>
                          <button
                            type="button"
                            title="Print A4"
                            aria-label={`Print ${q.documentNumber ?? 'draft quotation'}`}
                            onClick={() => {
                              setPreviewAutoPrint(true);
                              setPreviewQuotation(q);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            <span className="hidden lg:inline">Print</span>
                          </button>
                          <button
                            type="button"
                            title="Download Server PDF"
                            aria-label={`Download PDF for ${q.documentNumber ?? 'draft quotation'}`}
                            disabled={isBusy}
                            onClick={() => handleQuickPdf(q)}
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
                              onClick={() => handleSaveAsCustomer(q)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                            >
                              <UserPlus className="h-3 w-3" />
                              Save Customer
                            </button>
                          ) : null}
                          {!isLocked && moduleEnabled ? (
                            <>
                              <button
                                type="button"
                                title="Edit draft"
                                onClick={() => {
                                  setEditingQuotation(q);
                                  setEditorOpen(true);
                                }}
                                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                <Edit2 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleIssue(q)}
                                className="rounded-md bg-slate-900 dark:bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
                              >
                                Issue
                              </button>
                              <button
                                type="button"
                                title="Delete draft"
                                onClick={() => setConfirmDelete(q)}
                                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-red-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : null}
                          {canConvert ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConvertingQuote(q)}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                            >
                              <ArrowRightCircle className="h-3 w-3" />
                              Convert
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

        {/* Pagination */}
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

      {/* Create/Edit Modal */}
      {editorOpen ? (
        <SalesDocumentModal
          documentType="quotation"
          repo={repo}
          snapshot={snapshot}
          existingDocument={editingQuotation}
          onRefreshSnapshot={onRefreshSnapshot}
          onManageTaxRates={onManageTaxRates}
          onClose={() => {
            setEditorOpen(false);
            setEditingQuotation(null);
          }}
          onSaved={async (saved, issuedNow) => {
            setEditorOpen(false);
            setEditingQuotation(null);
            if (issuedNow) {
              setNotice(null);
              setPostIssueBanner({ kind: 'quotation', quotation: saved as Quotation });
            } else {
              setPostIssueBanner(null);
              setNotice('Saved draft quotation.');
            }
            await Promise.all([loadQuotations(), onRefreshSnapshot()]);
          }}
        />
      ) : null}

      {/* Print / PDF / Share Preview */}
      {previewQuotation ? (
        <DocumentPrintPreviewModal
          documentType="quotation"
          document={previewQuotation}
          party={previewQuotation.partyId ? partyMap.get(previewQuotation.partyId) : undefined}
          repo={repo}
          snapshot={snapshot}
          autoPrint={previewAutoPrint}
          onClose={() => {
            setPreviewQuotation(null);
            setPreviewAutoPrint(false);
          }}
          onPdfGenerated={onRefreshSnapshot}
        />
      ) : null}

      {/* Convert to Invoice Modal */}
      {convertingQuote ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Convert {convertingQuote.documentNumber} to Invoice
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              All {convertingQuote.items.length} line items, discounts, taxes, and customer references will be copied cleanly without re-entry. Choose whether to save as an editable draft invoice or issue immediately.
            </p>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConvertingQuote(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === convertingQuote.id}
                onClick={() => handleConvert(false)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Create Draft Invoice
              </button>
              <button
                type="button"
                disabled={busyId === convertingQuote.id}
                onClick={() => handleConvert(true)}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500"
              >
                Convert &amp; Issue Now
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Delete Draft Confirmation */}
      {confirmDelete ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Delete Draft Quotation?</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              This removes the unissued draft quotation permanently. Issued quotations cannot be deleted.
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
    </div>
  );
};
