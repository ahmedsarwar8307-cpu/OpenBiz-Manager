import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import {
  Ban,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  Plus,
  Printer,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import { formatCurrency, getEffectiveDecimalPlaces, roundToStorageString } from '../lib/currency';
import type {
  BusinessWorkspaceSnapshot,
  DailyExpenseRegister,
  Expense,
  ExpenseCategory,
  ExpenseQueryParams,
  PaymentMethod,
} from '../types/openbiz';

interface DailyExpensesRegisterProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  categories: ExpenseCategory[];
  expensesEnabled: boolean;
  onChanged: () => Promise<void>;
}

interface DraftRow {
  rowKey: string;
  expenseDate: string;
  description: string;
  categoryId: string;
  payeeName: string;
  amount: string;
  paymentMethod: PaymentMethod;
  referenceNo: string;
  notes: string;
}

const PAYMENT_METHODS: Array<{ value: PaymentMethod; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'online', label: 'Online' },
  { value: 'other', label: 'Other' },
];

const EXPENSE_FETCH_PAGE_SIZE = 200;
const REGISTER_ID_CHUNK_SIZE = 50;
const SAVED_PAGE_SIZE = 25;

export function toLocalIsoDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftLocalIsoDate(isoDate: string, deltaDays: number): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return toLocalIsoDate();
  const dt = new Date(parts[0], parts[1] - 1, parts[2] + deltaDays);
  return toLocalIsoDate(dt);
}

function makeKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function makeBlankRow(dateIso: string, defaultCategoryId = ''): DraftRow {
  return {
    rowKey: makeKey(),
    expenseDate: dateIso,
    description: '',
    categoryId: defaultCategoryId,
    payeeName: '',
    amount: '',
    paymentMethod: 'cash',
    referenceNo: '',
    notes: '',
  };
}

function isRowBlank(row: DraftRow): boolean {
  return (
    !row.description.trim() &&
    !row.payeeName.trim() &&
    !row.amount.trim() &&
    !row.referenceNo.trim() &&
    !row.notes.trim()
  );
}

function matchPaymentMethod(raw: string): PaymentMethod {
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const exact = PAYMENT_METHODS.find(
    (m) => m.value === normalized || m.label.toLowerCase().replace(/[\s-]+/g, '_') === normalized,
  );
  if (exact) return exact.value;
  if (normalized === 'bank' || normalized === 'transfer') return 'bank_transfer';
  if (normalized === 'check') return 'cheque';
  if (normalized === 'wallet') return 'online';
  return 'cash';
}

function cleanNumericString(raw: string): string {
  return raw.trim().replace(/,/g, '');
}

function validateDraftRow(
  row: DraftRow,
  categories: ExpenseCategory[],
  baseDecimals: number,
  roundingMode: BusinessWorkspaceSnapshot['settings']['roundingMode'],
): Record<string, string> {
  const errs: Record<string, string> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.expenseDate.trim())) {
    errs.expenseDate = 'Valid YYYY-MM-DD required';
  }
  if (!row.description.trim()) {
    errs.description = 'Required';
  }
  if (!row.categoryId || !categories.some((c) => c.id === row.categoryId && c.isActive)) {
    errs.categoryId = 'Select category';
  }
  const rawAmt = cleanNumericString(row.amount);
  if (!rawAmt) {
    errs.amount = 'Required';
  } else {
    try {
      const dec = new Decimal(rawAmt);
      if (!dec.isFinite() || dec.lte(0)) {
        errs.amount = 'Must be > 0';
      } else {
        const rounded = roundToStorageString(dec, baseDecimals, roundingMode);
        if (new Decimal(rounded).lte(0)) {
          errs.amount = 'Rounds to 0';
        }
      }
    } catch {
      errs.amount = 'Invalid number';
    }
  }
  return errs;
}

