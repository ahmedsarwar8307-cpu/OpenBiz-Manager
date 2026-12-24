import Decimal from 'decimal.js';

/**
 * Pure financial rules shared by Demo and Live repositories.
 *
 * Important: these calculations deliberately do not write to invoices, vendor
 * balances, inventory, or cash accounts. Persistence must happen through one
 * audited repository/RPC transaction after the user confirms the operation.
 */

export interface CustomerOrderAdjustmentInput {
  originalInvoiceTotal: string;
  revisedInvoiceTotal: string;
  customerPaymentsReceived: string;
  previousCustomerRefunds?: string;
}

export interface CustomerOrderAdjustment {
  customerCreditAmount: string;
  netCustomerPayments: string;
  cashRefundDue: string;
  remainingCustomerReceivable: string;
}

export type VendorReturnDecision = 'accepted' | 'refused';

export interface VendorReturnDispositionInput {
  decision: VendorReturnDecision;
  returnedQuantity: string;
  agreedVendorCredit: string;
}

export interface VendorReturnDisposition {
  vendorCreditAmount: string;
  warehouseReceiptQuantity: string;
  vendorLedgerChanges: boolean;
}

export type CashMovementType =
  | 'opening'
  | 'customer_receipt'
  | 'customer_refund'
  | 'vendor_payment'
  | 'vendor_refund'
  | 'expense'
  | 'deposit'
  | 'withdrawal'
  | 'transfer_in'
  | 'transfer_out'
  | 'adjustment';

export interface CashAccountMovement {
  id: string;
  accountId: string;
  currency: string;
  type: CashMovementType;
  amount: string;
  status?: 'posted' | 'voided';
  transferId?: string | null;
}

export interface CashAccountBalanceInput {
  accountId: string;
  currency: string;
  openingBalance: string;
  movements: CashAccountMovement[];
}

export interface CashTransferInput {
  transferId: string;
  fromAccountId: string;
  toAccountId: string;
  currency: string;
  amount: string;
}

const ZERO = new Decimal(0);

function money(value: string, label: string): Decimal {
  let parsed: Decimal;
  try {
    parsed = new Decimal(value);
  } catch {
    throw new Error(`${label} must be a valid decimal amount.`);
  }
  if (!parsed.isFinite() || parsed.isNegative()) {
    throw new Error(`${label} cannot be negative or non-finite.`);
  }
  return parsed;
}

function fixed(value: Decimal): string {
  return value.toFixed(2);
}

/**
 * Calculates the customer-side result of an invoice reduction/cancellation.
 * It never changes vendor payables or stock. A credit note is the reduction
 * in the agreed invoice; cash refund is only the excess net cash already paid.
 */
export function calculateCustomerOrderAdjustment(
  input: CustomerOrderAdjustmentInput,
): CustomerOrderAdjustment {
  const original = money(input.originalInvoiceTotal, 'Original invoice total');
  const revised = money(input.revisedInvoiceTotal, 'Revised invoice total');
  const received = money(input.customerPaymentsReceived, 'Customer payments received');
  const priorRefunds = money(input.previousCustomerRefunds ?? '0', 'Previous customer refunds');

  if (revised.greaterThan(original)) {
    throw new Error('Revised invoice total cannot exceed the original invoice total for a reduction.');
  }
  if (priorRefunds.greaterThan(received)) {
    throw new Error('Previous customer refunds cannot exceed payments received.');
  }

  const netPaid = received.minus(priorRefunds);
  const credit = original.minus(revised);
  return {
    customerCreditAmount: fixed(credit),
    netCustomerPayments: fixed(netPaid),
    cashRefundDue: fixed(Decimal.max(netPaid.minus(revised), ZERO)),
    remainingCustomerReceivable: fixed(Decimal.max(revised.minus(netPaid), ZERO)),
  };
}

/**
 * Resolves physical disposition independently from the customer's refund.
 * A vendor refusal sends the goods to warehouse and MUST leave the vendor
 * ledger unchanged. A vendor credit is recognized only when accepted.
 */
