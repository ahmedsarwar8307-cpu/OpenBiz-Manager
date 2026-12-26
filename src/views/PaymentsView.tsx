import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import {
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  Download,
  FilePlus2,
  Lock,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { CashAccountSelect } from '../components/CashAccountSelect';
import { exportRowsToCsv } from '../lib/csvExport';
import { CURRENCIES, formatCurrency, getEffectiveDecimalPlaces } from '../lib/currency';
import { getAllocationRefundableRemaining, getCustomerPaymentMetrics } from '../lib/salesMath';
import type {
  BusinessWorkspaceSnapshot,
  CreditNote,
  CreditNoteStatus,
  CustomerPayment,
  DerivedInvoiceBalanceDetails,
  Invoice,
  NavigationIntent,
  PaginatedResult,
  Party,
  PaymentLifecycleStatus,
  PaymentMethod,
  PaymentRefund,
  RefundType,
} from '../types/openbiz';

interface PaymentsViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<void>;
  preselectedInvoice?: Invoice | null;
  onClearPreselectedInvoice?: () => void;
  navigationIntent?: NavigationIntent | null;
}

const ONE_TIME_PARTY_OPTION = '__one_time__';

function safeDecimal(val: string | number | undefined | null): Decimal {
  if (val === undefined || val === null || val === '') return new Decimal(0);
  try {
    return new Decimal(val);
  } catch {
    return new Decimal(0);
  }
}

const PAYMENT_METHODS: Array<{ value: PaymentMethod; label: string }> = [
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'online', label: 'Online' },
  { value: 'other', label: 'Other' },
];

