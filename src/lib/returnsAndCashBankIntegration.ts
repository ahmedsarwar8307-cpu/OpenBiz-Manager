import Decimal from 'decimal.js';

export type ReturnVendorDecision = 'accepted' | 'refused';
export type StockMovementKind = 'opening' | 'receipt' | 'issue' | 'transfer_in' | 'transfer_out' | 'adjustment';

export interface StockMovement {
  id: string;
  businessId: string;
  warehouseId: string;
  productId: string;
  quantity: string;
  kind: StockMovementKind;
  status: 'posted' | 'voided';
  transferId?: string | null;
}

export interface VendorReturnResult {
  vendorCreditAmount: string;
  warehouseReceiptQuantity: string;
  vendorLedgerChanges: boolean;
  stockMovementRequired: boolean;
}

function positive(value: string, label: string, allowZero = false): Decimal {
  let n: Decimal;
  try { n = new Decimal(value); } catch { throw new Error(`${label} must be a valid decimal.`); }
  if (!n.isFinite() || n.isNegative() || (!allowZero && n.isZero())) {
    throw new Error(`${label} must be ${allowZero ? 'non-negative' : 'greater than zero'} and finite.`);
  }
  return n;
}

function fixed(n: Decimal): string { return n.toFixed(4); }

/** Vendor acceptance and physical stock receipt are mutually exclusive dispositions. */
export function resolveVendorReturn(input: {
  decision: ReturnVendorDecision;
  quantity: string;
  agreedVendorCredit: string;
}): VendorReturnResult {
  if (input.decision !== 'accepted' && input.decision !== 'refused') {
    throw new Error('Vendor decision must be accepted or refused.');
  }
  const quantity = positive(input.quantity, 'Return quantity');
  const credit = positive(input.agreedVendorCredit, 'Agreed vendor credit', true);
  if (input.decision === 'refused') {
    return {
      vendorCreditAmount: '0.00',
      warehouseReceiptQuantity: fixed(quantity),
      vendorLedgerChanges: false,
      stockMovementRequired: true,
    };
  }
  return {
    vendorCreditAmount: credit.toFixed(2),
    warehouseReceiptQuantity: '0.0000',
    vendorLedgerChanges: credit.greaterThan(0),
    stockMovementRequired: false,
  };
}

/** Calculates on-hand stock from the immutable movement ledger for one product/location. */
export function calculateWarehouseStock(input: {
  businessId: string;
  warehouseId: string;
  productId: string;
  movements: StockMovement[];
}): string {
  const seen = new Set<string>();
  let stock = new Decimal(0);
  for (const m of input.movements) {
    if (!m.id || seen.has(m.id)) throw new Error('Inventory movement IDs must be unique and non-empty.');
    seen.add(m.id);
    if (m.businessId !== input.businessId || m.warehouseId !== input.warehouseId || m.productId !== input.productId) {
      throw new Error('Inventory movement belongs to a different business, warehouse, or product.');
    }
    if (!['opening','receipt','issue','transfer_in','transfer_out','adjustment'].includes(m.kind)) {
      throw new Error('Inventory movement type is invalid.');
    }
    if (m.status !== 'posted' && m.status !== 'voided') throw new Error('Inventory movement status is invalid.');
    const qty = positive(m.quantity, 'Inventory quantity');
    if (m.status === 'voided') continue;
    const sign = ['opening','receipt','transfer_in','adjustment'].includes(m.kind) ? 1 : -1;
    stock = stock.plus(qty.times(sign));
  }
  if (stock.isNegative()) throw new Error('Inventory movement history would produce negative stock.');
  return fixed(stock);
}

export type CashSourceKind = 'customer_payment' | 'customer_refund' | 'vendor_payment' | 'vendor_refund' | 'expense';
export interface CashSourceTransaction {
  businessId: string;
  sourceKind: CashSourceKind;
  sourceId: string;
  accountId: string;
  currency: string;
  amount: string;
  transactionDate: string;
}
export interface LinkedCashMovement extends CashSourceTransaction {
  movementType: CashSourceKind;
  direction: 'in' | 'out';
  idempotencyKey: string;
}

/** Converts a posted source document to one cash movement; the source ID is the unique link key. */
export function createLinkedCashMovement(source: CashSourceTransaction): LinkedCashMovement {
  if (!source.businessId || !source.sourceId || !source.accountId) throw new Error('Business, source and account IDs are required.');
  if (!/^[A-Z]{3}$/.test(source.currency)) throw new Error('A valid ISO currency code is required.');
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(source.transactionDate) || Number.isNaN(Date.parse(source.transactionDate))) {
    throw new Error('Transaction date must be a valid YYYY-MM-DD date.');
  }
  const amount = positive(source.amount, 'Source amount');
  const direction = source.sourceKind === 'customer_payment' || source.sourceKind === 'vendor_refund' ? 'in' : 'out';
  return { ...source, amount: amount.toFixed(4), movementType: source.sourceKind, direction,
    idempotencyKey: `${source.businessId}:${source.sourceKind}:${source.sourceId}` };
}

export interface ReconciliationResult {
  ledgerClosingBalance: string;
  statementClosingBalance: string;
  difference: string;
  matchedMovementIds: string[];
  unmatchedMovementIds: string[];
  reconciled: boolean;
}

/** Reconciles an account statement against posted ledger movements without changing the ledger. */
export function reconcileCashAccount(input: {
  openingBalance: string;
  movements: Array<{ id: string; signedAmount: string; status: 'posted' | 'voided' }>;
  statementClosingBalance: string;
  statementMatchedMovementIds: string[];
}): ReconciliationResult {
  const opening = new Decimal(input.openingBalance);
  const statement = new Decimal(input.statementClosingBalance);
  if (!opening.isFinite() || !statement.isFinite()) throw new Error('Opening and statement balances must be finite amounts.');
  const ids = new Set<string>();
  let ledger = opening;
  for (const movement of input.movements) {
    if (!movement.id || ids.has(movement.id)) throw new Error('Cash movements must have unique, non-empty IDs.');
    ids.add(movement.id);
    const signed = new Decimal(movement.signedAmount);
    if (!signed.isFinite()) throw new Error('Cash movement amount must be finite.');
    if (movement.status === 'posted') ledger = ledger.plus(signed);
    else if (movement.status !== 'voided') throw new Error('Cash movement status is invalid.');
  }
  const matched = new Set(input.statementMatchedMovementIds);
  for (const id of matched) if (!ids.has(id)) throw new Error(`Statement match references unknown movement: ${id}`);
  const unmatched = [...ids].filter((id) => !matched.has(id));
  const difference = statement.minus(ledger);
  return {
    ledgerClosingBalance: ledger.toFixed(2),
    statementClosingBalance: statement.toFixed(2),
    difference: difference.toFixed(2),
    matchedMovementIds: [...matched],
    unmatchedMovementIds: unmatched,
    reconciled: difference.isZero() && unmatched.length === 0,
  };
}