export function resolveVendorReturnDisposition(
  input: VendorReturnDispositionInput,
): VendorReturnDisposition {
  if (input.decision !== 'accepted' && input.decision !== 'refused') {
    throw new Error('Vendor return decision must be accepted or refused.');
  }
  const quantity = money(input.returnedQuantity, 'Returned quantity');
  const agreedCredit = money(input.agreedVendorCredit, 'Agreed vendor credit');
  if (quantity.isZero()) throw new Error('Returned quantity must be greater than zero.');

  if (input.decision === 'refused') {
    return {
      vendorCreditAmount: '0.00',
      warehouseReceiptQuantity: quantity.toString(),
      vendorLedgerChanges: false,
    };
  }

  return {
    vendorCreditAmount: fixed(agreedCredit),
    warehouseReceiptQuantity: '0',
    vendorLedgerChanges: agreedCredit.greaterThan(0),
  };
}

const SIGN: Record<CashMovementType, 1 | -1> = {
  opening: 1,
  customer_receipt: 1,
  customer_refund: -1,
  vendor_payment: -1,
  vendor_refund: 1,
  expense: -1,
  deposit: 1,
  withdrawal: -1,
  transfer_in: 1,
  transfer_out: -1,
  adjustment: 1,
};

/** Calculates a single account's posted balance without double-counting party ledgers. */
export function calculateCashAccountBalance(input: CashAccountBalanceInput): string {
  const opening = money(input.openingBalance, 'Opening balance');
  const ids = new Set<string>();
  let balance = opening;

  for (const movement of input.movements) {
    if (!movement.id || ids.has(movement.id)) {
      throw new Error('Cash movements must have unique, non-empty IDs.');
    }
    ids.add(movement.id);
    if (movement.accountId !== input.accountId) {
      throw new Error('Cash movement belongs to a different account.');
    }
    if (movement.currency !== input.currency) {
      throw new Error('Cash movement currency does not match the account currency.');
    }
    if (!Object.prototype.hasOwnProperty.call(SIGN, movement.type)) {
      throw new Error('Cash movement type is invalid.');
    }
    if (movement.status !== undefined && movement.status !== 'posted' && movement.status !== 'voided') {
      throw new Error('Cash movement status must be posted or voided.');
    }
    const amount = money(movement.amount, 'Cash movement amount');
    if (amount.isZero()) throw new Error('Cash movement amount must be greater than zero.');
    if (movement.status === 'voided') continue;
    balance = balance.plus(amount.times(SIGN[movement.type]));
  }
  return fixed(balance);
}

/** Creates the balanced pair for a same-currency transfer between two accounts. */
export function createCashTransferMovements(input: CashTransferInput): [CashAccountMovement, CashAccountMovement] {
  const amount = money(input.amount, 'Transfer amount');
  if (amount.isZero()) throw new Error('Transfer amount must be greater than zero.');
  if (!input.transferId || !input.fromAccountId || !input.toAccountId) {
    throw new Error('Transfer ID and both account IDs are required.');
  }
  if (input.fromAccountId === input.toAccountId) {
    throw new Error('A transfer must use two different accounts.');
  }
  if (!input.currency.trim()) throw new Error('Transfer currency is required.');

  const common = { currency: input.currency, transferId: input.transferId, amount: fixed(amount) };
  return [
    { ...common, id: `${input.transferId}:out`, accountId: input.fromAccountId, type: 'transfer_out' },
    { ...common, id: `${input.transferId}:in`, accountId: input.toAccountId, type: 'transfer_in' },
  ];
}

export interface PendingIdempotencyKey {
  fingerprint: string;
  key: string;
}

/**
 * Reuses a key when a caller retries the exact same payload after an
 * ambiguous network failure. A changed payload receives a fresh key.
 */
export function resolveIdempotencyKey(
  payload: unknown,
  pending: PendingIdempotencyKey | null,
  createKey: () => string,
): PendingIdempotencyKey {
  const fingerprint = JSON.stringify(payload);
  if (fingerprint === undefined) throw new Error('An idempotency key requires a serializable request payload.');
  if (pending?.fingerprint === fingerprint) return pending;
  const key = createKey();
  if (!key.trim()) throw new Error('An idempotency key generator returned an empty key.');
  return { fingerprint, key };
}
