import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  Landmark,
  Plus,
  Scale,
  Wallet,
} from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { formatCurrency } from '../lib/currency';
import { hasRolePermission } from '../lib/rbac';
import type {
  BankReconciliationSession,
  BusinessWorkspaceSnapshot,
  CashBankAccount,
  CashBankAccountType,
  CashBankMovement,
} from '../types/openbiz';

type CashBankTab = 'accounts' | 'ledger' | 'reconciliation';

interface CashBankViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export const CashBankView: React.FC<CashBankViewProps> = ({ repo, snapshot }) => {
  const businessId = snapshot.business.id;
  const baseCurrency = snapshot.business.defaultCurrency;
  const rbacEnabled = snapshot.modules.some((m) => m.moduleKey === 'employee_rbac' && m.isEnabled);
  const canWrite = hasRolePermission(snapshot.currentRole, 'cash_bank.write', snapshot.rolePermissions, rbacEnabled);

  const [tab, setTab] = useState<CashBankTab>('accounts');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<Array<CashBankAccount & { movementNet: string; currentBalance: string }>>([]);
  const [movements, setMovements] = useState<CashBankMovement[]>([]);
  const [sessions, setSessions] = useState<BankReconciliationSession[]>([]);
  const [filterAccountId, setFilterAccountId] = useState('');

  const [accForm, setAccForm] = useState({
    name: '',
    accountType: 'bank' as CashBankAccountType,
    currency: baseCurrency,
    institutionName: '',
    accountNumberLast4: '',
    openingBalance: '0.00',
    openingBalanceDate: todayIso(),
  });

  const [movForm, setMovForm] = useState({
    accountId: '',
    movementType: 'deposit' as 'deposit' | 'withdrawal' | 'adjustment',
    direction: 'in' as 'in' | 'out',
    amount: '',
    movementDate: todayIso(),
    description: '',
    referenceNo: '',
  });

  const [trfForm, setTrfForm] = useState({
    fromAccountId: '',
    toAccountId: '',
    amount: '',
    transferDate: todayIso(),
    description: '',
    referenceNo: '',
  });

  const [recForm, setRecForm] = useState({
    accountId: '',
    statementDate: todayIso(),
    statementClosingBalance: '',
    lineDescription: 'Bank statement entry',
    lineAmount: '',
    notes: '',
  });

