import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import { ArrowLeftRight, Landmark, Plus, RefreshCw, Wallet, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { CURRENCIES, formatCurrency } from '../lib/currency';
import { calculateCashAccountBalance, resolveIdempotencyKey, type CashAccountMovement, type PendingIdempotencyKey } from '../lib/returnsAndCashBank';
import type {
  BusinessWorkspaceSnapshot,
  CashBankAccount,
  CashBankAccountInput,
  CashBankMovement,
  CashBankMovementInput,
  CashBankMovementType,
  CashBankTransferInput,
} from '../types/openbiz';

interface CashBankViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
}

type EntryMode = 'account' | 'movement' | 'transfer' | null;

const MANUAL_MOVEMENT_TYPES: Array<{ value: CashBankMovementInput['movementType']; label: string }> = [
  { value: 'customer_receipt', label: 'Money received' },
  { value: 'customer_refund', label: 'Customer refund' },
  { value: 'vendor_payment', label: 'Vendor payment' },
  { value: 'vendor_refund', label: 'Money received from vendor' },
  { value: 'expense', label: 'Operating expense' },
  { value: 'deposit', label: 'Deposit' },
  { value: 'withdrawal', label: 'Withdrawal' },
  { value: 'adjustment', label: 'Positive adjustment' },
];

const TYPE_LABELS: Record<CashBankMovementType, string> = {
  customer_receipt: 'Money received',
  customer_refund: 'Customer refund',
  vendor_payment: 'Vendor payment',
  vendor_refund: 'Vendor refund received',
  expense: 'Expense',
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  adjustment: 'Positive adjustment',
  transfer_in: 'Transfer received',
  transfer_out: 'Transfer sent',
};

