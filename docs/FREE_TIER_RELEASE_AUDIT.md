# OpenBiz Manager — Free-Tier Release Audit

Date: 2026-12-24

## Scope and safety rules

This workstream is intended to prepare OpenBiz Manager for reliable Windows and browser use without adding paid infrastructure. No paid Supabase branch, paid hosting plan, or subscription upgrade is authorized. Existing production business data must be preserved. Production checks should be read-only unless a separately reviewed, backward-compatible migration is demonstrably required and a verified backup exists.

## Confirmed repository baseline

- Stack: React 19, TypeScript, Vite 8, Express 5, Supabase JS, Electron.
- Existing scripts: `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`, `npm run desktop:package`.
- Existing CI runs lint/typecheck, Vitest, production build, and Playwright Chromium smoke tests.
- Existing Windows desktop workflow has previously passed CI and installer smoke tests (see `docs/WINDOWS-DESKTOP-TEST-REPORT.md`).
- Express server currently serves the built SPA and API routes. This is not automatically a drop-in Vercel/Netlify function deployment; server adaptation and platform limits must be verified before choosing a host.
- Existing payment refund records and vendor payment refund records are monetary adjustments. They are not physical stock returns.
- Cash & Bank account/movement ledger has since been implemented in branch migration 019 with Demo/Live adapters and UI. It remains intentionally separate from existing payments/refunds/expenses; automatic source linking and reconciliation are outstanding.
- No physical inventory/warehouse movement ledger or customer/vendor returns workflow has been implemented yet.

## Production database observations (read-only checks)

Project: OpenBiz Manager (`dhrssqtmeeisybppummr`).

- Migrations 001–018, two corrective migrations, and the ACL-only migration `20261224105322_revoke_public_rls_auto_enable` are recorded as applied in production. Migration 019 (Cash & Bank) is still not applied.
- The pre-019 audit counted 54 public tables; RLS was enabled on all 54. Migration 019 adds two business-owned tables with RLS enabled and FORCE RLS in the migration, but is not applied to production.
- 53 of 54 public tables have FORCE ROW LEVEL SECURITY. The exception is the global currencies lookup table, which is intentionally not tenant-owned; this needs policy review rather than automatically forcing RLS.
- Supabase Advisor reports security/performance findings. These must be triaged individually. Do not bulk-disable functions, loosen RLS, or alter grants just to silence warnings.
- Production has real customer/vendor/financial records. No synthetic test transactions or business data have been written to production as part of this audit. The only production change is the ACL-only migration above.

## Business rules for returns

Customer and vendor decisions must be independent:

1. A customer order cancellation or reduction updates the customer document and records the customer refund/credit/deduction.
2. The vendor side is handled separately. A physical return to vendor may create a vendor credit/receivable or purchase-return adjustment only when actually agreed/settled.
3. If the vendor refuses a return, the goods are received into the business warehouse. The vendor purchase bill and vendor ledger remain unchanged.
4. Customer refunds must never automatically mutate vendor balances or warehouse stock.
5. Physical movements, customer financial adjustments, and vendor financial adjustments require separate audit records and links.

## Cash & Bank requirements

A proper account ledger must distinguish account movements from party balances. It should include account register/opening balances, deposits, withdrawals, transfers, customer receipts/refunds, vendor payments/refunds, expense disbursements, running balances, reconciliation and audit history. Existing transactions must not be duplicated during migration or import.

## Free testing strategy

- Use the existing GitHub Actions CI and add tests to the repository.
- Use local development/test data and local Supabase CLI/Postgres only where the required local runtime is available.
- Keep production database verification read-only wherever possible.
- Use isolated synthetic fixtures for financial and RLS tests.
- Do not create paid Supabase branches or paid infrastructure.
- Clearly label tests that cannot be run without an authenticated real-user session or a separate database.
- Never claim that a backup has been restored until an actual restore drill has completed.

## Hosting decision gate — verified 2026-12-24

- **Vercel Hobby:** not selected for the commercial Steiner Design Interior deployment. Do not use it unless current plan terms are re-verified as permitting this business use.
- **Netlify Free:** Netlify's official web-app FAQ explicitly says the Free plan has no commercial-use restriction. It is $0 with a hard 300-credit monthly allowance; when the allowance is exhausted, projects pause. No auto-recharge/add-on credit purchase is available on Free. This is a lawful candidate for a small commercial deployment, but not an uptime guarantee.
- **Netlify Functions:** official Express deployment guidance supports Express through Functions + `serverless-http`. Standard synchronous functions have a 60-second execution limit and 6 MB buffered request/response payload (binary requests are effectively smaller); streamed responses can be up to 20 MB. These constraints are material because OpenBiz has PDF and full-backup endpoints.
- **Netlify Server:** official docs describe running an existing Node.js server app with Express and no serverless adapter; the Free plan currently lists one instance, 1 GB memory and up to 30-minute requests. It is explicitly marked Early Access. New accounts created after 2026-12-16 are billed for server usage at 3 credits/GB-hour; the Free plan's 300-credit monthly hard cap means the server can consume up to 100 GB-hours before all other usage, after which the site pauses rather than generating an overage bill. This is $0 only if the hard cap is respected, and is not a guaranteed-uptime option.
- **Current decision:** Netlify Free is the only candidate verified so far for commercial use without a subscription. A Netlify Server API-only adapter now explicitly listens on `process.env.PORT`, is restricted to `/api/*` so the CDN serves static assets, and has an integration test for the actual listening entrypoint. A guarded manual GitHub Actions production deployment workflow and runbook are also prepared. This does not prove the Early Access host itself is production-stable or that deployment works in the user's Netlify account. Public deployment is **not ready**: the hosted runtime still needs a staging deployment, real PDF/backup-size checks, Supabase secret configuration, authenticated security tests, and a usage-budget alert/runbook. No Netlify account is connected and no site has been created or published.
- The existing Supabase project remains the single centralized database. Do not provision per-customer databases, use local filesystem persistence, or expose the service-role key.

## Outstanding implementation and verification (not yet claimed as passed)

- Authenticated Live CRUD from the actual application UI.
- End-to-end customer cancellation/refund and vendor/warehouse scenarios.
- Cash & Bank ledger implementation and reconciliation.
- Full backup restoration into an isolated environment.
- Multi-user RLS tests using distinct authenticated identities.
- Hosted API adapter and real hosted smoke tests.
- Windows Live sign-in and cross-device synchronization using the same business.
- Production migration rehearsal and rollback/forward-recovery review.

## Release rule

The release report must separate: implemented, unit-tested, integration-tested, tested against local database, verified against production read-only, manually verified, and not verified. A green build is not evidence that every business workflow is correct.
