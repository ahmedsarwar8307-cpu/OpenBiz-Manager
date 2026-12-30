# Production Snapshot Restore Rehearsal

This workflow performs a read-only snapshot of the OpenBiz production project and
restores that snapshot into a disposable GitHub-hosted local Supabase stack.
It does not deploy, run migrations against production, or write to production.

## Required repository secrets

Configure these under **GitHub → Settings → Secrets and variables → Actions**:

- `OPENBIZ_PRODUCTION_DB_URL`: PostgreSQL connection URI for the OpenBiz production project. Use a connection mode that supports `pg_dump` and `psql`; do not use a transaction-mode pooler URI.
- `OPENBIZ_PRODUCTION_SUPABASE_URL`: exactly `https://dhrssqtmeeisybppummr.supabase.co`.
- `OPENBIZ_PRODUCTION_SERVICE_ROLE_KEY`: the production service-role key, used only by the temporary runner to read private Storage objects.

Never commit these values, put them in workflow YAML, or send them in chat. The database URI contains a database password. The service-role key grants privileged access and must remain a GitHub Actions secret.

## What the workflow does

1. Checks that all three secrets exist and that the Supabase URL matches the approved OpenBiz production project.
2. Starts a disposable local Supabase stack on a GitHub-hosted runner and applies the repository's canonical migrations.
3. Takes a custom-format dump of the production `public` schema and verifies its archive checksum.
4. Exports only Auth user UUIDs and their membership counts. It does not export password hashes, identities, refresh tokens, recovery tokens, or session data.
5. Checks that every production membership references an existing Auth user, restores the public-schema dump locally, and verifies that the restored membership rows still map to the source Auth UUIDs with matching counts.
6. Downloads the three private Storage buckets to the temporary runner, verifies the local archive checksums, restores those objects into local Storage, and verifies the restored copies. The production buckets are never changed.
7. Runs PostgreSQL/RLS compatibility tests against the restored snapshot.
8. Stops the local stack and removes the temporary snapshot files. No workflow artifact is uploaded or retained.

## Important scope limits

- The production database connection is used only by `pg_dump`, read-only Auth mapping queries, and read-only consistency checks.
- The production Supabase service-role key is used only to list and download private Storage objects.
- The workflow does not call production Auth administration APIs, change user credentials, or create users.
- This is an Auth-to-membership UUID mapping verification, not a backup/restore of Auth credentials. A separate Auth recovery and login test remains a release acceptance item.
- Snapshot data exists temporarily on the GitHub-hosted runner. Do not run until the three secrets are configured and the owner approves that temporary processing (approval has been recorded in the project conversation).
- The workflow is deliberately not triggered by normal pushes or pull requests. Once secrets are configured, the owner must confirm readiness; a dedicated trigger file will then be committed to the release branch to start the one-time rehearsal.
- No Vercel project is created or modified by this workflow.
