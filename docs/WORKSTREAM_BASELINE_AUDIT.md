# OpenBiz Manager — Workstream Baseline Audit

**Audit date:** 2026-12-24  
**Target branch:** `workstreams/live-audit-returns-cashbank-web`  
**Production project:** OpenBiz Manager (Supabase project ref `dhrssqtmeeisybppummr`)  
**Production changes made during this baseline audit:** None. All Supabase SQL checks were read-only.

## Scope approved

The owner approved all nine workstreams: Live application/database audit; customer cancellations/refunds, vendor returns and warehouse; Cash & Bank; deferred financial/operational improvements; backup/recovery; security/RBAC; hosted web preparation; Windows desktop and cross-device sync; full QA/release report and extra amendments. Public deployment is authorized only after release checks pass. Production changes are authorized only with data preservation, backup and verification.

## Verified baseline

- Repository `main` latest audit baseline: `0e4473a0fafbf700d516410153f65a736db129b6`.
- Windows desktop implementation is merged; the repository documents previous Linux/Windows CI with 133 Vitest tests, 7 Playwright tests and a Windows installer smoke test. This is a previous baseline, not a substitute for re-running tests after new code changes.
- Supabase project status: `ACTIVE_HEALTHY`; PostgreSQL 17.12; region `ap-south-1`.
- Supabase migration history: 20 entries — migrations 001–018 and corrective migrations `20261223130829`, `20261223142616`.
- Public schema: 54 base tables. All 54 have RLS enabled; 53 have FORCE ROW LEVEL SECURITY. The `currencies` reference table has RLS enabled but not forced; review whether this is intentional.
- Storage buckets `business-assets`, `document-pdfs`, and `expense-receipts` are private.
- Existing financial entities include customer payments/refunds/allocations, credit notes, vendor payments/refunds/allocations, purchase bills, expenses and audit logs.
- No physical inventory/warehouse ledger or dedicated cash/bank account ledger is present in the public schema.
- Existing business records include purchase/payment/expense activity; do not use those records as test fixtures or modify them during verification.
- Supabase health checks returned no warning-level health issues; critical security findings returned none.
- Supabase security/performance checks do return warnings. Security warnings include public-schema SECURITY DEFINER functions executable by authenticated users; inspected examples include explicit business-role/module checks, but every callable function still needs an individual authorization review. The event-trigger helper `rls_auto_enable()` is SECURITY DEFINER and reports EXECUTE for anon/authenticated; because it returns `event_trigger`, it is not an ordinary PostgREST RPC. Review and revoke unnecessary execute grants as a hardening change after verifying event-trigger ownership and behavior.
- Performance warnings include nine RLS policies that re-evaluate auth/current_setting expressions per row, and several foreign-key indexes reported as missing. Index warnings must be assessed against real query patterns before adding indexes; do not drop indexes based only on "unused" reports.
- Vercel account is on Hobby. The authenticated account currently has two unrelated Statecraft Monitor projects and no OpenBiz project. No custom domains are configured.
- Vercel's current terms restrict Hobby usage to personal/non-commercial use. OpenBiz is intended for a real business, so production commercial use must not be deployed on Hobby. A compliant paid plan or a different hosting provider is required. Vercel's Express documentation supports Express apps as a Vercel Function, but this repository's current server bootstrap, static serving, PDF and backup routes must be adapted and tested before deployment.

## Important safety boundaries

1. No production write was made during this baseline audit.
2. Do not run test transactions against the real business records.
3. Do not expose service-role or secret keys in browser or desktop bundles.
4. Backups must be verified before production schema migrations; an application JSON export is not a complete PostgreSQL/storage disaster-recovery backup.
5. Keep each schema change in a reviewed forward-only migration, test it against an isolated database first, then apply and verify against production.
6. Keep the current stable `main` branch untouched until changes have passed CI and review.

## Next implementation sequence

1. Finish read-only inspection of all callable SECURITY DEFINER functions, RLS policies, storage policies, triggers and existing RPC authorization.
2. Establish a reproducible isolated test database and seed data; verify migration replay and backup/restore before any production DDL.
3. Design a unified stock movement ledger and return workflows that keep customer refunds, vendor settlement and warehouse receipt independent.
4. Design the Cash & Bank ledger as a separate account/transaction layer linked to existing financial events without double counting.
5. Audit all existing financial flows and test calculation invariants and immutable-history behavior.
6. Adapt the web deployment architecture for Vercel or a commercially suitable alternative; do not create a public production deployment until plan compliance, security, environment configuration and release checks are confirmed.
7. Re-run CI, Playwright, installer packaging, and authenticated Live UI tests; document all limitations.

## Verification limitations

The Supabase administrative SQL connection can inspect production schema and data, but cannot prove the behavior of an authenticated user's browser session, the app's end-to-end UI, or real employee-role access. Those checks require a safe authenticated UI test session and isolated test identities/businesses. No credentials should be pasted into chat.


## Additional read-only checks completed

- A read-only catalogue check found every `rpc_*` SECURITY DEFINER function in the current public schema has an authentication/business-authorization marker in its function body, and none grants EXECUTE to `anon`. This is a useful static screen, not a substitute for adversarial tests of each RPC's full logic.
- The `rls_auto_enable()` function is bound to the enabled PostgreSQL `ensure_rls` DDL event trigger. It is not a regular PostgREST-callable RPC despite its default EXECUTE privilege appearing in the advisor output. Review the grant and trigger binding together before hardening it.
- All three application Storage buckets are private. Four tenant-aware policies exist on `storage.objects` for SELECT, INSERT, UPDATE, and DELETE; their path convention uses the business UUID as the first path segment. This still needs authenticated cross-tenant tests.
- The current backup export endpoint pages and validates the 52 business-owned relational datasets and emits a Storage **manifest**. It does not include the actual bytes of Storage objects in the JSON bundle. The app allows Demo restore only; Live restore is explicitly delegated to the CLI/runbook scripts. A complete disaster-recovery proof must therefore include PostgreSQL dump/restore and actual Storage object backup/restore, not just JSON checksum verification.
- Production business currently has one active membership and existing purchase/vendor-payment/expense records. There are no issued invoices or customer payments in the current Live dataset, so realistic customer refund/cancellation end-to-end testing cannot be done using existing production records.
- Latest baseline GitHub Actions runs for commit `0e4473a` both completed successfully: Linux CI run #41 and Windows Desktop Verification run #31. No new application code has been changed yet; the audit/design documentation is committed only to the workstream branch.

## Cost and environment gates

- Supabase development branches are available through the connected Supabase project, but the quoted branch compute charge is **$0.01344/hour** (approximately $0.32/day while running). Do not create one without explicit cost approval.
- Vercel Hobby is the connected account's current plan and is restricted to personal/non-commercial use by Vercel's terms. OpenBiz's real business workspace cannot be publicly hosted on Hobby. Vercel Pro is listed at $20/month; no upgrade or paid resource has been authorized.