function requestId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `cb-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function accountMovement(movement: CashBankMovement): CashAccountMovement {
  return {
    id: movement.id,
    accountId: movement.accountId,
    currency: movement.currency,
    type: movement.movementType,
    amount: movement.amount,
    status: movement.status,
    transferId: movement.transferGroupId,
  };
}

export const CashBankView: React.FC<CashBankViewProps> = ({ repo, snapshot }) => {
  const businessId = snapshot.business.id;
  const canWrite = ['owner', 'admin', 'manager', 'accountant'].includes(snapshot.currentRole ?? 'owner');
  const [accounts, setAccounts] = useState<CashBankAccount[]>([]);
  const [movements, setMovements] = useState<CashBankMovement[]>([]);
  const [visibleMovements, setVisibleMovements] = useState<CashBankMovement[]>([]);
  const [selectedAccount, setSelectedAccount] = useState('all');
  const [entryMode, setEntryMode] = useState<EntryMode>(null);
  const [voiding, setVoiding] = useState<CashBankMovement | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [accountForm, setAccountForm] = useState<CashBankAccountInput>({
    name: '', accountType: 'cash', currency: snapshot.business.defaultCurrency,
    openingBalance: '0', bankName: '', accountNumberMasked: '',
  });
  const [movementForm, setMovementForm] = useState<CashBankMovementInput>({
    accountId: '', movementType: 'deposit', movementDate: new Date().toISOString().slice(0, 10),
    amount: '', description: '', referenceNo: '',
  });
  const [transferForm, setTransferForm] = useState<CashBankTransferInput>({
    fromAccountId: '', toAccountId: '', transferDate: new Date().toISOString().slice(0, 10),
    amount: '', description: 'Transfer between own accounts', referenceNo: '',
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pendingMovementRequest = useRef<PendingIdempotencyKey | null>(null);
  const pendingTransferRequest = useRef<PendingIdempotencyKey | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [accountRows, latest] = await Promise.all([
        repo.listCashBankAccounts(businessId),
        repo.queryCashBankMovements(businessId, { accountId: selectedAccount, page: 1, pageSize: 50 }),
      ]);
      const allRows: CashBankMovement[] = [];
      const first = await repo.queryCashBankMovements(businessId, { page: 1, pageSize: 1000 });
      allRows.push(...first.items);
      for (let page = 2; page <= first.totalPages; page += 1) {
        const next = await repo.queryCashBankMovements(businessId, { page, pageSize: 1000 });
        allRows.push(...next.items);
      }
      setAccounts(accountRows);
      setMovements(allRows);
      setVisibleMovements(latest.items);
      if (accountRows.length) {
        setMovementForm((prev) => prev.accountId ? prev : ({ ...prev, accountId: accountRows[0].id }));
      }
      if (accountRows.length > 1) {
        setTransferForm((prev) => prev.fromAccountId ? prev : ({ ...prev, fromAccountId: accountRows[0].id, toAccountId: accountRows[1].id }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Cash & Bank records.');
    } finally {
      setLoading(false);
    }
  }, [repo, businessId, selectedAccount]);

  useEffect(() => { void load(); }, [load]);

  const balances = useMemo(() => {
    const mapped = new Map<string, string>();
    for (const account of accounts) {
      const accountRows = movements.filter((row) => row.accountId === account.id);
      mapped.set(account.id, calculateCashAccountBalance({
        accountId: account.id,
        currency: account.currency,
        openingBalance: account.openingBalance,
        movements: accountRows.map(accountMovement),
      }));
    }
    return mapped;
  }, [accounts, movements]);

  const totalsByCurrency = useMemo(() => {
    const totals = new Map<string, Decimal>();
    for (const account of accounts) {
      const balance = new Decimal(balances.get(account.id) ?? '0');
      totals.set(account.currency, (totals.get(account.currency) ?? new Decimal(0)).plus(balance));
    }
    return [...totals.entries()];
  }, [accounts, balances]);

  const submitAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      await repo.createCashBankAccount(businessId, accountForm);
      setEntryMode(null);
      setAccountForm({ name: '', accountType: 'cash', currency: snapshot.business.defaultCurrency, openingBalance: '0', bankName: '', accountNumberMasked: '' });
      setNotice('Account created.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally { setBusy(false); }
  };

  const submitMovement = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      const payload = { ...movementForm };
      const pending = resolveIdempotencyKey(payload, pendingMovementRequest.current, requestId);
      pendingMovementRequest.current = pending;
      await repo.recordCashBankMovement(businessId, { ...payload, clientRequestId: pending.key });
      pendingMovementRequest.current = null;
      setEntryMode(null);
      setMovementForm((prev) => ({ ...prev, amount: '', description: '', referenceNo: '' }));
      setNotice('Movement recorded.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record movement.');
    } finally { setBusy(false); }
  };

  const submitTransfer = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      const payload = { ...transferForm };
      const pending = resolveIdempotencyKey(payload, pendingTransferRequest.current, requestId);
      pendingTransferRequest.current = pending;
      await repo.transferCashBank(businessId, { ...payload, clientRequestId: pending.key });
      pendingTransferRequest.current = null;
      setEntryMode(null);
      setTransferForm((prev) => ({ ...prev, amount: '', referenceNo: '' }));
      setNotice('Transfer recorded as two linked movements.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to transfer funds.');
    } finally { setBusy(false); }
  };

  const submitVoid = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!voiding) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await repo.voidCashBankMovement(businessId, voiding.id, voidReason);
      setVoiding(null); setVoidReason('');
      setNotice(voiding.transferGroupId ? 'Both sides of the transfer were voided.' : 'Movement voided.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to void movement.');
    } finally { setBusy(false); }
  };

  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name ?? 'Unknown account';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Cash & Bank</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Separate account balances, deposits, withdrawals and internal transfers.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium"><RefreshCw size={14}/> Refresh</button>
          {canWrite ? <>
            <button type="button" onClick={() => setEntryMode('account')} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium"><Plus size={14}/> New account</button>
            <button type="button" onClick={() => setEntryMode('movement')} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white dark:bg-blue-600"><Plus size={14}/> Record movement</button>
            <button type="button" onClick={() => setEntryMode('transfer')} disabled={accounts.length < 2} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium disabled:opacity-40"><ArrowLeftRight size={14}/> Transfer</button>
          </> : null}
        </div>
      </div>

      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        This is a separate cashbook. Existing customer payments, vendor payments, refunds and expenses are not automatically imported or mirrored yet. Do not enter the same transaction here and in another module until the account-linking integration is enabled.
      </div>

      {error ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{error}</div> : null}
      {notice ? <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">{notice}</div> : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {accounts.map((account) => (
          <div key={account.id} className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">{account.accountType === 'cash' ? <Wallet size={17}/> : <Landmark size={17}/>}</div>
              <span className="text-[10px] uppercase tracking-wide text-slate-500">{account.accountType.replace('_', ' ')}</span>
            </div>
            <div className="mt-3 text-sm font-semibold text-slate-900 dark:text-slate-100">{account.name}</div>
            <div className="mt-1 text-[11px] text-slate-500">{account.bankName || account.accountNumberMasked || 'Cash account'} · {account.currency}</div>
            <div className="mt-3 text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{formatCurrency(balances.get(account.id) ?? account.openingBalance, account.currency)}</div>
            <div className="mt-1 text-[10px] text-slate-500">Opening: {formatCurrency(account.openingBalance, account.currency)}</div>
          </div>
        ))}
        {!loading && accounts.length === 0 ? <div className="rounded-xl border border-dashed border-slate-300 p-6 text-xs text-slate-500 dark:border-slate-700">No accounts yet. Create a cash or bank account to begin.</div> : null}
      </div>

      {totalsByCurrency.length > 0 ? <div className="flex flex-wrap gap-2 text-xs">{totalsByCurrency.map(([currency, amount]) => <div key={currency} className="rounded-lg bg-slate-100 px-3 py-2 dark:bg-slate-800"><span className="text-slate-500">{currency} total</span> <strong className="ml-2 tabular-nums">{formatCurrency(amount, currency)}</strong></div>)}</div> : null}

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4 dark:border-slate-800">
          <div><h2 className="text-sm font-semibold">Account movements</h2><p className="mt-1 text-[11px] text-slate-500">{visibleMovements.length} latest records</p></div>
          <select value={selectedAccount} onChange={(event) => setSelectedAccount(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950">
            <option value="all">All accounts</option>
            {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
          </select>
        </div>
        {loading ? <div className="p-8 text-center text-xs text-slate-500">Loading cashbook...</div> : visibleMovements.length === 0 ? <div className="p-8 text-center text-xs text-slate-500">No movements recorded.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500 dark:bg-slate-950"><tr><th className="px-4 py-3">Date / Ref</th><th className="px-4 py-3">Account</th><th className="px-4 py-3">Type / Description</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Action</th></tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visibleMovements.map((movement) => {
                  const incoming = ['customer_receipt','vendor_refund','deposit','transfer_in','adjustment'].includes(movement.movementType);
                  return <tr key={movement.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3"><div>{movement.movementDate}</div><div className="mt-1 text-[10px] text-slate-500">{movement.documentNumber}</div></td>
                    <td className="px-4 py-3">{accountName(movement.accountId)}</td>
                    <td className="px-4 py-3"><div className="font-medium">{TYPE_LABELS[movement.movementType]}</div><div className="mt-1 max-w-sm truncate text-[10px] text-slate-500">{movement.description}{movement.referenceNo ? ` · ${movement.referenceNo}` : ''}</div></td>
                    <td className={`px-4 py-3 text-right font-semibold tabular-nums ${incoming ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-900 dark:text-slate-100'}`}>{incoming ? '+' : '−'}{formatCurrency(movement.amount, movement.currency)}</td>
                    <td className="px-4 py-3"><span className={movement.status === 'posted' ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500'}>{movement.status}</span>{movement.voidReason ? <div className="mt-1 max-w-32 truncate text-[10px] text-slate-500">{movement.voidReason}</div> : null}</td>
                    <td className="px-4 py-3 text-right">{canWrite && movement.status === 'posted' ? <button type="button" onClick={() => { setVoiding(movement); setVoidReason(''); }} className="rounded border border-slate-200 px-2 py-1 text-[10px] text-red-700 dark:border-slate-700 dark:text-red-300">Void</button> : '—'}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {entryMode ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
        <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4 flex items-center justify-between"><h3 className="text-sm font-semibold">{entryMode === 'account' ? 'Create cash / bank account' : entryMode === 'transfer' ? 'Transfer between accounts' : 'Cash / bank entry'}</h3><button type="button" onClick={() => setEntryMode(null)} aria-label="Close"><X size={18}/></button></div>
          {entryMode === 'account' ? <form onSubmit={submitAccount} className="space-y-3">
            <label className="block space-y-1 text-xs">Account name<input required maxLength={120} value={accountForm.name} onChange={(e) => setAccountForm((p) => ({ ...p, name: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label>
            <div className="grid grid-cols-2 gap-3"><label className="block space-y-1 text-xs">Account type<select value={accountForm.accountType} onChange={(e) => setAccountForm((p) => ({ ...p, accountType: e.target.value as CashBankAccountInput['accountType'] }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"><option value="cash">Cash</option><option value="bank">Bank</option><option value="mobile_wallet">Mobile wallet</option><option value="other">Other</option></select></label><label className="block space-y-1 text-xs">Currency<select value={accountForm.currency} onChange={(e) => setAccountForm((p) => ({ ...p, currency: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950">{CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}</select></label></div>
            <div className="grid grid-cols-2 gap-3"><label className="block space-y-1 text-xs">Opening balance<input required type="number" min="0" step="0.01" value={accountForm.openingBalance} onChange={(e) => setAccountForm((p) => ({ ...p, openingBalance: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label><label className="block space-y-1 text-xs">Bank / provider<input maxLength={120} value={accountForm.bankName ?? ''} onChange={(e) => setAccountForm((p) => ({ ...p, bankName: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label></div>
            <label className="block space-y-1 text-xs">Masked account number (optional)<input maxLength={32} placeholder="•••• 1234" value={accountForm.accountNumberMasked ?? ''} onChange={(e) => setAccountForm((p) => ({ ...p, accountNumberMasked: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label>
            <div className="flex justify-end gap-2"><button type="button" onClick={() => setEntryMode(null)} className="rounded-lg border px-3 py-2 text-xs dark:border-slate-700">Cancel</button><button disabled={busy} className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">{busy ? 'Saving...' : 'Create account'}</button></div>
          </form> : entryMode === 'movement' ? <form onSubmit={submitMovement} className="space-y-3">
            <label className="block space-y-1 text-xs">Account<select required value={movementForm.accountId} onChange={(e) => setMovementForm((p) => ({ ...p, accountId: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950">{accounts.filter((a) => a.isActive).map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select></label>
            <label className="block space-y-1 text-xs">Movement type<select required value={movementForm.movementType} onChange={(e) => setMovementForm((p) => ({ ...p, movementType: e.target.value as CashBankMovementInput['movementType'] }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950">{MANUAL_MOVEMENT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
            <div className="grid grid-cols-2 gap-3"><label className="block space-y-1 text-xs">Date<input required type="date" value={movementForm.movementDate} onChange={(e) => setMovementForm((p) => ({ ...p, movementDate: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label><label className="block space-y-1 text-xs">Amount<input required type="number" min="0.01" step="0.01" value={movementForm.amount} onChange={(e) => setMovementForm((p) => ({ ...p, amount: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label></div>
            <label className="block space-y-1 text-xs">Description<input required maxLength={500} value={movementForm.description} onChange={(e) => setMovementForm((p) => ({ ...p, description: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label>
            <label className="block space-y-1 text-xs">Reference (optional)<input maxLength={120} value={movementForm.referenceNo ?? ''} onChange={(e) => setMovementForm((p) => ({ ...p, referenceNo: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label>
            <div className="flex justify-end gap-2"><button type="button" onClick={() => setEntryMode(null)} className="rounded-lg border px-3 py-2 text-xs dark:border-slate-700">Cancel</button><button disabled={busy || !accounts.length} className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">{busy ? 'Saving...' : 'Save movement'}</button></div>
          </form> : <form onSubmit={submitTransfer} className="space-y-3">
            <label className="block space-y-1 text-xs">From<select required value={transferForm.fromAccountId} onChange={(e) => setTransferForm((p) => ({ ...p, fromAccountId: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950">{accounts.filter((a) => a.isActive).map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select></label>
            <label className="block space-y-1 text-xs">To<select required value={transferForm.toAccountId} onChange={(e) => setTransferForm((p) => ({ ...p, toAccountId: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950">{accounts.filter((a) => a.isActive).map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select></label>
            <div className="grid grid-cols-2 gap-3"><label className="block space-y-1 text-xs">Date<input required type="date" value={transferForm.transferDate} onChange={(e) => setTransferForm((p) => ({ ...p, transferDate: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label><label className="block space-y-1 text-xs">Amount<input required type="number" min="0.01" step="0.01" value={transferForm.amount} onChange={(e) => setTransferForm((p) => ({ ...p, amount: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label></div>
            <label className="block space-y-1 text-xs">Description<input required maxLength={500} value={transferForm.description} onChange={(e) => setTransferForm((p) => ({ ...p, description: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label>
            <label className="block space-y-1 text-xs">Reference (optional)<input maxLength={120} value={transferForm.referenceNo ?? ''} onChange={(e) => setTransferForm((p) => ({ ...p, referenceNo: e.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label>
            <p className="text-[11px] text-slate-500">Transfers require two different active accounts with the same currency. Both sides are posted atomically and void together.</p>
            <div className="flex justify-end gap-2"><button type="button" onClick={() => setEntryMode(null)} className="rounded-lg border px-3 py-2 text-xs dark:border-slate-700">Cancel</button><button disabled={busy || accounts.length < 2} className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">{busy ? 'Saving...' : 'Transfer funds'}</button></div>
          </form>}
        </div>
      </div> : null}

      {voiding ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"><form onSubmit={submitVoid} className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <h3 className="text-sm font-semibold">Void {voiding.documentNumber}</h3><p className="text-xs text-slate-500">{voiding.transferGroupId ? 'Both sides of this transfer will be voided together.' : 'This movement will remain in the audit trail and be excluded from the balance.'}</p>
        <label className="block space-y-1 text-xs">Reason (required)<textarea required rows={3} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"/></label>
        <div className="flex justify-end gap-2"><button type="button" onClick={() => setVoiding(null)} className="rounded-lg border px-3 py-2 text-xs dark:border-slate-700">Cancel</button><button disabled={busy} className="rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50">{busy ? 'Voiding...' : 'Confirm void'}</button></div>
      </form></div> : null}

      {!canWrite ? <p className="text-[11px] text-slate-500">Your role has read-only access to Cash & Bank.</p> : null}
    </div>
  );
};
