import React from 'react';
import Decimal from 'decimal.js';
import { Plus, Settings, X } from 'lucide-react';
import { formatCurrency } from '../lib/currency';
import type {
  RoundingMode,
  SalesLineItemTax,
  SalesLineItemTaxInput,
  TaxRate,
  TaxType,
} from '../types/openbiz';

export function taxRateToLineTaxInput(tax: TaxRate): SalesLineItemTaxInput {
  return {
    taxRateId: tax.id,
    taxName: tax.name,
    taxCode: tax.code,
    taxCategory: tax.taxCategory,
    taxType: tax.taxType,
    taxableBase: tax.taxableBase,
    ratePercent: tax.ratePercent,
    calculationOrder: tax.calculationOrder,
    precedingTaxIds: tax.precedingTaxIds ?? [],
    isCompound: tax.isCompound,
    isWithholding: tax.isWithholding,
  };
}

export function resolveInitialLineTaxes(
  item: {
    taxes?: SalesLineItemTax[];
    taxRateId?: string | null;
    taxRateName?: string | null;
    taxType: TaxType;
    taxRatePercent: string;
  },
  allTaxRates: TaxRate[],
): SalesLineItemTaxInput[] {
  if (item.taxes && item.taxes.length > 0) {
    return item.taxes.map((t) => ({
      taxRateId: t.taxRateId ?? null,
      taxName: t.taxName,
      taxCode: t.taxCode ?? null,
      taxCategory: t.taxCategory,
      taxType: t.taxType,
      taxableBase: t.taxableBase,
      ratePercent: t.ratePercent,
      calculationOrder: t.calculationOrder,
      precedingTaxIds: t.precedingTaxIds ?? [],
      isCompound: t.isCompound,
      isWithholding: t.isWithholding,
    }));
  }
  const pct = new Decimal(item.taxRatePercent || 0);
  const hasExplicitLegacy =
    Boolean(item.taxRateId) ||
    pct.gt(0) ||
    item.taxType === 'withholding' ||
    Boolean(item.taxRateName && item.taxRateName.trim() && item.taxRateName !== 'No Tax');

  if (!hasExplicitLegacy) {
    return [];
  }

  const matched = item.taxRateId ? allTaxRates.find((t) => t.id === item.taxRateId) : undefined;
  if (matched) {
    return [taxRateToLineTaxInput(matched)];
  }
  const isWht = item.taxType === 'withholding';
  return [
    {
      taxRateId: item.taxRateId ?? null,
      taxName: item.taxRateName?.trim() || (isWht ? 'Withholding Tax' : 'Tax'),
      taxCode: null,
      taxCategory: isWht ? 'withholding' : pct.eq(0) ? 'zero_rated' : 'standard',
      taxType: item.taxType,
      taxableBase: 'line_net',
      ratePercent: pct.toString(),
      calculationOrder: 10,
      precedingTaxIds: [],
      isCompound: false,
      isWithholding: isWht,
    },
  ];
}

export function syncLineLegacyTaxFields(taxes: SalesLineItemTaxInput[]): {
  taxes: SalesLineItemTaxInput[];
  taxRateId: string | null;
  taxRateName: string | null;
  taxType: TaxType;
  taxRatePercent: string;
} {
  const ordered = [...taxes].sort(
    (a, b) => (a.calculationOrder ?? 10) - (b.calculationOrder ?? 10),
  );
  const first = ordered[0] ?? null;
  const summaryName =
    ordered.length > 1
      ? ordered.map((t) => `${t.taxCode || t.taxName} (${Number(t.ratePercent)}%)`).join(' + ')
      : first?.taxName ?? 'No Tax';
  return {
    taxes: ordered,
    taxRateId: first?.taxRateId ?? null,
    taxRateName: summaryName,
    taxType: first?.taxType ?? 'exclusive',
    taxRatePercent: first?.ratePercent ?? '0',
  };
}

interface LineTaxesEditorProps {
  lineIndex: number;
  taxes: SalesLineItemTaxInput[];
  activeTaxRates: TaxRate[];
  calculatedTaxes?: SalesLineItemTax[];
  transactionCurrency: string;
  decimalPlacesOverride?: number | null;
  roundingMode: RoundingMode;
  error?: string;
  canManageTaxRates?: boolean;
  onQuickCreateTax?: (lineIndex: number) => void;
  onManageTaxRates?: () => void;
  onChangeTaxes: (nextTaxes: SalesLineItemTaxInput[]) => void;
}

