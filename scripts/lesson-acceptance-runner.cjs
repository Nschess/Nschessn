#!/usr/bin/env node
/*
 * Guarded, resumable Windows acceptance runner for Interactive Lessons.
 *
 * The repository-owned SQL executor uses the official linked Supabase CLI
 * authentication when available, with an explicit process-only database-write
 * Management token as a fallback. It applies one allowlisted migration at a
 * time and never invokes `supabase db push`, `migration up`, or
 * `migration repair`.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { spawnSync } = require("child_process");
const {
  assertApprovedE2EProject,
  describeNetworkError
} = require("./e2e-config.cjs");
const {
  EnvironmentBlockedError,
  loadPublicEnvironment,
  requiredConfiguration,
  checkHttpsConnectivity,
  run: runEnvironmentPreflight
} = require("./test-environment.cjs");
const { makeRunId } = require("./e2e-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const migrationDirectory = path.join(root, "supabase", "migrations");
const defaultArtifactDirectory = path.join(root, "artifacts");
const approvedProjectRef = "aecmlskxvhosslnbebui";
const productionProjectRef = "jfrvoykwowzthlvzwsmi";

const migrationChain = [
  {
    name: "20260926_interactive_lesson_capabilities_pawn.sql",
    sha256: "86f9ef66779101ef8d6f846563fce13809105a8acad6fd9937847df27f6bda8a",
    expectations: ["lesson_verification_capabilities", "pawn move_sequence task", "anonymous task RPC denial", "authenticated task RPC access"]
  },
  {
    name: "20260927_block_generic_verified_lesson_settlement.sql",
    sha256: "5578ffa8cf4e8babc249980e9c4e96e82f462b152fdc2b013421e6d543869310",
    expectations: ["verified lesson generic settlement rejection", "practice_only compatibility", "settlement ACL", "fixed server reward", "capability rejection in function body", "bounded practice-only catalog lookup"]
  },
  {
    name: "20260928_lesson_capability_task_fk.sql",
    sha256: "0dce935a6040504d2db74da6aedc4263d24004d0da2739838d656f694dbc15b0",
    expectations: ["capability/task foreign key", "enabled move_sequence compatibility", "private catalog RLS", "capability trigger safety"]
  },
  {
    name: "20260929_interactive_lesson_wave_opening.sql",
    sha256: "a50feedfce34355c75ebec4062f07064e6a0eff89c5de658263ef229ea414a0c",
    expectations: ["eight opening task fixtures", "verified capability promotion", "solution privacy"]
  },
  {
    name: "20260930_lesson_task_capability_enable_guard.sql",
    sha256: "0fe4241ecdbfcdb40e76cf43fd679250cc5083e4d0c46c2e8891acb8a6466269",
    expectations: ["reciprocal task/capability guard", "disable/delete protection", "safe trigger search_path", "task guard privilege boundary"]
  },
  {
    name: "20261001_interactive_lesson_wave_expansion.sql",
    sha256: "56ded9215ccd79a75b7afec294ca50403b09d4e9714606a0140f4f6d0ea4aa79",
    expectations: ["thirty-five engine-validated task fixtures", "verified capability promotion", "fixed 50 XP", "Phase B count guard"]
  },
  {
    name: "20261002_interactive_lesson_choice_verifier.sql",
    sha256: "0e8982a0c3848897b2ad1972e34e7a94d654ef30c493d85f946103aabcbb5734",
    expectations: ["twenty-one server-verified choice fixtures", "choice answer privacy", "choice verifier RPC", "all sixty-eight verified capabilities", "generic settlement blocks every verified mode", "choice capability/task guard"]
  }
];

const finalExpectations = [
  "anon denied task RPC",
  "authenticated task RPC allowed",
  "private capability/task/assignment relations denied to browser roles",
  "all sixty-eight verified lessons sanitized and server-completable",
  "adversarial malformed/illegal/wrong/stale/foreign/unsupported requests rejected",
  "concurrent first hydration and final submission are exact-once",
  "referential-integrity attacks cannot leave invalid state",
  "practice_only and historical completion remain compatible",
  "choice-task completion uses the restricted choice RPC"
];

const finalSqlExpectations = [
  "anon denied task RPC",
  "authenticated task RPC allowed",
  "private capability/task/assignment relations denied to browser roles",
  "private verified settlement helper denied to browser roles",
  "private capability/task/assignment relations have RLS enabled",
  "all sixty-eight verified lessons sanitized and server-completable",
  "referential-integrity contract",
  "generic settlement rejects server-verified lesson completion",
  "assignment completion/reward and attempt invariants",
  "lesson-task ledger exact-once contract"
];

const localChecks = [
  ["lesson-acceptance-runner", "scripts/lesson-acceptance-runner-regression.cjs"],
  ["lesson-acceptance-dry-run", "scripts/lesson-acceptance-dry-run.cjs"],
  ["lesson-fixture-validator", "scripts/lesson-fixture-validator.js"],
  ["lesson-task-capability-regression", "scripts/lesson-task-capability-regression.js"],
  ["lesson-task-choice-regression", "scripts/lesson-task-choice-regression.js"],
  ["lesson-task-security-regression", "scripts/lesson-task-security-regression.js"],
  ["lesson-task-verifier-regression", "scripts/lesson-task-verifier-regression.js"],
  ["lesson-task-client-regression", "scripts/lesson-task-client-regression.js"],
  ["player-progression", "scripts/player-progression-regression.js"],
  ["daily-puzzle-client", "scripts/daily-puzzle-client-regression.js"],
  ["training-hub", "scripts/training-hub-regression.js"],
  ["interaction", "scripts/route-interaction-regression.js"],
  ["e2e-fixtures", "scripts/e2e-fixtures-regression.cjs"],
  ["e2e-safety", "scripts/e2e-safety-regression.cjs"]
];

const syntaxChecks = [
  "scripts/e2e-config.cjs",
  "scripts/provision-e2e-account.cjs",
  "scripts/test-environment.cjs",
  "scripts/e2e-fixtures.cjs",
  "scripts/e2e-fixtures-cleanup.cjs",
  "scripts/lesson-task-security-e2e.cjs",
  "scripts/lesson-task-security-run-scoped.cjs",
  "scripts/lesson-task-browser-e2e.cjs",
  "scripts/lesson-task-fresh-fixture-browser-e2e.cjs",
  "scripts/lesson-task-fixture-data.cjs",
  "scripts/lesson-task-fixtures.cjs",
  "scripts/lesson-task-choice-regression.js",
  "scripts/lesson-acceptance-sql.cjs",
  "scripts/lesson-acceptance-dry-run.cjs",
  "scripts/lesson-acceptance-runner.cjs"
];

function fail(message, code = 2) {
  throw Object.assign(new Error(message), { status: "BLOCKED/ENVIRONMENT", exitCode: code });
}

function now() { return new Date().toISOString(); }

function safeRunId(value) {
  const runId = String(value || "");
  if (!/^r[a-z0-9]{12,48}$/i.test(runId)) fail("Acceptance run ID is invalid; refusing fixture ownership operations.");
  return runId;
}

function artifactDirectory() {
  return path.resolve(String(process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR || defaultArtifactDirectory));
}

function artifactPaths(runId) {
  const safe = safeRunId(runId);
  const directory = artifactDirectory();
  return { directory, json: path.join(directory, `lesson-acceptance-${safe}.json`), markdown: path.join(directory, `lesson-acceptance-${safe}.md`) };
}

function assertFreshArtifact(runId) {
  const paths = artifactPaths(runId);
  if (fs.existsSync(paths.json) || fs.existsSync(paths.markdown)) {
    fail(`Generated acceptance run ID already has an artifact; refusing to overwrite ${runId}.`);
  }
  return paths;
}

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function migrationPath(entry) {
  const file = path.resolve(migrationDirectory, entry.name);
  if (!file.startsWith(`${migrationDirectory}${path.sep}`) || !fs.existsSync(file)) fail(`Required migration is missing: ${entry.name}`);
  return file;
}

function reconcileDecision(status, verifyExitCode) {
  if (Number(verifyExitCode) === 0) return "VERIFIED";
  if (Number(verifyExitCode) === 3 && ["INSPECTING", "APPLY_FAILED"].includes(status)) return "REPLAY";
  return "BLOCK";
}

function freshVerifyDecision(verifyExitCode) {
  if (Number(verifyExitCode) === 0) return "VERIFIED";
  if (Number(verifyExitCode) === 3) return "APPLY";
  return "BLOCK";
}

function safeExecutorDetail(value) {
  return String(value || "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer <redacted>")
    .replace(/(SUPABASE_(?:ACCESS_TOKEN|MANAGEMENT_TOKEN|SERVICE_ROLE_KEY|SECRET_KEY)|E2E_(?:PASSWORD|SECOND_PASSWORD))\s*[=:]\s*[^\s]+/gi, "$1=<redacted>")
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "<redacted-connection-string>")
    .replace(/\bsbp_[A-Za-z0-9._~-]+/g, "<redacted-token>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function safeContractDiagnostics(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.assertions)) return null;
  return {
    phase: safeExecutorDetail(value.phase).slice(0, 120),
    assertions: value.assertions.slice(0, 20).map((assertion) => ({
      assertionId: safeExecutorDetail(assertion.assertionId).slice(0, 120),
      contract: safeExecutorDetail(assertion.contract).slice(0, 180),
      expected: assertion.expected === true,
      actual: assertion.actual === true,
      object: safeExecutorDetail(assertion.object).slice(0, 220),
      classification: safeExecutorDetail(assertion.classification).slice(0, 80)
    }))
  };
}

function safeChildDetail(value) {
  return safeExecutorDetail(value)
    .replace(/nschess-e2e-fixture-[a-z0-9-]+@proton\.me/gi, "<fixture-email>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>")
    .slice(0, 500);
}

function classifyChildAssertion(name, detail) {
  const text = `${name} ${detail}`.toLowerCase();
  // Reward observations include a deliberately private-ledger visibility
  // note. Classify the assertion by its semantic contract before the generic
  // "private" exposure matcher so a reward failure is not mislabeled as ACL
  // evidence.
  if (/reward_observation|weekly xp|canonical .*progression|completion awards exactly one canonical .*reward|reward consistency|ledger|fixed-50|reward event/.test(text)) return "PROGRESSION/REWARD_CONSISTENCY";
  if (/anonymous|private|acl|rls|expos/.test(text)) return "AUTHORIZATION/EXPOSURE";
  if (/owned fixture|fixture ownership|foreign run|run ownership/.test(text)) return "FIXTURE_OWNERSHIP";
  if (/fixture|sign-in|auth|generated identity|environment/.test(text)) return "FIXTURE_VALIDATION";
  if (/foreign account|account isolation|account [ab]\b|isolation/.test(text)) return "ACCOUNT_ISOLATION";
  if (/weekly xp|canonical .*progression|completion awards exactly one canonical .*reward|reward consistency/.test(text)) return "PROGRESSION/REWARD_CONSISTENCY";
  if (/concurr|replay|duplicate|exact-once|idempot/.test(text)) return "CONCURRENCY/IDEMPOTENCY";
  if (/stale|revision/.test(text)) return "STALE_REVISION";
  if (/generic|forg/.test(text)) return "GENERIC_FORGERY";
  return "SECURITY_ASSERTION";
}

function expectedChildInvariant(name, detail) {
  const text = `${name} ${detail}`.toLowerCase();
  if (/weekly xp|canonical .*progression|completion awards exactly one canonical .*reward|reward consistency/.test(text)) return "canonical XP and weekly XP must increase by exactly 50 with one immutable reward";
  if (/ledger|fixed-50|reward event/.test(text)) return "each completed run assignment must have exactly one fixed-50 canonical ledger event";
  if (/anonymous .*rejected/.test(text)) return "anonymous RPC must be denied (HTTP 401, 403, or 404)";
  if (/private .*not exposed|api access/.test(text)) return "private relation/helper must not be exposed to browser roles";
  if (/foreign .*submission|ownership/.test(text)) return "foreign-account access must be rejected without mutation";
  if (/stale .*revision/.test(text)) return "stale revision must be rejected without mutation";
  if (/replay|duplicate|exact-once/.test(text)) return "retry must be idempotent with no second reward";
  if (/generic .*reject|forg/.test(text)) return "fabricated generic settlement must be rejected without mutation";
  return "security invariant must hold";
}

function childContext(name, detail) {
  const text = `${name} ${detail}`;
  const lesson = text.match(/\b(setup|castle|mate|pawn|rook|bishop|knight|queen|king|capture|check|en-passant|promotion|opening|fork|pin|skewer|discovered|beginner-quest-[a-z0-9-]+)\b/i);
  const account = text.match(/(?:^|\s)([AB])\b(?=\s+(?:setup|castle|mate|pawn|rook|bishop|knight|queen|king|capture|check|en-passant|promotion|opening|fork|pin|skewer|discovered|beginner-quest-[a-z0-9-]+|submission|assignment|account|response|task|lesson))/i);
  const attempt = text.match(/(?:attempt|call|request)\s*#?\s*(\d+)/i);
  return {
    lessonId: lesson ? lesson[1].toLowerCase() : null,
    accountRole: account ? account[1].toUpperCase() : null,
    concurrencyAttempt: attempt ? Number(attempt[1]) : null
  };
}

const rewardObservationFields = [
  "assertionId", "lessonId", "expectedXpDelta", "actualXpDelta", "xpBefore", "xpAfter",
  "expectedWeeklyXpDelta", "actualWeeklyXpDelta", "weeklyXpBefore", "weeklyXpAfter",
  "completedBefore", "completedAfter", "expectedLedgerRows", "actualLedgerRows",
  "ledgerVisibility", "assignmentIdPresent", "completionState", "rewardState",
  "completedState", "assignmentRevision", "finalRpcStatus", "finalRpcErrorCode",
  "replayRpcStatus", "replayIdempotent", "replayXpDelta"
];

function safeRewardObservation(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = {};
  for (const field of rewardObservationFields) {
    if (!(field in value)) continue;
    const candidate = value[field];
    if (typeof candidate === "string") result[field] = safeChildDetail(candidate).slice(0, 160);
    else if (typeof candidate === "number" && Number.isFinite(candidate)) result[field] = candidate;
    else if (typeof candidate === "boolean" || candidate === null) result[field] = candidate;
  }
  if (typeof result.lessonId === "string" && !/^[a-z0-9-]+$/i.test(result.lessonId)) result.lessonId = null;
  return result;
}

function parseRewardObservation(lines) {
  const marker = "reward_observation=";
  for (const line of lines) {
    const index = line.indexOf(marker);
    if (index < 0) continue;
    try {
      const parsed = JSON.parse(line.slice(index + marker.length));
      const safe = safeRewardObservation(parsed);
      if (safe) return safe;
    } catch { /* malformed diagnostics must never abort failure parsing */ }
  }
  return null;
}

