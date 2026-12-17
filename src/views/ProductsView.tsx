import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bookmark, Download, Edit2, Plus, Search, Trash2, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import { formatCurrency } from '../lib/currency';
import type {
  BusinessWorkspaceSnapshot,
  NavigationIntent,
  PaginatedResult,
  Product,
  ProductInput,
  ProductItemType,
  ProductQueryParams,
  SavedFilter,
} from '../types/openbiz';

interface ProductsViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<void>;
  navigationIntent?: NavigationIntent | null;
}

export const ProductsView: React.FC<ProductsViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
  navigationIntent,
}) => {
  const [search, setSearch] = useState('');
  const [itemType, setItemType] = useState<ProductItemType | 'all'>('all');
  const [categoryId, setCategoryId] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'all'>('active');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [sortBy, setSortBy] = useState<ProductQueryParams['sortBy']>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<PaginatedResult<Product> | null>(null);
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([]);
  const [savingPresetOpen, setSavingPresetOpen] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Product | null>(null);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, presets] = await Promise.all([
        repo.queryProducts(snapshot.business.id, {
          search,
          itemType,
          categoryId,
          status: statusFilter,
          minPrice,
          maxPrice,
          sortBy,
          sortDir,
          page,
          pageSize: 12,
        }),
        repo.listSavedFilters(snapshot.business.id, 'products'),
      ]);
      setResult(res);
      setSavedFilters(presets);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load catalog.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, search, itemType, categoryId, statusFilter, minPrice, maxPrice, sortBy, sortDir, page]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    if (navigationIntent.action === 'create') {
      handledIntentRef.current = navigationIntent.token;
      setEditingProduct(null);
      setModalOpen(true);
    } else if (navigationIntent.recordId) {
      let cancelled = false;
      const intentToken = navigationIntent.token;
      const targetId = navigationIntent.recordId;
      repo
        .queryProducts(snapshot.business.id, { status: 'all', pageSize: 500 })
        .then((res) => {
          if (cancelled) return;
          handledIntentRef.current = intentToken;
          const match = res.items.find((p) => p.id === targetId);
          if (match) {
            setEditingProduct(match);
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
      await repo.saveFilterPreset(snapshot.business.id, 'products', presetNameInput.trim(), {
        search,
        itemType,
        categoryId,
        status: statusFilter,
        minPrice,
        maxPrice,
        sortBy: sortBy ?? 'name',
        sortDir,
      });
      setPresetNameInput('');
      setSavingPresetOpen(false);
      await loadProducts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save filter preset.');
    }
  };

  const handleApplyPreset = (preset: SavedFilter) => {
    const f = preset.filterJson;
    setSearch(String(f.search ?? ''));
    setItemType((f.itemType as ProductItemType | 'all') ?? 'all');
    setCategoryId(String(f.categoryId ?? 'all'));
    setStatusFilter((f.status as 'active' | 'inactive' | 'all') ?? 'active');
    setMinPrice(String(f.minPrice ?? ''));
    setMaxPrice(String(f.maxPrice ?? ''));
    setSortBy((f.sortBy as ProductQueryParams['sortBy']) ?? 'name');
    setSortDir((f.sortDir as 'asc' | 'desc') ?? 'asc');
    setPage(1);
  };

  const handleClearFilters = () => {
    setSearch('');
    setItemType('all');
    setCategoryId('all');
    setStatusFilter('active');
    setMinPrice('');
    setMaxPrice('');
    setSortBy('name');
    setSortDir('asc');
    setPage(1);
  };

  const handleExportCsv = async () => {
    const all = await repo.queryProducts(snapshot.business.id, {
      search,
      itemType,
      categoryId,
      status: statusFilter,
      minPrice,
      maxPrice,
      sortBy,
      sortDir,
      page: 1,
      pageSize: 1000,
    });
    exportRowsToCsv(
      `${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}-catalog.csv`,
      ['Type', 'SKU', 'Name', 'Category', 'Unit', 'Default Price', 'Default Cost', 'Status'],
      all.items.map((item) => {
        const cat = snapshot.categories.find((c) => c.id === item.categoryId)?.name ?? '';
        const unit = snapshot.units.find((u) => u.id === item.unitId)?.symbol ?? '';
        return [
          item.itemType,
          item.sku,
          item.name,
          cat,
          unit,
          item.defaultPrice,
          item.defaultCost,
          item.isActive ? 'Active' : 'Inactive',
        ];
      }),
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Products &amp; Services</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Industry-agnostic catalog for physical products and professional services without mandatory stock tracking.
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
            onClick={() => { setEditingProduct(null); setModalOpen(true); }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            New Item
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-4 relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              placeholder="Search name, SKU, or description..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-3 py-2 text-xs"
            />
          </div>
          <div className="md:col-span-2">
            <select
              aria-label="Filter by item type"
              value={itemType}
              onChange={(e) => { setItemType(e.target.value as ProductItemType | 'all'); setPage(1); }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="all">Products &amp; Services</option>
              <option value="product">Products Only</option>
              <option value="service">Services Only</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <select
              aria-label="Filter by category"
              value={categoryId}
              onChange={(e) => { setCategoryId(e.target.value); setPage(1); }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="all">All Categories</option>
              {snapshot.categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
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
          <div className="md:col-span-2 flex items-center gap-2">
            <select
              aria-label="Sort catalog"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [col, dir] = e.target.value.split(':');
                setSortBy(col as ProductQueryParams['sortBy']);
                setSortDir(dir as 'asc' | 'desc');
              }}
              className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
            >
              <option value="name:asc">Name (A–Z)</option>
              <option value="defaultPrice:desc">Price (High–Low)</option>
              <option value="defaultPrice:asc">Price (Low–High)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-2">
            <label htmlFor="prod-min-price" className="text-slate-500 dark:text-slate-400">Price range:</label>
            <input
              id="prod-min-price"
              type="number"
              min="0"
              step="0.01"
              value={minPrice}
              onChange={(e) => { setMinPrice(e.target.value); setPage(1); }}
              placeholder="Min"
              className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs tabular-nums-mono"
            />
            <span className="text-slate-400">–</span>
            <input
              id="prod-max-price"
              type="number"
              min="0"
              step="0.01"
              value={maxPrice}
              onChange={(e) => { setMaxPrice(e.target.value); setPage(1); }}
              placeholder="Max"
              className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs tabular-nums-mono"
            />
          </div>
          <button
            type="button"
            onClick={handleClearFilters}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            Clear
          </button>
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
                      await loadProducts();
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
                aria-label="Catalog filter preset name"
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

      {/* Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading catalog...</div>
        ) : !result || result.items.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">No matching products or services</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Add a product or service item to build your business catalog.
            </p>
            <button
              type="button"
              onClick={() => { setEditingProduct(null); setModalOpen(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-medium text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              New Product / Service
            </button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Item</th>
                    <th className="py-2.5 px-4 font-medium">Type</th>
                    <th className="py-2.5 px-4 font-medium">Category</th>
                    <th className="py-2.5 px-4 font-medium">Unit</th>
                    <th className="py-2.5 px-4 font-medium text-right">Default Price</th>
                    <th className="py-2.5 px-4 font-medium text-right">Default Cost</th>
                    <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {result.items.map((item) => {
                    const cat = snapshot.categories.find((c) => c.id === item.categoryId)?.name ?? '—';
                    const unit = snapshot.units.find((u) => u.id === item.unitId)?.symbol ?? '—';
                    return (
                      <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{item.name}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {item.sku ? <span className="tabular-nums-mono">{item.sku} · </span> : null}
                            {item.description || 'No description'}
                            {(item.defaultTaxRateIds?.length ?? (item.defaultTaxRateId ? 1 : 0)) > 0 ? (
                              <span className="ml-1.5 text-blue-600 dark:text-blue-400">
                                · {(item.defaultTaxRateIds?.length ?? 1)} default tax
                                {(item.defaultTaxRateIds?.length ?? 1) === 1 ? '' : 'es'}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-600 dark:text-slate-300">{item.itemType}</td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{cat}</td>
                        <td className="py-3 px-4 tabular-nums-mono text-slate-600 dark:text-slate-300">{unit}</td>
                        <td className="py-3 px-4 text-right tabular-nums-mono font-medium text-slate-900 dark:text-slate-100">
                          {formatCurrency(item.defaultPrice, snapshot.business.defaultCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums-mono text-slate-600 dark:text-slate-300">
                          {formatCurrency(item.defaultCost, snapshot.business.defaultCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              aria-label={`Edit ${item.name}`}
                              onClick={() => { setEditingProduct(item); setModalOpen(true); }}
                              className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Archive ${item.name}`}
                              onClick={() => setConfirmDelete(item)}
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

      {modalOpen ? (
        <ProductFormModal
          product={editingProduct}
          repo={repo}
          snapshot={snapshot}
          onClose={() => setModalOpen(false)}
          onRefreshSnapshot={onRefreshSnapshot}
          onSave={async (input) => {
            await repo.saveProduct(snapshot.business.id, input, editingProduct?.id);
            setModalOpen(false);
            await loadProducts();
          }}
        />
      ) : null}

      {confirmDelete ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Archive Catalog Item</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Archive <strong>{confirmDelete.name}</strong>? Historical issued document snapshots remain untouched.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  await repo.deleteProduct(snapshot.business.id, confirmDelete.id);
                  setConfirmDelete(null);
                  await loadProducts();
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

const ProductFormModal: React.FC<{
  product: Product | null;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onClose: () => void;
  onRefreshSnapshot: () => Promise<void>;
  onSave: (input: ProductInput) => Promise<void>;
}> = ({ product, repo, snapshot, onClose, onRefreshSnapshot, onSave }) => {
  const [itemType, setItemType] = useState<ProductItemType>(product?.itemType ?? 'product');
  const [name, setName] = useState(product?.name ?? '');
  const [sku, setSku] = useState(product?.sku ?? '');
  const [description, setDescription] = useState(product?.description ?? '');
  const [categoryId, setCategoryId] = useState(product?.categoryId ?? '');
  const [unitId, setUnitId] = useState(product?.unitId ?? snapshot.units[0]?.id ?? '');
  const [defaultPrice, setDefaultPrice] = useState(product?.defaultPrice ?? '0');
  const [defaultCost, setDefaultCost] = useState(product?.defaultCost ?? '0');
  const [defaultTaxRateIds, setDefaultTaxRateIds] = useState<string[]>(() => {
    if (product?.defaultTaxRateIds && product.defaultTaxRateIds.length > 0) {
      return product.defaultTaxRateIds;
    }
    return product?.defaultTaxRateId ? [product.defaultTaxRateId] : [];
  });
  const [isActive, setIsActive] = useState(product?.isActive ?? true);
  const [similarItems, setSimilarItems] = useState<Product[]>([]);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Non-blocking similarity warning check
  useEffect(() => {
    const trimmed = name.trim();
    if (trimmed.length < 3 && !sku.trim()) {
      setSimilarItems([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const matches = await repo.findSimilarProducts(snapshot.business.id, trimmed, sku, product?.id);
        if (!cancelled) setSimilarItems(matches);
      } catch {
        if (!cancelled) setSimilarItems([]);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [name, sku, repo, snapshot.business.id, product?.id]);

  const handleCreateCategory = async () => {
    if (!newCategoryName.trim()) return;
    const created = await repo.createCategory(snapshot.business.id, newCategoryName.trim());
    setNewCategoryName('');
    setCategoryId(created.id);
    await onRefreshSnapshot();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      await onSave({
        itemType,
        name,
        sku: sku || null,
        description: description || null,
        categoryId: categoryId || null,
        unitId: unitId || null,
        defaultPrice: defaultPrice || '0',
        defaultCost: defaultCost || '0',
        defaultTaxRateId: defaultTaxRateIds[0] ?? null,
        defaultTaxRateIds,
        isActive,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save item.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 my-8">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {product ? 'Edit Product / Service' : 'New Product / Service'}
          </h2>
          <button type="button" aria-label="Close modal" onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => setItemType('product')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                  itemType === 'product' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs' : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Physical Product
              </button>
              <button
                type="button"
                onClick={() => setItemType('service')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                  itemType === 'service' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs' : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Service
              </button>
            </div>
            <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
              Active
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Item Name *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">SKU / Code</label>
              <input
                type="text"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono"
              />
            </div>
          </div>

          {/* Non-blocking similarity warning */}
          {similarItems.length > 0 ? (
            <div role="status" className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 p-3 text-xs text-amber-900 dark:text-amber-100 space-y-1">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Similar existing catalog item(s) detected (you can still save manually):
              </div>
              <ul className="pl-5 list-disc text-[11px] space-y-0.5">
                {similarItems.slice(0, 3).map((m) => (
                  <li key={m.id}>
                    {m.name} {m.sku ? `(${m.sku})` : ''} — {m.itemType}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Category</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="">Uncategorized</option>
                {snapshot.categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  type="text"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="Quick add category..."
                  className="flex-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px]"
                />
                <button
                  type="button"
                  onClick={handleCreateCategory}
                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Add
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Unit</label>
              <select
                value={unitId}
                onChange={(e) => setUnitId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="">None</option>
                {snapshot.units.map((u) => (
                  <option key={u.id} value={u.id}>{u.name} ({u.symbol})</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Default Selling Price ({snapshot.business.defaultCurrency})
              </label>
              <input
                type="number"
                step="0.0001"
                min="0"
                required
                value={defaultPrice}
                onChange={(e) => setDefaultPrice(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Default Cost ({snapshot.business.defaultCurrency})
              </label>
              <input
                type="number"
                step="0.0001"
                min="0"
                required
                value={defaultCost}
                onChange={(e) => setDefaultCost(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono"
              />
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Default Tax Rates (0, 1, 2, 3+ supported)
                </label>
                {defaultTaxRateIds.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setDefaultTaxRateIds([])}
                    className="text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                  >
                    Clear ({defaultTaxRateIds.length})
                  </button>
                ) : null}
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-2.5 flex flex-wrap gap-2">
                {snapshot.taxRates.filter((t) => t.isActive || defaultTaxRateIds.includes(t.id)).length === 0 ? (
                  <span className="text-[11px] text-slate-400">No active tax rates configured in Settings.</span>
                ) : (
                  snapshot.taxRates
                    .filter((t) => t.isActive || defaultTaxRateIds.includes(t.id))
                    .sort((a, b) => a.calculationOrder - b.calculationOrder)
                    .map((t) => {
                      const selected = defaultTaxRateIds.includes(t.id);
                      return (
                        <label
                          key={t.id}
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs cursor-pointer transition-colors ${
                            selected
                              ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 font-medium'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={(e) => {
                              setDefaultTaxRateIds((prev) =>
                                e.target.checked
                                  ? [...prev, t.id]
                                  : prev.filter((id) => id !== t.id),
                              );
                            }}
                          />
                          <span>
                            {t.code} ({Number(t.ratePercent)}% {t.taxType})
                          </span>
                        </label>
                      );
                    })
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Leave all unchecked to fall back to the business default tax or zero tax when added to a document.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Description</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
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
              {saving ? 'Saving...' : 'Save Item'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