export const LineTaxesEditor: React.FC<LineTaxesEditorProps> = ({
  lineIndex,
  taxes,
  activeTaxRates,
  calculatedTaxes,
  transactionCurrency,
  decimalPlacesOverride,
  roundingMode,
  error,
  canManageTaxRates = true,
  onQuickCreateTax,
  onManageTaxRates,
  onChangeTaxes,
}) => {
  const sortedActive = [...activeTaxRates].sort(
    (a, b) => a.calculationOrder - b.calculationOrder || a.name.localeCompare(b.name),
  );

  const selectedIds = new Set(taxes.map((t) => t.taxRateId).filter(Boolean));
  const availableToAdd = sortedActive.filter((t) => !selectedIds.has(t.id));

  const handleAddTax = (taxId: string) => {
    if (!taxId) return;
    const rate = sortedActive.find((t) => t.id === taxId);
    if (!rate) return;
    onChangeTaxes([...taxes, taxRateToLineTaxInput(rate)]);
  };

  const handleRemoveTax = (idx: number) => {
    onChangeTaxes(taxes.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-1.5 pt-1 border-t border-slate-200/70 dark:border-slate-800/70">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
          Taxes ({taxes.length === 0 ? '0% — No Tax' : `${taxes.length} applied in calculation order`})
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {taxes.length > 0 ? (
            <button
              type="button"
              onClick={() => onChangeTaxes([])}
              className="text-[11px] font-medium text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400"
            >
              Clear taxes (0%)
            </button>
          ) : null}
          <select
            aria-label={`Add tax rate to line ${lineIndex + 1}`}
            value=""
            onChange={(e) => handleAddTax(e.target.value)}
            disabled={availableToAdd.length === 0}
            className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] text-slate-900 dark:text-slate-100 disabled:opacity-50"
          >
            <option value="">
              {availableToAdd.length === 0 ? 'All active taxes applied' : '+ Add tax rate...'}
            </option>
            {availableToAdd.map((t) => (
              <option key={t.id} value={t.id}>
                #{t.calculationOrder} {t.code} — {t.name} ({Number(t.ratePercent)}%{' '}
                {t.isWithholding
                  ? 'Withholding'
                  : t.taxCategory === 'zero_rated'
                    ? 'Zero-Rated'
                    : t.taxCategory === 'exempt'
                      ? 'Exempt'
                      : t.taxType}
                {t.taxableBase !== 'line_net' ? ', Compound' : ''})
              </option>
            ))}
          </select>
          {onQuickCreateTax && canManageTaxRates ? (
            <button
              type="button"
              onClick={() => onQuickCreateTax(lineIndex)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Plus className="h-3 w-3" />
              Custom Tax
            </button>
          ) : null}
          {onManageTaxRates ? (
            <button
              type="button"
              onClick={onManageTaxRates}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              <Settings className="h-3 w-3" />
              Manage Tax Rates
            </button>
          ) : null}
        </div>
      </div>

      {taxes.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {taxes.map((t, tIdx) => {
            const calcTax = calculatedTaxes?.[tIdx];
            const isWht = Boolean(t.isWithholding || t.taxType === 'withholding' || t.taxCategory === 'withholding');
            const isZero = t.taxCategory === 'zero_rated' || t.taxCategory === 'exempt';
            return (
              <div
                key={`${t.taxRateId || t.taxName}-${tIdx}`}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
                  isWht
                    ? 'border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                    : isZero
                      ? 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                      : 'border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200'
                }`}
              >
                <span className="font-semibold">
                  {t.taxCode || t.taxName} ({Number(t.ratePercent)}%)
                </span>
                <span className="opacity-75">
                  {isWht
                    ? 'WHT'
                    : t.taxCategory === 'zero_rated'
                      ? 'Zero-Rated'
                      : t.taxCategory === 'exempt'
                        ? 'Exempt'
                        : t.taxType === 'inclusive'
                          ? 'Incl'
                          : 'Excl'}
                  {t.isCompound || t.taxableBase === 'gross_with_preceding' || t.taxableBase === 'preceding_specific'
                    ? ' · Compound'
                    : ''}
                </span>
                {calcTax ? (
                  <span className="tabular-nums-mono font-medium">
                    {formatCurrency(calcTax.taxAmount, transactionCurrency, {
                      decimalPlacesOverride,
                      roundingMode,
                    })}
                  </span>
                ) : null}
                <button
                  type="button"
                  aria-label={`Remove ${t.taxName} from line ${lineIndex + 1}`}
                  onClick={() => handleRemoveTax(tIdx)}
                  className="ml-0.5 rounded p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      {error ? <p className="text-[11px] text-red-600 dark:text-red-400">{error}</p> : null}
    </div>
  );
};