function parseChildDiagnostics(output) {
  const lines = String(output || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const failures = lines.filter((line) => /^(?:FAIL|BLOCKED)\b/i.test(line));
  const first = failures[0] || null;
  if (!first) return { failureCount: 0, firstFailure: null, safeTail: lines.slice(-8).map(safeChildDetail) };
  const blocked = /^BLOCKED\b/i.test(first);
  const body = first.replace(/^(?:FAIL|BLOCKED)\s*/i, "").replace(/^—\s*/u, "");
  const parts = body.split(/\s+—\s+/u);
  const assertion = safeChildDetail(blocked ? "child harness blocked" : (parts.shift() || first));
  const detail = safeChildDetail(blocked ? body : parts.join(" — "));
  const http = detail.match(/\bHTTP\s+(\d{3})\b/i);
  const context = childContext(assertion, detail);
  const reward = parseRewardObservation(lines);
  return {
    failureCount: failures.length,
    firstFailure: {
      assertionId: assertion,
      category: classifyChildAssertion(assertion, detail),
      expected: expectedChildInvariant(assertion, detail),
      actual: detail || "child harness reported a failure",
      httpStatus: http ? Number(http[1]) : null,
      rewardObservation: reward,
      ...context
    },
    safeTail: lines.slice(-8).map(safeChildDetail)
  };
}

function parseExecutorDiagnostic(output) {
  const lines = String(output || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const candidate = JSON.parse(lines[index]);
      if (candidate && typeof candidate === "object" && (candidate.ok === false || candidate.category || candidate.backend)) return candidate;
    } catch { /* child may have emitted a non-JSON log line */ }
  }
  return null;
}

