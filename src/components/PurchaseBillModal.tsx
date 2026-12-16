import React, { useEffect, useMemo, useState } from 'react';
import Decimal from 'decimal.js';
import { Lock, Plus, Trash2, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { CURRENCIES, formatCurrency } from '../lib/currency';
import { calculatePurchaseBillTotals } from '../lib/salesMath';
import { validatePurchaseBillForm } from '../lib/validation';
import {
  LineTaxesEditor,
  resolveInitialLineTaxes,
  syncLineLegacyTaxFields,
  taxRateToLineTaxInput,
} from './LineTaxesEditor';
import type {
  BusinessWorkspaceSnapshot,
  DiscountType,
  Party,
  Product,
  ProductItemType,
  PurchaseBill,
  PurchaseBillInput,
  PurchaseBillLineItemInput,
  SalesLineItemTaxInput,
  TaxRate,
} from '../types/openbiz';

interface PurchaseBillModalProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  existingBill?: PurchaseBill | null;
  onClose: () => void;
  onSaved: (saved: PurchaseBill, issuedNow: boolean) => Promise<void>;
}

function addDays(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return dateIso;
  d.setUTCDate(d.getUTCDate() + Math.max(0, days));
  return d.toISOString().slice(0, 10);
}

function makeBlankBillLine(defaultTaxes: TaxRate[]): PurchaseBillLineItemInput {
  const synced = syncLineLegacyTaxFields(defaultTaxes.map(taxRateToLineTaxInput));
  return {
    productId: null,
    itemType: 'product',
    sku: null,
    description: '',
    quantity: '1',
    unitId: null,
    unitSymbol: 'pcs',
    unitCost: '0',
    discountType: 'none',
    discountValue: '0',
    ...synced,
  };
}

