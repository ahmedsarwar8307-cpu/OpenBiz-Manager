# OpenBiz Manager — Production Readiness & Release-Safety Status

> **Release Verdict: NOT Ready for Production Deployment Yet**
> Automated TypeScript, ESLint, Vite build, shell-syntax, Vitest, Playwright, PostgreSQL 17 migration/RLS, database restore, and private Storage restore checks pass, and the compatibility migration `20261226000400_prod_019_020_compatibility_and_remediation.sql` is prepared. **Local PostgreSQL 17 migration/RLS tests (25/25) and disposable `pg_dump`/`pg_restore` plus private Storage backup/restore rehearsals now pass in GitHub Actions.** A production-shaped staging clone, real Live Auth-user recovery mapping, and Owner/Admin Live backup-export verification remain outstanding. Do not apply migrations to production or deploy to production until every item in Section 6 is completed.

---

## 1. Actual Production Database State (Source of Truth)

| Item | Status on Production Database | Notes |
|---|---|---|
| Baseline migrations `001`–`018` + `20261223130829_fix_invoice_cancellation_trim.sql` | **Applied** (pre-remediation baseline commit `0dbd7bb554595ac1ced9f0089ca5b6827067de47`) | `20261223130829` accidentally dropped payment/credit-note guards from `rpc_cancel_invoice`; restored forward-only in `20261226000400`. |
| `019_cash_bank_ledger.sql` | **Already applied** | Owns `cash_bank_accounts`, `cash_bank_movements`, `cash_bank_source_links`, `cash_bank_reconciliations`, `cash_bank_reconciliation_items`. |
| `020_returns_warehouse_cash_bank_integration.sql` | **Already applied** | Owns `warehouses`, `inventory_movements`, `customer_order_adjustments`, `vendor_return_cases`, and 15-column `v_purchase_bill_balances`. |
| `20261224105322_revoke_public_rls_auto_enable` | **Already applied; safe conditional source tracked** | The executable source no-ops on a fresh install before `rls_auto_enable()` exists; the original non-conditional source remains archived. Migration `20261227000100` creates/verifies the event trigger and applies the revoke. |
| `20261223142616_grant_authenticated_table_access` | **Already applied; source reconstructed** | Reconstructed from the verified production privilege snapshot: CRUD on 53 core tables, currencies read-only, no default grants for future tables. |
| `20261224144252` / `20261224144300` (019/020) | **Already applied; canonical sources restored** | Timestamped migration files now exist in the executable migration directory. |
| `021_fix_expense_cash_bank_source_link.sql` | **Not recorded in production history (read-only check 2026-12-27)** | The compatibility migration `20261226000400` includes the `expenses.total_amount` source-link correction; no separate 021 migration is required. |
| `20261226000400_prod_019_020_compatibility_and_remediation.sql` | **Intended next forward-only migration (NOT yet applied)** | Bridges `019`/`020` to the current application without parallel tables or destructive DDL. |
| `20261227000100_restore_rls_auto_enable_event_trigger.sql` | **Intended follow-up migration (NOT yet applied)** | Recreates/verifies the existing `ensure_rls` event trigger and revokes API-role execution; safe for both fresh installs and production. |
| `20261227000200_fix_businesses_select_policy.sql` | **Intended security correction (NOT yet applied)** | Removes the creator fallback entirely; active membership is now the sole authority for reading a business row. Tests cover active, suspended, and non-member creators. |
| `20261227000300_restore_tenant_storage_policies.sql` | **Intended recovery hardening (NOT yet applied)** | Reasserts RPC-only writes on all 11 extended ledger/inventory tables and recreates the four tenant-isolated Storage object policies after a public-schema restore. |
| `20261227000400_optimize_rls_auth_initplans.sql` | **Intended performance correction (NOT yet applied)** | Wraps auth.uid/auth.jwt calls in statement-level subqueries for the remaining RLS policies flagged by the performance advisor. |
| `20261226000100_phase1_restore_guards_and_customer_adjustments.sql` | **DO NOT APPLY to this production database** | Superseded historical file with incompatible schema assumptions. |
| `20261226000200_phase2_warehouses_inventory_and_vendor_returns.sql` | **DO NOT APPLY to this production database** | Superseded historical file with parallel non-canonical vendor-return table / incompatible columns. |
| `20261226000300_phase3_cash_bank_and_reconciliation.sql` | **DO NOT APPLY to this production database** | Superseded historical file creating parallel reconciliation tables. |

