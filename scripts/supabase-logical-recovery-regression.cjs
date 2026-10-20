#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const recovery = require("./supabase-logical-recovery.cjs");

const helperSource = fs.readFileSync(path.join(__dirname, "supabase-logical-recovery.cjs"), "utf8");
assert.equal((helperSource.match(/assertWindowsBitLocker\(os\.tmpdir\(\)\);/g) || []).length, 2,
  "both backup and restore must reject unencrypted OS temp paths before creating scratch files");
for (const mode of ["runBackup", "runRestore"]) {
  const start = helperSource.indexOf(`function ${mode}(`);
  const end = helperSource.indexOf("\nfunction ", start + 1);
  const body = helperSource.slice(start, end < 0 ? undefined : end);
  assert.ok(body.indexOf("assertWindowsBitLocker(os.tmpdir());") >= 0,
    `${mode} must require an encrypted temporary-filesystem volume`);
  assert.ok(body.indexOf("assertWindowsBitLocker(os.tmpdir());") < body.indexOf("runQueryJson("),
    `${mode} must validate temp encryption before any query/output artifact`);
}

const projectRef = "aecmlskxvhosslnbebui";
const direct = recovery.parseServiceFile([
  "[production]",
  `host=db.${projectRef}.supabase.co`,
  "port=5432",
  "dbname=postgres",
  "user=backup_reader",
  "sslmode=verify-full"
].join("\n"), "production");
const pooler = recovery.parseServiceFile([
  "[production]",
  "host=aws-0-us-east-1.pooler.supabase.com",
  "port=5432",
  "dbname=postgres",
  `user=backup_reader.${projectRef}`,
  "sslmode=verify-full"
].join("\n"), "production");

assert.equal(recovery.validateSourceService(direct, projectRef).user, "backup_reader");
assert.equal(recovery.validateSourceService(pooler, projectRef).user, `backup_reader.${projectRef}`);
assert.throws(() => recovery.parseServiceFile(`[x]\nhost=db.${projectRef}.supabase.co\nport=5432\ndbname=postgres\nuser=backup_reader\npassword=do-not-store`, "x"), /passwords out of the service file/i);
assert.throws(() => recovery.parseServiceFile(`[x]\nhost=db.${projectRef}.supabase.co\nhostaddr=203.0.113.7\nport=5432\ndbname=postgres\nuser=backup_reader\nsslmode=verify-full`, "x"), /unsupported libpq service option 'hostaddr'/i);
assert.throws(() => recovery.parseServiceFile(`[x]\nhost=db.${projectRef}.supabase.co\nhost=db.attacker.example\nport=5432\ndbname=postgres\nuser=backup_reader\nsslmode=verify-full`, "x"), /duplicate libpq service option 'host'/i);
assert.throws(() => recovery.validateSourceService({ ...direct, user: "postgres" }, projectRef), /backup_reader/i);
assert.throws(() => recovery.validateSourceService({ ...direct, dbname: "other" }, projectRef), /postgres database/i);
assert.throws(() => recovery.validateSourceService({ ...direct, sslmode: "require" }, projectRef), /verify-full/i);
assert.throws(() => recovery.validateSourceService({ ...direct, sslmode: "verify-ca" }, projectRef), /verify-full/i);
assert.throws(() => recovery.validateSourceService(direct, "wrongref"), /project ref/i);
assert.throws(() => recovery.validateSourceService({ ...pooler, host: "attacker.example" }, projectRef), /endpoint/i);
assert.equal(recovery.assertReadOnlySourceRole({
  role: `backup_reader.${projectRef}`,
  superuser: false,
  bypassRls: true,
  readAllDataMember: true,
  defaultTransactionReadOnly: "on"
}, `backup_reader.${projectRef}`), true);
assert.throws(() => recovery.assertReadOnlySourceRole({
  role: `backup_reader.${projectRef}`,
  superuser: true,
  bypassRls: true,
  readAllDataMember: true,
  defaultTransactionReadOnly: "on"
}, `backup_reader.${projectRef}`), /non-superuser/i);
assert.throws(() => recovery.assertReadOnlySourceRole({
  role: `backup_reader.${projectRef}`,
  superuser: false,
  bypassRls: true,
  readAllDataMember: true,
  defaultTransactionReadOnly: "off"
}, `backup_reader.${projectRef}`), /read-only-by-default/i);
assert.throws(() => recovery.validateLocalService({ host: "db.example.com", dbname: "postgres" }), /loopback address/i);
assert.throws(() => recovery.validateLocalService({ host: "localhost", dbname: "postgres" }), /literal loopback address/i);
assert.equal(recovery.validateLocalService({ host: "127.0.0.1", dbname: "postgres" }).host, "127.0.0.1");
assert.equal(recovery.validateLocalService({ host: "::1", dbname: "postgres" }).host, "::1");
assert.throws(() => recovery.validateLocalService({ host: "127.0.0.1", dbname: "production" }), /maintenance database/i);

