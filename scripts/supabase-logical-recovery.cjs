#!/usr/bin/env node
"use strict";

// Guarded, local-only Supabase logical backup/restore helper.
// It has no default connection target and never accepts a password/URL on argv.
// Production export requires an explicit operator authorization flag plus a
// read-only backup_reader service; restore is restricted to a disposable
// loopback PostgreSQL 17 database.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const OPTIONAL_COUNT_TABLES = Object.freeze([
  ["public", "player_progression"],
  ["public", "player_progression_events"],
  ["private", "daily_puzzle_catalog"],
  ["private", "daily_puzzle_assignments"],
  ["private", "player_progression_lesson_catalog"],
  ["private", "lesson_task_catalog"],
  ["private", "lesson_task_assignments"],
  ["private", "lesson_verification_capabilities"],
  ["supabase_migrations", "schema_migrations"]
]);
const ALLOWED_SERVICE_KEYS = new Set(["host", "port", "dbname", "user", "sslmode", "sslrootcert"]);
const BACKUP_PREFLIGHT_SQL = `
SELECT jsonb_build_object(
  'sourceRole', jsonb_build_object(
    'role', current_user,
    'superuser', r.rolsuper,
    'bypassRls', r.rolbypassrls,
    'readAllDataMember', pg_has_role(current_user, 'pg_read_all_data', 'member'),
    'defaultTransactionReadOnly', current_setting('default_transaction_read_only')
  ),
  'relations', jsonb_build_object(
    'storage.objects', to_regclass('storage.objects') IS NOT NULL,
    ${OPTIONAL_COUNT_TABLES.map(([schema, table]) => `'${schema}.${table}', to_regclass('${schema}.${table}') IS NOT NULL`).join(",\n    ")}
  )
)::text
FROM pg_catalog.pg_roles r
WHERE r.rolname = current_user;
`;
const SNAPSHOT_SQL = `
SELECT jsonb_build_object(
  'serverVersionNum', current_setting('server_version_num')::integer,
  'database', current_database(),
  'extensions', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('name', extname, 'version', extversion) ORDER BY extname)
    FROM pg_catalog.pg_extension
  ), '[]'::jsonb),
  'roles', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'name', rolname, 'login', rolcanlogin, 'superuser', rolsuper,
      'createdb', rolcreatedb, 'createrole', rolcreaterole,
      'replication', rolreplication, 'bypassRls', rolbypassrls,
      'inherit', rolinherit
    ) ORDER BY rolname)
    FROM pg_catalog.pg_roles WHERE rolname !~ '^pg_'
  ), '[]'::jsonb),
  'roleMemberships', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'role', granted.rolname, 'member', member.rolname, 'adminOption', m.admin_option
    ) ORDER BY granted.rolname, member.rolname)
    FROM pg_catalog.pg_auth_members m
    JOIN pg_catalog.pg_roles granted ON granted.oid = m.roleid
    JOIN pg_catalog.pg_roles member ON member.oid = m.member
    WHERE granted.rolname !~ '^pg_' AND member.rolname !~ '^pg_'
  ), '[]'::jsonb),
  'counts', jsonb_build_object(
    'auth.users', (SELECT count(*) FROM auth.users),
    'public.profiles', (SELECT count(*) FROM public.profiles),
    'profiles.rating_sum', (SELECT COALESCE(sum(rating), 0)::numeric FROM public.profiles),
    'profiles.rating_min', (SELECT min(rating) FROM public.profiles),
    'profiles.rating_max', (SELECT max(rating) FROM public.profiles),
    'public.friend_requests', (SELECT count(*) FROM public.friend_requests),
    'public.game_challenges', (SELECT count(*) FROM public.game_challenges),
    'public.social_notifications', (SELECT count(*) FROM public.social_notifications),
    'public.matchmaking_queue', (SELECT count(*) FROM public.matchmaking_queue),
    'storage.objects_present', to_regclass('storage.objects') IS NOT NULL,
    'storage.objects_count', NULL
  ),
  'objectCounts', jsonb_build_object(
    'relations', (SELECT count(*) FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')),
    'functions', (SELECT count(*) FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'),
    'rlsRelations', (SELECT count(*) FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        AND c.relkind IN ('r', 'p') AND c.relrowsecurity),
    'policies', (SELECT count(*) FROM pg_catalog.pg_policies),
    'triggers', (SELECT count(*) FROM pg_catalog.pg_trigger WHERE NOT tgisinternal)
  )
);
`;

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const [rawKey, inlineValue] = arg.slice(2).split(/=(.*)/s, 2);
    const key = rawKey.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (inlineValue !== undefined) options[key] = inlineValue;
    else if (rest[i + 1] && !rest[i + 1].startsWith("--")) options[key] = rest[++i];
    else options[key] = true;
  }
  return { mode, options };
}

