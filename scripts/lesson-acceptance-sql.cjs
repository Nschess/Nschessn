#!/usr/bin/env node
/*
 * Repository-owned SQL executor for the guarded lesson acceptance runner.
 *
 * The only remote authorities used here are Supabase's linked-project CLI
 * `db query` surface (preferred when the official CLI login is available) or
 * the project-scoped Management API SQL endpoint. A database-write Management
 * API token is accepted only in the current process as SUPABASE_ACCESS_TOKEN
 * (or the explicit legacy alias SUPABASE_MANAGEMENT_TOKEN). Service-role REST
 * keys are deliberately not accepted for DDL. No SQL text or path is accepted
 * from the caller.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { migrationChain, approvedProjectRef } = require("./lesson-acceptance-runner.cjs");
const { assertApprovedE2EProject, describeNetworkError } = require("./e2e-config.cjs");

const root = path.resolve(__dirname, "..");
const migrationDirectory = path.join(root, "supabase", "migrations");
const allowedActions = new Set(["apply", "verify", "verify-absent", "verify-final", "verify-run-ledger"]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message, code = 2) {
  throw Object.assign(new Error(message), { status: "BLOCKED/ENVIRONMENT", exitCode: code });
}

function exactProject(projectRef) {
  const ref = String(projectRef || "").trim();
  if (!/^[a-z0-9]{20}$/.test(ref) || ref !== approvedProjectRef) fail("SQL executor target must be the approved non-production project.");
  const target = assertApprovedE2EProject({ E2E_SUPABASE_URL: `https://${ref}.supabase.co/` });
  if (target.projectRef !== approvedProjectRef) fail("SQL executor target registry check failed.");
  return target.projectRef;
}

function token() {
  const value = String(process.env.SUPABASE_ACCESS_TOKEN || process.env.SUPABASE_MANAGEMENT_TOKEN || "").trim();
  if (!value) fail("A database-write Supabase Management API token is required in the current process as SUPABASE_ACCESS_TOKEN; service-role REST keys cannot execute arbitrary DDL.");
  return value;
}

function findSupabaseCli() {
  if (String(process.env.NSCHESS_SQL_EXECUTOR_DISABLE_CLI || "") === "1") return null;
  const configured = String(process.env.SUPABASE_CLI_PATH || "").trim();
  if (configured && fs.existsSync(configured) && path.extname(configured).toLowerCase() === ".exe") return path.resolve(configured);

  const where = spawnSync(process.platform === "win32" ? "where.exe" : "which", [process.platform === "win32" ? "supabase.exe" : "supabase"], {
    encoding: "utf8",
    windowsHide: true,
    shell: false
  });
  if (where.status === 0) {
    const candidate = String(where.stdout || "").split(/\r?\n/).map((value) => value.trim()).find(Boolean);
    if (candidate && fs.existsSync(candidate)) return path.resolve(candidate);
  }

  // `npx supabase login` may leave the official CLI in npm's local npx
  // cache without placing it on PATH. Reuse only a package that identifies
  // itself as the official Supabase CLI and contains its platform binary.
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const cache = path.join(process.env.LOCALAPPDATA, "npm-cache", "_npx");
    if (fs.existsSync(cache)) {
      for (const directory of fs.readdirSync(cache, { withFileTypes: true }).filter((item) => item.isDirectory())) {
        const packageDirectory = path.join(cache, directory.name, "node_modules", "supabase");
        const packageFile = path.join(packageDirectory, "package.json");
        const binary = path.join(cache, directory.name, "node_modules", "@supabase", "cli-windows-x64", "bin", "supabase.exe");
        const platformPackage = path.join(cache, directory.name, "node_modules", "@supabase", "cli-windows-x64");
        try {
          const metadata = JSON.parse(fs.readFileSync(packageFile, "utf8"));
          if (metadata.name === "supabase" && fs.existsSync(binary) && fs.existsSync(platformPackage)) return binary;
        } catch {
          // Ignore incomplete npx cache entries and continue looking.
        }
      }
    }
  }
  return null;
}

function cliVersion(cliPath) {
  if (!cliPath) return null;
  const env = { ...process.env, SUPABASE_TELEMETRY_DISABLED: "1" };
  const result = spawnSync(cliPath, ["--version"], { cwd: root, env, encoding: "utf8", windowsHide: true, shell: false, timeout: 30000 });
  if (result.status !== 0) return null;
  const match = String(result.stdout || "").match(/\b\d+\.\d+\.\d+\b/);
  return match ? match[0] : null;
}

function authorizationMode(environment = process.env, cliPath = findSupabaseCli()) {
  if (String(environment.SUPABASE_ACCESS_TOKEN || environment.SUPABASE_MANAGEMENT_TOKEN || "").trim()) {
    return { kind: "management-token" };
  }
  if (cliPath && cliVersion(cliPath)) return { kind: "supabase-cli", path: cliPath };
  return null;
}

function linkedProjectRef() {
  const file = path.join(root, "supabase", ".temp", "project-ref");
  if (!fs.existsSync(file)) fail("Supabase CLI mode requires a linked project; supabase/.temp/project-ref is missing.");
  const ref = fs.readFileSync(file, "utf8").trim();
  if (ref !== approvedProjectRef) fail("Supabase CLI linked project is not the approved E2E project.");
  return ref;
}

function redactDiagnostic(value) {
  return String(value || "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer <redacted>")
    .replace(/(SUPABASE_(?:ACCESS_TOKEN|MANAGEMENT_TOKEN|SERVICE_ROLE_KEY|SECRET_KEY)|E2E_(?:PASSWORD|SECOND_PASSWORD))\s*[=:]\s*[^\s]+/gi, "$1=<redacted>")
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "<redacted-connection-string>")
    .replace(/\bsbp_[A-Za-z0-9._~-]+/g, "<redacted-token>")
    .replace(/\beyJ[A-Za-z0-9._~-]+/g, "<redacted-token>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function failureCategory(text, fallback = "EXECUTOR") {
  const value = String(text || "");
  if (/EACCES|ECONN|ENOTFOUND|network|fetch|dns|timed out|timeout/i.test(value)) return "NETWORK";
  if (/unauthori[sz]ed|forbidden|permission|access token|login required|database[-_]write|management api token|required in the current process/i.test(value)) return "AUTHORIZATION";
  if (/_tag["']?\s*:\s*["']Help|unknown command|invalid value|usage|flag/i.test(value)) return "CLI_USAGE";
  if (/syntax|42601|postgres|database|relation .* does not exist|query failed|sql/i.test(value)) return "DATABASE";
  if (/not found|could not start/i.test(value)) return "CLI";
  return fallback;
}

function executorError(message, fields = {}) {
  const error = new Error(redactDiagnostic(message));
  Object.assign(error, fields);
  error.category ||= failureCategory(message);
  return error;
}

function cliQueryArgs(filePath) {
  // `--linked` is the explicit v2 command contract for a remote Management API
  // query. `--agent yes` is required because CLI auto-detection can select the
  // human output path, which has historically emitted no JSON in non-interactive
  // shells. SQL is supplied through the supported --file flag so a migration
  // beginning with `--` cannot be parsed as a CLI option and no SQL text enters
  // the Windows process command line.
  return ["db", "query", "--linked", "--agent", "yes", "--output-format", "json", "--file", filePath];
}

function cliInvocation(cliPath, queryFile, environment = process.env) {
  const env = { ...environment, SUPABASE_TELEMETRY_DISABLED: "1" };
  delete env.SUPABASE_SECRET_KEY;
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  delete env.SUPABASE_ACCESS_TOKEN;
  delete env.SUPABASE_MANAGEMENT_TOKEN;
  return { executable: cliPath, args: cliQueryArgs(queryFile), stdin: null, cwd: root, env };
}

function executeCliInvocation(invocation) {
  const result = spawnSync(invocation.executable, invocation.args, {
    cwd: invocation.cwd,
    env: invocation.env,
    input: invocation.stdin,
    encoding: "utf8",
    windowsHide: true,
    shell: false,
    timeout: 20 * 60 * 1000
  });
  if (result.error) throw executorError(`Supabase CLI database query could not start: ${describeNetworkError(result.error)}`, { backend: "supabase-cli", category: failureCategory(result.error.message, "CLI_START"), exitCode: 1 });
  if (result.status !== 0) {
    const detail = redactDiagnostic(`${result.stderr || ""} ${result.stdout || ""}`);
    throw executorError(`Supabase CLI database query failed (${detail || "no diagnostic output"})`, { backend: "supabase-cli", category: failureCategory(detail, "CLI"), exitCode: Number.isInteger(result.status) ? result.status : 1 });
  }
  const payload = parseCliJsonOutput(result.stdout);
  if (!payload) {
    const detail = redactDiagnostic(result.stderr);
    throw executorError(`Supabase CLI database query returned no parseable JSON result (${detail || "stdout was empty"})`, { backend: "supabase-cli", category: "CLI_OUTPUT", exitCode: 1 });
  }
  return payload;
}

function parseCliJsonOutput(stdout) {
  const raw = String(stdout || "").trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* logs or an envelope may surround JSON */ }
  // Accept pretty-printed JSON while ignoring preceding CLI log lines.
  for (let start = 0; start < raw.length; start += 1) {
    if (raw[start] !== "{" && raw[start] !== "[") continue;
    try { return JSON.parse(raw.slice(start)); } catch { /* nested braces are tried below */ }
  }
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try { return JSON.parse(lines[index]); } catch { /* continue */ }
  }
  return null;
}

