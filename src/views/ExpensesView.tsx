import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import { Ban, Download, FolderPlus, Lock, Paperclip, Plus, Search, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import { CURRENCIES, formatCurrency, getEffectiveDecimalPlaces, roundToStorageString } from '../lib/currency';
import { DailyExpensesRegister } from '../components/DailyExpensesRegister';
import { CashAccountSelect } from '../components/CashAccountSelect';
import type {
  BusinessWorkspaceSnapshot,
  Expense,
  ExpenseCategory,
  ExpenseSource,
  ExpenseStatus,
  NavigationIntent,
  PaginatedResult,
  Party,
  PaymentMethod,
} from '../types/openbiz';

interface ExpensesViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<void>;
  navigationIntent?: NavigationIntent | null;
}

const PAYMENT_METHODS: Array<{ value: PaymentMethod; label: string }> = [
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'online', label: 'Online' },
  { value: 'other', label: 'Other' },
];

export const ExpensesView: React.FC<ExpensesViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
  navigationIntent,
}) => {
  const expensesEnabled = snapshot.modules.some((m) => m.moduleKey === 'expenses' && m.isEnabled);
  const today = new Date().toISOString().slice(0, 10);

  const [activeTab, setActiveTab] = useState<'general' | 'daily'>('general');
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('all');
  const [partyId, setPartyId] = useState('all');
  const [status, setStatus] = useState<ExpenseStatus | 'all'>('all');
  const [sourceFilter, setSourceFilter] = useState<ExpenseSource | 'all'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<PaginatedResult<Expense> | null>(null);
  const [categories, setCategories] = useState<ExpenseCategory[]>(snapshot.expenseCategories);
  const [parties, setParties] = useState<Party[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [recordOpen, setRecordOpen] = useState(false);
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [voidingExpense, setVoidingExpense] = useState<Expense | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Record Expense Form State
  const [expCategoryId, setExpCategoryId] = useState(snapshot.expenseCategories[0]?.id ?? '');
  const [expPartyId, setExpPartyId] = useState('');
  const [expDate, setExpDate] = useState(today);
  const [expMethod, setExpMethod] = useState<PaymentMethod>('bank_transfer');
  const [expCashAccountId, setExpCashAccountId] = useState('');
  const [expRef, setExpRef] = useState('');
  const [expCurrency, setExpCurrency] = useState(snapshot.business.defaultCurrency);
  const [expRate, setExpRate] = useState('1');
  const [expSubtotal, setExpSubtotal] = useState('0');
  const [expTaxRateId, setExpTaxRateId] = useState('');
  const [expTaxAmount, setExpTaxAmount] = useState('0');
  const [expDescription, setExpDescription] = useState('');
  const [expFile, setExpFile] = useState<File | null>(null);

  const partyMap = useMemo(() => {
    const m = new Map<string, Party>();
    parties.forEach((p) => m.set(p.id, p));
    return m;
  }, [parties]);

  const categoryMap = useMemo(() => {
    const m = new Map<string, ExpenseCategory>();
    categories.forEach((c) => m.set(c.id, c));
    return m;
  }, [categories]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [expRes, cats, partiesRes] = await Promise.all([
        repo.queryExpenses(snapshot.business.id, {
          search,
          categoryId,
          partyId,
          status,
          source: sourceFilter,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          page,
          pageSize: 15,
        }),
        repo.listExpenseCategories(snapshot.business.id),
        repo.queryParties(snapshot.business.id, { role: 'all', status: 'all', pageSize: 200 }),
      ]);
      setResult(expRes);
      setCategories(cats);
      setParties(partiesRes.items);
      if (!expCategoryId && cats.length > 0) {
        setExpCategoryId(cats[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load expenses.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, search, categoryId, partyId, status, sourceFilter, dateFrom, dateTo, page, expCategoryId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    handledIntentRef.current = navigationIntent.token;
    if (navigationIntent.action === 'create') {
      setError(null);
      setRecordOpen(true);
    } else if (navigationIntent.recordId && navigationIntent.searchHint) {
      setSearch(navigationIntent.searchHint);
      setPage(1);
    }
  }, [navigationIntent]);

  const recordedTotals = useMemo(() => {
    const byCurrency: Record<string, Decimal> = {};
    let baseTotal = new Decimal(0);
    for (const exp of result?.items ?? []) {
      if (exp.status !== 'recorded') continue;
      byCurrency[exp.transactionCurrency] = (byCurrency[exp.transactionCurrency] || new Decimal(0)).plus(
        exp.totalAmount || 0,
      );
      baseTotal = baseTotal.plus(exp.baseTotalAmount || 0);
    }
    return { byCurrency, baseTotal: baseTotal.toString() };
  }, [result]);

  const handleSelectTaxRate = (taxId: string) => {
    setExpTaxRateId(taxId);
    if (!taxId) {
      setExpTaxAmount('0');
      return;
    }
    const rate = snapshot.taxRates.find((t) => t.id === taxId);
    if (!rate) return;
    const sub = new Decimal(expSubtotal || 0);
    const dec = getEffectiveDecimalPlaces(expCurrency, snapshot.settings.decimalPlacesOverride);
    const computed = roundToStorageString(sub.times(new Decimal(rate.ratePercent).div(100)), dec, snapshot.settings.roundingMode);
    setExpTaxAmount(computed);
  };

  const previewTotal = useMemo(() => {
    try {
      const dec = getEffectiveDecimalPlaces(expCurrency, snapshot.settings.decimalPlacesOverride);
      return roundToStorageString(
        new Decimal(expSubtotal || 0).plus(expTaxAmount || 0),
        dec,
        snapshot.settings.roundingMode,
      );
    } catch {
      return '0.00';
    }
  }, [expSubtotal, expTaxAmount, expCurrency, snapshot.settings.decimalPlacesOverride, snapshot.settings.roundingMode]);

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await repo.createExpenseCategory(snapshot.business.id, newCatName, newCatDesc);
      setNewCatName('');
      setNewCatDesc('');
      setCategoryModalOpen(false);
      setExpCategoryId(created.id);
      setNotice(`Added expense category "${created.name}".`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create expense category.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!expCategoryId) {
      setError('Select an expense category.');
      return;
    }
    if (!expDescription.trim()) {
      setError('Enter an expense description.');
      return;
    }
    setBusy(true);
    try {
      const saved = await repo.recordExpense(snapshot.business.id, {
        categoryId: expCategoryId,
        partyId: expPartyId || null,
        expenseDate: expDate,
        paymentMethod: expMethod,
        cashAccountId: expCashAccountId || null,
        referenceNo: expRef.trim() || null,
        transactionCurrency: expCurrency,
        exchangeRate: expCurrency === snapshot.business.defaultCurrency ? '1' : expRate,
        subtotal: expSubtotal || '0',
        taxRateId: expTaxRateId || null,
        taxAmount: expTaxAmount || '0',
        description: expDescription.trim(),
        receiptFileName: expFile?.name ?? null,
        receiptFile: expFile,
      });
      setRecordOpen(false);
      setExpCashAccountId('');
      setExpDescription('');
      setExpRef('');
      setExpSubtotal('0');
      setExpTaxRateId('');
      setExpTaxAmount('0');
      setExpFile(null);
      setNotice(`Recorded expense ${saved.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record expense.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidingExpense) return;
    if (!voidReason.trim()) {
      setError('A void reason is required for the audit trail.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const voided = await repo.voidExpense(snapshot.business.id, voidingExpense.id, voidReason);
      setVoidingExpense(null);
      setVoidReason('');
      setNotice(`Voided expense ${voided.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void expense.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = async () => {
    if (!result || result.total === 0) return;
    setExportingCsv(true);
    setError(null);
    try {
      const allItems: Expense[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const pageRes = await repo.queryExpenses(snapshot.business.id, {
          search,
          categoryId,
          partyId,
          status,
          source: sourceFilter,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          page: currentPage,
          pageSize: 200,
        });
        allItems.push(...pageRes.items);
        totalPages = pageRes.totalPages;
        currentPage += 1;
      } while (currentPage <= totalPages);

      exportRowsToCsv(
        `expenses-${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}.csv`,
        [
          'Expense #',
          'Source',
          'Date',
          'Category',
          'Vendor / Payee',
          'Description',
          'Notes',
          'Method',
          'Reference',
          'Currency',
          'Subtotal',
          'Tax',
          'Total',
          'Status',
        ],
        allItems.map((exp) => [
          exp.documentNumber,
          (exp.source ?? 'general') === 'daily_register' ? 'Daily Register' : 'General',
          exp.expenseDate,
          categoryMap.get(exp.categoryId)?.name ?? exp.categoryId,
          exp.partyId ? partyMap.get(exp.partyId)?.displayName ?? exp.partyId : exp.payeeName ?? '',
          exp.description,
          exp.notes ?? '',
          exp.paymentMethod,
          exp.referenceNo ?? '',
          exp.transactionCurrency,
          exp.subtotal,
          exp.taxAmount,
          exp.totalAmount,
          exp.status,
        ]),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export expenses CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Expenses</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            General operating expenses and the spreadsheet-style Daily Expenses Register sharing one unified, audited ledger.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {activeTab === 'general' ? (
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!result || result.total === 0 || exportingCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {exportingCsv ? 'Exporting...' : 'Export CSV'}
            </button>
          ) : null}
          <button
            type="button"
            disabled={!expensesEnabled}
            onClick={() => setCategoryModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            New Category
          </button>
          {activeTab === 'general' ? (
            <button
              type="button"
              disabled={!expensesEnabled}
              onClick={() => setRecordOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Record Expense
            </button>
          ) : null}
        </div>
      </div>

      {/* Tab Switcher */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('general')}
          className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
            activeTab === 'general'
              ? 'bg-slate-900 dark:bg-blue-600 text-white'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          General Expenses
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('daily')}
          className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
            activeTab === 'daily'
              ? 'bg-slate-900 dark:bg-blue-600 text-white'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          Daily Expenses
        </button>
      </div>

      {!expensesEnabled ? (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-100">
          <Lock className="h-4 w-4 shrink-0" />
          <span>
            The <strong>General Expenses</strong> module is currently disabled in Business Settings. Historical expenses remain visible, while new entries and voids are blocked.
          </span>
        </div>
      ) : null}

      {activeTab === 'daily' ? (
        <DailyExpensesRegister
          repo={repo}
          snapshot={snapshot}
          categories={categories}
          expensesEnabled={expensesEnabled}
          onChanged={async () => {
            await Promise.all([loadData(), onRefreshSnapshot()]);
          }}
        />
      ) : (
        <>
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

          {/* Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Recorded Page Total ({snapshot.business.defaultCurrency})
          </div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {formatCurrency(recordedTotals.baseTotal, snapshot.business.defaultCurrency, {
              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
              roundingMode: snapshot.settings.roundingMode,
            })}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">By Transaction Currency</div>
          <div className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200 tabular-nums-mono space-y-0.5">
            {Object.keys(recordedTotals.byCurrency).length === 0
              ? '—'
              : Object.entries(recordedTotals.byCurrency).map(([cur, amt]) => (
                  <div key={cur}>{formatCurrency(amt, cur, { roundingMode: snapshot.settings.roundingMode })}</div>
                ))}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Active Categories</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {categories.length}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
        <div className="relative lg:col-span-2">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search expense #, description, payee, ref #..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
          />
        </div>
        <select
          aria-label="Filter by source"
          value={sourceFilter}
          onChange={(e) => {
            setSourceFilter(e.target.value as ExpenseSource | 'all');
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="all">All Sources</option>
          <option value="general">General Only</option>
          <option value="daily_register">Daily Register Only</option>
        </select>
        <select
          aria-label="Filter by category"
          value={categoryId}
          onChange={(e) => {
            setCategoryId(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="all">All Categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by vendor or payee"
          value={partyId}
          onChange={(e) => {
            setPartyId(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="all">All Vendors / Payees</option>
          {parties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as ExpenseStatus | 'all');
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="all">All Statuses</option>
          <option value="recorded">Recorded</option>
          <option value="voided">Voided</option>
        </select>
        <div className="grid grid-cols-2 gap-1.5">
          <input
            type="date"
            aria-label="Date from"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1.5 text-xs"
          />
          <input
            type="date"
            aria-label="Date to"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1.5 text-xs"
          />
        </div>
      </div>

      {/* Expenses Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading expenses...</div>
        ) : !result || result.items.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No expenses found</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Record operating expenses such as utilities, rent, freight, or bank charges.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-3 px-4">Expense #</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Category &amp; Payee</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {result.items.map((exp) => {
                  const catName = categoryMap.get(exp.categoryId)?.name ?? 'Category';
                  const payeeName = exp.partyId ? partyMap.get(exp.partyId)?.displayName : exp.payeeName ?? null;
                  const isDaily = (exp.source ?? 'general') === 'daily_register';
                  return (
                    <tr key={exp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                            {exp.documentNumber}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                              isDaily
                                ? 'border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {isDaily ? 'Daily Register' : 'General'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 capitalize">
                          {exp.paymentMethod.replace('_', ' ')}
                          {exp.referenceNo ? ` · ${exp.referenceNo}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap tabular-nums-mono text-slate-600 dark:text-slate-300">
                        {exp.expenseDate}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{catName}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {payeeName || 'No vendor linked'}
                        </div>
                      </td>
                      <td className="py-3 px-4 max-w-xs">
                        <div className="text-slate-800 dark:text-slate-200">{exp.description}</div>
                        {exp.notes ? (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{exp.notes}</div>
                        ) : null}
                        {exp.receiptFileName ? (
                          <div className="inline-flex items-center gap-1 text-[11px] text-slate-500 mt-0.5">
                            <Paperclip className="h-3 w-3" />
                            <span>{exp.receiptFileName}</span>
                          </div>
                        ) : null}
                        {exp.status === 'voided' && exp.voidReason ? (
                          <div className="text-[11px] text-red-600 dark:text-red-400 mt-0.5">
                            Void reason: {exp.voidReason}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                            exp.status === 'recorded'
                              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                              : 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                          }`}
                        >
                          {exp.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {formatCurrency(exp.totalAmount, exp.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </div>
                        {exp.transactionCurrency !== exp.baseCurrency ? (
                          <div className="text-[11px] text-slate-400">
                            {formatCurrency(exp.baseTotalAmount, exp.baseCurrency, {
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {exp.status === 'recorded' && expensesEnabled ? (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidingExpense(exp);
                              setVoidReason('');
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2 py-1 text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50"
                          >
                            <Ban className="h-3 w-3" />
                            Void
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">Locked</span>
                        )}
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
        </>
      )}

      {/* Record Expense Modal */}
      {recordOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleRecordExpense}
            className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl my-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Record General Expense</h2>
              <button type="button" aria-label="Close modal" onClick={() => setRecordOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Category *</span>
                <select
                  required
                  value={expCategoryId}
                  onChange={(e) => setExpCategoryId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="">Select category...</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Vendor / Payee (Optional)</span>
                <select
                  value={expPartyId}
                  onChange={(e) => setExpPartyId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="">None / Direct Expense</option>
                  {parties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Expense Date *</span>
                <input
                  type="date"
                  required
                  value={expDate}
                  onChange={(e) => setExpDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Payment Method</span>
                <select
                  value={expMethod}
                  onChange={(e) => setExpMethod(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {PAYMENT_METHODS.map((pm) => (
                    <option key={pm.value} value={pm.value}>
                      {pm.label}
                    </option>
                  ))}
                </select>
              </label>

              <CashAccountSelect
                repo={repo}
                snapshot={snapshot}
                currency={expCurrency}
                value={expCashAccountId}
                onChange={setExpCashAccountId}
              />

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Currency</span>
                <select
                  value={expCurrency}
                  onChange={(e) => {
                    setExpCurrency(e.target.value);
                    if (e.target.value === snapshot.business.defaultCurrency) {
                      setExpRate('1');
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </select>
              </label>

              {expCurrency !== snapshot.business.defaultCurrency ? (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Exchange Rate (1 {expCurrency} = ? {snapshot.business.defaultCurrency})
                  </span>
                  <input
                    type="number"
                    step="0.000001"
                    min="0.000001"
                    required
                    value={expRate}
                    onChange={(e) => setExpRate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                  />
                </label>
              ) : (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Reference #</span>
                  <input
                    type="text"
                    value={expRef}
                    onChange={(e) => setExpRef(e.target.value)}
                    placeholder="Receipt / transaction ref"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  />
                </label>
              )}

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Subtotal ({expCurrency}) *</span>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  required
                  value={expSubtotal}
                  onChange={(e) => setExpSubtotal(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Tax Rate</span>
                  <select
                    value={expTaxRateId}
                    onChange={(e) => handleSelectTaxRate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-2"
                  >
                    <option value="">None</option>
                    {snapshot.taxRates
                      .filter((t) => t.isActive)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.code} ({Number(t.ratePercent)}%)
                        </option>
                      ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Tax Amount</span>
                  <input
                    type="number"
                    step="0.0001"
                    min="0"
                    value={expTaxAmount}
                    onChange={(e) => setExpTaxAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 tabular-nums-mono"
                  />
                </label>
              </div>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Description *</span>
              <textarea
                rows={2}
                required
                value={expDescription}
                onChange={(e) => setExpDescription(e.target.value)}
                placeholder="Describe the operating expense..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Receipt Attachment (Optional)</span>
              <input
                type="file"
                accept="image/*,.pdf"
                onChange={(e) => setExpFile(e.target.files?.[0] ?? null)}
                className="block w-full text-xs text-slate-500 file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 dark:file:bg-slate-800 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700 dark:file:text-slate-200"
              />
            </label>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 px-4 py-2.5 flex items-center justify-between text-xs">
              <span className="text-slate-600 dark:text-slate-400">Total Recorded Amount</span>
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                {formatCurrency(previewTotal, expCurrency, {
                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                  roundingMode: snapshot.settings.roundingMode,
                })}
              </span>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRecordOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
              >
                {busy ? 'Recording...' : 'Record Expense'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* New Category Modal */}
      {categoryModalOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateCategory}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">New Expense Category</h3>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Category Name *</span>
              <input
                type="text"
                required
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="e.g., Freight & Logistics"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Description</span>
              <input
                type="text"
                value={newCatDesc}
                onChange={(e) => setNewCatDesc(e.target.value)}
                placeholder="Optional description"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCategoryModalOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              >
                Create Category
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Void Expense Modal */}
      {voidingExpense ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmVoid}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Void Expense {voidingExpense.documentNumber}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Completed expenses are never deleted so financial audit history remains intact. Enter a void reason.
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Void Reason *</span>
              <textarea
                rows={3}
                required
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="e.g., Duplicate entry or vendor reversed charge"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVoidingExpense(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Keep Expense
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                Confirm Void
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
};
