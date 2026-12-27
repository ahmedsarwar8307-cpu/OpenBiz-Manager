# Archived OpenBiz migrations

The SQL files in this directory are historical implementation attempts or production-only hotfixes. They are **not executable clean-install migrations**.

## Superseded implementation migrations

- `20261226000100_phase1_restore_guards_and_customer_adjustments.sql`
- `20261226000200_phase2_warehouses_inventory_and_vendor_returns.sql`
- `20261226000300_phase3_cash_bank_and_reconciliation.sql`

These files are retained as history but must never be moved back into `supabase/migrations` or applied to the existing production database. They contain incompatible schema assumptions and parallel table families.

For the existing production 019/020 schema, use the canonical forward-only compatibility migration:

- `supabase/migrations/20261226000400_prod_019_020_compatibility_and_remediation.sql`

## Production-only RLS hotfix

- `20261224105322_revoke_public_rls_auto_enable.sql`

The original hotfix source assumed the custom `public.rls_auto_enable()` event-trigger function already existed. The safe conditional source is now restored at the same version in `supabase/migrations/20261224105322_revoke_public_rls_auto_enable.sql` (it no-ops on a clean install before the function exists). The original non-conditional source is retained here for history. The event-trigger setup is reproducibly handled by:

- `supabase/migrations/20261227000100_restore_rls_auto_enable_event_trigger.sql`

Do not reapply the archived hotfix to a clean database.

## Canonical production history restored

The executable migration directory now contains the timestamped source for production migrations 019 and 020, the reconstructed 20261223142616 authenticated-table grant migration based on the verified production privilege snapshot, and forward-only security/performance corrections 00400–00800. The RLS event-trigger migration restores the production guard for fresh installs and safely verifies the existing production trigger.