function parseServiceFile(contents, serviceName) {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(serviceName || "")) throw new Error("Invalid libpq service name.");
  let section = null;
  const services = new Map();
  for (const sourceLine of String(contents).split(/\r?\n/)) {
    const line = sourceLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      section = header[1].trim();
      if (!services.has(section)) services.set(section, {});
      continue;
    }
    if (!section) throw new Error("Invalid libpq service file: key outside a service section.");
    const pair = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!pair) throw new Error("Invalid libpq service file entry.");
    const key = pair[1].toLowerCase();
    if (key === "password" || key === "passfile") throw new Error("Keep passwords out of the service file; use the interactive libpq prompt.");
    if (!ALLOWED_SERVICE_KEYS.has(key)) {
      throw new Error(`Unsupported libpq service option '${key}'; only host, port, dbname, user, sslmode and sslrootcert are allowed.`);
    }
    if (Object.hasOwn(services.get(section), key)) throw new Error(`Duplicate libpq service option '${key}'.`);
    services.get(section)[key] = pair[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  const service = services.get(serviceName);
  if (!service) throw new Error(`Service '${serviceName}' is not defined.`);
  for (const key of ["host", "port", "dbname", "user"]) {
    if (!service[key]) throw new Error(`Service '${serviceName}' is missing ${key}.`);
  }
  return service;
}

function validateSourceService(service, projectRef) {
  if (!/^[a-z0-9]{20}$/.test(projectRef || "")) throw new Error("Production project ref must be explicitly supplied.");
  if (service.dbname !== "postgres") throw new Error("Source service must target the Supabase postgres database.");
  if (String(service.sslmode || "").toLowerCase() !== "verify-full") {
    throw new Error("Source service must validate both the TLS certificate chain and endpoint hostname (sslmode=verify-full).");
  }
  if (service.options) throw new Error("Source service must not override PostgreSQL session options.");
  const host = String(service.host).toLowerCase();
  const direct = host === `db.${projectRef}.supabase.co`;
  const pooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host);
  if (!direct && !pooler) throw new Error("Source host is not a recognized Supabase database endpoint.");
  const expectedUser = direct ? "backup_reader" : `backup_reader.${projectRef}`;
  if (service.user !== expectedUser) throw new Error("Source service must use the project's dedicated backup_reader role for this endpoint type.");
  return { host, user: service.user, dbname: service.dbname, port: service.port };
}

function validateLocalService(service) {
  const host = String(service.host).toLowerCase().replace(/^\[|\]$/g, "");
  if (!new Set(["127.0.0.1", "::1"]).has(host)) throw new Error("Restore target must use the literal loopback address 127.0.0.1 or ::1; hostnames and remote targets are forbidden.");
  if (!/^postgres(?:ql)?$/i.test(service.dbname)) throw new Error("Local service must use postgres as its maintenance database.");
  return { host, user: service.user, dbname: service.dbname, port: service.port };
}

function assertReadOnlySourceRole(evidence, expectedRole) {
  if (evidence.role !== expectedRole
      || evidence.superuser
      || !evidence.bypassRls
      || !evidence.readAllDataMember
      || !/^on$/i.test(String(evidence.defaultTransactionReadOnly))) {
    throw new Error("The source role is not the expected non-superuser backup_reader with read-all, RLS-bypass and read-only-by-default properties; no dump was started.");
  }
  return true;
}