function cliQuery(projectRef, sql, readOnly) {
  const mode = authorizationMode();
  if (!mode || mode.kind !== "supabase-cli") fail("No reusable Supabase CLI authentication was found in the current process.");
  linkedProjectRef();
  if (readOnly && !/^\s*(select|with)\b/i.test(String(sql))) fail("Read-only CLI verification accepts only fixed SELECT/CTE queries.");
  const sqlBytes = Buffer.isBuffer(sql) ? sql : Buffer.from(String(sql), "utf8");
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nschess-sql-"));
  const queryFile = path.join(temporaryDirectory, "query.sql");
  // The directory is unique and the file is create-once. The mode is a
  // restrictive best-effort permission on POSIX and is retained for Windows
  // ACL-aware runtimes without changing the reviewed bytes.
  fs.writeFileSync(queryFile, sqlBytes, { encoding: null, flag: "wx", mode: 0o600 });
  const invocation = cliInvocation(mode.path, queryFile);
  try {
    return executeCliInvocation(invocation);
  } finally {
    try { fs.rmSync(temporaryDirectory, { recursive: true, force: true }); } catch { /* best-effort cleanup; the file contains only reviewed SQL */ }
  }
}

function assertReviewedBytes(entry, bytes) {
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== entry.sha256) fail(`Reviewed migration bytes changed: ${entry.name}`);
  return actual;
}

