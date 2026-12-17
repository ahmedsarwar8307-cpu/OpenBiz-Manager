import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Edit2, Plus, Search, Trash2, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import type { BusinessWorkspaceSnapshot, NavigationIntent, PaginatedResult, Salesperson, SalespersonInput } from '../types/openbiz';

interface SalespeopleViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  navigationIntent?: NavigationIntent | null;
}

export const SalespeopleView: React.FC<SalespeopleViewProps> = ({ repo, snapshot, navigationIntent }) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'all'>('active');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<PaginatedResult<Salesperson> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Salesperson | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Salesperson | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await repo.querySalespeople(snapshot.business.id, {
        search,
        status: statusFilter,
        page,
        pageSize: 12,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load salespeople.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, search, statusFilter, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    if (navigationIntent.action === 'create') {
      handledIntentRef.current = navigationIntent.token;
      setEditing(null);
      setModalOpen(true);
    } else if (navigationIntent.recordId) {
      let cancelled = false;
      const intentToken = navigationIntent.token;
      const targetId = navigationIntent.recordId;
      repo
        .querySalespeople(snapshot.business.id, { status: 'all', pageSize: 500 })
        .then((res) => {
          if (cancelled) return;
          handledIntentRef.current = intentToken;
          const match = res.items.find((s) => s.id === targetId);
          if (match) {
            setEditing(match);
            setModalOpen(true);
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

  const handleExport = async () => {
    const all = await repo.querySalespeople(snapshot.business.id, { search, status: statusFilter, page: 1, pageSize: 1000 });
    exportRowsToCsv(
      `${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}-salespeople.csv`,
      ['Name', 'Email', 'Phone', 'Commission Rate (%)', 'Status'],
      all.items.map((s) => [s.name, s.email, s.phone, s.commissionRate, s.isActive ? 'Active' : 'Inactive']),
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Salespeople</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Optional module for tracking sales representatives and default commission rates.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => { setEditing(null); setModalOpen(true); }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Salesperson
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 md:grid-cols-12 gap-3">
        <div className="md:col-span-9 relative">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search by name, email, or phone..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-3 py-2 text-xs"
          />
        </div>
        <div className="md:col-span-3">
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value as 'active' | 'inactive' | 'all'); setPage(1); }}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="all">All</option>
          </select>
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 p-4 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading salespeople...</div>
        ) : !result || result.items.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">No salespeople recorded</p>
            <button
              type="button"
              onClick={() => { setEditing(null); setModalOpen(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-medium text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              Add First Salesperson
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Name</th>
                  <th className="py-2.5 px-4 font-medium">Contact</th>
                  <th className="py-2.5 px-4 font-medium text-right">Commission (%)</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {result.items.map((sp) => (
                  <tr key={sp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">{sp.name}</td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                      {sp.email || '—'} {sp.phone ? `· ${sp.phone}` : ''}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums-mono">{sp.commissionRate}%</td>
                    <td className="py-3 px-4">
                      <span className={sp.isActive ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}>
                        {sp.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Edit ${sp.name}`}
                          onClick={() => { setEditing(sp); setModalOpen(true); }}
                          className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Archive ${sp.name}`}
                          onClick={() => setConfirmDelete(sp)}
                          className="p-1.5 rounded text-slate-500 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {modalOpen ? (
        <SalespersonModal
          salesperson={editing}
          onClose={() => setModalOpen(false)}
          onSave={async (input) => {
            await repo.saveSalesperson(snapshot.business.id, input, editing?.id);
            setModalOpen(false);
            await loadData();
          }}
        />
      ) : null}

      {confirmDelete ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-base font-semibold">Archive Salesperson</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Archive <strong>{confirmDelete.name}</strong>? Historical sales records remain preserved.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmDelete(null)} className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium">
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  await repo.deleteSalesperson(snapshot.business.id, confirmDelete.id);
                  setConfirmDelete(null);
                  await loadData();
                }}
                className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-xs font-medium text-white"
              >
                Confirm Archive
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

const SalespersonModal: React.FC<{
  salesperson: Salesperson | null;
  onClose: () => void;
  onSave: (input: SalespersonInput) => Promise<void>;
}> = ({ salesperson, onClose, onSave }) => {
  const [name, setName] = useState(salesperson?.name ?? '');
  const [email, setEmail] = useState(salesperson?.email ?? '');
  const [phone, setPhone] = useState(salesperson?.phone ?? '');
  const [commissionRate, setCommissionRate] = useState(salesperson?.commissionRate ?? '0');
  const [isActive, setIsActive] = useState(salesperson?.isActive ?? true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      await onSave({
        name,
        email: email || null,
        phone: phone || null,
        commissionRate,
        isActive,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save salesperson.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">{salesperson ? 'Edit Salesperson' : 'New Salesperson'}</h2>
          <button type="button" aria-label="Close modal" onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Full Name *</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Phone</label>
            <input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="flex-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Commission Rate (%)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={commissionRate}
                onChange={(e) => setCommissionRate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono"
              />
            </div>
            <label className="flex items-center gap-1.5 text-xs pt-5">
              <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
              Active
            </label>
          </div>
          {formError ? (
            <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {formError}
            </div>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-xs font-medium text-white">
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
