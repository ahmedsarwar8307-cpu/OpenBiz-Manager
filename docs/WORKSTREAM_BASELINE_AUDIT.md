# OpenBiz Manager — Workstream Baseline Audit

**Audit date:** 2026-12-24  
**Target branch:** `workstreams/live-audit-returns-cashbank-web`  
**Production project:** OpenBiz Manager (Supabase project ref `dhrssqtmeeisybppummr`)  
**Production change during implementation:** one narrowly scoped ACL hardening migration was applied; no business data or application schema was changed.

## Scope approved

The owner approved all nine workstreams: Live application/database audit; customer cancellations/refunds, vendor returns and warehouse; Cash & Bank; deferred financial/operational improvements; backup/recovery; security/RBAC; hosted web preparation; Windows desktop and cross-device sync; full QA/release report and extra amendments. Public deployment is authorized only after release checks pass. Production changes are authorized only with data preservation, backup and verification.

## Verified baseline

- Repository `main` latest audit baseline: `0e4473a0fafbf700d516410153f65a736db129b6`.
- Latest branch verification (commit `bc733adb`): Linux CI passed with 157 Vitest tests, 8 Playwright E2E tests, TypeScript/ESLint, production build and zero npm audit findings. Windows CI passed the same unit/build/browser suite, produced the x64 NSIS installer, silently installed it, and launched the packaged app health smoke test. PostgreSQL migration and dump/restore fixture verification passed. Netlify Server offline build passed.
- Supabase project status: `ACTIVE_HEALTHY`; PostgreSQL 17.12; region `ap-south-1`.
- Supabase migration history: 21 entries — migrations 001–018, corrective migrations `20261223130829`, `20261223142616`, and security ACL migration `20261224105322`.
- Public schema: 54 base tables. All 54 have RLS enabled; 53 have FORCE ROW LEVEL SECURITY. The `currencies` reference table has RLS enabled but not forced; review whether this is intentional.
- Storage buckets `business-assets`, `document-pdfs`, and `expense-receipts` are private.
- Existing financial entities include customer payments/refunds/allocations, credit notes, vendor payments/refunds/allocations, purchase bills, expenses and audit logs.
- A dedicated cash/bank account and movement ledger is now present from migration 019. Physical inventory/warehouse and returns ledgers remain absent from production.
- Existing business records include purchase/payment/expense activity; do not use those records as test fixtures or modify them during verification.
- Supabase health checks returned no warning-level health issues; critical security findings returned none.
- Supabase security/performance checks do return warnings. Security warnings include public-schema SECURITY DEFINER functions executable by authenticated users; inspected examples include explicit business-role/module checks, but every callable function still needs an individual authorization review. The event-trigger helper `rls_auto_enable()` was confirmed attached to the PostgreSQL DDL event trigger. Production migration `20261224105322_revoke_public_rls_auto_enable` revoked EXECUTE from PUBLIC, anon and authenticated while preserving the event-trigger binding. Verified afterward: anon/authenticated cannot execute it; postgres can. Remaining authenticated SECURITY DEFINER functions are app helpers/RPCs and require individual authorization review; no blanket revokes were applied.
- Performance warnings include nine RLS policies that re-evaluate auth/current_setting expressions per row, and several foreign-key indexes reported as missing. Index warnings must be assessed against real query patterns before adding indexes; do not drop indexes based only on "unused" reports.
- Vercel account is on Hobby. The authenticated account currently has two unrelated Statecraft Monitor projects and no OpenBiz project. No custom domains are configured.
- Vercel's current terms restrict Hobby usage to personal/non-commercial use. OpenBiz is intended for a real business, so production commercial use must not be deployed on Hobby. A compliant paid plan or a different hosting provider is required. Vercel's Express documentation supports Express apps as a Vercel Function, but this repository's current server bootstrap, static serving, PDF and backup routes must be adapted and tested before deployment.

## Important safety boundaries

1. The only production change to date is the ACL hardening migration above; no business records were changed and migration 019 Cash & Bank remains unapplied.
2. Do not run test transactions against the real business records.
3. Do not expose service-role or secret keys in browser or desktop bundles.
4. Backups must be verified before production schema migrations; an application JSON export is not a complete PostgreSQL/storage disaster-recovery backup. A PostgreSQL fixture dump/restore rehearsal now passes in CI, but the production database and actual Storage objects have not yet been backed up/restored.
5. Keep each schema change in a reviewed forward-only migration, test it against an isolated database first, then apply and verify against production.
6. Keep the current stable `main` branch untouched until changes have passed CI and review.

