import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Plus, Trash2, UserCheck, UserPlus, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { CURRENCIES, formatCurrency } from '../lib/currency';
import { calculateDocumentTotals } from '../lib/salesMath';
import type {
  BusinessWorkspaceSnapshot,
  DiscountType,
  Invoice,
  InvoiceInput,
  OneTimeRecipientSnapshot,
  Party,
  Product,
  ProductItemType,
  Quotation,
  QuotationInput,
  SalesDocumentType,
  SalesLineItemInput,
  Salesperson,
  TaxRate,
} from '../types/openbiz';

interface SalesDocumentModalProps {
  documentType: SalesDocumentType;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  existingDocument?: Quotation | Invoice | null;
  onClose: () => void;
  onSaved: (saved: Quotation | Invoice, issuedNow: boolean) => Promise<void>;
}

function addDays(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return dateIso;
  d.setUTCDate(d.getUTCDate() + Math.max(0, days));
  return d.toISOString().slice(0, 10);
}

function makeBlankLine(defaultTax?: TaxRate): SalesLineItemInput {
  return {
    productId: null,
    itemType: 'product',
    sku: null,
    description: '',
    quantity: '1',
    unitId: null,
    unitSymbol: 'pcs',
    unitPrice: '0',
    discountType: 'none',
    discountValue: '0',
    taxRateId: defaultTax?.id ?? null,
    taxRateName: defaultTax?.name ?? null,
    taxType: defaultTax?.taxType ?? 'exclusive',
    taxRatePercent: defaultTax?.ratePercent ?? '0',
  };
}

