import React, { useEffect, useState } from 'react';
import type { OpenBizRepository } from '../data/repository';
import type { BusinessWorkspaceSnapshot, CashBankAccount } from '../types/openbiz';

interface CashAccountSelectProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  currency?: string;
  value: string;
  onChange: (accountId: string) => void;
  label?: string;
}

export const CashAccountSelect: React.FC<CashAccountSelectProps> = ({
  repo,
  snapshot,
  currency,
  value,
  onChange,
  label = 'Post to Cash / Bank Account (optional)',
}) => {
  const isEnabled = snapshot.modules.some((m) => m.moduleKey === 'cash_bank' && m.isEnabled);
  const [accounts, setAccounts] = useState<CashBankAccount[]>([]);

  useEffect(() => {
    if (!isEnabled) return;
    let active = true;
    repo
      .listCashBankAccounts(snapshot.business.id)
      .then((list) => {
        if (active) setAccounts(list.filter((a) => a.isActive));
      })
      .catch(() => {
        if (active) setAccounts([]);
      });
    return () => {
      active = false;
    };
  }, [repo, snapshot.business.id, isEnabled]);

  if (!isEnabled || accounts.length === 0) return null;

  const filtered = currency ? accounts.filter((a) => a.currency === currency) : accounts;

  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
        {label}
      </label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
      >
        <option value="">Do not post to Cash &amp; Bank ledger</option>
        {filtered.map((acc) => (
          <option key={acc.id} value={acc.id}>
            {acc.name} ({acc.accountType} · {acc.currency})
          </option>
        ))}
      </select>
    </div>
  );
};