> **CRITICAL SUPABASE CLI SAFETY WARNING**
> Do **not** run a blind `npx supabase@latest db push --remote` against this production database (or a staging clone of it). The superseded `20261226000100`–`20261226000300` files are archived under `supabase/migrations_archive/` and must stay out of `supabase/migrations/`. They **must NOT be applied** to any database. The intended forward-only release sequence is `20261226000400` followed by `20261227000100` and `20261227000200` and `20261227000300` and `20261227000400`.

---

## 2. Implemented Remediation Summary

| Area | Scope | Key Files |
|---|---|---|
| **Compatibility Migration** | Forward-only bridge for `019`/`020` + the already-applied production hotfix state: adds `customer_order_adjustments.credit_note_id` (composite FK), restores `rpc_cancel_invoice` guards (payments, credit notes, posted adjustments), fixes `rpc_create_business` (`pg_catalog.btrim`, keeps `007` template seeding), appends `adjustment_applied` as col 16 of `v_invoice_balances`, preserves 15-column `v_purchase_bill_balances` with `security_invoker = true`, reconciles `rpc_link_cash_bank_source` (`expenses.total_amount`), adds `stock_dispatches`, `stock_dispatch_items`, `v_cash_bank_account_balances`, `v_warehouse_stock_balances`, `v_sales_cogs_summary`, `rpc_create_stock_dispatch` (`public.next_document_number`), `rpc_void_stock_dispatch`. | `supabase/migrations/20261226000400_prod_019_020_compatibility_and_remediation.sql` |
| **Customer Adjustment Accounting** | Standalone recorded adjustments (`credit_note_id IS NULL`) reduce derived `balanceDue` via `adjustmentApplied` in Demo and `adjustment_applied` in SQL `v_invoice_balances` without double-counting credit-note-backed adjustments or inflating `creditApplied`. | `src/types/openbiz.ts`, `src/lib/salesMath.ts`, `src/data/demoStore.ts`, `src/data/repository.ts` |
| **Live Repository Alignment** | All Live methods aligned to canonical `019`/`020`/`20261226000400` tables and RPCs (`rpc_link_cash_bank_source` with `'customer_refund'`, `vendor_return_cases`, `cash_bank_reconciliations`, `cash_bank_reconciliation_items`, `inventory_movements` `quantity`/`unit_cost`, `purchase_bill_items` product lookup). | `src/data/repository.ts` |
| **63/64-Table Backup Coverage** | Live JSON export (`server.ts` passes `{ includeExtendedTables: true }`) exports all **63 business-owned tables** (52 core `001`–`018` + 11 extended `019`/`020`/`20261226000400` tables, including composite-key `cash_bank_reconciliation_items`). `scripts/restore_verify.sh` checks all **64 public tables** (`businesses` + 63 business-owned tables), `rowsecurity`, `relforcerowsecurity`, counts, and orphan FKs. | `src/lib/backup.ts`, `server/backupExport.ts`, `server.ts`, `scripts/restore_verify.sh`, `BACKUP_AND_RECOVERY.md` |
| **Demo Parity & Modules** | `returns_warehouse`, `cash_bank`, and `salespeople` remain `defaultEnabled: false` for Live tenants; Demo workspace retains full local IndexedDB parity. | `src/types/openbiz.ts`, `src/data/demoStore.ts`, `src/views/ReturnsWarehouseView.tsx`, `src/views/CashBankView.tsx` |

