import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';

export interface PickerOption {
  id: string;
  label: string;
  sublabel?: string;
}

interface SearchableRecordPickerProps {
  value: string;
  selectedLabel?: string | null;
  onChange: (id: string, option?: PickerOption) => void;
  onSearch: (
    search: string,
    page: number,
  ) => Promise<{
    items: PickerOption[];
    total: number;
    page: number;
    totalPages: number;
  }>;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  error?: string | null;
  allowClear?: boolean;
  clearLabel?: string;
  ariaLabel?: string;
  className?: string;
}

export const SearchableRecordPicker: React.FC<SearchableRecordPickerProps> = ({
  value,
  selectedLabel,
  onChange,
  onSearch,
  placeholder = 'Select record...',
  searchPlaceholder = 'Search...',
  emptyText = 'No matching records found.',
  disabled = false,
  error = null,
  allowClear = false,
  clearLabel = 'None / Clear selection',
  ariaLabel,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [results, setResults] = useState<{
    items: PickerOption[];
    total: number;
    page: number;
    totalPages: number;
  }>({ items: [], total: 0, page: 1, totalPages: 1 });
  const [cachedLabel, setCachedLabel] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;

  const runSearch = useCallback(async (q: string, p: number) => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await onSearchRef.current(q, p);
      setResults(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load options.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      runSearch(query, page);
    }, query ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [open, query, page, runSearch]);

  useEffect(() => {
    if (!open) return;
    searchInputRef.current?.focus();
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  useEffect(() => {
    if (!value) {
      setCachedLabel(null);
    }
  }, [value]);

  const displayedLabel = value ? selectedLabel || cachedLabel || value : placeholder;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel || placeholder}
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
          if (!open) {
            setPage(1);
          }
        }}
        className={`w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors disabled:opacity-50 ${
          error
            ? 'border-red-500 dark:border-red-500 bg-white dark:bg-slate-950'
            : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:border-slate-300 dark:hover:border-slate-600'
        }`}
      >
        <span className={`truncate ${value ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>
          {displayedLabel}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {allowClear && value && !disabled ? (
            <span
              role="button"
              tabIndex={0}
              aria-label="Clear selection"
              onClick={(e) => {
                e.stopPropagation();
                setCachedLabel(null);
                onChange('', undefined);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  setCachedLabel(null);
                  onChange('', undefined);
                }
              }}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="h-3 w-3" />
            </span>
          ) : null}
          <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
        </span>
      </button>

      {error ? <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">{error}</p> : null}

      {open ? (
        <div className="absolute left-0 right-0 z-50 mt-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
          <div className="p-2 border-b border-slate-200 dark:border-slate-800">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder={searchPlaceholder}
                className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
          </div>

          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
            {allowClear ? (
              <button
                type="button"
                onClick={() => {
                  setCachedLabel(null);
                  onChange('', undefined);
                  setOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/70"
              >
                {clearLabel}
              </button>
            ) : null}

            {loading ? (
              <div className="px-3 py-4 text-center text-xs text-slate-500">Searching...</div>
            ) : loadError ? (
              <div className="px-3 py-3 text-center text-xs text-red-600 dark:text-red-400">{loadError}</div>
            ) : results.items.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-slate-500">{emptyText}</div>
            ) : (
              results.items.map((item) => {
                const isSelected = item.id === value;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setCachedLabel(item.label);
                      onChange(item.id, item);
                      setOpen(false);
                    }}
                    className={`w-full px-3 py-2 text-left text-xs transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/80 ${
                      isSelected ? 'bg-blue-50/70 dark:bg-blue-950/40' : ''
                    }`}
                  >
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{item.label}</div>
                    {item.sublabel ? (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{item.sublabel}</div>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between px-2.5 py-1.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              {results.total} match{results.total === 1 ? '' : 'es'} · Page {results.page}/{results.totalPages}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={results.page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
                className="rounded border border-slate-200 dark:border-slate-700 p-1 disabled:opacity-35 hover:bg-white dark:hover:bg-slate-900"
              >
                <ChevronLeft className="h-3 w-3" />
              </button>
              <button
                type="button"
                disabled={results.page >= results.totalPages || loading}
                onClick={() => setPage((p) => Math.min(results.totalPages, p + 1))}
                aria-label="Next page"
                className="rounded border border-slate-200 dark:border-slate-700 p-1 disabled:opacity-35 hover:bg-white dark:hover:bg-slate-900"
              >
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
