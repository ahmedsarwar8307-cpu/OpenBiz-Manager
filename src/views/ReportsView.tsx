import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Decimal from 'decimal.js';
import { BarChart3, BookmarkPlus, Download, FileJson, Filter, RefreshCw, Search } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { exportJsonFile, exportRowsToCsv } from '../lib/csvExport';
import { formatCurrency } from '../lib/currency';
import { buildReportTabExport, type ReportTab } from '../lib/reportExport';
import type { Stage4BusinessReport } from '../lib/salesMath';
import type {
  BusinessWorkspaceSnapshot,
  InventoryStockBalance,
  Party,
  Product,
  Project,
  ProjectProfitabilitySummary,
  ReportTransactionType,
  Salesperson,
  SavedFilter,
  Stage5ReportFilters,
} from '../types/openbiz';

interface ReportsViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
}

const REPORT_TABS: ReadonlyArray<{ id: ReportTab; label: string }> = [
  { id: 'sales', label: 'Sales Summary' },
  { id: 'top_products', label: 'Top Products & Services' },
  { id: 'salespeople', label: 'Salespeople' },
  { id: 'transactions', label: 'All Transactions' },
  { id: 'expenses', label: 'Expenses & Purchases' },
  { id: 'receivables', label: 'Customer Receivables' },
  { id: 'payables', label: 'Vendor Payables' },
  { id: 'projects', label: 'Project Profitability' },
];