### Accounting & Return Rules Enforced
1. **Per-warehouse weighted-average cost (`unit_cost`)** computed chronologically across active immutable `inventory_movements`; negative warehouse stock is rejected.
2. **Invoices never auto-deduct stock.** COGS is recognized only on explicit `stock_dispatches` (and reversed via compensating movements/void RPCs).
3. **Vendor returns are strictly separated**: `accepted` reduces payable in `v_purchase_bill_balances` with zero stock added; `refused` leaves payable unchanged and receives stock into a warehouse.
4. **Known minor Live `019`/`020` API limitations** (non-blocking for staging, worth tracking): list mappers for `customer_order_adjustments` and `vendor_return_cases` default display currency fields to `'USD'`/`'1'` because `020` child rows do not store currency columns directly (parent invoice/bill currency is still read on create); `019`/`020` expose `rpc_create_*` without update RPCs for warehouses/cash-bank accounts, and `rpc_match_cash_bank_reconciliation` without an unmatch RPC when `movementId === null`.

---

## 3. Verified Automated Tests (Executed in Repository)

These checks run locally without connecting to Supabase or PostgreSQL:

- `npm test` (`vitest run`): all **17 test files** (unit, accounting, static SQL, backup/export, desktop config, and release-safety documentation guards — including `tests/production_compatibility_remediation.test.ts`).
- `npm run lint` (`tsc --noEmit && eslint .`): strict TypeScript type-checking and ESLint across the codebase.
- `npm run build` (`vite build`): production Vite bundle and PWA build.
- `bash -n scripts/restore_verify.sh`: shell syntax validation only (does not execute `psql`/`pg_restore`).

---

## 4. Tests NOT Yet Executed Against Real PostgreSQL

## 4. Runtime Database Verification — Completed Locally; Live Staging Still Required

**Verified in GitHub Actions on a disposable local Supabase/PostgreSQL 17 stack (2026-12-27):**

- Applied the complete canonical migration chain from an empty database, including the safe conditional 20261224105322 source and production compatibility migration 20261226000400.
- Passed all 25 PostgreSQL/RLS acceptance tests, including security-invoker view contracts, tenant isolation, active-membership business access, RPC-only extended-table writes, event-trigger presence, and optimized auth-initplan policy checks.
- Executed the public-schema pg_dump/pg_restore rehearsal, including checksum verification and post-restore RLS/FORCE-RLS, table-count, event-trigger, ACL, and orphan-FK checks.
- Executed private Storage backup, deletion, restore, and object verification across the three configured private buckets.
- Passed TypeScript, ESLint, Vitest, production build, Vercel local API routing, and Linux Playwright E2E tests.

**Still outstanding against a production-shaped staging copy:**

- Validate the exact production catalog and migration history after restoring a fresh production snapshot.
- Exercise all customer refund/adjustment, vendor return/refusal, warehouse/COGS, Cash & Bank transfer/reconciliation RPC scenarios against staging PostgreSQL.
- Verify RLS and RBAC across Owner, Admin, Manager, Accountant, Salesperson, and Viewer using real authenticated users.
- Run Live Playwright flows against staging Supabase and verify the Owner/Admin JWT backup-export endpoint returns all 63 business-owned tables.
- Verify Auth recovery separately; public-schema pg_dump does not include auth.users, auth.identities, MFA factors, or active sessions.

---

## 5. Backup & Restore Checks Still Outstanding

The disposable local PostgreSQL 17 database restore and private Storage backup/delete/restore drills **have passed**. The remaining recovery checks require the actual Supabase project or a production-shaped staging copy:

- Take and verify a fresh production database dump and private Storage mirror before any schema change.
- Restore that snapshot into isolated staging and compare row counts, checksums, RLS, object ACLs, and orphan-FK results.
- Test Auth recovery and the mapping of auth.users to business_memberships.user_id; auth.users is not included in the public-schema dump.
- Verify Live GET /api/businesses/:businessId/backup-export with a real Owner/Admin JWT and a representative dataset.

## 6. Operations Required Before Production Deployment (Release Checklist)

Perform these steps in order. No production migration or deployment is authorized until all staging checks pass and final release approval is obtained.

1. **Read-Only Production Preflight**
   - Query `supabase_migrations.schema_migrations` using the SQL in `docs/DATABASE_MIGRATIONS.md`.
   - Confirm `001`–`018`, `20261223130829`, `20261223142616`, `20261224144252`, `20261224144300`, and the already-applied production-only `20261224105322`.
   - The read-only production history check on 2026-12-27 found no `021_fix_expense_cash_bank_source_link.sql` entry; migration `20261226000400` contains the expense source-link correction. Repeat this check immediately before rollout.