function entryFor(name) {
  const value = String(name || "");
  if (value.includes("/") || value.includes("\\") || value.includes("..") || path.basename(value) !== value) fail("Migration name must be a single allowlisted filename.");
  const entry = migrationChain.find((candidate) => candidate.name === value);
  if (!entry) fail(`Migration is not in the reviewed allowlist: ${value}`);
  const file = path.resolve(migrationDirectory, entry.name);
  if (!file.startsWith(`${migrationDirectory}${path.sep}`) || !fs.existsSync(file)) fail(`Allowlisted migration is missing: ${entry.name}`);
  // Hash and execute the same immutable byte buffer.  Reading the file a
  // second time after hashing would leave a small but real TOCTOU window in
  // which a changed migration could be executed under the old hash.
  const bytes = fs.readFileSync(file);
  const actual = assertReviewedBytes(entry, bytes);
  return { ...entry, path: file, sha256: actual, sql: bytes.toString("utf8") };
}

function runAssignmentIds(argv = []) {
  const ids = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== "--assignment-id") continue;
    const value = String(argv[index + 1] || "").trim();
    if (!uuidPattern.test(value)) fail("run-ledger verification requires valid assignment UUIDs.");
    ids.push(value.toLowerCase());
    index += 1;
  }
  const unique = [...new Set(ids)];
  if (unique.length === 0 || unique.length > 68 || unique.length !== ids.length) fail("run-ledger verification requires one to sixty-eight unique assignment UUIDs.");
  return unique;
}

function runLedgerSpec(assignmentIds) {
  const values = assignmentIds.map((id) => `('${id}'::uuid)`).join(", ");
  const expectedCount = assignmentIds.length;
  const checks = [
    "run assignment rows are completed and rewarded",
    "run assignments have exactly one fixed-50 ledger event",
    "run ledger events have canonical lesson identity and reward fields",
    "run assignments have no duplicate lesson-task reward events"
  ];
  return {
    checks,
    sql: `with expected(assignment_id) as (values ${values}),
assignments as (
  select assignment.*
  from private.lesson_task_assignments assignment
  join expected on expected.assignment_id = assignment.assignment_id
),
events as (
  select assignment.assignment_id, assignment.lesson_id, event.*
  from assignments assignment
  left join public.player_progression_events event
    on event.user_id = assignment.user_id
   and event.event_key = 'lesson-task:' || assignment.assignment_id::text
),
nscheck as (
  select
    (select count(*) from assignments) = ${expectedCount}
      and not exists (select 1 from assignments where state <> 'completed' or completed_at is null or rewarded_at is null) as c0,
    not exists (
      select 1 from events
      where id is null
         or event_type <> 'lesson_completed'
         or correct is not true
         or xp_awarded <> 50
         or activity_id <> lesson_id
    ) and (select count(*) from events where id is not null) = ${expectedCount} as c1,
    not exists (
      select 1 from events
      where id is not null
        and (event_type <> 'lesson_completed' or correct is not true or xp_awarded <> 50)
    ) as c2,
    not exists (
      select 1
      from events event
      where event.id is not null
      group by event.assignment_id
      having count(*) <> 1
    ) as c3
)
select jsonb_build_object(
  'present', to_regclass('private.lesson_task_assignments') is not null and to_regclass('public.player_progression_events') is not null,
  'c0', c0,
  'c1', c1,
  'c2', c2,
  'c3', c3
) as nscheck from nscheck;`
  };
}

