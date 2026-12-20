import React, { useEffect, useMemo, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import { CreditCard, Lock, Plus, Trash2, UserCheck, UserPlus, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { CURRENCIES, formatCurrency, getEffectiveDecimalPlaces, roundToStorageString } from '../lib/currency';
import { hasRolePermission } from '../lib/rbac';
import { calculateDocumentTotals } from '../lib/salesMath';
import { validateSalesDocumentForm } from '../lib/validation';
import {
  LineTaxesEditor,
  resolveInitialLineTaxes,
  syncLineLegacyTaxFields,
  taxRateToLineTaxInput,
} from './LineTaxesEditor';
import { QuickTaxRateModal } from './QuickTaxRateModal';
import type {
  BusinessWorkspaceSnapshot,
  CustomerPayment,
  DiscountType,
  InitialPaymentMode,
  Invoice,
  InvoiceInput,
  OneTimeRecipientSnapshot,
  Party,
  PaymentMethod,
  Product,
  ProductItemType,
  Quotation,
  QuotationInput,
  SalesDocumentType,
  SalesLineItemInput,
  SalesLineItemTaxInput,
  Salesperson,
  TaxRate,
} from '../types/openbiz';

interface SalesDocumentModalProps {
  documentType: SalesDocumentType;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  existingDocument?: Quotation | Invoice | null;
  onClose: () => void;
  onSaved: (saved: Quotation | Invoice, issuedNow: boolean, initialPayment?: CustomerPayment | null) => Promise<void>;
  onRefreshSnapshot?: () => Promise<void>;
  onManageTaxRates?: () => void;
  initialPartyId?: string | null;
  initialRecipientSnapshot?: OneTimeRecipientSnapshot | null;
  initialCurrency?: string | null;
  initialNotes?: string | null;
  contextBannerLabel?: string | null;
}

function addDays(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return dateIso;
  d.setUTCDate(d.getUTCDate() + Math.max(0, days));
  return d.toISOString().slice(0, 10);
}

function makeBlankLine(defaultTaxes: TaxRate[]): SalesLineItemInput {
  const taxInputs = defaultTaxes.map(taxRateToLineTaxInput);
  const synced = syncLineLegacyTaxFields(taxInputs);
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
    ...synced,
  };
}

export const SalesDocumentModal: React.FC<SalesDocumentModalProps> = ({
  documentType,
  repo,
  snapshot,
  existingDocument,
  onClose,
  onSaved,
  onRefreshSnapshot,
  onManageTaxRates,
  initialPartyId,
  initialRecipientSnapshot,
  initialCurrency,
  initialNotes,
  contextBannerLabel,
}) => {
  const today = new Date().toISOString().slice(0, 10);
  const salespeopleEnabled = snapshot.modules.some((m) => m.moduleKey === 'salespeople' && m.isEnabled);
  const paymentsEnabled = snapshot.modules.some((m) => m.moduleKey === 'payments' && m.isEnabled);
  const employeeRbacEnabled = snapshot.modules.some((m) => m.moduleKey === 'employee_rbac' && m.isEnabled);
  const canRecordInitialPayment =
    paymentsEnabled &&
    hasRolePermission(snapshot.currentRole, 'payments.write', snapshot.rolePermissions, employeeRbacEnabled);
  const canManageTaxRates = hasRolePermission(
    snapshot.currentRole,
    'settings.manage',
    snapshot.rolePermissions,
    employeeRbacEnabled,
  );
  const [extraTaxRates, setExtraTaxRates] = useState<TaxRate[]>([]);
  const [quickTaxLineIndex, setQuickTaxLineIndex] = useState<number | null>(null);
  const mergedTaxRates = useMemo(() => {
    const byId = new Map<string, TaxRate>();
    snapshot.taxRates.forEach((t) => byId.set(t.id, t));
    extraTaxRates.forEach((t) => byId.set(t.id, t));
    return Array.from(byId.values());
  }, [snapshot.taxRates, extraTaxRates]);
  const activeTaxRates = useMemo(
    () =>
      mergedTaxRates
        .filter((t) => t.isActive)
        .sort((a, b) => a.calculationOrder - b.calculationOrder || a.name.localeCompare(b.name)),
    [mergedTaxRates],
  );
  const defaultTaxes = useMemo(
    () => activeTaxRates.filter((t) => t.isDefault),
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
  const hasInitialOneTime = !existingDocument && !initialPartyId && Boolean(initialRecipientSnapshot?.displayName?.trim());
  const [recipientMode, setRecipientMode] = useState<'existing' | 'one_time'>(
    existingDocument
      ? existingDocument.partyId
        ? 'existing'
        : 'one_time'
      : hasInitialOneTime
        ? 'one_time'
        : 'existing',
  );
  const [partyId, setPartyId] = useState(
    existingDocument?.partyId ?? initialPartyId ?? '',
  );
  const [oneTimeName, setOneTimeName] = useState(
    existingDocument && !existingDocument.partyId
      ? (existingRecipient?.displayName ?? '')
      : hasInitialOneTime
        ? (initialRecipientSnapshot?.displayName ?? '')
        : '',
  );
  const [oneTimeLegalName, setOneTimeLegalName] = useState(
    existingDocument && !existingDocument.partyId
      ? (existingRecipient?.legalName ?? '')
      : hasInitialOneTime
        ? (initialRecipientSnapshot?.legalName ?? '')
        : '',
  );
  const [oneTimePhone, setOneTimePhone] = useState(
    existingDocument && !existingDocument.partyId
      ? (existingRecipient?.phone ?? '')
      : hasInitialOneTime
        ? (initialRecipientSnapshot?.phone ?? '')
        : '',
  );
  const [oneTimeEmail, setOneTimeEmail] = useState(
    existingDocument && !existingDocument.partyId
      ? (existingRecipient?.email ?? '')
      : hasInitialOneTime
        ? (initialRecipientSnapshot?.email ?? '')
        : '',
  );
  const [oneTimeAddress, setOneTimeAddress] = useState(
    existingDocument && !existingDocument.partyId
      ? (existingRecipient?.billingAddress ?? '')
      : hasInitialOneTime
        ? (initialRecipientSnapshot?.billingAddress ?? '')
        : '',
  );
  const [oneTimeTaxId, setOneTimeTaxId] = useState(
    existingDocument && !existingDocument.partyId
      ? (existingRecipient?.taxId ?? '')
      : hasInitialOneTime
        ? (initialRecipientSnapshot?.taxId ?? '')
        : '',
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
  const [notes, setNotes] = useState(existingDocument?.notes ?? initialNotes ?? '');
  const [terms, setTerms] = useState(
    existingDocument?.terms ??
      (documentType === 'invoice'
        ? snapshot.settings.defaultInvoiceTerms
        : snapshot.settings.defaultQuotationTerms),
  );
  const [items, setItems] = useState<SalesLineItemInput[]>(() =>
    existingDocument && existingDocument.items.length > 0
      ? existingDocument.items.map((it) => {
          const taxes = resolveInitialLineTaxes(it, snapshot.taxRates);
          return {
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
            ...syncLineLegacyTaxFields(taxes),
          };
        })
      : [makeBlankLine(defaultTaxes)],
  );

  const [paymentMode, setPaymentMode] = useState<InitialPaymentMode>('none');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(existingDocument?.issueDate ?? today);
  const [paymentDateTouched, setPaymentDateTouched] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('bank_transfer');
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentNotes, setPaymentNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [summaryErrors, setSummaryErrors] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    async function loadLookups() {
      setLoadingMaster(true);
      try {
        const loadAllActiveSalespeople = async (): Promise<Salesperson[]> => {
          if (!salespeopleEnabled) return [];
          const collected: Salesperson[] = [];
          let page = 1;
          let totalPages = 1;
          while (page <= totalPages && page <= 20) {
            const spPage = await repo.querySalespeople(snapshot.business.id, {
              status: 'active',
              page,
              pageSize: 100,
            });
            collected.push(...spPage.items);
            totalPages = spPage.totalPages;
            page += 1;
          }
          // Ensure an existing assigned salesperson (e.g. inactive/archived) stays visible in the select
          const assignedId = existingDocument?.salespersonId;
          if (assignedId && !collected.some((sp) => sp.id === assignedId)) {
            let found: Salesperson | undefined;
            let p = 1;
            let tp = 1;
            while (!found && p <= tp && p <= 20) {
              const allPage = await repo.querySalespeople(snapshot.business.id, {
                status: 'all',
                page: p,
                pageSize: 100,
              });
              found = allPage.items.find((sp) => sp.id === assignedId);
              tp = allPage.totalPages;
              p += 1;
            }
            if (found) {
              collected.push(found);
            } else {
              collected.push({
                id: assignedId,
                businessId: snapshot.business.id,
                name: 'Assigned Salesperson (Archived)',
                email: null,
                phone: null,
                commissionRate: '0',
                isActive: false,
                createdAt: '',
                updatedAt: '',
                deletedAt: null,
              });
            }
          }
          return collected;
        };

        const [custRes, prodRes, allSalespeople] = await Promise.all([
          repo.queryParties(snapshot.business.id, { role: 'customer', status: 'active', pageSize: 200 }),
          repo.queryProducts(snapshot.business.id, { status: 'active', pageSize: 200 }),
          loadAllActiveSalespeople(),
        ]);
        if (cancelled) return;
        setCustomers(custRes.items);
        setCatalog(prodRes.items);
        setSalespeople(allSalespeople);

        if (!existingDocument && !initializedDefaultRef.current) {
          initializedDefaultRef.current = true;
          if (initialCurrency) {
            setTransactionCurrency(initialCurrency);
            if (initialCurrency === snapshot.business.defaultCurrency) {
              setExchangeRate('1');
            }
          }
          if (hasInitialOneTime) {
            setRecipientMode('one_time');
            setPartyId('');
          } else if (initialPartyId) {
            const preferred = custRes.items.find((c) => c.id === initialPartyId);
            if (preferred) {
              setRecipientMode('existing');
              setPartyId(preferred.id);
              if (documentType === 'invoice') {
                setSecondaryDate(addDays(today, preferred.paymentTermsDays || 30));
              }
              if (!initialCurrency && preferred.defaultCurrency) {
                setTransactionCurrency(preferred.defaultCurrency);
              }
            } else {
              // Saved customer may be beyond first 200 records; scan pages until found.
              let found: Party | undefined;
              let p = 1;
              let totalPages = 1;
              while (!found && p <= totalPages && p <= 20) {
                const pageRes = await repo.queryParties(snapshot.business.id, {
                  role: 'all',
                  status: 'all',
                  page: p,
                  pageSize: 100,
                });
                totalPages = pageRes.totalPages;
                found = pageRes.items.find((c) => c.id === initialPartyId);
                p += 1;
              }
              if (found) {
                setCustomers((prev) => (prev.some((c) => c.id === found!.id) ? prev : [found!, ...prev]));
                setRecipientMode('existing');
                setPartyId(found.id);
                if (documentType === 'invoice') {
                  setSecondaryDate(addDays(today, found.paymentTermsDays || 30));
                }
                if (!initialCurrency && found.defaultCurrency) {
                  setTransactionCurrency(found.defaultCurrency);
                }
              } else {
                setPartyId('');
              }
            }
          } else if (contextBannerLabel) {
            // Internal project milestone: do not auto-select a customer; let the user choose normally.
            setPartyId('');
          } else if (custRes.items.length > 0) {
            const preferred = custRes.items[0];
            setPartyId(preferred.id);
            if (documentType === 'invoice') {
              setSecondaryDate(addDays(today, preferred.paymentTermsDays || 30));
            }
            if (!initialCurrency && preferred.defaultCurrency) {
              setTransactionCurrency(preferred.defaultCurrency);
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
  }, [repo, snapshot.business.id, snapshot.business.defaultCurrency, salespeopleEnabled, existingDocument, documentType, today, initialPartyId, initialCurrency, hasInitialOneTime, contextBannerLabel]);

  const clearFieldError = (key: string) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleCustomerChange = (nextPartyId: string) => {
    setPartyId(nextPartyId);
    clearFieldError('partyId');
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
      unitPrice: prod.defaultPrice,
      ...synced,
    });
    clearFieldError(`item_${idx}_description`);
    clearFieldError(`item_${idx}_unitPrice`);
  };

  const handleChangeLineTaxes = (idx: number, nextTaxes: SalesLineItemTaxInput[]) => {
    updateLine(idx, syncLineLegacyTaxFields(nextTaxes));
    clearFieldError(`item_${idx}_taxes`);
  };

  const updateLine = (idx: number, patch: Partial<SalesLineItemInput>) => {
    setItems((prev) => prev.map((line, i) => (i === idx ? { ...line, ...patch } : line)));
  };

  const addLine = () => setItems((prev) => [...prev, makeBlankLine(defaultTaxes)]);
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
    const resolvedPartyId = recipientMode === 'existing' ? (partyId || null) : null;
    const resolvedRecipient: OneTimeRecipientSnapshot | null =
      recipientMode === 'one_time'
        ? {
            displayName: oneTimeName.trim(),
            legalName: oneTimeLegalName.trim() || null,
            phone: oneTimePhone.trim() || null,
            email: oneTimeEmail.trim() || null,
            billingAddress: oneTimeAddress.trim() || null,
            taxId: oneTimeTaxId.trim() || null,
          }
        : null;

    const effectiveRate = transactionCurrency === snapshot.business.defaultCurrency ? '1' : exchangeRate;
    const validation = validateSalesDocumentForm({
      documentType,
      recipientMode: recipientMode === 'existing' ? 'customer' : 'one_time',
      partyId: resolvedPartyId,
      recipientSnapshot: resolvedRecipient,
      issueDate,
      secondaryDate: secondaryDate || null,
      transactionCurrency,
      baseCurrency: snapshot.business.defaultCurrency,
      exchangeRate: effectiveRate,
      items,
    });

    const nextFieldErrors = { ...validation.fieldErrors };
    const nextSummaryErrors = [...validation.summaryErrors];

    if (previewCalc.calcError) {
      nextSummaryErrors.push(previewCalc.calcError);
    }

    const currencyDecimals = getEffectiveDecimalPlaces(transactionCurrency, snapshot.settings.decimalPlacesOverride);
    const grandTotalRounded = previewCalc.totals
      ? roundToStorageString(previewCalc.totals.grandTotal, currencyDecimals, snapshot.settings.roundingMode)
      : '0';

    if (documentType === 'invoice' && issueImmediately && paymentMode !== 'none') {
      if (!canRecordInitialPayment) {
        const msg = paymentsEnabled
          ? 'Your current role does not have permission to record customer payments.'
          : 'Enable the Customer Payments module in Settings to record initial payments.';
        nextFieldErrors.paymentMode = msg;
        nextSummaryErrors.push(msg);
      } else {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
          nextFieldErrors.paymentDate = 'Enter a valid payment date.';
          nextSummaryErrors.push('Enter a valid payment date.');
        }
        const payableDec = new Decimal(grandTotalRounded || 0);
        if (paymentMode === 'full') {
          if (payableDec.lte(0)) {
            nextFieldErrors.paymentAmount = 'Full payment requires a Final Amount Payable greater than 0.';
            nextSummaryErrors.push('Full payment requires a Final Amount Payable greater than 0.');
          }
        } else if (paymentMode === 'partial') {
          const cleaned = paymentAmount.trim().replace(/,/g, '');
          if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) {
            nextFieldErrors.paymentAmount = 'Enter a valid numeric payment amount.';
            nextSummaryErrors.push('Enter a valid numeric initial payment amount.');
          } else {
            const amtDec = new Decimal(cleaned);
            if (amtDec.lte(0)) {
              nextFieldErrors.paymentAmount = 'Initial payment must be greater than 0.';
              nextSummaryErrors.push('Initial payment amount must be greater than 0.');
            } else if (amtDec.gt(payableDec)) {
              nextFieldErrors.paymentAmount = `Initial payment cannot exceed Final Amount Payable (${grandTotalRounded}).`;
              nextSummaryErrors.push('Initial payment cannot exceed the invoice Final Amount Payable.');
            }
          }
        }
      }
    }

    if (!validation.isValid || nextSummaryErrors.length > 0) {
      setFieldErrors(nextFieldErrors);
      setSummaryErrors(nextSummaryErrors);
      return;
    }

    setFieldErrors({});
    setSummaryErrors([]);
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
        await onSaved(saved, issueImmediately, null);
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
        const saved = await repo.saveInvoiceDraft(snapshot.business.id, payload, existingDocument?.id);
        if (issueImmediately) {
          const issuedRes = await repo.issueInvoiceWithPayment(snapshot.business.id, saved.id, {
            mode: paymentMode,
            amount:
              paymentMode === 'full'
                ? grandTotalRounded
                : paymentMode === 'partial'
                  ? paymentAmount.trim().replace(/,/g, '')
                  : undefined,
            paymentDate,
            paymentMethod,
            referenceNo: paymentReference.trim() || null,
            notes: paymentNotes.trim() || null,
          });
          await onSaved(issuedRes.invoice, true, issuedRes.payment);
        } else {
          await onSaved(saved, false, null);
        }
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

  const withholdingDec = previewCalc.totals ? new Decimal(previewCalc.totals.withholdingTotal || 0) : new Decimal(0);
  const effectiveCurrencyDecimals = getEffectiveDecimalPlaces(
    transactionCurrency,
    snapshot.settings.decimalPlacesOverride,
  );
  const grandTotalPayableStr = previewCalc.totals
    ? roundToStorageString(previewCalc.totals.grandTotal, effectiveCurrencyDecimals, snapshot.settings.roundingMode)
    : '0';
  const parsedPartialPaymentDec = (() => {
    if (paymentMode === 'full') return new Decimal(grandTotalPayableStr || 0);
    if (paymentMode === 'partial') {
      const cleaned = paymentAmount.trim().replace(/,/g, '');
      if (cleaned && /^-?\d+(\.\d+)?$/.test(cleaned)) {
        return new Decimal(cleaned);
      }
    }
    return new Decimal(0);
  })();
  const remainingBalancePreviewDec = Decimal.max(0, new Decimal(grandTotalPayableStr || 0).minus(parsedPartialPaymentDec));

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="w-full max-w-5xl max-h-[92vh] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {snapshot.business.name} · Issuing locks totals, multi-tax snapshots, recipient snapshot, and numbering atomically.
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
          {contextBannerLabel ? (
            <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/50 px-4 py-2.5 text-xs text-blue-800 dark:text-blue-200">
              <strong>Linking to project milestone:</strong> {contextBannerLabel}. Review line items, taxes, and payment options before saving or issuing — nothing is auto-issued.
            </div>
          ) : null}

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
                      onClick={() => {
                        setRecipientMode('existing');
                        clearFieldError('recipientDisplayName');
                        clearFieldError('recipientEmail');
                      }}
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
                      onClick={() => {
                        setRecipientMode('one_time');
                        clearFieldError('partyId');
                      }}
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
                      className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 ${
                        fieldErrors.partyId
                          ? 'border-red-500 dark:border-red-500'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <option value="">Select customer...</option>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.displayName} {c.taxId ? `(${c.taxId})` : ''}
                        </option>
                      ))}
                    </select>
                    {fieldErrors.partyId ? (
                      <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.partyId}</p>
                    ) : null}
                  </label>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Recipient Name *</span>
                        <input
                          type="text"
                          value={oneTimeName}
                          onChange={(e) => {
                            setOneTimeName(e.target.value);
                            clearFieldError('recipientDisplayName');
                          }}
                          placeholder="e.g., Horizon Event Planners"
                          className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 ${
                            fieldErrors.recipientDisplayName
                              ? 'border-red-500 dark:border-red-500'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        />
                        {fieldErrors.recipientDisplayName ? (
                          <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.recipientDisplayName}</p>
                        ) : null}
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Company / Legal Name</span>
                        <input
                          type="text"
                          value={oneTimeLegalName}
                          onChange={(e) => setOneTimeLegalName(e.target.value)}
                          placeholder="Registered or company name (optional)"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Phone</span>
                        <input
                          type="text"
                          value={oneTimePhone}
                          onChange={(e) => setOneTimePhone(e.target.value)}
                          placeholder="Optional phone number"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Email</span>
                        <input
                          type="email"
                          value={oneTimeEmail}
                          onChange={(e) => {
                            setOneTimeEmail(e.target.value);
                            clearFieldError('recipientEmail');
                          }}
                          placeholder="contact@example.com (optional)"
                          className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 ${
                            fieldErrors.recipientEmail
                              ? 'border-red-500 dark:border-red-500'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        />
                        {fieldErrors.recipientEmail ? (
                          <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.recipientEmail}</p>
                        ) : null}
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Billing / Street Address</span>
                        <input
                          type="text"
                          value={oneTimeAddress}
                          onChange={(e) => setOneTimeAddress(e.target.value)}
                          placeholder="Street address, city, postal code (optional)"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Tax ID / Registration</span>
                        <input
                          type="text"
                          value={oneTimeTaxId}
                          onChange={(e) => setOneTimeTaxId(e.target.value)}
                          placeholder="NTN / VAT / EIN (optional)"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Stored on this {documentType} only — you can record payments directly against this {documentType === 'invoice' ? 'invoice' : 'converted invoice'} or optionally save as a permanent customer later.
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
                    onChange={(e) => {
                      const nextDate = e.target.value;
                      setIssueDate(nextDate);
                      if (!paymentDateTouched) {
                        setPaymentDate(nextDate);
                      }
                      clearFieldError('issueDate');
                      clearFieldError('secondaryDate');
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
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {documentType === 'invoice' ? 'Due Date' : 'Valid Until'}
                  </span>
                  <input
                    type="date"
                    value={secondaryDate}
                    onChange={(e) => {
                      setSecondaryDate(e.target.value);
                      clearFieldError('secondaryDate');
                    }}
                    className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 ${
                      fieldErrors.secondaryDate
                        ? 'border-red-500 dark:border-red-500'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {fieldErrors.secondaryDate ? (
                    <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.secondaryDate}</p>
                  ) : null}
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

                {transactionCurrency !== snapshot.business.defaultCurrency ? (
                  <label className="block space-y-1">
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
                          {!sp.isActive && !sp.name.includes('(Archived)') ? ' (Inactive)' : ''}
                        </option>
                      ))}
                    </select>
                    {!loadingMaster && salespeople.filter((sp) => sp.isActive).length === 0 ? (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        No active salespeople yet — add team members under Salespeople in the sidebar.
                      </p>
                    ) : null}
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
                    Line Items &amp; Multi-Tax Breakdown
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
                              Catalog Item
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
                            <textarea
                              rows={3}
                              value={line.description}
                              onChange={(e) => {
                                updateLine(idx, { description: e.target.value });
                                clearFieldError(`item_${idx}_description`);
                              }}
                              placeholder="Item or service description (press Enter for a new line)"
                              className={`w-full min-h-[64px] resize-y rounded-md border bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs leading-relaxed text-slate-900 dark:text-slate-100 ${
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
                              Unit Price ({transactionCurrency}) *
                            </span>
                            <input
                              type="number"
                              step="0.0001"
                              min="0"
                              value={line.unitPrice}
                              onChange={(e) => {
                                updateLine(idx, { unitPrice: e.target.value });
                                clearFieldError(`item_${idx}_unitPrice`);
                              }}
                              className={`w-full rounded-md border bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums-mono ${
                                fieldErrors[`item_${idx}_unitPrice`]
                                  ? 'border-red-500 dark:border-red-500'
                                  : 'border-slate-200 dark:border-slate-700'
                              }`}
                            />
                            {fieldErrors[`item_${idx}_unitPrice`] ? (
                              <p className="text-[11px] text-red-600 dark:text-red-400">
                                {fieldErrors[`item_${idx}_unitPrice`]}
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
                          error={fieldErrors[`item_${idx}_taxes`]}
                          canManageTaxRates={canManageTaxRates}
                          onQuickCreateTax={(lineIdx) => setQuickTaxLineIndex(lineIdx)}
                          onManageTaxRates={
                            onManageTaxRates
                              ? () => {
                                  onClose();
                                  onManageTaxRates();
                                }
                              : undefined
                          }
                          onChangeTaxes={(nextTaxes) => handleChangeLineTaxes(idx, nextTaxes)}
                        />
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

              {documentType === 'invoice' ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                        <CreditCard className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        Initial Payment / Payment Received
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Optionally record full or partial advance payment into the Customer Payments ledger when issuing this invoice.
                      </p>
                    </div>
                    {!canRecordInitialPayment ? (
                      <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                        {paymentsEnabled
                          ? 'Role lacks payments.write permission'
                          : 'Payments module disabled'}
                      </span>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    {(
                      [
                        { id: 'none', label: 'No payment received', desc: 'Leave full balance open on issue' },
                        { id: 'full', label: 'Full payment received', desc: 'Mark invoice paid in full on issue' },
                        { id: 'partial', label: 'Partial payment / Advance received', desc: 'Record deposit or partial amount' },
                      ] as const
                    ).map((opt) => {
                      const disabledOption = opt.id !== 'none' && !canRecordInitialPayment;
                      const selected = paymentMode === opt.id;
                      return (
                        <label
                          key={opt.id}
                          className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer transition-colors ${
                            selected
                              ? 'border-blue-600 dark:border-blue-500 bg-blue-50/60 dark:bg-blue-950/40'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                          } ${disabledOption ? 'opacity-50 cursor-not-allowed' : ''}`}
                        >
                          <input
                            type="radio"
                            name="initial-payment-mode"
                            value={opt.id}
                            checked={selected}
                            disabled={disabledOption}
                            onChange={() => {
                              setPaymentMode(opt.id);
                              clearFieldError('paymentAmount');
                              clearFieldError('paymentDate');
                              clearFieldError('paymentMode');
                              if (opt.id === 'full') {
                                setPaymentAmount(grandTotalPayableStr);
                              } else if (opt.id === 'none') {
                                setPaymentAmount('');
                              }
                            }}
                            className="mt-0.5"
                          />
                          <div>
                            <div className="font-medium text-slate-900 dark:text-slate-100">{opt.label}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">{opt.desc}</div>
                          </div>
                        </label>
                      );
                    })}
                  </div>

                  {paymentMode !== 'none' ? (
                    <div className="space-y-3 pt-1">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            Amount Received ({transactionCurrency}) *
                          </span>
                          <input
                            type="number"
                            step={effectiveCurrencyDecimals === 0 ? '1' : effectiveCurrencyDecimals === 3 ? '0.001' : '0.01'}
                            min="0"
                            readOnly={paymentMode === 'full'}
                            value={paymentMode === 'full' ? grandTotalPayableStr : paymentAmount}
                            onChange={(e) => {
                              setPaymentAmount(e.target.value);
                              clearFieldError('paymentAmount');
                            }}
                            placeholder="0.00"
                            className={`w-full rounded-lg border px-3 py-2 text-xs tabular-nums-mono ${
                              paymentMode === 'full'
                                ? 'bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                                : 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100'
                            } ${
                              fieldErrors.paymentAmount
                                ? 'border-red-500 dark:border-red-500'
                                : 'border-slate-200 dark:border-slate-700'
                            }`}
                          />
                          {fieldErrors.paymentAmount ? (
                            <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.paymentAmount}</p>
                          ) : null}
                        </label>

                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            Payment Date *
                          </span>
                          <input
                            type="date"
                            value={paymentDate}
                            onChange={(e) => {
                              setPaymentDateTouched(true);
                              setPaymentDate(e.target.value);
                              clearFieldError('paymentDate');
                            }}
                            className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 ${
                              fieldErrors.paymentDate
                                ? 'border-red-500 dark:border-red-500'
                                : 'border-slate-200 dark:border-slate-700'
                            }`}
                          />
                          {fieldErrors.paymentDate ? (
                            <p className="text-[11px] text-red-600 dark:text-red-400">{fieldErrors.paymentDate}</p>
                          ) : null}
                        </label>

                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            Payment Method
                          </span>
                          <select
                            value={paymentMethod}
                            onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                          >
                            <option value="bank_transfer">Bank Transfer</option>
                            <option value="cash">Cash</option>
                            <option value="card">Card</option>
                            <option value="cheque">Cheque</option>
                            <option value="online">Online</option>
                            <option value="other">Other</option>
                          </select>
                        </label>

                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            Reference / Transaction #
                          </span>
                          <input
                            type="text"
                            value={paymentReference}
                            onChange={(e) => setPaymentReference(e.target.value)}
                            placeholder="Optional receipt or bank ref"
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
                        <label className="lg:col-span-7 block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            Payment Notes
                          </span>
                          <input
                            type="text"
                            value={paymentNotes}
                            onChange={(e) => setPaymentNotes(e.target.value)}
                            placeholder="Optional payment note stored on the customer payment entry"
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                          />
                        </label>

                        <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1.5 text-xs">
                          <div className="flex justify-between text-slate-600 dark:text-slate-400">
                            <span>Final Amount Payable</span>
                            <span className="tabular-nums-mono font-medium text-slate-800 dark:text-slate-200">
                              {formatCurrency(grandTotalPayableStr, transactionCurrency, {
                                decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                roundingMode: snapshot.settings.roundingMode,
                              })}
                            </span>
                          </div>
                          <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                            <span>Initial Payment Received</span>
                            <span className="tabular-nums-mono font-semibold">
                              {formatCurrency(parsedPartialPaymentDec, transactionCurrency, {
                                decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                roundingMode: snapshot.settings.roundingMode,
                              })}
                            </span>
                          </div>
                          <div className="flex justify-between border-t border-slate-200 dark:border-slate-800 pt-1.5 font-semibold text-slate-900 dark:text-slate-100">
                            <span>Remaining Balance Due</span>
                            <span className="tabular-nums-mono">
                              {formatCurrency(remainingBalancePreviewDec, transactionCurrency, {
                                decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                roundingMode: snapshot.settings.roundingMode,
                              })}
                            </span>
                          </div>
                        </div>
                      </div>

                      {withholdingDec.gt(0) ? (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300">
                          Withholding tax deductions are already subtracted from Final Amount Payable.
                        </p>
                      ) : null}

                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        This payment is posted to Customer Payments only when you click <strong>Save &amp; Issue</strong>. Clicking <strong>Save as Draft</strong> saves the invoice without recording a payment.
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}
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

      {quickTaxLineIndex !== null ? (
        <QuickTaxRateModal
          businessId={snapshot.business.id}
          lineIndex={quickTaxLineIndex}
          existingTaxRates={mergedTaxRates}
          repo={repo}
          onClose={() => setQuickTaxLineIndex(null)}
          onCreated={async (created, applyToLine) => {
            const targetIdx = quickTaxLineIndex;
            setExtraTaxRates((prev) => [...prev.filter((t) => t.id !== created.id), created]);
            if (applyToLine && targetIdx !== null) {
              const currentLineTaxes = items[targetIdx]?.taxes ?? [];
              if (!currentLineTaxes.some((t) => t.taxRateId === created.id)) {
                handleChangeLineTaxes(targetIdx, [...currentLineTaxes, taxRateToLineTaxInput(created)]);
              }
            }
            setQuickTaxLineIndex(null);
            await onRefreshSnapshot?.();
          }}
          onOpenSettings={
            onManageTaxRates
              ? () => {
                  setQuickTaxLineIndex(null);
                  onClose();
                  onManageTaxRates();
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
};
