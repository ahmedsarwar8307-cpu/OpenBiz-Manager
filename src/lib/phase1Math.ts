import Decimal from 'decimal.js';
import { getEffectiveDecimalPlaces, roundCurrency, roundToStorageString } from './currency';
import type {
  BankReconciliationSession,
  CashBankAccount,
  CashBankMovement,
  CashBankMovementType,
  InventoryMovement,
  InventoryStockBalance,
  Product,
  RoundingMode,
  StockDispatch,
  VendorReturn,
  VendorReturnDecision,
  Warehouse,
} from '../types/openbiz';

export const VALID_CASH_MOVEMENT_TYPES = new Set<CashBankMovementType>([
  'opening_balance',
  'receipt',
  'refund_out',
  'vendor_payment',
  'vendor_refund_in',
  'expense',
  'deposit',
  'withdrawal',
  'transfer_out',
  'transfer_in',
  'adjustment',
]);

export const VALID_VENDOR_RETURN_DECISIONS = new Set<VendorReturnDecision>(['accepted', 'refused']);

/**
 * Runtime validation rejecting malformed cash movement payloads before balance math.
 */
export function assertValidCashMovement(movement: Pick<CashBankMovement, 'movementType' | 'status' | 'signedAmount'>): void {
  if (!VALID_CASH_MOVEMENT_TYPES.has(movement.movementType)) {
    throw new Error(`Invalid cash movement type: ${String(movement.movementType)}`);
  }
  if (movement.status !== 'posted' && movement.status !== 'voided') {
    throw new Error(`Invalid cash movement status: ${String(movement.status)}`);
  }
  const signed = new Decimal(movement.signedAmount || 0);
  if (!signed.isFinite()) {
    throw new Error(`Invalid cash movement amount: ${String(movement.signedAmount)}`);
  }
}

/**
 * Runtime validation rejecting unknown vendor return decisions instead of treating them as accepted.
 */
export function assertValidVendorReturnDecision(decision: string): asserts decision is VendorReturnDecision {
  if (!VALID_VENDOR_RETURN_DECISIONS.has(decision as VendorReturnDecision)) {
    throw new Error(`Invalid vendor return decision "${decision}". Must be "accepted" or "refused".`);
  }
}

/**
 * Computes authoritative book balance for a single Cash & Bank account from opening balance + posted movements.
 */
export function deriveCashAccountBalance(
  account: CashBankAccount,
  movements: CashBankMovement[],
  decimalOverride?: number | null,
  roundingMode: RoundingMode = 'half_up',
): { openingBalance: string; movementNet: string; currentBalance: string } {
  const decimals = getEffectiveDecimalPlaces(account.currency, decimalOverride);
  const opening = new Decimal(account.openingBalance || 0);
  let net = new Decimal(0);
  for (const m of movements) {
    if (m.accountId !== account.id || m.businessId !== account.businessId) continue;
    assertValidCashMovement(m);
    if (m.status === 'posted') {
      net = net.plus(m.signedAmount);
    }
  }
  const current = opening.plus(net);
  return {
    openingBalance: roundToStorageString(opening, decimals, roundingMode),
    movementNet: roundToStorageString(net, decimals, roundingMode),
    currentBalance: roundToStorageString(current, decimals, roundingMode),
  };
}

/**
 * Computes reconciliation summary for a bank statement session.
 */
export function deriveReconciliationSummary(
  account: CashBankAccount,
  movements: CashBankMovement[],
  session: Pick<BankReconciliationSession, 'statementDate' | 'statementClosingBalance' | 'lines'>,
  decimalOverride?: number | null,
  roundingMode: RoundingMode = 'half_up',
): {
  bookBalance: string;
  matchedBalance: string;
  unmatchedCount: number;
  differenceAmount: string;
  isBalanced: boolean;
} {
  const decimals = getEffectiveDecimalPlaces(account.currency, decimalOverride);
  const upToDate = movements.filter(
    (m) => m.accountId === account.id && m.businessId === account.businessId && m.status === 'posted' && m.movementDate <= session.statementDate,
  );
  const book = deriveCashAccountBalance(account, upToDate, decimalOverride, roundingMode);
  const opening = new Decimal(account.openingBalance || 0);
  let matchedNet = new Decimal(0);
  let unmatchedCount = 0;

  for (const line of session.lines) {
    if (line.matchedMovementId) {
      const mov = upToDate.find((m) => m.id === line.matchedMovementId);
      if (mov) {
        matchedNet = matchedNet.plus(mov.signedAmount);
      } else {
        unmatchedCount += 1;
      }
    } else {
      unmatchedCount += 1;
    }
  }

  const matchedBalance = opening.plus(matchedNet);
  const closing = new Decimal(session.statementClosingBalance || 0);
  const diff = roundCurrency(closing.minus(book.currentBalance), decimals, roundingMode);
  return {
    bookBalance: book.currentBalance,
    matchedBalance: roundToStorageString(matchedBalance, decimals, roundingMode),
    unmatchedCount,
    differenceAmount: roundToStorageString(diff, decimals, roundingMode),
    isBalanced: diff.isZero() && unmatchedCount === 0,
  };
}

