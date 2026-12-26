import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Building,
  CheckCircle2,
  Package,
  RotateCcw,
  Truck,
  Undo2,
  AlertCircle,
  Plus,
} from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { formatCurrency } from '../lib/currency';
import { hasRolePermission } from '../lib/rbac';
import type {
  BusinessWorkspaceSnapshot,
  CustomerAdjustmentType,
  CustomerOrderAdjustment,
  InventoryMovement,
  InventoryStockBalance,
  Invoice,
  Product,
  PurchaseBill,
  StockDispatch,
  VendorReturn,
  VendorReturnDecision,
  Warehouse,
} from '../types/openbiz';

type ReturnsWarehouseTab = 'adjustments' | 'vendor_returns' | 'warehouses' | 'dispatches';

interface ReturnsWarehouseViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => void;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export const ReturnsWarehouseView: React.FC<ReturnsWarehouseViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
}) => {
  const businessId = snapshot.business.id;
  const baseCurrency = snapshot.business.defaultCurrency;
  const rbacEnabled = snapshot.modules.some((m) => m.moduleKey === 'employee_rbac' && m.isEnabled);
  const canSalesWrite = hasRolePermission(snapshot.currentRole, 'sales.write', snapshot.rolePermissions, rbacEnabled);
  const canPurchasesWrite = hasRolePermission(snapshot.currentRole, 'purchases.write', snapshot.rolePermissions, rbacEnabled);
  const canInventoryWrite = hasRolePermission(snapshot.currentRole, 'inventory.write', snapshot.rolePermissions, rbacEnabled);

  const [tab, setTab] = useState<ReturnsWarehouseTab>('adjustments');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [adjustments, setAdjustments] = useState<CustomerOrderAdjustment[]>([]);
  const [vendorReturns, setVendorReturns] = useState<VendorReturn[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [stockBalances, setStockBalances] = useState<{ rows: InventoryStockBalance[]; totalValueBase: string; totalUnits: string }>({
    rows: [],
    totalValueBase: '0.00',
    totalUnits: '0',
  });
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [dispatches, setDispatches] = useState<StockDispatch[]>([]);
  const [cogs, setCogs] = useState<{ dispatchCount: number; totalCogsBase: string }>({ dispatchCount: 0, totalCogsBase: '0.00' });

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [bills, setBills] = useState<PurchaseBill[]>([]);
  const [products, setProducts] = useState<Product[]>([]);

  // Inline reason state for reversals / voids (no browser prompt dialogs)
  const [pendingAction, setPendingAction] = useState<{ kind: 'void_adj' | 'rev_vret' | 'rev_mov' | 'rev_dsp'; id: string; label: string } | null>(null);
  const [actionReason, setActionReason] = useState('');

  // Form states
  const [adjForm, setAdjForm] = useState({
    invoiceId: '',
    adjustmentType: 'partial' as CustomerAdjustmentType,
    adjustmentDate: todayIso(),
    adjustmentAmount: '',
    reason: '',
    issueCreditNote: true,
  });

  const [vretForm, setVretForm] = useState({
    purchaseBillId: '',
    purchaseBillItemId: '',
    decision: 'accepted' as VendorReturnDecision,
    quantity: '',
    agreedCreditAmount: '',
    warehouseId: '',
    returnDate: todayIso(),
    reason: '',
  });

  const [whForm, setWhForm] = useState({ code: '', name: '', location: '', isDefault: false });
  const [movForm, setMovForm] = useState({
    warehouseId: '',
    productId: '',
    movementType: 'opening_stock' as 'opening_stock' | 'purchase_receipt' | 'adjustment_in' | 'adjustment_out',
    quantity: '',
    unitCostBase: '',
    movementDate: todayIso(),
    notes: '',
  });
  const [trfForm, setTrfForm] = useState({
    fromWarehouseId: '',
    toWarehouseId: '',
    productId: '',
    quantity: '',
    transferDate: todayIso(),
    notes: '',
  });
  const [dspForm, setDspForm] = useState({
    invoiceId: '',
    warehouseId: '',
    dispatchDate: todayIso(),
    invoiceItemId: '',
    quantity: '',
    notes: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [adjList, vrList, whList, balData, movList, dspList, cogsData, invRes, billRes, prodRes] = await Promise.all([
        repo.listCustomerAdjustments(businessId),
        repo.listVendorReturns(businessId),
        repo.listWarehouses(businessId),
        repo.getInventoryStockBalances(businessId),
        repo.listInventoryMovements(businessId),
        repo.listStockDispatches(businessId),
        repo.getCogsSummary(businessId),
        repo.queryInvoices(businessId, { status: 'issued', pageSize: 100 }),
        repo.queryPurchaseBills(businessId, { status: 'issued', pageSize: 100 }),
        repo.queryProducts(businessId, { pageSize: 200 }),
      ]);
      setAdjustments(adjList);
      setVendorReturns(vrList);
      setWarehouses(whList);
      setStockBalances(balData);
      setMovements(movList);
      setDispatches(dspList);
      setCogs(cogsData);
      setInvoices(invRes.items);
      setBills(billRes.items);
      setProducts(prodRes.items);

      const defaultWh = whList.find((w) => w.isDefault)?.id || whList[0]?.id || '';
      setMovForm((prev) => ({ ...prev, warehouseId: prev.warehouseId || defaultWh }));
      setTrfForm((prev) => ({ ...prev, fromWarehouseId: prev.fromWarehouseId || defaultWh }));
      setDspForm((prev) => ({ ...prev, warehouseId: prev.warehouseId || defaultWh }));
      setVretForm((prev) => ({ ...prev, warehouseId: prev.warehouseId || defaultWh }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Returns & Warehouse data.');
    } finally {
      setLoading(false);
    }
  }, [repo, businessId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectedBill = useMemo(
    () => bills.find((b) => b.id === vretForm.purchaseBillId) ?? null,
    [bills, vretForm.purchaseBillId],
  );
  const selectedBillProductItems = useMemo(
    () => (selectedBill?.items ?? []).filter((i) => Boolean(i.productId)),
    [selectedBill],
  );

  const selectedInvoice = useMemo(
    () => invoices.find((i) => i.id === dspForm.invoiceId) ?? null,
    [invoices, dspForm.invoiceId],
  );
  const selectedInvoiceProductItems = useMemo(
    () => (selectedInvoice?.items ?? []).filter((i) => Boolean(i.productId)),
    [selectedInvoice],
  );

  const handleRecordAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const adj = await repo.recordCustomerAdjustment(businessId, {
        invoiceId: adjForm.invoiceId,
        adjustmentType: adjForm.adjustmentType,
        adjustmentDate: adjForm.adjustmentDate,
        adjustmentAmount: adjForm.adjustmentAmount || '0',
        reason: adjForm.reason,
        issueCreditNote: adjForm.issueCreditNote,
      });
      setNotice(`Recorded customer adjustment ${adj.documentNumber}.`);
      setAdjForm((prev) => ({ ...prev, adjustmentAmount: '', reason: '' }));
      await loadAll();
      onRefreshSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record adjustment.');
    }
  };

  const handleRecordVendorReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const vr = await repo.recordVendorReturn(businessId, {
        purchaseBillId: vretForm.purchaseBillId,
        purchaseBillItemId: vretForm.purchaseBillItemId,
        decision: vretForm.decision,
        quantity: vretForm.quantity,
        agreedCreditAmount: vretForm.decision === 'accepted' ? vretForm.agreedCreditAmount : undefined,
        warehouseId: vretForm.decision === 'refused' ? vretForm.warehouseId : null,
        returnDate: vretForm.returnDate,
        reason: vretForm.reason,
      });
      setNotice(
        `Recorded ${vr.decision} vendor return ${vr.documentNumber}.${
          vr.decision === 'refused' ? ' Goods received into selected warehouse; vendor payable unchanged.' : ' Vendor payable reduced.'
        }`,
      );
      setVretForm((prev) => ({ ...prev, quantity: '', agreedCreditAmount: '', reason: '' }));
      await loadAll();
      onRefreshSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record vendor return.');
    }
  };

  const handleSaveWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const wh = await repo.upsertWarehouse(businessId, whForm);
      setNotice(`Saved warehouse ${wh.code} — ${wh.name}.`);
      setWhForm({ code: '', name: '', location: '', isDefault: false });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save warehouse.');
    }
  };

  const handleRecordMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await repo.recordInventoryMovement(businessId, {
        warehouseId: movForm.warehouseId,
        productId: movForm.productId,
        movementType: movForm.movementType,
        quantity: movForm.quantity,
        unitCostBase: movForm.unitCostBase || '0',
        movementDate: movForm.movementDate,
        notes: movForm.notes || null,
      });
      setNotice('Inventory movement posted.');
      setMovForm((prev) => ({ ...prev, quantity: '', unitCostBase: '', notes: '' }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record stock movement.');
    }
  };

  const handleTransferStock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await repo.transferWarehouseStock(businessId, {
        fromWarehouseId: trfForm.fromWarehouseId,
        toWarehouseId: trfForm.toWarehouseId,
        productId: trfForm.productId,
        quantity: trfForm.quantity,
        transferDate: trfForm.transferDate,
        notes: trfForm.notes || null,
      });
      setNotice('Warehouse stock transfer completed.');
      setTrfForm((prev) => ({ ...prev, quantity: '', notes: '' }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to transfer stock.');
    }
  };

  const handleCreateDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const invItem = selectedInvoiceProductItems.find((i) => i.id === dspForm.invoiceItemId);
      if (!invItem || !invItem.productId) {
        throw new Error('Select a product line from the issued invoice.');
      }
      const dsp = await repo.createStockDispatch(businessId, {
        invoiceId: dspForm.invoiceId,
        warehouseId: dspForm.warehouseId,
        dispatchDate: dspForm.dispatchDate,
        notes: dspForm.notes || null,
        items: [{ invoiceItemId: invItem.id, productId: invItem.productId, quantity: dspForm.quantity }],
      });
      setNotice(`Posted stock dispatch ${dsp.documentNumber} (COGS ${formatCurrency(dsp.totalCogsBase, baseCurrency)}).`);
      setDspForm((prev) => ({ ...prev, quantity: '', notes: '' }));
      await loadAll();
      onRefreshSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create stock dispatch.');
    }
  };

  const handleConfirmPendingAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingAction) return;
    setError(null);
    setNotice(null);
    try {
      if (pendingAction.kind === 'void_adj') {
        await repo.voidCustomerAdjustment(businessId, pendingAction.id, actionReason);
      } else if (pendingAction.kind === 'rev_vret') {
        await repo.reverseVendorReturn(businessId, pendingAction.id, actionReason);
      } else if (pendingAction.kind === 'rev_mov') {
        await repo.reverseInventoryMovement(businessId, pendingAction.id, actionReason);
      } else if (pendingAction.kind === 'rev_dsp') {
        await repo.reverseStockDispatch(businessId, pendingAction.id, actionReason);
      }
      setNotice(`Completed reversal for ${pendingAction.label}.`);
      setPendingAction(null);
      setActionReason('');
      await loadAll();
      onRefreshSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reverse record.');
    }
  };

  const whName = (id: string | null) => warehouses.find((w) => w.id === id)?.name ?? '—';
  const prodName = (id: string) => products.find((p) => p.id === id)?.name ?? 'Product';
  const invNo = (id: string) => invoices.find((i) => i.id === id)?.documentNumber ?? id.slice(0, 8);
  const billNo = (id: string) => bills.find((b) => b.id === id)?.documentNumber ?? id.slice(0, 8);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Returns & Warehouse
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Customer order adjustments, accepted/refused vendor returns, weighted-average stock ledger, and explicit COGS dispatches.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3 text-sm sm:flex">
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-xs text-slate-500 dark:text-slate-400">Inventory Valuation</div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(stockBalances.totalValueBase, baseCurrency)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-xs text-slate-500 dark:text-slate-400">Dispatched COGS</div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(cogs.totalCogsBase, baseCurrency)}
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
        {[
          { id: 'adjustments' as const, label: 'Customer Adjustments', icon: Undo2 },
          { id: 'vendor_returns' as const, label: 'Vendor Returns', icon: RotateCcw },
          { id: 'warehouses' as const, label: 'Warehouses & Stock', icon: Package },
          { id: 'dispatches' as const, label: 'Dispatches & COGS', icon: Truck },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                active
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {pendingAction && (
        <form
          onSubmit={handleConfirmPendingAction}
          className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40 sm:flex-row sm:items-end"
        >
          <div className="flex-1">
            <label className="block text-xs font-medium text-amber-900 dark:text-amber-200">
              Reason to reverse/void {pendingAction.label}
            </label>
            <input
              required
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              placeholder="Enter audit reason"
              className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm dark:border-amber-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              className="rounded-lg bg-amber-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-amber-800"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingAction(null);
                setActionReason('');
              }}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Loading returns & warehouse records…
        </div>
      ) : tab === 'adjustments' ? (
        <div className="space-y-6">
          {canSalesWrite && (
            <form
              onSubmit={handleRecordAdjustment}
              className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 md:grid-cols-3"
            >
              <div className="md:col-span-3">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Record Customer Order Adjustment</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Reduces order commitment while preserving issued-invoice immutability and tracking any excess paid refund due.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Issued Invoice</label>
                <select
                  required
                  value={adjForm.invoiceId}
                  onChange={(e) => setAdjForm((p) => ({ ...p, invoiceId: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">Select invoice…</option>
                  {invoices.map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.documentNumber} — {inv.transactionCurrency} {inv.grandTotal}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Adjustment Type</label>
                <select
                  value={adjForm.adjustmentType}
                  onChange={(e) => setAdjForm((p) => ({ ...p, adjustmentType: e.target.value as CustomerAdjustmentType }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="partial">Partial Order Reduction</option>
                  <option value="price_adjustment">Price Adjustment</option>
                  <option value="full_cancellation">Full Order Cancellation</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Date</label>
                <input
                  type="date"
                  required
                  value={adjForm.adjustmentDate}
                  onChange={(e) => setAdjForm((p) => ({ ...p, adjustmentDate: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              {adjForm.adjustmentType !== 'full_cancellation' && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Adjustment Amount</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={adjForm.adjustmentAmount}
                    onChange={(e) => setAdjForm((p) => ({ ...p, adjustmentAmount: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}
              <div className={adjForm.adjustmentType !== 'full_cancellation' ? 'md:col-span-2' : 'md:col-span-3'}>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Reason</label>
                <input
                  required
                  value={adjForm.reason}
                  onChange={(e) => setAdjForm((p) => ({ ...p, reason: e.target.value }))}
                  placeholder="e.g., Damaged items removed from order"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex items-center justify-between gap-4 md:col-span-3">
                <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={adjForm.issueCreditNote}
                    onChange={(e) => setAdjForm((p) => ({ ...p, issueCreditNote: e.target.checked }))}
                  />
                  Automatically issue linked Credit Note to adjust receivable
                </label>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                >
                  <Plus className="h-4 w-4" />
                  Record Adjustment
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Invoice</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3 text-right">Adjustment</th>
                  <th className="px-4 py-3 text-right">Revised Total</th>
                  <th className="px-4 py-3 text-right">Refund Due</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {adjustments.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      No customer order adjustments recorded yet.
                    </td>
                  </tr>
                ) : (
                  adjustments.map((adj) => (
                    <tr key={adj.id}>
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">{adj.documentNumber}</td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{invNo(adj.invoiceId)}</td>
                      <td className="px-4 py-3 capitalize text-slate-600 dark:text-slate-300">{adj.adjustmentType.replace('_', ' ')}</td>
                      <td className="px-4 py-3 text-right font-mono">{formatCurrency(adj.adjustmentAmount, adj.transactionCurrency)}</td>
                      <td className="px-4 py-3 text-right font-mono">{formatCurrency(adj.revisedInvoiceTotal, adj.transactionCurrency)}</td>
                      <td className="px-4 py-3 text-right font-mono text-amber-700 dark:text-amber-400">
                        {formatCurrency(adj.excessPaidRefundDue, adj.transactionCurrency)}
                      </td>
                      <td className="px-4 py-3 capitalize">{adj.status}</td>
                      <td className="px-4 py-3 text-right">
                        {canSalesWrite && adj.status === 'recorded' && (
                          <button
                            type="button"
                            onClick={() => setPendingAction({ kind: 'void_adj', id: adj.id, label: adj.documentNumber })}
                            className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                          >
                            Void
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'vendor_returns' ? (
        <div className="space-y-6">
          {canPurchasesWrite && (
            <form
              onSubmit={handleRecordVendorReturn}
              className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 md:grid-cols-3"
            >
              <div className="md:col-span-3">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Record Vendor Return</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Accepted returns reduce vendor payable without adding stock. Refused returns leave payable unchanged and receive returned goods into the selected warehouse.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Purchase Bill</label>
                <select
                  required
                  value={vretForm.purchaseBillId}
                  onChange={(e) => setVretForm((p) => ({ ...p, purchaseBillId: e.target.value, purchaseBillItemId: '' }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">Select issued bill…</option>
                  {bills.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.documentNumber} — {b.transactionCurrency} {b.grandTotal}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Product Line</label>
                <select
                  required
                  value={vretForm.purchaseBillItemId}
                  onChange={(e) => setVretForm((p) => ({ ...p, purchaseBillItemId: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">Select product line…</option>
                  {selectedBillProductItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.description} (Qty {it.quantity})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Vendor Decision</label>
                <select
                  value={vretForm.decision}
                  onChange={(e) => setVretForm((p) => ({ ...p, decision: e.target.value as VendorReturnDecision }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="accepted">Accepted (Vendor Credit / Reduce Payable)</option>
                  <option value="refused">Refused (Receive Into Warehouse Stock)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Quantity</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={vretForm.quantity}
                  onChange={(e) => setVretForm((p) => ({ ...p, quantity: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              {vretForm.decision === 'accepted' ? (
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Agreed Credit Amount</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={vretForm.agreedCreditAmount}
                    onChange={(e) => setVretForm((p) => ({ ...p, agreedCreditAmount: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Destination Warehouse</label>
                  <select
                    required
                    value={vretForm.warehouseId}
                    onChange={(e) => setVretForm((p) => ({ ...p, warehouseId: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">Select warehouse…</option>
                    {warehouses.filter((w) => w.isActive).map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} — {w.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Return Date</label>
                <input
                  type="date"
                  required
                  value={vretForm.returnDate}
                  onChange={(e) => setVretForm((p) => ({ ...p, returnDate: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">Reason</label>
                <input
                  required
                  value={vretForm.reason}
                  onChange={(e) => setVretForm((p) => ({ ...p, reason: e.target.value }))}
                  placeholder="Describe defect, rejection, or vendor outcome"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex items-end justify-end">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                >
                  Record Vendor Return
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Bill</th>
                  <th className="px-4 py-3">Decision</th>
                  <th className="px-4 py-3 text-right">Qty</th>
                  <th className="px-4 py-3 text-right">Vendor Credit</th>
                  <th className="px-4 py-3">Warehouse</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {vendorReturns.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      No vendor returns recorded yet.
                    </td>
                  </tr>
                ) : (
                  vendorReturns.map((vr) => (
                    <tr key={vr.id}>
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">{vr.documentNumber}</td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{billNo(vr.purchaseBillId)}</td>
                      <td className="px-4 py-3 capitalize font-medium">
                        <span className={vr.decision === 'accepted' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                          {vr.decision}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono">{vr.quantity}</td>
                      <td className="px-4 py-3 text-right font-mono">{formatCurrency(vr.agreedCreditAmount, vr.transactionCurrency)}</td>
                      <td className="px-4 py-3">{whName(vr.warehouseId)}</td>
                      <td className="px-4 py-3 capitalize">{vr.status}</td>
                      <td className="px-4 py-3 text-right">
                        {canPurchasesWrite && vr.status === 'recorded' && (
                          <button
                            type="button"
                            onClick={() => setPendingAction({ kind: 'rev_vret', id: vr.id, label: vr.documentNumber })}
                            className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                          >
                            Reverse
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'warehouses' ? (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-3">
            {canInventoryWrite && (
              <>
                <form
                  onSubmit={handleSaveWarehouse}
                  className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <Building className="h-4 w-4" /> Add Warehouse
                  </div>
                  <input
                    required
                    value={whForm.code}
                    onChange={(e) => setWhForm((p) => ({ ...p, code: e.target.value }))}
                    placeholder="Code (e.g., WH-NORTH)"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    required
                    value={whForm.name}
                    onChange={(e) => setWhForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="Warehouse Name"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    value={whForm.location}
                    onChange={(e) => setWhForm((p) => ({ ...p, location: e.target.value }))}
                    placeholder="Location (optional)"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                    <input
                      type="checkbox"
                      checked={whForm.isDefault}
                      onChange={(e) => setWhForm((p) => ({ ...p, isDefault: e.target.checked }))}
                    />
                    Set as default warehouse
                  </label>
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                  >
                    Save Warehouse
                  </button>
                </form>

                <form
                  onSubmit={handleRecordMovement}
                  className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <Package className="h-4 w-4" /> Record Stock Movement
                  </div>
                  <select
                    required
                    value={movForm.warehouseId}
                    onChange={(e) => setMovForm((p) => ({ ...p, warehouseId: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">Warehouse…</option>
                    {warehouses.filter((w) => w.isActive).map((w) => (
                      <option key={w.id} value={w.id}>{w.code} — {w.name}</option>
                    ))}
                  </select>
                  <select
                    required
                    value={movForm.productId}
                    onChange={(e) => setMovForm((p) => ({ ...p, productId: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">Product…</option>
                    {products.map((pr) => (
                      <option key={pr.id} value={pr.id}>{pr.name}</option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={movForm.movementType}
                      onChange={(e) => setMovForm((p) => ({ ...p, movementType: e.target.value as typeof movForm.movementType }))}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="opening_stock">Opening Stock</option>
                      <option value="purchase_receipt">Purchase Receipt</option>
                      <option value="adjustment_in">Adjustment In</option>
                      <option value="adjustment_out">Adjustment Out</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={movForm.quantity}
                      onChange={(e) => setMovForm((p) => ({ ...p, quantity: e.target.value }))}
                      placeholder="Qty"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  {movForm.movementType !== 'adjustment_out' && (
                    <input
                      type="number"
                      step="0.0001"
                      min="0"
                      required
                      value={movForm.unitCostBase}
                      onChange={(e) => setMovForm((p) => ({ ...p, unitCostBase: e.target.value }))}
                      placeholder={`Unit Cost (${baseCurrency})`}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                  )}
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                  >
                    Post Movement
                  </button>
                </form>

                <form
                  onSubmit={handleTransferStock}
                  className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <ArrowLeftRight className="h-4 w-4" /> Transfer Stock
                  </div>
                  <select
                    required
                    value={trfForm.fromWarehouseId}
                    onChange={(e) => setTrfForm((p) => ({ ...p, fromWarehouseId: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">From Warehouse…</option>
                    {warehouses.filter((w) => w.isActive).map((w) => (
                      <option key={w.id} value={w.id}>{w.code} — {w.name}</option>
                    ))}
                  </select>
                  <select
                    required
                    value={trfForm.toWarehouseId}
                    onChange={(e) => setTrfForm((p) => ({ ...p, toWarehouseId: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">To Warehouse…</option>
                    {warehouses.filter((w) => w.isActive).map((w) => (
                      <option key={w.id} value={w.id}>{w.code} — {w.name}</option>
                    ))}
                  </select>
                  <select
                    required
                    value={trfForm.productId}
                    onChange={(e) => setTrfForm((p) => ({ ...p, productId: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">Product…</option>
                    {products.map((pr) => (
                      <option key={pr.id} value={pr.id}>{pr.name}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={trfForm.quantity}
                    onChange={(e) => setTrfForm((p) => ({ ...p, quantity: e.target.value }))}
                    placeholder="Quantity to transfer"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                  >
                    Transfer Stock
                  </button>
                </form>
              </>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold dark:border-slate-800">
              Weighted-Average Stock Balances
            </div>
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-950">
                <tr>
                  <th className="px-4 py-3">Warehouse</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3 text-right">On Hand</th>
                  <th className="px-4 py-3 text-right">Avg Unit Cost</th>
                  <th className="px-4 py-3 text-right">Valuation ({baseCurrency})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {stockBalances.rows.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">No inventory movements posted yet.</td></tr>
                ) : (
                  stockBalances.rows.map((row) => (
                    <tr key={`${row.warehouseId}-${row.productId}`}>
                      <td className="px-4 py-3">{row.warehouseName}</td>
                      <td className="px-4 py-3 font-medium">{row.productName}</td>
                      <td className="px-4 py-3 text-right font-mono">{row.quantityOnHand}</td>
                      <td className="px-4 py-3 text-right font-mono">{row.avgUnitCostBase}</td>
                      <td className="px-4 py-3 text-right font-mono font-medium">{formatCurrency(row.inventoryValueBase, baseCurrency)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold dark:border-slate-800">
              Immutable Movement Ledger
            </div>
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-950">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Warehouse</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3 text-right">Qty</th>
                  <th className="px-4 py-3 text-right">Total Cost</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {movements.length === 0 ? (
                  <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-500">Ledger is empty.</td></tr>
                ) : (
                  movements.slice(0, 50).map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-2.5">{m.movementDate}</td>
                      <td className="px-4 py-2.5 capitalize">{m.movementType.replaceAll('_', ' ')}</td>
                      <td className="px-4 py-2.5">{whName(m.warehouseId)}</td>
                      <td className="px-4 py-2.5">{prodName(m.productId)}</td>
                      <td className="px-4 py-2.5 text-right font-mono">{m.quantityDelta}</td>
                      <td className="px-4 py-2.5 text-right font-mono">{formatCurrency(m.totalCostBase, baseCurrency)}</td>
                      <td className="px-4 py-2.5 capitalize">{m.status}</td>
                      <td className="px-4 py-2.5 text-right">
                        {canInventoryWrite && m.status === 'posted' && m.movementType !== 'reversal' && !m.sourceType && (
                          <button
                            type="button"
                            onClick={() => setPendingAction({ kind: 'rev_mov', id: m.id, label: m.movementType.replaceAll('_', ' ') })}
                            className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                          >
                            Reverse
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {canInventoryWrite && (
            <form
              onSubmit={handleCreateDispatch}
              className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 md:grid-cols-3"
            >
              <div className="md:col-span-3">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Create Explicit Stock Dispatch</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Issuing an invoice never deducts inventory automatically. Post a dispatch here to deduct warehouse stock and lock COGS at weighted-average cost.
                </p>
              </div>
              <select
                required
                value={dspForm.invoiceId}
                onChange={(e) => setDspForm((p) => ({ ...p, invoiceId: e.target.value, invoiceItemId: '' }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">Issued invoice…</option>
                {invoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>{inv.documentNumber}</option>
                ))}
              </select>
              <select
                required
                value={dspForm.invoiceItemId}
                onChange={(e) => setDspForm((p) => ({ ...p, invoiceItemId: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">Product line…</option>
                {selectedInvoiceProductItems.map((it) => (
                  <option key={it.id} value={it.id}>{it.description} (Qty {it.quantity})</option>
                ))}
              </select>
              <select
                required
                value={dspForm.warehouseId}
                onChange={(e) => setDspForm((p) => ({ ...p, warehouseId: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">Warehouse…</option>
                {warehouses.filter((w) => w.isActive).map((w) => (
                  <option key={w.id} value={w.id}>{w.code} — {w.name}</option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={dspForm.quantity}
                onChange={(e) => setDspForm((p) => ({ ...p, quantity: e.target.value }))}
                placeholder="Dispatch Quantity"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="date"
                required
                value={dspForm.dispatchDate}
                onChange={(e) => setDspForm((p) => ({ ...p, dispatchDate: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                Post Stock Dispatch
              </button>
            </form>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                <tr>
                  <th className="px-4 py-3">Dispatch</th>
                  <th className="px-4 py-3">Invoice</th>
                  <th className="px-4 py-3">Warehouse</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">COGS ({baseCurrency})</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {dispatches.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-500">No stock dispatches posted yet.</td></tr>
                ) : (
                  dispatches.map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-3 font-medium">{d.documentNumber}</td>
                      <td className="px-4 py-3">{invNo(d.invoiceId)}</td>
                      <td className="px-4 py-3">{whName(d.warehouseId)}</td>
                      <td className="px-4 py-3">{d.dispatchDate}</td>
                      <td className="px-4 py-3 text-right font-mono">{formatCurrency(d.totalCogsBase, baseCurrency)}</td>
                      <td className="px-4 py-3 capitalize">{d.status}</td>
                      <td className="px-4 py-3 text-right">
                        {canInventoryWrite && d.status === 'posted' && (
                          <button
                            type="button"
                            onClick={() => setPendingAction({ kind: 'rev_dsp', id: d.id, label: d.documentNumber })}
                            className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                          >
                            Reverse
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