function isPathInside(candidate, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function hasGitAncestor(candidate) {
  let directory = path.resolve(candidate);
  while (true) {
    if (fs.existsSync(path.join(directory, ".git"))) return true;
    const parent = path.dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

function validateEncryptedDestination(destination, repositoryRoot, confirmEncrypted) {
  if (!confirmEncrypted) throw new Error("Explicitly confirm the destination is on encrypted local storage.");
  if (!path.isAbsolute(destination)) throw new Error("Backup destination must be an absolute local path.");
  let resolved = path.resolve(destination);
  try { resolved = fs.realpathSync(resolved); }
  catch { throw new Error("Encrypted destination must exist and resolve to a local directory."); }
  if (process.platform === "win32" && (!/^[A-Za-z]:\\/.test(resolved) || /^\\\\/.test(resolved))) {
    throw new Error("Backup destination must be on a local drive, not a network/UNC path.");
  }
  if (isPathInside(resolved, repositoryRoot) || hasGitAncestor(resolved)) throw new Error("Backup destination must be outside every project checkout.");
  if (/(?:onedrive|dropbox|google drive|icloud)/i.test(resolved)
      || /(?:^|[\\/])\.codex[\\/]worktrees(?:[\\/]|$)/i.test(resolved)) {
    throw new Error("Backup destination must not be a synced folder or worktree.");
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error("Encrypted destination directory must already exist.");
  return resolved;
}

function buildDumpArgs(serviceName, outputPath) {
  return ["--dbname", `service=${serviceName}`, "--format=custom", "--compress=6", "--file", outputPath, "--password"];
}

function buildRestoreArgs(serviceName, databaseName, archivePath) {
  return ["--dbname", `service=${serviceName} dbname=${databaseName}`, "--exit-on-error", "--single-transaction", "--no-owner", archivePath];
}

function quoteIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function makeRoleStubSql(roles) {
  const names = [...new Set((roles || []).map((role) => role.name).filter((name) => name && !String(name).startsWith("pg_")))];
  return names.map((name) => `CREATE ROLE ${quoteIdentifier(name)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;`).join("\n");
}

function compareSnapshots(source, restored, { compareRoleDefinitions = false } = {}) {
  const differences = [];
  for (const section of ["counts", "objectCounts"]) {
    if (JSON.stringify(source[section]) !== JSON.stringify(restored[section])) differences.push(`${section} mismatch`);
  }
  if (JSON.stringify(source.extensions) !== JSON.stringify(restored.extensions)) differences.push("extension/version mismatch");
  const restoredRoles = new Set((restored.roles || []).map((role) => role.name));
  const missingRoles = (source.roles || []).map((role) => role.name).filter((name) => !restoredRoles.has(name));
  if (missingRoles.length) differences.push(`role names missing (${missingRoles.length})`);
  if (compareRoleDefinitions && JSON.stringify(source.roles) !== JSON.stringify(restored.roles)) differences.push("role definitions changed");
  if (compareRoleDefinitions && JSON.stringify(source.roleMemberships) !== JSON.stringify(restored.roleMemberships)) differences.push("role memberships changed");
  if (compareRoleDefinitions && JSON.stringify(source.sourceRole) !== JSON.stringify(restored.sourceRole)) differences.push("backup role evidence changed");
  return differences;
}

function sanitizeError(message) {
  return String(message || "operation failed")
    .replace(/postgres(?:ql)?:\/\/[^\s@]+:[^\s@]+@[^\s]+/gi, "[database URL redacted]")
    .replace(/(password\s*[=:]\s*)[^\s]+/gi, "$1[redacted]");
}

function safeChildEnv(sourceEnv) {
  const allowed = new Set([
    "PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOME",
    "LANG", "SSL_CERT_FILE", "SSL_CERT_DIR", "PGSERVICEFILE", "PGSSLROOTCERT", "PGSSLCRL"
  ].map((key) => key.toUpperCase()));
  const result = {};
  for (const [key, value] of Object.entries(sourceEnv || {})) {
    if (allowed.has(key.toUpperCase())) result[key] = value;
  }
  return result;
}

function run(command, args, { stdio = "inherit", env = process.env } = {}) {
  const childEnv = safeChildEnv(env);
  const result = spawnSync(command, args, { stdio, shell: false, windowsHide: true, env: childEnv });
  if (result.error) throw new Error(`${command} unavailable: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
  return result;
}

function getToolVersions() {
  const versions = {};
  for (const tool of ["pg_dump", "pg_restore", "psql", "createdb"]) {
    const result = spawnSync(tool, ["--version"], { encoding: "utf8", shell: false, windowsHide: true, env: safeChildEnv(process.env) });
    if (result.error || result.status !== 0) versions[tool] = null;
    else versions[tool] = (result.stdout || "").trim();
  }
  return versions;
}

function requireTools() {
  const versions = getToolVersions();
  const missing = Object.entries(versions).filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new Error(`Missing local PostgreSQL tools: ${missing.join(", ")}. No network or production call was attempted.`);
  const majors = Object.values(versions).map((value) => Number(value.match(/\b(\d+)\./)?.[1]));
  if (majors.some((major) => !Number.isFinite(major)) || new Set(majors).size !== 1 || majors[0] !== 17) {
    throw new Error(`pg_dump, pg_restore, psql, and createdb must all be PostgreSQL 17 tools; observed: ${Object.values(versions).join("; ")}`);
  }
  return versions;
}

function serviceFromFile(filePath, serviceName) {
  if (!path.isAbsolute(filePath) || !fs.existsSync(filePath)) throw new Error("Supply an existing absolute PGSERVICEFILE path.");
  if (hasGitAncestor(filePath) || /(?:onedrive|dropbox|google drive|icloud)/i.test(filePath)) {
    throw new Error("Keep the password-free libpq service file outside repositories and synced folders.");
  }
  return parseServiceFile(fs.readFileSync(filePath, "utf8"), serviceName);
}

function serviceEnv(filePath) {
  return { ...process.env, PGSERVICEFILE: filePath };
}

function runQueryJson(serviceName, serviceFile, sql, outputPath, databaseName) {
  try { fs.rmSync(outputPath, { force: true }); } catch {}
  const dbname = databaseName ? `service=${serviceName} dbname=${databaseName}` : `service=${serviceName}`;
  try {
    run("psql", ["--no-psqlrc", "--set=ON_ERROR_STOP=1", "--quiet", "--tuples-only", "--no-align", "--password", "--output", outputPath, "--dbname", dbname, "--command", sql], { env: serviceEnv(serviceFile) });
    return JSON.parse(fs.readFileSync(outputPath, "utf8").trim());
  } finally {
    try { fs.rmSync(outputPath, { force: true }); } catch {}
  }
}

function assertWindowsBitLocker(destinationPath) {
  if (process.platform !== "win32") throw new Error("This prepared runner can verify encrypted storage only on Windows with BitLocker; no export/restore was attempted.");
  const mount = path.parse(path.resolve(destinationPath)).root.replace(/\\$/, "");
  const ps = "$ErrorActionPreference='Stop';" +
    `$v=Get-BitLockerVolume -MountPoint '${mount.replace(/'/g, "''")}';` +
    "if ([string]$v.VolumeStatus -eq 'FullyEncrypted' -and [string]$v.ProtectionStatus -eq 'On') { exit 0 } else { exit 3 }";
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { stdio: "ignore", shell: false, windowsHide: true, env: safeChildEnv(process.env) });
  if (result.error || result.status !== 0) throw new Error("Destination volume is not verifiably BitLocker-encrypted with protection on.");
}

function lockDirectoryAcl(directory) {
  if (process.platform !== "win32") return;
  const who = spawnSync("whoami.exe", [], { encoding: "utf8", shell: false, windowsHide: true, env: safeChildEnv(process.env) });
  if (who.error || who.status !== 0) throw new Error("Could not determine current Windows account for backup ACL.");
  const identity = who.stdout.trim();
  run("icacls.exe", [directory, "/inheritance:r", "/grant:r", `${identity}:(OI)(CI)F`, "NT AUTHORITY\\SYSTEM:(OI)(CI)F"]);
}

function buildSnapshotSql(relations) {
  const countPairs = [`'storage.objects_count', ${relations["storage.objects"] ? "(SELECT count(*)::text FROM storage.objects)" : "NULL::text"}`];
  for (const [schema, table] of OPTIONAL_COUNT_TABLES) {
    const key = `${schema}.${table}`;
    const count = relations[key]
      ? `(SELECT count(*)::text FROM ${quoteIdentifier(schema)}.${quoteIdentifier(table)})`
      : "NULL::text";
    countPairs.push(`'${key}', ${count}`);
  }
  const base = SNAPSHOT_SQL.trim().replace(/;$/, "");
  return `WITH base AS (${base})\nSELECT jsonb_set(base.snapshot, '{counts}', base.snapshot->'counts' || jsonb_build_object(${countPairs.join(", ")}), true)::text\nFROM base AS base(snapshot);`;
}

function collectSnapshot(serviceName, serviceFile, outputPath, databaseName, preflight) {
  const sourceCheck = preflight || runQueryJson(serviceName, serviceFile, BACKUP_PREFLIGHT_SQL, `${outputPath}.preflight`, databaseName);
  const snapshot = runQueryJson(serviceName, serviceFile, buildSnapshotSql(sourceCheck.relations), outputPath, databaseName);
  snapshot.sourceRole = sourceCheck.sourceRole;
  return snapshot;
}

function timestampName() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(filePath, "r");
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function snapshotPath(directory, suffix) {
  return path.join(directory, `.nchess-${suffix}-${process.pid}.tmp`);
}

function runBackup(options) {
  if (options.authorizeReadOnlyProductionBackup !== true) throw new Error("Missing --authorize-read-only-production-backup. This flag is required after separate owner approval.");
  if (options.confirmWriteFreeze !== true) throw new Error("Confirm application writes are frozen for the snapshot and dump window.");
  if (options.confirmEncryptedDestination !== true) throw new Error("Confirm the destination is local encrypted storage.");
  const projectRef = options.projectRef;
  const serviceName = options.sourceService;
  const serviceFile = options.serviceFile;
  if (!serviceName || !serviceFile || !options.destination) throw new Error("Backup requires --source-service, --service-file and --destination.");
  const service = serviceFromFile(serviceFile, serviceName);
  const identity = validateSourceService(service, projectRef);
  const destination = validateEncryptedDestination(options.destination, ROOT, true);
  assertWindowsBitLocker(destination);
  assertWindowsBitLocker(os.tmpdir());
  const versions = requireTools();
  const preflight = runQueryJson(serviceName, serviceFile, BACKUP_PREFLIGHT_SQL, snapshotPath(os.tmpdir(), "source-preflight"));
  const sourceRole = preflight.sourceRole;
  const expectedSourceRole = identity.host === `db.${projectRef}.supabase.co` ? "backup_reader" : `backup_reader.${projectRef}`;
  assertReadOnlySourceRole(sourceRole, expectedSourceRole);
  const backupDir = path.join(destination, `nchess-recovery-${timestampName()}`);
  fs.mkdirSync(backupDir, { recursive: false });
  try { lockDirectoryAcl(backupDir); }
  catch (error) { throw new Error(`Backup folder ACL could not be restricted; stop and secure/remove only this empty folder. ${sanitizeError(error.message)}`); }
  const pre = collectSnapshot(serviceName, serviceFile, snapshotPath(backupDir, "source-before"), undefined, preflight);
  const sourceMajor = Math.floor(Number(pre.serverVersionNum) / 10000);
  const dumpMajor = Number(versions.pg_dump.match(/\b(\d+)\./)?.[1]);
  if (!sourceMajor || dumpMajor < sourceMajor) throw new Error(`pg_dump ${dumpMajor} is not new enough for source PostgreSQL ${sourceMajor}.`);
  const archive = path.join(backupDir, `nchess-production-${timestampName()}.dump`);
  run("pg_dump", buildDumpArgs(serviceName, archive), { env: serviceEnv(serviceFile) });
  const tocPath = path.join(backupDir, "archive-toc.txt");
  run("pg_restore", ["--list", "--file", tocPath, archive]);
  const postflight = runQueryJson(serviceName, serviceFile, BACKUP_PREFLIGHT_SQL, snapshotPath(backupDir, "source-postflight"));
  const post = collectSnapshot(serviceName, serviceFile, snapshotPath(backupDir, "source-after"), undefined, postflight);
  const sourceDrift = compareSnapshots(pre, post, { compareRoleDefinitions: true });
  const manifest = {
    format: 1,
    createdAt: new Date().toISOString(),
    sourceProjectRef: projectRef,
    sourceEndpoint: { host: identity.host, user: identity.user, database: identity.dbname, port: identity.port },
    pgDumpVersion: versions.pg_dump,
    sourceRoleEvidence: {
      role: sourceRole.role,
      superuser: sourceRole.superuser,
      bypassRls: sourceRole.bypassRls,
      readAllDataMember: sourceRole.readAllDataMember,
      defaultTransactionReadOnly: sourceRole.defaultTransactionReadOnly
    },
    sourceSnapshot: post,
    sourceSnapshotBefore: pre,
    sourceSnapshotAfter: post,
    sourceDrift,
    archive: path.basename(archive),
    archiveBytes: fs.statSync(archive).size,
    archiveSha256: hashFile(archive),
    scope: "complete database logical archive including auth/storage database schemas and metadata; excludes Storage object bytes, cluster role passwords, and Supabase platform configuration",
    restoreVerified: false
  };
  fs.writeFileSync(path.join(backupDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  if (sourceDrift.length) throw new Error(`Backup was created but source changed during the capture window (${sourceDrift.join(", ")}); manifest marks it non-consistent. Keep it quarantined and do not use it as a recovery point.`);
  console.log(JSON.stringify({ status: "ARCHIVE_CREATED_NOT_RESTORE_VERIFIED", directory: backupDir, archiveBytes: manifest.archiveBytes, archiveSha256: manifest.archiveSha256, storageObjectCount: post.counts["storage.objects_count"] ?? "not captured", restoreVerified: false }));
}

function localDatabaseName() {
  return `nchess_recovery_${timestampName().toLowerCase().replace(/[^a-z0-9_]/g, "_")}_${crypto.randomBytes(3).toString("hex")}`;
}

function runRestore(options) {
  if (options.authorizeLocalRestore !== true || options.confirmDisposableLocalServer !== true || options.confirmLocalDataEncrypted !== true) {
    throw new Error("Restore requires explicit disposable-loopback, local-only, encrypted-target confirmations.");
  }
  if (!options.serviceFile || !options.localService || !options.backupDirectory) throw new Error("Restore requires --service-file, --local-service and --backup-directory.");
  const local = serviceFromFile(options.serviceFile, options.localService);
  validateLocalService(local);
  const versions = requireTools();
  const backupDir = validateEncryptedDestination(options.backupDirectory, ROOT, true);
  assertWindowsBitLocker(backupDir);
  assertWindowsBitLocker(os.tmpdir());
  const manifestPath = path.join(backupDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (typeof manifest.archive !== "string" || path.basename(manifest.archive) !== manifest.archive) {
    throw new Error("Backup manifest archive name must be a local basename; path traversal is forbidden.");
  }
  const archive = path.join(backupDir, manifest.archive);
  if (!fs.existsSync(archive) || hashFile(archive) !== manifest.archiveSha256) throw new Error("Archive is missing or its SHA-256 does not match the manifest.");
  if (manifest.sourceDrift?.length) throw new Error("Refusing restore from a source capture that changed during backup.");
  if (Math.floor(Number(manifest.sourceSnapshot.serverVersionNum) / 10000) !== 17) throw new Error("This isolated restore runner is limited to PostgreSQL 17 source backups.");
  const tocPath = path.join(os.tmpdir(), `nchess-recovery-toc-${process.pid}-${crypto.randomBytes(3).toString("hex")}.txt`);
  try { run("pg_restore", ["--list", "--file", tocPath, archive]); }
  finally { try { fs.rmSync(tocPath, { force: true }); } catch {} }
  const targetStorage = runQueryJson(options.localService, options.serviceFile,
    "SELECT jsonb_build_object('dataDirectory', current_setting('data_directory'), 'serverAddress', inet_server_addr()::text)::text;",
    snapshotPath(os.tmpdir(), "local-data-dir"));
  if (!new Set(["127.0.0.1", "::1"]).has(targetStorage.serverAddress)) {
    throw new Error("The restore server reports a non-loopback network address; no local database was created.");
  }
  assertWindowsBitLocker(targetStorage.dataDirectory);
  const dbName = localDatabaseName();
  const maintenance = `service=${options.localService}`;
  run("createdb", ["--maintenance-db", maintenance, "--template=template0", "--owner", local.user, "--password", dbName], { env: serviceEnv(options.serviceFile) });
  const empty = runQueryJson(options.localService, options.serviceFile,
    "SELECT jsonb_build_object('serverVersionNum', current_setting('server_version_num')::integer, 'userRelations', (SELECT count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p','v','m','S','f')))::text;",
    snapshotPath(os.tmpdir(), "local-empty"), dbName);
  if (Math.floor(Number(empty.serverVersionNum) / 10000) !== 17 || Number(empty.userRelations) !== 0) {
    throw new Error("Restore target must be a fresh, empty PostgreSQL 17 database; created target was not restored.");
  }
  console.log(JSON.stringify({ status: "LOCAL_RESTORE_TARGET_CREATED", restoreDatabase: dbName, sourceProjectRef: manifest.sourceProjectRef }));
  const sourceRoles = manifest.sourceSnapshot.roles || [];
  const roleNames = runQueryJson(options.localService, options.serviceFile,
    "SELECT COALESCE(jsonb_agg(rolname), '[]'::jsonb)::text FROM pg_catalog.pg_roles;",
    snapshotPath(os.tmpdir(), "local-roles"));
  const existingRoles = new Set(roleNames.map((name) => name));
  const missingRoles = sourceRoles.filter((role) => !existingRoles.has(role.name));
  const stubSql = makeRoleStubSql(missingRoles);
  if (stubSql) run("psql", ["--no-psqlrc", "--set=ON_ERROR_STOP=1", "--single-transaction", "--password", "--dbname", maintenance, "--command", stubSql], { env: serviceEnv(options.serviceFile) });
  const memberships = manifest.sourceSnapshot.roleMemberships || [];
  const membershipSql = memberships.map((item) => `GRANT ${quoteIdentifier(item.role)} TO ${quoteIdentifier(item.member)};`).join("\n");
  const roleSetupSql = [stubSql, membershipSql].filter(Boolean).join("\n");
  if (roleSetupSql) run("psql", ["--no-psqlrc", "--set=ON_ERROR_STOP=1", "--single-transaction", "--password", "--dbname", maintenance, "--command", roleSetupSql], { env: serviceEnv(options.serviceFile) });
  run("pg_restore", buildRestoreArgs(options.localService, dbName, archive), { env: serviceEnv(options.serviceFile) });
  const restored = collectSnapshot(options.localService, options.serviceFile, snapshotPath(os.tmpdir(), "restored"), dbName);
  const differences = compareSnapshots(manifest.sourceSnapshot, restored);
  const storageObjects = manifest.sourceSnapshot.counts["storage.objects_count"];
  const databaseChecksPassed = differences.length === 0;
  const restoreEvidence = {
    format: 1,
    createdAt: new Date().toISOString(),
    status: differences.length ? "RESTORE_DIFFERENCES" : "DATABASE_RESTORE_CHECKS_PASSED_WITH_PLATFORM_LIMITATIONS",
    restoreDatabase: dbName,
    sourceProjectRef: manifest.sourceProjectRef,
    sourceArchiveSha256: manifest.archiveSha256,
    differences,
    databaseChecksPassed,
    sourceHadStorageObjects: storageObjects === undefined ? "unknown" : Number(storageObjects) > 0,
    storageObjectBytesRestored: false,
    rolePasswordsRestored: false,
    originalObjectOwnersRestored: false,
    platformSettingsRestored: false,
    fullProjectRecoveryVerified: false
  };
  const evidencePath = path.join(backupDir, `restore-verification-${dbName}.json`);
  fs.writeFileSync(evidencePath, `${JSON.stringify(restoreEvidence, null, 2)}\n`, { flag: "wx" });
  console.log(JSON.stringify({
    status: restoreEvidence.status,
    restoreDatabase: dbName,
    evidenceFile: path.basename(evidencePath),
    sourceProjectRef: manifest.sourceProjectRef,
    differences,
    matchingCoreCounts: differences.every((item) => !item.startsWith("counts mismatch")),
    extensionVersionsCompared: differences.every((item) => item !== "extension/version mismatch"),
    roleNamesCompared: differences.every((item) => !item.startsWith("role names missing")),
    sourceHadStorageObjects: storageObjects === undefined ? "unknown" : Number(storageObjects) > 0,
    storageObjectBytesRestored: false,
    rolePasswordsRestored: false,
    originalObjectOwnersRestored: false,
    platformSettingsRestored: false,
    databaseRestoreChecksPassed: databaseChecksPassed,
    fullProjectRecoveryVerified: false
  }));
  if (differences.length) throw new Error(`Restored database differs from source evidence: ${differences.join("; ")}`);
  if (Number(storageObjects) > 0) throw new Error("Database restore passed, but Storage object bytes were present and are outside this logical database backup; full recovery remains unverified.");
}

function printPlan() {
  console.log([
    "Offline-only plan; no database connection is made.",
    "Backup: direct PostgreSQL 17 pg_dump custom archive using the endpoint-appropriate dedicated backup_reader role; full database schemas/data including auth/storage metadata; encrypted local destination only.",
    "Restore: new loopback-only PostgreSQL 17 database on a verified encrypted volume; missing roles are NOLOGIN/least-privilege stubs; pg_restore is one transaction with ACLs retained but original ownership not restored.",
    "Storage object row count is compared; Storage object bytes are not in PostgreSQL. Any source Storage objects means full project restore is NOT verified.",
    "Excluded: role passwords/global role attributes, Supabase Auth/provider settings, API keys, Edge Functions, Realtime/platform configuration. Restore verification compares safe aggregate counts/object inventory, not row-by-row contents.",
    "A successful database restore is not proof of full Supabase project recovery."
  ].join("\n"));
}

function main(argv) {
  const { mode, options } = parseArgs(argv);
  if (mode === "--plan") return printPlan();
  if (mode === "--preflight") {
    const versions = getToolVersions();
    const missing = Object.entries(versions).filter(([, value]) => !value).map(([name]) => name);
    const majors = Object.values(versions).filter(Boolean).map((value) => Number(value.match(/\b(\d+)\./)?.[1]));
    const versionMatch = missing.length === 0 && majors.length === 4 && new Set(majors).size === 1 && majors[0] === 17;
    console.log(JSON.stringify({ status: missing.length || !versionMatch ? "BLOCKED_LOCAL_TOOLS" : "READY_FOR_EXPLICITLY_AUTHORIZED_OPERATION", tools: versions, missing, postgres17ToolsMatch: versionMatch, productionConnectionAttempted: false }));
    if (missing.length || !versionMatch) process.exitCode = 2;
    return;
  }
  if (mode === "--backup") return runBackup(options);
  if (mode === "--restore") return runRestore(options);
  throw new Error("Usage: node scripts/supabase-logical-recovery.cjs --plan | --preflight | --backup <guarded options> | --restore <guarded options>");
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(sanitizeError(error.message));
    process.exitCode = 1;
  }
}

module.exports = {
  BACKUP_PREFLIGHT_SQL,
  OPTIONAL_COUNT_TABLES,
  SNAPSHOT_SQL,
  buildDumpArgs,
  buildRestoreArgs,
  assertReadOnlySourceRole,
  buildSnapshotSql,
  collectSnapshot,
  compareSnapshots,
  isPathInside,
  makeRoleStubSql,
  parseArgs,
  parseServiceFile,
  safeChildEnv,
  quoteIdentifier,
  sanitizeError,
  validateEncryptedDestination,
  hasGitAncestor,
  hashFile,
  validateLocalService,
  validateSourceService
};
