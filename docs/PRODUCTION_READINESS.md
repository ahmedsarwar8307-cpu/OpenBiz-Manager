# OpenBiz Manager — Production Readiness & Six-Phase Completion Guide

## 1. Preserved Original Baseline & GitHub Cleanup

- **Original pre-Phase-1 `main` commit preserved**: `0dbd7bb554595ac1ced9f0089ca5b6827067de47` (Stages 1–6, PRs #1–#5 merged, Electron Windows desktop shell, migrations `001`–`018` + `20261223130829_fix_invoice_cancellation_trim.sql`, and Cloud Run ESM import fix `src/lib/backup.ts` -> `./rbac.ts`).
- **Discrepancy previously observed on GitHub**: `default_branch` on `ahmedsarwar8307-cpu/OpenBiz-Manager` was set to `aistudio/workspace-sync` (`688db57a29b2e5a6647d534b9db6227173e0b621`), and unmerged PRs #6–#9 contained incomplete/discarded Phase 1 work (`019`/`020`/`021`).
- **No direct Git/GitHub write access exists inside this sandbox**, so apply the following manual cleanup steps once you push this workspace to `main`:
  1. On GitHub → **Settings → General → Default branch**, switch the default branch back to `main`.
  2. Close unmerged superseded PRs without merging them:
     - PR #6 (`workstreams/live-audit-returns-cashbank-web`)
     - PR #7 (`fix/runtime-validation-returns-cashbank`)
     - PR #8 (`implementation/returns-warehouse-cashbank-reconciliation`)
     - PR #9 (`phase1-business-workflows`)
  3. Optionally delete the obsolete branches (`aistudio/workspace-sync`, `aistudio/phase1-completion`, and PR #6–#9 branches) only after confirming you no longer need their history. **Never force-push `main`.**

---

## 2. Six-Phase Implementation Summary

| Phase | Scope | Key Files |
|---|---|---|
| **Phase 1** | Forward-only restoration of `rpc_cancel_invoice` payment/credit-note/adjustment guard, `pg_catalog.btrim` fix in `rpc_create_business`, and `customer_order_adjustments` | `supabase/migrations/20261226000100_*.sql`, `src/data/demoStore.ts`, `src/data/repository.ts` |
| **Phase 2** | Warehouses, immutable weighted-average inventory movements, explicit stock dispatches & COGS (**invoices never auto-deduct stock**), strictly separated vendor returns (`accepted` reduces payable, zero stock added; `refused` leaves payable unchanged, receives stock into warehouse) | `supabase/migrations/20261226000200_*.sql`, `src/lib/phase1Math.ts`, `src/lib/salesMath.ts`, `src/views/ReturnsWarehouseView.tsx`, `src/views/ReportsView.tsx` |
| **Phase 3** | Integrated Cash & Bank accounts, immutable source-linked movements (reads **`expenses.total_amount`**), same-currency paired transfers, void synchronization (blocks manual void while linked source transaction is active), bank statement reconciliation | `supabase/migrations/20261226000300_*.sql`, `src/components/CashAccountSelect.tsx`, `src/views/CashBankView.tsx`, `PaymentsView.tsx`, `PurchasesView.tsx`, `ExpensesView.tsx` |
| **Phase 4** | Demo IndexedDB parity (`returns_warehouse` and `cash_bank` enabled in Demo; `defaultEnabled: false` in Live), 8 extended Demo backup/restore datasets, navigation wiring, Reports Inventory Valuation & COGS KPIs, Electron logging newline fix | `src/types/openbiz.ts`, `src/lib/backup.ts`, `src/components/AppShell.tsx`, `src/App.tsx`, `desktop/main.cjs` |
| **Phase 5** | RBAC permissions (`inventory.write`, `cash_bank.write`) across all 6 roles, static SQL security verification (forced RLS, `SET search_path = ''`, explicit `REVOKE`/`GRANT`, zero `FLOAT`/`REAL`), updated documentation | `src/lib/rbac.ts`, `docs/DATABASE_MIGRATIONS.md`, `BACKUP_AND_RECOVERY.md`, `docs/PRODUCTION_READINESS.md` |
| **Phase 6** | Comprehensive Vitest acceptance suite, Playwright E2E workflows, `npm run check`, production `server.ts` probe, `npm audit`, `compile_applet`, `lint_applet` | `tests/phase1_production_readiness.test.ts`, `tests/e2e/phase1_workflows.e2e.ts` |

---

## 3. Weighted-Average Costing & Return Accounting Rules

1. **Per-warehouse, per-product weighted-average cost (`unit_cost`)** computed immutably across chronological active `inventory_movements`:
   - Stock-in (`opening_stock`, `purchase_receipt`, `transfer_in`, `adjustment_in`, `vendor_return_refused_receipt`): `new_avg = (prev_qty * prev_avg + in_qty * in_unit_cost) / (prev_qty + in_qty)`.
   - Stock-out (`dispatch`, `transfer_out`, `adjustment_out`): valued at current `prev_avg` (or explicit cost when reversed); rejects any movement that would drive warehouse stock negative.
   - Reversals insert compensating immutable rows rather than deleting or mutating history.
2. **Invoices never auto-deduct inventory.** Revenue and COGS remain cleanly separated: COGS is recognized only on explicit `stock_dispatches` (and reversed via `rpc_reverse_stock_dispatch`).
3. **Vendor returns are strictly separated**:
   - `accepted`: reduces vendor bill balance payable in `v_purchase_bill_balances` and `derivePurchaseBillBalance()`; **must not** reference a warehouse or create stock.
   - `refused`: leaves vendor payable unchanged; **must** receive returned goods into a warehouse (stock-in movement linked via `inventory_movement_id`).

---

## 4. External Infrastructure Release Checklist (Manual — Outside Sandbox)

These items cannot be executed from the AI Studio sandbox and must be run in your own environments:

1. **Supabase Staging Dry-Run First**:
   - Run `npx supabase@latest migration list --remote` and verify `001`–`018` and `20261223130829` are present.
   - Run `npx supabase@latest db push --dry-run --remote`, inspect that only `20261226000100`, `20261226000200`, and `20261226000300` are queued.
   - Push to staging, verify all 10 new tables have `rowsecurity = true` and `relforcerowsecurity = true`, and test `rpc_cancel_invoice`, `rpc_create_business`, `rpc_record_vendor_return`, `rpc_create_stock_dispatch`, `rpc_sync_source_cash_movement`, and `rpc_transfer_cash_bank` against real PostgreSQL.
2. **Supabase Production Rollout**:
   - Take a fresh `pg_dump` backup (`./scripts/backup_db.sh`) and Storage mirror (`node scripts/backup_storage.mjs --mode=backup`) before pushing.
   - Apply the three timestamped migrations via `npx supabase@latest db push --remote`.
   - Enable `returns_warehouse` and `cash_bank` modules per business inside **Settings → Modules** only when ready (both stay `defaultEnabled: false` for Live tenants by default).
3. **Vercel / Cloud Run Deployment**:
   - Confirm `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `APP_URL`, and `NODE_ENV=production` are configured without exposing any service-role key.
   - Verify `GET /api/health` returns `200 OK` and test Live login, PDF download, and business backup export.
4. **Windows Electron Desktop App**:
   - Run `npm run desktop:dist` via GitHub Actions workflow `.github/workflows/windows-desktop.yml` (or locally on Windows) and verify clean startup, setup screen, and log rotation (`desktop/main.cjs` newline escape fix included).
5. **Disaster Recovery Drill**:
   - Execute `scripts/restore_verify.sh` on an isolated staging PostgreSQL database at least once before production cutover.
