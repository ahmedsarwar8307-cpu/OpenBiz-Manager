# Database Migrations & Supabase Setup

This project keeps all PostgreSQL schema definitions, currency rounding functions, composite multi-tenant foreign keys, atomic RPCs, and Row Level Security (RLS) policies in `supabase/migrations/`.

## Stage 1 Migrations (Foundation)

1. `supabase/migrations/001_stage1_extensions_and_helpers.sql` — Extensions (`pgcrypto`, `pg_trgm`), `public.round_currency` deterministic rounding (`half_up`, `half_even`, `half_down`), and `public.currencies` (`PKR`, `USD`, `JPY`, `KWD`, etc.).
2. `supabase/migrations/002_stage1_business_and_config.sql` — `businesses`, `business_settings`, `business_modules`, `business_memberships`, `tax_rates`, `document_templates`, `document_assets`, `document_sequences`, `custom_fields`, `saved_filters`, `notifications`, and append-only `audit_logs`.
3. `supabase/migrations/003_stage1_master_records.sql` — `parties`, `party_roles`, `party_addresses`, `product_categories`, `units`, `products`, and `salespeople` with composite `(business_id, id)` foreign keys.
4. `supabase/migrations/004_stage1_rls_and_functions.sql` — `SET search_path = ''` `SECURITY DEFINER` helpers, `rpc_create_business`, `next_document_number`, forced RLS across all 19 Stage 1 business-owned tables, and private Storage bucket policies.

## Stage 2 Migrations (Sales Documents)

5. `supabase/migrations/005_stage2_sales_documents.sql` — `quotations`, `quotation_items`, `invoices`, `invoice_items`, `document_tax_lines`, `document_versions`, `document_files`, and the authoritative `v_invoice_balances` view (deriving `balance_due` and `payment_status` without mutable copies).
6. `supabase/migrations/006_stage2_rls_and_functions.sql` — Locked-document immutability triggers, `rpc_issue_quotation`, `rpc_issue_invoice`, `rpc_convert_quotation_to_invoice`, `rpc_cancel_invoice`, and forced RLS across all 7 Stage 2 business-owned tables (`sales_quotations` module write-gating included).
7. `supabase/migrations/007_stage2_unregistered_clients_and_branding.sql` — Nullable `party_id` + `recipient_snapshot JSONB` check constraints on `quotations` and `invoices`, updated `_build_document_snapshots` / `rpc_issue_quotation` / `rpc_issue_invoice` / `rpc_convert_quotation_to_invoice`, explicit `rpc_save_one_time_recipient_as_customer` promotion without altering locked snapshots, and expanded `document_templates` branding columns (`show_signature`, mm margins, stamp/signature placements).

## Stage 3 Migrations (Payments, Refunds, Vendor Purchase Bills & Expenses)

8. `supabase/migrations/008_stage3_payments_purchases_expenses.sql` — 13 Stage 3 tables (`payments`, `payment_allocations`, `payment_refunds`, `refund_allocations`, `credit_notes`, `purchase_bills`, `purchase_bill_items`, `vendor_payments`, `vendor_payment_allocations`, `vendor_payment_refunds`, `vendor_refund_allocations`, `expense_categories`, `expenses`), expanded `document_tax_lines` check constraint for `purchase_bill`, exclusive `NUMERIC` storage, and authoritative `v_invoice_balances` & `v_purchase_bill_balances` views (`security_invoker = true`).
9. `supabase/migrations/009_stage3_rls_and_functions.sql` — Immutability triggers on purchase bills and financial ledger tables, strengthened `rpc_cancel_invoice`, 14 `SET search_path = ''` `SECURITY DEFINER` atomic RPCs (`FOR UPDATE` row locking in deterministic UUID order), and forced RLS across all 13 Stage 3 tables (`payments`, `purchases`, and `expenses` module write-gating; private `expense-receipts` Storage policies defined in `004`).

## Stage 4 Migrations (Projects & Profitability)

10. `supabase/migrations/010_stage4_projects_and_reports.sql` — 5 Stage 4 tables (`projects`, `project_invoices`, `project_costs`, `project_expenses`, `project_documents`), authoritative `v_project_profitability` view (`security_invoker = true`, exclusive `NUMERIC` arithmetic separating ex-tax invoiced revenue from cash collected), immutable `project_costs` ledger trigger, 7 `SET search_path = ''` `SECURITY DEFINER` RPCs, and forced RLS across all 5 Stage 4 tables with `projects` module write-gating.

## Stage 5 Migrations (Search & Extended Reporting)

