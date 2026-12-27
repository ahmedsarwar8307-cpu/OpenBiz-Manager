# OpenBiz Manager

OpenBiz Manager is a lightweight, open-source, multi-tenant business management web application and installable Progressive Web App (PWA) built with React 19, TypeScript, Vite, Tailwind CSS, Express 5, and Supabase PostgreSQL.

It is engineered for small-to-medium businesses running on modest hardware (including low-spec Windows laptops) with strict tenant isolation, decimal-accurate accounting arithmetic, immutable financial history, and an isolated offline-capable Demo Workspace.

## Implemented Capabilities (Stages 1–6)

1. **Foundation & Multi-Business Configuration (Stage 1)**
   - Installable PWA with Workbox offline app-shell caching and modular navigation shell (`Ctrl/Cmd + K` global search).
   - Strict separation between **Live Mode** (Supabase Auth + PostgreSQL RLS + private Storage) and **Demo Workspace** (IndexedDB `openbiz_demo_db` with atomic one-time migration from legacy `localStorage['openbiz_demo_v1']`, explicit corruption detection/recovery, and isolated sample businesses). No silent fallback between modes.
   - Multi-business switching, configurable currency decimal precision (`PKR`, `USD`, `JPY`, `KWD`, etc.), deterministic rounding (`half_up`, `half_even`, `half_down`), ordered multi-tax rates (`standard`, `compound`, `withholding`, `zero_rated`, `exempt`), numbering counters, and non-destructive module toggles.
   - Master directory for Customers & Vendors (`parties`), Products & Services (non-blocking similarity checks, multiple default tax rates per item, categories, units), Salespeople, saved filters, and CSV export.

2. **Sales Documents, Multi-Tax Breakdown, One-Time Recipients & Branding PDFs (Stage 2 + Final Upgrade)**
   - Quotations (`Draft` → `Issued` / `Accepted` / `Rejected` / `Expired` / `Converted`) and Invoices (`Draft` → `Issued` → `Partially Paid` / `Paid` / `Overdue` / `Void`).
   - Support for `0, 1, 2, 3+` ordered taxes per line item with distinct `Subtotal`, `Taxable Amount`, `Additional Taxes`, `Gross Amount`, `Withholding Deductions`, and `Final Amount Payable`.
   - Support for both saved customers and one-time unregistered recipients with immutable snapshots upon issuance, direct payments/refunds/credit notes on one-time invoices, and optional "Save as Customer".
   - Business branding settings: logo, letterhead, transparent PNG digital/e-stamp, authorized signature, margins, header/footer copy, and independent quotation/invoice placement controls rendered in print previews and server-side `PDFKit` PDF exports.

3. **Payments, Purchase Bills & Expenses (Stage 3 + Daily Expenses Register)**
   - Customer payments, multi-invoice partial allocations, over-allocation prevention, customer refunds, and immutable financial reversal/void workflows.
   - Completely separated Vendor Purchase Bills, vendor payments, vendor refunds, and general expenses with optional receipt attachment references.
   - Spreadsheet-style **Daily Expenses** register inside the Expenses module with keyboard navigation, Excel/TSV paste, running totals, idempotent atomic batch saves, saved date history, CSV export, and printable reports stored directly in the canonical `expenses` ledger.

4. **Projects, Billing Milestones & Business Reports (Stage 4 + Projects Upgrade)**
   - Projects supporting three explicit customer modes: **Saved Customer** (searchable selector), **One-Time Customer** (`recipient_snapshot` with no permanent party created), and **Internal Project**.
   - Direct **Create Invoice** from project details (no billing milestone required) and bidirectional **Link to Project** workflow from Invoices, with searchable/paginated selectors, open/A4 print actions, and audited unlink confirmations.
   - Optional contract values, phased billing milestones (`percent` / `fixed`), invoice-to-milestone split allocations, **Create Invoice** prefill workflow (without auto-issuing or auto-paying), project-specific cost items, estimated vs. actual cost tracking, real-record activity timeline, and project profitability.
   - Financial & operational reporting (Sales Summary, Expense Summary with General vs. Daily Register breakdown, Aging Receivables/Payables, Project Profitability) computed with `decimal.js` and `NUMERIC` precision.

5. **Global Search & Multi-Format Exports (Stage 5)**
   - Cross-entity live search (`Ctrl/Cmd + K`) across parties, products, quotations, invoices, purchase bills, payments, expenses, and projects.
   - Structured RFC-4180 CSV and JSON exports across operational tables and reports with currency-formatted output.

