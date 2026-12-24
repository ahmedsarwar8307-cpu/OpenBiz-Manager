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