## Next implementation sequence

1. Implement customer-return receipts, vendor return acceptance/refusal, warehouse stock movements and vendor credit-note/allocation flows in both Demo and Live repositories. Preserve the agreed rule that vendor refusal leaves vendor ledger unchanged and keeps goods in warehouse.
2. Complete Cash & Bank source-event linking to payments/refunds/expenses and statement reconciliation; do not double count existing historical records.
3. Complete production backup/restore, including actual Storage object bytes, before applying migration 019 or any returns/warehouse schema changes.
4. Run authenticated Live UI tests for tenant isolation, roles, refunds, vendor balances and cross-device behavior using safe test identities; current production business has only one active membership and no customer invoices/payments.
5. Resolve remaining Supabase advisor warnings and enable leaked-password protection through the Auth dashboard; test every change before applying it.
6. Create a Netlify Free site and configure the two GitHub Actions secrets plus Supabase environment variables. The guarded deployment workflow and Netlify Server build are prepared, but no site is connected and no public web service exists.
7. Re-run all release checks after the remaining implementation; keep PR #6 Draft and do not deploy until every gate passes.

## Verification limitations

The Supabase administrative SQL connection can inspect production schema and data, but cannot prove the behavior of an authenticated user's browser session, the app's end-to-end UI, or real employee-role access. Those checks require a safe authenticated UI test session and isolated test identities/businesses. No credentials should be pasted into chat.


## Additional read-only checks completed

- A read-only catalogue check found every `rpc_*` SECURITY DEFINER function in the current public schema has an authentication/business-authorization marker in its function body, and none grants EXECUTE to `anon`. This is a useful static screen, not a substitute for adversarial tests of each RPC's full logic.
- The `rls_auto_enable()` function remains bound to the enabled PostgreSQL `ensure_rls` DDL event trigger. Production grant hardening has been applied and verified: `anon` and `authenticated` cannot execute the function; the event trigger remains attached.
- All three application Storage buckets are private. Four tenant-aware policies exist on `storage.objects` for SELECT, INSERT, UPDATE, and DELETE; their path convention uses the business UUID as the first path segment. This still needs authenticated cross-tenant tests.
- The current backup export endpoint pages and validates the 52 business-owned relational datasets and emits a Storage **manifest**. It does not include the actual bytes of Storage objects in the JSON bundle. The app allows Demo restore only; Live restore is explicitly delegated to the CLI/runbook scripts. A complete disaster-recovery proof must therefore include PostgreSQL dump/restore and actual Storage object backup/restore, not just JSON checksum verification. CI now runs a custom-format PostgreSQL dump/restore rehearsal against a clean Supabase-compatible fixture; production backup and Storage object restore remain unverified.
- Production business currently has one active membership and existing purchase/vendor-payment/expense records. There are no issued invoices or customer payments in the current Live dataset, so realistic customer refund/cancellation end-to-end testing cannot be done using existing production records.
- The initial baseline commit `0e4473a` was superseded by implementation work on `workstreams/live-audit-returns-cashbank-web`. The branch now includes migration `019_cash_bank_ledger.sql`, Demo and Live repository adapters, Cash & Bank UI, retry-safe idempotency, a Netlify Server API-only entrypoint, and focused tests. Latest application code head: `bc733adb`. Linux CI, Windows Desktop Verification (including installer and packaged-app smoke test), SQL migration/dump-restore integration, Netlify Server build and zero-vulnerability npm audit all passed on this head. This remains a draft PR and is not merged or deployed. These changes remain in draft PR #6 and are not merged or applied to production.

## Cost and environment gates

- Supabase development branches are available through the connected Supabase project, but the quoted branch compute charge is **$0.01344/hour** (approximately $0.32/day while running). Do not create one without explicit cost approval.
- Vercel Hobby is the connected account's current plan and is restricted to personal/non-commercial use by Vercel's terms. OpenBiz's real business workspace cannot be publicly hosted on Hobby. Vercel Pro is paid and not authorized.
- Netlify Free is verified as permitting commercial use, with 300 monthly credits and a hard pause at the limit. Netlify Server is Early Access; a 1 GB instance consumes 3 credits/GB-hour for new accounts created after 2026-12-16. No account is connected and no public site exists. See `docs/FREE_TIER_RELEASE_AUDIT.md` for the verified deployment gate.