export const PurchaseBillModal: React.FC<PurchaseBillModalProps> = ({
  repo,
  snapshot,
  existingBill,
  onClose,
  onSaved,
}) => {
  const today = new Date().toISOString().slice(0, 10);
  const activeTaxRates = useMemo(
    () =>
      snapshot.taxRates
        .filter((t) => t.isActive)
        .sort((a, b) => a.calculationOrder - b.calculationOrder || a.name.localeCompare(b.name)),
    [snapshot.taxRates],
  );
  const defaultTaxes = useMemo(
    () => activeTaxRates.filter((t) => t.isDefault),
    [activeTaxRates],
  );

  const [vendors, setVendors] = useState<Party[]>([]);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [loadingMaster, setLoadingMaster] = useState(true);

  const [partyId, setPartyId] = useState(existingBill?.partyId ?? '');
  const [vendorBillNumber, setVendorBillNumber] = useState(existingBill?.vendorBillNumber ?? '');
  const [issueDate, setIssueDate] = useState(existingBill?.issueDate ?? today);
  const [dueDate, setDueDate] = useState(existingBill?.dueDate ?? addDays(today, 30));
  const [transactionCurrency, setTransactionCurrency] = useState(
    existingBill?.transactionCurrency ?? snapshot.business.defaultCurrency,
  );
  const [exchangeRate, setExchangeRate] = useState(existingBill?.exchangeRate ?? '1');
  const [notes, setNotes] = useState(existingBill?.notes ?? '');
  const [terms, setTerms] = useState(existingBill?.terms ?? '');
  const [items, setItems] = useState<PurchaseBillLineItemInput[]>(() =>
    existingBill && existingBill.items.length > 0
      ? existingBill.items.map((it) => {
          const taxes = resolveInitialLineTaxes(it, snapshot.taxRates);
          return {
            productId: it.productId,
            itemType: it.itemType,
            sku: it.sku,
            description: it.description,
            quantity: it.quantity,
            unitId: it.unitId,
            unitSymbol: it.unitSymbol,
            unitCost: it.unitCost,
            discountType: it.discountType,
            discountValue: it.discountValue,
            ...syncLineLegacyTaxFields(taxes),
          };
        })
      : [makeBlankBillLine(defaultTaxes)],
  );

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [summaryErrors, setSummaryErrors] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    async function loadLookups() {
      setLoadingMaster(true);
      try {
        const [vendRes, prodRes] = await Promise.all([
          repo.queryParties(snapshot.business.id, { role: 'vendor', status: 'active', pageSize: 200 }),
          repo.queryProducts(snapshot.business.id, { status: 'active', pageSize: 200 }),
        ]);
        if (cancelled) return;
        setVendors(vendRes.items);
        setCatalog(prodRes.items);

        if (!existingBill && !partyId && vendRes.items.length > 0) {
          const first = vendRes.items[0];
          setPartyId(first.id);
          setDueDate(addDays(today, first.paymentTermsDays || 30));
          if (first.defaultCurrency) {
            setTransactionCurrency(first.defaultCurrency);
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load vendors and catalog.');
      } finally {
        if (!cancelled) setLoadingMaster(false);
      }
    }
    loadLookups();
    return () => {
      cancelled = true;
    };
  }, [repo, snapshot.business.id, existingBill, partyId, today]);

  const clearFieldError = (key: string) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleVendorChange = (nextPartyId: string) => {
    setPartyId(nextPartyId);
    clearFieldError('partyId');
    const selected = vendors.find((v) => v.id === nextPartyId);
    if (!selected) return;
    if (!existingBill) {
      setDueDate(addDays(issueDate, selected.paymentTermsDays || 30));
      if (selected.defaultCurrency) {
        setTransactionCurrency(selected.defaultCurrency);
        if (selected.defaultCurrency === snapshot.business.defaultCurrency) {
          setExchangeRate('1');
        }
      }
    }
  };

  const updateLine = (idx: number, patch: Partial<PurchaseBillLineItemInput>) => {
    setItems((prev) => prev.map((line, i) => (i === idx ? { ...line, ...patch } : line)));
  };

  const handleSelectCatalogProduct = (idx: number, prodId: string) => {
    if (!prodId) {
      updateLine(idx, { productId: null });
      return;
    }
    const prod = catalog.find((p) => p.id === prodId);
    if (!prod) return;
    const unit = snapshot.units.find((u) => u.id === prod.unitId);
    const configuredIds =
      prod.defaultTaxRateIds && prod.defaultTaxRateIds.length > 0
        ? prod.defaultTaxRateIds
        : prod.defaultTaxRateId
          ? [prod.defaultTaxRateId]
          : [];
    const prodTaxes = configuredIds
      .map((tid) => activeTaxRates.find((t) => t.id === tid))
      .filter((t): t is TaxRate => Boolean(t));
    const resolvedTaxes = prodTaxes.length > 0 ? prodTaxes : defaultTaxes;
    const synced = syncLineLegacyTaxFields(resolvedTaxes.map(taxRateToLineTaxInput));

    updateLine(idx, {
      productId: prod.id,
      itemType: prod.itemType,
      sku: prod.sku,
      description: prod.name,
      unitId: prod.unitId,
      unitSymbol: unit?.symbol ?? 'pcs',
      unitCost: prod.defaultCost,
      ...synced,
    });
    clearFieldError(`item_${idx}_description`);
    clearFieldError(`item_${idx}_unitCost`);
  };

  const handleChangeLineTaxes = (idx: number, nextTaxes: SalesLineItemTaxInput[]) => {
    updateLine(idx, syncLineLegacyTaxFields(nextTaxes));
  };

  const addLine = () => setItems((prev) => [...prev, makeBlankBillLine(defaultTaxes)]);
  const removeLine = (idx: number) =>
    setItems((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));

  const previewCalc = useMemo(() => {
    try {
      const totals = calculatePurchaseBillTotals({
        items,
        transactionCurrency,
        baseCurrency: snapshot.business.defaultCurrency,
        exchangeRate: transactionCurrency === snapshot.business.defaultCurrency ? '1' : exchangeRate,
        roundingMode: snapshot.settings.roundingMode,
        decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
      });
      return { totals, calcError: null as string | null };
    } catch (err) {
      return {
        totals: null,
        calcError: err instanceof Error ? err.message : 'Check line values.',
      };
    }
  }, [
    items,
    transactionCurrency,
    snapshot.business.defaultCurrency,
    exchangeRate,
    snapshot.settings.roundingMode,
    snapshot.settings.decimalPlacesOverride,
  ]);

  const handleSubmit = async (issueImmediately: boolean) => {
    setError(null);
    const effectiveRate = transactionCurrency === snapshot.business.defaultCurrency ? '1' : exchangeRate;
    const validation = validatePurchaseBillForm({
      partyId,
      issueDate,
      dueDate: dueDate || null,
      transactionCurrency,
      baseCurrency: snapshot.business.defaultCurrency,
      exchangeRate: effectiveRate,
      items,
    });
    if (!validation.isValid) {
      setFieldErrors(validation.fieldErrors);
      setSummaryErrors(validation.summaryErrors);
      return;
    }
    if (previewCalc.calcError) {
      setFieldErrors({});
      setSummaryErrors([previewCalc.calcError]);
      return;
    }

    setFieldErrors({});
    setSummaryErrors([]);
    setSubmitting(true);
    try {
      const payload: PurchaseBillInput = {
        partyId,
        vendorBillNumber: vendorBillNumber.trim() || null,
        issueDate,
        dueDate: dueDate || null,
        transactionCurrency,
        exchangeRate: effectiveRate,
        notes: notes.trim() || null,
        terms: terms.trim() || null,
        items,
      };
      let saved = await repo.savePurchaseBillDraft(snapshot.business.id, payload, existingBill?.id);
      if (issueImmediately) {
        saved = await repo.issuePurchaseBill(snapshot.business.id, saved.id);
      }
      await onSaved(saved, issueImmediately);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save purchase bill.');
    } finally {
      setSubmitting(false);
    }
  };

  const withholdingDec = previewCalc.totals ? new Decimal(previewCalc.totals.withholdingTotal || 0) : new Decimal(0);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="w-full max-w-5xl max-h-[92vh] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {existingBill ? 'Edit Draft Purchase Bill' : 'New Vendor Purchase Bill'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {snapshot.business.name} · Issuing locks bill lines, multi-tax snapshots, vendor snapshot, and creates a vendor payable.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close purchase bill editor"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error ? (
            <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          ) : null}

          {summaryErrors.length > 0 ? (
            <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-xs text-red-700 dark:text-red-300 space-y-1">
              <div className="font-semibold">Please fix the following before saving:</div>
              <ul className="list-disc pl-4 space-y-0.5">
                {summaryErrors.map((msg, i) => (
                  <li key={i}>{msg}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {loadingMaster ? (
            <div className="py-8 text-center text-xs text-slate-500">Loading vendors and catalog...</div>
          ) : vendors.length === 0 ? (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 p-4 text-xs text-amber-900 dark:text-amber-100">
              No active vendors found in {snapshot.business.name}. Add a vendor in Vendors first before creating a purchase bill.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Vendor *</span>
                  <select
                    value={partyId}
                    onChange={(e) => handleVendorChange(e.target.value)}
                    className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 ${
                      fieldErrors.partyId
                        ? 'border-red-500 dark:border-red-500'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <option value="">Select vendor...</option>
                    {vendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.displayName} {v.taxId ? `(${v.taxId})` : ''}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.partyId ? (
                    <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.partyId}</p>
                  ) : null}
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Vendor Invoice / Ref #</span>
                  <input
                    type="text"
                    value={vendorBillNumber}
                    onChange={(e) => setVendorBillNumber(e.target.value)}
                    placeholder="e.g., SUP-4091"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Currency</span>
                  <select
                    value={transactionCurrency}
                    onChange={(e) => {
                      setTransactionCurrency(e.target.value);
                      if (e.target.value === snapshot.business.defaultCurrency) {
                        setExchangeRate('1');
                        clearFieldError('exchangeRate');
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} — {c.name} ({c.decimalPlaces} dec)
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Bill Date *</span>
                  <input
                    type="date"
                    value={issueDate}
                    onChange={(e) => {
                      setIssueDate(e.target.value);
                      clearFieldError('issueDate');
                      clearFieldError('dueDate');
                    }}
                    className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 ${
                      fieldErrors.issueDate
                        ? 'border-red-500 dark:border-red-500'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {fieldErrors.issueDate ? (
                    <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.issueDate}</p>
                  ) : null}
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Due Date</span>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => {
                      setDueDate(e.target.value);
                      clearFieldError('dueDate');
                    }}
                    className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 ${
                      fieldErrors.dueDate
                        ? 'border-red-500 dark:border-red-500'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {fieldErrors.dueDate ? (
                    <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.dueDate}</p>
                  ) : null}
                </label>

                {transactionCurrency !== snapshot.business.defaultCurrency ? (
                  <label className="block space-y-1 sm:col-span-2">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Exchange Rate (1 {transactionCurrency} = ? {snapshot.business.defaultCurrency}) *
                    </span>
                    <input
                      type="number"
                      step="0.000001"
                      min="0.000001"
                      value={exchangeRate}
                      onChange={(e) => {
                        setExchangeRate(e.target.value);
                        clearFieldError('exchangeRate');
                      }}
                      className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono ${
                        fieldErrors.exchangeRate
                          ? 'border-red-500 dark:border-red-500'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    />
                    {fieldErrors.exchangeRate ? (
                      <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.exchangeRate}</p>
                    ) : null}
                  </label>
                ) : null}
              </div>

              {/* Line Items Editor */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">Bill Line Items &amp; Taxes</h3>
                  <button
                    type="button"
                    onClick={addLine}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Line Item
                  </button>
                </div>

                {fieldErrors.items ? (
                  <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.items}</p>
                ) : null}

                <div className="space-y-3">
                  {items.map((line, idx) => {
                    const calcLine = previewCalc.totals?.lines[idx];
                    return (
                      <div
                        key={idx}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-3"
                      >
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                          <label className="md:col-span-4 block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              Catalog Item (loads default cost)
                            </span>
                            <select
                              value={line.productId ?? ''}
                              onChange={(e) => handleSelectCatalogProduct(idx, e.target.value)}
                              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            >
                              <option value="">Custom purchase item</option>
                              {catalog.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.sku ? `[${p.sku}] ` : ''}
                                  {p.name} ({p.itemType})
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="md:col-span-2 block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Type</span>
                            <select
                              value={line.itemType}
                              onChange={(e) => updateLine(idx, { itemType: e.target.value as ProductItemType })}
                              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            >
                              <option value="product">Product</option>
                              <option value="service">Service</option>
                            </select>
                          </label>

                          <label className="md:col-span-5 block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              Description *
                            </span>
                            <input
                              type="text"
                              value={line.description}
                              onChange={(e) => {
                                updateLine(idx, { description: e.target.value });
                                clearFieldError(`item_${idx}_description`);
                              }}
                              placeholder="Material, supply, or vendor service"
                              className={`w-full rounded-md border bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 ${
                                fieldErrors[`item_${idx}_description`]
                                  ? 'border-red-500 dark:border-red-500'
                                  : 'border-slate-200 dark:border-slate-700'
                              }`}
                            />
                            {fieldErrors[`item_${idx}_description`] ? (
                              <p className="text-[11px] text-red-600 dark:text-red-400">
                                {fieldErrors[`item_${idx}_description`]}
                              </p>
                            ) : null}
                          </label>

                          <div className="md:col-span-1 flex items-end justify-end">
                            <button
                              type="button"
                              aria-label={`Remove line ${idx + 1}`}
                              disabled={items.length <= 1}
                              onClick={() => removeLine(idx)}
                              className="p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-red-600 disabled:opacity-40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-start">
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Qty *</span>
                            <input
                              type="number"
                              step="0.001"
                              min="0.0001"
                              value={line.quantity}
                              onChange={(e) => {
                                updateLine(idx, { quantity: e.target.value });
                                clearFieldError(`item_${idx}_quantity`);
                              }}
                              className={`w-full rounded-md border bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono ${
                                fieldErrors[`item_${idx}_quantity`]
                                  ? 'border-red-500 dark:border-red-500'
                                  : 'border-slate-200 dark:border-slate-700'
                              }`}
                            />
                            {fieldErrors[`item_${idx}_quantity`] ? (
                              <p className="text-[11px] text-red-600 dark:text-red-400">
                                {fieldErrors[`item_${idx}_quantity`]}
                              </p>
                            ) : null}
                          </label>

                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Unit</span>
                            <input
                              type="text"
                              value={line.unitSymbol ?? ''}
                              onChange={(e) => updateLine(idx, { unitSymbol: e.target.value })}
                              placeholder="pcs"
                              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            />
                          </label>

                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              Unit Cost ({transactionCurrency}) *
                            </span>
                            <input
                              type="number"
                              step="0.0001"
                              min="0"
                              value={line.unitCost}
                              onChange={(e) => {
                                updateLine(idx, { unitCost: e.target.value });
                                clearFieldError(`item_${idx}_unitCost`);
                              }}
                              className={`w-full rounded-md border bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono ${
                                fieldErrors[`item_${idx}_unitCost`]
                                  ? 'border-red-500 dark:border-red-500'
                                  : 'border-slate-200 dark:border-slate-700'
                              }`}
                            />
                            {fieldErrors[`item_${idx}_unitCost`] ? (
                              <p className="text-[11px] text-red-600 dark:text-red-400">
                                {fieldErrors[`item_${idx}_unitCost`]}
                              </p>
                            ) : null}
                          </label>

                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Discount</span>
                            <div className="flex gap-1">
                              <select
                                value={line.discountType}
                                onChange={(e) => {
                                  updateLine(idx, { discountType: e.target.value as DiscountType });
                                  clearFieldError(`item_${idx}_discountValue`);
                                }}
                                className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1.5 text-[11px] text-slate-900 dark:text-slate-100"
                              >
                                <option value="none">None</option>
                                <option value="percent">%</option>
                                <option value="fixed">Flat</option>
                              </select>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                disabled={line.discountType === 'none'}
                                value={line.discountType === 'none' ? '0' : line.discountValue}
                                onChange={(e) => {
                                  updateLine(idx, { discountValue: e.target.value });
                                  clearFieldError(`item_${idx}_discountValue`);
                                }}
                                className={`w-full min-w-0 rounded-md border bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono disabled:opacity-50 ${
                                  fieldErrors[`item_${idx}_discountValue`]
                                    ? 'border-red-500 dark:border-red-500'
                                    : 'border-slate-200 dark:border-slate-700'
                                }`}
                              />
                            </div>
                            {fieldErrors[`item_${idx}_discountValue`] ? (
                              <p className="text-[11px] text-red-600 dark:text-red-400">
                                {fieldErrors[`item_${idx}_discountValue`]}
                              </p>
                            ) : null}
                          </label>

                          <div className="text-right">
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Taxable Net</div>
                            <div className="text-xs font-medium text-slate-700 dark:text-slate-300 tabular-nums-mono py-1.5">
                              {calcLine
                                ? formatCurrency(calcLine.lineSubtotal, transactionCurrency, {
                                    decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                    roundingMode: snapshot.settings.roundingMode,
                                  })
                                : '—'}
                            </div>
                          </div>

                          <div className="text-right">
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Line Payable</div>
                            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono py-1.5">
                              {calcLine
                                ? formatCurrency(calcLine.lineTotal, transactionCurrency, {
                                    decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                    roundingMode: snapshot.settings.roundingMode,
                                  })
                                : '—'}
                            </div>
                          </div>
                        </div>

                        <LineTaxesEditor
                          lineIndex={idx}
                          taxes={line.taxes ?? []}
                          activeTaxRates={activeTaxRates}
                          calculatedTaxes={calcLine?.taxes}
                          transactionCurrency={transactionCurrency}
                          decimalPlacesOverride={snapshot.settings.decimalPlacesOverride}
                          roundingMode={snapshot.settings.roundingMode}
                          onChangeTaxes={(nextTaxes) => handleChangeLineTaxes(idx, nextTaxes)}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2">
                <div className="lg:col-span-7 space-y-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Notes</span>
                    <textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Receiving note, PO reference, or internal memo"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Vendor Terms</span>
                    <textarea
                      rows={2}
                      value={terms}
                      onChange={(e) => setTerms(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                    />
                  </label>
                </div>

                <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-2 text-xs">
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Subtotal</span>
                    <span className="tabular-nums-mono">
                      {previewCalc.totals
                        ? formatCurrency(previewCalc.totals.subtotal, transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Discount Total</span>
                    <span className="tabular-nums-mono">
                      {previewCalc.totals
                        ? formatCurrency(previewCalc.totals.discountTotal, transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700 dark:text-slate-300 font-medium">
                    <span>Taxable Amount</span>
                    <span className="tabular-nums-mono">
                      {previewCalc.totals
                        ? formatCurrency(previewCalc.totals.taxableAmount, transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })
                        : '—'}
                    </span>
                  </div>
                  {previewCalc.totals?.taxLines.map((tl, i) => (
                    <div key={i} className="flex justify-between text-slate-600 dark:text-slate-400">
                      <span>
                        {tl.taxName} ({Number(tl.ratePercent)}%{' '}
                        {tl.isWithholding
                          ? 'WHT'
                          : tl.taxCategory === 'zero_rated'
                            ? 'Zero-Rated'
                            : tl.taxCategory === 'exempt'
                              ? 'Exempt'
                              : tl.taxType}
                        {tl.isCompound ? ', Compound' : ''})
                      </span>
                      <span className={`tabular-nums-mono ${tl.isWithholding ? 'text-amber-700 dark:text-amber-400' : ''}`}>
                        {formatCurrency(tl.taxAmount, transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ))}
                  <div className="flex justify-between text-slate-700 dark:text-slate-300 border-t border-slate-200/70 dark:border-slate-800/70 pt-1.5">
                    <span>Total Additional Taxes</span>
                    <span className="tabular-nums-mono">
                      {previewCalc.totals
                        ? formatCurrency(previewCalc.totals.additionalTaxTotal, transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-800 dark:text-slate-200 font-medium">
                    <span>Gross Amount</span>
                    <span className="tabular-nums-mono">
                      {previewCalc.totals
                        ? formatCurrency(previewCalc.totals.grossTotal, transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })
                        : '—'}
                    </span>
                  </div>
                  {withholdingDec.gt(0) && previewCalc.totals ? (
                    <div className="flex justify-between text-amber-700 dark:text-amber-400 font-medium">
                      <span>Withholding Deductions</span>
                      <span className="tabular-nums-mono">
                        -
                        {formatCurrency(previewCalc.totals.withholdingTotal, transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}
                  <div className="flex justify-between border-t border-slate-200 dark:border-slate-800 pt-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <span>Final Amount Payable</span>
                    <span className="tabular-nums-mono">
                      {previewCalc.totals
                        ? formatCurrency(previewCalc.totals.grandTotal, transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })
                        : '—'}
                    </span>
                  </div>
                  {transactionCurrency !== snapshot.business.defaultCurrency && previewCalc.totals ? (
                    <div className="flex justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>Base Currency Equivalent</span>
                      <span className="tabular-nums-mono">
                        {formatCurrency(previewCalc.totals.baseGrandTotal, snapshot.business.defaultCurrency, {
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting || loadingMaster || vendors.length === 0}
            onClick={() => handleSubmit(false)}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? 'Saving...' : 'Save as Draft'}
          </button>
          <button
            type="button"
            disabled={submitting || loadingMaster || vendors.length === 0}
            onClick={() => handleSubmit(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
          >
            <Lock className="h-3.5 w-3.5" />
            {submitting ? 'Processing...' : 'Save & Issue'}
          </button>
        </div>
      </div>
    </div>
  );
};
