# Sandbox Testing & Verification Guide

This guide allows an engineer or QA tester to download, install, launch, and verify **OpenBiz Manager** in a completely isolated environment **without Supabase credentials, external paid services, or real business data**.

---

## 1. Prerequisites

- **Node.js**: `>= 22.18.0` (Node 22 LTS recommended)
- **npm**: `>= 10.0.0` (exclusive package manager — `package-lock.json` is committed; `bun.lock` has been removed)
- **Optional (only for Live Supabase mode)**: A Supabase project or local PostgreSQL 15+ instance with migrations `001` through `015` applied.

Verify your toolchain:

```bash
node -v   # v22.x.x
npm -v    # 10.x.x or newer
```

---

## 2. Clean Reproducible Install

```bash
npm ci
cp .env.example .env
```

Leave `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` blank in `.env` when running in Demo / Sandbox mode.

---

## 3. Running the Application Locally (No Supabase Required)

### Development Mode (Vite Middleware + Express 5 on Port 3000)

```bash
npm run dev
```

Open `http://localhost:3000` in Chromium, Chrome, Edge, or Firefox.

### Production Server Smoke Run

```bash
npm run build
NODE_ENV=production node server.ts
```

Verify the health endpoint (returns HTTP `200`, `{ ok: true, service: "openbiz-manager", ... }`):

```bash
curl -s http://localhost:3000/api/health
```

---

## 4. Automated Test & Build Suite

Run the complete local verification pipeline:

```bash
npm run lint      # TypeScript (tsc --noEmit) + ESLint
npm test          # Full Vitest suite (Stages 1–6, Final Upgrade & Sandbox Reliability)
npm run build     # Production Vite bundle & PWA assets
```

Or run all three together:

```bash
npm run check
```

### Headless Browser E2E Smoke Suite (Playwright)

If Chromium has not yet been installed in your environment:

```bash
npx playwright install --with-deps chromium
```

Run the Playwright E2E suite (automatically launches or reuses `http://127.0.0.1:3000`):

```bash
npm run test:e2e
```

---

## 5. Manual Sandbox Walkthrough (Demo Workspace)

1. Open `http://localhost:3000` and click **Enter Demo Workspace**.
2. **Sample Businesses Included**:
   - **Apex Trading & Supply Co. (PKR)**: Includes customers, vendors, products, quotations (`QT-2026-0001`), multi-tax and withholding invoices (`INV-2026-0001` partially paid, `INV-2026-0002` overdue, `INV-2026-0003` issued with 18% GST + 5.5% WHT and settled via completed `PAY-2026-0002`), purchase bill (`BILL-2026-0001`), expenses, and linked project (`PRJ-2001`).
   - **Northstar Advisory LLC (USD)**: Isolated secondary tenant for multi-business switching verification.
3. **Dashboard & Period Filtering**:
   - Verify KPI cards on the Dashboard match actual full-dataset totals (`Revenue (Ex-Tax)`, `Gross Sales`, `Cash Received (Net)`, `Receivables Due`, `Payables Due`, `Operating Expenses`, `Purchases Billed`, `Net Operating Profit`).
   - Switch presets (`All Time`, `This Month`, `Last 30 Days`, `This Year`, `Custom`) and confirm KPIs recalculate accurately.
4. **Navigation, Global Search & Deep Links**:
   - Collapse/expand sidebar groups and open Global Search (`Ctrl/Cmd + K` or header search button).
   - Click a search result (e.g., `INV-2026-0003`, `PAY-2026-0002`, `PRJ-2001`, or a customer/product) to confirm deep-link navigation opens the target module and record.
5. **Multi-Tax, Initial Payments & Rounding Checks (Settings → Tax Rates & Document Creation)**:
   - Verify `inclusive` taxes can only target `line_net` (not `compound` / `preceding_specific`).
   - Verify `preceding_specific` rejects self-references, withholding taxes, circular dependencies, or equal/higher calculation order targets.
   - Create and issue a multi-tax invoice (e.g., standard + compound + withholding), optionally choose **Full payment received** or **Partial payment / Advance received** under **Initial Payment / Payment Received**, and verify the post-issue banner opens **View A4 / Print Invoice** cleanly.
   - Confirm A4 preview zoom toggle (**Fit to Screen** / **100%**), derived **Payment Summary** (`Final Amount Payable`, `Amount Received / Paid`, `Outstanding Balance Due`), concise **Payments Received** table, and server PDF output match client decimal math.
   - Confirm multi-page list CSV exports include all filtered records beyond page 1.
6. **Persistence & Recovery**:
   - Refresh the browser page (`F5`) and verify newly created records persist in IndexedDB (`openbiz_demo_db`).
   - Use **Settings → Audit Log & Backup** to export a verified JSON backup or **Reset Demo Workspace** if needed.

---

## 6. Optional Live Supabase Verification

If testing against a live Supabase PostgreSQL instance:

1. Populate `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env`.
2. Apply migrations `001` through `015` in exact numerical order (`docs/DATABASE_MIGRATIONS.md`).
3. Verify RLS tenant isolation, caller-JWT backup export (`/api/businesses/:businessId/backup-export`), server-side PDF generation (`/api/documents/:type/:id/pdf`), `rpc_get_dashboard_summary`, `rpc_issue_invoice_with_payment`, and `pg_dump`/`pg_restore` using `docs/BACKUP_AND_RECOVERY.md`.