function querySpec(entry) {
  const checks = entry.expectations;
  if (entry.name === "20260926_interactive_lesson_capabilities_pawn.sql") {
    return {
      present: "to_regclass('private.lesson_verification_capabilities') is not null",
      sql: `select jsonb_build_object(
        'present', to_regclass('private.lesson_verification_capabilities') is not null,
        'c0', to_regclass('private.lesson_verification_capabilities') is not null,
        'c1', exists (select 1 from private.lesson_task_catalog where lesson_id = 'pawn' and task_version = 1 and task_mode = 'move_sequence' and enabled and reward_xp = 50),
        'c2', to_regprocedure('public.get_lesson_task(text)') is not null and not has_function_privilege('anon', 'public.get_lesson_task(text)', 'execute'),
        'c3', has_function_privilege('authenticated', 'public.get_lesson_task(text)', 'execute')
      ) as nscheck;`, checks
    };
  }
  if (entry.name === "20260927_block_generic_verified_lesson_settlement.sql") {
    return {
      sql: `select jsonb_build_object(
        'present', to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)') is not null and (position('server_verified_move' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 or position('verification_mode <> ''practice_only''' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0),
        'c0', coalesce((position('server_verified_move' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 or position('verification_mode <> ''practice_only''' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0) and position('lesson_verification_capabilities' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 and position('verification_mode' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 and position('Lesson completion must be verified by its interactive task' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0, false),
        'c1', to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)') is not null and not has_function_privilege('anon', 'public.settle_player_progression(text,text,text,boolean,integer)', 'execute'),
        'c2', to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)') is not null,
        'c3', coalesce(position('award := eligible_lesson.reward_xp' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0, false),
        'c4', coalesce(position('verification_mode' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 and position('lesson_completed' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0, false),
        'c5', coalesce(position('player_progression_lesson_catalog' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 and position('eligible_lesson' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 and position('enabled' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0, false)
      ) as nscheck;`, checks
    };
  }
  if (entry.name === "20260928_lesson_capability_task_fk.sql") {
    return {
      sql: `select jsonb_build_object(
        'present', exists (select 1 from pg_constraint where conrelid = 'private.lesson_verification_capabilities'::regclass and conname = 'lesson_verification_capabilities_task_version_fk'),
        'c0', exists (select 1 from pg_constraint where conrelid = 'private.lesson_verification_capabilities'::regclass and conname = 'lesson_verification_capabilities_task_version_fk'),
        'c1', exists (select 1 from pg_trigger where tgrelid = 'private.lesson_verification_capabilities'::regclass and tgname = 'lesson_verification_capability_task_guard' and not tgenabled = 'D'),
        'c2', to_regclass('private.lesson_task_catalog') is not null and not has_table_privilege('anon', 'private.lesson_task_catalog', 'select') and not has_table_privilege('authenticated', 'private.lesson_task_catalog', 'select'),
        'c3', to_regprocedure('private.validate_lesson_verification_capability()') is not null and position('search_path' in lower(pg_get_functiondef(to_regprocedure('private.validate_lesson_verification_capability()')))) > 0 and position('private' in lower(pg_get_functiondef(to_regprocedure('private.validate_lesson_verification_capability()')))) > 0 and position('pg_catalog' in lower(pg_get_functiondef(to_regprocedure('private.validate_lesson_verification_capability()')))) > 0
      ) as nscheck;`, checks
    };
  }
  if (entry.name === "20260929_interactive_lesson_wave_opening.sql") {
    return {
      sql: `select jsonb_build_object(
        'present', exists (select 1 from private.lesson_task_catalog where lesson_id = 'beginner-quest-center-spark' and task_version = 1),
        'c0', (select count(*) from private.lesson_task_catalog where lesson_id in ('beginner-quest-center-spark','beginner-quest-queen-pawn-path','beginner-quest-two-knights','beginner-quest-space-builder','beginner-quest-quiet-castle-plan','beginner-quest-fianchetto-door','beginner-quest-english-step','beginner-quest-knight-before-queen') and task_version = 1 and task_mode = 'move_sequence' and enabled and reward_xp = 50) = 8,
        'c1', (select count(*) from private.lesson_verification_capabilities where lesson_id in ('beginner-quest-center-spark','beginner-quest-queen-pawn-path','beginner-quest-two-knights','beginner-quest-space-builder','beginner-quest-quiet-castle-plan','beginner-quest-fianchetto-door','beginner-quest-english-step','beginner-quest-knight-before-queen') and verification_mode = 'server_verified_move' and task_version = 1 and enabled) = 8,
        'c2', not exists (select 1 from private.lesson_task_catalog where lesson_id in ('beginner-quest-center-spark','beginner-quest-queen-pawn-path','beginner-quest-two-knights','beginner-quest-space-builder','beginner-quest-quiet-castle-plan','beginner-quest-fianchetto-door','beginner-quest-english-step','beginner-quest-knight-before-queen') and reward_xp <> 50)
      ) as nscheck;`, checks
    };
  }
  if (entry.name === "20260930_lesson_task_capability_enable_guard.sql") {
    return {
      sql: `select jsonb_build_object(
        'present', exists (select 1 from pg_trigger where tgrelid = 'private.lesson_task_catalog'::regclass and tgname = 'lesson_task_catalog_capability_guard' and not tgenabled = 'D'),
        'c0', exists (select 1 from pg_trigger where tgrelid = 'private.lesson_task_catalog'::regclass and tgname = 'lesson_task_catalog_capability_guard' and not tgenabled = 'D'),
        'c1', not exists (select 1 from private.lesson_verification_capabilities capability where capability.verification_mode = 'server_verified_move' and capability.enabled and not exists (select 1 from private.lesson_task_catalog task where task.lesson_id = capability.lesson_id and task.task_version = capability.task_version and task.task_mode = 'move_sequence' and task.enabled)),
        'c2', to_regprocedure('private.validate_lesson_task_catalog_capability()') is not null and not has_function_privilege('authenticated', 'private.validate_lesson_task_catalog_capability()', 'execute'),
        'c3', to_regprocedure('private.validate_lesson_task_catalog_capability()') is not null and position('search_path' in lower(pg_get_functiondef(to_regprocedure('private.validate_lesson_task_catalog_capability()')))) > 0 and position('private' in lower(pg_get_functiondef(to_regprocedure('private.validate_lesson_task_catalog_capability()')))) > 0 and position('pg_catalog' in lower(pg_get_functiondef(to_regprocedure('private.validate_lesson_task_catalog_capability()')))) > 0
      ) as nscheck;`, checks
    };
  }
  if (entry.name === "20261001_interactive_lesson_wave_expansion.sql") {
    return {
      sql: `select jsonb_build_object(
        'present', exists (select 1 from private.lesson_task_catalog where public_theme = 'Guided practice' and enabled),
        'c0', (select count(*) from private.lesson_task_catalog where public_theme = 'Guided practice' and task_version = 1 and task_mode = 'move_sequence' and enabled and reward_xp = 50) = 35,
        'c1', (select count(*) from private.lesson_verification_capabilities where verification_mode = 'server_verified_move' and task_version = 1 and enabled) = 47,
        'c2', not exists (select 1 from private.lesson_task_catalog where public_theme = 'Guided practice' and reward_xp <> 50),
        'c3', not exists (select 1 from private.lesson_verification_capabilities capability where capability.verification_mode = 'server_verified_move' and capability.enabled and not exists (select 1 from private.lesson_task_catalog task where task.lesson_id = capability.lesson_id and task.task_version = capability.task_version and task.task_mode = 'move_sequence' and task.enabled))
      ) as nscheck;`, checks
    };
  }
  if (entry.name === "20261002_interactive_lesson_choice_verifier.sql") {
    return {
      sql: `select jsonb_build_object(
        'present', to_regprocedure('public.submit_lesson_task_choice(uuid,integer,bigint)') is not null and (select count(*) from private.lesson_task_catalog where task_mode = 'server_verified_choice' and task_version = 1 and enabled) = 21,
        'c0', (select count(*) from private.lesson_task_catalog task where task.task_mode = 'server_verified_choice' and task.task_version = 1 and task.enabled and (to_jsonb(task)->>'choice_options') is not null and ((to_jsonb(task)->>'correct_choice')::integer between 1 and jsonb_array_length(to_jsonb(task)->'choice_options')) and task.reward_xp = 50) = 21,
        'c1', to_regprocedure('public.get_lesson_task(text)') is not null and position('choice_options' in pg_get_functiondef(to_regprocedure('public.get_lesson_task(text)'))) > 0 and position('correct_choice' in pg_get_functiondef(to_regprocedure('public.get_lesson_task(text)'))) = 0,
        'c2', to_regprocedure('public.submit_lesson_task_choice(uuid,integer,bigint)') is not null and not has_function_privilege('anon', 'public.submit_lesson_task_choice(uuid,integer,bigint)', 'execute') and has_function_privilege('authenticated', 'public.submit_lesson_task_choice(uuid,integer,bigint)', 'execute'),
        'c3', (select count(*) from private.lesson_verification_capabilities where verification_mode <> 'practice_only' and task_version = 1 and enabled) = 68 and not exists (select 1 from private.lesson_verification_capabilities capability where capability.verification_mode <> 'practice_only' and capability.enabled and not exists (select 1 from private.lesson_task_catalog task where task.lesson_id = capability.lesson_id and task.task_version = capability.task_version and task.enabled and ((capability.verification_mode = 'server_verified_move' and task.task_mode = 'move_sequence') or (capability.verification_mode = 'server_verified_choice' and task.task_mode = 'server_verified_choice')))),
        'c4', position('verification_mode <> ''practice_only''' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 and position('submit_lesson_task_choice' in pg_get_functiondef(to_regprocedure('public.submit_lesson_task_choice(uuid,integer,bigint)'))) > 0,
        'c5', to_regprocedure('private.validate_lesson_task_catalog_capability()') is not null and position('server_verified_choice' in pg_get_functiondef(to_regprocedure('private.validate_lesson_task_catalog_capability()'))) > 0 and position('server_verified_choice' in pg_get_functiondef(to_regprocedure('private.validate_lesson_verification_capability()'))) > 0
      ) as nscheck;`, checks
    };
  }
  return null;
}

