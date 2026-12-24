# OpenBiz Manager — Netlify Web Deployment Runbook

This is the selected $0 commercial-hosting candidate. Netlify's official web-app FAQ states that Free has no commercial-use restriction. The Free plan has a hard 300-credit monthly cap; projects pause when it is exhausted. Netlify Server is Early Access and charges 3 credits per GB-hour for accounts created on or after 2026-12-16. Keep this deployment within low-volume use and monitor credits; it is not an uptime guarantee.

## Before first deployment

1. Create a Netlify account and a new site linked to this repository. Select the Free plan; do not enable paid add-ons or auto-recharge.
2. In the Netlify site's environment variables, set:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   Set both for **Builds** and **Functions/Server** scopes, then redeploy after changing them. These are public project URL/publishable anon credentials; never put a service-role key in this app.
3. Set the site build command to `npm run build` and publish directory to `dist`. Keep Node.js 24. The repo's `netlify/server/index.ts` starts Express on `process.env.PORT` and is configured to receive only `/api/*`; static files are served from the CDN.
4. In GitHub repository Settings → Secrets and variables → Actions, add:
   - `NETLIFY_AUTH_TOKEN`: a Netlify personal access token.
   - `NETLIFY_SITE_ID`: the site API ID from Netlify site settings.
5. Confirm the Netlify site is private until the release owner explicitly chooses to publish it. Configure domain and access policy only after the initial staging verification.

## Deploy

Run GitHub Actions → **Deploy OpenBiz Manager to Netlify** → Run workflow. Check the production confirmation checkbox. The workflow checks out `main`, runs typecheck/lint, unit/integration tests, production build and Playwright E2E, then deploys using Netlify CLI 27.17.0. The workflow is intentionally manual and will fail clearly if the two secrets are absent.

## Post-deploy release gate

- Confirm `/api/health` responds with `ok: true`.
- Confirm sign-in, session persistence, business selection and role checks using real test accounts.
- Test PDF generation, download, storage persistence and large backup export with representative data.
- Verify direct page reload, static asset caching and API routing.
- Confirm the app has no local-disk data dependencies; Netlify Server's filesystem is read-only except temporary `/tmp`.
- Check Netlify's Usage & billing page after the first test and set a monitoring reminder before usage approaches the 300-credit hard cap.
- Do not enter production business data until authenticated Live-session tests and backup/restore verification are complete.

## Current status

No Netlify account or site is connected to this workspace. The GitHub workflow is prepared but has not been run. This is not a deployment URL or a claim that the web service is live.
