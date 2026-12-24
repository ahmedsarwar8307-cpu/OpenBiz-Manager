import React, { useCallback, useEffect, useState } from 'react';
import Decimal from 'decimal.js';
import { getSupabaseClient } from '../lib/supabase';
import type { BusinessWorkspaceSnapshot, WorkspaceMode } from '../types/openbiz';

interface Props { mode: WorkspaceMode; snapshot: BusinessWorkspaceSnapshot }
interface NamedRow { id: string; name: string }
interface ReturnRow { id: string; return_number: string; disposition: string; quantity: string; vendor_credit_amount: string; reason: string; status: string; inventory_movement_id: string | null }
interface StockRow { id: string; warehouse_id: string; product_id: string; movement_type: string; quantity: string; unit_cost: string; movement_date: string; status: string; reason: string }
interface AccountRow { id: string; name: string; currency: string }
interface PurchaseBillRow { id: string; document_number: string; party_id: string; transaction_currency: string }
interface InvoiceRow { invoice_id: string; document_number: string; party_id: string | null; transaction_currency: string; grand_total: string; credit_applied: string; gross_paid: string; refunded_allocated: string }
interface ReconciliationRow { id: string; account_id: string; statement_start: string; statement_end: string; status: string; difference: string | null }
interface AdjustmentRow { id: string; adjustment_number: string; invoice_id: string; original_total: string; revised_total: string; customer_credit_amount: string; cash_refund_due: string; status: string; reason: string }

const inputClass = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950';

