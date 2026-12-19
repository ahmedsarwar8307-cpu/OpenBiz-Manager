# Projects Module Restoration & Billing Milestones

## 1. Projects Module Restoration

- **Default changed**: `projects.defaultEnabled` in `src/types/openbiz.ts` is now `true`, so newly created Demo businesses enable **Projects** automatically under **Catalog & Operations**.
- **Existing Demo workspaces**: `hydrateStageDefaults` in `src/data/demoStore.ts` performs a safe, non-destructive, idempotent check on load (for both IndexedDB and legacy `localStorage` migration), and `loadOrMigrateDemoState` in `src/data/demoIdb.ts` writes any compatibility upgrade back to `openbiz_demo_db` (`state` / `current`):
  - If a business has **no** `projects` entry in `modules`, it inserts one enabled (`isEnabled: true`) once.
  - If a business has an untouched old-default `projects` entry (`isEnabled: false`, `enabledAt: null`, `disabledAt: null`, and no `toggle_module` audit record), it upgrades it to `isEnabled: true` with `enabledAt` set to the business creation timestamp.
  - If a business explicitly disabled Projects (`disabledAt` non-null, `enabledAt` non-null, or a `toggle_module` audit record exists), it leaves that choice untouched.
  - Other disabled optional modules (`salespeople`, `employee_rbac`, etc.) are never modified.
- **Live workspaces**: Existing `business_modules` rows in Supabase are untouched. Owners/admins can enable Projects anytime from **Settings → Modules** (respecting its dependency on `sales_invoices`).

## 2. Three Project Customer Modes & One-Time Snapshots

Projects support three mutually exclusive customer modes in both Demo and Live repositories:

1. **Saved Customer** — Searchable, paginated selection from existing customer records, defaulting explicitly to `"Choose customer..."` (never auto-selecting the first customer).
2. **One-Time Customer** — Captures `OneTimeRecipientSnapshot` (`displayName` required, optional `legalName`, `phone`, `email`, `billingAddress`, `taxId`) using the same validation rules as `SalesDocumentModal`. Persisted independently on `projects.recipient_snapshot` with no permanent `parties` record created.
3. **Internal Project** — No external customer (`party_id IS NULL` and `recipient_snapshot IS NULL`).

Editing a project's customer mode or one-time contact details **never** modifies snapshots stored on already-issued invoices.

## 3. Project Contracts & Optional Billing Milestones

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
  - Prepopulates recipient based on the project's customer mode:
    - **Saved Customer**: preselects that customer (including paginated lookup beyond the initial page).
    - **One-Time Customer**: switches automatically to `one_time` mode and prepopulates all 6 contact fields.
    - **Internal Project**: leaves recipient unselected so the user chooses explicitly (never auto-selects the first customer).
  - Preserves project, milestone, and currency context, displays a linking context banner, keeps all taxes, discounts, templates, and optional initial payment controls, and links the saved invoice without auto-issuing, auto-paying, or silently creating a permanent customer.
- **Payment Tracking & Derived Statuses**:
  - Derived strictly from `v_invoice_balances` / `getInvoiceBalances` (no disconnected `amount_paid` column).
  - Proportionally allocates net customer payments (net of refunds), credit notes, and outstanding balance when an invoice is split across milestones.
  - Statuses: `planned`, `partially_invoiced`, `invoiced`, `partially_paid`, `paid`, `overdue`.
- **Activity Timeline**:
  - Chronological view sourced exclusively from saved project, milestone, invoice, payment, refund, direct cost, expense, document, and audit records.

## 4. Large-Dataset Searchable Selectors

To avoid fixed client-side `pageSize: 300` cutoffs, `ProjectsView` and `ProjectBillingScheduleTab` use the debounced, server-side searchable and paginated `SearchableRecordPicker` component for:

- Project list customer filter (`repo.queryParties`)
- Project Create/Edit **Saved Customer** selector (`repo.queryParties`)
- Record Project Cost **Vendor** (`repo.queryParties`) and **Purchase Bill** (`repo.queryPurchaseBills`) selectors
- Billing Schedule **Link Invoice** modal (`repo.queryInvoices` with `repo.getInvoice` fallback lookup)

## 5. Forward-Only Database Migrations

Apply these forward-only migrations in Live Supabase after migrations `001`–`015`:

1. `supabase/migrations/016_project_contracts_and_billing_milestones.sql` — Adds `contract_value`, `contract_date`, `project_milestones`, `project_milestone_invoices`, updated `v_project_profitability` (`security_invoker = true`), and 7 `SECURITY DEFINER SET search_path = ''` RPCs with forced RLS and module write-gating.
2. `supabase/migrations/017_project_one_time_recipient_snapshot.sql` — Adds `projects.recipient_snapshot JSONB`, mutual-exclusion check constraint `chk_projects_recipient_mode`, trigram search index `idx_projects_recipient_display_name_trgm`, 16-argument `rpc_create_project`, and atomic `rpc_update_project` (preserving issued invoice snapshots).

## 6. Direct Project Invoice Creation & Bidirectional Linking

- **Create Invoice from Project Details** (works even with **0 billing milestones**):
  - Available in both the selected project details header and the **Linked Invoices** tab.
  - Opens `SalesDocumentModal` prefilled with `projectCode` in `notes` (`Project Reference: PRJ-XXXX`), project currency, and the project's customer mode (`saved` customer, `one_time` recipient snapshot, or unselected for **Internal Project**).
  - Never auto-issues an invoice and never auto-records a payment. Saving a draft or issued invoice links it directly via `repo.linkProjectInvoice`.
- **Linked Invoices Tab Actions**:
  - Displays invoice #, date, recipient, status, subtotal ex-tax, gross total, paid, and due balance.
  - Provides **Open** (opens the invoice in `InvoicesView`), **View A4** (`DocumentPrintPreviewModal`), and **Unlink** (requires explicit confirmation dialog; audited; leaves invoice record intact).
- **Link to Project from Invoices Module**:
  - Unlinked non-cancelled invoices display a **Link Project** button opening a modal with a searchable/paginated `SearchableRecordPicker` (`repo.queryProjects`), displaying the selected project's code, name, customer, status, and currency **before** confirmation.
  - Linked invoices display a clickable project badge (`PRJ-XXXX`) to jump straight to the project, plus an audited **Unlink** confirmation action.
  - Linking/unlinking **never** modifies invoice totals, taxes, discounts, numbering, dates, snapshots, payments, or outstanding balances.