function absenceSpec(entry) {
  const checks = ["migration-specific objects are absent"];
  if (entry.name === "20260926_interactive_lesson_capabilities_pawn.sql") {
    return { checks, sql: `select jsonb_build_object(
      'absent', to_regclass('private.lesson_verification_capabilities') is null
        and not exists (select 1 from private.lesson_task_catalog where lesson_id = 'pawn' and task_version = 1)
    ) as nscheck;` };
  }
  if (entry.name === "20260927_block_generic_verified_lesson_settlement.sql") {
    return { checks, sql: `select jsonb_build_object(
      'absent', to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)') is not null
        and position('server_verified_move' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) = 0
        and position('Lesson completion must be verified by its interactive task' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) = 0
        and position('award := eligible_lesson.reward_xp' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) = 0
    ) as nscheck;` };
  }
  if (entry.name === "20260928_lesson_capability_task_fk.sql") {
    return { checks, sql: `select jsonb_build_object(
      'absent', not exists (select 1 from pg_constraint where conrelid = 'private.lesson_verification_capabilities'::regclass and conname = 'lesson_verification_capabilities_task_version_fk')
        and not exists (select 1 from pg_trigger where tgrelid = 'private.lesson_verification_capabilities'::regclass and tgname = 'lesson_verification_capability_task_guard')
        and to_regprocedure('private.validate_lesson_verification_capability()') is null
    ) as nscheck;` };
  }
  if (entry.name === "20260929_interactive_lesson_wave_opening.sql") {
    return { checks, sql: `select jsonb_build_object(
      'absent', not exists (select 1 from private.lesson_task_catalog where lesson_id in ('beginner-quest-center-spark','beginner-quest-queen-pawn-path','beginner-quest-two-knights','beginner-quest-space-builder','beginner-quest-quiet-castle-plan','beginner-quest-fianchetto-door','beginner-quest-english-step','beginner-quest-knight-before-queen') and task_version = 1)
        and not exists (select 1 from private.lesson_verification_capabilities where lesson_id in ('beginner-quest-center-spark','beginner-quest-queen-pawn-path','beginner-quest-two-knights','beginner-quest-space-builder','beginner-quest-quiet-castle-plan','beginner-quest-fianchetto-door','beginner-quest-english-step','beginner-quest-knight-before-queen') and verification_mode = 'server_verified_move' and task_version = 1)
    ) as nscheck;` };
  }
  if (entry.name === "20260930_lesson_task_capability_enable_guard.sql") {
    return { checks, sql: `select jsonb_build_object(
      'absent', not exists (select 1 from pg_trigger where tgrelid = 'private.lesson_task_catalog'::regclass and tgname = 'lesson_task_catalog_capability_guard')
        and to_regprocedure('private.validate_lesson_task_catalog_capability()') is null
      ) as nscheck;` };
  }
  if (entry.name === "20261001_interactive_lesson_wave_expansion.sql") {
    return { checks, sql: `select jsonb_build_object(
      'absent', not exists (select 1 from private.lesson_task_catalog where public_theme = 'Guided practice')
        and (select count(*) from private.lesson_verification_capabilities where verification_mode = 'server_verified_move' and enabled) = 12
    ) as nscheck;` };
  }
  if (entry.name === "20261002_interactive_lesson_choice_verifier.sql") {
    return { checks, sql: `select jsonb_build_object(
      'absent', to_regprocedure('public.submit_lesson_task_choice(uuid,integer,bigint)') is null
        and not exists (select 1 from private.lesson_task_catalog where task_mode = 'server_verified_choice')
    ) as nscheck;` };
  }
  return null;
}

