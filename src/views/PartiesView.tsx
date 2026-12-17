import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bookmark, Download, Edit2, Plus, Search, Trash2, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import { CURRENCIES, formatCurrency } from '../lib/currency';
import { validatePartyInput } from '../lib/validation';
import type {
  BusinessWorkspaceSnapshot,
  NavigationIntent,
  PaginatedResult,
  Party,
  PartyInput,
  PartyLedgerSummary,
  PartyQueryParams,
  PartyRoleType,
  SavedFilter,
} from '../types/openbiz';

interface PartiesViewProps {
  defaultRole: PartyRoleType;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  navigationIntent?: NavigationIntent | null;
}

export const PartiesView: React.FC<PartiesViewProps> = ({
  defaultRole,
  repo,
  snapshot,
  navigationIntent,
}) => {
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<PartyRoleType | 'all'>(defaultRole);
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'all'>('active');
  const [sortBy, setSortBy] = useState<PartyQueryParams['sortBy']>('displayName');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<PaginatedResult<Party> | null>(null);
  const [ledgerSummary, setLedgerSummary] = useState<Record<string, PartyLedgerSummary>>({});
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingParty, setEditingParty] = useState<Party | null>(null);
  const [confirmDeleteParty, setConfirmDeleteParty] = useState<Party | null>(null);
  const [savingPresetOpen, setSavingPresetOpen] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState('');

  useEffect(() => {
    setRoleFilter(defaultRole);
    setPage(1);
  }, [defaultRole]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, presets, ledger] = await Promise.all([
        repo.queryParties(snapshot.business.id, {
          search,
          role: roleFilter,
          status: statusFilter,
          sortBy,
          sortDir,
          page,
          pageSize: 12,
        }),
        repo.listSavedFilters(snapshot.business.id, 'parties'),
        repo.getPartyLedgerSummary(snapshot.business.id),
      ]);
      setResult(res);
      setSavedFilters(presets);
      setLedgerSummary(ledger);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load records.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, search, roleFilter, statusFilter, sortBy, sortDir, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    if (navigationIntent.action === 'create') {
      handledIntentRef.current = navigationIntent.token;
      setEditingParty(null);
      setModalOpen(true);
    } else if (navigationIntent.recordId) {
      let cancelled = false;
      const intentToken = navigationIntent.token;
      const targetId = navigationIntent.recordId;
      repo
        .queryParties(snapshot.business.id, { role: 'all', status: 'all', pageSize: 500 })
        .then((res) => {
          if (cancelled) return;
          handledIntentRef.current = intentToken;
          const match = res.items.find((p) => p.id === targetId);
          if (match) {
            setEditingParty(match);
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

  const handleSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!presetNameInput.trim()) return;
    try {
      await repo.saveFilterPreset(snapshot.business.id, 'parties', presetNameInput.trim(), {
        search,
        role: roleFilter,
        status: statusFilter,
        sortBy: sortBy ?? 'displayName',
        sortDir,
      });
      setPresetNameInput('');
      setSavingPresetOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save filter preset.');
    }
  };

  const handleApplyPreset = (preset: SavedFilter) => {
    const f = preset.filterJson;
    setSearch(String(f.search ?? ''));
    setRoleFilter((f.role as PartyRoleType | 'all') ?? defaultRole);
    setStatusFilter((f.status as 'active' | 'inactive' | 'all') ?? 'active');
    setSortBy((f.sortBy as PartyQueryParams['sortBy']) ?? 'displayName');
    setSortDir((f.sortDir as 'asc' | 'desc') ?? 'asc');
    setPage(1);
  };

  const handleExportCsv = async () => {
    const allMatching = await repo.queryParties(snapshot.business.id, {
      search,
      role: roleFilter,
      status: statusFilter,
      sortBy,
      sortDir,
      page: 1,
      pageSize: 1000,
    });
    exportRowsToCsv(
      `${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}-${roleFilter}.csv`,
      [
        'Display Name',
        'Legal Name',
        'Roles',
        'Email',
        'Phone',
        'Tax ID',
        'Currency',
        'Customer Receivable',
        'Vendor Payable',
        'Payment Terms (Days)',
        'Status',
      ],
      allMatching.items.map((p) => {
        const ledger = ledgerSummary[p.id];
        const recStr = ledger
          ? Object.entries(ledger.customerReceivableByCurrency)
              .map(([c, v]) => `${c} ${v}`)
              .join('; ')
          : '';
        const payStr = ledger
          ? Object.entries(ledger.vendorPayableByCurrency)
              .map(([c, v]) => `${c} ${v}`)
              .join('; ')
          : '';
        return [
          p.displayName,
          p.legalName,
          p.roles.map((r) => r.role).join(' / '),
          p.email,
          p.phone,
          p.taxId,
          p.defaultCurrency || snapshot.business.defaultCurrency,
          recStr,
          payStr,
          p.paymentTermsDays,
          p.isActive ? 'Active' : 'Inactive',
        ];
      }),
    );
  };

  const handleClearFilters = () => {
    setSearch('');
    setRoleFilter(defaultRole);
    setStatusFilter('active');
    setSortBy('displayName');
    setSortDir('asc');
    setPage(1);
  };

  const title = defaultRole === 'customer' ? 'Customers' : 'Vendors';

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">{title}</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Unified party directory — a partner can hold customer, vendor, or both roles without duplicate records.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => { setEditingParty(null); setModalOpen(true); }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            New {defaultRole === 'customer' ? 'Customer' : 'Vendor'}
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              placeholder="Search name, email, phone, or tax ID..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-3 py-2 text-xs"
            />
          </div>
          <div className="md:col-span-2">
            <select
              aria-label="Filter by role"
              value={roleFilter}
              onChange={(e) => { setRoleFilter(e.target.value as PartyRoleType | 'all'); setPage(1); }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="customer">Customers</option>
              <option value="vendor">Vendors</option>
              <option value="all">All Roles</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value as 'active' | 'inactive' | 'all'); setPage(1); }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All Statuses</option>
            </select>
          </div>
          <div className="md:col-span-3 flex items-center gap-2">
            <select
              aria-label="Sort by"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [col, dir] = e.target.value.split(':');
                setSortBy(col as PartyQueryParams['sortBy']);
                setSortDir(dir as 'asc' | 'desc');
              }}
              className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="displayName:asc">Name (A–Z)</option>
              <option value="displayName:desc">Name (Z–A)</option>
              <option value="paymentTermsDays:asc">Terms (Shortest)</option>
              <option value="createdAt:desc">Newest First</option>
            </select>
            <button
              type="button"
              onClick={handleClearFilters}
              className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Clear
            </button>
          </div>
        </div>

        {/* Saved Filter Presets */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-500 dark:text-slate-400">Saved filters:</span>
            {savedFilters.length === 0 ? (
              <span className="text-slate-400">None</span>
            ) : (
              savedFilters.map((preset) => (
                <span key={preset.id} className="inline-flex items-center gap-1 text-xs">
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
                      await loadData();
                    }}
                    className="text-slate-400 hover:text-red-600"
                  >
                    ×
                  </button>
                  <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                </span>
              ))
            )}
          </div>
          {savingPresetOpen ? (
            <form onSubmit={handleSavePreset} className="flex items-center gap-2">
              <input
                type="text"
                required
                autoFocus
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                placeholder="Preset name..."
                aria-label="Filter preset name"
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
                onClick={() => { setSavingPresetOpen(false); setPresetNameInput(''); }}
                className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300"
              >
                Cancel
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setSavingPresetOpen(true)}
              className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
            >
              <Bookmark className="h-3.5 w-3.5" />
              Save current filter
            </button>
          )}
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 p-4 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {/* Data Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading {title.toLowerCase()}...</div>
        ) : !result || result.items.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">No matching parties found</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Adjust your search filters or create a new {defaultRole} record.
            </p>
            <button
              type="button"
              onClick={() => { setEditingParty(null); setModalOpen(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-medium text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              Add {defaultRole === 'customer' ? 'Customer' : 'Vendor'}
            </button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Party Name</th>
                    <th className="py-2.5 px-4 font-medium">Roles</th>
                    <th className="py-2.5 px-4 font-medium">Contact</th>
                    <th className="py-2.5 px-4 font-medium">Separate Ledgers (Receivable / Payable)</th>
                    <th className="py-2.5 px-4 font-medium text-right">Credit Limit</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {result.items.map((p) => {
                    const custRole = p.roles.find((r) => r.role === 'customer');
                    const curr = p.defaultCurrency || snapshot.business.defaultCurrency;
                    const ledger = ledgerSummary[p.id];
                    const recEntries = Object.entries(ledger?.customerReceivableByCurrency ?? {});
                    const payEntries = Object.entries(ledger?.vendorPayableByCurrency ?? {});
                    return (
                      <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{p.displayName}</div>
                          {p.taxId ? (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums-mono">
                              Tax ID: {p.taxId}
                            </div>
                          ) : null}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300 capitalize">
                          <div>{p.roles.map((r) => r.role).join(' · ')}</div>
                          <div className="text-[11px] text-slate-400 tabular-nums-mono">Net {p.paymentTermsDays}d</div>
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                          <div>{p.email || '—'}</div>
                          {p.phone ? <div className="text-[11px] text-slate-400">{p.phone}</div> : null}
                        </td>
                        <td className="py-3 px-4 space-y-1 tabular-nums-mono">
                          {recEntries.length === 0 && payEntries.length === 0 ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <>
                              {recEntries.map(([code, amt]) => (
                                <div key={`rec-${code}`} className="text-[11px] text-emerald-700 dark:text-emerald-300">
                                  Receivable: {formatCurrency(amt, code)}
                                </div>
                              ))}
                              {payEntries.map(([code, amt]) => (
                                <div key={`pay-${code}`} className="text-[11px] text-amber-700 dark:text-amber-300">
                                  Payable: {formatCurrency(amt, code)}
                                </div>
                              ))}
                            </>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums-mono text-slate-700 dark:text-slate-200">
                          {custRole ? formatCurrency(custRole.creditLimit, curr) : '—'}
                        </td>
                        <td className="py-3 px-4">
                          <span className={p.isActive ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}>
                            {p.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              aria-label={`Edit ${p.displayName}`}
                              onClick={() => { setEditingParty(p); setModalOpen(true); }}
                              className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Archive ${p.displayName}`}
                              onClick={() => setConfirmDeleteParty(p)}
                              className="p-1.5 rounded text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="border-t border-slate-100 dark:border-slate-800 px-4 py-3 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span className="tabular-nums-mono">
                Showing {result.items.length} of {result.total} · Page {result.page} of {result.totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={result.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={result.page >= result.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Create / Edit Modal */}
      {modalOpen ? (
        <PartyFormModal
          defaultRole={defaultRole}
          party={editingParty}
          snapshot={snapshot}
          onClose={() => setModalOpen(false)}
          onSave={async (input) => {
            await repo.saveParty(snapshot.business.id, input, editingParty?.id);
            setModalOpen(false);
            await loadData();
          }}
        />
      ) : null}

      {/* Archive Confirmation Modal */}
      {confirmDeleteParty ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Archive Party Record</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Archive <strong>{confirmDeleteParty.displayName}</strong>? Historical audit trails and issued document snapshots remain preserved.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteParty(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  await repo.deleteParty(snapshot.business.id, confirmDeleteParty.id);
                  setConfirmDeleteParty(null);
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

const PartyFormModal: React.FC<{
  defaultRole: PartyRoleType;
  party: Party | null;
  snapshot: BusinessWorkspaceSnapshot;
  onClose: () => void;
  onSave: (input: PartyInput) => Promise<void>;
}> = ({ defaultRole, party, snapshot, onClose, onSave }) => {
  const [displayName, setDisplayName] = useState(party?.displayName ?? '');
  const [legalName, setLegalName] = useState(party?.legalName ?? '');
  const [email, setEmail] = useState(party?.email ?? '');
  const [phone, setPhone] = useState(party?.phone ?? '');
  const [taxId, setTaxId] = useState(party?.taxId ?? '');
  const [defaultCurrency, setDefaultCurrency] = useState(party?.defaultCurrency ?? snapshot.business.defaultCurrency);
  const [paymentTermsDays, setPaymentTermsDays] = useState(String(party?.paymentTermsDays ?? 30));
  const [isCustomer, setIsCustomer] = useState(
    party ? party.roles.some((r) => r.role === 'customer') : defaultRole === 'customer',
  );
  const [isVendor, setIsVendor] = useState(
    party ? party.roles.some((r) => r.role === 'vendor') : defaultRole === 'vendor',
  );
  const [creditLimit, setCreditLimit] = useState(
    party?.roles.find((r) => r.role === 'customer')?.creditLimit ?? '0',
  );
  const [addressLine1, setAddressLine1] = useState(party?.addresses[0]?.line1 ?? '');
  const [city, setCity] = useState(party?.addresses[0]?.city ?? '');
  const [countryCode, setCountryCode] = useState(party?.addresses[0]?.countryCode ?? snapshot.business.countryCode);
  const [notes, setNotes] = useState(party?.notes ?? '');
  const [isActive, setIsActive] = useState(party?.isActive ?? true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const roles: PartyInput['roles'] = [];
    if (isCustomer) roles.push({ role: 'customer', creditLimit: creditLimit || '0', openingBalance: '0' });
    if (isVendor) roles.push({ role: 'vendor', creditLimit: '0', openingBalance: '0' });

    const payload: PartyInput = {
      displayName: displayName.trim(),
      legalName: legalName.trim() || null,
      email: email.trim() || null,
      phone: phone.trim() || null,
      taxId: taxId.trim() || null,
      defaultCurrency: defaultCurrency || null,
      paymentTermsDays: Number(paymentTermsDays) || 0,
      notes: notes.trim() || null,
      isActive,
      roles,
      primaryAddress: addressLine1.trim()
        ? {
            addressType: 'billing',
            line1: addressLine1.trim(),
            city: city.trim() || null,
            countryCode,
          }
        : null,
    };

    const validation = validatePartyInput(payload);
    setFieldErrors(validation.fieldErrors);
    if (!validation.isValid) {
      setFormError(validation.summaryErrors.join(' '));
      return;
    }

    setSaving(true);
    try {
      await onSave(payload);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save party.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 my-8">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {party ? 'Edit Party' : `New ${defaultRole === 'customer' ? 'Customer' : 'Vendor'}`}
          </h2>
          <button type="button" aria-label="Close modal" onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 px-4 py-2.5 text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300">Roles:</span>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={isCustomer} onChange={(e) => setIsCustomer(e.target.checked)} />
              Customer
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={isVendor} onChange={(e) => setIsVendor(e.target.checked)} />
              Vendor
            </label>
            <label className="ml-auto flex items-center gap-1.5">
              <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
              Active
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Display Name *</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className={`w-full rounded-lg border px-3 py-2 text-xs bg-white dark:bg-slate-950 ${
                  fieldErrors.displayName ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                }`}
              />
              {fieldErrors.displayName ? (
                <p className="mt-1 text-[11px] text-red-600">{fieldErrors.displayName}</p>
              ) : null}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Legal Name</label>
              <input
                type="text"
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Email (optional)</label>
              <input
                type="text"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={`w-full rounded-lg border px-3 py-2 text-xs bg-white dark:bg-slate-950 ${
                  fieldErrors.email ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                }`}
              />
              {fieldErrors.email ? (
                <p className="mt-1 text-[11px] text-red-600">{fieldErrors.email}</p>
              ) : null}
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
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Tax ID</label>
              <input
                type="text"
                value={taxId}
                onChange={(e) => setTaxId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Preferred Currency</label>
              <select
                value={defaultCurrency}
                onChange={(e) => setDefaultCurrency(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              >
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>{c.code} — {c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Payment Terms (Days)</label>
              <input
                type="number"
                min={0}
                value={paymentTermsDays}
                onChange={(e) => setPaymentTermsDays(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono"
              />
            </div>
            {isCustomer ? (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Credit Limit</label>
                <input
                  type="number"
                  min={0}
                  step="0.0001"
                  value={creditLimit}
                  onChange={(e) => setCreditLimit(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono"
                />
              </div>
            ) : null}
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Billing Address</label>
              <input
                type="text"
                value={addressLine1}
                onChange={(e) => setAddressLine1(e.target.value)}
                placeholder="Street / Suite"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">City</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Country</label>
                <input
                  type="text"
                  maxLength={2}
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value.toUpperCase())}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs uppercase"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            />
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
            <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-xs font-medium text-white">
              {saving ? 'Saving...' : 'Save Party'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
