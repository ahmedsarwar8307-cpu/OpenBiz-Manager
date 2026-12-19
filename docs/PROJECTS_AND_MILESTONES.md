# Projects Module Restoration & Billing Milestones

## 1. Projects Module Restoration

- **Default changed**: `projects.defaultEnabled` in `src/types/openbiz.ts` is now `true`, so newly created Demo businesses enable **Projects** automatically under **Catalog & Operations**.
- **Existing Demo workspaces**: `hydrateStageDefaults` in `src/data/demoStore.ts` performs a safe, non-destructive, idempotent check on load (for both IndexedDB and legacy `localStorage` migration):
  - If a business has **no** `projects` entry in `modules`, it inserts one enabled (`isEnabled: true`) once.
  - If a business already has a `projects` entry (including an explicit user opt-out `isEnabled: false`), it leaves it untouched.
  - Other disabled optional modules (`salespeople`, `employee_rbac`, etc.) are never modified.
- **Live workspaces**: Existing `business_modules` rows in Supabase are untouched. Owners/admins can enable Projects anytime from **Settings → Modules** (respecting its dependency on `sales_invoices`).

## 2. Project Contracts & Optional Billing Milestones

- **Contract fields** on `projects` (backward compatible, defaulted in migration `016_project_contracts_and_billing_milestones.sql`):
  - `contract_value NUMERIC(22,4) >= 0`
  - `contract_date DATE`
  - Strictly separated from invoiced revenue, cash collected, and earned profit.
- **Optional Billing Schedule** (`project_milestones`):
  - Supports `percent` (of `contract_value`) and `fixed` amounts, calculated with `Decimal.js` (Demo) / `NUMERIC` (PostgreSQL) using the project currency's decimal precision and rounding mode.
  - Supports expected invoice date, expected payment date, description, notes, and ordering (`display_order`).
  - Once linked to an **issued** invoice, a milestone's amount type/value cannot be silently changed and the milestone cannot be deleted.
- **Invoice-to-Milestone Allocations** (`project_milestone_invoices`):
  - Keeps `project_invoices` enforcing `UNIQUE (business_id, invoice_id)` (1 invoice → at most 1 project).
  - Allows one milestone to link multiple invoices and one invoice to be split across multiple milestones via explicit `allocated_amount` (in invoice transaction currency).
  - Enforces total allocations across milestones `<= invoice.grand_total` to prevent over-allocation or double-counting.
- **Create Invoice from Milestone**:
  - Reuses the existing `InvoicesView` and `SalesDocumentModal` via `NavigationIntent`.
  - Prepopulates customer and currency, displays a linking context banner, lets the user configure line items, taxes, discounts, templates, and optional initial payment, and links the saved invoice without auto-issuing or auto-paying.
- **Payment Tracking & Derived Statuses**:
  - Derived strictly from `v_invoice_balances` / `getInvoiceBalances` (no disconnected `amount_paid` column).
  - Proportionally allocates net customer payments (net of refunds), credit notes, and outstanding balance when an invoice is split across milestones.
  - Statuses: `planned`, `partially_invoiced`, `invoiced`, `partially_paid`, `paid`, `overdue`.
- **Activity Timeline**:
  - Chronological view sourced exclusively from saved project, milestone, invoice, payment, refund, direct cost, expense, document, and audit records.

## 3. Forward-Only Database Migration

Apply `supabase/migrations/016_project_contracts_and_billing_milestones.sql` in Live Supabase after migrations `001`–`015`. It enforces forced RLS, module write-gating, composite foreign keys, `security_invoker = true` on `v_project_profitability`, and `SECURITY DEFINER SET search_path = ''` RPCs with explicit `REVOKE`/`GRANT`.
