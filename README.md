# OpenBiz Manager

OpenBiz Manager is a modular, open-source business management web application and installable Progressive Web App (PWA) built with React, TypeScript, Vite, Tailwind CSS, Express, and Supabase PostgreSQL.

## Current Implementation Status: Stage 1 (Foundation)

- **Application Shell & PWA**: 14-item modular sidebar, light/dark neutral slate theme, Web App Manifest, Workbox service worker, in-app install button, offline indicator, and global search (`Ctrl/Cmd + K`).
- **Environment Isolation**: Separate Owner Sign-In (Supabase Auth) and isolated local Demo Workspace (`openbiz_demo_v1`) with two sample businesses (`PKR` and `USD`).
- **Business Configuration**: Multi-business switching and creation, currency decimal precision (`PKR`, `USD`, `JPY`, `KWD`, etc.), deterministic rounding (`half_up`, `half_even`, `half_down`), configurable tax rates, numbering sequences, default terms, brand asset uploads, and non-destructive module toggles.
- **Master Records**: Unified `parties` directory (Customers, Vendors, and dual-role partners), Products & Services (with non-blocking similarity warnings, categories, and units), Salespeople (optional module), search, filters, saved filter presets, and CSV export.
- **Database Migrations**: Portable PostgreSQL SQL migrations with composite `(business_id, id)` foreign keys, `SET search_path = ''` `SECURITY DEFINER` helpers, forced RLS across all Stage 1 tables, and private Storage bucket policies in `supabase/migrations/`.

## Quick Start

```bash
npm install
cp .env.example .env
npm run dev
```

Open `http://localhost:3000`. Without Supabase credentials, you can explore the isolated Demo Workspace immediately. To connect a live Supabase project, populate `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env` and apply the migrations in `supabase/migrations/` (see `docs/DATABASE_MIGRATIONS.md`).

## Verification Commands

```bash
npm run lint
npm test
npm run build
```