export const PaymentsView: React.FC<PaymentsViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
  preselectedInvoice,
  onClearPreselectedInvoice,
  navigationIntent,
}) => {
  const paymentsEnabled = snapshot.modules.some((m) => m.moduleKey === 'payments' && m.isEnabled);
  const today = new Date().toISOString().slice(0, 10);

  const [activeTab, setActiveTab] = useState<'payments' | 'credit_notes'>('payments');

  // Shared Lookups
  const [customers, setCustomers] = useState<Party[]>([]);
  const [issuedInvoices, setIssuedInvoices] = useState<Invoice[]>([]);
  const [invoiceBalances, setInvoiceBalances] = useState<Record<string, DerivedInvoiceBalanceDetails>>({});

  // Customer Payments State
  const [paySearch, setPaySearch] = useState('');
  const [payPartyId, setPayPartyId] = useState('all');
  const [payStatus, setPayStatus] = useState<PaymentLifecycleStatus | 'all'>('all');
  const [payDateFrom, setPayDateFrom] = useState('');
  const [payDateTo, setPayDateTo] = useState('');
  const [payPage, setPayPage] = useState(1);
  const [paymentsResult, setPaymentsResult] = useState<PaginatedResult<CustomerPayment> | null>(null);
  const [refunds, setRefunds] = useState<PaymentRefund[]>([]);

  // Credit Notes State
  const [cnSearch, setCnSearch] = useState('');
  const [cnPartyId, setCnPartyId] = useState('all');
  const [cnStatus, setCnStatus] = useState<CreditNoteStatus | 'all'>('all');
  const [cnPage, setCnPage] = useState(1);
  const [creditNotesResult, setCreditNotesResult] = useState<PaginatedResult<CreditNote> | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Modals
  const [recordPayOpen, setRecordPayOpen] = useState(false);
  const [allocatingPayment, setAllocatingPayment] = useState<CustomerPayment | null>(null);
  const [refundingPayment, setRefundingPayment] = useState<CustomerPayment | null>(null);
  const [voidingRefund, setVoidingRefund] = useState<PaymentRefund | null>(null);
  const [issueCnOpen, setIssueCnOpen] = useState(false);
  const [voidingCn, setVoidingCn] = useState<CreditNote | null>(null);
  const [auditReason, setAuditReason] = useState('');

  // Record Payment Form State
  const [payFormPartyId, setPayFormPartyId] = useState('');
  const [payFormDate, setPayFormDate] = useState(today);
  const [payFormMethod, setPayFormMethod] = useState<PaymentMethod>('bank_transfer');
  const [payCashAccountId, setPayCashAccountId] = useState('');
  const [payFormRef, setPayFormRef] = useState('');
  const [payFormNotes, setPayFormNotes] = useState('');
  const [payFormCurrency, setPayFormCurrency] = useState(snapshot.business.defaultCurrency);
  const [payFormRate, setPayFormRate] = useState('1');
  const [payFormAmount, setPayFormAmount] = useState('0');
  const [payFormAllocMap, setPayFormAllocMap] = useState<Record<string, string>>({});

  // Allocate Remaining Credit Form State
  const [allocModalMap, setAllocModalMap] = useState<Record<string, string>>({});

  // Refund Form State
  const [refundType, setRefundType] = useState<RefundType>('refund');
  const [refundDate, setRefundDate] = useState(today);
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('bank_transfer');
  const [refundCashAccountId, setRefundCashAccountId] = useState('');
  const [refundRef, setRefundRef] = useState('');
  const [refundAmount, setRefundAmount] = useState('0');
  const [refundReason, setRefundReason] = useState('');
  const [refundAllocMap, setRefundAllocMap] = useState<Record<string, string>>({});

  // Issue Credit Note Form State
  const [cnFormPartyId, setCnFormPartyId] = useState('');
  const [cnFormInvoiceId, setCnFormInvoiceId] = useState('');
  const [cnFormDate, setCnFormDate] = useState(today);
  const [cnFormCurrency, setCnFormCurrency] = useState(snapshot.business.defaultCurrency);
  const [cnFormRate, setCnFormRate] = useState('1');
  const [cnFormAmount, setCnFormAmount] = useState('0');
  const [cnFormReason, setCnFormReason] = useState('');

  const partyMap = useMemo(() => {
    const m = new Map<string, Party>();
    customers.forEach((p) => m.set(p.id, p));
    return m;
  }, [customers]);

  const invoiceMap = useMemo(() => {
    const m = new Map<string, Invoice>();
    issuedInvoices.forEach((inv) => m.set(inv.id, inv));
    return m;
  }, [issuedInvoices]);

  const paymentNumberMap = useMemo(() => {
    const m = new Map<string, CustomerPayment>();
    (paymentsResult?.items ?? []).forEach((p) => m.set(p.id, p));
    return m;
  }, [paymentsResult]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [custRes, invRes, payRes, refRes, cnRes] = await Promise.all([
        repo.queryParties(snapshot.business.id, { role: 'customer', status: 'all', pageSize: 200 }),
        repo.queryInvoices(snapshot.business.id, { status: 'issued', sortBy: 'dueDate', sortDir: 'asc', pageSize: 300 }),
        repo.queryCustomerPayments(snapshot.business.id, {
          search: paySearch,
          partyId: payPartyId,
          status: payStatus,
          dateFrom: payDateFrom || undefined,
          dateTo: payDateTo || undefined,
          page: payPage,
          pageSize: 15,
        }),
        repo.listPaymentRefunds(snapshot.business.id),
        repo.queryCreditNotes(snapshot.business.id, {
          search: cnSearch,
          partyId: cnPartyId,
          status: cnStatus,
          page: cnPage,
          pageSize: 15,
        }),
      ]);
      const balances = await repo.getInvoiceBalances(
        snapshot.business.id,
        invRes.items.map((i) => i.id),
      );
      setCustomers(custRes.items);
      setIssuedInvoices(invRes.items);
      setInvoiceBalances(balances);
      setPaymentsResult(payRes);
      setRefunds(refRes);
      setCreditNotesResult(cnRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load payments data.');
    } finally {
      setLoading(false);
    }
  }, [
    repo,
    snapshot.business.id,
    paySearch,
    payPartyId,
    payStatus,
    payDateFrom,
    payDateTo,
    payPage,
    cnSearch,
    cnPartyId,
    cnStatus,
    cnPage,
  ]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Pre-fill Record Payment modal if launched directly from InvoicesView (supports both permanent & one-time customers)
  useEffect(() => {
    if (!preselectedInvoice || loading) return;
    const bal = invoiceBalances[preselectedInvoice.id]?.balanceDue ?? preselectedInvoice.grandTotal;
    setActiveTab('payments');
    setPayFormPartyId(preselectedInvoice.partyId ?? ONE_TIME_PARTY_OPTION);
    setPayFormCurrency(preselectedInvoice.transactionCurrency);
    setPayFormRate(preselectedInvoice.exchangeRate || '1');
    setPayFormDate(today);
    setPayFormAmount(bal);
    setPayFormAllocMap({ [preselectedInvoice.id]: bal });
    setError(null);
    setRecordPayOpen(true);
    onClearPreselectedInvoice?.();
  }, [preselectedInvoice, loading, invoiceBalances, today, onClearPreselectedInvoice]);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    if (navigationIntent.action === 'create' && loading) return;
    handledIntentRef.current = navigationIntent.token;
    if (navigationIntent.action === 'create') {
      const firstCust = customers.find((c) => c.isActive);
      setActiveTab('payments');
      setPayFormPartyId(firstCust?.id ?? ONE_TIME_PARTY_OPTION);
      setPayFormDate(today);
      setPayFormMethod('bank_transfer');
      setPayCashAccountId('');
      setPayFormRef('');
      setPayFormNotes('');
      setPayFormCurrency(firstCust?.defaultCurrency || snapshot.business.defaultCurrency);
      setPayFormRate('1');
      setPayFormAmount('0');
      setPayFormAllocMap({});
      setError(null);
      setRecordPayOpen(true);
    } else if (navigationIntent.recordId) {
      if (navigationIntent.recordKind === 'Credit Note') {
        setActiveTab('credit_notes');
        if (navigationIntent.searchHint) {
          setCnSearch(navigationIntent.searchHint);
          setCnPage(1);
        }
      } else {
        setActiveTab('payments');
        if (navigationIntent.searchHint) {
          setPaySearch(navigationIntent.searchHint);
          setPayPage(1);
        }
      }
    }
  }, [navigationIntent, loading, customers, today, snapshot.business.defaultCurrency]);

  const activeCustomers = useMemo(() => customers.filter((c) => c.isActive), [customers]);

  const getInvoiceRecipientName = (inv: Invoice): string =>
    inv.partySnapshot?.displayName ||
    inv.recipientSnapshot?.displayName ||
    (inv.partyId ? partyMap.get(inv.partyId)?.displayName : undefined) ||
    'One-Time Recipient';

  const getPaymentCustomerLabel = (p: CustomerPayment): string =>
    (p.partyId ? partyMap.get(p.partyId)?.displayName : undefined) || p.recipientLabel || 'One-Time Recipient';

  const getCreditNoteCustomerLabel = (cn: CreditNote): string =>
    (cn.partyId ? partyMap.get(cn.partyId)?.displayName : undefined) || cn.recipientLabel || 'One-Time Recipient';

  const openInvoicesForForm = useMemo(() => {
    if (!payFormPartyId) return [];
    const targetPartyId = payFormPartyId === ONE_TIME_PARTY_OPTION ? null : payFormPartyId;
    return issuedInvoices.filter((inv) => {
      if (inv.partyId !== targetPartyId) return false;
      if (inv.transactionCurrency !== payFormCurrency) return false;
      const due = safeDecimal(invoiceBalances[inv.id]?.balanceDue ?? inv.grandTotal);
      return due.gt(0);
    });
  }, [issuedInvoices, payFormPartyId, payFormCurrency, invoiceBalances]);

  const openRecordPaymentModal = () => {
    const firstCust = activeCustomers[0];
    setPayFormPartyId(firstCust?.id ?? ONE_TIME_PARTY_OPTION);
    setPayFormDate(today);
    setPayFormMethod('bank_transfer');
    setPayCashAccountId('');
    setPayFormRef('');
    setPayFormNotes('');
    const curr = firstCust?.defaultCurrency || snapshot.business.defaultCurrency;
    setPayFormCurrency(curr);
    setPayFormRate('1');
    setPayFormAmount('0');
    setPayFormAllocMap({});
    setError(null);
    setRecordPayOpen(true);
  };

  const handleAutoAllocateNewPayment = () => {
    const decimals = getEffectiveDecimalPlaces(payFormCurrency, snapshot.settings.decimalPlacesOverride);
    let remaining = safeDecimal(payFormAmount);
    const nextMap: Record<string, string> = {};
    for (const inv of openInvoicesForForm) {
      if (remaining.lte(0)) break;
      const due = safeDecimal(invoiceBalances[inv.id]?.balanceDue ?? inv.grandTotal);
      if (due.lte(0)) continue;
      const take = Decimal.min(remaining, due);
      nextMap[inv.id] = take.toFixed(decimals);
      remaining = remaining.minus(take);
    }
    setPayFormAllocMap(nextMap);
  };

  const newPaymentSummary = useMemo(() => {
    const dec = getEffectiveDecimalPlaces(payFormCurrency, snapshot.settings.decimalPlacesOverride);
    const totalAmt = safeDecimal(payFormAmount);
    const allocated = Object.entries(payFormAllocMap).reduce((acc, [invId, val]) => {
      if (!openInvoicesForForm.some((i) => i.id === invId)) return acc;
      return acc.plus(safeDecimal(val));
    }, new Decimal(0));
    const unallocated = totalAmt.minus(allocated);
    return {
      totalAllocated: allocated.toFixed(dec),
      unallocated: unallocated.toFixed(dec),
      isOverAllocated: unallocated.lt(0),
    };
  }, [payFormAmount, payFormAllocMap, openInvoicesForForm, payFormCurrency, snapshot.settings.decimalPlacesOverride]);

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!payFormPartyId) {
      setError('Select a customer or one-time recipient.');
      return;
    }
    if (safeDecimal(payFormAmount).lte(0)) {
      setError('Payment amount must be greater than zero.');
      return;
    }
    if (newPaymentSummary.isOverAllocated) {
      setError('Allocated amounts exceed the total payment amount.');
      return;
    }
    const allocations = openInvoicesForForm
      .map((inv) => ({
        invoiceId: inv.id,
        allocatedAmount: payFormAllocMap[inv.id] || '0',
      }))
      .filter((a) => safeDecimal(a.allocatedAmount).gt(0));

    const isOneTime = payFormPartyId === ONE_TIME_PARTY_OPTION;
    if (isOneTime && allocations.length === 0) {
      setError('Select at least one open one-time recipient invoice allocation.');
      return;
    }

    const firstAllocatedInv = allocations.length > 0 ? invoiceMap.get(allocations[0].invoiceId) : undefined;
    const recipientLabel = isOneTime && firstAllocatedInv ? getInvoiceRecipientName(firstAllocatedInv) : null;

    setBusy(true);
    try {
      const saved = await repo.recordCustomerPayment(snapshot.business.id, {
        partyId: isOneTime ? null : payFormPartyId,
        recipientLabel,
        paymentDate: payFormDate,
        transactionCurrency: payFormCurrency,
        exchangeRate: payFormCurrency === snapshot.business.defaultCurrency ? '1' : payFormRate,
        amount: payFormAmount,
        paymentMethod: payFormMethod,
        cashAccountId: payCashAccountId || null,
        referenceNo: payFormRef.trim() || null,
        notes: payFormNotes.trim() || null,
        allocations,
      });
      setRecordPayOpen(false);
      setNotice(`Recorded payment ${saved.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record payment.');
    } finally {
      setBusy(false);
    }
  };

  // Allocate remaining credit on existing payment
  const openInvoicesForAllocModal = useMemo(() => {
    if (!allocatingPayment) return [];
    return issuedInvoices.filter((inv) => {
      if (inv.partyId !== allocatingPayment.partyId) return false;
      if (inv.transactionCurrency !== allocatingPayment.transactionCurrency) return false;
      const due = safeDecimal(invoiceBalances[inv.id]?.balanceDue ?? inv.grandTotal);
      return due.gt(0);
    });
  }, [allocatingPayment, issuedInvoices, invoiceBalances]);

  const handleConfirmAllocateRemaining = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allocatingPayment) return;
    setError(null);
    const allocations = openInvoicesForAllocModal
      .map((inv) => ({
        invoiceId: inv.id,
        allocatedAmount: allocModalMap[inv.id] || '0',
      }))
      .filter((a) => new Decimal(a.allocatedAmount || 0).gt(0));
    if (allocations.length === 0) {
      setError('Enter at least one positive allocation amount.');
      return;
    }
    setBusy(true);
    try {
      const updated = await repo.allocateCustomerPayment(snapshot.business.id, allocatingPayment.id, allocations);
      setAllocatingPayment(null);
      setAllocModalMap({});
      setNotice(`Allocated credit from ${updated.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to allocate payment credit.');
    } finally {
      setBusy(false);
    }
  };

  // Open Refund / Reversal modal
  const openRefundModal = (payment: CustomerPayment, initialType: RefundType = 'refund') => {
    const metrics = getCustomerPaymentMetrics(payment, refunds, snapshot.settings.decimalPlacesOverride);
    const dec = getEffectiveDecimalPlaces(payment.transactionCurrency, snapshot.settings.decimalPlacesOverride);
    setRefundingPayment(payment);
    setRefundType(initialType);
    setRefundDate(today);
    setRefundMethod(payment.paymentMethod);
    setRefundCashAccountId('');
    setRefundRef('');
    setRefundReason('');

    const initAlloc: Record<string, string> = {};
    if (initialType === 'reversal') {
      let sum = new Decimal(0);
      for (const alloc of payment.allocations) {
        const rem = getAllocationRefundableRemaining(
          alloc,
          refunds,
          payment.transactionCurrency,
          snapshot.settings.decimalPlacesOverride,
        );
        initAlloc[alloc.id] = rem;
        sum = sum.plus(rem);
      }
      setRefundAllocMap(initAlloc);
      setRefundAmount(metrics.availableToRefund);
    } else {
      for (const alloc of payment.allocations) {
        initAlloc[alloc.id] = new Decimal(0).toFixed(dec);
      }
      setRefundAllocMap(initAlloc);
      setRefundAmount(metrics.availableToRefund);
    }
    setError(null);
  };

  const refundModalPreview = useMemo(() => {
    if (!refundingPayment) return null;
    const dec = getEffectiveDecimalPlaces(refundingPayment.transactionCurrency, snapshot.settings.decimalPlacesOverride);
    const metrics = getCustomerPaymentMetrics(refundingPayment, refunds, snapshot.settings.decimalPlacesOverride);
    const totalRefund = safeDecimal(refundAmount);
    const sumAlloc = refundingPayment.allocations.reduce(
      (acc, a) => acc.plus(safeDecimal(refundAllocMap[a.id])),
      new Decimal(0),
    );
    const unallocatedPart = totalRefund.minus(sumAlloc);
    const maxUnallocated = new Decimal(metrics.availableToAllocate);
    return {
      metrics,
      sumAlloc: sumAlloc.toFixed(dec),
      unallocatedPart: unallocatedPart.toFixed(dec),
      exceedsRefundable: totalRefund.gt(metrics.availableToRefund),
      allocExceedsTotal: unallocatedPart.lt(0),
      unallocatedExceedsCredit: unallocatedPart.gt(maxUnallocated),
    };
  }, [refundingPayment, refundAmount, refundAllocMap, refunds, snapshot.settings.decimalPlacesOverride]);

  const handleConfirmRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundingPayment || !refundModalPreview) return;
    setError(null);
    if (!refundReason.trim()) {
      setError('A refund or reversal reason is required.');
      return;
    }
    if (new Decimal(refundAmount || 0).lte(0)) {
      setError('Refund amount must be greater than zero.');
      return;
    }
    if (refundModalPreview.exceedsRefundable) {
      setError('Refund amount exceeds remaining refundable balance on this payment.');
      return;
    }
    if (refundModalPreview.allocExceedsTotal) {
      setError('Allocation refund breakdown exceeds the total refund amount.');
      return;
    }
    if (refundModalPreview.unallocatedExceedsCredit) {
      setError(
        `Unallocated refund (${refundModalPreview.unallocatedPart}) exceeds unallocated payment credit (${refundModalPreview.metrics.availableToAllocate}). Specify which invoice allocations are being refunded.`,
      );
      return;
    }

    const refundAllocations = refundingPayment.allocations
      .map((a) => ({
        originalAllocationId: a.id,
        refundedAmount: refundAllocMap[a.id] || '0',
      }))
      .filter((ra) => new Decimal(ra.refundedAmount || 0).gt(0));

    setBusy(true);
    try {
      const saved = await repo.recordPaymentRefund(snapshot.business.id, {
        paymentId: refundingPayment.id,
        refundType,
        refundDate,
        amount: refundAmount,
        paymentMethod: refundMethod,
        cashAccountId: refundCashAccountId || null,
        referenceNo: refundRef.trim() || null,
        reason: refundReason.trim(),
        refundAllocations,
      });
      setRefundingPayment(null);
      setNotice(`Recorded ${saved.refundType} ${saved.refundNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record refund.');
    } finally {
      setBusy(false);
    }
  };

  const handleVoidRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidingRefund) return;
    if (!auditReason.trim()) {
      setError('Void reason is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const voided = await repo.voidPaymentRefund(snapshot.business.id, voidingRefund.id, auditReason);
      setVoidingRefund(null);
      setAuditReason('');
      setNotice(`Voided refund ${voided.refundNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void refund.');
    } finally {
      setBusy(false);
    }
  };

  // Credit Note handlers
  const openCreditNoteModal = () => {
    const firstCust = activeCustomers[0];
    setCnFormPartyId(firstCust?.id ?? ONE_TIME_PARTY_OPTION);
    setCnFormInvoiceId('');
    setCnFormDate(today);
    setCnFormCurrency(firstCust?.defaultCurrency || snapshot.business.defaultCurrency);
    setCnFormRate('1');
    setCnFormAmount('0');
    setCnFormReason('');
    setError(null);
    setIssueCnOpen(true);
  };

  const eligibleCnInvoices = useMemo(() => {
    if (!cnFormPartyId) return [];
    const targetPartyId = cnFormPartyId === ONE_TIME_PARTY_OPTION ? null : cnFormPartyId;
    return issuedInvoices.filter((inv) => {
      if (inv.partyId !== targetPartyId) return false;
      const due = safeDecimal(invoiceBalances[inv.id]?.balanceDue ?? inv.grandTotal);
      return due.gt(0);
    });
  }, [issuedInvoices, cnFormPartyId, invoiceBalances]);

  const handleIssueCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!cnFormPartyId) {
      setError('Select a customer or one-time recipient.');
      return;
    }
    const isOneTime = cnFormPartyId === ONE_TIME_PARTY_OPTION;
    if (isOneTime && !cnFormInvoiceId) {
      setError('Select the one-time recipient invoice to apply this credit note.');
      return;
    }
    if (!cnFormReason.trim()) {
      setError('A reason is required to issue a credit note.');
      return;
    }
    const selectedInv = cnFormInvoiceId ? invoiceMap.get(cnFormInvoiceId) : undefined;
    const recipientLabel = isOneTime && selectedInv ? getInvoiceRecipientName(selectedInv) : null;

    setBusy(true);
    try {
      const saved = await repo.issueCreditNote(snapshot.business.id, {
        partyId: isOneTime ? null : cnFormPartyId,
        recipientLabel,
        invoiceId: cnFormInvoiceId || null,
        issueDate: cnFormDate,
        transactionCurrency: cnFormCurrency,
        exchangeRate: cnFormCurrency === snapshot.business.defaultCurrency ? '1' : cnFormRate,
        totalAmount: cnFormAmount,
        reason: cnFormReason.trim(),
      });
      setIssueCnOpen(false);
      setNotice(`Issued credit note ${saved.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue credit note.');
    } finally {
      setBusy(false);
    }
  };

  const handleVoidCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidingCn) return;
    if (!auditReason.trim()) {
      setError('Void reason is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const voided = await repo.voidCreditNote(snapshot.business.id, voidingCn.id, auditReason);
      setVoidingCn(null);
      setAuditReason('');
      setNotice(`Voided credit note ${voided.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void credit note.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportPaymentsCsv = async () => {
    if (!paymentsResult || paymentsResult.total === 0) return;
    setExportingCsv(true);
    setError(null);
    try {
      const allPayments: CustomerPayment[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const pageRes = await repo.queryCustomerPayments(snapshot.business.id, {
          search: paySearch,
          partyId: payPartyId,
          status: payStatus,
          dateFrom: payDateFrom || undefined,
          dateTo: payDateTo || undefined,
          page: currentPage,
          pageSize: 200,
        });
        allPayments.push(...pageRes.items);
        totalPages = pageRes.totalPages;
        currentPage += 1;
      } while (currentPage <= totalPages);

      exportRowsToCsv(
        `customer-payments-${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}.csv`,
        ['Payment #', 'Customer', 'Client Type', 'Date', 'Method', 'Reference', 'Currency', 'Amount', 'Allocated', 'Refunded', 'Status'],
        allPayments.map((p) => {
          const metrics = getCustomerPaymentMetrics(p, refunds, snapshot.settings.decimalPlacesOverride);
          return [
            p.documentNumber,
            getPaymentCustomerLabel(p),
            p.partyId ? 'Saved Customer' : 'One-Time Recipient',
            p.paymentDate,
            p.paymentMethod,
            p.referenceNo ?? '',
            p.transactionCurrency,
            p.amount,
            metrics.allocatedTotal,
            metrics.totalRefunded,
            p.status,
          ];
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export customer payments CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleExportCreditNotesCsv = async () => {
    if (!creditNotesResult || creditNotesResult.total === 0) return;
    setExportingCsv(true);
    setError(null);
    try {
      const allCreditNotes: CreditNote[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const pageRes = await repo.queryCreditNotes(snapshot.business.id, {
          search: cnSearch,
          partyId: cnPartyId,
          status: cnStatus,
          page: currentPage,
          pageSize: 200,
        });
        allCreditNotes.push(...pageRes.items);
        totalPages = pageRes.totalPages;
        currentPage += 1;
      } while (currentPage <= totalPages);

      exportRowsToCsv(
        `credit-notes-${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}.csv`,
        ['Credit Note #', 'Customer', 'Client Type', 'Invoice', 'Date', 'Currency', 'Amount', 'Reason', 'Status'],
        allCreditNotes.map((cn) => [
          cn.documentNumber,
          getCreditNoteCustomerLabel(cn),
          cn.partyId ? 'Saved Customer' : 'One-Time Recipient',
          cn.invoiceId ? invoiceMap.get(cn.invoiceId)?.documentNumber ?? cn.invoiceId : 'Unlinked',
          cn.issueDate,
          cn.transactionCurrency,
          cn.totalAmount,
          cn.reason,
          cn.status,
        ]),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export credit notes CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Customer Payments, Refunds &amp; Credit Notes
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Partial &amp; multi-invoice allocations, explicit refund/reversal breakdowns, and immutable receivables history.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {activeTab === 'payments' ? (
            <>
              <button
                type="button"
                onClick={handleExportPaymentsCsv}
                disabled={!paymentsResult || paymentsResult.total === 0 || exportingCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                {exportingCsv ? 'Exporting...' : 'Export CSV'}
              </button>
              <button
                type="button"
                disabled={!paymentsEnabled}
                onClick={openRecordPaymentModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Record Customer Payment
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleExportCreditNotesCsv}
                disabled={!creditNotesResult || creditNotesResult.total === 0 || exportingCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                {exportingCsv ? 'Exporting...' : 'Export CSV'}
              </button>
              <button
                type="button"
                disabled={!paymentsEnabled}
                onClick={openCreditNoteModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                Issue Credit Note
              </button>
            </>
          )}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setActiveTab('payments')}
          className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
            activeTab === 'payments'
              ? 'border-slate-900 dark:border-blue-500 text-slate-900 dark:text-slate-100'
              : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          Customer Payments &amp; Refunds
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('credit_notes')}
          className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
            activeTab === 'credit_notes'
              ? 'border-slate-900 dark:border-blue-500 text-slate-900 dark:text-slate-100'
              : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          Credit Notes ({creditNotesResult?.total ?? 0})
        </button>
      </div>

      {!paymentsEnabled ? (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-100">
          <Lock className="h-4 w-4 shrink-0" />
          <span>
            The <strong>Customer Payments</strong> module is disabled in Business Settings. Historical receipts, refunds, and credit notes remain readable, while new entries and voids are blocked.
          </span>
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 flex items-center justify-between gap-4 text-xs text-emerald-800 dark:text-emerald-200">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-600">
            Dismiss
          </button>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {activeTab === 'payments' ? (
        <>
          {/* Filters */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="relative lg:col-span-2">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={paySearch}
                onChange={(e) => {
                  setPaySearch(e.target.value);
                  setPayPage(1);
                }}
                placeholder="Search payment #, ref #, notes..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            <select
              aria-label="Filter by customer"
              value={payPartyId}
              onChange={(e) => {
                setPayPartyId(e.target.value);
                setPayPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Customers</option>
              <option value={ONE_TIME_PARTY_OPTION}>One-Time Recipients</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by payment status"
              value={payStatus}
              onChange={(e) => {
                setPayStatus(e.target.value as PaymentLifecycleStatus | 'all');
                setPayPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Statuses</option>
              <option value="recorded">Recorded</option>
              <option value="reversed">Reversed</option>
            </select>
            <input
              type="date"
              aria-label="Payment date from"
              value={payDateFrom}
              onChange={(e) => {
                setPayDateFrom(e.target.value);
                setPayPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
            <input
              type="date"
              aria-label="Payment date to"
              value={payDateTo}
              onChange={(e) => {
                setPayDateTo(e.target.value);
                setPayPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
          </div>

          {/* Payments Table */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading customer payments...</div>
            ) : !paymentsResult || paymentsResult.items.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No customer payments found</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Record full, partial, or multi-invoice customer payments with automatic balance updates.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4">Payment #</th>
                      <th className="py-3 px-4">Customer</th>
                      <th className="py-3 px-4">Date &amp; Method</th>
                      <th className="py-3 px-4">Invoice Allocations</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Amount / Net</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {paymentsResult.items.map((p) => {
                      const metrics = getCustomerPaymentMetrics(p, refunds, snapshot.settings.decimalPlacesOverride);
                      const customerName = getPaymentCustomerLabel(p);
                      const isOneTime = p.partyId === null;
                      const canAllocate =
                        paymentsEnabled &&
                        p.status === 'recorded' &&
                        new Decimal(metrics.availableToAllocate).gt(0);
                      const canRefund =
                        paymentsEnabled && new Decimal(metrics.availableToRefund).gt(0);

                      return (
                        <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                              {p.documentNumber}
                            </div>
                            {p.referenceNo ? (
                              <div className="text-[11px] text-slate-400">Ref: {p.referenceNo}</div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>{customerName}</span>
                              {isOneTime ? (
                                <span className="text-[10px] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 rounded px-1.5 py-0.5">
                                  One-time
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="tabular-nums-mono text-slate-700 dark:text-slate-300">{p.paymentDate}</div>
                            <div className="text-[11px] text-slate-400 capitalize">
                              {p.paymentMethod.replace('_', ' ')}
                            </div>
                          </td>
                          <td className="py-3 px-4 space-y-1">
                            {p.allocations.length === 0 ? (
                              <span className="text-[11px] text-amber-700 dark:text-amber-300">
                                Unallocated credit
                              </span>
                            ) : (
                              p.allocations.map((a) => {
                                const invNum = invoiceMap.get(a.invoiceId)?.documentNumber ?? 'Invoice';
                                return (
                                  <div key={a.id} className="text-[11px] text-slate-700 dark:text-slate-300 tabular-nums-mono">
                                    <span className="font-medium">{invNum}</span>:{' '}
                                    {formatCurrency(a.allocatedAmount, p.transactionCurrency, {
                                      decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                      roundingMode: snapshot.settings.roundingMode,
                                    })}
                                  </div>
                                );
                              })
                            )}
                            {new Decimal(metrics.availableToAllocate).gt(0) ? (
                              <div className="text-[11px] text-blue-600 dark:text-blue-400 tabular-nums-mono">
                                Unallocated:{' '}
                                {formatCurrency(metrics.availableToAllocate, p.transactionCurrency, {
                                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                  roundingMode: snapshot.settings.roundingMode,
                                })}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                                p.status === 'recorded'
                                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                  : 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                              }`}
                            >
                              {p.status}
                            </span>
                            {new Decimal(metrics.totalRefunded).gt(0) ? (
                              <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5 tabular-nums-mono">
                                Refunded:{' '}
                                {formatCurrency(metrics.totalRefunded, p.transactionCurrency, {
                                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                  roundingMode: snapshot.settings.roundingMode,
                                })}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {formatCurrency(p.amount, p.transactionCurrency, {
                                decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                roundingMode: snapshot.settings.roundingMode,
                              })}
                            </div>
                            {p.transactionCurrency !== p.baseCurrency ? (
                              <div className="text-[11px] text-slate-400">
                                {formatCurrency(p.baseAmount, p.baseCurrency, {
                                  roundingMode: snapshot.settings.roundingMode,
                                })}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {canAllocate ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAllocatingPayment(p);
                                    setAllocModalMap({});
                                    setError(null);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 dark:border-blue-800 px-2 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                                >
                                  <ArrowRightLeft className="h-3 w-3" />
                                  Allocate
                                </button>
                              ) : null}
                              {canRefund ? (
                                <button
                                  type="button"
                                  onClick={() => openRefundModal(p, 'refund')}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Refund / Reverse
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Payment Refunds & Reversals History */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Payment Refunds &amp; Reversals
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Explicitly linked to original payments and invoice allocations. Unallocated refunds never reduce invoice balances automatically.
                </p>
              </div>
            </div>
            {refunds.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">No refunds or payment reversals recorded yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2.5 px-4">Refund #</th>
                      <th className="py-2.5 px-4">Original Payment</th>
                      <th className="py-2.5 px-4">Type &amp; Date</th>
                      <th className="py-2.5 px-4">Allocation Breakdown</th>
                      <th className="py-2.5 px-4">Reason</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {refunds.map((ref) => {
                      const origPay = paymentNumberMap.get(ref.originalPaymentId);
                      const curr = origPay?.transactionCurrency || snapshot.business.defaultCurrency;
                      return (
                        <tr key={ref.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-4 font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
                            {ref.refundNumber}
                          </td>
                          <td className="py-2.5 px-4 tabular-nums-mono text-slate-700 dark:text-slate-300">
                            {origPay?.documentNumber ?? ref.originalPaymentId.slice(0, 8)}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <span className="capitalize font-medium">{ref.refundType}</span>
                            <div className="text-[11px] text-slate-400 tabular-nums-mono">{ref.refundDate}</div>
                          </td>
                          <td className="py-2.5 px-4 space-y-0.5 text-[11px]">
                            {ref.allocations.map((ra) => (
                              <div key={ra.id} className="tabular-nums-mono text-slate-700 dark:text-slate-300">
                                {invoiceMap.get(ra.invoiceId)?.documentNumber ?? 'Invoice'}:{' '}
                                {formatCurrency(ra.refundedAmount, curr, {
                                  roundingMode: snapshot.settings.roundingMode,
                                })}
                              </div>
                            ))}
                            {new Decimal(ref.unallocatedRefundAmount || 0).gt(0) ? (
                              <div className="text-slate-500 tabular-nums-mono">
                                Unallocated credit:{' '}
                                {formatCurrency(ref.unallocatedRefundAmount, curr, {
                                  roundingMode: snapshot.settings.roundingMode,
                                })}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-2.5 px-4 max-w-xs text-slate-700 dark:text-slate-300">
                            {ref.reason}
                            {ref.voidReason ? (
                              <div className="text-[11px] text-red-600 dark:text-red-400">
                                Voided: {ref.voidReason}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <span
                              className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                                ref.status === 'recorded'
                                  ? 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                  : 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {ref.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-right font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
                            {formatCurrency(ref.amount, curr, { roundingMode: snapshot.settings.roundingMode })}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            {ref.status === 'recorded' && paymentsEnabled ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setVoidingRefund(ref);
                                  setAuditReason('');
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2 py-1 text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50"
                              >
                                <Ban className="h-3 w-3" />
                                Void
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : (
        /* Credit Notes Tab */
        <>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={cnSearch}
                onChange={(e) => {
                  setCnSearch(e.target.value);
                  setCnPage(1);
                }}
                placeholder="Search credit note #, reason..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            <select
              aria-label="Filter credit notes by customer"
              value={cnPartyId}
              onChange={(e) => {
                setCnPartyId(e.target.value);
                setCnPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Customers</option>
              <option value={ONE_TIME_PARTY_OPTION}>One-Time Recipients</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter credit notes by status"
              value={cnStatus}
              onChange={(e) => {
                setCnStatus(e.target.value as CreditNoteStatus | 'all');
                setCnPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Statuses</option>
              <option value="issued">Issued</option>
              <option value="voided">Voided</option>
            </select>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading credit notes...</div>
            ) : !creditNotesResult || creditNotesResult.items.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No credit notes found</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Issue credit notes to adjust issued customer invoices without mutating locked invoice totals.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4">Credit Note #</th>
                      <th className="py-3 px-4">Customer</th>
                      <th className="py-3 px-4">Applied Invoice</th>
                      <th className="py-3 px-4">Issue Date</th>
                      <th className="py-3 px-4">Reason</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Amount</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {creditNotesResult.items.map((cn) => (
                      <tr key={cn.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
                          {cn.documentNumber}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{getCreditNoteCustomerLabel(cn)}</span>
                            {cn.partyId === null ? (
                              <span className="text-[10px] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 rounded px-1.5 py-0.5">
                                One-time
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="py-3 px-4 tabular-nums-mono text-slate-700 dark:text-slate-300">
                          {cn.invoiceId ? invoiceMap.get(cn.invoiceId)?.documentNumber ?? 'Invoice' : 'Unlinked'}
                        </td>
                        <td className="py-3 px-4 tabular-nums-mono text-slate-600 dark:text-slate-300">
                          {cn.issueDate}
                        </td>
                        <td className="py-3 px-4 max-w-xs text-slate-700 dark:text-slate-300">
                          {cn.reason}
                          {cn.voidReason ? (
                            <div className="text-[11px] text-red-600 dark:text-red-400">Voided: {cn.voidReason}</div>
                          ) : null}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                              cn.status === 'issued'
                                ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                : 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                            }`}
                          >
                            {cn.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-semibold tabular-nums-mono text-slate-900 dark:text-slate-100">
                          {formatCurrency(cn.totalAmount, cn.transactionCurrency, {
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {cn.status === 'issued' && paymentsEnabled ? (
                            <button
                              type="button"
                              onClick={() => {
                                setVoidingCn(cn);
                                setAuditReason('');
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2 py-1 text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50"
                            >
                              <Ban className="h-3 w-3" />
                              Void
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">Locked</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Record Customer Payment Modal */}
      {recordPayOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleRecordPayment}
            className="w-full max-w-3xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl my-8"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Record Customer Payment
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Allocate a single payment across one or more open issued invoices, or retain unallocated credit.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setRecordPayOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="sm:col-span-2 block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Customer *</span>
                <select
                  required
                  value={payFormPartyId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setPayFormPartyId(nextId);
                    setPayFormAllocMap({});
                    const cust = activeCustomers.find((c) => c.id === nextId);
                    if (cust?.defaultCurrency) {
                      setPayFormCurrency(cust.defaultCurrency);
                      if (cust.defaultCurrency === snapshot.business.defaultCurrency) setPayFormRate('1');
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="">Select customer...</option>
                  <option value={ONE_TIME_PARTY_OPTION}>One-Time Recipient Invoices (Direct Payment)</option>
                  {activeCustomers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Payment Date *</span>
                <input
                  type="date"
                  required
                  value={payFormDate}
                  onChange={(e) => setPayFormDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Currency</span>
                <select
                  value={payFormCurrency}
                  onChange={(e) => {
                    setPayFormCurrency(e.target.value);
                    setPayFormAllocMap({});
                    if (e.target.value === snapshot.business.defaultCurrency) setPayFormRate('1');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Amount Received ({payFormCurrency}) *
                </span>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  required
                  value={payFormAmount}
                  onChange={(e) => setPayFormAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Method</span>
                <select
                  value={payFormMethod}
                  onChange={(e) => setPayFormMethod(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {PAYMENT_METHODS.map((pm) => (
                    <option key={pm.value} value={pm.value}>
                      {pm.label}
                    </option>
                  ))}
                </select>
              </label>

              <CashAccountSelect
                repo={repo}
                snapshot={snapshot}
                currency={payFormCurrency}
                value={payCashAccountId}
                onChange={setPayCashAccountId}
              />

              {payFormCurrency !== snapshot.business.defaultCurrency ? (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Exchange Rate</span>
                  <input
                    type="number"
                    step="0.000001"
                    min="0.000001"
                    required
                    value={payFormRate}
                    onChange={(e) => setPayFormRate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                  />
                </label>
              ) : null}

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Reference #</span>
                <input
                  type="text"
                  value={payFormRef}
                  onChange={(e) => setPayFormRef(e.target.value)}
                  placeholder="Cheque / Transfer ref"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="sm:col-span-2 block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Notes</span>
                <input
                  type="text"
                  value={payFormNotes}
                  onChange={(e) => setPayFormNotes(e.target.value)}
                  placeholder="Optional payment memo"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>
            </div>

            {/* Open Invoices Allocation Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Open Issued Invoices ({payFormCurrency})
                </h3>
                <button
                  type="button"
                  onClick={handleAutoAllocateNewPayment}
                  disabled={openInvoicesForForm.length === 0}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-40"
                >
                  Auto-Allocate Oldest First
                </button>
              </div>
              {openInvoicesForForm.length === 0 ? (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-3 text-xs text-slate-500">
                  No open issued invoices in {payFormCurrency} for this customer.
                  {snapshot.settings.allowOverpayment
                    ? ' This payment can be saved as unallocated customer credit.'
                    : ' Overpayment/unallocated credit is currently disabled in Business Settings.'}
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                      <tr>
                        <th className="py-2 px-3">Invoice #</th>
                        <th className="py-2 px-3">Due Date</th>
                        <th className="py-2 px-3 text-right">Total</th>
                        <th className="py-2 px-3 text-right">Balance Due</th>
                        <th className="py-2 px-3 text-right">Allocate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {openInvoicesForForm.map((inv) => {
                        const bal = invoiceBalances[inv.id]?.balanceDue ?? inv.grandTotal;
                        return (
                          <tr key={inv.id}>
                            <td className="py-2 px-3 font-medium tabular-nums-mono">
                              <div>{inv.documentNumber}</div>
                              {inv.partyId === null ? (
                                <div className="text-[10px] font-sans text-amber-700 dark:text-amber-300">
                                  {getInvoiceRecipientName(inv)}
                                </div>
                              ) : null}
                            </td>
                            <td className="py-2 px-3 tabular-nums-mono text-slate-500">{inv.dueDate || '—'}</td>
                            <td className="py-2 px-3 text-right tabular-nums-mono">
                              {formatCurrency(inv.grandTotal, inv.transactionCurrency)}
                            </td>
                            <td className="py-2 px-3 text-right tabular-nums-mono font-medium">
                              {formatCurrency(bal, inv.transactionCurrency)}
                            </td>
                            <td className="py-2 px-3 text-right">
                              <input
                                type="number"
                                step="0.0001"
                                min="0"
                                max={bal}
                                value={payFormAllocMap[inv.id] ?? ''}
                                onChange={(e) =>
                                  setPayFormAllocMap((prev) => ({ ...prev, [inv.id]: e.target.value }))
                                }
                                placeholder="0.00"
                                className="w-28 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-right text-xs tabular-nums-mono"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span>
                Allocated:{' '}
                <strong className="tabular-nums-mono">
                  {formatCurrency(newPaymentSummary.totalAllocated, payFormCurrency)}
                </strong>
              </span>
              <span className={newPaymentSummary.isOverAllocated ? 'text-red-600 font-semibold' : ''}>
                Unallocated Credit:{' '}
                <strong className="tabular-nums-mono">
                  {formatCurrency(newPaymentSummary.unallocated, payFormCurrency)}
                </strong>
              </span>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRecordPayOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {busy ? 'Recording...' : 'Record Payment'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Allocate Unallocated Customer Credit Modal */}
      {allocatingPayment ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleConfirmAllocateRemaining}
            className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Allocate Unallocated Credit ({allocatingPayment.documentNumber})
              </h2>
              <button type="button" onClick={() => setAllocatingPayment(null)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Available to allocate:{' '}
              <strong className="tabular-nums-mono">
                {formatCurrency(
                  getCustomerPaymentMetrics(allocatingPayment, refunds).availableToAllocate,
                  allocatingPayment.transactionCurrency,
                )}
              </strong>
            </p>
            {openInvoicesForAllocModal.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                No open issued invoices in {allocatingPayment.transactionCurrency} for this customer.
              </p>
            ) : (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Invoice #</th>
                      <th className="py-2 px-3 text-right">Balance Due</th>
                      <th className="py-2 px-3 text-right">Allocate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {openInvoicesForAllocModal.map((inv) => {
                      const bal = invoiceBalances[inv.id]?.balanceDue ?? inv.grandTotal;
                      return (
                        <tr key={inv.id}>
                          <td className="py-2 px-3 font-medium tabular-nums-mono">{inv.documentNumber}</td>
                          <td className="py-2 px-3 text-right tabular-nums-mono">
                            {formatCurrency(bal, inv.transactionCurrency)}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <input
                              type="number"
                              step="0.0001"
                              min="0"
                              max={bal}
                              value={allocModalMap[inv.id] ?? ''}
                              onChange={(e) => setAllocModalMap((prev) => ({ ...prev, [inv.id]: e.target.value }))}
                              placeholder="0.00"
                              className="w-28 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-right text-xs tabular-nums-mono"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAllocatingPayment(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || openInvoicesForAllocModal.length === 0}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                Confirm Allocation
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Payment Refund / Reversal Modal */}
      {refundingPayment && refundModalPreview ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleConfirmRefund}
            className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl my-8"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Refund or Reverse Payment {refundingPayment.documentNumber}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Remaining refundable: {formatCurrency(refundModalPreview.metrics.availableToRefund, refundingPayment.transactionCurrency)}
                </p>
              </div>
              <button type="button" onClick={() => setRefundingPayment(null)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Transaction Type</span>
                <select
                  value={refundType}
                  onChange={(e) => setRefundType(e.target.value as RefundType)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="refund">Customer Refund (Partial / Full)</option>
                  <option value="reversal">Payment Reversal (Bounced / Voided Receipt)</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Refund Date *</span>
                <input
                  type="date"
                  required
                  value={refundDate}
                  onChange={(e) => setRefundDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Total Refund Amount ({refundingPayment.transactionCurrency}) *
                </span>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  max={refundModalPreview.metrics.availableToRefund}
                  required
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Refund Method</span>
                <select
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {PAYMENT_METHODS.map((pm) => (
                    <option key={pm.value} value={pm.value}>
                      {pm.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="sm:col-span-2">
                <CashAccountSelect
                  repo={repo}
                  snapshot={snapshot}
                  currency={refundingPayment.transactionCurrency}
                  value={refundCashAccountId}
                  onChange={setRefundCashAccountId}
                  label="Refund from Cash / Bank Account (optional)"
                />
              </div>
            </div>

            {refundingPayment.allocations.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Linked Invoice Allocation Breakdown
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      const next: Record<string, string> = {};
                      let total = new Decimal(refundModalPreview.metrics.availableToAllocate);
                      for (const a of refundingPayment.allocations) {
                        const rem = getAllocationRefundableRemaining(a, refunds, refundingPayment.transactionCurrency);
                        next[a.id] = rem;
                        total = total.plus(rem);
                      }
                      setRefundAllocMap(next);
                      setRefundAmount(total.toString());
                    }}
                    className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Fill Full Remaining Allocations
                  </button>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                      <tr>
                        <th className="py-2 px-3">Invoice</th>
                        <th className="py-2 px-3 text-right">Refundable Remaining</th>
                        <th className="py-2 px-3 text-right">Refund Against Invoice</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {refundingPayment.allocations.map((alloc) => {
                        const maxRem = getAllocationRefundableRemaining(
                          alloc,
                          refunds,
                          refundingPayment.transactionCurrency,
                          snapshot.settings.decimalPlacesOverride,
                        );
                        return (
                          <tr key={alloc.id}>
                            <td className="py-2 px-3 font-medium tabular-nums-mono">
                              {invoiceMap.get(alloc.invoiceId)?.documentNumber ?? alloc.invoiceId}
                            </td>
                            <td className="py-2 px-3 text-right tabular-nums-mono">
                              {formatCurrency(maxRem, refundingPayment.transactionCurrency)}
                            </td>
                            <td className="py-2 px-3 text-right">
                              <input
                                type="number"
                                step="0.0001"
                                min="0"
                                max={maxRem}
                                value={refundAllocMap[alloc.id] ?? '0'}
                                onChange={(e) =>
                                  setRefundAllocMap((prev) => ({ ...prev, [alloc.id]: e.target.value }))
                                }
                                className="w-28 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-right text-xs tabular-nums-mono"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-xs flex flex-wrap justify-between gap-2">
              <span>
                Allocated to Invoices:{' '}
                <strong className="tabular-nums-mono">
                  {formatCurrency(refundModalPreview.sumAlloc, refundingPayment.transactionCurrency)}
                </strong>
              </span>
              <span className={refundModalPreview.unallocatedExceedsCredit ? 'text-red-600 font-semibold' : ''}>
                Unallocated Credit Refund:{' '}
                <strong className="tabular-nums-mono">
                  {formatCurrency(refundModalPreview.unallocatedPart, refundingPayment.transactionCurrency)}
                </strong>{' '}
                (max {formatCurrency(refundModalPreview.metrics.availableToAllocate, refundingPayment.transactionCurrency)})
              </span>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Audit Reason *</span>
              <textarea
                rows={2}
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="e.g., Returned damaged units / bounced cheque"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefundingPayment(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                {busy ? 'Processing...' : 'Confirm Refund / Reversal'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Issue Credit Note Modal */}
      {issueCnOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleIssueCreditNote}
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Issue Credit Note</h2>
              <button type="button" onClick={() => setIssueCnOpen(false)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="sm:col-span-2 block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Customer *</span>
                <select
                  required
                  value={cnFormPartyId}
                  onChange={(e) => {
                    setCnFormPartyId(e.target.value);
                    setCnFormInvoiceId('');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="">Select customer...</option>
                  <option value={ONE_TIME_PARTY_OPTION}>One-Time Recipient Invoices</option>
                  {activeCustomers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="sm:col-span-2 block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Apply to Invoice (Optional)</span>
                <select
                  value={cnFormInvoiceId}
                  onChange={(e) => {
                    const invId = e.target.value;
                    setCnFormInvoiceId(invId);
                    const inv = issuedInvoices.find((i) => i.id === invId);
                    if (inv) {
                      setCnFormCurrency(inv.transactionCurrency);
                      setCnFormRate(inv.exchangeRate || '1');
                      setCnFormAmount(invoiceBalances[inv.id]?.balanceDue ?? inv.grandTotal);
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="">Unlinked Customer Credit Note</option>
                  {eligibleCnInvoices.map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.documentNumber}
                      {inv.partyId === null ? ` (${getInvoiceRecipientName(inv)})` : ''} — Balance:{' '}
                      {formatCurrency(invoiceBalances[inv.id]?.balanceDue ?? inv.grandTotal, inv.transactionCurrency)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Issue Date *</span>
                <input
                  type="date"
                  required
                  value={cnFormDate}
                  onChange={(e) => setCnFormDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Currency</span>
                <select
                  value={cnFormCurrency}
                  disabled={Boolean(cnFormInvoiceId)}
                  onChange={(e) => {
                    setCnFormCurrency(e.target.value);
                    if (e.target.value === snapshot.business.defaultCurrency) setCnFormRate('1');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 disabled:opacity-60"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Credit Amount ({cnFormCurrency}) *
                </span>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  required
                  value={cnFormAmount}
                  onChange={(e) => setCnFormAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </label>

              {cnFormCurrency !== snapshot.business.defaultCurrency ? (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Exchange Rate</span>
                  <input
                    type="number"
                    step="0.000001"
                    min="0.000001"
                    required
                    value={cnFormRate}
                    onChange={(e) => setCnFormRate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                  />
                </label>
              ) : null}
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Reason *</span>
              <textarea
                rows={2}
                required
                value={cnFormReason}
                onChange={(e) => setCnFormReason(e.target.value)}
                placeholder="e.g., Post-delivery allowance or returned goods"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIssueCnOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Issuing...' : 'Issue Credit Note'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Void Refund or Void Credit Note Modal */}
      {voidingRefund || voidingCn ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={voidingRefund ? handleVoidRefund : handleVoidCreditNote}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {voidingRefund
                ? `Void Refund ${voidingRefund.refundNumber}`
                : `Void Credit Note ${voidingCn?.documentNumber}`}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Voiding restores the affected receivable balance while keeping the original audit record intact.
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Void Reason *</span>
              <textarea
                rows={3}
                required
                value={auditReason}
                onChange={(e) => setAuditReason(e.target.value)}
                placeholder="Enter mandatory audit reason..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setVoidingRefund(null);
                  setVoidingCn(null);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                Confirm Void
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
};
