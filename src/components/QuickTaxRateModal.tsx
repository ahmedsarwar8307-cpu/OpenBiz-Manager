import React, { useState } from 'react';
import { Plus, Settings, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { validateTaxRateInput } from '../lib/validation';
import type { TaxCategory, TaxableBase, TaxRate, TaxType } from '../types/openbiz';

interface QuickTaxRateModalProps {
  businessId: string;
  lineIndex: number;
  existingTaxRates: TaxRate[];
  repo: OpenBizRepository;
  onClose: () => void;
  onCreated: (created: TaxRate, applyToLine: boolean) => Promise<void>;
  onOpenSettings?: () => void;
}

export const QuickTaxRateModal: React.FC<QuickTaxRateModalProps> = ({
  businessId,
  lineIndex,
  existingTaxRates,
  repo,
  onClose,
  onCreated,
  onOpenSettings,
}) => {
  const [taxName, setTaxName] = useState('');
  const [taxCode, setTaxCode] = useState('');
  const [taxPercent, setTaxPercent] = useState('');
  const [taxCategory, setTaxCategory] = useState<TaxCategory>('additional');
  const [taxType, setTaxType] = useState<TaxType>('exclusive');
  const [taxableBase, setTaxableBase] = useState<TaxableBase>('line_net');
  const [taxOrder, setTaxOrder] = useState(String((existingTaxRates.length + 1) * 10));
  const [precedingTaxIds, setPrecedingTaxIds] = useState<string[]>([]);
  const [taxDefault, setTaxDefault] = useState(false);
  const [applyToLine, setApplyToLine] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const isWithholding = taxCategory === 'withholding' || taxType === 'withholding';
    const isZero = taxCategory === 'zero_rated' || taxCategory === 'exempt';
    const payload = {
      name: taxName.trim(),
      code: taxCode.trim().toUpperCase(),
      ratePercent: isZero ? '0' : taxPercent.trim() || '0',
      taxCategory,
      taxType: isWithholding ? ('withholding' as TaxType) : taxType,
      taxableBase,
      calculationOrder: Math.max(1, Math.round(Number(taxOrder) || 10)),
      precedingTaxIds: taxableBase === 'preceding_specific' ? precedingTaxIds : [],
      isCompound: taxableBase === 'gross_with_preceding',
      isWithholding,
      isDefault: taxDefault,
      isActive: true,
    };

    const validation = validateTaxRateInput(payload, existingTaxRates);
    setFieldErrors(validation.fieldErrors);
    if (!validation.isValid) {
      setError(validation.summaryErrors.join(' '));
      return;
    }

    setSaving(true);
    try {
      const created = await repo.upsertTaxRate(businessId, payload);
      await onCreated(created, applyToLine);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create tax rate.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/70 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        noValidate
        className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Create Custom Tax Rate
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Saves to Currency &amp; Taxes and immediately refreshes line tax options.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close custom tax modal"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          {error ? (
            <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-3 py-2 text-red-700 dark:text-red-300">
              {error}
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1 sm:col-span-2">
              <span className="font-medium text-slate-700 dark:text-slate-300">Custom Tax Name *</span>
              <input
                type="text"
                value={taxName}
                onChange={(e) => setTaxName(e.target.value)}
                placeholder="e.g., Provincial Service Levy"
                className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs ${
                  fieldErrors.name ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                }`}
              />
              {fieldErrors.name ? <p className="text-[11px] text-red-600">{fieldErrors.name}</p> : null}
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-slate-700 dark:text-slate-300">Custom Tax Code *</span>
              <input
                type="text"
                value={taxCode}
                onChange={(e) => setTaxCode(e.target.value.toUpperCase())}
                placeholder="e.g., PSL-5"
                className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs uppercase ${
                  fieldErrors.code ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                }`}
              />
              {fieldErrors.code ? <p className="text-[11px] text-red-600">{fieldErrors.code}</p> : null}
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-slate-700 dark:text-slate-300">Rate % *</span>
              <input
                type="number"
                step="0.0001"
                min="0"
                max="100"
                disabled={taxCategory === 'zero_rated' || taxCategory === 'exempt'}
                value={taxCategory === 'zero_rated' || taxCategory === 'exempt' ? '0' : taxPercent}
                onChange={(e) => setTaxPercent(e.target.value)}
                placeholder="e.g., 5"
                className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono disabled:opacity-60 ${
                  fieldErrors.ratePercent ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                }`}
              />
              {fieldErrors.ratePercent ? <p className="text-[11px] text-red-600">{fieldErrors.ratePercent}</p> : null}
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-slate-700 dark:text-slate-300">Category</span>
              <select
                value={taxCategory}
                onChange={(e) => {
                  const next = e.target.value as TaxCategory;
                  setTaxCategory(next);
                  if (next === 'withholding') setTaxType('withholding');
                  else if (taxType === 'withholding') setTaxType('exclusive');
                  if (next === 'zero_rated' || next === 'exempt') setTaxPercent('0');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="standard">Standard</option>
                <option value="vat_gst">VAT / GST</option>
                <option value="service">Service Tax</option>
                <option value="additional">Additional / Surcharge</option>
                <option value="withholding">Withholding Deduction</option>
                <option value="zero_rated">Zero-Rated (0%)</option>
                <option value="exempt">Exempt (0%)</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-slate-700 dark:text-slate-300">Behavior</span>
              <select
                value={taxType}
                disabled={taxCategory === 'withholding'}
                onChange={(e) => {
                  const next = e.target.value as TaxType;
                  setTaxType(next);
                  if (next === 'withholding') {
                    setTaxCategory('withholding');
                  } else if (next === 'inclusive') {
                    setTaxableBase('line_net');
                    setPrecedingTaxIds([]);
                  }
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs disabled:opacity-60"
              >
                <option value="exclusive">Exclusive (Added)</option>
                <option value="inclusive">Inclusive (Backed Out)</option>
                <option value="withholding">Withholding (Deducted)</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-slate-700 dark:text-slate-300">Taxable Base</span>
              <select
                value={taxType === 'inclusive' ? 'line_net' : taxableBase}
                disabled={taxType === 'inclusive'}
                onChange={(e) => setTaxableBase(e.target.value as TaxableBase)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs disabled:opacity-60"
              >
                <option value="line_net">Line Net Subtotal</option>
                <option value="gross_with_preceding">Compound (Subtotal + Preceding Taxes)</option>
                <option value="preceding_specific">Specific Preceding Taxes + Net</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-slate-700 dark:text-slate-300">Calculation Order</span>
              <input
                type="number"
                min={1}
                step={1}
                value={taxOrder}
                onChange={(e) => setTaxOrder(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono"
              />
            </label>
          </div>

          {taxableBase === 'preceding_specific' && taxType !== 'inclusive' ? (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-1.5">
              <div className="font-medium text-slate-700 dark:text-slate-300">
                Preceding Non-Withholding Taxes (Order &lt; {Math.max(1, Math.round(Number(taxOrder) || 10))})
              </div>
              <div className="flex flex-wrap gap-3">
                {existingTaxRates
                  .filter(
                    (t) =>
                      !t.isWithholding &&
                      t.taxType !== 'withholding' &&
                      t.taxCategory !== 'withholding' &&
                      t.calculationOrder < Math.max(1, Math.round(Number(taxOrder) || 10)),
                  )
                  .map((t) => (
                    <label key={t.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={precedingTaxIds.includes(t.id)}
                        onChange={(e) =>
                          setPrecedingTaxIds((prev) =>
                            e.target.checked ? [...prev, t.id] : prev.filter((id) => id !== t.id),
                          )
                        }
                      />
                      <span>
                        #{t.calculationOrder} {t.code} ({Number(t.ratePercent)}%)
                      </span>
                    </label>
                  ))}
              </div>
              {fieldErrors.precedingTaxIds ? (
                <p className="text-[11px] text-red-600">{fieldErrors.precedingTaxIds}</p>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-4 pt-1 text-slate-700 dark:text-slate-300">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={taxDefault} onChange={(e) => setTaxDefault(e.target.checked)} />
              <span>Set as default tax</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={applyToLine} onChange={(e) => setApplyToLine(e.target.checked)} />
              <span>Apply to Line {lineIndex + 1} immediately</span>
            </label>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2">
          {onOpenSettings ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              <Settings className="h-3.5 w-3.5" />
              Open Settings → Currency &amp; Taxes
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save Custom Tax'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
