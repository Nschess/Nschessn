# Supabase logical backup and isolated restore

This is a bounded recovery check for the existing Free-plan production project. It is not a full Supabase-project backup and does not authorize an export. Do not run `--backup` until the owner has explicitly approved the exact production project reference and an absolute, local, encrypted destination.

## What is and is not captured

The helper uses PostgreSQL 17 `pg_dump` custom format against the `postgres` database and includes database schemas/data, including `auth` and `storage` database metadata when the role can read them. It uses the dedicated `backup_reader` login and refuses to start the dump unless that session is non-superuser, has `BYPASSRLS` and `pg_read_all_data`, and has `default_transaction_read_only=on`. This is a broad, sensitive export role—not an immutable database-enforced read-only identity: PostgreSQL's default read-only setting can be changed by a session, and Supabase documents edge cases such as `pg_net` and large objects. The helper removes `PGOPTIONS`, does not run arbitrary SQL, and its only production statements are fixed `SELECT`s plus `pg_dump`; still, use this role for this bounded export only. It does not create or alter that role. PostgreSQL clients may take ordinary read locks while dumping. Freeze application writes during the capture window; the before/after aggregate drift check is not a substitute for that freeze and is not a row-by-row consistency proof.

The manifest records aggregate row counts for the known user/profile/social tables and, when present, progression events/snapshots, private Daily Puzzle and lesson assignment/catalog/capability tables, and migration history. These are counts only; no per-user identifiers or catalog solution fields are emitted. Large objects are not silently skipped: if present but unreadable to the export role, `pg_dump` must fail, and the archive must not be accepted.

Do not confuse this with a complete Supabase recovery point:

- Storage object rows/metadata are in the database archive, but uploaded object bytes are in Supabase-managed object storage and are not captured. If the aggregate `storage.objects` count is nonzero, the helper deliberately refuses to report full recovery verified.
- PostgreSQL database dumps do not contain cluster-global role passwords or every role attribute. The restore helper creates only missing, non-login, least-privilege role stubs so ACL references can resolve; it does not recreate privileged production identities or original object ownership. Existing roles are not modified.
- Supabase Auth provider configuration, URL/redirect settings, API keys, Edge Functions, Realtime/platform configuration, project settings and DNS/TLS are outside PostgreSQL and require a separately maintained owner runbook/export. Auth database rows are included, but that does not reproduce the Auth service configuration.
- Vault ciphertext, if present, is not useful as a complete secret recovery without the managed decryption key. Never export or print decrypted secrets.
- Restore validation compares safe aggregate counts, extension/version inventory, relation/function/RLS/policy/trigger counts, and role-name presence. It does not claim byte-for-byte equality of every row or restore Supabase-managed services.

The PostgreSQL 17 migration rehearsal previously passed in GitHub Actions run `37862094689`; that was a migration test with synthetic data, not a production backup/restore drill.

The no-credential guard regression is part of `npm run test:supabase-logical-recovery` and the static verification workflow. It checks offline command guards, endpoint/service-file restrictions, SQL read-only contracts, and archive/restore argument safety; it does not connect to Supabase or prove an actual database restore.

## Local-only preparation

These commands make no network/database connection:

```powershell
node .\scripts\supabase-logical-recovery.cjs --plan
node .\scripts\supabase-logical-recovery.cjs --preflight
```

The preflight reports the installed PostgreSQL client tools. It must show `pg_dump`, `pg_restore`, `psql`, and `createdb` all at major 17 before an operation. Missing tools are a local preparation blocker; do not replace them with Node-only or Node 24 checks.

## Approval and eventual capture

Before a live export, obtain one explicit approval that names (1) the production project reference, (2) the exact read-only logical export scope, and (3) an absolute local folder on a volume whose encryption is verified. Do not place the backup under a repository/worktree, OneDrive, Dropbox, Google Drive, iCloud, GitHub, CI artifacts, or any public service. The helper checks BitLocker and restricts the new backup directory ACL on Windows. It never accepts a password/connection URL on command line; PostgreSQL prompts interactively. Keep the service file free of passwords and tokens.