export const DailyExpensesRegister: React.FC<DailyExpensesRegisterProps> = ({
  repo,
  snapshot,
  categories,
  expensesEnabled,
  onChanged,
}) => {
  const baseCurrency = snapshot.business.defaultCurrency;
  const currencyOpts = useMemo(
    () => ({
      decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
      roundingMode: snapshot.settings.roundingMode,
    }),
    [snapshot.settings.decimalPlacesOverride, snapshot.settings.roundingMode],
  );
  const baseDecimals = getEffectiveDecimalPlaces(baseCurrency, snapshot.settings.decimalPlacesOverride);
  const defaultCatId = categories[0]?.id ?? '';

  const [selectedDate, setSelectedDate] = useState<string>(() => toLocalIsoDate());
  const [registerNotes, setRegisterNotes] = useState('');
  const [draftRows, setDraftRows] = useState<DraftRow[]>(() => [makeBlankRow(toLocalIsoDate(), defaultCatId)]);
  const [rowErrors, setRowErrors] = useState<Record<string, Record<string, string>>>({});
  const [clientRequestId, setClientRequestId] = useState<string>(() => makeKey());

  const [savedRegisters, setSavedRegisters] = useState<DailyExpenseRegister[]>([]);
  const [allRegistersHistory, setAllRegistersHistory] = useState<DailyExpenseRegister[]>([]);
  const [savedExpenses, setSavedExpenses] = useState<Expense[]>([]);
  const [savedSearch, setSavedSearch] = useState('');
  const [savedPage, setSavedPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [voidingExpense, setVoidingExpense] = useState<Expense | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);

  const inputRefs = useRef<Map<string, HTMLInputElement | HTMLSelectElement>>(new Map());
  const setCellRef = (rowIndex: number, colIndex: number) => (el: HTMLInputElement | HTMLSelectElement | null) => {
    const key = `${rowIndex}:${colIndex}`;
    if (el) inputRefs.current.set(key, el);
    else inputRefs.current.delete(key);
  };

  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const loadRegisterForDate = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fetchAllPages = async (
        baseParams: Omit<ExpenseQueryParams, 'page' | 'pageSize'>,
      ): Promise<Expense[]> => {
        const collected: Expense[] = [];
        for (let page = 1; ; page += 1) {
          const res = await repo.queryExpenses(snapshot.business.id, {
            ...baseParams,
            page,
            pageSize: EXPENSE_FETCH_PAGE_SIZE,
          });
          collected.push(...res.items);
          if (page >= res.totalPages) break;
        }
        return collected;
      };

      const [dateRegs, allRegs] = await Promise.all([
        repo.listDailyExpenseRegisters(snapshot.business.id, selectedDate),
        repo.listDailyExpenseRegisters(snapshot.business.id),
      ]);

      const regIds = dateRegs.map((r) => r.id);
      const idChunks: string[][] = [];
      for (let i = 0; i < regIds.length; i += REGISTER_ID_CHUNK_SIZE) {
        idChunks.push(regIds.slice(i, i + REGISTER_ID_CHUNK_SIZE));
      }

      const [byDate, ...byRegisterChunks] = await Promise.all([
        fetchAllPages({
          source: 'daily_register',
          dateFrom: selectedDate,
          dateTo: selectedDate,
        }),
        ...idChunks.map((chunk) =>
          fetchAllPages({
            source: 'daily_register',
            dailyRegisterIds: chunk,
          }),
        ),
      ]);

      const dedup = new Map<string, Expense>();
      for (const exp of byDate) dedup.set(exp.id, exp);
      for (const chunkItems of byRegisterChunks) {
        for (const exp of chunkItems) dedup.set(exp.id, exp);
      }

      const merged = Array.from(dedup.values()).sort(
        (a, b) =>
          b.expenseDate.localeCompare(a.expenseDate) ||
          b.createdAt.localeCompare(a.createdAt) ||
          a.documentNumber.localeCompare(b.documentNumber),
      );

      setSavedExpenses(merged);
      setSavedRegisters(dateRegs);
      setAllRegistersHistory(allRegs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load daily expense register.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, selectedDate]);

  useEffect(() => {
    loadRegisterForDate();
  }, [loadRegisterForDate]);

  // Keep draft rows' default date synced when user switches date and all rows are still blank
  useEffect(() => {
    setDraftRows((prev) => {
      if (prev.every(isRowBlank)) {
        return prev.map((r) => ({
          ...r,
          expenseDate: selectedDate,
          categoryId: r.categoryId || defaultCatId,
        }));
      }
      return prev;
    });
  }, [selectedDate, defaultCatId]);

  const recentDates = useMemo(() => {
    const seen = new Map<string, number>();
    for (const r of allRegistersHistory) {
      seen.set(r.registerDate, (seen.get(r.registerDate) ?? 0) + r.entryCount);
    }
    return Array.from(seen.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 12);
  }, [allRegistersHistory]);

  useEffect(() => {
    setSavedPage(1);
  }, [selectedDate, savedSearch]);

  const filteredSavedExpenses = useMemo(() => {
    const q = savedSearch.trim().toLowerCase();
    if (!q) return savedExpenses;
    return savedExpenses.filter((e) => {
      const catName = categoryMap.get(e.categoryId)?.name ?? '';
      return (
        e.documentNumber.toLowerCase().includes(q) ||
        e.expenseDate.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        (e.payeeName?.toLowerCase().includes(q) ?? false) ||
        (e.referenceNo?.toLowerCase().includes(q) ?? false) ||
        (e.notes?.toLowerCase().includes(q) ?? false) ||
        catName.toLowerCase().includes(q)
      );
    });
  }, [savedExpenses, savedSearch, categoryMap]);

  const savedTotalPages = Math.max(1, Math.ceil(filteredSavedExpenses.length / SAVED_PAGE_SIZE));
  const safeSavedPage = Math.min(savedPage, savedTotalPages);
  const paginatedSavedExpenses = useMemo(() => {
    const start = (safeSavedPage - 1) * SAVED_PAGE_SIZE;
    return filteredSavedExpenses.slice(start, start + SAVED_PAGE_SIZE);
  }, [filteredSavedExpenses, safeSavedPage]);

  const hasMixedRowDates = useMemo(
    () => savedExpenses.some((e) => e.expenseDate !== selectedDate),
    [savedExpenses, selectedDate],
  );

  const draftSummary = useMemo(() => {
    let total = new Decimal(0);
    let count = 0;
    for (const r of draftRows) {
      if (isRowBlank(r)) continue;
      count += 1;
      try {
        const dec = new Decimal(cleanNumericString(r.amount));
        if (dec.isFinite() && dec.gt(0)) {
          total = total.plus(roundToStorageString(dec, baseDecimals, snapshot.settings.roundingMode));
        }
      } catch {
        // ignore invalid numeric while typing
      }
    }
    return {
      count,
      total: roundToStorageString(total, baseDecimals, snapshot.settings.roundingMode),
    };
  }, [draftRows, baseDecimals, snapshot.settings.roundingMode]);

  const savedSummary = useMemo(() => {
    let recordedTotal = new Decimal(0);
    let recordedCount = 0;
    let voidedCount = 0;
    for (const e of savedExpenses) {
      if (e.status === 'recorded') {
        recordedCount += 1;
        recordedTotal = recordedTotal.plus(e.baseTotalAmount || e.totalAmount || 0);
      } else {
        voidedCount += 1;
      }
    }
    return {
      recordedCount,
      voidedCount,
      recordedTotal: roundToStorageString(recordedTotal, baseDecimals, snapshot.settings.roundingMode),
    };
  }, [savedExpenses, baseDecimals, snapshot.settings.roundingMode]);

  const combinedTotal = useMemo(() => {
    return roundToStorageString(
      new Decimal(savedSummary.recordedTotal).plus(draftSummary.total),
      baseDecimals,
      snapshot.settings.roundingMode,
    );
  }, [savedSummary.recordedTotal, draftSummary.total, baseDecimals, snapshot.settings.roundingMode]);

  const updateRow = (rowKey: string, patch: Partial<DraftRow>) => {
    setDraftRows((prev) => prev.map((r) => (r.rowKey === rowKey ? { ...r, ...patch } : r)));
    setRowErrors((prev) => {
      if (!prev[rowKey]) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
  };

  const addRows = (count: number) => {
    setDraftRows((prev) => [
      ...prev,
      ...Array.from({ length: count }, () => makeBlankRow(selectedDate, defaultCatId)),
    ]);
  };

  const removeRow = (rowKey: string) => {
    setDraftRows((prev) => {
      const next = prev.filter((r) => r.rowKey !== rowKey);
      return next.length > 0 ? next : [makeBlankRow(selectedDate, defaultCatId)];
    });
    setRowErrors((prev) => {
      if (!prev[rowKey]) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
  };

  const handleCellKeyDown = (e: React.KeyboardEvent, rowIndex: number, colIndex: number) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const lastCol = 7;
    if (colIndex < lastCol) {
      const nextEl = inputRefs.current.get(`${rowIndex}:${colIndex + 1}`);
      nextEl?.focus();
    } else if (rowIndex < draftRows.length - 1) {
      inputRefs.current.get(`${rowIndex + 1}:1`)?.focus();
    } else {
      addRows(1);
      setTimeout(() => {
        inputRefs.current.get(`${rowIndex + 1}:1`)?.focus();
      }, 20);
    }
  };

  const handleGridPaste = (e: React.ClipboardEvent, startRowIndex: number) => {
    const rawText = e.clipboardData.getData('text/plain');
    if (!rawText || (!rawText.includes('\t') && !rawText.includes('\n'))) return;
    e.preventDefault();

    const lines = rawText
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);

    if (lines.length === 0) return;

    const findCategoryId = (rawCat: string): string => {
      const clean = rawCat.trim().toLowerCase();
      if (!clean) return defaultCatId;
      const match = categories.find((c) => c.name.toLowerCase() === clean);
      return match?.id ?? '';
    };

    const parsedRows: DraftRow[] = lines.map((line) => {
      const cols = line.split('\t').map((c) => c.trim());
      if (cols.length >= 6) {
        // Date | Description | Category | Payee | Amount | Method | [Ref] | [Notes]
        return {
          rowKey: makeKey(),
          expenseDate: /^\d{4}-\d{2}-\d{2}$/.test(cols[0]) ? cols[0] : selectedDate,
          description: cols[1] ?? '',
          categoryId: findCategoryId(cols[2] ?? ''),
          payeeName: cols[3] ?? '',
          amount: cleanNumericString(cols[4] ?? ''),
          paymentMethod: matchPaymentMethod(cols[5] ?? 'cash'),
          referenceNo: cols[6] ?? '',
          notes: cols[7] ?? '',
        };
      }
      if (cols.length === 4) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(cols[0])) {
          // Date | Description | Category | Amount
          return {
            rowKey: makeKey(),
            expenseDate: cols[0],
            description: cols[1] ?? '',
            categoryId: findCategoryId(cols[2] ?? ''),
            payeeName: '',
            amount: cleanNumericString(cols[3] ?? ''),
            paymentMethod: 'cash',
            referenceNo: '',
            notes: '',
          };
        }
        // Description | Category | Payee | Amount
        return {
          rowKey: makeKey(),
          expenseDate: selectedDate,
          description: cols[0] ?? '',
          categoryId: findCategoryId(cols[1] ?? ''),
          payeeName: cols[2] ?? '',
          amount: cleanNumericString(cols[3] ?? ''),
          paymentMethod: 'cash',
          referenceNo: '',
          notes: '',
        };
      }
      // 3-col (or shorter): Description | Category | Amount
      return {
        rowKey: makeKey(),
        expenseDate: selectedDate,
        description: cols[0] ?? '',
        categoryId: findCategoryId(cols[1] ?? ''),
        payeeName: '',
        amount: cleanNumericString(cols[2] ?? ''),
        paymentMethod: 'cash',
        referenceNo: '',
        notes: '',
      };
    });

    setDraftRows((prev) => {
      const next = [...prev];
      const before = next.slice(0, startRowIndex);
      const after = next.slice(startRowIndex + parsedRows.length);
      return [...before, ...parsedRows, ...after];
    });
    setNotice(`Pasted ${parsedRows.length} row${parsedRows.length === 1 ? '' : 's'} into the register. Review categories and amounts before saving.`);
    setError(null);
  };

  const handleSave = async () => {
    if (savingRef.current || !expensesEnabled) return;
    setError(null);
    setNotice(null);

    const nonBlank = draftRows.filter((r) => !isRowBlank(r));
    if (nonBlank.length === 0) {
      setError('Enter at least one daily expense row before saving.');
      return;
    }

    const errs: Record<string, Record<string, string>> = {};
    let hasInvalid = false;
    for (const row of nonBlank) {
      const rErr = validateDraftRow(row, categories, baseDecimals, snapshot.settings.roundingMode);
      if (Object.keys(rErr).length > 0) {
        errs[row.rowKey] = rErr;
        hasInvalid = true;
      }
    }
    if (hasInvalid) {
      setRowErrors(errs);
      setError('Fix the highlighted rows before saving. No entries were saved.');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const res = await repo.saveDailyExpenseRegister(snapshot.business.id, {
        registerDate: selectedDate,
        notes: registerNotes.trim() || null,
        clientRequestId,
        rows: nonBlank.map((r) => ({
          expenseDate: r.expenseDate,
          description: r.description.trim(),
          categoryId: r.categoryId,
          payeeName: r.payeeName.trim() || null,
          amount: cleanNumericString(r.amount),
          paymentMethod: r.paymentMethod,
          referenceNo: r.referenceNo.trim() || null,
          notes: r.notes.trim() || null,
        })),
      });

      // Regenerate request ID ONLY after a successful save so error retries remain idempotent.
      setClientRequestId(makeKey());
      setDraftRows([makeBlankRow(selectedDate, defaultCatId)]);
      setRowErrors({});
      setRegisterNotes('');
      setNotice(
        res.idempotentReplay
          ? `This batch was already saved (${res.expenses.length} entries). Duplicate save prevented.`
          : `Saved ${res.expenses.length} daily expense${res.expenses.length === 1 ? '' : 's'} for ${selectedDate}.`,
      );
      await Promise.all([loadRegisterForDate(), onChanged()]);
    } catch (err) {
      // Preserve unsaved draft rows and clientRequestId so retrying is safe and effortless.
      setError(err instanceof Error ? err.message : 'Failed to save daily expenses. Your rows are preserved so you can retry.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidingExpense) return;
    if (!voidReason.trim()) {
      setError('A void reason is required for the audit log.');
      return;
    }
    setVoidBusy(true);
    setError(null);
    try {
      const voided = await repo.voidExpense(snapshot.business.id, voidingExpense.id, voidReason.trim());
      setVoidingExpense(null);
      setVoidReason('');
      setNotice(`Voided daily expense ${voided.documentNumber}. Totals have been updated.`);
      await Promise.all([loadRegisterForDate(), onChanged()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void expense.');
    } finally {
      setVoidBusy(false);
    }
  };

  const handleExportCsv = () => {
    if (savedExpenses.length === 0) return;
    exportRowsToCsv(
      `daily-expenses-${selectedDate}-${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}.csv`,
      ['Expense #', 'Date', 'Category', 'Payee', 'Description', 'Method', 'Reference', 'Notes', 'Currency', 'Amount', 'Status', 'Void Reason'],
      savedExpenses.map((e) => [
        e.documentNumber,
        e.expenseDate,
        categoryMap.get(e.categoryId)?.name ?? e.categoryId,
        e.payeeName ?? '',
        e.description,
        e.paymentMethod,
        e.referenceNo ?? '',
        e.notes ?? '',
        e.transactionCurrency,
        e.totalAmount,
        e.status,
        e.voidReason ?? '',
      ]),
    );
  };

  return (
    <div className="space-y-5">
      {/* Date Selector & Register History */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Calendar className="h-4 w-4 text-slate-500" />
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">Register Date</span>
            <button
              type="button"
              aria-label="Previous day"
              onClick={() => setSelectedDate((d) => shiftLocalIsoDate(d, -1))}
              className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <input
              type="date"
              aria-label="Daily expense register date"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) setSelectedDate(e.target.value);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium tabular-nums-mono"
            />
            <button
              type="button"
              aria-label="Next day"
              onClick={() => setSelectedDate((d) => shiftLocalIsoDate(d, 1))}
              className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate(toLocalIsoDate())}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Today
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={savedExpenses.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => setPrintOpen(true)}
              disabled={savedExpenses.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Report
            </button>
          </div>
        </div>

        {recentDates.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <span className="text-[11px] font-medium text-slate-500 mr-1">Recent saved dates:</span>
            {recentDates.map(([dateStr, cnt]) => (
              <button
                key={dateStr}
                type="button"
                onClick={() => setSelectedDate(dateStr)}
                className={`rounded-md border px-2 py-0.5 text-[11px] tabular-nums-mono transition-colors ${
                  dateStr === selectedDate
                    ? 'border-slate-900 dark:border-blue-500 bg-slate-900 dark:bg-blue-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {dateStr} ({cnt})
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* Live Totals Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Unsaved Draft Total ({baseCurrency})
          </div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {formatCurrency(draftSummary.total, baseCurrency, currencyOpts)}
          </div>
          <div className="text-[11px] text-slate-500">{draftSummary.count} pending row{draftSummary.count === 1 ? '' : 's'}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Saved for {selectedDate} ({baseCurrency})
          </div>
          <div className="mt-1 text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums-mono">
            {formatCurrency(savedSummary.recordedTotal, baseCurrency, currencyOpts)}
          </div>
          <div className="text-[11px] text-slate-500">
            {savedSummary.recordedCount} recorded{savedSummary.voidedCount > 0 ? ` · ${savedSummary.voidedCount} voided` : ''}
            {hasMixedRowDates ? ' · includes other row dates in register' : ''}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Combined Day Total ({baseCurrency})
          </div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {formatCurrency(combinedTotal, baseCurrency, currencyOpts)}
          </div>
          <div className="text-[11px] text-slate-500">Saved rows post to General Expenses ledger</div>
        </div>
      </div>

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

      {/* Editable Spreadsheet Entry Grid */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Daily Expense Entry Sheet
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Amounts are recorded in <strong>{baseCurrency}</strong>. Use Tab/Enter to move across cells (Enter on last row adds a row), or paste tab-separated rows directly from Excel/Sheets (<code className="font-mono">Description&#92;tCategory&#92;tAmount</code> or full columns).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!expensesEnabled || saving}
              onClick={() => addRows(1)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Row
            </button>
            <button
              type="button"
              disabled={!expensesEnabled || saving}
              onClick={() => addRows(5)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              Add 5 Rows
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left min-w-[980px]">
            <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-2.5 px-2.5 w-8 text-center">#</th>
                <th className="py-2.5 px-2 w-32">Date</th>
                <th className="py-2.5 px-2 min-w-[180px]">Description *</th>
                <th className="py-2.5 px-2 w-40">Category *</th>
                <th className="py-2.5 px-2 w-32">Payee</th>
                <th className="py-2.5 px-2 w-28 text-right">Amount ({baseCurrency}) *</th>
                <th className="py-2.5 px-2 w-32">Payment Method</th>
                <th className="py-2.5 px-2 w-28">Reference</th>
                <th className="py-2.5 px-2 w-36">Notes</th>
                <th className="py-2.5 px-2 w-10 text-center"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {draftRows.map((row, idx) => {
                const errs = rowErrors[row.rowKey] ?? {};
                return (
                  <tr key={row.rowKey} className="align-top">
                    <td className="py-2 px-2 text-center text-[11px] text-slate-400 tabular-nums-mono pt-3">
                      {idx + 1}
                    </td>
                    <td className="py-1.5 px-1.5">
                      <input
                        ref={setCellRef(idx, 0)}
                        type="date"
                        value={row.expenseDate}
                        disabled={!expensesEnabled || saving}
                        onPaste={(e) => handleGridPaste(e, idx)}
                        onKeyDown={(e) => handleCellKeyDown(e, idx, 0)}
                        onChange={(e) => updateRow(row.rowKey, { expenseDate: e.target.value })}
                        aria-label={`Row ${idx + 1} date`}
                        className={`w-full rounded border px-2 py-1.5 text-xs bg-white dark:bg-slate-950 ${
                          errs.expenseDate ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                        }`}
                      />
                      {errs.expenseDate ? <div className="text-[10px] text-red-600 mt-0.5">{errs.expenseDate}</div> : null}
                    </td>
                    <td className="py-1.5 px-1.5">
                      <input
                        ref={setCellRef(idx, 1)}
                        type="text"
                        value={row.description}
                        disabled={!expensesEnabled || saving}
                        onPaste={(e) => handleGridPaste(e, idx)}
                        onKeyDown={(e) => handleCellKeyDown(e, idx, 1)}
                        onChange={(e) => updateRow(row.rowKey, { description: e.target.value })}
                        placeholder="e.g., Office stationery"
                        aria-label={`Row ${idx + 1} description`}
                        className={`w-full rounded border px-2 py-1.5 text-xs bg-white dark:bg-slate-950 ${
                          errs.description ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                        }`}
                      />
                      {errs.description ? <div className="text-[10px] text-red-600 mt-0.5">{errs.description}</div> : null}
                    </td>
                    <td className="py-1.5 px-1.5">
                      <select
                        ref={setCellRef(idx, 2)}
                        value={row.categoryId}
                        disabled={!expensesEnabled || saving}
                        onKeyDown={(e) => handleCellKeyDown(e, idx, 2)}
                        onChange={(e) => updateRow(row.rowKey, { categoryId: e.target.value })}
                        aria-label={`Row ${idx + 1} category`}
                        className={`w-full rounded border px-2 py-1.5 text-xs bg-white dark:bg-slate-950 ${
                          errs.categoryId ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <option value="">Choose...</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      {errs.categoryId ? <div className="text-[10px] text-red-600 mt-0.5">{errs.categoryId}</div> : null}
                    </td>
                    <td className="py-1.5 px-1.5">
                      <input
                        ref={setCellRef(idx, 3)}
                        type="text"
                        value={row.payeeName}
                        disabled={!expensesEnabled || saving}
                        onPaste={(e) => handleGridPaste(e, idx)}
                        onKeyDown={(e) => handleCellKeyDown(e, idx, 3)}
                        onChange={(e) => updateRow(row.rowKey, { payeeName: e.target.value })}
                        placeholder="Optional payee"
                        aria-label={`Row ${idx + 1} payee`}
                        className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs"
                      />
                    </td>
                    <td className="py-1.5 px-1.5">
                      <input
                        ref={setCellRef(idx, 4)}
                        type="text"
                        inputMode="decimal"
                        value={row.amount}
                        disabled={!expensesEnabled || saving}
                        onPaste={(e) => handleGridPaste(e, idx)}
                        onKeyDown={(e) => handleCellKeyDown(e, idx, 4)}
                        onChange={(e) => updateRow(row.rowKey, { amount: e.target.value })}
                        placeholder="0.00"
                        aria-label={`Row ${idx + 1} amount`}
                        className={`w-full rounded border px-2 py-1.5 text-xs text-right tabular-nums-mono bg-white dark:bg-slate-950 ${
                          errs.amount ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                        }`}
                      />
                      {errs.amount ? <div className="text-[10px] text-red-600 mt-0.5 text-right">{errs.amount}</div> : null}
                    </td>
                    <td className="py-1.5 px-1.5">
                      <select
                        ref={setCellRef(idx, 5)}
                        value={row.paymentMethod}
                        disabled={!expensesEnabled || saving}
                        onKeyDown={(e) => handleCellKeyDown(e, idx, 5)}
                        onChange={(e) => updateRow(row.rowKey, { paymentMethod: e.target.value as PaymentMethod })}
                        aria-label={`Row ${idx + 1} payment method`}
                        className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs"
                      >
                        {PAYMENT_METHODS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1.5 px-1.5">
                      <input
                        ref={setCellRef(idx, 6)}
                        type="text"
                        value={row.referenceNo}
                        disabled={!expensesEnabled || saving}
                        onPaste={(e) => handleGridPaste(e, idx)}
                        onKeyDown={(e) => handleCellKeyDown(e, idx, 6)}
                        onChange={(e) => updateRow(row.rowKey, { referenceNo: e.target.value })}
                        placeholder="Ref / slip #"
                        aria-label={`Row ${idx + 1} reference`}
                        className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs"
                      />
                    </td>
                    <td className="py-1.5 px-1.5">
                      <input
                        ref={setCellRef(idx, 7)}
                        type="text"
                        value={row.notes}
                        disabled={!expensesEnabled || saving}
                        onPaste={(e) => handleGridPaste(e, idx)}
                        onKeyDown={(e) => handleCellKeyDown(e, idx, 7)}
                        onChange={(e) => updateRow(row.rowKey, { notes: e.target.value })}
                        placeholder="Optional notes"
                        aria-label={`Row ${idx + 1} notes`}
                        className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs"
                      />
                    </td>
                    <td className="py-1.5 px-1 text-center pt-2.5">
                      <button
                        type="button"
                        aria-label={`Remove row ${idx + 1}`}
                        disabled={saving}
                        onClick={() => removeRow(row.rowKey)}
                        className="text-slate-400 hover:text-red-600 disabled:opacity-30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <input
            type="text"
            value={registerNotes}
            disabled={!expensesEnabled || saving}
            onChange={(e) => setRegisterNotes(e.target.value)}
            placeholder="Optional register batch note (e.g., Petty cash sheet — morning shift)"
            className="flex-1 max-w-md rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
          />
          <div className="flex items-center gap-3">
            <div className="text-xs text-slate-600 dark:text-slate-300 tabular-nums-mono">
              Draft: <strong>{formatCurrency(draftSummary.total, baseCurrency, currencyOpts)}</strong> ({draftSummary.count})
            </div>
            <button
              type="button"
              disabled={!expensesEnabled || saving}
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save Daily Expenses'}
            </button>
          </div>
        </div>
      </div>

      {/* Saved Entries for Selected Date */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Saved Daily Entries — {selectedDate}
            </h3>
            {savedRegisters.length > 0 ? (
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {savedRegisters.length} saved batch{savedRegisters.length === 1 ? '' : 'es'} · Latest saved{' '}
                {new Date(savedRegisters[0].createdAt).toLocaleString()}
                {savedRegisters[0].createdByLabel ? ` by ${savedRegisters[0].createdByLabel}` : ''}
                {savedRegisters[0].notes ? ` · Note: ${savedRegisters[0].notes}` : ''}
              </div>
            ) : null}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={savedSearch}
              onChange={(e) => setSavedSearch(e.target.value)}
              placeholder="Filter saved entries..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading daily register entries...</div>
        ) : filteredSavedExpenses.length === 0 ? (
          <div className="p-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {savedExpenses.length === 0
                ? `No daily expenses saved for ${selectedDate}`
                : 'No saved entries match your search'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {savedExpenses.length === 0
                ? 'Use the entry sheet above to add expenses and save them atomically into the General Expenses ledger.'
                : 'Try clearing the search box to see all saved entries for this date.'}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4">Expense #</th>
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-4">Category</th>
                    <th className="py-2.5 px-4">Payee</th>
                    <th className="py-2.5 px-4">Description &amp; Notes</th>
                    <th className="py-2.5 px-4">Method &amp; Ref</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Amount ({baseCurrency})</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {paginatedSavedExpenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-medium tabular-nums-mono whitespace-nowrap">
                        {exp.documentNumber}
                      </td>
                      <td className="py-2.5 px-4 tabular-nums-mono whitespace-nowrap">
                        <div className="text-slate-700 dark:text-slate-300">{exp.expenseDate}</div>
                        {exp.expenseDate !== selectedDate ? (
                          <div className="text-[10px] font-sans text-amber-700 dark:text-amber-400">
                            In {selectedDate} register
                          </div>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        {categoryMap.get(exp.categoryId)?.name ?? 'Category'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                        {exp.payeeName || '—'}
                      </td>
                      <td className="py-2.5 px-4 max-w-xs">
                        <div className="text-slate-900 dark:text-slate-100">{exp.description}</div>
                        {exp.notes ? <div className="text-[11px] text-slate-500 mt-0.5">{exp.notes}</div> : null}
                        {exp.status === 'voided' && exp.voidReason ? (
                          <div className="text-[11px] text-red-600 dark:text-red-400 mt-0.5">
                            Void reason: {exp.voidReason}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-4 capitalize text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {exp.paymentMethod.replace('_', ' ')}
                        {exp.referenceNo ? <div className="text-[11px] text-slate-400">{exp.referenceNo}</div> : null}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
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
                      <td className="py-2.5 px-4 text-right tabular-nums-mono font-semibold whitespace-nowrap">
                        {formatCurrency(exp.totalAmount, exp.transactionCurrency, currencyOpts)}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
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
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <div className="tabular-nums-mono">
                Showing {(safeSavedPage - 1) * SAVED_PAGE_SIZE + 1}–
                {Math.min(safeSavedPage * SAVED_PAGE_SIZE, filteredSavedExpenses.length)} of{' '}
                {filteredSavedExpenses.length} entr{filteredSavedExpenses.length === 1 ? 'y' : 'ies'}
                {savedSearch.trim() ? ` (filtered from ${savedExpenses.length})` : ''}
              </div>
              {savedTotalPages > 1 ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safeSavedPage <= 1}
                    onClick={() => setSavedPage((p) => Math.max(1, p - 1))}
                    className="rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span className="tabular-nums-mono">
                    Page {safeSavedPage} of {savedTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeSavedPage >= savedTotalPages}
                    onClick={() => setSavedPage((p) => Math.min(savedTotalPages, p + 1))}
                    className="rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              ) : null}
            </div>
          </>
        )}
      </div>

      {/* Void Expense Modal */}
      {voidingExpense ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmVoid}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Void Daily Expense {voidingExpense.documentNumber}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Saved expenses are never deleted so financial audit history remains intact. Enter a void reason.
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Void Reason *</span>
              <textarea
                rows={3}
                required
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="e.g., Duplicate petty cash entry"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={voidBusy}
                onClick={() => setVoidingExpense(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={voidBusy}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                {voidBusy ? 'Voiding...' : 'Confirm Void'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Printable Report Modal */}
      {printOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-start justify-center p-4 overflow-y-auto print:bg-white print:p-0">
          <div className="w-full max-w-4xl rounded-xl border border-slate-200 bg-white text-slate-900 p-6 space-y-4 shadow-2xl my-6 print:border-0 print:shadow-none print:my-0">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h2 className="text-lg font-bold">{snapshot.business.name}</h2>
                <div className="text-xs text-slate-600">
                  Daily Expenses Register Report · Date: <strong>{selectedDate}</strong> · Currency: <strong>{baseCurrency}</strong>
                </div>
              </div>
              <div className="flex items-center gap-2 print:hidden">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print
                </button>
                <button
                  type="button"
                  aria-label="Close print preview"
                  onClick={() => setPrintOpen(false)}
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b-2 border-slate-300 text-[11px] font-semibold text-slate-600">
                  <th className="py-2 pr-2">#</th>
                  <th className="py-2 px-2">Date</th>
                  <th className="py-2 px-2">Category</th>
                  <th className="py-2 px-2">Payee</th>
                  <th className="py-2 px-2">Description</th>
                  <th className="py-2 px-2">Method</th>
                  <th className="py-2 px-2">Status</th>
                  <th className="py-2 pl-2 text-right">Amount ({baseCurrency})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {savedExpenses.map((e) => (
                  <tr key={e.id} className={e.status === 'voided' ? 'opacity-50 line-through' : ''}>
                    <td className="py-2 pr-2 tabular-nums-mono whitespace-nowrap">{e.documentNumber}</td>
                    <td className="py-2 px-2 tabular-nums-mono whitespace-nowrap">{e.expenseDate}</td>
                    <td className="py-2 px-2 whitespace-nowrap">{categoryMap.get(e.categoryId)?.name ?? 'Category'}</td>
                    <td className="py-2 px-2">{e.payeeName || '—'}</td>
                    <td className="py-2 px-2">
                      {e.description}
                      {e.notes ? <div className="text-[10px] text-slate-500">{e.notes}</div> : null}
                    </td>
                    <td className="py-2 px-2 capitalize whitespace-nowrap">{e.paymentMethod.replace('_', ' ')}</td>
                    <td className="py-2 px-2 capitalize whitespace-nowrap">{e.status}</td>
                    <td className="py-2 pl-2 text-right tabular-nums-mono whitespace-nowrap">
                      {formatCurrency(e.totalAmount, e.transactionCurrency, currencyOpts)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-800 font-semibold">
                  <td colSpan={7} className="py-2.5 text-right">
                    Total Recorded ({savedSummary.recordedCount} entries, excluding voided):
                  </td>
                  <td className="py-2.5 pl-2 text-right tabular-nums-mono">
                    {formatCurrency(savedSummary.recordedTotal, baseCurrency, currencyOpts)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
};