const finalAssertions = [
  { assertionId: "final.rpc.anon-denied", contract: "anon denied task RPC", object: "public.get_lesson_task/public.submit_lesson_task_move" },
  { assertionId: "final.rpc.authenticated-allowed", contract: "authenticated task RPC allowed", object: "public.get_lesson_task/public.submit_lesson_task_move" },
  { assertionId: "final.private-relations.browser-denied", contract: "private capability/task/assignment relations denied to browser roles", object: "private.lesson_verification_capabilities/private.lesson_task_catalog/private.lesson_task_assignments" },
  { assertionId: "final.private-settlement.browser-denied", contract: "private verified settlement helper denied to browser roles", object: "private.settle_verified_lesson_task(uuid, uuid)" },
  { assertionId: "final.private-relations.rls-enabled", contract: "private capability/task/assignment relations have RLS enabled", object: "private.lesson_verification_capabilities/private.lesson_task_catalog/private.lesson_task_assignments" },
  { assertionId: "final.capabilities.sixty-eight-enabled", contract: "all sixty-eight verified lessons sanitized and server-completable", object: "private.lesson_verification_capabilities/private.lesson_task_catalog" },
  { assertionId: "final.integrity.capability-task", contract: "referential-integrity contract", object: "private lesson capability/task guards" },
  { assertionId: "final.generic-settlement.blocked", contract: "generic settlement rejects server-verified lesson completion", object: "public.settle_player_progression(text, text, text, boolean, integer)" },
  { assertionId: "final.assignment.invariants", contract: "assignment completion/reward and attempt invariants", object: "private.lesson_task_assignments CHECK constraints" },
  { assertionId: "final.ledger.fixed-exact-once", contract: "lesson-task ledger exact-once contract", object: "public.player_progression_events lesson-task entries" },
  { assertionId: "final.choice-tasks.server-verified", contract: "all twenty-one choice lessons use the restricted choice verifier", object: "public.submit_lesson_task_choice(uuid, integer, bigint)" }
];

const finalSpec = {
  assertions: finalAssertions,
  checks: finalAssertions.map((assertion) => assertion.contract),
  sql: `select jsonb_build_object(
    'present', to_regprocedure('public.get_lesson_task(text)') is not null and to_regprocedure('public.submit_lesson_task_move(uuid,text,bigint)') is not null and to_regprocedure('public.submit_lesson_task_choice(uuid,integer,bigint)') is not null,
    'c0', not has_function_privilege('anon', 'public.get_lesson_task(text)', 'execute') and not has_function_privilege('anon', 'public.submit_lesson_task_move(uuid,text,bigint)', 'execute') and not has_function_privilege('anon', 'public.submit_lesson_task_choice(uuid,integer,bigint)', 'execute'),
    'c1', has_function_privilege('authenticated', 'public.get_lesson_task(text)', 'execute') and has_function_privilege('authenticated', 'public.submit_lesson_task_move(uuid,text,bigint)', 'execute') and has_function_privilege('authenticated', 'public.submit_lesson_task_choice(uuid,integer,bigint)', 'execute'),
    'c2', not has_table_privilege('anon', 'private.lesson_verification_capabilities', 'select') and not has_table_privilege('authenticated', 'private.lesson_verification_capabilities', 'select') and not has_table_privilege('anon', 'private.lesson_task_catalog', 'select') and not has_table_privilege('authenticated', 'private.lesson_task_catalog', 'select') and not has_table_privilege('anon', 'private.lesson_task_assignments', 'select') and not has_table_privilege('authenticated', 'private.lesson_task_assignments', 'select'),
    'c3', not has_function_privilege('anon', 'private.settle_verified_lesson_task(uuid,uuid)', 'execute') and not has_function_privilege('authenticated', 'private.settle_verified_lesson_task(uuid,uuid)', 'execute'),
    'c4', coalesce((select relrowsecurity from pg_class where oid = 'private.lesson_verification_capabilities'::regclass), false) and coalesce((select relrowsecurity from pg_class where oid = 'private.lesson_task_catalog'::regclass), false) and coalesce((select relrowsecurity from pg_class where oid = 'private.lesson_task_assignments'::regclass), false),
    'c5', (select count(*) from private.lesson_verification_capabilities where verification_mode <> 'practice_only' and enabled) = 68,
    'c6', exists (select 1 from pg_constraint where conrelid = 'private.lesson_verification_capabilities'::regclass and conname = 'lesson_verification_capabilities_task_version_fk') and exists (select 1 from pg_trigger where tgrelid = 'private.lesson_task_catalog'::regclass and tgname = 'lesson_task_catalog_capability_guard' and not tgenabled = 'D') and not exists (select 1 from private.lesson_verification_capabilities capability where capability.verification_mode <> 'practice_only' and capability.enabled and not exists (select 1 from private.lesson_task_catalog task where task.lesson_id = capability.lesson_id and task.task_version = capability.task_version and task.enabled and ((capability.verification_mode = 'server_verified_move' and task.task_mode = 'move_sequence') or (capability.verification_mode = 'server_verified_choice' and task.task_mode = 'server_verified_choice')))),
    'c7', to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)') is not null and not has_function_privilege('anon', 'public.settle_player_progression(text,text,text,boolean,integer)', 'execute') and position('verification_mode <> ''practice_only''' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 and position('lesson_verification_capabilities' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0 and position('Lesson completion must be verified by its interactive task' in pg_get_functiondef(to_regprocedure('public.settle_player_progression(text,text,text,boolean,integer)'))) > 0,
    'c8', exists (select 1 from pg_constraint where conrelid = 'private.lesson_task_assignments'::regclass and contype = 'c' and lower(pg_get_constraintdef(oid)) like '%state = ''completed''%' and lower(pg_get_constraintdef(oid)) like '%rewarded_at%') and exists (select 1 from pg_constraint where conrelid = 'private.lesson_task_assignments'::regclass and contype = 'c' and lower(pg_get_constraintdef(oid)) like '%state = ''completed''%' and lower(pg_get_constraintdef(oid)) like '%completed_at%') and exists (select 1 from pg_constraint where conrelid = 'private.lesson_task_assignments'::regclass and contype = 'c' and lower(pg_get_constraintdef(oid)) like '%wrong_attempts <= attempts%') and exists (select 1 from pg_constraint where conrelid = 'private.lesson_task_assignments'::regclass and contype = 'c' and lower(pg_get_constraintdef(oid)) like '%wrong_attempts >= 0%') and exists (select 1 from pg_constraint where conrelid = 'private.lesson_task_assignments'::regclass and contype = 'c' and lower(pg_get_constraintdef(oid)) like '%attempts >= 0%'),
    'c9', not exists (select 1 from public.player_progression_events event where event.event_key like 'lesson-task:%' and (event.event_type <> 'lesson_completed' or event.correct is not true or event.xp_awarded <> 50 or not exists (select 1 from private.lesson_task_assignments assignment where event.event_key = 'lesson-task:' || assignment.assignment_id::text and assignment.user_id = event.user_id and assignment.lesson_id = event.activity_id))) and not exists (select 1 from public.player_progression_events event where event.event_key like 'lesson-task:%' group by event.user_id, event.activity_id having count(*) > 1),
    'c10', (select count(*) from private.lesson_task_catalog task where task.task_mode = 'server_verified_choice' and task.enabled and task.reward_xp = 50 and (to_jsonb(task)->>'choice_options') is not null) = 21 and to_regprocedure('public.submit_lesson_task_choice(uuid,integer,bigint)') is not null
  ) as nscheck;`
};

