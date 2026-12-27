# Archived OpenBiz migrations

The three files in this directory are historical implementation attempts and are **not executable release migrations**.

For databases that already have the canonical 019 and 020 schema installed, use only:

- `supabase/migrations/20261226000400_prod_019_020_compatibility_and_remediation.sql`

Do not move these archived files back into `supabase/migrations` or apply them to production. They created incompatible/parallel schema assumptions and were superseded by migration 00400.

The canonical source migrations 019 and 020 have been restored to `supabase/migrations` under their production timestamp versions so fresh local/staging environments can reproduce the deployed schema.
