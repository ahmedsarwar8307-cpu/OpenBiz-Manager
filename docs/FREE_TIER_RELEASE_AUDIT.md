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
- No dedicated inventory/warehouse movement ledger or Cash & Bank account ledger was identified in the audited application types/navigation.

## Production database observations (read-only checks)

Project: OpenBiz Manager (`dhrssqtmeeisybppummr`).

- Migrations 001–018 and two corrective migrations are recorded as applied.
- 54 public tables were counted; RLS is enabled on all 54.
- 53 of 54 public tables have FORCE ROW LEVEL SECURITY. The exception is the global currencies lookup table, which is intentionally not tenant-owned; this needs policy review rather than automatically forcing RLS.
- Supabase Advisor reports security/performance findings. These must be triaged individually. Do not bulk-disable functions, loosen RLS, or alter grants just to silence warnings.
- Production has real customer/vendor/financial records. No synthetic test transactions have been written to production as part of this audit.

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

## Hosting decision gate

The current server is Express-based. A static frontend host alone is insufficient unless API routes are adapted. Vercel Hobby terms must be checked for commercial suitability before using it for Steiner's live business operations. A free alternative must be checked for commercial terms, function/runtime limits, persistent file handling, cold starts, and Supabase connectivity. Do not publish a production business application until these checks pass.

## Outstanding verification (not yet claimed as passed)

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
