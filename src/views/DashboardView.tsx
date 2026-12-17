import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Briefcase,
  Calendar,
  CreditCard,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Package,
  Plus,
  Receipt,
  Settings,
  ShoppingBag,
  TrendingUp,
  Users,
} from 'lucide-react';
import type { NavRoute } from '../components/AppShell';
import type { OpenBizRepository } from '../data/repository';
import { formatCurrency, getEffectiveDecimalPlaces } from '../lib/currency';
import { hasRolePermission } from '../lib/rbac';
import type {
  BusinessWorkspaceSnapshot,
  DashboardPeriodPreset,
  DashboardSummary,
  DashboardSummaryFilter,
  NavigationIntent,
  PermissionKey,
  WorkspaceMode,
} from '../types/openbiz';

interface DashboardViewProps {
  mode: WorkspaceMode;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onNavigate: (route: NavRoute, intent?: NavigationIntent) => void;
}

function resolvePresetDates(preset: DashboardPeriodPreset): DashboardSummaryFilter {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const today = `${yyyy}-${mm}-${dd}`;

  if (preset === 'this_month') {
    return { dateFrom: `${yyyy}-${mm}-01`, dateTo: today };
  }
  if (preset === 'last_30_days') {
    const start = new Date(now.getTime() - 29 * 86_400_000);
    const sy = start.getFullYear();
    const sm = String(start.getMonth() + 1).padStart(2, '0');
    const sd = String(start.getDate()).padStart(2, '0');
    return { dateFrom: `${sy}-${sm}-${sd}`, dateTo: today };
  }
  if (preset === 'this_year') {
    return { dateFrom: `${yyyy}-01-01`, dateTo: today };
  }
  return {};
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  mode,
  repo,
  snapshot,
  onNavigate,
}) => {
  const [periodPreset, setPeriodPreset] = useState<DashboardPeriodPreset>('all_time');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const activeFilter: DashboardSummaryFilter = useMemo(() => {
    if (periodPreset === 'custom') {
      return {
        dateFrom: customFrom.trim() || undefined,
        dateTo: customTo.trim() || undefined,
      };
    }
    return resolvePresetDates(periodPreset);
  }, [periodPreset, customFrom, customTo]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await repo.getDashboardSummary(snapshot.business.id, activeFilter);
        if (!cancelled) setSummary(res);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load workspace summary.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [repo, snapshot.business.id, activeFilter]);

  const effectiveDecimals = getEffectiveDecimalPlaces(
    snapshot.business.defaultCurrency,
    snapshot.settings.decimalPlacesOverride,
  );
  const fmt = (val: string) =>
    formatCurrency(val, snapshot.business.defaultCurrency, {
      decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
      roundingMode: snapshot.settings.roundingMode,
    });

  const isModEnabled = (key: string) => snapshot.modules.some((m) => m.moduleKey === key && m.isEnabled);
  const quotationsEnabled = isModEnabled('sales_quotations');
  const invoicesEnabled = isModEnabled('sales_invoices');
  const paymentsEnabled = isModEnabled('payments');
  const purchasesEnabled = isModEnabled('purchases');
  const expensesEnabled = isModEnabled('expenses');
  const projectsEnabled = isModEnabled('projects');
  const rbacEnabled = isModEnabled('employee_rbac');

  const canDo = (perm: PermissionKey) =>
    hasRolePermission(snapshot.currentRole ?? 'owner', perm, snapshot.rolePermissions ?? [], rbacEnabled);

  const quickActions = [
    {
      label: 'Create Invoice',
      route: 'invoices' as NavRoute,
      visible: invoicesEnabled && canDo('sales.write'),
    },
    {
      label: 'Create Quotation',
      route: 'quotations' as NavRoute,
      visible: quotationsEnabled && canDo('sales.write'),
    },
    {
      label: 'Add Customer',
      route: 'customers' as NavRoute,
      visible: canDo('sales.write'),
    },
    {
      label: 'Record Payment',
      route: 'payments' as NavRoute,
      visible: paymentsEnabled && canDo('payments.write'),
    },
    {
      label: 'Add Expense',
      route: 'expenses' as NavRoute,
      visible: expensesEnabled && canDo('expenses.write'),
    },
    {
      label: 'Create Project',
      route: 'projects' as NavRoute,
      visible: projectsEnabled && canDo('projects.write'),
    },
  ].filter((a) => a.visible);

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            {snapshot.business.name}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Business Operations &amp; Financial Ledgers · {mode === 'demo' ? 'Isolated Demo Workspace' : 'Authenticated Live Workspace'} · Base Currency {snapshot.business.defaultCurrency} ({effectiveDecimals} decimals, {snapshot.settings.roundingMode})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5">
            <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <label htmlFor="dashboard-period-select" className="sr-only">
              Dashboard Period
            </label>
            <select
              id="dashboard-period-select"
              value={periodPreset}
              onChange={(e) => setPeriodPreset(e.target.value as DashboardPeriodPreset)}
              className="bg-transparent text-xs font-medium text-slate-700 dark:text-slate-200 focus:outline-none"
            >
              <option value="all_time">All Time</option>
              <option value="this_month">This Month</option>
              <option value="last_30_days">Last 30 Days</option>
              <option value="this_year">This Year</option>
              <option value="custom">Custom Range</option>
            </select>
          </div>

          {periodPreset === 'custom' ? (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                aria-label="Period start date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-200"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                aria-label="Period end date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-200"
              />
            </div>
          ) : null}

          {canDo('settings.manage') ? (
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Settings className="h-3.5 w-3.5" />
              Business Settings
            </button>
          ) : null}
        </div>
      </div>

      {quickActions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400 mr-1">
            Quick Actions
          </span>
          {quickActions.map((act) => (
            <button
              key={act.label}
              type="button"
              onClick={() => onNavigate(act.route, { action: 'create', token: Date.now() })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <Plus className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              {act.label}
            </button>
          ))}
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 p-4 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {/* Primary Financial KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate(paymentsEnabled ? 'payments' : 'invoices')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-xs font-medium">Receivables Due ({snapshot.business.defaultCurrency})</span>
            <CreditCard className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {summary && !loading ? fmt(summary.receivablesBaseDue) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {summary ? `${summary.invoicesTotal} invoices (${summary.invoicesDraft} draft) · ${summary.invoicesOverdue} overdue` : 'Loading...'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate(purchasesEnabled ? 'purchases' : 'vendors')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-xs font-medium">Vendor Payables Due ({snapshot.business.defaultCurrency})</span>
            <ShoppingBag className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {summary && !loading ? fmt(summary.payablesBaseDue) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {summary ? `${summary.billsTotal} purchase bills (${summary.billsDraft} draft) · ${summary.billsOverdue} overdue` : 'Loading...'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate(paymentsEnabled ? 'payments' : 'invoices')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-xs font-medium">Cash Received (Net of Refunds)</span>
            <FileSpreadsheet className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {summary && !loading ? fmt(summary.cashReceivedBaseTotal) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {summary ? `Gross billed ${fmt(summary.issuedBaseTotal)} · Ex-tax ${fmt(summary.salesExTaxBaseTotal)}` : 'Loading...'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('reports')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-xs font-medium">Net Operating Profit (Ex-Tax)</span>
            <TrendingUp className="h-4 w-4" />
          </div>
          <div
            className={`mt-2 text-2xl font-semibold tabular-nums-mono ${
              summary && Number(summary.netOperatingProfitBase) < 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {summary && !loading ? fmt(summary.netOperatingProfitBase) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {summary
              ? `Ex-tax sales minus ${fmt(summary.purchasesExTaxBaseTotal)} bills & ${fmt(summary.expensesExTaxBaseTotal)} expenses`
              : 'Loading...'}
          </div>
        </button>
      </div>

      {/* Operational & Master Directory Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate(expensesEnabled ? 'expenses' : 'reports')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-slate-300 dark:hover:border-slate-700 transition-colors flex items-center justify-between"
        >
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Operating Expenses</div>
            <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
              {summary && !loading ? fmt(summary.expensesBaseTotal) : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {summary ? `${summary.expensesCount} recorded entries · Bills ${fmt(summary.purchasesBaseTotal)}` : ''}
            </div>
          </div>
          <Receipt className="h-4 w-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('customers')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-slate-300 dark:hover:border-slate-700 transition-colors flex items-center justify-between"
        >
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Customers &amp; Vendors</div>
            <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
              {summary ? `${summary.customers} customers · ${summary.vendors} vendors` : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {summary ? `${summary.dualRole} dual-role (separate AR/AP)` : ''}
            </div>
          </div>
          <Users className="h-4 w-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('products')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-slate-300 dark:hover:border-slate-700 transition-colors flex items-center justify-between"
        >
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Products &amp; Services</div>
            <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
              {summary ? summary.products + summary.services : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {summary ? `${summary.products} products · ${summary.services} services` : ''}
            </div>
          </div>
          <Package className="h-4 w-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate(projectsEnabled ? 'projects' : 'quotations')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-slate-300 dark:hover:border-slate-700 transition-colors flex items-center justify-between"
        >
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {projectsEnabled ? 'Projects & Quotations' : 'Sales Quotations'}
            </div>
            <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
              {summary
                ? projectsEnabled
                  ? `${summary.projectsActive} active / ${summary.projectsTotal} projects`
                  : summary.quotationsTotal
                : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {summary && quotationsEnabled
                ? `${summary.quotationsOpen} open of ${summary.quotationsTotal} quotations`
                : 'Track deliverables & quotes'}
            </div>
          </div>
          {projectsEnabled ? (
            <Briefcase className="h-4 w-4 text-slate-400" />
          ) : (
            <FileText className="h-4 w-4 text-slate-400" />
          )}
        </button>
      </div>

      {/* Audit Activity & Core Workflows */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent Business Activity
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Append-only audit trail
            </span>
          </div>
          {summary && summary.recentAuditLogs.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-800 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              {canDo('audit.read')
                ? 'No audit activity recorded yet for this business.'
                : 'Audit trail details are restricted to roles with audit log permission.'}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {(summary?.recentAuditLogs ?? []).map((log) => (
                <div key={log.id} className="py-2.5 flex items-start justify-between gap-4 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                      {log.summary}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {log.actorLabel} · {log.action}
                    </div>
                  </div>
                  <span className="text-[11px] text-slate-400 tabular-nums-mono shrink-0">
                    {log.createdAt.slice(0, 10)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Financial &amp; Project Workflows
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            Jump directly to receivables, vendor payables, operating expenses, project job costing, or financial reports.
          </p>
          <div className="space-y-2 pt-1">
            {projectsEnabled ? (
              <button
                type="button"
                onClick={() => onNavigate('projects')}
                className="w-full flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span className="inline-flex items-center gap-2">
                  <Briefcase className="h-3.5 w-3.5 text-slate-400" />
                  Projects &amp; Profitability Tracking
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="w-full flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <span className="inline-flex items-center gap-2">
                <BarChart3 className="h-3.5 w-3.5 text-slate-400" />
                Sales, AR/AP &amp; Project Reports
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
            </button>
            {paymentsEnabled ? (
              <button
                type="button"
                onClick={() => onNavigate('payments')}
                className="w-full flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span>Customer Payments, Refunds &amp; Credit Notes</span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
              </button>
            ) : null}
            {purchasesEnabled ? (
              <button
                type="button"
                onClick={() => onNavigate('purchases')}
                className="w-full flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span>Vendor Purchase Bills &amp; Payables</span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
              </button>
            ) : null}
            {expensesEnabled ? (
              <button
                type="button"
                onClick={() => onNavigate('expenses')}
                className="w-full flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span>General Operating Expenses</span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onNavigate('documents')}
              className="w-full flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <span className="inline-flex items-center gap-2">
                <FolderOpen className="h-3.5 w-3.5 text-slate-400" />
                PDF Archive &amp; Templates
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