export const SalesDocumentModal: React.FC<SalesDocumentModalProps> = ({
  documentType,
  repo,
  snapshot,
  existingDocument,
  onClose,
  onSaved,
}) => {
  const today = new Date().toISOString().slice(0, 10);
  const salespeopleEnabled = snapshot.modules.some((m) => m.moduleKey === 'salespeople' && m.isEnabled);
  const activeTaxRates = useMemo(() => snapshot.taxRates.filter((t) => t.isActive), [snapshot.taxRates]);
  const defaultTax = useMemo(
    () => activeTaxRates.find((t) => t.isDefault) ?? activeTaxRates[0],
    [activeTaxRates],
  );
  const availableTemplates = useMemo(
    () => snapshot.templates.filter((t) => t.documentType === documentType),
    [snapshot.templates, documentType],
  );

  const [customers, setCustomers] = useState<Party[]>([]);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [salespeople, setSalespeople] = useState<Salesperson[]>([]);
  const [loadingMaster, setLoadingMaster] = useState(true);
  const initializedDefaultRef = useRef(false);

  const existingRecipient = existingDocument?.recipientSnapshot ?? existingDocument?.partySnapshot ?? null;
  const [recipientMode, setRecipientMode] = useState<'existing' | 'one_time'>(
    existingDocument ? (existingDocument.partyId ? 'existing' : 'one_time') : 'existing',
  );
  const [partyId, setPartyId] = useState(existingDocument?.partyId ?? '');
  const [oneTimeName, setOneTimeName] = useState(
    existingDocument && !existingDocument.partyId ? (existingRecipient?.displayName ?? '') : '',
  );
  const [oneTimeLegalName, setOneTimeLegalName] = useState(
    existingDocument && !existingDocument.partyId ? (existingRecipient?.legalName ?? '') : '',
  );
  const [oneTimePhone, setOneTimePhone] = useState(
    existingDocument && !existingDocument.partyId ? (existingRecipient?.phone ?? '') : '',
  );
  const [oneTimeEmail, setOneTimeEmail] = useState(
    existingDocument && !existingDocument.partyId ? (existingRecipient?.email ?? '') : '',
  );
  const [oneTimeAddress, setOneTimeAddress] = useState(
    existingDocument && !existingDocument.partyId ? (existingRecipient?.billingAddress ?? '') : '',
  );
  const [oneTimeTaxId, setOneTimeTaxId] = useState(
    existingDocument && !existingDocument.partyId ? (existingRecipient?.taxId ?? '') : '',
  );

  const [salespersonId, setSalespersonId] = useState(existingDocument?.salespersonId ?? '');
  const [templateId, setTemplateId] = useState(
    existingDocument?.templateId ?? availableTemplates.find((t) => t.isDefault)?.id ?? availableTemplates[0]?.id ?? '',
  );
  const [issueDate, setIssueDate] = useState(existingDocument?.issueDate ?? today);
  const [secondaryDate, setSecondaryDate] = useState(
    documentType === 'invoice'
      ? ((existingDocument as Invoice | undefined)?.dueDate ?? addDays(today, 30))
      : ((existingDocument as Quotation | undefined)?.expiryDate ?? addDays(today, 15)),
  );
  const [transactionCurrency, setTransactionCurrency] = useState(
    existingDocument?.transactionCurrency ?? snapshot.business.defaultCurrency,
  );
  const [exchangeRate, setExchangeRate] = useState(existingDocument?.exchangeRate ?? '1');
  const [notes, setNotes] = useState(existingDocument?.notes ?? '');
  const [terms, setTerms] = useState(
    existingDocument?.terms ??
      (documentType === 'invoice'
        ? snapshot.settings.defaultInvoiceTerms
        : snapshot.settings.defaultQuotationTerms),
  );
  const [items, setItems] = useState<SalesLineItemInput[]>(() =>
    existingDocument && existingDocument.items.length > 0
      ? existingDocument.items.map((it) => ({
          productId: it.productId,
          itemType: it.itemType,
          sku: it.sku,
          description: it.description,
          quantity: it.quantity,
          unitId: it.unitId,
          unitSymbol: it.unitSymbol,
          unitPrice: it.unitPrice,
          discountType: it.discountType,
          discountValue: it.discountValue,
          taxRateId: it.taxRateId,
          taxRateName: it.taxRateName,
          taxType: it.taxType,
          taxRatePercent: it.taxRatePercent,
        }))
      : [makeBlankLine(defaultTax)],
  );

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadLookups() {
      setLoadingMaster(true);
      try {
        const [custRes, prodRes, spRes] = await Promise.all([
          repo.queryParties(snapshot.business.id, { role: 'customer', status: 'active', pageSize: 200 }),
          repo.queryProducts(snapshot.business.id, { status: 'active', pageSize: 200 }),
          salespeopleEnabled
            ? repo.querySalespeople(snapshot.business.id, { status: 'active', pageSize: 100 })
            : Promise.resolve({ items: [] as Salesperson[], total: 0, page: 1, pageSize: 100, totalPages: 1 }),
        ]);
        if (cancelled) return;
        setCustomers(custRes.items);
        setCatalog(prodRes.items);
        setSalespeople(spRes.items);

        if (!existingDocument && !initializedDefaultRef.current) {
          initializedDefaultRef.current = true;
          if (custRes.items.length > 0) {
            const first = custRes.items[0];
            setPartyId(first.id);
            if (documentType === 'invoice') {
              setSecondaryDate(addDays(today, first.paymentTermsDays || 30));
            }
            if (first.defaultCurrency) {
              setTransactionCurrency(first.defaultCurrency);
            }
          } else {
            setRecipientMode('one_time');
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load customers and catalog.');
      } finally {
        if (!cancelled) setLoadingMaster(false);
      }
    }
    loadLookups();
    return () => {
      cancelled = true;
    };
  }, [repo, snapshot.business.id, salespeopleEnabled, existingDocument, documentType, today]);

  const handleCustomerChange = (nextPartyId: string) => {
    setPartyId(nextPartyId);
    const selected = customers.find((c) => c.id === nextPartyId);
    if (!selected) return;
    if (!existingDocument) {
      if (documentType === 'invoice') {
        setSecondaryDate(addDays(issueDate, selected.paymentTermsDays || 30));
      }
      if (selected.defaultCurrency) {
        setTransactionCurrency(selected.defaultCurrency);
        if (selected.defaultCurrency === snapshot.business.defaultCurrency) {
          setExchangeRate('1');
        }
      }
    }
  };

  const handleSelectCatalogProduct = (idx: number, prodId: string) => {
    if (!prodId) {
      updateLine(idx, { productId: null });
      return;
    }
    const prod = catalog.find((p) => p.id === prodId);
    if (!prod) return;
    const unit = snapshot.units.find((u) => u.id === prod.unitId);
    const tax = snapshot.taxRates.find((t) => t.id === prod.defaultTaxRateId) ?? defaultTax;
    updateLine(idx, {
      productId: prod.id,
      itemType: prod.itemType,
      sku: prod.sku,
      description: prod.name,
      unitId: prod.unitId,
      unitSymbol: unit?.symbol ?? 'pcs',
      unitPrice: prod.defaultPrice,
      taxRateId: tax?.id ?? null,
      taxRateName: tax?.name ?? null,
      taxType: tax?.taxType ?? 'exclusive',
      taxRatePercent: tax?.ratePercent ?? '0',
    });
  };

  const handleSelectLineTax = (idx: number, taxId: string) => {
    if (!taxId) {
      updateLine(idx, {
        taxRateId: null,
        taxRateName: 'No Tax',
        taxType: 'exclusive',
        taxRatePercent: '0',
      });
      return;
    }
    const tax = activeTaxRates.find((t) => t.id === taxId);
    if (!tax) return;
    updateLine(idx, {
      taxRateId: tax.id,
      taxRateName: tax.name,
      taxType: tax.taxType,
      taxRatePercent: tax.ratePercent,
    });
  };

  const updateLine = (idx: number, patch: Partial<SalesLineItemInput>) => {
    setItems((prev) => prev.map((line, i) => (i === idx ? { ...line, ...patch } : line)));
  };

  const addLine = () => setItems((prev) => [...prev, makeBlankLine(defaultTax)]);
  const removeLine = (idx: number) =>
    setItems((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));

  const previewCalc = useMemo(() => {
    try {
      const totals = calculateDocumentTotals({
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
    let resolvedPartyId: string | null = null;
    let resolvedRecipient: OneTimeRecipientSnapshot | null = null;

    if (recipientMode === 'existing') {
      if (!partyId) {
        setError('Select an existing customer or switch to One-Time Recipient.');
        return;
      }
      resolvedPartyId = partyId;
    } else {
      if (!oneTimeName.trim()) {
        setError('Enter the one-time recipient name before saving.');
        return;
      }
      resolvedRecipient = {
        displayName: oneTimeName.trim(),
        legalName: oneTimeLegalName.trim() || null,
        phone: oneTimePhone.trim() || null,
        email: oneTimeEmail.trim() || null,
        billingAddress: oneTimeAddress.trim() || null,
        taxId: oneTimeTaxId.trim() || null,
      };
    }

    if (items.some((it) => !it.description.trim())) {
      setError('Every line item requires a description.');
      return;
    }
    if (previewCalc.calcError) {
      setError(previewCalc.calcError);
      return;
    }

    const effectiveRate = transactionCurrency === snapshot.business.defaultCurrency ? '1' : exchangeRate;
    setSubmitting(true);
    try {
      if (documentType === 'quotation') {
        const payload: QuotationInput = {
          partyId: resolvedPartyId,
          recipientSnapshot: resolvedRecipient,
          salespersonId: salespersonId || null,
          templateId: templateId || null,
          issueDate,
          expiryDate: secondaryDate || null,
          transactionCurrency,
          exchangeRate: effectiveRate,
          notes,
          terms,
          items,
        };
        let saved = await repo.saveQuotationDraft(snapshot.business.id, payload, existingDocument?.id);
        if (issueImmediately) {
          saved = await repo.issueQuotation(snapshot.business.id, saved.id);
        }
        await onSaved(saved, issueImmediately);
      } else {
        const payload: InvoiceInput = {
          partyId: resolvedPartyId,
          recipientSnapshot: resolvedRecipient,
          salespersonId: salespersonId || null,
          sourceQuotationId: (existingDocument as Invoice | undefined)?.sourceQuotationId ?? null,
          templateId: templateId || null,
          issueDate,
          dueDate: secondaryDate || null,
          transactionCurrency,
          exchangeRate: effectiveRate,
          notes,
          terms,
          items,
        };
        let saved = await repo.saveInvoiceDraft(snapshot.business.id, payload, existingDocument?.id);
        if (issueImmediately) {
          saved = await repo.issueInvoice(snapshot.business.id, saved.id);
        }
        await onSaved(saved, issueImmediately);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save document.');
    } finally {
      setSubmitting(false);
    }
  };

  const title = existingDocument
    ? `Edit Draft ${documentType === 'invoice' ? 'Invoice' : 'Quotation'}`
    : `New ${documentType === 'invoice' ? 'Invoice' : 'Quotation'}`;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="w-full max-w-5xl max-h-[92vh] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {snapshot.business.name} · Issuing locks totals, recipient snapshot, and numbering atomically.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close editor"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error ? (
            <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          ) : null}

          {loadingMaster ? (
            <div className="py-8 text-center text-xs text-slate-500">Loading customers and catalog...</div>
          ) : (
            <>
              {/* Recipient Mode Selector */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Recipient Details</div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Choose a saved customer or enter a one-time recipient without creating a permanent customer record.
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-xs">
                    <button
                      type="button"
                      disabled={customers.length === 0}
                      onClick={() => setRecipientMode('existing')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors disabled:opacity-40 ${
                        recipientMode === 'existing'
                          ? 'bg-slate-900 dark:bg-blue-600 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      Existing Customer
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecipientMode('one_time')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${
                        recipientMode === 'one_time'
                          ? 'bg-slate-900 dark:bg-blue-600 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      One-Time Recipient
                    </button>
                  </div>
                </div>

                {recipientMode === 'existing' ? (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Customer *</span>
                    <select
                      value={partyId}
                      onChange={(e) => handleCustomerChange(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                    >
                      <option value="">Select customer...</option>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.displayName} {c.taxId ? `(${c.taxId})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Recipient Name *</span>
                        <input
                          type="text"
                          value={oneTimeName}
                          onChange={(e) => setOneTimeName(e.target.value)}
                          placeholder="e.g., Horizon Event Planners"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Company / Legal Name (optional)</span>
                        <input
                          type="text"
                          value={oneTimeLegalName}
                          onChange={(e) => setOneTimeLegalName(e.target.value)}
                          placeholder="Registered or company name"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Phone</span>
                        <input
                          type="text"
                          value={oneTimePhone}
                          onChange={(e) => setOneTimePhone(e.target.value)}
                          placeholder="+92 300 0000000"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Email</span>
                        <input
                          type="email"
                          value={oneTimeEmail}
                          onChange={(e) => setOneTimeEmail(e.target.value)}
                          placeholder="contact@example.com"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Billing / Street Address</span>
                        <input
                          type="text"
                          value={oneTimeAddress}
                          onChange={(e) => setOneTimeAddress(e.target.value)}
                          placeholder="Street address, city, postal code"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Tax ID / Registration (optional)</span>
                        <input
                          type="text"
                          value={oneTimeTaxId}
                          onChange={(e) => setOneTimeTaxId(e.target.value)}
                          placeholder="NTN / VAT / EIN"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Stored on this {documentType} only — no permanent customer record will be created unless you explicitly click &quot;Save as Customer&quot; later.
                    </p>
                  </div>
                )}
              </div>

              {/* Document Header Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Issue Date *</span>
                  <input
                    type="date"
                    value={issueDate}
                    onChange={(e) => setIssueDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {documentType === 'invoice' ? 'Due Date' : 'Valid Until'}
                  </span>
                  <input
                    type="date"
                    value={secondaryDate}
                    onChange={(e) => setSecondaryDate(e.target.value)}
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

                {transactionCurrency !== snapshot.business.defaultCurrency ? (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Exchange Rate (1 {transactionCurrency} = ? {snapshot.business.defaultCurrency})
                    </span>
                    <input
                      type="number"
                      step="0.000001"
                      min="0.000001"
                      value={exchangeRate}
                      onChange={(e) => setExchangeRate(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono"
                    />
                  </label>
                ) : null}

                {salespeopleEnabled ? (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Salesperson</span>
                    <select
                      value={salespersonId}
                      onChange={(e) => setSalespersonId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                    >
                      <option value="">Unassigned</option>
                      {salespeople.map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {availableTemplates.length > 0 ? (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">PDF Template</span>
                    <select
                      value={templateId}
                      onChange={(e) => setTemplateId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                    >
                      {availableTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.layoutKey})
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>

              {/* Line Items Editor */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Line Items
                  </h3>
                  <button
                    type="button"
                    onClick={addLine}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Line Item
                  </button>
                </div>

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
                              Catalog Item (optional)
                            </span>
                            <select
                              value={line.productId ?? ''}
                              onChange={(e) => handleSelectCatalogProduct(idx, e.target.value)}
                              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            >
                              <option value="">Custom line item</option>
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
                              onChange={(e) => updateLine(idx, { description: e.target.value })}
                              placeholder="Item or service description"
                              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            />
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

                        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-end">
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Qty</span>
                            <input
                              type="number"
                              step="0.001"
                              min="0.0001"
                              value={line.quantity}
                              onChange={(e) => updateLine(idx, { quantity: e.target.value })}
                              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono"
                            />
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
                              Unit Price ({transactionCurrency})
                            </span>
                            <input
                              type="number"
                              step="0.0001"
                              min="0"
                              value={line.unitPrice}
                              onChange={(e) => updateLine(idx, { unitPrice: e.target.value })}
                              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono"
                            />
                          </label>

                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Discount</span>
                            <div className="flex gap-1">
                              <select
                                value={line.discountType}
                                onChange={(e) => updateLine(idx, { discountType: e.target.value as DiscountType })}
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
                                onChange={(e) => updateLine(idx, { discountValue: e.target.value })}
                                className="w-full min-w-0 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono disabled:opacity-50"
                              />
                            </div>
                          </label>

                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Tax Rate</span>
                            <select
                              value={line.taxRateId ?? ''}
                              onChange={(e) => handleSelectLineTax(idx, e.target.value)}
                              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            >
                              <option value="">0% (No Tax)</option>
                              {activeTaxRates.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.code} ({Number(t.ratePercent)}% {t.taxType})
                                </option>
                              ))}
                            </select>
                          </label>

                          <div className="text-right">
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Line Total</div>
                            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono py-1">
                              {calcLine
                                ? formatCurrency(calcLine.lineTotal, transactionCurrency, {
                                    decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                    roundingMode: snapshot.settings.roundingMode,
                                  })
                                : '—'}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Notes, Terms & Live Summary */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2">
                <div className="lg:col-span-7 space-y-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Notes</span>
                    <textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Optional customer-facing notes or delivery instructions"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Terms &amp; Conditions</span>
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
                  {previewCalc.totals?.taxLines.map((tl, i) => (
                    <div key={i} className="flex justify-between text-slate-600 dark:text-slate-400">
                      <span>
                        {tl.taxName} ({Number(tl.ratePercent)}% {tl.taxType})
                      </span>
                      <span className="tabular-nums-mono">
                        {formatCurrency(tl.taxAmount, transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ))}
                  <div className="flex justify-between border-t border-slate-200 dark:border-slate-800 pt-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <span>Grand Total</span>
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

        {/* Footer */}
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
            disabled={submitting || loadingMaster}
            onClick={() => handleSubmit(false)}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? 'Saving...' : 'Save as Draft'}
          </button>
          <button
            type="button"
            disabled={submitting || loadingMaster}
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