The operator must have already configured the official libpq service entry and a dedicated project backup role. The helper accepts only `host`, `port`, `dbname`, `user`, `sslmode`, and optional `sslrootcert` service-file keys; it rejects `hostaddr`, password/passfile keys, duplicate keys, and other libpq overrides so the validated hostname is the connection target. The source service must use `sslmode=verify-full`, validating both the certificate chain and endpoint hostname, and:

- `backup_reader` for the direct `db.<project-ref>.supabase.co` endpoint; or
- `backup_reader.<project-ref>` for a Supabase pooler endpoint.

The helper validates the project reference against the service username and endpoint form, validates the role properties with a read-only query, and validates the destination before it connects. Do not create or alter a database role as part of this procedure without separate authorization; if the approved role does not exist, stop and request the minimum owner-approved setup.

Supabase's documented setup for a custom export role requires production role/grant statements. That is a production database change and is intentionally not automated here. If `backup_reader` is not already present and configured, the workflow stops before dumping; obtain a separate explicit authorization for that one-time role setup or use an already approved export credential and revise the guard after review. Do not paste passwords into chat or save them in this repository.

After the exact approval and after scheduling a write freeze, the guarded command shape is:

```powershell
node .\scripts\supabase-logical-recovery.cjs --backup `
  --authorize-read-only-production-backup `
  --confirm-write-freeze `
  --confirm-encrypted-destination `
  --project-ref <approved-production-project-ref> `
  --service-file <absolute-path-to-password-free-libpq-service-file> `
  --source-service <named-libpq-service> `
  --destination <absolute-path-to-encrypted-local-folder>
```

The backup is not considered recoverable merely because the command creates an archive. Preserve the generated archive, SHA-256, aggregate manifest, and archive TOC under the encrypted folder. The manifest records `restoreVerified: false` until an isolated restore passes.

## Isolated restore verification

Use an already available disposable PostgreSQL 17 server bound only to literal loopback address `127.0.0.1` or `::1`, on a verified encrypted local volume. Do not install a service or open a network listener merely for convenience. The helper creates one unpredictable, fresh database; it never drops, resets, or overwrites an existing database. Restore runs in a single transaction with `ON_ERROR_STOP`, retains database ACL commands, and runs with `--no-owner` because the source's Supabase owner identities/passwords must not be recreated locally. Consequently, this check does not prove production owner/role equivalence. A failed transactional restore must leave the newly created target empty/rollback-safe; preserve the failure output for diagnosis and do not automatically retry against a different target.

After reviewing the archive manifest and local server identity, the guarded command shape is:

```powershell
node .\scripts\supabase-logical-recovery.cjs --restore `
  --authorize-local-restore `
  --confirm-disposable-local-server `
  --confirm-local-data-encrypted `
  --service-file <absolute-path-to-password-free-libpq-service-file> `
  --local-service <loopback-only-libpq-service-name> `
  --backup-directory <absolute-path-to-the-created-encrypted-backup-folder>
```

The generated database remains local for inspection and contains production data; restrict access and retain it only as long as necessary. The owner must remove that exact generated database and backup using their approved secure-retention policy after acceptance. Do not run a restore on the production or shared E2E project.

## Acceptance and recovery limits

Pass only when: the archive SHA-256 and TOC verify; the source pre/post snapshots have no drift; restore completes transactionally into a fresh loopback PostgreSQL 17 database; aggregate preservation counts and database object/extension inventories match; and the application-critical objects can be inspected locally. A nonzero Storage object count means object bytes remain missing. The helper cannot verify Supabase Auth provider/platform settings, DNS/TLS, service keys, Edge Functions or Realtime configuration. Those remain separate owner recovery items. Do not claim full-project recovery until every required managed-service item has its own verified backup/restore path.

This backup/restore procedure is independent from the release migration upgrade. Do not apply production migrations, repair migration history, deploy, or change Supabase configuration as part of it.
