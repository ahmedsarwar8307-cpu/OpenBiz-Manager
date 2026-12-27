# OpenBiz Manager — Vercel Deployment

**Status:** Vercel adapter implemented and locally testable. No Vercel project has been created and no deployment has been made.

## Architecture

- Vite builds the React application to dist; Vercel serves these static assets.
- api/index.ts exports the existing Express API as a Node.js serverless function.
- vercel.json rewrites /api/* requests to that function while preserving the request path.
- OPENBIZ_SERVERLESS prevents server.ts from starting its own HTTP listener or mounting Vite/static middleware inside the function. Local development and Electron keep their existing server behavior.

## Separate project setup

Create a new Vercel project named openbiz-manager linked only to ahmedsarwar8307-cpu/OpenBiz-Manager.

- Root directory: repository root.
- Framework preset: Vite.
- Build command: npm run build.
- Output directory: dist.
- Node.js runtime: 22.x.

The connected Vercel integration returned HTTP 403 when project creation was attempted, so the project still needs Vercel write permission or manual creation. The existing Steiner Design Interior project is explicitly out of scope and must not be modified.

## Environment variables

- VITE_SUPABASE_URL — public project URL.
- VITE_SUPABASE_ANON_KEY — public anon key; all data access remains subject to RLS.
- APP_URL — OpenBiz deployment origin.
- NODE_ENV=production.

Never add SUPABASE_SERVICE_ROLE_KEY to browser-visible VITE_* variables. The standard application API authenticates with the signed-in user's JWT.

## Preview acceptance checks

1. GET /api/health returns HTTP 200.
2. Live sign-in and business switching work.
3. Customer/vendor workflows, payments, expenses, invoices and PDFs work.
4. Demo mode remains isolated from Live Supabase.
5. Caller-JWT backup export is tested with representative data sizes.
6. Windows and web clients synchronize through the same Live Supabase project.

The Vercel Hobby serverless runtime has execution and response-size limits. Test JSON backup export with a realistic dataset before relying on it for large businesses; if it exceeds platform limits, move the API/backup workload to a compatible streaming host rather than silently truncating backups.

## Deployment rule

Create the project without deploying the old baseline. Deploy a preview only after the canonical release branch is merged and CI passes. Production deployment remains gated by the staging, recovery, security and Windows acceptance checks in docs/PRODUCTION_READINESS.md.
