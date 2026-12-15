import React, { useEffect, useState } from 'react';
import Decimal from 'decimal.js';
import {
  ArrowRight,
  BarChart3,
  Briefcase,
  CreditCard,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Package,
  Receipt,
  Settings,
  ShoppingBag,
  Users,
} from 'lucide-react';
import type { NavRoute } from '../components/AppShell';
import type { OpenBizRepository } from '../data/repository';
import { formatCurrency, getEffectiveDecimalPlaces } from '../lib/currency';
import type { BusinessWorkspaceSnapshot, WorkspaceMode } from '../types/openbiz';

interface DashboardViewProps {
  mode: WorkspaceMode;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onNavigate: (route: NavRoute) => void;
}

interface WorkspaceSummaryCounts {
  customers: number;
  vendors: number;
  dualRole: number;
  products: number;
  services: number;
  quotationsTotal: number;
  quotationsOpen: number;
  invoicesTotal: number;
  invoicesOverdue: number;
  issuedBaseTotal: string;
  receivablesBaseDue: string;
  billsTotal: number;
  billsOverdue: number;
  payablesBaseDue: string;
  expensesCount: number;
  expensesBaseTotal: string;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  mode,
  repo,
  snapshot,
  onNavigate,
}) => {
  const [counts, setCounts] = useState<WorkspaceSummaryCounts | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setError(null);
      try {
        const [partiesRes, productsRes, quotesRes, invoicesRes, billsRes, expensesRes] = await Promise.all([
          repo.queryParties(snapshot.business.id, { pageSize: 500 }),
          repo.queryProducts(snapshot.business.id, { pageSize: 500 }),
          repo.queryQuotations(snapshot.business.id, { pageSize: 500 }),
          repo.queryInvoices(snapshot.business.id, { pageSize: 500 }),
          repo.queryPurchaseBills(snapshot.business.id, { pageSize: 500 }),
          repo.queryExpenses(snapshot.business.id, { status: 'recorded', pageSize: 500 }),
        ]);
        const [invBalances, billBalances] = await Promise.all([
          repo.getInvoiceBalances(
            snapshot.business.id,
            invoicesRes.items.map((i) => i.id),
          ),
          repo.getPurchaseBillBalances(
            snapshot.business.id,
            billsRes.items.map((b) => b.id),
          ),
        ]);
        if (cancelled) return;

        let customers = 0;
        let vendors = 0;
        let dualRole = 0;
        partiesRes.items.forEach((p) => {
          const isCust = p.roles.some((r) => r.role === 'customer');
          const isVend = p.roles.some((r) => r.role === 'vendor');
          if (isCust) customers++;
          if (isVend) vendors++;
          if (isCust && isVend) dualRole++;
        });
        const products = productsRes.items.filter((i) => i.itemType === 'product').length;
        const services = productsRes.items.filter((i) => i.itemType === 'service').length;

        const quotationsOpen = quotesRes.items.filter(
          (q) => q.status === 'draft' || q.status === 'issued' || q.status === 'sent',
        ).length;

        let invoicesOverdue = 0;
        let issuedSum = new Decimal(0);
        let receivablesDueSum = new Decimal(0);
        invoicesRes.items.forEach((inv) => {
          if (inv.status === 'issued') {
            issuedSum = issuedSum.plus(inv.baseGrandTotal || 0);
            const bal = invBalances[inv.id];
            if (bal?.paymentStatus === 'overdue') {
              invoicesOverdue++;
            }
            const txDue = new Decimal(bal?.balanceDue ?? inv.grandTotal);
            receivablesDueSum = receivablesDueSum.plus(txDue.times(inv.exchangeRate || 1));
          }
        });

        let billsOverdue = 0;
        let payablesDueSum = new Decimal(0);
        billsRes.items.forEach((bill) => {
          if (bill.status === 'issued') {
            const bal = billBalances[bill.id];
            if (bal?.paymentStatus === 'overdue') {
              billsOverdue++;
            }
            const txDue = new Decimal(bal?.balanceDue ?? bill.grandTotal);
            payablesDueSum = payablesDueSum.plus(txDue.times(bill.exchangeRate || 1));
          }
        });

        let expensesSum = new Decimal(0);
        expensesRes.items.forEach((exp) => {
          expensesSum = expensesSum.plus(exp.baseTotalAmount || 0);
        });

        setCounts({
          customers,
          vendors,
          dualRole,
          products,
          services,
          quotationsTotal: quotesRes.total,
          quotationsOpen,
          invoicesTotal: invoicesRes.total,
          invoicesOverdue,
          issuedBaseTotal: issuedSum.toString(),
          receivablesBaseDue: receivablesDueSum.toString(),
          billsTotal: billsRes.total,
          billsOverdue,
          payablesBaseDue: payablesDueSum.toString(),
          expensesCount: expensesRes.total,
          expensesBaseTotal: expensesSum.toString(),
        });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load workspace summary.');
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [repo, snapshot.business.id]);

  const effectiveDecimals = getEffectiveDecimalPlaces(
    snapshot.business.defaultCurrency,
    snapshot.settings.decimalPlacesOverride,
  );
  const quotationsEnabled = snapshot.modules.some((m) => m.moduleKey === 'sales_quotations' && m.isEnabled);
  const paymentsEnabled = snapshot.modules.some((m) => m.moduleKey === 'payments' && m.isEnabled);
  const purchasesEnabled = snapshot.modules.some((m) => m.moduleKey === 'purchases' && m.isEnabled);
  const expensesEnabled = snapshot.modules.some((m) => m.moduleKey === 'expenses' && m.isEnabled);
  const projectsEnabled = snapshot.modules.some((m) => m.moduleKey === 'projects' && m.isEnabled);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            {snapshot.business.name}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Stage 4 Operations &amp; Financial Ledgers · {mode === 'demo' ? 'Isolated Demo Workspace' : 'Authenticated Live Workspace'} · Base Currency {snapshot.business.defaultCurrency} ({effectiveDecimals} decimals, {snapshot.settings.roundingMode})
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Settings className="h-3.5 w-3.5" />
          Business Settings
        </button>
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 p-4 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {/* Financial Ledger KPI Cards */}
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
            {counts
              ? formatCurrency(counts.receivablesBaseDue, snapshot.business.defaultCurrency, {
                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                  roundingMode: snapshot.settings.roundingMode,
                })
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {counts ? `${counts.invoicesTotal} invoices · ${counts.invoicesOverdue} overdue` : 'Loading...'}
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
            {counts
              ? formatCurrency(counts.payablesBaseDue, snapshot.business.defaultCurrency, {
                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                  roundingMode: snapshot.settings.roundingMode,
                })
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {counts ? `${counts.billsTotal} purchase bills · ${counts.billsOverdue} overdue` : 'Loading...'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate(expensesEnabled ? 'expenses' : 'dashboard')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-xs font-medium">Operating Expenses ({snapshot.business.defaultCurrency})</span>
            <Receipt className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {counts
              ? formatCurrency(counts.expensesBaseTotal, snapshot.business.defaultCurrency, {
                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                  roundingMode: snapshot.settings.roundingMode,
                })
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {counts ? `${counts.expensesCount} recorded entries` : 'Loading...'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('invoices')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-xs font-medium">Issued Sales ({snapshot.business.defaultCurrency})</span>
            <FileSpreadsheet className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {counts
              ? formatCurrency(counts.issuedBaseTotal, snapshot.business.defaultCurrency, {
                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                  roundingMode: snapshot.settings.roundingMode,
                })
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {quotationsEnabled && counts ? `${counts.quotationsOpen} open quotations` : 'Authoritative invoice snapshots'}
          </div>
        </button>
      </div>

      {/* Master Directory Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('customers')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-slate-300 dark:hover:border-slate-700 transition-colors flex items-center justify-between"
        >
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Customers &amp; Vendors</div>
            <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
              {counts ? `${counts.customers} customers · ${counts.vendors} vendors` : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {counts ? `${counts.dualRole} dual-role (separate AR/AP)` : ''}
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
              {counts ? counts.products + counts.services : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {counts ? `${counts.products} products · ${counts.services} services` : ''}
            </div>
          </div>
          <Package className="h-4 w-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('quotations')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-slate-300 dark:hover:border-slate-700 transition-colors flex items-center justify-between"
        >
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Sales Quotations</div>
            <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
              {counts ? counts.quotationsTotal : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {counts ? `${counts.quotationsOpen} awaiting conversion` : ''}
            </div>
          </div>
          <FileText className="h-4 w-4 text-slate-400" />
        </button>
      </div>

      {/* Audit Activity & Stage 3 Actions */}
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
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {snapshot.auditLogs.slice(0, 6).map((log) => (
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
