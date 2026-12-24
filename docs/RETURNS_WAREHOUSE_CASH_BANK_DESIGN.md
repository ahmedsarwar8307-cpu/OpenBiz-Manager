# Returns, Warehouse, and Cash & Bank — Functional Design

**Status:** Design baseline for implementation; not a production migration.  
**Business rule owner approved:** Customer settlement, vendor settlement, and physical stock movement must remain independent.

## 1. Non-negotiable accounting rules

1. A customer invoice cancellation, reduction, credit note, or refund must not automatically create or modify a vendor transaction.
2. A customer refund records money returned to the customer. A credit note records a reduction in what the customer owes. They are not interchangeable.
3. A physical return to the warehouse changes stock only. It does not change a vendor bill, vendor payment, or vendor balance.
4. A physical return to a vendor changes stock only until a separate vendor settlement is recorded.
5. If a vendor refuses to accept goods back, the goods can be received into the business warehouse. The vendor account and purchase bill remain untouched.
6. If a vendor accepts goods back, record the physical vendor return and separately record the financial result: vendor credit against an unpaid bill, credit for a future bill, or money actually refunded.
7. Existing issued financial records remain immutable. Corrections use audited credit notes, refunds, reversals, or return documents; no silent edits or deletes.
8. Every transaction is tenant-scoped, permission-checked, auditable, and idempotent where a client retry could otherwise duplicate a financial or stock movement.

## 2. Returns workflow

### Customer cancellation or bill reduction

- Preserve the original issued invoice.
- Issue a credit note for the approved reduction.
- If the customer has already paid, record the actual cash/bank refund against the original customer payment. If the invoice is unpaid, the credit note reduces the amount due without inventing a cash movement.
- If goods physically come back, create a separate customer-return/warehouse receipt movement. Do not infer stock from the credit note.
- Permit full and partial quantities and amounts, with reasons, dates, and references.

### Vendor returns

- Select the original purchase bill and line items being returned.
- Record quantity, cost, reason, and whether the goods physically left the warehouse.
- Record vendor acceptance separately from a proposed return.
- If accepted, create a vendor credit/return settlement that reduces the appropriate payable or creates a reusable vendor credit. If money is actually received, record a separate vendor refund cash receipt.
- If rejected, close the return as rejected/retained; do not alter the vendor bill, vendor payment, or vendor ledger.
- A customer refund must never create a vendor return automatically.

### Warehouse

- Start with a default warehouse; allow more named warehouses without changing the movement model.
- Use an append-only stock movement ledger. On-hand quantity is derived from signed movements, not manually overwritten.
- Movement origins include opening balance/adjustment, purchase receipt, customer return, vendor return, project issue/consumption, and inter-warehouse transfer.
- Only tangible products can be stock-tracked; services cannot have stock movements.
- Require explicit stock-tracking enablement and an opening quantity for each tracked product/warehouse. Do not infer opening stock from old purchase bills because historic receipt/return state is unknown.
- Reject negative stock by default; any future override must be a permissioned, reasoned, audited action.
- Support quantity precision according to the product unit; don't assume every product is an integer quantity.

## 3. Cash & Bank workflow

### Account register

- Cash accounts, bank accounts, and other permitted liquid accounts.
- Account name, type, currency, opening balance/date, active/archived state, and optional masked account reference.
- No full bank account credentials or online banking passwords are stored.

### Ledger

- Append-only account transactions with signed direction, amount, currency, exchange rate/base amount, transaction date, reference, source type/id, created-by, and audit metadata.
- Opening balance is a clearly identified opening entry.
- Deposits, withdrawals, account transfers, and adjustments are separate transaction types.
- A transfer is one atomic operation with paired debit/credit legs and cannot be edited/deleted after posting.
- Reconciliation records statement date/balance and matched/unmatched transactions. Reconciliation must not silently edit source financial transactions.

### Links to existing records