/**
 * Computes weighted-average inventory balances by (warehouse, product) from immutable inventory movements.
 */
export function deriveWarehouseStockBalances(
  warehouses: Warehouse[],
  products: Product[],
  movements: InventoryMovement[],
  baseDecimals = 2,
  roundingMode: RoundingMode = 'half_up',
): {
  rows: InventoryStockBalance[];
  totalValueBase: string;
  totalUnits: string;
} {
  const whMap = new Map(warehouses.map((w) => [w.id, w]));
  const prodMap = new Map(products.map((p) => [p.id, p]));
  const grouped = new Map<string, { warehouseId: string; productId: string; qty: Decimal; value: Decimal }>();

  for (const m of movements) {
    const key = `${m.warehouseId}::${m.productId}`;
    const existing = grouped.get(key) ?? {
      warehouseId: m.warehouseId,
      productId: m.productId,
      qty: new Decimal(0),
      value: new Decimal(0),
    };
    existing.qty = existing.qty.plus(m.quantityDelta);
    existing.value = existing.value.plus(m.totalCostBase);
    grouped.set(key, existing);
  }

  const rows: InventoryStockBalance[] = [];
  let totalValue = new Decimal(0);
  let totalUnits = new Decimal(0);

  for (const g of grouped.values()) {
    const wh = whMap.get(g.warehouseId);
    const prod = prodMap.get(g.productId);
    const avgCost = g.qty.gt(0) ? g.value.div(g.qty) : new Decimal(0);
    totalValue = totalValue.plus(g.value);
    totalUnits = totalUnits.plus(g.qty);
    rows.push({
      warehouseId: g.warehouseId,
      warehouseName: wh?.name ?? 'Warehouse',
      productId: g.productId,
      productName: prod?.name ?? 'Product',
      sku: prod?.sku ?? null,
      quantityOnHand: g.qty.toFixed(4).replace(/\.?0+$/, '') || '0',
      avgUnitCostBase: roundCurrency(avgCost, 6, roundingMode).toFixed(6),
      inventoryValueBase: roundToStorageString(g.value, baseDecimals, roundingMode),
    });
  }

  rows.sort((a, b) => a.warehouseName.localeCompare(b.warehouseName) || a.productName.localeCompare(b.productName));

  return {
    rows,
    totalValueBase: roundToStorageString(totalValue, baseDecimals, roundingMode),
    totalUnits: totalUnits.toFixed(4).replace(/\.?0+$/, '') || '0',
  };
}

/**
 * Summarizes accepted vendor credits per purchase bill (refused returns NEVER reduce vendor payables).
 */
export function getAcceptedVendorReturnCreditsForBill(
  purchaseBillId: string,
  vendorReturns: VendorReturn[],
): Decimal {
  let total = new Decimal(0);
  for (const vr of vendorReturns) {
    if (vr.purchaseBillId !== purchaseBillId || vr.status !== 'recorded') continue;
    assertValidVendorReturnDecision(vr.decision);
    if (vr.decision === 'accepted') {
      total = total.plus(vr.agreedCreditAmount);
    }
  }
  return total;
}

/**
 * Summarizes COGS from posted stock dispatches.
 */
export function deriveCogsSummary(
  dispatches: StockDispatch[],
  dateFrom?: string,
  dateTo?: string,
  baseDecimals = 2,
  roundingMode: RoundingMode = 'half_up',
): { dispatchCount: number; totalCogsBase: string } {
  let count = 0;
  let total = new Decimal(0);
  for (const d of dispatches) {
    if (d.status !== 'posted') continue;
    if (dateFrom && d.dispatchDate < dateFrom) continue;
    if (dateTo && d.dispatchDate > dateTo) continue;
    count += 1;
    total = total.plus(d.totalCogsBase);
  }
  return {
    dispatchCount: count,
    totalCogsBase: roundToStorageString(total, baseDecimals, roundingMode),
  };
}