  const [voidTarget, setVoidTarget] = useState<CashBankMovement | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [accList, movList, sessList] = await Promise.all([
        repo.listCashBankAccounts(businessId),
        repo.listCashBankMovements(businessId, filterAccountId || undefined),
        repo.listBankReconciliations(businessId),
      ]);
      setAccounts(accList);
      setMovements(movList);
      setSessions(sessList);
      const firstId = accList[0]?.id || '';
      setMovForm((p) => ({ ...p, accountId: p.accountId || firstId }));
      setTrfForm((p) => ({ ...p, fromAccountId: p.fromAccountId || firstId }));
      setRecForm((p) => ({ ...p, accountId: p.accountId || firstId }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Cash & Bank data.');
    } finally {
      setLoading(false);
    }
  }, [repo, businessId, filterAccountId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const acc = await repo.upsertCashBankAccount(businessId, {
        ...accForm,
        institutionName: accForm.institutionName || null,
        accountNumberLast4: accForm.accountNumberLast4 || null,
      });
      setNotice(`Saved account "${acc.name}" (${acc.currency}).`);
      setAccForm((p) => ({ ...p, name: '', institutionName: '', accountNumberLast4: '', openingBalance: '0.00' }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save account.');
    }
  };

  const handleRecordMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const mov = await repo.recordCashBankMovement(businessId, {
        accountId: movForm.accountId,
        movementType: movForm.movementType,
        direction: movForm.direction,
        amount: movForm.amount,
        movementDate: movForm.movementDate,
        description: movForm.description,
        referenceNo: movForm.referenceNo || null,
      });
      setNotice(`Posted ${mov.documentNumber}.`);
      setMovForm((p) => ({ ...p, amount: '', description: '', referenceNo: '' }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post movement.');
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await repo.transferCashBank(businessId, {
        fromAccountId: trfForm.fromAccountId,
        toAccountId: trfForm.toAccountId,
        amount: trfForm.amount,
        transferDate: trfForm.transferDate,
        description: trfForm.description || 'Internal transfer',
        referenceNo: trfForm.referenceNo || null,
      });
      setNotice('Internal cash/bank transfer posted.');
      setTrfForm((p) => ({ ...p, amount: '', description: '', referenceNo: '' }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete transfer.');
    }
  };

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    setError(null);
    setNotice(null);
    try {
      await repo.voidCashBankMovement(businessId, voidTarget.id, voidReason);
      setNotice(`Voided ${voidTarget.documentNumber}.`);
      setVoidTarget(null);
      setVoidReason('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void movement.');
    }
  };

  const handleCreateRec = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const lines = recForm.lineAmount
        ? [
            {
              lineDate: recForm.statementDate,
              description: recForm.lineDescription,
              signedAmount: recForm.lineAmount,
            },
          ]
        : [];
      await repo.createBankReconciliation(businessId, {
        accountId: recForm.accountId,
        statementDate: recForm.statementDate,
        statementClosingBalance: recForm.statementClosingBalance,
        notes: recForm.notes || null,
        lines,
      });
      setNotice('Bank reconciliation session created.');
      setRecForm((p) => ({ ...p, statementClosingBalance: '', lineAmount: '', notes: '' }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create reconciliation.');
    }
  };

  const handleMatchLine = async (sessionId: string, lineId: string, movementId: string) => {
    setError(null);
    try {
      await repo.matchStatementLine(businessId, sessionId, lineId, movementId || null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to match statement line.');
    }
  };

  const handleFinalize = async (sessionId: string) => {
    setError(null);
    setNotice(null);
    try {
      await repo.finalizeBankReconciliation(businessId, sessionId);
      setNotice('Bank reconciliation finalized.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to finalize reconciliation.');
    }
  };

  const accName = (id: string) => accounts.find((a) => a.id === id)?.name ?? 'Account';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">Cash & Bank</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Integrated cash and bank accounts, automatic payment/expense posting, same-currency transfers, and statement reconciliation.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
        {[
          { id: 'accounts' as const, label: 'Accounts', icon: Wallet },
          { id: 'ledger' as const, label: 'Ledger & Transfers', icon: ArrowLeftRight },
          { id: 'reconciliation' as const, label: 'Reconciliation', icon: Scale },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                active
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {voidTarget && (
        <form
          onSubmit={handleConfirmVoid}
          className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40 sm:flex-row sm:items-end"
        >
          <div className="flex-1">
            <label className="block text-xs font-medium text-amber-900 dark:text-amber-200">
              Reason to void {voidTarget.documentNumber}
            </label>
            <input
              required
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Enter audit reason"
              className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm dark:border-amber-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex gap-2">
            <button type="submit" className="rounded-lg bg-amber-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-amber-800">
              Confirm Void
            </button>
            <button
              type="button"
              onClick={() => {
                setVoidTarget(null);
                setVoidReason('');
              }}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Loading Cash & Bank ledger…
        </div>
      ) : tab === 'accounts' ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {accounts.map((acc) => (
              <div key={acc.id} className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {acc.accountType === 'cash' ? <Wallet className="h-4 w-4 text-emerald-600" /> : <Landmark className="h-4 w-4 text-indigo-600" />}
                    {acc.name}
                  </div>
                  <span className="text-xs font-medium uppercase text-slate-500">{acc.currency}</span>
                </div>
                <div className="mt-3 text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                  {formatCurrency(acc.currentBalance, acc.currency)}
                </div>
                <div className="mt-2 flex justify-between text-xs text-slate-500">
                  <span>Opening: {formatCurrency(acc.openingBalance, acc.currency)}</span>
                  <span>Net Mov: {formatCurrency(acc.movementNet, acc.currency)}</span>
                </div>
              </div>
            ))}
          </div>

          {canWrite && (
            <form
              onSubmit={handleSaveAccount}
              className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 md:grid-cols-3"
            >
              <div className="md:col-span-3 text-sm font-semibold text-slate-900 dark:text-slate-100">Add Cash or Bank Account</div>
              <input
                required
                value={accForm.name}
                onChange={(e) => setAccForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Account Name"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <select
                value={accForm.accountType}
                onChange={(e) => setAccForm((p) => ({ ...p, accountType: e.target.value as CashBankAccountType }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="bank">Bank Account</option>
                <option value="cash">Cash Account</option>
              </select>
              <input
                required
                maxLength={3}
                value={accForm.currency}
                onChange={(e) => setAccForm((p) => ({ ...p, currency: e.target.value.toUpperCase() }))}
                placeholder="Currency (e.g., USD)"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm uppercase dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                value={accForm.institutionName}
                onChange={(e) => setAccForm((p) => ({ ...p, institutionName: e.target.value }))}
                placeholder="Bank / Institution (optional)"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="number"
                step="0.01"
                value={accForm.openingBalance}
                onChange={(e) => setAccForm((p) => ({ ...p, openingBalance: e.target.value }))}
                placeholder="Opening Balance"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                <Plus className="h-4 w-4" />
                Save Account
              </button>
            </form>
          )}
        </div>
      ) : tab === 'ledger' ? (
        <div className="space-y-6">
          {canWrite && (
            <div className="grid gap-6 lg:grid-cols-2">
              <form
                onSubmit={handleRecordMovement}
                className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="text-sm font-semibold">Manual Deposit / Withdrawal / Adjustment</div>
                <div className="grid grid-cols-2 gap-3">
                  <select
                    required
                    value={movForm.accountId}
                    onChange={(e) => setMovForm((p) => ({ ...p, accountId: e.target.value }))}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    {accounts.filter((a) => a.isActive).map((a) => (
                      <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                    ))}
                  </select>
                  <select
                    value={movForm.movementType}
                    onChange={(e) => setMovForm((p) => ({ ...p, movementType: e.target.value as typeof movForm.movementType }))}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="deposit">Deposit (In)</option>
                    <option value="withdrawal">Withdrawal (Out)</option>
                    <option value="adjustment">Adjustment</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={movForm.amount}
                    onChange={(e) => setMovForm((p) => ({ ...p, amount: e.target.value }))}
                    placeholder="Amount"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="date"
                    required
                    value={movForm.movementDate}
                    onChange={(e) => setMovForm((p) => ({ ...p, movementDate: e.target.value }))}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <input
                  required
                  value={movForm.description}
                  onChange={(e) => setMovForm((p) => ({ ...p, description: e.target.value }))}
                  placeholder="Description"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
                <button type="submit" className="w-full rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900">
                  Post Entry
                </button>
              </form>

              <form
                onSubmit={handleTransfer}
                className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="text-sm font-semibold">Same-Currency Internal Transfer</div>
                <div className="grid grid-cols-2 gap-3">
                  <select
                    required
                    value={trfForm.fromAccountId}
                    onChange={(e) => setTrfForm((p) => ({ ...p, fromAccountId: e.target.value }))}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">From…</option>
                    {accounts.filter((a) => a.isActive).map((a) => (
                      <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                    ))}
                  </select>
                  <select
                    required
                    value={trfForm.toAccountId}
                    onChange={(e) => setTrfForm((p) => ({ ...p, toAccountId: e.target.value }))}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">To…</option>
                    {accounts.filter((a) => a.isActive).map((a) => (
                      <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={trfForm.amount}
                    onChange={(e) => setTrfForm((p) => ({ ...p, amount: e.target.value }))}
                    placeholder="Amount"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="date"
                    required
                    value={trfForm.transferDate}
                    onChange={(e) => setTrfForm((p) => ({ ...p, transferDate: e.target.value }))}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <input
                  value={trfForm.description}
                  onChange={(e) => setTrfForm((p) => ({ ...p, description: e.target.value }))}
                  placeholder="Transfer memo (e.g., Petty cash replenishment)"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
                <button type="submit" className="w-full rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900">
                  Post Transfer Pair
                </button>
              </form>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <span className="text-sm font-semibold">Cash & Bank Ledger</span>
              <select
                value={filterAccountId}
                onChange={(e) => setFilterAccountId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All Accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </div>
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-950">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Account</th>
                  <th className="px-4 py-3">Description</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {movements.length === 0 ? (
                  <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-500">No cash or bank movements posted yet.</td></tr>
                ) : (
                  movements.map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-2.5 font-medium">{m.documentNumber}</td>
                      <td className="px-4 py-2.5">{m.movementDate}</td>
                      <td className="px-4 py-2.5">{accName(m.accountId)}</td>
                      <td className="px-4 py-2.5">{m.description}</td>
                      <td className={`px-4 py-2.5 text-right font-mono ${m.direction === 'in' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                        {formatCurrency(m.signedAmount, m.currency)}
                      </td>
                      <td className="px-4 py-2.5 capitalize text-xs text-slate-500">
                        {m.sourceType ? m.sourceType.replaceAll('_', ' ') : m.transferGroupId ? 'transfer' : 'manual'}
                      </td>
                      <td className="px-4 py-2.5 capitalize">{m.status}</td>
                      <td className="px-4 py-2.5 text-right">
                        {canWrite && m.status === 'posted' && !m.sourceType && (
                          <button
                            type="button"
                            onClick={() => setVoidTarget(m)}
                            className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                          >
                            Void
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {canWrite && (
            <form
              onSubmit={handleCreateRec}
              className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 md:grid-cols-3"
            >
              <div className="md:col-span-3 text-sm font-semibold">Start Bank Reconciliation Session</div>
              <select
                required
                value={recForm.accountId}
                onChange={(e) => setRecForm((p) => ({ ...p, accountId: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                ))}
              </select>
              <input
                type="date"
                required
                value={recForm.statementDate}
                onChange={(e) => setRecForm((p) => ({ ...p, statementDate: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="number"
                step="0.01"
                required
                value={recForm.statementClosingBalance}
                onChange={(e) => setRecForm((p) => ({ ...p, statementClosingBalance: e.target.value }))}
                placeholder="Statement Closing Balance"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                value={recForm.lineDescription}
                onChange={(e) => setRecForm((p) => ({ ...p, lineDescription: e.target.value }))}
                placeholder="Optional statement line description"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="number"
                step="0.01"
                value={recForm.lineAmount}
                onChange={(e) => setRecForm((p) => ({ ...p, lineAmount: e.target.value }))}
                placeholder="Optional statement line signed amount"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <button type="submit" className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900">
                Create Session
              </button>
            </form>
          )}

          <div className="space-y-4">
            {sessions.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
                No bank reconciliation sessions yet.
              </div>
            ) : (
              sessions.map((s) => (
                <div key={s.id} className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {accName(s.accountId)} — {s.statementDate}
                      </div>
                      <div className="text-xs text-slate-500">
                        Statement: {s.statementClosingBalance} · Book: {s.bookBalance} · Diff: {s.differenceAmount}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold uppercase text-slate-600 dark:text-slate-400">{s.status}</span>
                      {canWrite && s.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() => handleFinalize(s.id)}
                          className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
                        >
                          Finalize
                        </button>
                      )}
                    </div>
                  </div>
                  {s.lines.length > 0 && (
                    <div className="mt-4 space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                      {s.lines.map((line) => (
                        <div key={line.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <span>{line.lineDate} · {line.description} ({line.signedAmount})</span>
                          {s.status === 'draft' && canWrite ? (
                            <select
                              value={line.matchedMovementId ?? ''}
                              onChange={(e) => handleMatchLine(s.id, line.id, e.target.value)}
                              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                            >
                              <option value="">Unmatched</option>
                              {movements
                                .filter((m) => m.accountId === s.accountId && m.status === 'posted')
                                .map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.documentNumber} ({m.signedAmount})
                                  </option>
                                ))}
                            </select>
                          ) : (
                            <span className="text-xs text-slate-500">{line.matchedMovementId ? 'Matched' : 'Unmatched'}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
