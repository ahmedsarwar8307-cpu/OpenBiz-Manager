# Contributing to OpenBiz Manager

Thank you for contributing to OpenBiz Manager. Every pull request must preserve financial correctness, strict multi-tenant isolation, and lightweight compatibility for low-spec hardware.

## Development Setup (Node.js 22+ & npm)

```bash
npm install
cp .env.example .env
npm run dev
```

Node.js 22+ and `npm` are the primary supported toolchain (`npm run lint`, `npm test`, `npm run build`).

## Non-Negotiable Engineering Rules

1. **Decimal-Safe Financial Arithmetic**:
   - Never use `FLOAT`, `REAL`, or `DOUBLE PRECISION` in SQL migrations. Always use `NUMERIC(20, 6)` (or `INTEGER`/`BIGINT`) and `decimal.js` in TypeScript.
   - Respect per-business `currency_scale` and `rounding_mode` (`half_up`, `half_even`, `half_down`).
2. **Tenant Isolation & Forced RLS**:
   - Every business-scoped PostgreSQL table must carry `business_id` with composite `(business_id, id)` foreign keys where referencing parent records, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and explicit `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policies.
   - Any `SECURITY DEFINER` function must immediately set `SET search_path = ''`, revoke `PUBLIC` execution, and grant only the minimum required role (`authenticated`).
3. **Database-Enforced RBAC & Module Gating**:
   - Never rely on hiding frontend buttons as a security control. Enforce permissions via `auth_has_permission` in SQL policies/RPCs and `assertDemoPermission` in `src/data/demoStore.ts`.
4. **Immutable Financial History & Demo/Live Isolation**:
   - Never silently edit or delete issued quotations/invoices or posted financial transactions; use reversals, voiding, or credit/refund workflows.
   - Never silently fall back from Live Mode to Demo Mode on network/auth errors.
   - Never use `SUPABASE_SERVICE_ROLE_KEY` in client code or standard API routes, and never introduce `window.alert`/`window.confirm`/`window.prompt`/`window.open`.
5. **Low-Spec Windows Compatibility**:
   - Avoid heavy dependencies (no headless Chromium/Puppeteer) and avoid keeping large unpaginated result sets in memory.

## Required Verification Before Opening a PR

```bash
npm run lint
npm test
npm run build
```

All TypeScript checks, Vitest tests (Stages 1–6), and production Vite build must pass before review.