const dumpArgs = recovery.buildDumpArgs("production", "C:\\secure\\backup.dump");
assert.deepEqual(dumpArgs.slice(0, 4), ["--dbname", "service=production", "--format=custom", "--compress=6"]);
assert.ok(dumpArgs.includes("--password"));
assert.ok(!dumpArgs.some((arg) => /postgres(?:ql)?:\/\/|secret|password=/i.test(arg)));
const restoreArgs = recovery.buildRestoreArgs("local", "nchess_recovery_1", "backup.dump");
assert.ok(restoreArgs.includes("--single-transaction"));
assert.ok(restoreArgs.includes("--exit-on-error"));
assert.ok(!restoreArgs.includes("--clean"));
assert.ok(!restoreArgs.includes("--no-acl"));
assert.ok(restoreArgs.includes("--no-owner"));

for (const sql of [recovery.SNAPSHOT_SQL, recovery.BACKUP_PREFLIGHT_SQL]) {
  assert.match(sql.trim(), /^SELECT\b/i);
  assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|CALL|DO|LOCK|GRANT|REVOKE)\b/i);
}
assert.match(recovery.SNAPSHOT_SQL, /storage\.objects_present/);
assert.match(recovery.BACKUP_PREFLIGHT_SQL, /pg_read_all_data/);
assert.match(recovery.BACKUP_PREFLIGHT_SQL, /default_transaction_read_only/);
assert.ok(recovery.OPTIONAL_COUNT_TABLES.some(([schema, table]) => schema === "private" && table === "daily_puzzle_assignments"));
assert.ok(recovery.OPTIONAL_COUNT_TABLES.some(([schema, table]) => schema === "private" && table === "lesson_task_assignments"));
assert.ok(recovery.OPTIONAL_COUNT_TABLES.some(([schema, table]) => schema === "public" && table === "player_progression_events"));
const snapshotSql = recovery.buildSnapshotSql({ "storage.objects": false, "private.daily_puzzle_assignments": false });
assert.match(snapshotSql, /^WITH base AS \(SELECT/i);
assert.match(snapshotSql, /'storage\.objects_count', NULL::text/);
assert.match(snapshotSql, /'private\.daily_puzzle_assignments', NULL::text/);
assert.doesNotMatch(snapshotSql, /FROM "private"\."daily_puzzle_assignments"/);
const presentSnapshotSql = recovery.buildSnapshotSql({ "storage.objects": true, "private.daily_puzzle_assignments": true });
assert.match(presentSnapshotSql, /FROM storage\.objects/);
assert.match(presentSnapshotSql, /FROM "private"\."daily_puzzle_assignments"/);
assert.doesNotMatch(presentSnapshotSql, /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|CALL|DO|LOCK|GRANT|REVOKE)\b/i);

const roleSql = recovery.makeRoleStubSql([{ name: "authenticated" }, { name: 'strange"role' }, { name: "pg_catalog" }]);
assert.match(roleSql, /CREATE ROLE "authenticated" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;/);
assert.match(roleSql, /CREATE ROLE "strange""role"/);
assert.doesNotMatch(roleSql, /pg_catalog|\sLOGIN\b|\sSUPERUSER\b|\sBYPASSRLS\b/i);