11. `supabase/migrations/011_stage5_search_and_reporting.sql` — Caller-invoked reporting views (`v_product_sales_lines`, `v_product_sales_summary`, `v_salesperson_performance` with `WITH (security_invoker = true)` and exclusive `NUMERIC` arithmetic) plus cross-module B-tree and `pg_trgm` GIN search indexes across invoices, invoice items, quotations, payments, refunds, credit notes, purchase bills, vendor payments, expenses, and project costs. Saved report filter presets reuse the RLS-enforced `saved_filters` table from Stage 1.

## Stage 6 Migrations (Audit Log, Employee RBAC & Backup Support)

12. `supabase/migrations/012_stage6_rbac_audit_and_backup.sql` — 2 Stage 6 tables (`role_permissions`, `business_invitations`) with forced RLS and 4 explicit policies each, `seed_default_role_permissions` trigger & backfill, database-enforced `auth_has_permission` honoring `employee_rbac` module activation, 6 `SET search_path = ''` RPCs (`rpc_invite_business_member`, `rpc_revoke_business_invitation`, `rpc_accept_business_invitation`, `rpc_update_member_role_status`, `rpc_update_role_permission`, `rpc_set_module_enabled`), audit log filter indexes, and permission-aware write/audit RLS policies.

## Final Review, Multi-Tax & One-Time Payments Upgrade

13. `supabase/migrations/013_final_upgrade_multitax_and_onetime_payments.sql` — Forward-only upgrade adding configurable multi-tax columns (`tax_category`, `taxable_base`, `calculation_order`, `preceding_tax_ids`, `is_withholding` on `tax_rates` & `document_tax_lines`; `taxable_amount`, `additional_tax_total`, `withholding_total`, `gross_total` on quotations, invoices, and purchase bills), 4 forced-RLS tables (`product_default_taxes`, `quotation_item_taxes`, `invoice_item_taxes`, `purchase_bill_item_taxes`), nullable `party_id` + `recipient_label` on `payments` and `credit_notes`, updated atomic multi-tax `rpc_issue_quotation`, `rpc_issue_invoice`, `rpc_convert_quotation_to_invoice`, `rpc_issue_purchase_bill`, `rpc_record_customer_payment`, `rpc_allocate_customer_payment`, `rpc_issue_credit_note`, and `rpc_save_one_time_recipient_as_customer`.

## Sandbox Reliability, Tax Consistency & Full-Dataset Dashboard

14. `supabase/migrations/014_sandbox_financial_consistency_and_dashboard.sql` — Forward-only upgrade enforcing consistent multi-tax definitions (`trg_validate_tax_rate_rules`, rejecting `inclusive` outside `line_net` and invalid/cyclic/withholding `preceding_tax_ids` references), upgrading `_compute_sales_document_taxes` (signed accumulation in `v_computed_taxes`, authoritative lookup from `tax_rates`, inclusive residual distribution, and negative/credit-note sign preservation), and adding `SET search_path = ''` `SECURITY DEFINER` `rpc_get_dashboard_summary` for exact full-dataset dashboard aggregation across optional date ranges.

## Invoice Initial Payment Collection & Atomic Issuance

15. `supabase/migrations/015_invoice_initial_payment_and_atomic_issue.sql` — Forward-only upgrade adding `SET search_path = ''` `SECURITY DEFINER` `rpc_issue_invoice_with_payment` to atomically issue a draft invoice and optionally record/allocate a full or partial initial customer payment (registered customer or one-time recipient) into `payments` and `payment_allocations` within a single PostgreSQL transaction, enforcing `sales.write`, `payments.write`, `sales_invoices`, `payments`, and `0 < amount <= grand_total` without storing mutable balance columns on `invoices`.

## Project Contracts & Billing Milestones

16. `supabase/migrations/016_project_contracts_and_billing_milestones.sql` — Forward-only upgrade adding `contract_value` and `contract_date` to `projects`, creating forced-RLS tables `project_milestones` and `project_milestone_invoices` (composite tenant foreign keys, `projects` module write-gating, `NUMERIC` precision), updating `v_project_profitability` (`WITH (security_invoker = true)`), and adding 7 `SET search_path = ''` `SECURITY DEFINER` RPCs (`rpc_create_project`, `rpc_upsert_project_milestone`, `rpc_delete_project_milestone`, `rpc_reorder_project_milestones`, `rpc_link_invoice_to_milestone`, `rpc_unlink_invoice_from_milestone`, `rpc_unlink_project_invoice`) with explicit `REVOKE`/`GRANT`.

## Project One-Time Customers & Atomic Project Updates