function rowsFrom(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.result)) return payload.result;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.rows)) return payload.rows;
  if (Array.isArray(payload?.result?.rows)) return payload.result.rows;
  if (Array.isArray(payload?.result?.data)) return payload.result.data;
  return [];
}

async function query(projectRef, accessToken, sql, readOnly) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20 * 60 * 1000);
  try {
    const response = await fetch(`https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/database/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ query: sql, ...(readOnly ? { read_only: true } : {}) }),
      signal: controller.signal
    });
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (!response.ok) {
      const detail = redactDiagnostic(payload?.message || payload?.error || "");
      throw executorError(`Supabase Management API database query failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`, {
        backend: "management-api",
        category: response.status === 401 || response.status === 403 ? "AUTHORIZATION" : response.status >= 500 ? "NETWORK" : "DATABASE",
        httpStatus: response.status,
        exitCode: 1
      });
    }
    return payload;
  } catch (error) {
    if (error?.backend) throw error;
    throw executorError(`Supabase Management API database query could not complete: ${describeNetworkError(error)}`, { backend: "management-api", category: "NETWORK", exitCode: 1 });
  } finally {
    clearTimeout(timer);
  }
}

function contractDiagnostics(assertions, row, phase) {
  return assertions.map((assertion, index) => ({
    assertionId: assertion.assertionId || `${phase}.c${index}`,
    contract: assertion.contract || assertion.label || String(assertion),
    expected: true,
    actual: row?.[`c${index}`] === true,
    object: assertion.object || phase,
    classification: row?.[`c${index}`] === true ? "PASS" : "CONTRACT_PARTIAL"
  }));
}

function contractFailure(message, assertions, row, phase) {
  const diagnostics = contractDiagnostics(assertions, row, phase);
  const failed = diagnostics.filter((entry) => entry.actual !== true);
  const detail = failed.map((entry) => `${entry.assertionId} actual=${String(entry.actual)}`).join(", ") || "no assertion details returned";
  return executorError(`${message}: ${detail}`, {
    category: "CONTRACT_PARTIAL",
    exitCode: 4,
    diagnostics: { phase, assertions: diagnostics }
  });
}

async function verify(projectRef, accessToken, entry, spec) {
  const payload = await query(projectRef, accessToken, spec.sql, true);
  const row = rowsFrom(payload)[0]?.nscheck || rowsFrom(payload)[0] || {};
  if (row.present === false) {
    throw executorError(`migration ${entry.name} is not present on the approved project`, { category: "CONTRACT_ABSENT", exitCode: 3 });
  }
  const checks = spec.checks;
  const passed = checks.every((_label, index) => row[`c${index}`] === true);
  if (!passed) {
    throw contractFailure(`migration ${entry.name} remote contract verification failed`, checks.map((contract, index) => ({ assertionId: `${entry.name}.c${index}`, contract, object: entry.name })), row, `migration.${entry.name}`);
  }
  return checks;
}

async function main(argv = process.argv.slice(2)) {
  const actionIndex = argv.indexOf("--action");
  const projectIndex = argv.indexOf("--project-ref");
  const migrationIndex = argv.indexOf("--migration");
  const action = actionIndex >= 0 ? String(argv[actionIndex + 1] || "") : "";
  const projectRef = projectIndex >= 0 ? String(argv[projectIndex + 1] || "") : "";
  const migrationName = migrationIndex >= 0 ? String(argv[migrationIndex + 1] || "") : "";
  if (!allowedActions.has(action)) fail("SQL executor action must be apply, verify, verify-absent, verify-final, or verify-run-ledger.");
  exactProject(projectRef);
  const mode = authorizationMode();
  if (!mode) token();
  if (action === "verify-run-ledger") {
    const assignmentIds = runAssignmentIds(argv);
    const spec = runLedgerSpec(assignmentIds);
    const payload = mode?.kind === "supabase-cli" ? cliQuery(projectRef, spec.sql, true) : await query(projectRef, token(), spec.sql, true);
    const row = rowsFrom(payload)[0]?.nscheck || rowsFrom(payload)[0] || {};
    const assertions = spec.checks.map((contract, index) => ({ assertionId: `run-ledger.c${index}`, contract, object: "run-scoped lesson-task assignments/ledger" }));
    if (row.present === false) throw executorError("run-scoped private ledger contract is not present", { category: "CONTRACT_ABSENT", exitCode: 3, diagnostics: { phase: "security.private-ledger", assertions: assertions.map((assertion) => ({ ...assertion, expected: true, actual: false, classification: "CONTRACT_ABSENT" })) } });
    if (!spec.checks.every((_label, index) => row[`c${index}`] === true)) throw contractFailure("run-scoped private ledger contract failed", assertions, row, "security.private-ledger");
    console.log(JSON.stringify({ ok: true, action, projectRef, migration: "run-scoped-private-ledger", checks: spec.checks }));
    return;
  }
  if (action === "verify-final") {
    const payload = mode?.kind === "supabase-cli" ? cliQuery(projectRef, finalSpec.sql, true) : await query(projectRef, token(), finalSpec.sql, true);
    const row = rowsFrom(payload)[0]?.nscheck || rowsFrom(payload)[0] || {};
    const checks = finalSpec.checks;
    if (row.present === false) throw executorError("final security contract is not present", { category: "CONTRACT_ABSENT", exitCode: 3 });
    if (!checks.every((_label, index) => row[`c${index}`] === true)) throw contractFailure("final security contract verification failed", finalSpec.assertions, row, "security.final-sql");
    console.log(JSON.stringify({ ok: true, action, projectRef, migration: "final-security-verification", checks }));
    return;
  }
  const entry = entryFor(migrationName);
  if (action === "apply") {
    if (mode?.kind === "supabase-cli") cliQuery(projectRef, entry.sql, false);
    else await query(projectRef, token(), entry.sql, false);
    console.log(JSON.stringify({ ok: true, action, projectRef, migration: entry.name }));
    return;
  }
  const spec = action === "verify-absent" ? absenceSpec(entry) : querySpec(entry);
  if (!spec) fail(`No SQL verification contract exists for ${entry.name}.`);
  const payload = mode?.kind === "supabase-cli" ? cliQuery(projectRef, spec.sql, true) : await query(projectRef, token(), spec.sql, true);
  const row = rowsFrom(payload)[0]?.nscheck || rowsFrom(payload)[0] || {};
  if (action === "verify-absent") {
    if (row.absent !== true || !spec.checks.every((_label, index) => index === 0 ? row.absent === true : row[`c${index}`] === true)) throw contractFailure(`migration ${entry.name} absence verification failed`, spec.checks.map((contract, index) => ({ assertionId: `${entry.name}.absence.c${index}`, contract, object: entry.name })), row, `migration.${entry.name}.absence`);
    console.log(JSON.stringify({ ok: true, action, projectRef, migration: entry.name, checks: spec.checks }));
    return;
  }
  if (row.present === false) throw executorError(`migration ${entry.name} is not present on the approved project`, { category: "CONTRACT_ABSENT", exitCode: 3 });
  const checks = spec.checks;
  if (!checks.every((_label, index) => row[`c${index}`] === true)) throw contractFailure(`migration ${entry.name} remote contract verification failed`, checks.map((contract, index) => ({ assertionId: `${entry.name}.c${index}`, contract, object: entry.name })), row, `migration.${entry.name}`);
  console.log(JSON.stringify({ ok: true, action, projectRef, migration: entry.name, checks }));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({
      ok: false,
      status: error.status || "FAIL",
      backend: error.backend || null,
      category: error.category || failureCategory(error.message),
      exitCode: Number.isInteger(error.exitCode) ? error.exitCode : 1,
      message: redactDiagnostic(error.message || error),
      diagnostics: error.diagnostics || null
    }));
    process.exitCode = error.exitCode || 1;
  });
}

module.exports = { allowedActions, exactProject, assertReviewedBytes, entryFor, querySpec, absenceSpec, finalSpec, runLedgerSpec, rowsFrom, findSupabaseCli, cliVersion, authorizationMode, linkedProjectRef, cliQueryArgs, cliInvocation, executeCliInvocation, parseCliJsonOutput, redactDiagnostic, failureCategory, main };