2. **Take Fresh Production Backups First**
   - Execute `./scripts/backup_db.sh ./backups` and `node scripts/backup_storage.mjs --mode=backup --dir=./backups/storage`.
   - Verify database and Storage checksums, bucket/object counts, and Auth user-to-membership mapping before schema changes.

3. **Rehearse in an Isolated Staging Database Matching Production**
   - Restore the production snapshot into isolated staging. Never point `RESTORE_DB_URL` at production.
   - Confirm staging has the same 019/020 schema and production migration history.
   - Apply `20261226000400_prod_019_020_compatibility_and_remediation.sql`, then `20261227000100_restore_rls_auto_enable_event_trigger.sql`, then `20261227000200_fix_businesses_select_policy.sql`, then `20261227000300_restore_tenant_storage_policies.sql`, then `20261227000400_optimize_rls_auth_initplans.sql`.
   - Do not apply archived migrations `20261226000100`–`00300` or the original non-conditional `20261224105322` SQL in migrations_archive. Production already records that version; the executable source is conditional for clean installs.
   - Run `./scripts/restore_verify.sh`; verify all 64 business-scope tables, RLS/FORCE RLS, the `ensure_rls` event trigger, function ACLs, row counts, and orphan-FK checks.
   - Execute SQL/RPC accounting, inventory, Cash & Bank, RLS, tenant-isolation, RBAC, and authenticated backup-export tests.

4. **Complete Application and Desktop Acceptance**
   - Verify the hosted web build and Live login, invoice cancellation, customer adjustments/refunds, vendor returns, warehouse stock/COGS, Cash & Bank transfers/reconciliation, PDFs, and Live backup export.
   - Complete the Windows x64 installer, clean installation, first launch, configuration, update and data-preservation tests.
   - Verify Windows and web clients synchronize against the same Live Supabase project.

5. **Prepare Hosting Separately**
   - Create a dedicated OpenBiz Vercel project linked only to `ahmedsarwar8307-cpu/OpenBiz-Manager`.
   - Do not touch the Vercel project named **Steiner Design Interior**.
   - Configure only non-secret public Supabase settings in the browser and server. Never expose a service-role key to the browser or `server.ts`.
   - Do not deploy publicly until the staging and desktop acceptance checks pass.

6. **Production Rollout — Explicit Approval Required**
   - Take and verify a final fresh backup.
   - Apply only migrations `20261226000400`, `20261227000100`, `20261227000200`, `20261227000300`, and `20261227000400` in order after confirming staging results. Never run a blind `supabase db push --remote`.
   - Create a separate OpenBiz Vercel project (the adapter is prepared; project creation still needs Vercel integration write permission), then deploy a preview and smoke-test `GET /api/health`, Live sign-in, financial workflows, PDF export, and backup export.
   - Keep `returns_warehouse` and `cash_bank` disabled per tenant until each business is ready to enable them.

7. **GitHub Hygiene**
   - Never force-push `main`.
   - Review and merge the canonical migration/verification PR only after all its checks pass.
   - Close superseded PRs #6–#9 only after confirming their useful migration history has been preserved in the canonical source files and archive.


## Security and Performance Advisor Snapshot (Read-Only Production Audit, 2026-12-27)

- The current production v_purchase_bill_balances security-invoker finding is addressed by compatibility migration 20261226000400; verify the advisor clears after the migration is staged.
- The performance advisor RLS auth-initplan findings are addressed by 20261227000400_optimize_rls_auth_initplans.sql and covered by PostgreSQL tests.
- Authenticated-executable SECURITY DEFINER RPC warnings are expected for the application's RPC surface; static checks verify pinned empty search paths, no anon execution, and authenticated caller guards.
- pg_trgm is installed in public; the recovery rehearsal deliberately preserves this existing extension rather than moving or dropping it.
- Leaked-password protection is currently disabled in Supabase Auth and must be enabled and verified before production release.
- Unindexed-FK and unused-index advisor findings are informational; review with realistic workload/query plans rather than adding or dropping indexes blindly.