function validateMigrationFiles() {
  return migrationChain.map((entry) => {
    const file = migrationPath(entry);
    const actual = hashFile(file);
    if (actual !== entry.sha256) fail(`Reviewed migration content changed: ${entry.name}`);
    return { ...entry, path: file, actualSha256: actual };
  });
}

function assertMigrationSequence(entries = migrationChain) {
  const actual = entries.map((entry) => typeof entry === "string" ? entry : entry.name);
  const expected = migrationChain.map((entry) => entry.name);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) fail(`Migration order must be exactly ${expected.join(" -> ")}`);
  if (actual.some((name) => !/^202609(?:26|27|28|29|30)_|^2026100[12]_/.test(name))) fail("Only the reviewed Interactive Lesson capability chain may be executed.");
  if (!actual.includes("20260930_lesson_task_capability_enable_guard.sql")) fail("20260930 is mandatory; earlier capability migrations cannot be accepted without the reciprocal guard.");
  return true;
}

function assertExactTarget(values = {}) {
  const target = assertApprovedE2EProject(values);
  if (target.projectRef === productionProjectRef) fail("Production project is permanently forbidden.");
  if (target.projectRef !== approvedProjectRef) fail(`Unapproved project ${target.projectRef}; expected the reviewed E2E project.`);
  return target;
}

