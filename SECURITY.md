# Security Policy

## Reporting a Vulnerability

If you discover a security issue (such as a tenant-isolation bypass, RLS gap, privilege escalation, or credential exposure), **do not** disclose it in a public GitHub issue before maintainers can review it.

Report vulnerabilities privately to the repository maintainers via your private security advisory channel with:
- Affected file(s), SQL migration(s), or API endpoint(s)
- Reproduction steps or proof-of-concept query/request
- Expected vs. actual authorization behavior

## Security Architecture Summary

OpenBiz Manager enforces defense-in-depth across three layers:

1. **Multi-Tenant Isolation (RLS + Composite Keys)**
   - Business-owned tables enforce `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`.
   - Membership is verified via `auth_is_active_member(business_id)` and role checks via `auth_has_permission(business_id, permission_key)` inside `SET search_path = ''` `SECURITY DEFINER` functions.
   - Composite `(business_id, id)` foreign keys prevent cross-tenant linking of line items, payments, purchase bills, expenses, and project items.

2. **Backend & Database-Enforced RBAC (Stage 6)**
   - Team permissions live in `public.role_permissions` (`owner`, `admin`, `manager`, `accountant`, `salesperson`, `viewer`).
   - Write policies and RPCs check `auth_has_permission` on the database; read access to `audit_logs` requires `'audit.read'`.
   - The last active `'owner'` of a business cannot be demoted or suspended.

3. **Zero Service-Role Exposure & Caller-JWT Backend Routes**
   - `SUPABASE_SERVICE_ROLE_KEY` is never exposed to the browser and is not used by standard Express routes (`/api/pdf`, `/api/businesses/:businessId/backup-export`).
   - Backend routes require a valid `Authorization: Bearer <jwt>` token and instantiate per-request Supabase clients scoped by the caller's JWT so PostgreSQL RLS remains active.
   - Missing Supabase configuration fails closed with HTTP `503` rather than falling back to Demo Mode.

4. **Immutable Financial History & Safe Exports**
   - Issued documents freeze customer/recipient, tax, line, and branding snapshots.
   - Financial payments, refunds, and ledger adjustments preserve immutable audit trails and prevent over-allocations via row locking (`FOR UPDATE`) and database constraints.
   - CSV exports escape commas, embedded double-quotes, and newlines cleanly per RFC 4180.

5. **Private Storage Buckets**
   - `business-assets`, `document-pdfs`, and `expense-receipts` remain private buckets scoped by `{business_id}/...` object path policies.

## Known Operational Limitations

- **Single-Tenant vs. Shared Hosting**: When hosting on Supabase Free Tier, automated Point-in-Time Recovery (PITR) is not included; administrators must run scheduled `pg_dump` backups and periodic restore drills as documented in `BACKUP_AND_RECOVERY.md`.
- **Demo Mode (`IndexedDB`)**: Demo Mode runs strictly offline inside the browser (`openbiz_demo_db` IndexedDB store, with one-time migration from legacy `openbiz_demo_v1`) for evaluation and training and does not provide cryptographic isolation against local browser DevTools inspection. Never store real production secrets or live customer records in Demo Mode.