- New customer receipts, customer refunds, vendor payments, vendor refunds, and paid expenses must identify the cash/bank account.
- Linking must create exactly one ledger movement for each source financial event; retries must not double-post.
- A refund is a negative movement from the business account; a vendor refund received is a positive movement.
- Vendor/customer balances and cash/bank balances remain separate calculations.
- Existing historical payments only contain payment-method labels, not a reliable bank/cash account identity. Do not automatically import or assign those records to accounts. New accounts start with an explicit opening balance/go-live date; historical conversion requires a separately reviewed reconciliation/import workflow.
- Account balances are calculated from ledger entries and never directly typed over a computed balance.

## 4. Proposed data model (subject to migration review)

### Inventory and returns
- `warehouses`: business-owned named locations and active state.
- `inventory_movements`: immutable signed quantity movements with product, warehouse, unit, source, date, reason, and actor.
- `customer_returns` / `customer_return_items`: customer return document and item quantities; physical receipt creates linked stock movements; customer credit/refund remains a separate action.
- `purchase_returns` / `purchase_return_items`: vendor return document and item quantities, acceptance state, source bill and line references.
- `vendor_credit_notes` / `vendor_credit_allocations` (or equivalent): explicit vendor credit and allocations to purchase bills; cash actually received remains a vendor payment refund.
- Add an explicit stock-tracking flag to products; do not add a mutable on-hand quantity field as the source of truth.

### Cash & Bank
- `financial_accounts`: business-owned account register and currency.
- `cash_bank_transactions`: immutable ledger entries, including opening balance, receipts, payments, refunds, transfers, and adjustments.
- `cash_bank_reconciliations` / `cash_bank_reconciliation_items`: statement reconciliation and matching.
- Nullable account linkage on existing payment/refund/vendor-payment/vendor-refund/expense records where appropriate, plus audited RPCs that atomically write source and ledger rows.
- Unique source-event constraints prevent duplicate postings; paired transfer legs share one transfer identifier.

## 5. Migration and rollout rules

- Build and test the schema against an isolated local Supabase/PostgreSQL database first.
- Add forward-only migrations. Never rewrite migrations already applied in production.
- Preserve all existing records and existing payment/refund semantics.
- Do not auto-create opening inventory or cash balances from ambiguous historical records.
- Include every new business-owned table in backup export, validation, restore tests, tenant RLS, audit logging, and module permissions.
- Add new modules to the existing module registry and RBAC permission catalogue. The UI must hide unavailable modules, while database RPCs independently enforce module and permission checks.
- Test Demo and Live implementations separately; Demo data must remain isolated from Supabase.
- Apply production migrations only after a verified full backup and successful isolated migration/recovery tests.

## 6. Required acceptance tests

1. Customer receives full refund: customer balance/payment ledger changes; vendor balance and stock do not change unless separately recorded.
2. Customer receives partial credit/refund: invoice balance and cash refund match the independently calculated amounts.
3. Vendor accepts a full/partial return: stock decreases and vendor credit/payable changes only through the vendor return settlement.
4. Vendor rejects return: goods received into warehouse if retained; vendor bill/payment/balance remain byte-for-byte unchanged.
5. Vendor returns cash after prior payment: vendor payment refund and Cash & Bank receipt are recorded once; vendor advance/credit calculation is correct.
6. Customer returns physical goods: warehouse stock increases only when goods are actually received.
7. Duplicate submissions/retries do not create duplicate return, stock, or account entries.
8. Cross-business IDs, unauthorized roles, disabled modules, invalid quantities, over-returns, over-refunds, and negative stock are rejected.
9. Transfer between accounts creates equal-and-opposite entries atomically; account totals remain conserved.
10. Reconciliation differences are visible and never mutate the source ledger.
11. Backup/restore includes all new tables and stock/account ledgers with referential integrity.
12. Historical transactions remain unchanged and are excluded from new cash/bank balances unless explicitly reconciled.

## 7. Deliberately deferred

- Automatic stock deductions at invoice issue until the business confirms when goods are considered dispatched (invoice issue, delivery, or project handover).
- Automatic vendor settlement from customer cancellations.
- Direct bank API integration, online payments, payroll, barcode hardware, and multi-branch stock valuation.