function stagedFiles() {
  const result = spawnSync("git", ["diff", "--cached", "--name-only"], { cwd: root, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) fail("Could not inspect the Git index; refusing remote acceptance.");
  return (result.stdout || "").split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
}

function validateRepositoryState() {
  const staged = stagedFiles();
  if (staged.length) fail(`Staged changes are present (${staged.join(", ")}); acceptance runner refuses to operate over an unreviewed index.`);
  const forbidden = staged.filter((file) => /(?:^|\/)(?:\.env(?:\.|$)|supabase\/\.temp|Nschessn-b825223\.zip$)/i.test(file));
  if (forbidden.length) fail(`Forbidden staged files detected: ${forbidden.join(", ")}`);
  for (const historical of ["20260919_canonical_player_progression.sql", "20260920_competitive_xp_ledger_chunking.sql"]) {
    const changed = spawnSync("git", ["diff", "--name-only", "--", `supabase/migrations/${historical}`], { cwd: root, encoding: "utf8", windowsHide: true });
    if (changed.status !== 0) fail(`Could not verify historical migration integrity: ${historical}`);
    if (String(changed.stdout || "").trim()) fail(`Historical accepted migration is dirty and must not be touched: ${historical}`);
  }
  return { stagedFiles: staged };
}

function invokeSqlExecutor(action, runId, entry, expectation) {
  const command = [path.join(root, "scripts", "lesson-acceptance-sql.cjs"), "--action", action, "--project-ref", approvedProjectRef, "--migration", entry.name, "--run-id", runId];
  const env = { ...process.env, NSCHESS_ACCEPTANCE_RUN_ID: runId };
  for (const name of ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY", "E2E_PASSWORD", "E2E_SECOND_PASSWORD"]) delete env[name];
  const result = spawnSync(process.execPath, command, { cwd: root, env, encoding: "utf8", windowsHide: true, shell: false, timeout: 20 * 60 * 1000 });
  if (result.error) throw new Error(`${action} SQL executor could not start (${entry.name}): ${describeNetworkError(result.error)}`);
  if (result.status !== 0) {
    const diagnostic = parseExecutorDiagnostic(`${result.stdout || ""}\n${result.stderr || ""}`);
    const suffix = diagnostic ? ` [${diagnostic.backend || "unknown"}/${diagnostic.category || "EXECUTOR"}]${diagnostic.message ? `: ${safeExecutorDetail(diagnostic.message)}` : ""}` : "";
    const error = new Error(`${action} SQL executor failed for ${entry.name} with exit code ${result.status === null ? "unknown" : result.status}.${suffix}`);
    error.exitCode = Number.isInteger(diagnostic?.exitCode) ? diagnostic.exitCode : (Number.isInteger(result.status) ? result.status : 1);
    error.category = diagnostic?.category || "EXECUTOR";
    error.backend = diagnostic?.backend || null;
    error.diagnostics = safeContractDiagnostics(diagnostic?.diagnostics);
    throw error;
  }
  const lines = String(result.stdout || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let evidence;
  try { evidence = JSON.parse(lines[lines.length - 1] || ""); } catch { throw new Error(`${action} SQL executor must emit a final JSON evidence line; no remote result was accepted.`); }
  if (evidence?.ok !== true || evidence?.action !== action || evidence?.projectRef !== approvedProjectRef || evidence?.migration !== entry.name) {
    throw new Error(`${action} SQL executor evidence did not bind to the approved project, action, and migration.`);
  }
  const checks = Array.isArray(evidence.checks) ? evidence.checks.map((value) => String(value)) : [];
  const missing = expectation.filter((value) => !checks.includes(value));
  if (/^verify/.test(action) && missing.length) throw new Error(`${action} SQL executor evidence omitted required checks: ${missing.join(", ")}`);
  return { action, migration: entry.name, status: "PASS", expectationCount: expectation.length, evidenceChecks: checks.length };
}

function childEnvironment(extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  // The Management API token is only for the repository-owned SQL executor.
  // Never inherit it into security, browser, fixture, or local-regression
  // child processes where it has no legitimate purpose.
  delete env.SUPABASE_ACCESS_TOKEN;
  delete env.SUPABASE_MANAGEMENT_TOKEN;
  return env;
}

function scriptResult(label, script, args = [], extraEnv = {}) {
  const result = spawnSync(process.execPath, [path.join(root, script), ...args], {
    cwd: root,
    env: childEnvironment(extraEnv),
    encoding: "utf8",
    windowsHide: true,
    shell: false,
    timeout: 30 * 60 * 1000,
    stdio: "pipe"
  });
  if (result.error) throw new Error(`${label} could not start: ${result.error.message}`);
  const diagnostics = parseChildDiagnostics(`${result.stdout || ""}\n${result.stderr || ""}`);
  return {
    label,
    script,
    status: result.status === 0 ? "PASS" : "FAIL",
    exitCode: result.status,
    signal: result.signal || null,
    diagnostics
  };
}

function writeArtifact(state) {
  const paths = artifactPaths(state.runId);
  fs.mkdirSync(paths.directory, { recursive: true });
  const json = JSON.stringify({ ...state, credentials: undefined }, null, 2).replace(/\n\s*"credentials": undefined,?/g, "");
  fs.writeFileSync(paths.json, `${json}\n`, "utf8");
  const lines = [
    `# Interactive lesson acceptance — ${state.runId}`,
    "",
    `- Status: **${state.status}**`,
    `- Target project: \`${state.projectRef || "unresolved"}\``,
    `- Started: ${state.startedAt}`,
    `- Updated: ${state.updatedAt}`,
    "",
    "## Phase results",
    "",
    "| Phase | Status | Detail |",
    "|---|---|---|",
    ...state.phases.map((phase) => `| ${phase.name} | ${phase.status} | ${(phase.detail || "").replace(/[\r\n|]/g, " ").slice(0, 240)} |`),
    "",
    ...(state.securityFailure?.rewardObservation ? [
      "## Structured reward observation",
      "",
      "```json",
      JSON.stringify(state.securityFailure.rewardObservation, null, 2),
      "```",
      ""
    ] : []),
    ...(state.finalVerifierFailure ? [
      "## Structured final-verifier diagnostics",
      "",
      "```json",
      JSON.stringify(state.finalVerifierFailure, null, 2),
      "```",
      ""
    ] : []),
    "## Safe cleanup",
    "",
    `If the run was interrupted, after re-running the environment guard use:`,
    "",
    `\`npm.cmd run cleanup:e2e-fixtures -- --execute --required --environment-preflighted --run-id ${state.runId}\``,
    "",
    "Credentials, tokens, and passwords are intentionally omitted from this artifact."
  ];
  fs.writeFileSync(paths.markdown, `${lines.join("\n")}\n`, "utf8");
  return paths;
}

function addPhase(state, name, status, detail = "") {
  state.phases.push({ name, status, detail: String(detail).slice(0, 500), at: now() });
  state.updatedAt = now();
  try { writeArtifact(state); } catch (error) { console.error(`WARN artifact write failed: ${error.message}`); }
}

function readResume(runId) {
  const paths = artifactPaths(runId);
  if (!fs.existsSync(paths.json)) fail(`Cannot resume ${runId}; its machine-readable artifact is missing.`);
  let state;
  try { state = JSON.parse(fs.readFileSync(paths.json, "utf8")); } catch { fail(`Cannot resume ${runId}; its artifact is not valid JSON.`); }
  if (state.projectRef !== approvedProjectRef) fail("The resume artifact is not bound to the approved E2E project.");
  if (state.runId !== runId) fail("Resume artifact run ID mismatch.");
  if (!Array.isArray(state.phases) || !state.migrationCheckpoints || typeof state.migrationCheckpoints !== "object") {
    fail("Resume artifact is missing the runner state required for safe reconciliation.");
  }
  const known = new Map(migrationChain.map((entry) => [entry.name, entry.sha256]));
  for (const [name, checkpoint] of Object.entries(state.migrationCheckpoints || {})) {
    if (!known.has(name) || checkpoint.sha256 !== known.get(name)) fail(`Resume checkpoint is not bound to the reviewed migration bytes: ${name}`);
    if (!["INSPECTING", "APPLY_FAILED", "APPLYING", "APPLIED", "VERIFYING", "VERIFIED"].includes(checkpoint.status)) fail(`Unknown migration checkpoint state for ${name}; refusing resume.`);
  }
  return state;
}

async function preflight(state) {
  addPhase(state, "preflight.repository", "RUNNING");
  validateRepositoryState();
  const files = validateMigrationFiles();
  assertMigrationSequence(files);
  addPhase(state, "preflight.repository", "PASS", "migration hashes, required chain, historical migrations, and unstaged-index guard passed");

  addPhase(state, "preflight.configuration", "RUNNING");
  const values = loadPublicEnvironment();
  const configuration = requiredConfiguration(values, { requireSecondary: false });
  if (configuration.issues.length || configuration.missing.length) {
    throw new EnvironmentBlockedError([...configuration.issues, ...configuration.missing.map((value) => `missing ${value}`)]);
  }
  const target = assertExactTarget({ E2E_SUPABASE_URL: configuration.supabaseUrl, E2E_BASE_URL: configuration.baseUrl });
  state.projectRef = target.projectRef;
  // Credentials are checked by requiredConfiguration but never copied into state.
  addPhase(state, "preflight.configuration", "PASS", "approved target, non-production registry, credential presence, and protected-file policy passed");

  addPhase(state, "preflight.https", "RUNNING");
  await checkHttpsConnectivity(configuration);
  addPhase(state, "preflight.https", "PASS", "HTTPS reachability to the reviewed Supabase origin confirmed");

  addPhase(state, "preflight.sql-authorization", "RUNNING");
  const { authorizationMode, linkedProjectRef } = require("./lesson-acceptance-sql.cjs");
  const sqlAuthorization = authorizationMode();
  if (!sqlAuthorization) fail("No repository-approved SQL authorization is available: use the existing authenticated Supabase CLI with the approved linked project, or provide a process-only database-write SUPABASE_ACCESS_TOKEN.");
  if (sqlAuthorization.kind === "supabase-cli") linkedProjectRef();
  addPhase(state, "preflight.sql-authorization", "PASS", sqlAuthorization.kind === "supabase-cli" ? "Supabase CLI executable and exact approved link are available; stored CLI authorization will be validated by the first SQL query without token extraction" : "process-only database-write Management API credential is present; value was not persisted or printed");

  // The established environment gate is the only accepted disposable-account
  // capability check. It may create its generated Account B fixture, but it
  // never touches personal/production identities and is run only after every
  // local safety check above has passed.
  addPhase(state, "preflight.environment-gate", "RUNNING", "running the repository's reviewed disposable E2E guard");
  await runEnvironmentPreflight();
  addPhase(state, "preflight.environment-gate", "PASS", "approved non-production fixture capability and Realtime checks passed");
  return files;
}

async function migrationCheckpoints(state, files) {
  state.migrationCheckpoints ||= {};
  for (const entry of files) {
    const prior = state.migrationCheckpoints[entry.name];
    if (prior) {
      if (prior.sha256 !== entry.sha256) fail(`Migration ${entry.name} checkpoint hash does not match the reviewed bytes.`);
      addPhase(state, `migration.${entry.name}.reconcile`, "RUNNING", `reconciling ${prior.status} checkpoint against actual remote state`);
      try {
        invokeSqlExecutor("verify", state.runId, entry, entry.expectations);
        state.migrationCheckpoints[entry.name].status = "VERIFIED";
        state.migrationCheckpoints[entry.name].verifiedAt = now();
        writeArtifact(state);
        addPhase(state, `migration.${entry.name}.reconcile`, "PASS", "remote state is fully verified; no replay was attempted");
        continue;
      } catch (error) {
        const decision = reconcileDecision(prior.status, error.exitCode);
        if (decision !== "REPLAY") {
          // An uncertain checkpoint is replayable only after a separate
          // migration-specific absence proof. A normal contract miss alone
          // is insufficient: it could represent a partial apply whose anchor
          // object was never created.
          if (error.exitCode !== 3 || !["APPLYING", "APPLIED", "VERIFYING"].includes(prior.status)) {
            addPhase(state, `migration.${entry.name}.reconcile`, "BLOCKED", error.message);
            throw error;
          }
          try {
            invokeSqlExecutor("verify-absent", state.runId, entry, ["migration-specific objects are absent"]);
          } catch (absenceError) {
            addPhase(state, `migration.${entry.name}.reconcile`, "BLOCKED", `${error.message}; absence proof failed: ${absenceError.message}`);
            throw error;
          }
          addPhase(state, `migration.${entry.name}.reconcile`, "PASS", `uncertain ${prior.status} checkpoint was reconciled as safely absent; exact replay is permitted`);
        } else {
          addPhase(state, `migration.${entry.name}.reconcile`, "PASS", "remote state is absent after a pre-apply failure; exact replay is safe to attempt");
        }
      }
    }
    state.migrationCheckpoints[entry.name] = { name: entry.name, sha256: entry.sha256, status: "INSPECTING", startedAt: now() };
    writeArtifact(state);
    addPhase(state, `migration.${entry.name}.reconcile`, "RUNNING", "inspecting remote state before deciding whether apply is needed");
    try {
      invokeSqlExecutor("verify", state.runId, entry, entry.expectations);
      state.migrationCheckpoints[entry.name].status = "VERIFIED";
      state.migrationCheckpoints[entry.name].verifiedAt = now();
      writeArtifact(state);
      addPhase(state, `migration.${entry.name}.reconcile`, "PASS", "remote migration already satisfied its contract; no replay was attempted");
      continue;
    } catch (error) {
      if (freshVerifyDecision(error.exitCode) !== "APPLY") {
        addPhase(state, `migration.${entry.name}.reconcile`, "BLOCKED", error.message);
        throw error;
      }
      addPhase(state, `migration.${entry.name}.reconcile`, "PASS", "remote migration contract is absent; exact reviewed bytes may be applied");
    }
    state.migrationCheckpoints[entry.name].status = "APPLYING";
    writeArtifact(state);
    addPhase(state, `migration.${entry.name}.apply`, "RUNNING", "applying exactly this migration through the repository-owned SQL executor");
    invokeSqlExecutor("apply", state.runId, entry, entry.expectations);
    state.migrationCheckpoints[entry.name].status = "APPLIED";
    state.migrationCheckpoints[entry.name].appliedAt = now();
    writeArtifact(state);
    addPhase(state, `migration.${entry.name}.apply`, "PASS");
    state.migrationCheckpoints[entry.name].status = "VERIFYING";
    writeArtifact(state);
    addPhase(state, `migration.${entry.name}.verify`, "RUNNING", entry.expectations.join("; "));
    invokeSqlExecutor("verify", state.runId, entry, entry.expectations);
    state.migrationCheckpoints[entry.name].status = "VERIFIED";
    state.migrationCheckpoints[entry.name].verifiedAt = now();
    writeArtifact(state);
    addPhase(state, `migration.${entry.name}.verify`, "PASS", "schema, ACL, RLS, and migration-specific invariants verified by the repository-owned SQL executor");
  }
}

async function remoteAcceptance(state) {
  // A resumed artifact can contain diagnostics from an earlier failed phase.
  // Clear them before starting a fresh owned security cycle so later evidence
  // cannot be mistaken for the current attempt.
  delete state.securityFailure;
  delete state.securityChildDiagnostics;
  delete state.finalVerifierFailure;
  delete state.browserChildDiagnostics;
  const childEnv = { NSCHESS_ACCEPTANCE_RUN_ID: state.runId };
  addPhase(state, "security.live", "RUNNING", "run-scoped disposable accounts; no permanent Account A/B identities");
  const security = scriptResult("run-scoped lesson security", "scripts/lesson-task-security-run-scoped.cjs", ["--execute", "--required", "--environment-preflighted"], childEnv);
  if (security.status !== "PASS") {
    const released = security.diagnostics?.safeTail?.filter((line) => /owned fixture released/i.test(line)) || [];
    if (released.length > 0) addPhase(state, "security.cleanup", "PASS", `run-scoped security child released ${released.length} owned fixture(s) after failure`);
    else addPhase(state, "security.cleanup", "BLOCKED", "security child failed without observable owned-fixture release evidence");
    const first = security.diagnostics?.firstFailure;
    const context = first && [first.lessonId && `lesson=${first.lessonId}`, first.accountRole && `account=${first.accountRole}`, Number.isInteger(first.concurrencyAttempt) && `attempt=${first.concurrencyAttempt}`].filter(Boolean).join(", ");
    const tail = security.diagnostics?.safeTail?.length ? `; child tail: ${security.diagnostics.safeTail.slice(-3).join(" || ")}` : "";
    const reward = first?.rewardObservation ? `; reward_observation=${JSON.stringify(first.rewardObservation)}` : "";
    const detail = first
      ? `first assertion [${first.category}] ${first.assertionId}: expected ${first.expected}; actual ${first.actual}${first.httpStatus ? ` (HTTP ${first.httpStatus})` : ""}${context ? `; ${context}` : ""}${reward}${tail}`
      : `child exit ${security.exitCode === null ? "unknown" : security.exitCode}; no structured FAIL line captured${tail}`;
    state.securityFailure = first ? { ...first, rewardObservation: reward ? first.rewardObservation : null } : null;
    state.securityChildDiagnostics = { safeTail: security.diagnostics?.safeTail || [] };
    addPhase(state, "security.live", "FAIL", detail);
    const error = new Error(`run-scoped lesson security harness failed; ${detail}; browser and later phases were not started`);
    error.securityDiagnostics = security.diagnostics;
    throw error;
  }
  addPhase(state, "security.live", "PASS", "all sixty-eight verified lessons and adversarial RPC checks completed");
  const privateLedgerEvidence = security.diagnostics?.safeTail?.some((line) => /^PASS\s+private run-scoped ledger exact-once proof\b/i.test(line));
  if (!privateLedgerEvidence) {
    addPhase(state, "security.private-ledger", "BLOCKED", "security child completed without an observable run-scoped private ledger proof");
    throw new Error("security child did not provide proof of the run-scoped private ledger contract");
  }
  addPhase(state, "security.private-ledger", "PASS", "run-owned completed assignments and fixed-50 ledger events were verified before release");
  const securityReleaseLines = security.diagnostics?.safeTail?.filter((line) => /owned fixture released/i.test(line)) || [];
  if (securityReleaseLines.length < 2) throw new Error("security child did not provide proof that both owned fixtures were released");
  addPhase(state, "security.cleanup", "PASS", "both run-owned security fixtures were released after private ledger verification");
  addPhase(state, "security.adversarial", "PASS", "malformed, illegal, wrong, stale, foreign, unsupported, duplicate, and generic-forgery cases are covered by the live harness");

  addPhase(state, "security.final-sql", "RUNNING", finalSqlExpectations.join("; "));
  const finalEntry = { name: "final-security-verification", path: path.join(migrationDirectory, "20260930_lesson_task_capability_enable_guard.sql") };
  try {
    invokeSqlExecutor("verify-final", state.runId, finalEntry, finalSqlExpectations);
  } catch (error) {
    addPhase(state, "security.final-sql", "FAIL", error.message);
    error.finalVerifierDiagnostics = error.diagnostics || null;
    throw error;
  }
  addPhase(state, "security.final-sql", "PASS", "effective ACL/RLS and referential-integrity contract verified by the repository-owned SQL executor");
  addPhase(state, "concurrency.live", "PASS", "concurrent first hydration and final submission were verified by the run-scoped live security harness");
  addPhase(state, "referential-integrity.live", "PASS", "capability/task disable, mode-change, deletion, and invalid-link attacks were verified by the run-scoped live security harness");
  addPhase(state, "practice-only.live", "PASS", "representative practice-only compatibility was verified by the run-scoped live security harness");
  addPhase(state, "historical-completion.live", "PASS", "historical completion/idempotent saved state was verified where available by the run-scoped live security harness");

  addPhase(state, "browser.live", "RUNNING", "fresh run-scoped browser fixtures");
  const browser = scriptResult("fresh lesson browser acceptance", "scripts/lesson-task-fresh-fixture-browser-e2e.cjs", ["--execute", "--required", "--environment-preflighted"], childEnv);
  if (browser.status !== "PASS") {
    state.browserChildDiagnostics = { safeTail: browser.diagnostics?.safeTail || [] };
    const released = browser.diagnostics?.safeTail?.filter((line) => /owned fresh fixture released/i.test(line)) || [];
    if (released.length > 0) addPhase(state, "browser.cleanup", "PASS", `browser child released ${released.length} owned fixture(s) after failure`);
    else addPhase(state, "browser.cleanup", "BLOCKED", "browser child failed without observable owned-fixture release evidence");
    throw new Error("fresh lesson browser acceptance failed");
  }
  addPhase(state, "browser.live", "PASS", "fresh completion, saved completion, Home race, Trainer race, and rehydration completed");
  const browserReleaseLines = browser.diagnostics?.safeTail?.filter((line) => /owned fresh fixture released/i.test(line)) || [];
  if (browserReleaseLines.length < 3) throw new Error("browser child did not provide proof that all owned browser fixtures were released");
  addPhase(state, "browser.cleanup", "PASS", "all run-owned browser fixtures were released after acceptance");
}

function localRegression(state) {
  for (const [label, script] of localChecks) {
    const result = scriptResult(label, script);
    addPhase(state, `local.${label}`, result.status, result.status === "PASS" ? "local regression passed" : `exit ${result.exitCode}`);
    if (result.status !== "PASS") throw new Error(`Local regression failed: ${label}`);
  }
  for (const script of syntaxChecks) {
    const result = spawnSync(process.execPath, ["--check", path.join(root, script)], { cwd: root, encoding: "utf8", windowsHide: true, shell: false });
    addPhase(state, `local.syntax.${path.basename(script)}`, result.status === 0 ? "PASS" : "FAIL", result.status === 0 ? "syntax check passed" : `exit ${result.status}`);
    if (result.status !== 0) throw new Error(`JavaScript syntax check failed: ${script}`);
  }
  const diff = spawnSync("git", ["diff", "--check"], { cwd: root, encoding: "utf8", windowsHide: true });
  addPhase(state, "local.git-diff-check", diff.status === 0 ? "PASS" : "FAIL", diff.status === 0 ? "whitespace check passed" : `exit ${diff.status}`);
  if (diff.status !== 0) throw new Error("git diff --check failed");
  addPhase(state, "non-regression.local", "PASS", "lesson, progression, Daily Puzzle, Training Hub, interaction, fixture, safety, syntax, and diff checks passed");
}

function safeCleanupCommand(runId) {
  return `npm.cmd run cleanup:e2e-fixtures -- --execute --required --environment-preflighted --run-id ${safeRunId(runId)}`;
}

function installInterruptionNotice(runId) {
  const handler = (signal) => {
    console.error(`BLOCKED/INTERRUPTED: received ${signal}; no later phase will start.`);
    console.error(`SAFE CLEANUP (only owned run ${runId}, after environment guard): ${safeCleanupCommand(runId)}`);
    process.exit(130);
  };
  process.once("SIGINT", handler);
  process.once("SIGTERM", handler);
}

async function runAcceptance(runId, resumeState) {
  const state = resumeState || {
    runId,
    status: "RUNNING",
    projectRef: approvedProjectRef,
    startedAt: now(),
    updatedAt: now(),
    phases: [],
    migrationCheckpoints: {}
  };
  writeArtifact(state);
  try {
    const files = await preflight(state);
    await migrationCheckpoints(state, files);
    await remoteAcceptance(state);
    localRegression(state);
    state.status = "PASS";
    addPhase(state, "acceptance.complete", "PASS", "all guarded remote, browser, concurrency, and local phases passed");
  } catch (error) {
    state.status = error.status === "BLOCKED/ENVIRONMENT" ? "BLOCKED" : "FAIL";
    if (error.finalVerifierDiagnostics) state.finalVerifierFailure = error.finalVerifierDiagnostics;
    addPhase(state, "acceptance.stop", state.status, String(error.message || error));
    console.error(`${state.status}: ${error.message || error}`);
    console.error(`SAFE CLEANUP (only owned run ${state.runId}, after environment guard): ${safeCleanupCommand(state.runId)}`);
    writeArtifact(state);
    throw error;
  } finally {
    state.updatedAt = now();
    writeArtifact(state);
  }
  console.log(`PASS interactive lesson acceptance completed for approved project ${approvedProjectRef}`);
  console.log(`ARTIFACT ${artifactPaths(state.runId).json}`);
  console.log(`SUMMARY  ${artifactPaths(state.runId).markdown}`);
}

function runSelfTest() {
  assertMigrationSequence(migrationChain);
  validateMigrationFiles();
  assertExactTarget({ E2E_SUPABASE_URL: `https://${approvedProjectRef}.supabase.co/`, E2E_BASE_URL: "http://127.0.0.1:4173/" });
  let blocked = false;
  try { assertExactTarget({ E2E_SUPABASE_URL: `https://${productionProjectRef}.supabase.co/`, E2E_BASE_URL: "http://127.0.0.1:4173/" }); } catch { blocked = true; }
  if (!blocked) throw new Error("self-test failed: production target was accepted");
  blocked = false;
  try { assertExactTarget({ E2E_SUPABASE_URL: "https://zzzzzzzzzzzzzzzzzzzz.supabase.co/", E2E_BASE_URL: "http://127.0.0.1:4173/" }); } catch { blocked = true; }
  if (!blocked) throw new Error("self-test failed: unregistered target was accepted");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "nschess-acceptance-selftest-"));
  const previous = process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR;
  process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = temp;
  const state = { runId: "rselftest123456", status: "PASS", projectRef: approvedProjectRef, startedAt: now(), updatedAt: now(), phases: [{ name: "self-test", status: "PASS", detail: "no secret" }], migrationCheckpoints: {} };
  const paths = writeArtifact(state);
  if (!fs.existsSync(paths.json) || !fs.existsSync(paths.markdown) || /SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY|Bearer\s+|password\s*=/i.test(`${fs.readFileSync(paths.json, "utf8")}\n${fs.readFileSync(paths.markdown, "utf8")}`)) {
    throw new Error("self-test failed: artifact generation/redaction");
  }
  if (previous === undefined) delete process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR; else process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = previous;
  fs.rmSync(temp, { recursive: true, force: true });
  console.log("PASS lesson acceptance runner self-test (target guards, chain, artifact redaction)");
}

async function main(argv = process.argv.slice(2)) {
  const execute = argv.includes("--execute");
  const required = argv.includes("--required");
  const selfTest = argv.includes("--self-test");
  const resumeIndex = argv.indexOf("--resume");
  const resumeId = resumeIndex >= 0 ? String(argv[resumeIndex + 1] || "") : "";
  if (selfTest) return runSelfTest();
  if (!execute) {
    console.log("NOT TESTABLE interactive lesson acceptance is inert; invoke from normal Windows PowerShell with --execute --required after reviewing the approved migrations and either authenticated Supabase CLI state or the Management API credential requirement.");
    return;
  }
  if (!required) fail("Remote acceptance requires the explicit --required acknowledgement together with --execute.");
  const runId = resumeId ? safeRunId(resumeId) : makeRunId();
  if (!resumeId) {
    assertFreshArtifact(runId);
  }
  const state = resumeId ? readResume(runId) : null;
  installInterruptionNotice(runId);
  await runAcceptance(runId, state);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`${error.status || "FAIL"}: ${error.message || error}`);
    process.exitCode = error.exitCode || 1;
  });
}

module.exports = {
  approvedProjectRef,
  migrationChain,
  finalExpectations,
  finalSqlExpectations,
  localChecks,
  assertMigrationSequence,
  assertExactTarget,
  validateMigrationFiles,
  safeCleanupCommand,
  artifactPaths,
  assertFreshArtifact,
  reconcileDecision,
  freshVerifyDecision,
  safeExecutorDetail,
  safeChildDetail,
  safeRewardObservation,
  parseRewardObservation,
  childContext,
  parseChildDiagnostics,
  parseExecutorDiagnostic,
  childEnvironment,
  writeArtifact,
  main
};