17. `supabase/migrations/017_project_one_time_recipient_snapshot.sql` — Forward-only upgrade adding nullable `recipient_snapshot JSONB` to `projects`, `chk_projects_recipient_mode` enforcing mutual exclusion between `party_id` and `recipient_snapshot` (plus non-empty `displayName`), trigram index `idx_projects_recipient_display_name_trgm`, replacing `rpc_create_project` with a 16-argument signature (`p_recipient_snapshot JSONB DEFAULT NULL`), and adding `rpc_update_project` (validating customer mode transitions, writing audit logs, and never modifying snapshots on already-issued invoices). Both RPCs enforce `SET search_path = ''` and explicit `REVOKE`/`GRANT`.

## Daily Expenses Register

18. `supabase/migrations/018_daily_expense_registers.sql` — Forward-only upgrade creating `daily_expense_registers` (batch header with `client_request_id` partial unique index for idempotency, forced RLS, and 4 explicit policies gated by `expenses` module and `expenses.write`), adding backward-compatible columns `source` (`'general' | 'daily_register'`, default `'general'`), `daily_register_id` (composite FK), `payee_name`, and `notes` to `expenses` with indexes, and adding atomic, idempotent `rpc_save_daily_expense_register` (`SET search_path = ''`, explicit `REVOKE`/`GRANT`, two-pass validate-then-insert, `next_document_number`, `round_currency`, and audit logging).

## Production Readiness & Compatibility Remediation (2026-12-23 to 2026-12-26)

19. `supabase/migrations/20261223130829_fix_invoice_cancellation_trim.sql` — Existing baseline migration on `main`. *(Note: accidentally removed payment/credit-note guards from `rpc_cancel_invoice`; restored forward-only in `20261226000400`.)*
20. **Production `019`/`020` Compatibility Bridge (INTENDED forward-only migration):**
    - `supabase/migrations/20261226000400_prod_019_020_compatibility_and_remediation.sql` — **Forward-only remediation migration** targeting the production database where `001`–`018`, `20261223130829`, `019_cash_bank_ledger.sql`, `020_returns_warehouse_cash_bank_integration.sql`, and `20261224105322_revoke_public_rls_auto_enable` are **already applied**. Safe/idempotent whether `021_fix_expense_cash_bank_source_link.sql` is already installed.
      - Reuses and preserves all existing production tables/records (`cash_bank_accounts`, `cash_bank_movements`, `cash_bank_source_links`, `cash_bank_reconciliations`, `cash_bank_reconciliation_items`, `warehouses`, `inventory_movements`, `customer_order_adjustments`, `vendor_return_cases`).
      - Conditionally revokes `EXECUTE` on `public.rls_auto_enable()` if present.
      - Non-destructively adds `credit_note_id` (composite FK to `credit_notes`) to `customer_order_adjustments`.
      - Fixes `rpc_create_business` (`pg_catalog.btrim`, preserves Stage 2 `document_templates` seeding) and restores `rpc_cancel_invoice` payment, credit-note, and posted `customer_order_adjustments` guards.
      - Updates `v_invoice_balances` (`WITH (security_invoker = true)`) keeping all 15 Stage 3 columns in exact order and appending `adjustment_applied` (subtracts standalone `customer_order_adjustments WHERE status = 'posted' AND credit_note_id IS NULL`).
      - Preserves `v_purchase_bill_balances` (`WITH (security_invoker = true)`) keeping exact 15-column order of `020` and reading from `public.vendor_return_cases` (`disposition = 'accepted' AND status = 'posted'`).
      - Reconciles `rpc_link_cash_bank_source` reading canonical `expenses.total_amount` (matching `021`).
      - Adds `v_cash_bank_account_balances`, `stock_dispatches`, `stock_dispatch_items` (forced RLS), `v_warehouse_stock_balances`, `v_sales_cogs_summary`, `rpc_create_stock_dispatch` (using `public.next_document_number`), and `rpc_void_stock_dispatch` referencing `020`'s exact `warehouses` & `inventory_movements` columns (`quantity`, `unit_cost`, `status`).
21. **SUPERSEDED for production `019`/`020` databases (DO NOT run on production with `019`/`020` applied):**
    - `20261226000100_phase1_restore_guards_and_customer_adjustments.sql`
    - `20261226000200_phase2_warehouses_inventory_and_vendor_returns.sql`
    - `20261226000300_phase3_cash_bank_and_reconciliation.sql`
    *(Retained only as historical workspace reference; they define incompatible column shapes and parallel table names `vendor_returns`, `bank_reconciliation_sessions`, `bank_statement_lines`.)*

### Read-Only Production Preflight Check (Run Before Any Staging/Production Decision)

```sql
SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version IN ('019', '020', '021', '20261223130829', '20261224105322', '20261223142616', '20261224144252', '20261224144300', '20261226000400', '20261227000100')
   OR name ILIKE '%cash_bank%'
   OR name ILIKE '%returns_warehouse%'
   OR name ILIKE '%rls_auto_enable%'
ORDER BY version;
```