const baseline = {
  counts: { users: 4, "storage.objects_present": false, "storage.objects_count": null },
  objectCounts: { relations: 12, functions: 7, rlsRelations: 3, policies: 4, triggers: 2 },
  extensions: [{ name: "pgcrypto", version: "1.3" }],
  roles: [{ name: "authenticated" }, { name: "anon" }]
};
assert.deepEqual(recovery.compareSnapshots(baseline, structuredClone(baseline)), []);
assert.ok(recovery.compareSnapshots(baseline, { ...structuredClone(baseline), counts: { users: 3 } }).includes("counts mismatch"));
assert.ok(recovery.compareSnapshots(baseline, { ...structuredClone(baseline), extensions: [] }).includes("extension/version mismatch"));
assert.ok(recovery.compareSnapshots(baseline, { ...structuredClone(baseline), roles: [{ name: "anon" }] }).some((item) => item.startsWith("role names missing")));
assert.ok(recovery.compareSnapshots(baseline, { ...structuredClone(baseline), roles: [{ name: "authenticated", login: true }, { name: "anon" }] }, { compareRoleDefinitions: true }).includes("role definitions changed"));

const secretError = recovery.sanitizeError("connection postgresql://user:topsecret@host/db; password=hidden");
assert.doesNotMatch(secretError, /topsecret|hidden/);
const childEnv = recovery.safeChildEnv({ Path: "tool-path", SystemRoot: "win-root", PGPASSWORD: "hidden", SUPABASE_SERVICE_ROLE_KEY: "hidden", DATABASE_URL: "hidden", PGSERVICEFILE: "C:\\safe\\service.conf" });
assert.equal(childEnv.Path, "tool-path");
assert.equal(childEnv.SystemRoot, "win-root");
assert.equal(childEnv.PGSERVICEFILE, "C:\\safe\\service.conf");
assert.equal(childEnv.PGPASSWORD, undefined);
assert.equal(childEnv.SUPABASE_SERVICE_ROLE_KEY, undefined);
assert.equal(childEnv.DATABASE_URL, undefined);

const plan = require("node:child_process").spawnSync(process.execPath, [path.join(__dirname, "supabase-logical-recovery.cjs"), "--plan"], { encoding: "utf8" });
assert.equal(plan.status, 0);
assert.match(plan.stdout, /Offline-only plan/);
const unapprovedBackup = require("node:child_process").spawnSync(process.execPath, [path.join(__dirname, "supabase-logical-recovery.cjs"), "--backup"], { encoding: "utf8" });
assert.equal(unapprovedBackup.status, 1);
assert.match(unapprovedBackup.stderr, /Missing --authorize-read-only-production-backup/);
assert.doesNotMatch(unapprovedBackup.stderr, /productionConnectionAttempted.*true/i);
const falseConsentBackup = require("node:child_process").spawnSync(process.execPath, [path.join(__dirname, "supabase-logical-recovery.cjs"), "--backup", "--authorize-read-only-production-backup=false"], { encoding: "utf8" });
assert.equal(falseConsentBackup.status, 1);
assert.match(falseConsentBackup.stderr, /Missing --authorize-read-only-production-backup/);
const falseConsentRestore = require("node:child_process").spawnSync(process.execPath, [path.join(__dirname, "supabase-logical-recovery.cjs"), "--restore", "--authorize-local-restore=false"], { encoding: "utf8" });
assert.equal(falseConsentRestore.status, 1);
assert.match(falseConsentRestore.stderr, /Restore requires explicit disposable-loopback/);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nchess-recovery-test-"));
try {
  const hashInput = path.join(tempRoot, "hash-input.bin");
  fs.writeFileSync(hashInput, "offline test bytes");
  const expectedHash = require("node:crypto").createHash("sha256").update("offline test bytes").digest("hex");
  assert.equal(recovery.hashFile(hashInput), expectedHash);
  assert.throws(() => recovery.validateEncryptedDestination(tempRoot, process.cwd(), false), /explicitly confirm/i);
  assert.throws(() => recovery.validateEncryptedDestination(process.cwd(), process.cwd(), true), /outside every project checkout/i);
  assert.equal(recovery.validateEncryptedDestination(tempRoot, process.cwd(), true), path.resolve(tempRoot));
} finally {
  const resolved = path.resolve(tempRoot);
  if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) fs.rmSync(resolved, { recursive: true, force: true });
}

console.log("PASS: offline backup/restore guards, read-only SQL contracts, role checks, storage count, archive flags, and safe destination validation");