export const ReportsView: React.FC<ReportsViewProps> = ({ repo, snapshot }) => {
  const baseCurrency = snapshot.business.defaultCurrency;
  const currencyOpts = useMemo(
    () => ({
      decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
      roundingMode: snapshot.settings.roundingMode,
    }),
    [snapshot.settings.decimalPlacesOverride, snapshot.settings.roundingMode],
  );
  const projectsEnabled = snapshot.modules.some((m) => m.moduleKey === 'projects' && m.isEnabled);
  const salespeopleEnabled = snapshot.modules.some((m) => m.moduleKey === 'salespeople' && m.isEnabled);
  const inventoryEnabled = snapshot.modules.some((m) => m.moduleKey === 'returns_warehouse' && m.isEnabled);

  const [activeTab, setActiveTab] = useState<ReportTab>('sales');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [partyId, setPartyId] = useState('all');
  const [salespersonId, setSalespersonId] = useState('all');
  const [productId, setProductId] = useState('all');
  const [projectId, setProjectId] = useState('all');
  const [transactionType, setTransactionType] = useState<ReportTransactionType>('all');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [outstandingOnly, setOutstandingOnly] = useState(false);
  const [overdueOnly, setOverdueOnly] = useState(false);

  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([]);
  const [savingPresetOpen, setSavingPresetOpen] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reportData, setReportData] = useState<{
    report: Stage4BusinessReport;
    projectSummaries: Array<{ project: Project; customerName: string | null; summary: ProjectProfitabilitySummary }>;
    filterOptions?: {
      parties: Party[];
      products: Product[];
      salespeople: Salesperson[];
      projects?: Project[];
    };
  } | null>(null);
  const [stockSummary, setStockSummary] = useState<{
    rows: InventoryStockBalance[];
    totalValueBase: string;
    totalUnits: string;
  } | null>(null);
  const [cogsSummary, setCogsSummary] = useState<{
    dispatchCount: number;
    totalCogsBase: string;
  } | null>(null);

  const activeFilters: Stage5ReportFilters = useMemo(
    () => ({
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      search: search.trim() || undefined,
      partyId: partyId !== 'all' ? partyId : undefined,
      salespersonId: salespersonId !== 'all' ? salespersonId : undefined,
      productId: productId !== 'all' ? productId : undefined,
      projectId: projectId !== 'all' ? projectId : undefined,
      transactionType: transactionType !== 'all' ? transactionType : undefined,
      minAmount: minAmount.trim() || undefined,
      maxAmount: maxAmount.trim() || undefined,
      outstandingOnly: outstandingOnly || undefined,
      overdueOnly: overdueOnly || undefined,
    }),
    [
      dateFrom,
      dateTo,
      search,
      partyId,
      salespersonId,
      productId,
      projectId,
      transactionType,
      minAmount,
      maxAmount,
      outstandingOnly,
      overdueOnly,
    ],
  );

  const hasActiveFilters = Boolean(
    dateFrom ||
      dateTo ||
      search.trim() ||
      partyId !== 'all' ||
      salespersonId !== 'all' ||
      productId !== 'all' ||
      projectId !== 'all' ||
      transactionType !== 'all' ||
      minAmount.trim() ||
      maxAmount.trim() ||
      outstandingOnly ||
      overdueOnly,
  );

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, presets, stockData, cogs] = await Promise.all([
        repo.getBusinessReport(snapshot.business.id, activeFilters),
        repo.listSavedFilters(snapshot.business.id, 'reports'),
        inventoryEnabled ? repo.getInventoryStockBalances(snapshot.business.id).catch(() => null) : Promise.resolve(null),
        inventoryEnabled
          ? repo.getCogsSummary(snapshot.business.id, activeFilters.dateFrom, activeFilters.dateTo).catch(() => null)
          : Promise.resolve(null),
      ]);
      setReportData(data);
      setSavedFilters(presets);
      setStockSummary(stockData);
      setCogsSummary(cogs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate business report.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, activeFilters, inventoryEnabled]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleClearFilters = () => {
    setDateFrom('');
    setDateTo('');
    setSearch('');
    setPartyId('all');
    setSalespersonId('all');
    setProductId('all');
    setProjectId('all');
    setTransactionType('all');
    setMinAmount('');
    setMaxAmount('');
    setOutstandingOnly(false);
    setOverdueOnly(false);
  };

  const handleSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!presetNameInput.trim()) return;
    await repo.saveFilterPreset(snapshot.business.id, 'reports', presetNameInput.trim(), {
      tab: activeTab,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      search: search.trim() || null,
      partyId,
      salespersonId,
      productId,
      projectId,
      transactionType,
      minAmount: minAmount.trim() || null,
      maxAmount: maxAmount.trim() || null,
      outstandingOnly,
      overdueOnly,
    });
    setPresetNameInput('');
    setSavingPresetOpen(false);
    const presets = await repo.listSavedFilters(snapshot.business.id, 'reports');
    setSavedFilters(presets);
  };

  const handleApplyPreset = (preset: SavedFilter) => {
    const f = preset.filterJson;
    if (typeof f.tab === 'string' && REPORT_TABS.some((t) => t.id === f.tab)) {
      setActiveTab(f.tab as ReportTab);
    }
    setDateFrom(typeof f.dateFrom === 'string' ? f.dateFrom : '');
    setDateTo(typeof f.dateTo === 'string' ? f.dateTo : '');
    setSearch(typeof f.search === 'string' ? f.search : '');
    setPartyId(typeof f.partyId === 'string' ? f.partyId : 'all');
    setSalespersonId(typeof f.salespersonId === 'string' ? f.salespersonId : 'all');
    setProductId(typeof f.productId === 'string' ? f.productId : 'all');
    setProjectId(typeof f.projectId === 'string' ? f.projectId : 'all');
    setTransactionType(
      typeof f.transactionType === 'string' ? (f.transactionType as ReportTransactionType) : 'all',
    );
    setMinAmount(typeof f.minAmount === 'string' ? f.minAmount : '');
    setMaxAmount(typeof f.maxAmount === 'string' ? f.maxAmount : '');
    setOutstandingOnly(Boolean(f.outstandingOnly));
    setOverdueOnly(Boolean(f.overdueOnly));
  };

  const projectTotals = useMemo(() => {
    const list = reportData?.projectSummaries ?? [];
    let estCost = new Decimal(0);
    let actCost = new Decimal(0);
    let revExTax = new Decimal(0);
    let collected = new Decimal(0);
    let profit = new Decimal(0);
    for (const item of list) {
      estCost = estCost.plus(item.summary.estimatedCostBase || 0);
      actCost = actCost.plus(item.summary.actualCost || 0);
      revExTax = revExTax.plus(item.summary.revenueExTax || 0);
      collected = collected.plus(item.summary.cashCollected || 0);
      profit = profit.plus(item.summary.profit || 0);
    }
    return {
      count: list.length,
      estCost: estCost.toString(),
      actCost: actCost.toString(),
      variance: estCost.minus(actCost).toString(),
      revExTax: revExTax.toString(),
      collected: collected.toString(),
      profit: profit.toString(),
    };
  }, [reportData]);

  const combinedPurchasesAndExpenses = useMemo(() => {
    if (!reportData) return '0';
    return new Decimal(reportData.report.expenses.totalExpensesBase || 0)
      .plus(reportData.report.expenses.totalPurchasesBilledBase || 0)
      .toString();
  }, [reportData]);

  const handleExportCsv = () => {
    if (!reportData) return;
    const prepared = buildReportTabExport({
      activeTab,
      businessName: snapshot.business.name,
      baseCurrency,
      filters: activeFilters,
      report: reportData.report,
      projectSummaries: reportData.projectSummaries,
    });
    exportRowsToCsv(prepared.csvFileName, prepared.headers, prepared.csvRows);
  };

  const handleExportJson = () => {
    if (!reportData) return;
    const prepared = buildReportTabExport({
      activeTab,
      businessName: snapshot.business.name,
      baseCurrency,
      filters: activeFilters,
      report: reportData.report,
      projectSummaries: reportData.projectSummaries,
    });
    exportJsonFile(prepared.jsonFileName, prepared.jsonPayload);
  };

  const partyOptions = reportData?.filterOptions?.parties ?? [];
  const productOptions = reportData?.filterOptions?.products ?? [];
  const salespersonOptions = reportData?.filterOptions?.salespeople ?? [];
  const projectOptions = reportData?.filterOptions?.projects ?? [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Search, Analytics &amp; Financial Reports
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Cross-module reporting across sales, top products &amp; services, salespeople, receivables, payables, expenses, and projects in {baseCurrency}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={loadReport}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            disabled={!reportData}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <FileJson className="h-3.5 w-3.5" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!reportData}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {/* Report Tabs + Multi-Criteria Filter Bar + Saved Filter Presets */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-wrap gap-1">
          {REPORT_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? 'bg-slate-900 dark:bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Multi-Criteria Filter Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              aria-label="Search across reports"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search doc #, product, party, ref..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="date"
              aria-label="Report start date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
            />
            <span className="text-slate-400">–</span>
            <input
              type="date"
              aria-label="Report end date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
            />
          </div>

          <select
            aria-label="Filter by customer or vendor"
            value={partyId}
            onChange={(e) => setPartyId(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
          >
            <option value="all">All Customers &amp; Vendors</option>
            {partyOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by product or service"
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
          >
            <option value="all">All Products &amp; Services</option>
            {productOptions.map((pr) => (
              <option key={pr.id} value={pr.id}>
                {pr.sku ? `${pr.sku} · ` : ''}{pr.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by transaction type"
            value={transactionType}
            onChange={(e) => setTransactionType(e.target.value as ReportTransactionType)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
          >
            <option value="all">All Transaction Types</option>
            <option value="quotation">Quotations</option>
            <option value="invoice">Sales Invoices</option>
            <option value="customer_payment">Customer Payments</option>
            <option value="payment_refund">Refunds &amp; Reversals</option>
            <option value="credit_note">Credit Notes</option>
            <option value="purchase_bill">Purchase Bills</option>
            <option value="vendor_payment">Vendor Payments</option>
            <option value="expense">Operating Expenses</option>
            <option value="project_cost">Project Costs</option>
          </select>

          <select
            aria-label="Filter by salesperson"
            value={salespersonId}
            onChange={(e) => setSalespersonId(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
          >
            <option value="all">All Salespeople</option>
            {salespersonOptions.map((sp) => (
              <option key={sp.id} value={sp.id}>
                {sp.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
          >
            <option value="all">All Projects</option>
            {projectOptions.map((pj) => (
              <option key={pj.id} value={pj.id}>
                {pj.projectCode} · {pj.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <input
              type="number"
              step="any"
              aria-label={`Minimum base amount (${baseCurrency})`}
              value={minAmount}
              onChange={(e) => setMinAmount(e.target.value)}
              placeholder={`Min ${baseCurrency}`}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 tabular-nums-mono"
            />
            <input
              type="number"
              step="any"
              aria-label={`Maximum base amount (${baseCurrency})`}
              value={maxAmount}
              onChange={(e) => setMaxAmount(e.target.value)}
              placeholder={`Max ${baseCurrency}`}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 tabular-nums-mono"
            />
          </div>
        </div>

        {/* Toggles + Date Presets + Saved Filter Presets Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <div className="inline-flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>Period:</span>
              <button
                type="button"
                onClick={() => {
                  const now = new Date();
                  const y = now.getUTCFullYear();
                  const m = now.getUTCMonth();
                  const start = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
                  const end = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
                  setDateFrom(start);
                  setDateTo(end);
                }}
                className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
              >
                This Month
              </button>
              <button
                type="button"
                onClick={() => {
                  const y = new Date().getUTCFullYear();
                  setDateFrom(`${y}-01-01`);
                  setDateTo(`${y}-12-31`);
                }}
                className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
              >
                This Year
              </button>
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                }}
                className="text-slate-600 dark:text-slate-300 hover:underline"
              >
                All Dates
              </button>
            </div>
            <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={outstandingOnly}
                onChange={(e) => setOutstandingOnly(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700"
              />
              <span>Only open balances (&gt; 0)</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={overdueOnly}
                onChange={(e) => setOverdueOnly(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700"
              />
              <span>Only overdue</span>
            </label>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleClearFilters}
                className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
              >
                Clear filters
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Filter className="h-3.5 w-3.5 text-slate-400" />
            <span className="text-slate-500 dark:text-slate-400">Saved filters:</span>
            {savedFilters.length === 0 ? (
              <span className="text-slate-400">None</span>
            ) : (
              savedFilters.map((preset) => (
                <span key={preset.id} className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                  >
                    {preset.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete preset ${preset.name}`}
                    onClick={async () => {
                      await repo.deleteSavedFilter(snapshot.business.id, preset.id);
                      const presets = await repo.listSavedFilters(snapshot.business.id, 'reports');
                      setSavedFilters(presets);
                    }}
                    className="text-slate-400 hover:text-red-600"
                  >
                    ×
                  </button>
                  <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                </span>
              ))
            )}

            {savingPresetOpen ? (
              <form onSubmit={handleSavePreset} className="flex items-center gap-2">
                <input
                  type="text"
                  required
                  autoFocus
                  value={presetNameInput}
                  onChange={(e) => setPresetNameInput(e.target.value)}
                  placeholder="Preset name..."
                  aria-label="Report filter preset name"
                  className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSavingPresetOpen(false);
                    setPresetNameInput('');
                  }}
                  className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300"
                >
                  Cancel
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setSavingPresetOpen(true)}
                className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-medium"
              >
                <BookmarkPlus className="h-3.5 w-3.5" />
                Save filter preset
              </button>
            )}
          </div>
        </div>
      </div>

      {loading || !reportData ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-xs text-slate-500">
          Calculating financial reports...
        </div>
      ) : null}

      {/* Tab 1: Sales Summary */}
      {!loading && reportData && activeTab === 'sales' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Revenue Ex-Tax ({baseCurrency})</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(reportData.report.sales.revenueExTaxBase, baseCurrency, currencyOpts)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 tabular-nums-mono">
                {reportData.report.sales.issuedCount} issued · {reportData.report.sales.draftCount} draft · {reportData.report.sales.cancelledCount} cancelled
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Tax Collected / Billed</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(reportData.report.sales.taxTotalBase, baseCurrency, currencyOpts)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 tabular-nums-mono">
                Gross invoiced: {formatCurrency(reportData.report.sales.grossInvoicedBase, baseCurrency, currencyOpts)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Cash Collected</div>
              <div className="mt-1.5 text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums-mono">
                {formatCurrency(reportData.report.sales.collectedBase, baseCurrency, currencyOpts)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Net of refunds &amp; reversals
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Uncollected Sales Balance</div>
              <div className="mt-1.5 text-lg font-semibold text-amber-700 dark:text-amber-400 tabular-nums-mono">
                {formatCurrency(reportData.report.sales.outstandingBase, baseCurrency, currencyOpts)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Derived from open invoice allocations
              </div>
            </div>
          </div>

          {inventoryEnabled && (stockSummary || cogsSummary) ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">Inventory Valuation ({baseCurrency})</div>
                <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                  {formatCurrency(stockSummary?.totalValueBase ?? '0', baseCurrency, currencyOpts)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 tabular-nums-mono">
                  {stockSummary?.totalUnits ?? '0'} units across {stockSummary?.rows.length ?? 0} stocked SKU/warehouse row{(stockSummary?.rows.length ?? 0) === 1 ? '' : 's'}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">Dispatched COGS ({baseCurrency})</div>
                <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                  {formatCurrency(cogsSummary?.totalCogsBase ?? '0', baseCurrency, currencyOpts)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 tabular-nums-mono">
                  {cogsSummary?.dispatchCount ?? 0} active stock dispatch{(cogsSummary?.dispatchCount ?? 0) === 1 ? '' : 'es'}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">Est. Gross Profit (Ex-Tax − COGS)</div>
                <div className="mt-1.5 text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums-mono">
                  {formatCurrency(
                    new Decimal(reportData.report.sales.revenueExTaxBase || 0)
                      .minus(cogsSummary?.totalCogsBase ?? '0')
                      .toString(),
                    baseCurrency,
                    currencyOpts,
                  )}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Based on explicit stock dispatches only
                </div>
              </div>
            </div>
          ) : null}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2 text-xs font-semibold">
              <BarChart3 className="h-4 w-4 text-slate-400" />
              <span>Monthly Sales Breakdown</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Period</th>
                    <th className="px-4 py-2.5 font-medium text-right">Issued Invoices</th>
                    <th className="px-4 py-2.5 font-medium text-right">Ex-Tax Revenue</th>
                    <th className="px-4 py-2.5 font-medium text-right">Tax</th>
                    <th className="px-4 py-2.5 font-medium text-right">Gross Invoiced</th>
                    <th className="px-4 py-2.5 font-medium text-right">Collected</th>
                    <th className="px-4 py-2.5 font-medium text-right">Balance Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reportData.report.sales.monthlyRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No issued invoices recorded matching the active filters.
                      </td>
                    </tr>
                  ) : (
                    reportData.report.sales.monthlyRows.map((row) => (
                      <tr key={row.period}>
                        <td className="px-4 py-2.5 font-medium tabular-nums-mono">{row.period}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.invoiceCount}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">
                          {formatCurrency(row.exTaxBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-slate-600 dark:text-slate-300">
                          {formatCurrency(row.taxBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono font-medium">
                          {formatCurrency(row.grossBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-emerald-700 dark:text-emerald-400">
                          {formatCurrency(row.collectedBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-amber-700 dark:text-amber-400">
                          {formatCurrency(row.dueBase, baseCurrency, currencyOpts)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* Tab 2: Top Products & Services */}
      {!loading && reportData && activeTab === 'top_products' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Top-Selling Item</div>
              <div className="mt-1.5 text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                {reportData.report.topProducts.topProductName || 'No sales recorded'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Ranked by ex-tax base revenue</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Distinct Products &amp; Services</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {reportData.report.topProducts.distinctCount}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Total Units Sold</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {reportData.report.topProducts.totalUnitsSold}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Catalog Sales Ex-Tax ({baseCurrency})</div>
              <div className="mt-1.5 text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums-mono">
                {formatCurrency(reportData.report.topProducts.totalExTaxBase, baseCurrency, currencyOpts)}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 text-xs font-semibold">
              Top Products &amp; Services (Derived from Issued Invoice Lines)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Product / Service</th>
                    <th className="px-4 py-2.5 font-medium">Type</th>
                    <th className="px-4 py-2.5 font-medium">SKU</th>
                    <th className="px-4 py-2.5 font-medium text-right">Invoices</th>
                    <th className="px-4 py-2.5 font-medium text-right">Qty Sold</th>
                    <th className="px-4 py-2.5 font-medium text-right">Ex-Tax Revenue</th>
                    <th className="px-4 py-2.5 font-medium text-right">Tax</th>
                    <th className="px-4 py-2.5 font-medium text-right">Gross Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reportData.report.topProducts.rows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No issued invoice line items matched the selected filters.
                      </td>
                    </tr>
                  ) : (
                    reportData.report.topProducts.rows.map((row) => (
                      <tr key={row.rowKey}>
                        <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                          {row.productName}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300 capitalize">
                          {row.itemType}
                        </td>
                        <td className="px-4 py-2.5 tabular-nums-mono text-slate-500">
                          {row.sku || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.invoiceCount}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.quantitySold}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono font-semibold">
                          {formatCurrency(row.exTaxBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-slate-600 dark:text-slate-300">
                          {formatCurrency(row.taxBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">
                          {formatCurrency(row.grossBase, baseCurrency, currencyOpts)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* Tab 3: Salespeople Performance */}
      {!loading && reportData && activeTab === 'salespeople' ? (
        <div className="space-y-4">
          {!salespeopleEnabled && reportData.report.salespeople.rows.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-xs text-slate-600 dark:text-slate-300">
              The <strong>Salespeople</strong> module is currently disabled for this business and no historical salesperson-assigned invoices exist. Enable <strong>Salespeople</strong> in Settings to assign sales representatives and track commission performance.
            </div>
          ) : reportData.report.salespeople.selectedSalespersonId ? (
            (() => {
              const selId = reportData.report.salespeople.selectedSalespersonId;
              const ind =
                reportData.report.salespeople.rows.find((r) => r.salespersonId === selId) ??
                reportData.report.salespeople.rows[0] ??
                null;
              const prodRows = reportData.report.salespeople.productRows;
              const prodExTaxSum = prodRows.reduce((acc, p) => acc.plus(p.exTaxBase || 0), new Decimal(0));
              const prodTaxSum = prodRows.reduce((acc, p) => acc.plus(p.taxBase || 0), new Decimal(0));
              const prodGrossSum = prodRows.reduce((acc, p) => acc.plus(p.grossBase || 0), new Decimal(0));
              const prodUnitsSum = prodRows.reduce((acc, p) => acc.plus(p.quantitySold || 0), new Decimal(0));
              const periodLabel =
                dateFrom && dateTo
                  ? `${dateFrom} to ${dateTo}`
                  : dateFrom
                    ? `From ${dateFrom}`
                    : dateTo
                      ? `Up to ${dateTo}`
                      : 'All recorded dates';

              return (
                <>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {ind?.name || salespersonOptions.find((s) => s.id === selId)?.name || 'Selected Salesperson'}
                        <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">
                          {ind ? (ind.isActive ? 'Active' : 'Inactive') : ''}
                          {ind ? ` · ${ind.commissionRate}% commission` : ''}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums-mono">
                        Period: {periodLabel} · Basis: Issued, non-cancelled invoice issue dates ({baseCurrency})
                        {ind?.email ? ` · ${ind.email}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSalespersonId('all')}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      All Salespeople
                    </button>
                  </div>

                  {/* Individual 9-Metric Performance Summary */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Issued Sales Invoices</div>
                      <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                        {ind?.invoiceCount ?? 0}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">Drafts &amp; cancelled excluded</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Sales Revenue (Ex-Tax)</div>
                      <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                        {formatCurrency(ind?.revenueExTaxBase ?? '0', baseCurrency, currencyOpts)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Total Tax</div>
                      <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                        {formatCurrency(ind?.taxTotalBase ?? '0', baseCurrency, currencyOpts)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Gross Invoiced Sales</div>
                      <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                        {formatCurrency(ind?.grossInvoicedBase ?? '0', baseCurrency, currencyOpts)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Cash Collected</div>
                      <div className="mt-1.5 text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums-mono">
                        {formatCurrency(ind?.collectedBase ?? '0', baseCurrency, currencyOpts)}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">Actual net payments received</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Outstanding Customer Balance</div>
                      <div className="mt-1.5 text-lg font-semibold text-amber-700 dark:text-amber-400 tabular-nums-mono">
                        {formatCurrency(ind?.outstandingBase ?? '0', baseCurrency, currencyOpts)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Estimated Commission</div>
                      <div className="mt-1.5 text-lg font-semibold text-blue-700 dark:text-blue-400 tabular-nums-mono">
                        {formatCurrency(ind?.estimatedCommissionBase ?? '0', baseCurrency, currencyOpts)}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        {ind?.commissionRate ?? '0.00'}% of ex-tax sales (estimate, not paid cash)
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Distinct Products &amp; Services Sold</div>
                      <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                        {ind?.distinctProductsCount ?? prodRows.length}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Total Quantity Sold</div>
                      <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                        {ind?.totalUnitsSold ?? prodUnitsSum.toDecimalPlaces(4).toString()}
                      </div>
                    </div>
                  </div>

                  {/* Separate Non-Sale Quotation Activity */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-4 py-3 text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>Quotations (Separate Non-Sale Activity):</strong>{' '}
                      {ind?.quotationCount ?? 0} issued/active quotation{(ind?.quotationCount ?? 0) === 1 ? '' : 's'} — excluded from realized sales, product totals, and commissions.
                    </span>
                    <span className="tabular-nums-mono font-medium">
                      Quoted Value: {formatCurrency(ind?.quotedValueBase ?? '0', baseCurrency, currencyOpts)}
                    </span>
                  </div>

                  {/* Product-by-Product Performance Table */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Product-by-Product Performance
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Derived from issued, non-cancelled invoices assigned to this salesperson ({periodLabel})
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                          <tr>
                            <th className="px-4 py-2.5 font-medium">Product / Service</th>
                            <th className="px-4 py-2.5 font-medium">SKU</th>
                            <th className="px-4 py-2.5 font-medium">Type</th>
                            <th className="px-4 py-2.5 font-medium text-right">Invoices</th>
                            <th className="px-4 py-2.5 font-medium text-right">Qty Sold</th>
                            <th className="px-4 py-2.5 font-medium text-right">Ex-Tax Revenue</th>
                            <th className="px-4 py-2.5 font-medium text-right">Tax</th>
                            <th className="px-4 py-2.5 font-medium text-right">Gross Revenue</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {prodRows.length === 0 ? (
                            <tr>
                              <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                                No issued invoice line items found for this salesperson in the selected period.
                              </td>
                            </tr>
                          ) : (
                            prodRows.map((p) => (
                              <tr key={p.rowKey}>
                                <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100 whitespace-pre-line">
                                  {p.productName}
                                </td>
                                <td className="px-4 py-2.5 tabular-nums-mono text-slate-500">
                                  {p.sku || '—'}
                                </td>
                                <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300 capitalize">
                                  {p.itemType}
                                </td>
                                <td className="px-4 py-2.5 text-right tabular-nums-mono">{p.invoiceCount}</td>
                                <td className="px-4 py-2.5 text-right tabular-nums-mono">{p.quantitySold}</td>
                                <td className="px-4 py-2.5 text-right tabular-nums-mono font-semibold">
                                  {formatCurrency(p.exTaxBase, baseCurrency, currencyOpts)}
                                </td>
                                <td className="px-4 py-2.5 text-right tabular-nums-mono text-slate-600 dark:text-slate-300">
                                  {formatCurrency(p.taxBase, baseCurrency, currencyOpts)}
                                </td>
                                <td className="px-4 py-2.5 text-right tabular-nums-mono font-medium">
                                  {formatCurrency(p.grossBase, baseCurrency, currencyOpts)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                        {prodRows.length > 0 ? (
                          <tfoot className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 font-semibold text-slate-900 dark:text-slate-100">
                            <tr>
                              <td className="px-4 py-2.5" colSpan={3}>Total (Reconciled to Issued Lines)</td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono text-slate-500 font-normal">
                                {ind?.invoiceCount ?? 0} inv
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono">
                                {prodUnitsSum.toDecimalPlaces(4).toString()}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono">
                                {formatCurrency(prodExTaxSum.toString(), baseCurrency, currencyOpts)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono">
                                {formatCurrency(prodTaxSum.toString(), baseCurrency, currencyOpts)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono">
                                {formatCurrency(prodGrossSum.toString(), baseCurrency, currencyOpts)}
                              </td>
                            </tr>
                          </tfoot>
                        ) : null}
                      </table>
                    </div>
                  </div>
                </>
              );
            })()
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Active Salespeople</div>
                  <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                    {reportData.report.salespeople.activeCount}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 tabular-nums-mono">
                    {reportData.report.salespeople.attributedInvoicesCount} attributed invoices
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Attributed Revenue Ex-Tax</div>
                  <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                    {formatCurrency(reportData.report.salespeople.revenueExTaxBase, baseCurrency, currencyOpts)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Cash Collected</div>
                  <div className="mt-1.5 text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums-mono">
                    {formatCurrency(reportData.report.salespeople.collectedBase, baseCurrency, currencyOpts)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Estimated Commissions</div>
                  <div className="mt-1.5 text-lg font-semibold text-blue-700 dark:text-blue-400 tabular-nums-mono">
                    {formatCurrency(reportData.report.salespeople.totalCommissionBase, baseCurrency, currencyOpts)}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                  Select a salesperson (click a name or use the Salesperson filter above) to inspect complete individual metrics and product-by-product sales breakdown.
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Salesperson</th>
                        <th className="px-4 py-2.5 font-medium">Status</th>
                        <th className="px-4 py-2.5 font-medium text-right">Commission %</th>
                        <th className="px-4 py-2.5 font-medium text-right">Invoices</th>
                        <th className="px-4 py-2.5 font-medium text-right">Products</th>
                        <th className="px-4 py-2.5 font-medium text-right">Ex-Tax Revenue</th>
                        <th className="px-4 py-2.5 font-medium text-right">Cash Collected</th>
                        <th className="px-4 py-2.5 font-medium text-right">Outstanding</th>
                        <th className="px-4 py-2.5 font-medium text-right">Est. Commission</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {reportData.report.salespeople.rows.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                            No salesperson records match the active filters.
                          </td>
                        </tr>
                      ) : (
                        reportData.report.salespeople.rows.map((row) => (
                          <tr key={row.salespersonId}>
                            <td className="px-4 py-2.5">
                              <button
                                type="button"
                                onClick={() => setSalespersonId(row.salespersonId)}
                                className="font-medium text-blue-700 dark:text-blue-400 hover:underline text-left"
                              >
                                {row.name}
                              </button>
                              {row.email ? (
                                <div className="text-[11px] text-slate-500">{row.email}</div>
                              ) : null}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                              {row.isActive ? 'Active' : 'Inactive'}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.commissionRate}%</td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.invoiceCount}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.distinctProductsCount}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono font-semibold">
                              {formatCurrency(row.revenueExTaxBase, baseCurrency, currencyOpts)}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono text-emerald-700 dark:text-emerald-400">
                              {formatCurrency(row.collectedBase, baseCurrency, currencyOpts)}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono text-amber-700 dark:text-amber-400">
                              {formatCurrency(row.outstandingBase, baseCurrency, currencyOpts)}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono font-semibold text-blue-700 dark:text-blue-400">
                              {formatCurrency(row.estimatedCommissionBase, baseCurrency, currencyOpts)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {reportData.report.salespeople.unassignedInvoicesCount > 0 ? (
                  <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>Unassigned issued invoices:</strong>{' '}
                      {reportData.report.salespeople.unassignedInvoicesCount} invoice
                      {reportData.report.salespeople.unassignedInvoicesCount === 1 ? '' : 's'} not attributed to a salesperson (preserved as unassigned; excluded from commissions).
                    </span>
                    <span className="tabular-nums-mono">
                      Ex-Tax: {formatCurrency(reportData.report.salespeople.unassignedRevenueExTaxBase, baseCurrency, currencyOpts)} · Collected:{' '}
                      {formatCurrency(reportData.report.salespeople.unassignedCollectedBase, baseCurrency, currencyOpts)}
                    </span>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* Tab 4: Cross-Module All Transactions */}
      {!loading && reportData && activeTab === 'transactions' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Matching Entries</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {reportData.report.transactions.totalCount}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Across quotes, sales, payments, bills, expenses &amp; projects</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Active Inflow Volume ({baseCurrency})</div>
              <div className="mt-1.5 text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums-mono">
                {formatCurrency(reportData.report.transactions.inflowBase, baseCurrency, currencyOpts)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Active Outflow Volume ({baseCurrency})</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(reportData.report.transactions.outflowBase, baseCurrency, currencyOpts)}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Date</th>
                    <th className="px-4 py-2.5 font-medium">Type</th>
                    <th className="px-4 py-2.5 font-medium">Doc / Code</th>
                    <th className="px-4 py-2.5 font-medium">Party</th>
                    <th className="px-4 py-2.5 font-medium">Details</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium text-right">Base Amount ({baseCurrency})</th>
                    <th className="px-4 py-2.5 font-medium text-right">Open Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reportData.report.transactions.rows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No transactions matched your active cross-module filters.
                      </td>
                    </tr>
                  ) : (
                    reportData.report.transactions.rows.map((tx) => (
                      <tr key={tx.id}>
                        <td className="px-4 py-2.5 tabular-nums-mono whitespace-nowrap">{tx.date}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap font-medium text-slate-700 dark:text-slate-200">
                          {tx.typeLabel}
                        </td>
                        <td className="px-4 py-2.5 tabular-nums-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {tx.documentNumber}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{tx.partyName}</td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400 max-w-xs truncate">
                          {tx.projectCode ? `[${tx.projectCode}] ` : ''}
                          {tx.description}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {tx.status}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono font-medium whitespace-nowrap">
                          {formatCurrency(tx.baseAmount, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono whitespace-nowrap text-amber-700 dark:text-amber-400">
                          {tx.balanceDueBase
                            ? formatCurrency(tx.balanceDueBase, baseCurrency, currencyOpts)
                            : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* Tab 5: Expenses & Purchases */}
      {!loading && reportData && activeTab === 'expenses' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Operating Expenses ({baseCurrency})</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(reportData.report.expenses.totalExpensesBase, baseCurrency, currencyOpts)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 tabular-nums-mono">
                {reportData.report.expenses.recordedCount} recorded · General:{' '}
                {formatCurrency(reportData.report.expenses.generalTotalBase, baseCurrency, currencyOpts)} (
                {reportData.report.expenses.generalCount}) · Daily Register:{' '}
                {formatCurrency(reportData.report.expenses.dailyRegisterTotalBase, baseCurrency, currencyOpts)} (
                {reportData.report.expenses.dailyRegisterCount})
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Vendor Purchases Billed ({baseCurrency})</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(reportData.report.expenses.totalPurchasesBilledBase, baseCurrency, currencyOpts)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Issued vendor purchase bills in range</div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Combined Purchases &amp; Expenses</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(combinedPurchasesAndExpenses, baseCurrency, currencyOpts)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Excludes voided/cancelled entries</div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 text-xs font-semibold">
              Operating Expenses by Category
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Category</th>
                    <th className="px-4 py-2.5 font-medium text-right">Entries</th>
                    <th className="px-4 py-2.5 font-medium text-right">Subtotal Ex-Tax</th>
                    <th className="px-4 py-2.5 font-medium text-right">Tax</th>
                    <th className="px-4 py-2.5 font-medium text-right">Total ({baseCurrency})</th>
                    <th className="px-4 py-2.5 font-medium text-right">Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reportData.report.expenses.categoryRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        No recorded operating expenses matching the active filters.
                      </td>
                    </tr>
                  ) : (
                    reportData.report.expenses.categoryRows.map((row) => (
                      <tr key={row.categoryId}>
                        <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">{row.categoryName}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.entryCount}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">
                          {formatCurrency(row.subtotalBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-slate-600 dark:text-slate-300">
                          {formatCurrency(row.taxBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono font-semibold">
                          {formatCurrency(row.totalBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-slate-500">
                          {row.sharePercent}%
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* Tab 6: Customer Receivables */}
      {!loading && reportData && activeTab === 'receivables' ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">
            <strong>Customer Receivables Ledger (AR)</strong> · Strictly separated from Vendor Payables, including dual-role parties and one-time invoice recipients.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Total Customer Receivables</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(reportData.report.receivables.totalReceivableBase, baseCurrency, currencyOpts)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Overdue Receivables</div>
              <div className="mt-1.5 text-lg font-semibold text-red-700 dark:text-red-400 tabular-nums-mono">
                {formatCurrency(reportData.report.receivables.totalOverdueBase, baseCurrency, currencyOpts)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Open Customer Accounts</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {reportData.report.receivables.rows.length}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Customer / Recipient</th>
                    <th className="px-4 py-2.5 font-medium">Account Type</th>
                    <th className="px-4 py-2.5 font-medium text-right">Open Invoices</th>
                    <th className="px-4 py-2.5 font-medium text-right">Overdue</th>
                    <th className="px-4 py-2.5 font-medium text-right">Billed</th>
                    <th className="px-4 py-2.5 font-medium text-right">Paid</th>
                    <th className="px-4 py-2.5 font-medium text-right">Balance Due</th>
                    <th className="px-4 py-2.5 font-medium text-right">Overdue Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reportData.report.receivables.rows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No open customer receivables in the selected period.
                      </td>
                    </tr>
                  ) : (
                    reportData.report.receivables.rows.map((row) => (
                      <tr key={row.rowKey}>
                        <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">{row.customerName}</td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                          {row.isOneTime ? 'One-Time Recipient' : 'Registered Customer'}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.openInvoiceCount}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.overdueInvoiceCount}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">
                          {formatCurrency(row.totalBilledBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-emerald-700 dark:text-emerald-400">
                          {formatCurrency(row.totalPaidBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono font-semibold">
                          {formatCurrency(row.balanceDueBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-red-700 dark:text-red-400">
                          {formatCurrency(row.overdueBalanceBase, baseCurrency, currencyOpts)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* Tab 7: Vendor Payables */}
      {!loading && reportData && activeTab === 'payables' ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">
            <strong>Vendor Payables Ledger (AP)</strong> · Strictly separated from Customer Receivables; vendor bills are never auto-netted against customer invoices.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Total Vendor Payables</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(reportData.report.payables.totalPayableBase, baseCurrency, currencyOpts)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Overdue Payables</div>
              <div className="mt-1.5 text-lg font-semibold text-red-700 dark:text-red-400 tabular-nums-mono">
                {formatCurrency(reportData.report.payables.totalOverdueBase, baseCurrency, currencyOpts)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Open Vendor Accounts</div>
              <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {reportData.report.payables.rows.length}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Vendor</th>
                    <th className="px-4 py-2.5 font-medium text-right">Open Bills</th>
                    <th className="px-4 py-2.5 font-medium text-right">Overdue</th>
                    <th className="px-4 py-2.5 font-medium text-right">Billed</th>
                    <th className="px-4 py-2.5 font-medium text-right">Paid</th>
                    <th className="px-4 py-2.5 font-medium text-right">Balance Due</th>
                    <th className="px-4 py-2.5 font-medium text-right">Overdue Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reportData.report.payables.rows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No open vendor payables in the selected period.
                      </td>
                    </tr>
                  ) : (
                    reportData.report.payables.rows.map((row) => (
                      <tr key={row.partyId}>
                        <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">{row.vendorName}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.openBillCount}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">{row.overdueBillCount}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono">
                          {formatCurrency(row.totalBilledBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-emerald-700 dark:text-emerald-400">
                          {formatCurrency(row.totalPaidBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono font-semibold">
                          {formatCurrency(row.balanceDueBase, baseCurrency, currencyOpts)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums-mono text-red-700 dark:text-red-400">
                          {formatCurrency(row.overdueBalanceBase, baseCurrency, currencyOpts)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* Tab 8: Project Profitability */}
      {!loading && reportData && activeTab === 'projects' ? (
        <div className="space-y-4">
          {!projectsEnabled && reportData.projectSummaries.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-xs text-slate-600 dark:text-slate-300">
              The <strong>Projects</strong> module is currently disabled for this business and no historical projects exist yet. Enable <strong>Projects</strong> in Settings to track project profitability.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Project Revenue Ex-Tax</div>
                  <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                    {formatCurrency(projectTotals.revExTax, baseCurrency, currencyOpts)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 tabular-nums-mono">
                    Cash collected: {formatCurrency(projectTotals.collected, baseCurrency, currencyOpts)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Estimated Budget Cost</div>
                  <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                    {formatCurrency(projectTotals.estCost, baseCurrency, currencyOpts)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Actual Recorded Cost</div>
                  <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                    {formatCurrency(projectTotals.actCost, baseCurrency, currencyOpts)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 tabular-nums-mono">
                    Variance: {formatCurrency(projectTotals.variance, baseCurrency, currencyOpts)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Net Project Profit</div>
                  <div
                    className={`mt-1.5 text-lg font-semibold tabular-nums-mono ${
                      new Decimal(projectTotals.profit).gte(0)
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {formatCurrency(projectTotals.profit, baseCurrency, currencyOpts)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">{projectTotals.count} projects</div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Project</th>
                        <th className="px-4 py-2.5 font-medium">Customer</th>
                        <th className="px-4 py-2.5 font-medium">Status</th>
                        <th className="px-4 py-2.5 font-medium text-right">Est. Cost</th>
                        <th className="px-4 py-2.5 font-medium text-right">Actual Cost</th>
                        <th className="px-4 py-2.5 font-medium text-right">Variance</th>
                        <th className="px-4 py-2.5 font-medium text-right">Rev. Ex-Tax</th>
                        <th className="px-4 py-2.5 font-medium text-right">Collected</th>
                        <th className="px-4 py-2.5 font-medium text-right">Profit &amp; Margin</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {reportData.projectSummaries.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                            No projects matched the active filters.
                          </td>
                        </tr>
                      ) : (
                        reportData.projectSummaries.map(({ project, customerName, summary }) => {
                          const profitPos = new Decimal(summary.profit).gte(0);
                          const varPos = new Decimal(summary.costVariance).gte(0);
                          return (
                            <tr key={project.id}>
                              <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                                {project.projectCode} · {project.name}
                              </td>
                              <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                                {customerName || 'Internal'}
                              </td>
                              <td className="px-4 py-2.5">{project.status}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono">
                                {formatCurrency(summary.estimatedCostBase, baseCurrency, currencyOpts)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono font-medium">
                                {formatCurrency(summary.actualCost, baseCurrency, currencyOpts)}
                              </td>
                              <td
                                className={`px-4 py-2.5 text-right tabular-nums-mono ${
                                  varPos ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                                }`}
                              >
                                {formatCurrency(summary.costVariance, baseCurrency, currencyOpts)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono font-medium">
                                {formatCurrency(summary.revenueExTax, baseCurrency, currencyOpts)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums-mono text-slate-600 dark:text-slate-300">
                                {formatCurrency(summary.cashCollected, baseCurrency, currencyOpts)}
                              </td>
                              <td
                                className={`px-4 py-2.5 text-right tabular-nums-mono font-semibold ${
                                  profitPos ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                                }`}
                              >
                                {formatCurrency(summary.profit, baseCurrency, currencyOpts)} ({summary.profitMarginPercent}%)
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
};