Confirm via `supabase_migrations.schema_migrations` whether `021_fix_expense_cash_bank_source_link.sql` is recorded (migrations `019`, `020`, and `20261224105322_revoke_public_rls_auto_enable` are already confirmed applied on production). Never edit already-applied migration files.

## Applying Migrations Safely

> **CRITICAL RELEASE-SAFETY WARNING:** Do **not** run a blind `npx supabase@latest db push --remote` against the production database (or a staging clone of it) because the superseded files `20261226000100`–`20261226000300` have been moved to `supabase/migrations_archive/` and must remain archived. The archived migrations must **NOT** be applied. The intended forward-only sequence is migration `20261226000400`, followed by `20261227000100`, `20261227000200`, `20261227000300`, and `20261227000400`.

1. First run `npx supabase@latest login`, `npx supabase@latest link --project-ref <your-project-ref>`, and `npx supabase@latest migration list --remote` (read-only) to inspect applied vs. local migrations.
2. Against an isolated staging copy matching production (`001`–`018`, `20261223130829`, `20261223142616`, `019`, `020`, and the already-applied `20261224105322` security state), apply `20261226000400`, then `20261227000100`, `20261227000200`, `20261227000300`, and `20261227000400` in order. Do not apply the archived original non-conditional SQL. The tracked conditional migration with the same version is already recorded on production and is a no-op on clean installs before migration `20261227000100` creates the function.
3. For a brand-new empty database, use the tracked canonical migration chain, including the safe conditional `20261224105322` source. The superseded `20261226000100`–`20261226000300` files remain archived and are not executable migrations.
4. See `docs/PRODUCTION_READINESS.md` for the full release-safety checklist.
## Security Verification Note

- Stage 1–6, Final Upgrade, and Phase 1–3 static SQL & client/server unit checks in `tests/` verify forced RLS across all business-owned tables, pinned search paths (`''` or `pg_catalog`) on `SECURITY DEFINER` functions, zero floating-point financial columns, multi-tax arithmetic, and `security_invoker = true` reporting views.
- GitHub Actions now passes the canonical migration chain, all 25 PostgreSQL/RLS acceptance tests, public-schema `pg_dump`/`pg_restore`, and private Storage backup/delete/restore on a disposable local Supabase/PostgreSQL 17 stack. A production-shaped staging clone, Live backup export, and Auth recovery remain required before production rollout (see `BACKUP_AND_RECOVERY.md`).

## Canonical Production Migration Chain (Verified 2026-12-27)

The tracked executable migration chain now restores the production timestamped sources in order:

1. `001`–`018` and `20261223130829_fix_invoice_cancellation_trim.sql`.
2. `20261223142616_grant_authenticated_table_access.sql` — reconstructed from the verified production privilege snapshot (53 core tables receive CRUD grants; `currencies` remains read-only; no default privileges are changed).
3. `20261224105322_revoke_public_rls_auto_enable.sql` — safe conditional source; no-ops before the event-trigger function exists on clean installs and is already applied in production.
4. `20261224144252_019_cash_bank_ledger.sql` and `20261224144300_020_returns_warehouse_cash_bank_integration.sql`.
5. `20261226000400_prod_019_020_compatibility_and_remediation.sql`.
6. `20261227000100_restore_rls_auto_enable_event_trigger.sql` — restores the existing `ensure_rls` event trigger for fresh installs and verifies/re-enables it safely on production.
7. `20261227000200_fix_businesses_select_policy.sql` — removes the unnecessary creator fallback so active membership is the sole authority for reading a business row.
8. `20261227000300_restore_tenant_storage_policies.sql` — reasserts RPC-only writes on all 11 extended ledger/inventory tables and restores all four tenant-isolated private Storage policies after a public-schema restore.
9. `20261227000400_optimize_rls_auth_initplans.sql` — wraps auth.uid/auth.jwt calls in statement-level subqueries for the RLS policies flagged by the performance advisor.

Production already records `20261224105322_revoke_public_rls_auto_enable`. The executable source in `supabase/migrations/` is now conditional and safely no-ops on a clean install before the function exists; the original non-conditional SQL remains archived. Migration `20261227000100` creates/verifies the event trigger and applies the revoke.

Migrations `20261226000100`–`00300` are archived historical attempts and are not executable migrations. Never move them back into `supabase/migrations/`.

The original SQL source for production migration `20261223142616` was absent from the available branches. The tracked file reconstructs its observed production effect from the verified live grant list, is safe to re-run, and is already recorded in production migration history.
