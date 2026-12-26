import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import {
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  CreditCard,
  Download,
  Edit2,
  Eye,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { PurchaseBillModal } from '../components/PurchaseBillModal';
import { CashAccountSelect } from '../components/CashAccountSelect';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import { CURRENCIES, formatCurrency, getEffectiveDecimalPlaces } from '../lib/currency';
import { getVendorAllocationRefundableRemaining, getVendorPaymentMetrics } from '../lib/salesMath';
import type {
  BusinessWorkspaceSnapshot,
  DerivedPaymentStatus,
  DerivedPurchaseBillBalance,
  NavigationIntent,
  PaginatedResult,
  Party,
  PaymentLifecycleStatus,
  PaymentMethod,
  PurchaseBill,
  PurchaseBillLifecycleStatus,
  PurchaseBillQueryParams,
  RefundType,
  VendorPayment,
  VendorPaymentRefund,
} from '../types/openbiz';

interface PurchasesViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<void>;
  navigationIntent?: NavigationIntent | null;
}

const DERIVED_STATUS_STYLE: Record<DerivedPaymentStatus, string> = {
  draft: 'text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50',
  unpaid: 'text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50',
  partially_paid: 'text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50',
  paid: 'text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50',
  overdue: 'text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50',
  cancelled: 'text-red-700 dark:text-red-300 border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50',
};

const PAYMENT_METHODS: Array<{ value: PaymentMethod; label: string }> = [
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'online', label: 'Online' },
  { value: 'other', label: 'Other' },
];