6. **Audit Log UI, Employee RBAC & Backup Runbooks (Stage 6)**
   - Database- and backend-enforced Employee Role-Based Access Control (`role_permissions`, `business_invitations`, PostgreSQL `auth_has_permission(...)` RLS & RPC guards, plus Demo Store enforcement).
   - Immutable Audit Log viewer in Settings (`Audit Log & Backup`) with action, entity, date-range, and text filtering plus CSV/JSON export.
   - Authenticated business backup export endpoint (`GET /api/businesses/:businessId/backup-export`) with SHA-256 checksum verification, local bundle verifier, and `pg_dump`/`pg_restore` disaster-recovery runbooks (`BACKUP_AND_RECOVERY.md`, `scripts/backup_db.sh`, `scripts/restore_verify.sh`).

## Architecture & Low-Spec Compatibility

- **Frontend**: React 19 SPA with Vite 8 and Tailwind CSS v4 (no heavy runtime bundles or browser Chromium processes).
- **Backend API**: Express 5 server (`server.ts`) providing `/api/health`, server-side PDF generation (`PDFKit`), and authenticated caller-JWT backup export.
- **Database**: Portable forward-only PostgreSQL migrations (`001`–`018`, `20261223130829`, production grant baseline `20261223142616`, safe conditional RLS revoke `20261224105322`, `019`/`020`, compatibility bridge `20261226000400`, and RLS/security/performance corrections `20261227000100`–`00400`) using `NUMERIC` / `BIGINT` arithmetic, composite `(business_id, id)` tenant foreign keys, `ENABLE` + `FORCE ROW LEVEL SECURITY`, `SECURITY DEFINER` helpers locked down with `SET search_path = ''`, and `security_invoker = true` reporting views. See `docs/PRODUCTION_READINESS.md` before applying any migration.
- **Toolchain**: **Node.js 22+ and `npm`** are the exclusive package manager and runtime (`npm ci`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`, `NODE_ENV=production npm start`). Legacy `bun.lock` has been removed so dependency installation is reproducible via `package-lock.json`.

## Quick Start

### Demo Mode (No Supabase Required)

```bash
npm ci
cp .env.example .env
npm run dev
```

Open `http://localhost:3000` and click **Enter Demo Workspace** to evaluate all features locally with isolated `PKR` and `USD` sample businesses persisted in IndexedDB (with automatic local fallback recovery if browser IndexedDB is blocked).

### Live Supabase Mode

1. Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (standard app routes authenticate solely with the user's caller JWT—never expose service-role keys).
2. Inspect remote migration history with `npx supabase@latest migration list --remote`. Do **not** run a blind `supabase db push --remote`. Superseded migrations `20261226000100`–`00300` are archived under `supabase/migrations_archive/`; the approved production sequence is `20261226000400` followed by `20261227000100`, `20261227000200`, `20261227000300`, and `20261227000400`. See `docs/DATABASE_MIGRATIONS.md` and `docs/PRODUCTION_READINESS.md`.
3. Start the server (`npm run dev` for development, or `npm run build && NODE_ENV=production npm start` for production).

## Verification Commands

```bash
npm run lint      # TypeScript type-checking (tsc --noEmit) + ESLint (eslint .)
npm test          # Automated Vitest Stage 1–6, Final Upgrade & Sandbox Reliability suites
npm run build     # Production Vite bundle & PWA service worker build
npm run test:e2e  # Headless Playwright Chromium smoke tests (run `npx playwright install chromium` first)
```

## Documentation

- `SANDBOX_TESTING.md` — Isolated local setup, Demo seed verification, Playwright E2E, and production smoke runbook
- `docs/PRODUCTION_READINESS.md` — Actual production DB state, release-safety checklist, and verified vs. unverified checks
- `docs/DATABASE_MIGRATIONS.md` — Migration order, superseded-file guardrails, and schema overview
- `docs/PROJECTS_AND_MILESTONES.md` — Projects restoration, billing milestones, direct invoice creation/linking, 3 customer modes, and large-dataset searchable pickers
- `docs/DAILY_EXPENSES.md` — Daily Expenses Register spreadsheet workflow, TSV paste, idempotent saves, void/audit rules, and reporting integration
- `BACKUP_AND_RECOVERY.md` — Free-tier caveats, manual JSON export verification, `pg_dump`/`pg_restore`, and storage mirroring
- `docs/VERCEL_DEPLOYMENT.md` — separate Vercel project, serverless Express adapter, environment variables, and preview acceptance checks
- `SECURITY.md` — Tenant isolation, RBAC enforcement, immutable ledger rules, and vulnerability reporting
- `CONTRIBUTING.md` — Engineering standards and PR verification checklist
- `LICENSE` — MIT License