export const ReturnsWarehouseView: React.FC<Props> = ({ mode, snapshot }) => {
  const [warehouses, setWarehouses] = useState<NamedRow[]>([]);
  const [products, setProducts] = useState<NamedRow[]>([]);
  const [vendors, setVendors] = useState<NamedRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [purchaseBills, setPurchaseBills] = useState<PurchaseBillRow[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [adjustments, setAdjustments] = useState<AdjustmentRow[]>([]);
  const [adjustmentToReverse, setAdjustmentToReverse] = useState('');
  const [adjustmentReversalReason, setAdjustmentReversalReason] = useState('');
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [returnToReverse, setReturnToReverse] = useState('');
  const [returnReversalReason, setReturnReversalReason] = useState('');
  const [movements, setMovements] = useState<StockRow[]>([]);
  const [movementToReverse, setMovementToReverse] = useState('');
  const [reversalReason, setReversalReason] = useState('');
  const [reconciliations, setReconciliations] = useState<ReconciliationRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [warehouseName, setWarehouseName] = useState('');
  const [warehouseLocation, setWarehouseLocation] = useState('');
  const [warehouseDefault, setWarehouseDefault] = useState(false);
  const [stockWarehouse, setStockWarehouse] = useState('');
  const [stockProduct, setStockProduct] = useState('');
  const [stockType, setStockType] = useState('receipt');
  const [stockQuantity, setStockQuantity] = useState('1');
  const [stockCost, setStockCost] = useState('0');
  const [stockReason, setStockReason] = useState('');
  const [transferFrom, setTransferFrom] = useState('');
  const [transferTo, setTransferTo] = useState('');
  const [transferProduct, setTransferProduct] = useState('');
  const [transferQuantity, setTransferQuantity] = useState('1');
  const [transferCost, setTransferCost] = useState('0');
  const [transferReason, setTransferReason] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [returnProduct, setReturnProduct] = useState('');
  const [returnDisposition, setReturnDisposition] = useState<'accepted' | 'refused'>('refused');
  const [returnWarehouse, setReturnWarehouse] = useState('');
  const [returnPurchaseBill, setReturnPurchaseBill] = useState('');
  const [returnQuantity, setReturnQuantity] = useState('1');
  const [vendorCredit, setVendorCredit] = useState('0');
  const [returnReason, setReturnReason] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [adjustmentNumber, setAdjustmentNumber] = useState('');
  const [originalTotal, setOriginalTotal] = useState('0');
  const [revisedTotal, setRevisedTotal] = useState('0');
  const [paymentsReceived, setPaymentsReceived] = useState('0');
  const [previousRefunds, setPreviousRefunds] = useState('0');
  const [adjustmentReason, setAdjustmentReason] = useState('');
  const [sourceType, setSourceType] = useState('customer_payment');
  const [sourceId, setSourceId] = useState('');
  const [sourceAccount, setSourceAccount] = useState('');
  const [statementAccount, setStatementAccount] = useState('');
  const [statementStart, setStatementStart] = useState(new Date().toISOString().slice(0, 10));
  const [statementEnd, setStatementEnd] = useState(new Date().toISOString().slice(0, 10));
  const [statementOpening, setStatementOpening] = useState('0');
  const [statementClosing, setStatementClosing] = useState('0');
  const [activeReconciliation, setActiveReconciliation] = useState('');
  const [matchMovement, setMatchMovement] = useState('');

  const businessId = snapshot.business.id;
  const purchaseBillsForVendor = purchaseBills.filter((bill) => bill.party_id === vendorId);
  const load = useCallback(async () => {
    const sb = getSupabaseClient();
    if (!sb) { setError('Supabase is not configured. Configure Live workspace credentials to use this module.'); return; }
    const [wh, pr, roles, ac, pb, iv, ad, vr, im, rc] = await Promise.all([
      sb.from('warehouses').select('id,name').eq('business_id', businessId).eq('is_active', true).order('name'),
      sb.from('products').select('id,name').eq('business_id', businessId).is('deleted_at', null).order('name').limit(500),
      sb.from('party_roles').select('party_id').eq('business_id', businessId).eq('role', 'vendor'),
      sb.from('cash_bank_accounts').select('id,name,currency').eq('business_id', businessId).eq('is_active', true).order('name'),
      sb.from('purchase_bills').select('id,document_number,party_id,transaction_currency').eq('business_id', businessId).eq('status', 'issued').order('issue_date', { ascending: false }).limit(500),
      sb.from('v_invoice_balances').select('invoice_id,document_number,party_id,transaction_currency,grand_total,credit_applied,gross_paid,refunded_allocated').eq('business_id', businessId).eq('document_status', 'issued').order('issue_date', { ascending: false }).limit(500),
      sb.from('customer_order_adjustments').select('id,adjustment_number,invoice_id,original_total,revised_total,customer_credit_amount,cash_refund_due,status,reason').eq('business_id', businessId).order('adjustment_date', { ascending: false }).limit(100),
      sb.from('vendor_return_cases').select('id,return_number,disposition,quantity,vendor_credit_amount,reason,status,inventory_movement_id').eq('business_id', businessId).order('created_at', { ascending: false }).limit(100),
      sb.from('inventory_movements').select('id,warehouse_id,product_id,movement_type,quantity,unit_cost,movement_date,status,reason').eq('business_id', businessId).order('created_at', { ascending: false }).limit(100),
      sb.from('cash_bank_reconciliations').select('id,account_id,statement_start,statement_end,status,difference').eq('business_id', businessId).order('created_at', { ascending: false }).limit(50),
    ]);
    const vendorIds = (roles.data ?? []).map((role) => String(role.party_id));
    let vendorRows: Array<{ id: string; display_name: string }> = [];
    let vendorError: { message: string } | null = null;
    if (vendorIds.length) {
      const pa = await sb.from('parties').select('id,display_name').eq('business_id', businessId).in('id', vendorIds).order('display_name').limit(500);
      vendorRows = (pa.data ?? []) as Array<{ id: string; display_name: string }>;
      vendorError = pa.error;
    }
    const firstError = [wh.error, pr.error, roles.error, vendorError, ac.error, pb.error, iv.error, ad.error, vr.error, im.error, rc.error].find(Boolean);
    if (firstError) throw new Error(firstError.message);
    setWarehouses((wh.data ?? []) as NamedRow[]);
    setProducts((pr.data ?? []) as NamedRow[]);
    setVendors(vendorRows.map((p) => ({ id: String(p.id), name: String(p.display_name) })));
    setAccounts((ac.data ?? []) as AccountRow[]);
    setPurchaseBills((pb.data ?? []) as PurchaseBillRow[]);
    setInvoices((iv.data ?? []) as InvoiceRow[]);
    setAdjustments((ad.data ?? []) as AdjustmentRow[]);
    setReturns((vr.data ?? []) as ReturnRow[]);
    setMovements((im.data ?? []) as StockRow[]);
    setReconciliations((rc.data ?? []) as ReconciliationRow[]);
    setStockWarehouse((current) => current || String(wh.data?.[0]?.id ?? ''));
    setTransferFrom((current) => current || String(wh.data?.[0]?.id ?? ''));
    setTransferTo((current) => current || String(wh.data?.[1]?.id ?? ''));
    setReturnWarehouse((current) => current || String(wh.data?.[0]?.id ?? ''));
    setStockProduct((current) => current || String(pr.data?.[0]?.id ?? ''));
    setTransferProduct((current) => current || String(pr.data?.[0]?.id ?? ''));
    setReturnProduct((current) => current || String(pr.data?.[0]?.id ?? ''));
    setVendorId((current) => current || String(vendorRows[0]?.id ?? ''));
    setInvoiceId(String(iv.data?.[0]?.invoice_id ?? ''));
    setOriginalTotal(new Decimal(String(iv.data?.[0]?.grand_total ?? '0')).minus(String(iv.data?.[0]?.credit_applied ?? '0')).toString());
    setPaymentsReceived(String(iv.data?.[0]?.gross_paid ?? '0'));
    setPreviousRefunds(String(iv.data?.[0]?.refunded_allocated ?? '0'));
    setReturnPurchaseBill((current) => current || String(pb.data?.[0]?.id ?? ''));
    setSourceAccount((current) => current || String(ac.data?.[0]?.id ?? ''));
    setStatementAccount((current) => current || String(ac.data?.[0]?.id ?? ''));
  }, [businessId]);

  useEffect(() => { void load().catch((e) => setError(e instanceof Error ? e.message : 'Failed to load operations data.')); }, [load]);

  const runRpc = async (name: string, args: Record<string, unknown>, message: string) => {
    const sb = getSupabaseClient();
    if (!sb) throw new Error('Supabase is not configured.');
    setBusy(true); setError(''); setSuccess('');
    try {
      const { error: rpcError } = await sb.rpc(name, args);
      if (rpcError) throw new Error(rpcError.message);
      setSuccess(message);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The operation failed.');
    } finally { setBusy(false); }
  };

  if (mode === 'demo') {
    return <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
      **Returns & Warehouse is a Live database workflow.** Demo mode does not persist these new operational records yet. Switch to an authenticated Live workspace after migration 020 is installed.
    </div>;
  }

  return (
    <div className="space-y-5">
      <div><h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Returns & Warehouse</h1>
        <p className="mt-1 text-xs text-slate-500">Customer adjustments, independent vendor decisions, stock ledger and financial controls for {snapshot.business.name}.</p></div>
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
      {success && <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{success}</div>}
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Warehouses</h2>
          <form className="mt-3 grid gap-2" onSubmit={(e) => { e.preventDefault(); void runRpc('rpc_create_warehouse',{p_business_id:businessId,p_name:warehouseName,p_location:warehouseLocation,p_is_default:warehouseDefault},'Warehouse created.'); }}>
            <input className={inputClass} required placeholder="Warehouse name" value={warehouseName} onChange={(e)=>setWarehouseName(e.target.value)}/>
            <input className={inputClass} placeholder="Location (optional)" value={warehouseLocation} onChange={(e)=>setWarehouseLocation(e.target.value)}/>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={warehouseDefault} onChange={(e)=>setWarehouseDefault(e.target.checked)}/> Set as default warehouse</label>
            <button disabled={busy} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">Create warehouse</button>
          </form>
          <div className="mt-4 space-y-1 text-xs">{warehouses.map((w)=><div key={w.id} className="rounded-md bg-slate-50 px-3 py-2 dark:bg-slate-800">{w.name}</div>)}</div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Record warehouse movement</h2>
          <form className="mt-3 grid gap-2" onSubmit={(e)=>{e.preventDefault();void runRpc('rpc_record_inventory_movement',{p_business_id:businessId,p_warehouse_id:stockWarehouse,p_product_id:stockProduct,p_movement_type:stockType,p_quantity:stockQuantity,p_movement_date:new Date().toISOString().slice(0,10),p_reason:stockReason,p_unit_cost:stockCost,p_client_request_id:crypto.randomUUID()},'Inventory movement posted.');}}>
            <select className={inputClass} required value={stockWarehouse} onChange={(e)=>setStockWarehouse(e.target.value)}>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select>
            <select className={inputClass} required value={stockProduct} onChange={(e)=>setStockProduct(e.target.value)}>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <select className={inputClass} value={stockType} onChange={(e)=>setStockType(e.target.value)}><option value="receipt">Receipt</option><option value="issue">Issue</option><option value="adjustment_in">Adjustment in</option><option value="adjustment_out">Adjustment out</option><option value="opening">Opening stock</option></select>
            <div className="grid grid-cols-2 gap-2"><input className={inputClass} required type="number" min="0.0001" step="0.0001" value={stockQuantity} onChange={(e)=>setStockQuantity(e.target.value)} placeholder="Quantity"/><input className={inputClass} type="number" min="0" step="0.0001" value={stockCost} onChange={(e)=>setStockCost(e.target.value)} placeholder="Unit cost"/></div>
            <input className={inputClass} required value={stockReason} onChange={(e)=>setStockReason(e.target.value)} placeholder="Reason / reference"/>
            <button disabled={busy || !warehouses.length || !products.length} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">Post movement</button>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Transfer between warehouses</h2>
          <p className="mt-1 text-xs text-slate-500">Transfers are recorded as a matched pair. Reversing one side reverses both, unless destination stock has already been consumed.</p>
          <form className="mt-3 grid gap-2" onSubmit={(e)=>{e.preventDefault();void runRpc('rpc_transfer_inventory_between_warehouses',{p_business_id:businessId,p_from_warehouse_id:transferFrom,p_to_warehouse_id:transferTo,p_product_id:transferProduct,p_quantity:transferQuantity,p_transfer_date:new Date().toISOString().slice(0,10),p_reason:transferReason,p_unit_cost:transferCost,p_client_request_id:crypto.randomUUID()},'Warehouse transfer posted.');}}>
            <div className="grid grid-cols-2 gap-2">
              <select className={inputClass} required value={transferFrom} onChange={(e)=>setTransferFrom(e.target.value)}>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select>
              <select className={inputClass} required value={transferTo} onChange={(e)=>setTransferTo(e.target.value)}>{warehouses.filter(w=>w.id!==transferFrom).map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select>
            </div>
            <select className={inputClass} required value={transferProduct} onChange={(e)=>setTransferProduct(e.target.value)}>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <div className="grid grid-cols-2 gap-2"><input className={inputClass} required type="number" min="0.0001" step="0.0001" value={transferQuantity} onChange={(e)=>setTransferQuantity(e.target.value)} placeholder="Quantity"/><input className={inputClass} type="number" min="0" step="0.0001" value={transferCost} onChange={(e)=>setTransferCost(e.target.value)} placeholder="Unit cost"/></div>
            <input className={inputClass} required value={transferReason} onChange={(e)=>setTransferReason(e.target.value)} placeholder="Transfer reason / reference"/>
            <button disabled={busy || warehouses.length<2 || !products.length || transferFrom===transferTo} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">Transfer stock</button>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Vendor return decision</h2>
          <p className="mt-1 text-xs text-slate-500">Refused goods go to warehouse and do not change vendor balance. Accepted returns record the agreed vendor credit amount and do not add stock.</p>
          <form className="mt-3 grid gap-2" onSubmit={(e)=>{e.preventDefault();void runRpc('rpc_record_vendor_return',{p_business_id:businessId,p_vendor_id:vendorId,p_product_id:returnProduct,p_quantity:returnQuantity,p_disposition:returnDisposition,p_vendor_credit_amount:returnDisposition==='accepted'?vendorCredit:'0',p_return_date:new Date().toISOString().slice(0,10),p_reason:returnReason,p_warehouse_id:returnDisposition==='refused'?returnWarehouse:null,p_purchase_bill_id:returnPurchaseBill,p_client_request_id:crypto.randomUUID()},'Vendor return recorded.');}}>
            <select className={inputClass} required value={vendorId} onChange={(e)=>{setVendorId(e.target.value);setReturnPurchaseBill('');}}>{vendors.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select>
            <select className={inputClass} required value={returnProduct} onChange={(e)=>{setReturnProduct(e.target.value);setReturnPurchaseBill('');}}>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <select className={inputClass} value={returnDisposition} onChange={(e)=>setReturnDisposition(e.target.value as 'accepted'|'refused')}><option value="refused">Vendor refused — receive in warehouse</option><option value="accepted">Vendor accepted — record vendor credit</option></select>
            <input className={inputClass} type="number" min="0.0001" step="0.0001" required value={returnQuantity} onChange={(e)=>setReturnQuantity(e.target.value)} placeholder="Quantity"/>
            <select className={inputClass} required value={returnPurchaseBill} onChange={(e)=>setReturnPurchaseBill(e.target.value)}><option value="">Select original issued purchase bill</option>{purchaseBillsForVendor.map(b=><option key={b.id} value={b.id}>{b.document_number} · {b.transaction_currency}</option>)}</select>{returnDisposition==='refused' ? <select className={inputClass} required value={returnWarehouse} onChange={(e)=>setReturnWarehouse(e.target.value)}>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select> : <input className={inputClass} type="number" min="0" step="0.01" value={vendorCredit} onChange={(e)=>setVendorCredit(e.target.value)} placeholder="Agreed vendor credit (bill currency)"/>}
            <input className={inputClass} required value={returnReason} onChange={(e)=>setReturnReason(e.target.value)} placeholder="Reason"/>
            <button disabled={busy || !vendors.length || !products.length || (returnDisposition==='refused' && !warehouses.length) || (!purchaseBillsForVendor.length)} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">Record vendor decision</button>
          </form>
          <div className="mt-4 space-y-1 text-xs">{returns.slice(0,8).map(r=><div key={r.id} className="flex justify-between rounded-md bg-slate-50 px-3 py-2 dark:bg-slate-800"><span>{r.return_number} · {r.disposition}</span><span>{r.quantity} / {r.vendor_credit_amount}</span></div>)}</div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Customer order reduction / cancellation</h2>
          <p className="mt-1 text-xs text-slate-500">This records the customer-side calculation only. It does not silently change vendor balances or stock; record the actual refund through Payments separately.</p>
          <form className="mt-3 grid gap-2" onSubmit={(e)=>{e.preventDefault();void runRpc('rpc_record_customer_order_adjustment',{p_business_id:businessId,p_invoice_id:invoiceId,p_adjustment_number:adjustmentNumber,p_adjustment_date:new Date().toISOString().slice(0,10),p_original_total:originalTotal,p_revised_total:revisedTotal,p_customer_payments_received:paymentsReceived,p_previous_refunds:previousRefunds,p_reason:adjustmentReason,p_client_request_id:crypto.randomUUID()},'Customer adjustment recorded.');}}>
            <select className={inputClass} required value={invoiceId} onChange={(e)=>{const selected=invoices.find((invoice)=>invoice.invoice_id===e.target.value);setInvoiceId(e.target.value);if(selected){setOriginalTotal(new Decimal(String(selected.grand_total)).minus(String(selected.credit_applied)).toString());setPaymentsReceived(String(selected.gross_paid));setPreviousRefunds(String(selected.refunded_allocated));}}}><option value="">Select issued customer invoice</option>{invoices.map((invoice)=><option key={invoice.invoice_id} value={invoice.invoice_id}>{invoice.document_number} · {invoice.transaction_currency} {invoice.grand_total}</option>)}</select>
            <input className={inputClass} required value={adjustmentNumber} onChange={(e)=>setAdjustmentNumber(e.target.value)} placeholder="Adjustment number"/>
            <div className="grid grid-cols-2 gap-2"><input className={inputClass} required type="number" min="0" step="0.01" value={originalTotal} readOnly placeholder="Original invoice total"/><input className={inputClass} required type="number" min="0" step="0.01" value={revisedTotal} onChange={(e)=>setRevisedTotal(e.target.value)} placeholder="Revised total"/></div>
            <div className="grid grid-cols-2 gap-2"><input className={inputClass} required type="number" min="0" step="0.01" value={paymentsReceived} readOnly placeholder="Allocated payments received"/><input className={inputClass} required type="number" min="0" step="0.01" value={previousRefunds} readOnly placeholder="Previously refunded allocations"/></div>
            <input className={inputClass} required value={adjustmentReason} onChange={(e)=>setAdjustmentReason(e.target.value)} placeholder="Reason"/>
            <button disabled={busy} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">Record customer adjustment</button>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Customer adjustment history</h2><p className="mt-1 text-xs text-slate-500">Voiding here reverses only this adjustment record. Any separately issued credit note or payment refund must be handled in its own module.</p>
          <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="border-b text-slate-500"><th className="py-2">Adjustment</th><th>Invoice</th><th>Original</th><th>Revised</th><th>Credit</th><th>Refund due</th><th>Status</th><th>Action</th></tr></thead><tbody>{adjustments.map(a=><tr key={a.id} className="border-b border-slate-100 dark:border-slate-800"><td className="py-2">{a.adjustment_number}</td><td>{a.invoice_id.slice(0,8)}</td><td>{a.original_total}</td><td>{a.revised_total}</td><td>{a.customer_credit_amount}</td><td>{a.cash_refund_due}</td><td>{a.status}</td><td>{a.status==='posted' ? (adjustmentToReverse===a.id ? <form className="flex min-w-48 gap-1" onSubmit={(e)=>{e.preventDefault();if(adjustmentReversalReason.trim())void runRpc('rpc_void_customer_order_adjustment',{p_business_id:businessId,p_adjustment_id:a.id,p_reason:adjustmentReversalReason.trim()},'Customer adjustment reversed.').then(()=>{setAdjustmentToReverse('');setAdjustmentReversalReason('');});}}><input className={inputClass} required value={adjustmentReversalReason} onChange={(e)=>setAdjustmentReversalReason(e.target.value)} placeholder="Reversal reason"/><button disabled={busy} className="text-xs text-red-600 underline">Confirm</button><button type="button" onClick={()=>setAdjustmentToReverse('')} className="text-xs underline">Cancel</button></form> : <button type="button" disabled={busy} onClick={()=>{setAdjustmentToReverse(a.id);setAdjustmentReversalReason('');}} className="text-xs text-red-600 underline disabled:opacity-50">Void record</button>) : '—'}</td></tr>)}</tbody></table></div>
        </section>
        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Link existing transaction to Cash & Bank</h2>
          <p className="mt-1 text-xs text-slate-500">Links an existing source record once; it does not create a second party payment or expense.</p>
          <form className="mt-3 grid gap-2" onSubmit={(e)=>{e.preventDefault();void runRpc('rpc_link_cash_bank_source',{p_business_id:businessId,p_source_type:sourceType,p_source_id:sourceId,p_account_id:sourceAccount},'Existing transaction linked to Cash & Bank.');}}>
            <select className={inputClass} value={sourceType} onChange={(e)=>setSourceType(e.target.value)}><option value="customer_payment">Customer payment</option><option value="customer_refund">Customer refund</option><option value="vendor_payment">Vendor payment</option><option value="vendor_refund">Vendor refund</option><option value="expense">Expense</option></select>
            <input className={inputClass} required value={sourceId} onChange={(e)=>setSourceId(e.target.value)} placeholder="Source transaction UUID"/>
            <select className={inputClass} required value={sourceAccount} onChange={(e)=>setSourceAccount(e.target.value)}>{accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select>
            <button disabled={busy || !accounts.length} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">Link source transaction</button>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Bank reconciliation</h2>
          <form className="mt-3 grid gap-2" onSubmit={async(e)=>{e.preventDefault();const sb=getSupabaseClient();if(!sb)return;setBusy(true);setError('');try{const {data,error:rpcError}=await sb.rpc('rpc_create_cash_bank_reconciliation',{p_business_id:businessId,p_account_id:statementAccount,p_statement_start:statementStart,p_statement_end:statementEnd,p_opening_balance:statementOpening,p_statement_closing_balance:statementClosing,p_notes:'Created from OpenBiz reconciliation screen'});if(rpcError)throw new Error(rpcError.message);setActiveReconciliation(String((data as {id:string}).id));setSuccess('Reconciliation draft created. Match every posted movement, then finalize.');await load();}catch(e){setError(e instanceof Error?e.message:'Could not create reconciliation.');}finally{setBusy(false);}}}>
            <select className={inputClass} required value={statementAccount} onChange={(e)=>setStatementAccount(e.target.value)}>{accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select>
            <div className="grid grid-cols-2 gap-2"><input className={inputClass} type="date" value={statementStart} onChange={(e)=>setStatementStart(e.target.value)}/><input className={inputClass} type="date" value={statementEnd} onChange={(e)=>setStatementEnd(e.target.value)}/></div>
            <div className="grid grid-cols-2 gap-2"><input className={inputClass} type="number" step="0.01" value={statementOpening} onChange={(e)=>setStatementOpening(e.target.value)} placeholder="Opening balance"/><input className={inputClass} type="number" step="0.01" value={statementClosing} onChange={(e)=>setStatementClosing(e.target.value)} placeholder="Statement closing"/></div>
            <button disabled={busy || !accounts.length} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-blue-600">Start reconciliation</button>
          </form>
          <div className="mt-3 grid gap-2">
            <select className={inputClass} value={activeReconciliation} onChange={(e)=>setActiveReconciliation(e.target.value)}><option value="">Select draft reconciliation</option>{reconciliations.filter(r=>r.status==='draft').map(r=><option key={r.id} value={r.id}>{r.id.slice(0,8)} · {r.statement_start} – {r.statement_end}</option>)}</select>
            <select className={inputClass} value={matchMovement} onChange={(e)=>setMatchMovement(e.target.value)}><option value="">Select posted movement to match</option>{movements.filter(m=>m.status==='posted').map(m=><option key={m.id} value={m.id}>{m.movement_type} · {m.quantity} · {m.movement_date} · {m.id.slice(0,8)}</option>)}</select>
            <button type="button" disabled={busy || !activeReconciliation || !matchMovement} onClick={()=>void runRpc('rpc_match_cash_bank_reconciliation',{p_business_id:businessId,p_reconciliation_id:activeReconciliation,p_movement_id:matchMovement},'Statement movement matched.')} className="rounded-lg border px-3 py-2 text-xs disabled:opacity-50 dark:border-slate-700">Match selected movement</button>
            <button type="button" disabled={busy || !activeReconciliation} onClick={()=>void runRpc('rpc_finalize_cash_bank_reconciliation',{p_business_id:businessId,p_reconciliation_id:activeReconciliation},'Reconciliation completed with zero difference.')} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">Finalize reconciliation</button>
          </div>
          <div className="mt-3 space-y-1 text-xs">{reconciliations.slice(0,8).map(r=><div key={r.id} className="flex justify-between rounded-md bg-slate-50 px-3 py-2 dark:bg-slate-800"><span>{r.statement_start} – {r.statement_end}</span><span>{r.status} · {r.difference ?? '—'}</span></div>)}</div>
        </section>
      </div>
      <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold">Vendor return history</h2>
        <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="border-b text-slate-500"><th className="py-2">Return</th><th>Decision</th><th>Quantity</th><th>Vendor credit</th><th>Status</th><th>Reason</th><th>Action</th></tr></thead><tbody>{returns.map(r=><tr key={r.id} className="border-b border-slate-100 dark:border-slate-800"><td className="py-2">{r.return_number}</td><td>{r.disposition}</td><td>{r.quantity}</td><td>{r.vendor_credit_amount}</td><td>{r.status}</td><td>{r.reason}</td><td>{r.status==='posted' ? (returnToReverse===r.id ? <form className="flex min-w-48 gap-1" onSubmit={(e)=>{e.preventDefault();if(returnReversalReason.trim())void runRpc('rpc_void_vendor_return_case',{p_business_id:businessId,p_return_id:r.id,p_reason:returnReversalReason.trim()},'Vendor return reversed.').then(()=>{setReturnToReverse('');setReturnReversalReason('');});}}><input className={inputClass} required value={returnReversalReason} onChange={(e)=>setReturnReversalReason(e.target.value)} placeholder="Reversal reason"/><button disabled={busy} className="text-xs text-red-600 underline">Confirm</button><button type="button" onClick={()=>setReturnToReverse('')} className="text-xs underline">Cancel</button></form> : <button type="button" disabled={busy} onClick={()=>{setReturnToReverse(r.id);setReturnReversalReason('');}} className="text-xs text-red-600 underline disabled:opacity-50">Reverse</button>) : '—'}</td></tr>)}</tbody></table></div>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold">Recent inventory ledger</h2>
        <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="border-b text-slate-500"><th className="py-2">Date</th><th>Warehouse</th><th>Product</th><th>Movement</th><th>Quantity</th><th>Unit cost</th><th>Status</th><th>Action</th></tr></thead><tbody>{movements.map(m=><tr key={m.id} className="border-b border-slate-100 dark:border-slate-800"><td className="py-2">{m.movement_date}</td><td>{warehouses.find(w=>w.id===m.warehouse_id)?.name ?? m.warehouse_id.slice(0,8)}</td><td>{products.find(p=>p.id===m.product_id)?.name ?? m.product_id.slice(0,8)}</td><td>{m.movement_type}</td><td>{m.quantity}</td><td>{m.unit_cost}</td><td>{m.status}</td><td>{m.status==='posted' ? (movementToReverse===m.id ? <form className="flex min-w-48 gap-1" onSubmit={(e)=>{e.preventDefault();if(reversalReason.trim())void runRpc('rpc_void_inventory_movement',{p_business_id:businessId,p_movement_id:m.id,p_reason:reversalReason.trim()},'Inventory movement reversed.').then(()=>{setMovementToReverse('');setReversalReason('');});}}><input className={inputClass} required value={reversalReason} onChange={(e)=>setReversalReason(e.target.value)} placeholder="Reversal reason"/><button disabled={busy} className="text-xs text-red-600 underline">Confirm</button><button type="button" onClick={()=>setMovementToReverse('')} className="text-xs underline">Cancel</button></form> : <button type="button" disabled={busy} onClick={()=>{setMovementToReverse(m.id);setReversalReason('');}} className="text-xs text-red-600 underline disabled:opacity-50">Reverse</button>) : '—'}</td></tr>)}</tbody></table></div>
      </section>
    </div>
  );
};