export const PurchasesView: React.FC<PurchasesViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
  navigationIntent,
}) => {
  const purchasesEnabled = snapshot.modules.some((m) => m.moduleKey === 'purchases' && m.isEnabled);
  const today = new Date().toISOString().slice(0, 10);

  const [activeTab, setActiveTab] = useState<'bills' | 'vendor_payments'>('bills');

  // Shared Lookups
  const [vendors, setVendors] = useState<Party[]>([]);
  const [allIssuedBills, setAllIssuedBills] = useState<PurchaseBill[]>([]);
  const [billBalances, setBillBalances] = useState<Record<string, DerivedPurchaseBillBalance>>({});

  // Purchase Bills Tab State
  const [billSearch, setBillSearch] = useState('');
  const [billStatus, setBillStatus] = useState<PurchaseBillLifecycleStatus | 'all'>('all');
  const [billDateFrom, setBillDateFrom] = useState('');
  const [billDateTo, setBillDateTo] = useState('');
  const [billSortBy, setBillSortBy] = useState<PurchaseBillQueryParams['sortBy']>('issueDate');
  const [billSortDir, setBillSortDir] = useState<'asc' | 'desc'>('desc');
  const [billPage, setBillPage] = useState(1);
  const [billsResult, setBillsResult] = useState<PaginatedResult<PurchaseBill> | null>(null);

  // Vendor Payments Tab State
  const [vpSearch, setVpSearch] = useState('');
  const [vpPartyId, setVpPartyId] = useState('all');
  const [vpStatus, setVpStatus] = useState<PaymentLifecycleStatus | 'all'>('all');
  const [vpPage, setVpPage] = useState(1);
  const [vpResult, setVpResult] = useState<PaginatedResult<VendorPayment> | null>(null);
  const [vendorRefunds, setVendorRefunds] = useState<VendorPaymentRefund[]>([]);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Modals for Purchase Bills
  const [billEditorOpen, setBillEditorOpen] = useState(false);
  const [editingBill, setEditingBill] = useState<PurchaseBill | null>(null);
  const [viewingBill, setViewingBill] = useState<PurchaseBill | null>(null);
  const [deletingBill, setDeletingBill] = useState<PurchaseBill | null>(null);
  const [cancellingBill, setCancellingBill] = useState<PurchaseBill | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Modals for Vendor Payments & Refunds
  const [recordVpOpen, setRecordVpOpen] = useState(false);
  const [allocatingVp, setAllocatingVp] = useState<VendorPayment | null>(null);
  const [refundingVp, setRefundingVp] = useState<VendorPayment | null>(null);
  const [voidingVr, setVoidingVr] = useState<VendorPaymentRefund | null>(null);
  const [voidReason, setVoidReason] = useState('');

  // Record Vendor Payment Form State
  const [vpFormPartyId, setVpFormPartyId] = useState('');
  const [vpFormDate, setVpFormDate] = useState(today);
  const [vpFormMethod, setVpFormMethod] = useState<PaymentMethod>('bank_transfer');
  const [vpCashAccountId, setVpCashAccountId] = useState('');
  const [vpFormRef, setVpFormRef] = useState('');
  const [vpFormNotes, setVpFormNotes] = useState('');
  const [vpFormCurrency, setVpFormCurrency] = useState(snapshot.business.defaultCurrency);
  const [vpFormRate, setVpFormRate] = useState('1');
  const [vpFormAmount, setVpFormAmount] = useState('0');
  const [vpFormAllocMap, setVpFormAllocMap] = useState<Record<string, string>>({});

  // Allocate Remaining Vendor Credit Map
  const [vpAllocModalMap, setVpAllocModalMap] = useState<Record<string, string>>({});

  // Vendor Refund Form State
  const [vrType, setVrType] = useState<RefundType>('refund');
  const [vrDate, setVrDate] = useState(today);
  const [vrMethod, setVrMethod] = useState<PaymentMethod>('bank_transfer');
  const [vrCashAccountId, setVrCashAccountId] = useState('');
  const [vrAmount, setVrAmount] = useState('0');
  const [vrReason, setVrReason] = useState('');
  const [vrAllocMap, setVrAllocMap] = useState<Record<string, string>>({});

  const vendorMap = useMemo(() => {
    const m = new Map<string, Party>();
    vendors.forEach((v) => m.set(v.id, v));
    return m;
  }, [vendors]);

  const billMap = useMemo(() => {
    const m = new Map<string, PurchaseBill>();
    allIssuedBills.forEach((b) => m.set(b.id, b));
    return m;
  }, [allIssuedBills]);

  const vpNumberMap = useMemo(() => {
    const m = new Map<string, VendorPayment>();
    (vpResult?.items ?? []).forEach((vp) => m.set(vp.id, vp));
    return m;
  }, [vpResult]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [vendRes, billsPageRes, issuedBillsRes, vpRes, vrRes] = await Promise.all([
        repo.queryParties(snapshot.business.id, { role: 'vendor', status: 'all', pageSize: 200 }),
        repo.queryPurchaseBills(snapshot.business.id, {
          search: billSearch,
          status: billStatus,
          dateFrom: billDateFrom || undefined,
          dateTo: billDateTo || undefined,
          sortBy: billSortBy,
          sortDir: billSortDir,
          page: billPage,
          pageSize: 12,
        }),
        repo.queryPurchaseBills(snapshot.business.id, { status: 'issued', sortBy: 'dueDate', sortDir: 'asc', pageSize: 300 }),
        repo.queryVendorPayments(snapshot.business.id, {
          search: vpSearch,
          partyId: vpPartyId,
          status: vpStatus,
          page: vpPage,
          pageSize: 15,
        }),
        repo.listVendorPaymentRefunds(snapshot.business.id),
      ]);
      const allBillIds = Array.from(
        new Set([...billsPageRes.items.map((b) => b.id), ...issuedBillsRes.items.map((b) => b.id)]),
      );
      const balances = await repo.getPurchaseBillBalances(snapshot.business.id, allBillIds);
      setVendors(vendRes.items);
      setBillsResult(billsPageRes);
      setAllIssuedBills(issuedBillsRes.items);
      setBillBalances(balances);
      setVpResult(vpRes);
      setVendorRefunds(vrRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load purchases data.');
    } finally {
      setLoading(false);
    }
  }, [
    repo,
    snapshot.business.id,
    billSearch,
    billStatus,
    billDateFrom,
    billDateTo,
    billSortBy,
    billSortDir,
    billPage,
    vpSearch,
    vpPartyId,
    vpStatus,
    vpPage,
  ]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    if (navigationIntent.action === 'create') {
      handledIntentRef.current = navigationIntent.token;
      setActiveTab('bills');
      setEditingBill(null);
      setBillEditorOpen(true);
    } else if (navigationIntent.recordId) {
      if (navigationIntent.recordKind === 'Vendor Payment') {
        handledIntentRef.current = navigationIntent.token;
        setActiveTab('vendor_payments');
        if (navigationIntent.searchHint) {
          setVpSearch(navigationIntent.searchHint);
          setVpPage(1);
        }
      } else {
        let cancelled = false;
        const intentToken = navigationIntent.token;
        const searchHint = navigationIntent.searchHint;
        setActiveTab('bills');
        repo
          .getPurchaseBill(snapshot.business.id, navigationIntent.recordId)
          .then((bill) => {
            if (cancelled) return;
            handledIntentRef.current = intentToken;
            if (bill.status === 'draft') {
              setEditingBill(bill);
              setBillEditorOpen(true);
            } else {
              setViewingBill(bill);
            }
          })
          .catch(() => {
            if (!cancelled) {
              handledIntentRef.current = intentToken;
              if (searchHint) {
                setBillSearch(searchHint);
                setBillPage(1);
              }
            }
          });
        return () => {
          cancelled = true;
        };
      }
    }
  }, [navigationIntent, repo, snapshot.business.id]);

  const activeVendors = useMemo(() => vendors.filter((v) => v.isActive), [vendors]);

  const handleIssueBill = async (bill: PurchaseBill) => {
    setBusy(true);
    setError(null);
    try {
      const issued = await repo.issuePurchaseBill(snapshot.business.id, bill.id);
      setNotice(`Issued purchase bill ${issued.documentNumber}. Payable balance is now locked.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue purchase bill.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCancelBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancellingBill) return;
    if (!cancelReason.trim()) {
      setError('A cancellation reason is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const cancelled = await repo.cancelPurchaseBill(snapshot.business.id, cancellingBill.id, cancelReason);
      setCancellingBill(null);
      setCancelReason('');
      setNotice(`Cancelled purchase bill ${cancelled.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel purchase bill.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBillDraft = async () => {
    if (!deletingBill) return;
    setBusy(true);
    setError(null);
    try {
      await repo.deletePurchaseBillDraft(snapshot.business.id, deletingBill.id);
      setDeletingBill(null);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete draft bill.');
    } finally {
      setBusy(false);
    }
  };

  const openPayVendorBillModal = (bill?: PurchaseBill) => {
    setActiveTab('vendor_payments');
    if (bill) {
      const bal = billBalances[bill.id]?.balanceDue ?? bill.grandTotal;
      setVpFormPartyId(bill.partyId);
      setVpFormCurrency(bill.transactionCurrency);
      setVpFormRate(bill.exchangeRate || '1');
      setVpFormAmount(bal);
      setVpFormAllocMap({ [bill.id]: bal });
    } else {
      const first = activeVendors[0];
      setVpFormPartyId(first?.id ?? '');
      setVpFormCurrency(first?.defaultCurrency || snapshot.business.defaultCurrency);
      setVpFormRate('1');
      setVpFormAmount('0');
      setVpFormAllocMap({});
    }
    setVpFormDate(today);
    setVpFormMethod('bank_transfer');
    setVpCashAccountId('');
    setVpFormRef('');
    setVpFormNotes('');
    setError(null);
    setRecordVpOpen(true);
  };

  const openBillsForForm = useMemo(() => {
    if (!vpFormPartyId) return [];
    return allIssuedBills.filter((b) => {
      if (b.partyId !== vpFormPartyId) return false;
      if (b.transactionCurrency !== vpFormCurrency) return false;
      const due = new Decimal(billBalances[b.id]?.balanceDue ?? b.grandTotal);
      return due.gt(0);
    });
  }, [allIssuedBills, vpFormPartyId, vpFormCurrency, billBalances]);

  const handleAutoAllocateVendorBills = () => {
    const dec = getEffectiveDecimalPlaces(vpFormCurrency, snapshot.settings.decimalPlacesOverride);
    let remaining = new Decimal(vpFormAmount || 0);
    const nextMap: Record<string, string> = {};
    for (const b of openBillsForForm) {
      if (remaining.lte(0)) break;
      const due = new Decimal(billBalances[b.id]?.balanceDue ?? b.grandTotal);
      if (due.lte(0)) continue;
      const take = Decimal.min(remaining, due);
      nextMap[b.id] = take.toFixed(dec);
      remaining = remaining.minus(take);
    }
    setVpFormAllocMap(nextMap);
  };

  const vpSummary = useMemo(() => {
    const dec = getEffectiveDecimalPlaces(vpFormCurrency, snapshot.settings.decimalPlacesOverride);
    const totalAmt = new Decimal(vpFormAmount || 0);
    const allocated = Object.entries(vpFormAllocMap).reduce((acc, [billId, val]) => {
      if (!openBillsForForm.some((b) => b.id === billId)) return acc;
      return acc.plus(val || 0);
    }, new Decimal(0));
    const unallocated = totalAmt.minus(allocated);
    return {
      allocated: allocated.toFixed(dec),
      unallocated: unallocated.toFixed(dec),
      isOverAllocated: unallocated.lt(0),
    };
  }, [vpFormAmount, vpFormAllocMap, openBillsForForm, vpFormCurrency, snapshot.settings.decimalPlacesOverride]);

  const handleRecordVendorPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!vpFormPartyId) {
      setError('Select a vendor.');
      return;
    }
    if (new Decimal(vpFormAmount || 0).lte(0)) {
      setError('Payment amount must be greater than zero.');
      return;
    }
    if (vpSummary.isOverAllocated) {
      setError('Bill allocations exceed the total vendor payment amount.');
      return;
    }
    const allocations = openBillsForForm
      .map((b) => ({
        purchaseBillId: b.id,
        allocatedAmount: vpFormAllocMap[b.id] || '0',
      }))
      .filter((a) => new Decimal(a.allocatedAmount || 0).gt(0));

    setBusy(true);
    try {
      const saved = await repo.recordVendorPayment(snapshot.business.id, {
        partyId: vpFormPartyId,
        paymentDate: vpFormDate,
        transactionCurrency: vpFormCurrency,
        exchangeRate: vpFormCurrency === snapshot.business.defaultCurrency ? '1' : vpFormRate,
        amount: vpFormAmount,
        paymentMethod: vpFormMethod,
        cashAccountId: vpCashAccountId || null,
        referenceNo: vpFormRef.trim() || null,
        notes: vpFormNotes.trim() || null,
        allocations,
      });
      setRecordVpOpen(false);
      setNotice(`Recorded vendor payment ${saved.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record vendor payment.');
    } finally {
      setBusy(false);
    }
  };

  const openBillsForAllocModal = useMemo(() => {
    if (!allocatingVp) return [];
    return allIssuedBills.filter((b) => {
      if (b.partyId !== allocatingVp.partyId) return false;
      if (b.transactionCurrency !== allocatingVp.transactionCurrency) return false;
      return new Decimal(billBalances[b.id]?.balanceDue ?? b.grandTotal).gt(0);
    });
  }, [allocatingVp, allIssuedBills, billBalances]);

  const handleConfirmAllocateVp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allocatingVp) return;
    setError(null);
    const allocations = openBillsForAllocModal
      .map((b) => ({
        purchaseBillId: b.id,
        allocatedAmount: vpAllocModalMap[b.id] || '0',
      }))
      .filter((a) => new Decimal(a.allocatedAmount || 0).gt(0));
    if (allocations.length === 0) {
      setError('Enter at least one bill allocation.');
      return;
    }
    setBusy(true);
    try {
      const updated = await repo.allocateVendorPayment(snapshot.business.id, allocatingVp.id, allocations);
      setAllocatingVp(null);
      setVpAllocModalMap({});
      setNotice(`Allocated vendor payment ${updated.documentNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to allocate vendor payment.');
    } finally {
      setBusy(false);
    }
  };

  const openVendorRefundModal = (vp: VendorPayment) => {
    const metrics = getVendorPaymentMetrics(vp, vendorRefunds, snapshot.settings.decimalPlacesOverride);
    const dec = getEffectiveDecimalPlaces(vp.transactionCurrency, snapshot.settings.decimalPlacesOverride);
    setRefundingVp(vp);
    setVrType('refund');
    setVrDate(today);
    setVrMethod(vp.paymentMethod);
    setVrCashAccountId('');
    setVrAmount(metrics.availableToRefund);
    setVrReason('');
    const init: Record<string, string> = {};
    vp.allocations.forEach((a) => {
      init[a.id] = new Decimal(0).toFixed(dec);
    });
    setVrAllocMap(init);
    setError(null);
  };

  const vrModalPreview = useMemo(() => {
    if (!refundingVp) return null;
    const dec = getEffectiveDecimalPlaces(refundingVp.transactionCurrency, snapshot.settings.decimalPlacesOverride);
    const metrics = getVendorPaymentMetrics(refundingVp, vendorRefunds, snapshot.settings.decimalPlacesOverride);
    const totalRefund = new Decimal(vrAmount || 0);
    const sumAlloc = refundingVp.allocations.reduce((acc, a) => acc.plus(vrAllocMap[a.id] || 0), new Decimal(0));
    const unallocatedPart = totalRefund.minus(sumAlloc);
    return {
      metrics,
      sumAlloc: sumAlloc.toFixed(dec),
      unallocatedPart: unallocatedPart.toFixed(dec),
      exceedsRefundable: totalRefund.gt(metrics.availableToRefund),
      allocExceedsTotal: unallocatedPart.lt(0),
      unallocatedExceedsCredit: unallocatedPart.gt(metrics.availableToAllocate),
    };
  }, [refundingVp, vrAmount, vrAllocMap, vendorRefunds, snapshot.settings.decimalPlacesOverride]);

  const handleConfirmVendorRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundingVp || !vrModalPreview) return;
    setError(null);
    if (!vrReason.trim()) {
      setError('A vendor refund or reversal reason is required.');
      return;
    }
    if (vrModalPreview.exceedsRefundable || vrModalPreview.allocExceedsTotal || vrModalPreview.unallocatedExceedsCredit) {
      setError('Check refund allocation amounts against remaining bill allocations and unallocated credit.');
      return;
    }
    const refundAllocations = refundingVp.allocations
      .map((a) => ({
        originalAllocationId: a.id,
        refundedAmount: vrAllocMap[a.id] || '0',
      }))
      .filter((ra) => new Decimal(ra.refundedAmount || 0).gt(0));

    setBusy(true);
    try {
      const saved = await repo.recordVendorRefund(snapshot.business.id, {
        vendorPaymentId: refundingVp.id,
        refundType: vrType,
        refundDate: vrDate,
        amount: vrAmount,
        paymentMethod: vrMethod,
        cashAccountId: vrCashAccountId || null,
        reason: vrReason.trim(),
        refundAllocations,
      });
      setRefundingVp(null);
      setNotice(`Recorded vendor ${saved.refundType} ${saved.refundNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record vendor refund.');
    } finally {
      setBusy(false);
    }
  };

  const handleVoidVendorRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidingVr) return;
    if (!voidReason.trim()) {
      setError('Void reason is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const voided = await repo.voidVendorRefund(snapshot.business.id, voidingVr.id, voidReason);
      setVoidingVr(null);
      setVoidReason('');
      setNotice(`Voided vendor refund ${voided.refundNumber}.`);
      await Promise.all([loadData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void vendor refund.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportBillsCsv = async () => {
    if (!billsResult || billsResult.total === 0) return;
    setExportingCsv(true);
    setError(null);
    try {
      const allBills: PurchaseBill[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const pageRes = await repo.queryPurchaseBills(snapshot.business.id, {
          search: billSearch,
          status: billStatus,
          dateFrom: billDateFrom || undefined,
          dateTo: billDateTo || undefined,
          sortBy: billSortBy,
          sortDir: billSortDir,
          page: currentPage,
          pageSize: 200,
        });
        allBills.push(...pageRes.items);
        totalPages = pageRes.totalPages;
        currentPage += 1;
      } while (currentPage <= totalPages);

      const allBalances = await repo.getPurchaseBillBalances(
        snapshot.business.id,
        allBills.map((b) => b.id),
      );

      exportRowsToCsv(
        `purchase-bills-${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}.csv`,
        [
          'Bill #',
          'Vendor Ref #',
          'Vendor',
          'Bill Date',
          'Due Date',
          'Lifecycle Status',
          'Payment Status',
          'Currency',
          'Subtotal',
          'Taxable Amount',
          'Additional Taxes',
          'Gross Amount',
          'Withholding',
          'Final Payable',
          'Net Paid',
          'Balance Due',
        ],
        allBills.map((b) => {
          const bal = allBalances[b.id];
          return [
            b.documentNumber ?? 'DRAFT',
            b.vendorBillNumber ?? '',
            b.partySnapshot?.displayName || vendorMap.get(b.partyId)?.displayName || b.partyId,
            b.issueDate,
            b.dueDate ?? '',
            b.status,
            bal?.paymentStatus ?? b.status,
            b.transactionCurrency,
            b.subtotal,
            b.taxableAmount ?? b.subtotal,
            b.additionalTaxTotal ?? b.taxTotal,
            b.grossTotal ?? b.grandTotal,
            b.withholdingTotal ?? '0',
            b.grandTotal,
            bal?.netAmountPaid ?? '0',
            bal?.balanceDue ?? b.grandTotal,
          ];
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export purchase bills CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleExportVendorPaymentsCsv = async () => {
    if (!vpResult || vpResult.total === 0) return;
    setExportingCsv(true);
    setError(null);
    try {
      const allVp: VendorPayment[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const pageRes = await repo.queryVendorPayments(snapshot.business.id, {
          search: vpSearch,
          partyId: vpPartyId,
          status: vpStatus,
          page: currentPage,
          pageSize: 200,
        });
        allVp.push(...pageRes.items);
        totalPages = pageRes.totalPages;
        currentPage += 1;
      } while (currentPage <= totalPages);

      exportRowsToCsv(
        `vendor-payments-${snapshot.business.name.toLowerCase().replace(/\s+/g, '-')}.csv`,
        ['Payment #', 'Vendor', 'Date', 'Method', 'Reference', 'Currency', 'Amount', 'Allocated', 'Refunded', 'Status'],
        allVp.map((vp) => {
          const metrics = getVendorPaymentMetrics(vp, vendorRefunds, snapshot.settings.decimalPlacesOverride);
          return [
            vp.documentNumber,
            vendorMap.get(vp.partyId)?.displayName ?? vp.partyId,
            vp.paymentDate,
            vp.paymentMethod,
            vp.referenceNo ?? '',
            vp.transactionCurrency,
            vp.amount,
            metrics.allocatedTotal,
            metrics.totalRefunded,
            vp.status,
          ];
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export vendor payments CSV.');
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
            Purchases, Vendor Bills &amp; Payables
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Vendor purchase bills, bill allocations, and vendor refunds kept strictly separate from customer receivables.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {activeTab === 'bills' ? (
            <>
              <button
                type="button"
                onClick={handleExportBillsCsv}
                disabled={!billsResult || billsResult.total === 0 || exportingCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                {exportingCsv ? 'Exporting...' : 'Export CSV'}
              </button>
              <button
                type="button"
                disabled={!purchasesEnabled}
                onClick={() => {
                  setEditingBill(null);
                  setBillEditorOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                New Purchase Bill
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleExportVendorPaymentsCsv}
                disabled={!vpResult || vpResult.total === 0 || exportingCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                {exportingCsv ? 'Exporting...' : 'Export CSV'}
              </button>
              <button
                type="button"
                disabled={!purchasesEnabled}
                onClick={() => openPayVendorBillModal()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Record Vendor Payment
              </button>
            </>
          )}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setActiveTab('bills')}
          className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
            activeTab === 'bills'
              ? 'border-slate-900 dark:border-blue-500 text-slate-900 dark:text-slate-100'
              : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          Vendor Purchase Bills ({billsResult?.total ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('vendor_payments')}
          className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
            activeTab === 'vendor_payments'
              ? 'border-slate-900 dark:border-blue-500 text-slate-900 dark:text-slate-100'
              : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          Vendor Payments &amp; Refunds ({vpResult?.total ?? 0})
        </button>
      </div>

      {!purchasesEnabled ? (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-100">
          <Lock className="h-4 w-4 shrink-0" />
          <span>
            The <strong>Purchases &amp; Vendor Bills</strong> module is disabled in Business Settings. Existing bills and vendor payments remain readable, while edits, issuances, and payments are blocked.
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

      {activeTab === 'bills' ? (
        <>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="relative lg:col-span-2">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={billSearch}
                onChange={(e) => {
                  setBillSearch(e.target.value);
                  setBillPage(1);
                }}
                placeholder="Search bill #, vendor ref #, vendor..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            <select
              aria-label="Filter purchase bills by lifecycle status"
              value={billStatus}
              onChange={(e) => {
                setBillStatus(e.target.value as PurchaseBillLifecycleStatus | 'all');
                setBillPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Lifecycle States</option>
              <option value="draft">Draft</option>
              <option value="issued">Issued</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <input
              type="date"
              aria-label="Bill date from"
              value={billDateFrom}
              onChange={(e) => {
                setBillDateFrom(e.target.value);
                setBillPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
            <input
              type="date"
              aria-label="Bill date to"
              value={billDateTo}
              onChange={(e) => {
                setBillDateTo(e.target.value);
                setBillPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
            <select
              aria-label="Sort purchase bills"
              value={`${billSortBy}:${billSortDir}`}
              onChange={(e) => {
                const [sb, sd] = e.target.value.split(':');
                setBillSortBy(sb as PurchaseBillQueryParams['sortBy']);
                setBillSortDir(sd as 'asc' | 'desc');
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="issueDate:desc">Newest First</option>
              <option value="dueDate:asc">Earliest Due Date</option>
              <option value="grandTotal:desc">Highest Total</option>
              <option value="documentNumber:asc">Bill Number</option>
            </select>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading purchase bills...</div>
            ) : !billsResult || billsResult.items.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No purchase bills found</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Create and issue vendor purchase bills to track payables separately from customer invoices.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4">Bill #</th>
                      <th className="py-3 px-4">Vendor</th>
                      <th className="py-3 px-4">Issue / Due</th>
                      <th className="py-3 px-4">Derived Status</th>
                      <th className="py-3 px-4 text-right">Total</th>
                      <th className="py-3 px-4 text-right">Net Paid</th>
                      <th className="py-3 px-4 text-right">Balance Due</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {billsResult.items.map((bill) => {
                      const vendorName =
                        bill.partySnapshot?.displayName || vendorMap.get(bill.partyId)?.displayName || 'Vendor';
                      const bal = billBalances[bill.id];
                      const paymentStatus: DerivedPaymentStatus =
                        bal?.paymentStatus ?? (bill.status === 'draft' ? 'draft' : bill.status === 'cancelled' ? 'cancelled' : 'unpaid');
                      const netPaid = bal?.netAmountPaid ?? '0';
                      const balanceDue = bal?.balanceDue ?? (bill.status === 'cancelled' ? '0' : bill.grandTotal);
                      const isLocked = bill.lockedAt !== null;
                      const canPay =
                        purchasesEnabled && bill.status === 'issued' && new Decimal(balanceDue).gt(0);

                      return (
                        <tr key={bill.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono flex items-center gap-1.5">
                              {bill.documentNumber ?? 'DRAFT'}
                              {isLocked ? <Lock className="h-3 w-3 text-slate-400" /> : null}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {bill.vendorBillNumber ? `Ref: ${bill.vendorBillNumber} · ` : ''}
                              {bill.items.length} line{bill.items.length === 1 ? '' : 's'}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-medium text-slate-900 dark:text-slate-100">{vendorName}</div>
                            {bill.status === 'cancelled' && bill.cancelReason ? (
                              <div className="text-[11px] text-red-600 dark:text-red-400 truncate max-w-[200px]">
                                Reason: {bill.cancelReason}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap tabular-nums-mono text-slate-600 dark:text-slate-300">
                            <div>{bill.issueDate}</div>
                            <div className="text-[11px] text-slate-400">
                              {bill.dueDate ? `Due: ${bill.dueDate}` : 'No due date'}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${DERIVED_STATUS_STYLE[paymentStatus]}`}
                            >
                              {paymentStatus.replace('_', ' ')}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {formatCurrency(bill.grandTotal, bill.transactionCurrency, {
                                decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                roundingMode: snapshot.settings.roundingMode,
                              })}
                            </div>
                            {bill.transactionCurrency !== bill.baseCurrency ? (
                              <div className="text-[11px] text-slate-400">
                                {formatCurrency(bill.baseGrandTotal, bill.baseCurrency, {
                                  roundingMode: snapshot.settings.roundingMode,
                                })}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono text-slate-600 dark:text-slate-300">
                            {formatCurrency(netPaid, bill.transactionCurrency, {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono font-medium text-slate-900 dark:text-slate-100">
                            {formatCurrency(balanceDue, bill.transactionCurrency, {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                title="View bill details"
                                onClick={() => setViewingBill(bill)}
                                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                              {canPay ? (
                                <button
                                  type="button"
                                  title="Pay vendor bill"
                                  onClick={() => openPayVendorBillModal(bill)}
                                  className="inline-flex items-center gap-1 rounded-md bg-slate-900 dark:bg-blue-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500"
                                >
                                  <CreditCard className="h-3 w-3" />
                                  Pay
                                </button>
                              ) : null}
                              {!isLocked && purchasesEnabled ? (
                                <>
                                  <button
                                    type="button"
                                    title="Edit draft bill"
                                    onClick={() => {
                                      setEditingBill(bill);
                                      setBillEditorOpen(true);
                                    }}
                                    className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    <Edit2 className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleIssueBill(bill)}
                                    className="rounded-md bg-slate-900 dark:bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
                                  >
                                    Issue
                                  </button>
                                  <button
                                    type="button"
                                    title="Delete draft bill"
                                    onClick={() => setDeletingBill(bill)}
                                    className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-red-600"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              ) : bill.status === 'issued' && purchasesEnabled ? (
                                <button
                                  type="button"
                                  title="Cancel issued purchase bill"
                                  onClick={() => {
                                    setCancellingBill(bill);
                                    setCancelReason('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2 py-1 text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50"
                                >
                                  <Ban className="h-3 w-3" />
                                  Cancel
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

            {billsResult && billsResult.totalPages > 1 ? (
              <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
                <span>
                  Page {billsResult.page} of {billsResult.totalPages} ({billsResult.total} total)
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={billPage <= 1}
                    onClick={() => setBillPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={billPage >= billsResult.totalPages}
                    onClick={() => setBillPage((p) => p + 1)}
                    className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </>
      ) : (
        /* Vendor Payments & Refunds Tab */
        <>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={vpSearch}
                onChange={(e) => {
                  setVpSearch(e.target.value);
                  setVpPage(1);
                }}
                placeholder="Search vendor payment #, ref #..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            <select
              aria-label="Filter vendor payments by vendor"
              value={vpPartyId}
              onChange={(e) => {
                setVpPartyId(e.target.value);
                setVpPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Vendors</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.displayName}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter vendor payments by status"
              value={vpStatus}
              onChange={(e) => {
                setVpStatus(e.target.value as PaymentLifecycleStatus | 'all');
                setVpPage(1);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Statuses</option>
              <option value="recorded">Recorded</option>
              <option value="reversed">Reversed</option>
            </select>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading vendor payments...</div>
            ) : !vpResult || vpResult.items.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No vendor payments found</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Record outgoing vendor payments and allocate them against issued purchase bills.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4">Payment #</th>
                      <th className="py-3 px-4">Vendor</th>
                      <th className="py-3 px-4">Date &amp; Method</th>
                      <th className="py-3 px-4">Bill Allocations</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Amount</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {vpResult.items.map((vp) => {
                      const metrics = getVendorPaymentMetrics(vp, vendorRefunds, snapshot.settings.decimalPlacesOverride);
                      const canAllocate =
                        purchasesEnabled && vp.status === 'recorded' && new Decimal(metrics.availableToAllocate).gt(0);
                      const canRefund = purchasesEnabled && new Decimal(metrics.availableToRefund).gt(0);
                      return (
                        <tr key={vp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                              {vp.documentNumber}
                            </div>
                            {vp.referenceNo ? (
                              <div className="text-[11px] text-slate-400">Ref: {vp.referenceNo}</div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                            {vendorMap.get(vp.partyId)?.displayName ?? 'Vendor'}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="tabular-nums-mono">{vp.paymentDate}</div>
                            <div className="text-[11px] text-slate-400 capitalize">
                              {vp.paymentMethod.replace('_', ' ')}
                            </div>
                          </td>
                          <td className="py-3 px-4 space-y-1">
                            {vp.allocations.length === 0 ? (
                              <span className="text-[11px] text-amber-700 dark:text-amber-300">Unallocated advance</span>
                            ) : (
                              vp.allocations.map((a) => (
                                <div key={a.id} className="text-[11px] tabular-nums-mono text-slate-700 dark:text-slate-300">
                                  <span className="font-medium">
                                    {billMap.get(a.purchaseBillId)?.documentNumber ?? 'Bill'}
                                  </span>
                                  : {formatCurrency(a.allocatedAmount, vp.transactionCurrency)}
                                </div>
                              ))
                            )}
                            {new Decimal(metrics.availableToAllocate).gt(0) ? (
                              <div className="text-[11px] text-blue-600 dark:text-blue-400 tabular-nums-mono">
                                Unallocated: {formatCurrency(metrics.availableToAllocate, vp.transactionCurrency)}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                                vp.status === 'recorded'
                                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                  : 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                              }`}
                            >
                              {vp.status}
                            </span>
                            {new Decimal(metrics.totalRefunded).gt(0) ? (
                              <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5 tabular-nums-mono">
                                Refunded: {formatCurrency(metrics.totalRefunded, vp.transactionCurrency)}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap tabular-nums-mono font-semibold text-slate-900 dark:text-slate-100">
                            {formatCurrency(vp.amount, vp.transactionCurrency)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {canAllocate ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAllocatingVp(vp);
                                    setVpAllocModalMap({});
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 dark:border-blue-800 px-2 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-300"
                                >
                                  <ArrowRightLeft className="h-3 w-3" />
                                  Allocate
                                </button>
                              ) : null}
                              {canRefund ? (
                                <button
                                  type="button"
                                  onClick={() => openVendorRefundModal(vp)}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Vendor Refund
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

          {/* Vendor Refunds & Reversals History */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Vendor Payment Refunds &amp; Reversals
              </h2>
            </div>
            {vendorRefunds.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">No vendor refunds or reversals recorded yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2.5 px-4">Refund #</th>
                      <th className="py-2.5 px-4">Vendor Payment</th>
                      <th className="py-2.5 px-4">Type &amp; Date</th>
                      <th className="py-2.5 px-4">Bill Breakdown</th>
                      <th className="py-2.5 px-4">Reason</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {vendorRefunds.map((vr) => {
                      const origVp = vpNumberMap.get(vr.originalVendorPaymentId);
                      const curr = origVp?.transactionCurrency || snapshot.business.defaultCurrency;
                      return (
                        <tr key={vr.id}>
                          <td className="py-2.5 px-4 font-semibold tabular-nums-mono">{vr.refundNumber}</td>
                          <td className="py-2.5 px-4 tabular-nums-mono">
                            {origVp?.documentNumber ?? vr.originalVendorPaymentId.slice(0, 8)}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <span className="capitalize font-medium">{vr.refundType}</span>
                            <div className="text-[11px] text-slate-400 tabular-nums-mono">{vr.refundDate}</div>
                          </td>
                          <td className="py-2.5 px-4 text-[11px] space-y-0.5">
                            {vr.allocations.map((ra) => (
                              <div key={ra.id} className="tabular-nums-mono">
                                {billMap.get(ra.purchaseBillId)?.documentNumber ?? 'Bill'}:{' '}
                                {formatCurrency(ra.refundedAmount, curr)}
                              </div>
                            ))}
                            {new Decimal(vr.unallocatedRefundAmount || 0).gt(0) ? (
                              <div className="text-slate-500 tabular-nums-mono">
                                Unallocated: {formatCurrency(vr.unallocatedRefundAmount, curr)}
                              </div>
                            ) : null}
                          </td>
                          <td className="py-2.5 px-4 max-w-xs">
                            {vr.reason}
                            {vr.voidReason ? (
                              <div className="text-[11px] text-red-600">Voided: {vr.voidReason}</div>
                            ) : null}
                          </td>
                          <td className="py-2.5 px-4 capitalize">{vr.status}</td>
                          <td className="py-2.5 px-4 text-right font-semibold tabular-nums-mono">
                            {formatCurrency(vr.amount, curr)}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            {vr.status === 'recorded' && purchasesEnabled ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setVoidingVr(vr);
                                  setVoidReason('');
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2 py-1 text-[11px] font-medium text-red-700 dark:text-red-300"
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
      )}

      {/* Draft / New Purchase Bill Editor */}
      {billEditorOpen ? (
        <PurchaseBillModal
          repo={repo}
          snapshot={snapshot}
          existingBill={editingBill}
          onClose={() => {
            setBillEditorOpen(false);
            setEditingBill(null);
          }}
          onSaved={async (saved, issuedNow) => {
            setBillEditorOpen(false);
            setEditingBill(null);
            setNotice(
              issuedNow
                ? `Issued purchase bill ${saved.documentNumber}.`
                : 'Saved draft purchase bill.',
            );
            await Promise.all([loadData(), onRefreshSnapshot()]);
          }}
        />
      ) : null}

      {/* View Purchase Bill Details Modal */}
      {viewingBill ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl my-8">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Purchase Bill {viewingBill.documentNumber ?? 'DRAFT'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Vendor: {viewingBill.partySnapshot?.displayName || vendorMap.get(viewingBill.partyId)?.displayName || 'Vendor'}
                  {viewingBill.vendorBillNumber ? ` · Vendor Ref: ${viewingBill.vendorBillNumber}` : ''}
                </p>
              </div>
              <button type="button" onClick={() => setViewingBill(null)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                  <tr>
                    <th className="py-2 px-3">Description</th>
                    <th className="py-2 px-3 text-right">Qty</th>
                    <th className="py-2 px-3 text-right">Unit Cost</th>
                    <th className="py-2 px-3 text-right">Tax</th>
                    <th className="py-2 px-3 text-right">Line Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {viewingBill.items.map((it) => (
                    <tr key={it.id}>
                      <td className="py-2 px-3">{it.description}</td>
                      <td className="py-2 px-3 text-right tabular-nums-mono">
                        {it.quantity} {it.unitSymbol ?? ''}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums-mono">
                        {formatCurrency(it.unitCost, viewingBill.transactionCurrency)}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums-mono">
                        {it.taxes && it.taxes.length > 0 ? (
                          <div className="space-y-0.5">
                            {it.taxes.map((t) => (
                              <div key={`${it.id}-${t.sortOrder}-${t.taxName}`} className="text-[11px]">
                                {t.taxName} ({t.ratePercent}%{t.isWithholding ? ' WHT' : ''})
                              </div>
                            ))}
                          </div>
                        ) : (
                          formatCurrency(it.lineTaxAmount, viewingBill.transactionCurrency)
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-medium tabular-nums-mono">
                        {formatCurrency(it.lineTotal, viewingBill.transactionCurrency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-start justify-between gap-4 text-xs pt-2">
              <div className="text-slate-500">
                Issue Date: {viewingBill.issueDate} · Due Date: {viewingBill.dueDate ?? '—'}
              </div>
              <div className="w-full sm:w-72 space-y-1 text-right tabular-nums-mono">
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>Subtotal</span>
                  <span>{formatCurrency(viewingBill.subtotal, viewingBill.transactionCurrency)}</span>
                </div>
                {new Decimal(viewingBill.discountTotal || 0).gt(0) ? (
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Discount</span>
                    <span>-{formatCurrency(viewingBill.discountTotal, viewingBill.transactionCurrency)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>Taxable Amount</span>
                  <span>{formatCurrency(viewingBill.taxableAmount ?? viewingBill.subtotal, viewingBill.transactionCurrency)}</span>
                </div>
                {viewingBill.taxLines.filter((t) => !t.isWithholding).map((t, i) => (
                  <div key={`${t.taxName}-${i}`} className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>{t.taxName} ({t.ratePercent}%)</span>
                    <span>+{formatCurrency(t.taxAmount, viewingBill.transactionCurrency)}</span>
                  </div>
                ))}
                <div className="flex justify-between font-medium text-slate-800 dark:text-slate-200 border-t border-slate-200 dark:border-slate-800 pt-1">
                  <span>Gross Amount</span>
                  <span>{formatCurrency(viewingBill.grossTotal ?? viewingBill.grandTotal, viewingBill.transactionCurrency)}</span>
                </div>
                {viewingBill.taxLines.filter((t) => t.isWithholding).map((t, i) => (
                  <div key={`${t.taxName}-wht-${i}`} className="flex justify-between text-amber-700 dark:text-amber-400">
                    <span>Withholding: {t.taxName} ({t.ratePercent}%)</span>
                    <span>-{formatCurrency(t.taxAmount, viewingBill.transactionCurrency)}</span>
                  </div>
                ))}
                <div className="flex justify-between font-semibold text-sm text-slate-900 dark:text-slate-100 border-t border-slate-200 dark:border-slate-800 pt-1">
                  <span>Final Amount Payable</span>
                  <span>{formatCurrency(viewingBill.grandTotal, viewingBill.transactionCurrency)}</span>
                </div>
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>Balance Due</span>
                  <span>
                    {formatCurrency(
                      billBalances[viewingBill.id]?.balanceDue ?? viewingBill.grandTotal,
                      viewingBill.transactionCurrency,
                    )}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Cancel Purchase Bill Modal */}
      {cancellingBill ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmCancelBill}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Cancel Purchase Bill {cancellingBill.documentNumber}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Bills with active net vendor payments cannot be cancelled until payments are reversed or refunded.
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Cancellation Reason *</span>
              <textarea
                rows={3}
                required
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancellingBill(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Keep Bill
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                Confirm Cancellation
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Delete Draft Bill Modal */}
      {deletingBill ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Delete Draft Purchase Bill?</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              This removes the unissued draft purchase bill permanently. Issued bills cannot be deleted.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingBill(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteBillDraft}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500"
              >
                Delete Draft
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Record Vendor Payment Modal */}
      {recordVpOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleRecordVendorPayment}
            className="w-full max-w-3xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl my-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Record Vendor Payment</h2>
              <button type="button" onClick={() => setRecordVpOpen(false)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="sm:col-span-2 block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Vendor *</span>
                <select
                  required
                  value={vpFormPartyId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setVpFormPartyId(nextId);
                    setVpFormAllocMap({});
                    const v = activeVendors.find((item) => item.id === nextId);
                    if (v?.defaultCurrency) {
                      setVpFormCurrency(v.defaultCurrency);
                      if (v.defaultCurrency === snapshot.business.defaultCurrency) setVpFormRate('1');
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="">Select vendor...</option>
                  {activeVendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.displayName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Payment Date *</span>
                <input
                  type="date"
                  required
                  value={vpFormDate}
                  onChange={(e) => setVpFormDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Currency</span>
                <select
                  value={vpFormCurrency}
                  onChange={(e) => {
                    setVpFormCurrency(e.target.value);
                    setVpFormAllocMap({});
                    if (e.target.value === snapshot.business.defaultCurrency) setVpFormRate('1');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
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
                  Amount Paid ({vpFormCurrency}) *
                </span>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  required
                  value={vpFormAmount}
                  onChange={(e) => setVpFormAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Method</span>
                <select
                  value={vpFormMethod}
                  onChange={(e) => setVpFormMethod(e.target.value as PaymentMethod)}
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
                currency={vpFormCurrency}
                value={vpCashAccountId}
                onChange={setVpCashAccountId}
              />

              {vpFormCurrency !== snapshot.business.defaultCurrency ? (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Exchange Rate</span>
                  <input
                    type="number"
                    step="0.000001"
                    min="0.000001"
                    required
                    value={vpFormRate}
                    onChange={(e) => setVpFormRate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                  />
                </label>
              ) : null}

              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Reference #</span>
                <input
                  type="text"
                  value={vpFormRef}
                  onChange={(e) => setVpFormRef(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="sm:col-span-2 block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Notes</span>
                <input
                  type="text"
                  value={vpFormNotes}
                  onChange={(e) => setVpFormNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Open Vendor Purchase Bills ({vpFormCurrency})
                </h3>
                <button
                  type="button"
                  onClick={handleAutoAllocateVendorBills}
                  disabled={openBillsForForm.length === 0}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-40"
                >
                  Auto-Allocate Oldest First
                </button>
              </div>
              {openBillsForForm.length === 0 ? (
                <p className="text-xs text-slate-500 rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  No open issued purchase bills in {vpFormCurrency} for this vendor.
                </p>
              ) : (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                      <tr>
                        <th className="py-2 px-3">Bill #</th>
                        <th className="py-2 px-3">Due Date</th>
                        <th className="py-2 px-3 text-right">Balance Due</th>
                        <th className="py-2 px-3 text-right">Allocate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {openBillsForForm.map((b) => {
                        const bal = billBalances[b.id]?.balanceDue ?? b.grandTotal;
                        return (
                          <tr key={b.id}>
                            <td className="py-2 px-3 font-medium tabular-nums-mono">{b.documentNumber}</td>
                            <td className="py-2 px-3 tabular-nums-mono text-slate-500">{b.dueDate || '—'}</td>
                            <td className="py-2 px-3 text-right tabular-nums-mono">
                              {formatCurrency(bal, b.transactionCurrency)}
                            </td>
                            <td className="py-2 px-3 text-right">
                              <input
                                type="number"
                                step="0.0001"
                                min="0"
                                max={bal}
                                value={vpFormAllocMap[b.id] ?? ''}
                                onChange={(e) =>
                                  setVpFormAllocMap((prev) => ({ ...prev, [b.id]: e.target.value }))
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

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 flex justify-between text-xs">
              <span>
                Allocated: <strong className="tabular-nums-mono">{formatCurrency(vpSummary.allocated, vpFormCurrency)}</strong>
              </span>
              <span className={vpSummary.isOverAllocated ? 'text-red-600 font-semibold' : ''}>
                Unallocated Advance: <strong className="tabular-nums-mono">{formatCurrency(vpSummary.unallocated, vpFormCurrency)}</strong>
              </span>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRecordVpOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {busy ? 'Recording...' : 'Record Vendor Payment'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Allocate Remaining Vendor Payment Modal */}
      {allocatingVp ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmAllocateVp}
            className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Allocate Vendor Advance ({allocatingVp.documentNumber})</h2>
              <button type="button" onClick={() => setAllocatingVp(null)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>
            {openBillsForAllocModal.length === 0 ? (
              <p className="text-xs text-slate-500">No open issued purchase bills for this vendor and currency.</p>
            ) : (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Bill #</th>
                      <th className="py-2 px-3 text-right">Balance Due</th>
                      <th className="py-2 px-3 text-right">Allocate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {openBillsForAllocModal.map((b) => {
                      const bal = billBalances[b.id]?.balanceDue ?? b.grandTotal;
                      return (
                        <tr key={b.id}>
                          <td className="py-2 px-3 font-medium tabular-nums-mono">{b.documentNumber}</td>
                          <td className="py-2 px-3 text-right tabular-nums-mono">
                            {formatCurrency(bal, b.transactionCurrency)}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <input
                              type="number"
                              step="0.0001"
                              min="0"
                              max={bal}
                              value={vpAllocModalMap[b.id] ?? ''}
                              onChange={(e) => setVpAllocModalMap((prev) => ({ ...prev, [b.id]: e.target.value }))}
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
                onClick={() => setAllocatingVp(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || openBillsForAllocModal.length === 0}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                Confirm Allocation
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Vendor Payment Refund / Reversal Modal */}
      {refundingVp && vrModalPreview ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleConfirmVendorRefund}
            className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl my-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Vendor Refund / Reversal ({refundingVp.documentNumber})
              </h2>
              <button type="button" onClick={() => setRefundingVp(null)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block space-y-1">
                <span className="font-medium">Type</span>
                <select
                  value={vrType}
                  onChange={(e) => setVrType(e.target.value as RefundType)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="refund">Vendor Refund Received</option>
                  <option value="reversal">Payment Reversal</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="font-medium">Refund Date *</span>
                <input
                  type="date"
                  required
                  value={vrDate}
                  onChange={(e) => setVrDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium">Amount ({refundingVp.transactionCurrency}) *</span>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  max={vrModalPreview.metrics.availableToRefund}
                  required
                  value={vrAmount}
                  onChange={(e) => setVrAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium">Method</span>
                <select
                  value={vrMethod}
                  onChange={(e) => setVrMethod(e.target.value as PaymentMethod)}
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
                  currency={refundingVp.transactionCurrency}
                  value={vrCashAccountId}
                  onChange={setVrCashAccountId}
                  label="Deposit Refund to Cash / Bank Account (optional)"
                />
              </div>
            </div>

            {refundingVp.allocations.length > 0 ? (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Purchase Bill</th>
                      <th className="py-2 px-3 text-right">Refundable Remaining</th>
                      <th className="py-2 px-3 text-right">Refund Against Bill</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {refundingVp.allocations.map((alloc) => {
                      const rem = getVendorAllocationRefundableRemaining(
                        alloc,
                        vendorRefunds,
                        refundingVp.transactionCurrency,
                      );
                      return (
                        <tr key={alloc.id}>
                          <td className="py-2 px-3 font-medium tabular-nums-mono">
                            {billMap.get(alloc.purchaseBillId)?.documentNumber ?? alloc.purchaseBillId}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums-mono">
                            {formatCurrency(rem, refundingVp.transactionCurrency)}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <input
                              type="number"
                              step="0.0001"
                              min="0"
                              max={rem}
                              value={vrAllocMap[alloc.id] ?? '0'}
                              onChange={(e) => setVrAllocMap((prev) => ({ ...prev, [alloc.id]: e.target.value }))}
                              className="w-28 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-right text-xs tabular-nums-mono"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}

            <label className="block space-y-1 text-xs">
              <span className="font-medium">Reason *</span>
              <textarea
                rows={2}
                required
                value={vrReason}
                onChange={(e) => setVrReason(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefundingVp(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                Confirm Vendor Refund
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Void Vendor Refund Modal */}
      {voidingVr ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleVoidVendorRefund}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-semibold">Void Vendor Refund {voidingVr.refundNumber}</h3>
            <label className="block space-y-1 text-xs">
              <span className="font-medium">Void Reason *</span>
              <textarea
                rows={3}
                required
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVoidingVr(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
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
