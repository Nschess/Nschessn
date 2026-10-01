#!/usr/bin/env node
/* Local-only regression for the guarded acceptance runner.  It never invokes
 * --execute, never contacts Supabase, and never creates an account. */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  approvedProjectRef,
  migrationChain,
  assertMigrationSequence,
  assertExactTarget,
  validateMigrationFiles,
  safeCleanupCommand,
  writeArtifact,
  assertFreshArtifact,
  reconcileDecision,
  freshVerifyDecision,
  safeExecutorDetail,
  parseChildDiagnostics,
  parseRewardObservation,
  safeRewardObservation,
  childContext,
  parseExecutorDiagnostic,
  childEnvironment
} = require("./lesson-acceptance-runner.cjs");
const sqlExecutor = require("./lesson-acceptance-sql.cjs");

const root = path.resolve(__dirname, "..");
const runner = path.join(root, "scripts", "lesson-acceptance-runner.cjs");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function expectBlocked(callback, label) {
  let blocked = false;
  try { callback(); } catch { blocked = true; }
  assert(blocked, `${label} was not blocked`);
}

function testInert() {
  const result = spawnSync(process.execPath, [runner], { cwd: root, encoding: "utf8", windowsHide: true, shell: false });
  assert(result.status === 0, "runner without --execute must exit successfully and remain inert");
  assert(/NOT TESTABLE/.test(result.stdout || ""), "inert runner did not report NOT TESTABLE");
  assert(!/SUPABASE_SECRET_KEY|password|Bearer\s+/i.test(`${result.stdout}\n${result.stderr}`), "inert runner printed credential-like data");
}

function testExplicitAcknowledgement() {
  const result = spawnSync(process.execPath, [runner, "--execute"], { cwd: root, encoding: "utf8", windowsHide: true, shell: false, env: { ...process.env } });
  assert(result.status !== 0, "--execute without --required must be blocked");
  assert(/required acknowledgement/i.test(`${result.stdout}\n${result.stderr}`), "missing --required was not explained");
}

function testRepositoryOwnedSqlExecutor() {
  assert(sqlExecutor.allowedActions instanceof Set, "SQL executor action allowlist is missing");
  assert(JSON.stringify([...sqlExecutor.allowedActions].sort()) === JSON.stringify(["apply", "verify", "verify-absent", "verify-final", "verify-run-ledger"].sort()), "SQL executor exposes an unexpected action");
  for (const entry of migrationChain) {
    const verified = sqlExecutor.entryFor(entry.name);
    assert(verified.sha256 === entry.sha256, `executor did not bind ${entry.name} to its reviewed hash`);
    assert(typeof verified.sql === "string" && verified.sql.length > 0, `executor did not load ${entry.name} bytes`);
    const spec = sqlExecutor.querySpec(verified);
    assert(spec?.sql, `migration-specific verification is missing for ${entry.name}`);
    assert(spec.checks.length === entry.expectations.length, `verification labels/checks drifted for ${entry.name}`);
    const absence = sqlExecutor.absenceSpec(verified);
    assert(absence?.sql && absence.checks.length === 1, `uncertain-state absence verification is missing for ${entry.name}`);
    assert(sqlExecutor.assertReviewedBytes(verified, Buffer.from(verified.sql, "utf8")) === verified.sha256, `executor rejected unchanged bytes for ${entry.name}`);
    expectBlocked(() => sqlExecutor.assertReviewedBytes(verified, Buffer.from(`${verified.sql}\n`, "utf8")), `altered migration bytes for ${entry.name}`);
  }
  assert(sqlExecutor.finalSpec.checks.length === 11, "final SQL contract checks are incomplete");
  assert(sqlExecutor.finalSpec.checks.includes("lesson-task ledger exact-once contract"), "final SQL contract does not claim private lesson ledger verification");
  assert(/lesson-task:%/.test(sqlExecutor.finalSpec.sql) && /xp_awarded <> 50/.test(sqlExecutor.finalSpec.sql) && /having count\(\*\) > 1/.test(sqlExecutor.finalSpec.sql), "final SQL contract does not verify lesson-task ledger exact-once invariants");
  assert(!/assignment\.state\s*=\s*'completed'[\s\S]{0,180}not exists/i.test(sqlExecutor.finalSpec.sql), "global final verifier incorrectly requires an ephemeral event for every legacy completed assignment");
  assert(sqlExecutor.finalSpec.assertions.some((assertion) => assertion.assertionId === "final.ledger.fixed-exact-once"), "final SQL contract lacks a stable ledger assertion ID");
  for (const assertionId of ["final.private-settlement.browser-denied", "final.private-relations.rls-enabled", "final.generic-settlement.blocked", "final.assignment.invariants"]) {
    assert(sqlExecutor.finalSpec.assertions.some((assertion) => assertion.assertionId === assertionId), `final SQL contract lacks stable assertion ID ${assertionId}`);
  }
  assert(sqlExecutor.finalSpec.assertions.some((assertion) => assertion.assertionId === "final.choice-tasks.server-verified"), "final SQL contract lacks the choice-task verification assertion");
  const runLedger = sqlExecutor.runLedgerSpec(["00000000-0000-0000-0000-000000000001"]);
  assert(runLedger.checks.length === 4 && runLedger.sql.includes("lesson-task:") && runLedger.sql.includes("xp_awarded") && runLedger.sql.includes("state <> 'completed'") && runLedger.sql.includes("rewarded_at is null"), "run-scoped private ledger verifier is incomplete");
  const cliPath = sqlExecutor.findSupabaseCli();
  if (cliPath) assert(sqlExecutor.cliVersion(cliPath), "detected Supabase CLI executable did not report a version");
  const queryPath = path.join(os.tmpdir(), "nschess-query.sql");
  const cliArgs = sqlExecutor.cliQueryArgs(queryPath);
  const invocation = sqlExecutor.cliInvocation("C:\\supabase.exe", queryPath, { SUPABASE_ACCESS_TOKEN: "secret-test", E2E_PASSWORD: "fixture-test" });
  assert(invocation.cwd === root && invocation.stdin === null, "CLI invocation must pin cwd and avoid implicit stdin SQL");
  assert(!Object.prototype.hasOwnProperty.call(invocation.env, "SUPABASE_ACCESS_TOKEN"), "CLI child must not receive a process Management token");
  assert(invocation.env.E2E_PASSWORD === "fixture-test", "CLI invocation unexpectedly removed unrelated fixture configuration");
  assert(cliArgs.includes("--linked") && cliArgs.includes("--agent") && cliArgs[cliArgs.indexOf("--agent") + 1] === "yes", "CLI query must force linked remote JSON-agent mode");
  assert(cliArgs.includes("--file") && cliArgs[cliArgs.indexOf("--file") + 1] === queryPath, "CLI query must use the supported file transport");
  assert(!cliArgs.includes("select 1") && !cliArgs.some((value) => value.startsWith("-- comment")), "CLI query must not put SQL text in process arguments");
  assert(!cliArgs.includes("--project-ref"), "CLI query must use the independently checked linked project rather than an unverified flag target");
  assert(sqlExecutor.parseCliJsonOutput('{"rows":[{"ok":true}]}')?.rows?.[0]?.ok === true, "single-line CLI JSON was not parsed");
  assert(sqlExecutor.parseCliJsonOutput('log\n{\n  "rows": [\n    {"ok": true}\n  ]\n}')?.rows?.[0]?.ok === true, "pretty-printed CLI JSON was not parsed");
  assert(sqlExecutor.parseCliJsonOutput("warning: no result\n") === null, "non-JSON CLI output was incorrectly treated as a successful result");
  assert(sqlExecutor.failureCategory("permission denied for database") === "AUTHORIZATION", "authorization diagnostic classification is wrong");
  assert(sqlExecutor.failureCategory("ERROR: 42601 syntax error") === "DATABASE", "database diagnostic classification is wrong");
  assert(sqlExecutor.failureCategory('{"_tag":"Help","doc":{"usage":"supabase db query [flags] [<sql>]"}}') === "CLI_USAGE", "CLI Help output was not classified as an invocation error");
  const largeSql = `--${"x".repeat(20000)}\\nselect 1`;
  assert(!cliArgs.includes(largeSql) && cliArgs.length <= 10, "large SQL must remain file-backed rather than entering argv");
  assert(!/sbp_secret/.test(sqlExecutor.redactDiagnostic("Bearer sbp_secret postgres://user:pass@example/db")), "diagnostic redaction leaked a credential");
  assert(!/sbp_secret|postgres:\/\//.test(safeExecutorDetail("Bearer sbp_secret postgres://user:pass@example/db")), "runner diagnostic forwarding leaked a credential");
  const simulated = parseExecutorDiagnostic('progress\n{"ok":false,"backend":"supabase-cli","category":"AUTHORIZATION","exitCode":1,"message":"permission denied"}');
  assert(simulated?.backend === "supabase-cli" && simulated.category === "AUTHORIZATION" && simulated.exitCode === 1, "executor error diagnostics were not recovered from child output");
  const partial = parseExecutorDiagnostic('{"ok":false,"category":"CONTRACT_PARTIAL","exitCode":4,"message":"final security contract verification failed: final.ledger.fixed-exact-once actual=false","diagnostics":{"phase":"security.final-sql","assertions":[{"assertionId":"final.ledger.fixed-exact-once","contract":"lesson-task ledger exact-once contract","expected":true,"actual":false,"object":"public.player_progression_events","classification":"CONTRACT_PARTIAL"}]}}');
  assert(partial?.diagnostics?.assertions?.[0]?.assertionId === "final.ledger.fixed-exact-once", "structured final verifier diagnostics were not preserved");
  expectBlocked(() => sqlExecutor.entryFor("../20260926_interactive_lesson_capabilities_pawn.sql"), "path traversal");
  expectBlocked(() => sqlExecutor.entryFor("20260926_interactive_lesson_capabilities_pawn.sql.bak"), "alternate migration filename");
  expectBlocked(() => sqlExecutor.entryFor("arbitrary.sql"), "unknown migration");
  expectBlocked(() => sqlExecutor.exactProject("jfrvoykwowzthlvzwsmi"), "production SQL target");
  expectBlocked(() => sqlExecutor.exactProject("aaaaaaaaaaaaaaaaaaaa"), "unregistered SQL target");

  const source = fs.readFileSync(path.join(root, "scripts", "lesson-acceptance-sql.cjs"), "utf8");
  assert(/const bytes = fs\.readFileSync\(file\)/.test(source), "executor does not read migration bytes once before hashing");
  assert(/update\(bytes\)/.test(source) && /bytes\.toString\("utf8"\)/.test(source), "executor hash and executed SQL are not bound to the same bytes");
  assert(/mkdtempSync/.test(source) && /writeFileSync\(queryFile, sqlBytes[\s\S]*mode: 0o600/.test(source) && /rmSync\(temporaryDirectory/.test(source), "CLI SQL transport is not a bounded temporary file lifecycle");
  assert(!/NSCHESS_MIGRATION_HOOK|invokeHook|hookPath/.test(source), "SQL executor retains an external hook path");

  const env = { ...process.env };
  delete env.SUPABASE_ACCESS_TOKEN;
  delete env.SUPABASE_MANAGEMENT_TOKEN;
  env.NSCHESS_SQL_EXECUTOR_DISABLE_CLI = "1";
  const missing = spawnSync(process.execPath, [path.join(root, "scripts", "lesson-acceptance-sql.cjs"), "--action", "verify", "--project-ref", approvedProjectRef, "--migration", migrationChain[0].name], { cwd: root, env, encoding: "utf8", windowsHide: true, shell: false });
  assert(missing.status !== 0, "SQL executor proceeded without a Management API credential");
  assert(/database-write Supabase Management API token/i.test(`${missing.stdout}\n${missing.stderr}`), "missing Management API credential was not classified safely");
}

function testNoExternalHookDependency() {
  const source = fs.readFileSync(runner, "utf8");
  assert(!/NSCHESS_MIGRATION_HOOK|invokeHook|hookPath/.test(source), "runner still depends on an external migration hook");
  assert(/lesson-acceptance-sql\.cjs/.test(source), "runner is not wired to the repository-owned SQL executor");
  assert(/security\.final-sql/.test(source), "final verification phase is still named as an external hook");
  assert(/security\.private-ledger/.test(source) && /security\.cleanup/.test(source) && /browser\.cleanup/.test(source), "runner does not record private proof and owned-fixture cleanup phases");
}

function testManagementTokenChildBoundary() {
  const previousAccess = process.env.SUPABASE_ACCESS_TOKEN;
  const previousManagement = process.env.SUPABASE_MANAGEMENT_TOKEN;
  process.env.SUPABASE_ACCESS_TOKEN = "management-token-test-only";
  process.env.SUPABASE_MANAGEMENT_TOKEN = "management-token-alias-test-only";
  try {
    const child = childEnvironment({ E2E_PASSWORD: "fixture-password" });
    assert(!Object.prototype.hasOwnProperty.call(child, "SUPABASE_ACCESS_TOKEN"), "Management access token leaked to child environment");
    assert(!Object.prototype.hasOwnProperty.call(child, "SUPABASE_MANAGEMENT_TOKEN"), "Management token alias leaked to child environment");
    assert(child.E2E_PASSWORD === "fixture-password", "established fixture credential was unexpectedly removed from child environment");
  } finally {
    if (previousAccess === undefined) delete process.env.SUPABASE_ACCESS_TOKEN; else process.env.SUPABASE_ACCESS_TOKEN = previousAccess;
    if (previousManagement === undefined) delete process.env.SUPABASE_MANAGEMENT_TOKEN; else process.env.SUPABASE_MANAGEMENT_TOKEN = previousManagement;
  }
}

function testSecurityFailureDiagnostics() {
  const diagnostics = parseChildDiagnostics([
    "PASS anonymous surface precondition — HTTP 404",
    "FAIL anonymous get_lesson_task is rejected — unexpected HTTP 404; stopping before authentication",
    "PASS owned fixture release (lesson-security-b)",
  ].join("\n"));
  assert(diagnostics.failureCount === 1, "security child failure count was not recovered");
  assert(diagnostics.firstFailure.assertionId === "anonymous get_lesson_task is rejected", "first security assertion was not captured");
  assert(diagnostics.firstFailure.category === "AUTHORIZATION/EXPOSURE", "security assertion category was not classified");
  assert(diagnostics.firstFailure.expected === "anonymous RPC must be denied (HTTP 401, 403, or 404)", "security invariant expectation was not captured");
  assert(diagnostics.firstFailure.httpStatus === 404, "security assertion HTTP status was not captured");
  assert(diagnostics.firstFailure.actual.includes("unexpected HTTP 404"), "security assertion detail was not preserved");
  assert(diagnostics.firstFailure.expected === "anonymous RPC must be denied (HTTP 401, 403, or 404)", "security assertion expected invariant was not preserved");
  assert(diagnostics.firstFailure.lessonId === null && diagnostics.firstFailure.accountRole === null, "anonymous surface failure invented lesson/account context");
  assert(!JSON.stringify(diagnostics).match(/Bearer\s+|sbp_secret|password\s*=/i), "security diagnostics contain credential-like data");
  const rewardLine = 'FAIL setup completion awards exactly one canonical 50 XP reward — reward_observation={"assertionId":"setup completion awards exactly one canonical 50 XP reward","lessonId":"setup","expectedXpDelta":50,"actualXpDelta":0,"xpBefore":100,"xpAfter":100,"expectedWeeklyXpDelta":50,"actualWeeklyXpDelta":0,"weeklyXpBefore":100,"weeklyXpAfter":100,"expectedLedgerRows":1,"actualLedgerRows":null,"completionState":"active","rewardState":false,"assignmentRevision":3,"finalRpcStatus":200,"replayIdempotent":false}';
  const rewardDiagnostics = parseChildDiagnostics(rewardLine);
  assert(rewardDiagnostics.firstFailure.category === "PROGRESSION/REWARD_CONSISTENCY", "weekly reward failure was misclassified as authorization/security");
  assert(rewardDiagnostics.firstFailure.expected === "canonical XP and weekly XP must increase by exactly 50 with one immutable reward", "weekly reward invariant expectation was not classified accurately");
  assert(rewardDiagnostics.firstFailure.rewardObservation?.actualXpDelta === 0, "structured reward delta was not recovered");
  assert(rewardDiagnostics.firstFailure.rewardObservation?.actualWeeklyXpDelta === 0, "structured weekly reward delta was not recovered");
  assert(rewardDiagnostics.firstFailure.rewardObservation?.weeklyXpBefore === 100 && rewardDiagnostics.firstFailure.rewardObservation?.weeklyXpAfter === 100, "structured weekly before/after values were not recovered");
  assert(rewardDiagnostics.firstFailure.rewardObservation?.expectedLedgerRows === 1, "structured ledger expectation was not recovered");
  assert(rewardDiagnostics.firstFailure.rewardObservation?.completionState === "active", "assignment completion state was not recovered");
  assert(rewardDiagnostics.firstFailure.rewardObservation?.rewardState === false, "assignment reward state was not recovered");
  assert(parseRewardObservation([rewardLine])?.finalRpcStatus === 200, "reward RPC status was not parsed");
  assert(safeRewardObservation({ lessonId: "setup", access_token: "secret", actualXpDelta: 0 }).access_token === undefined, "reward diagnostics copied a credential field");
  const contextual = parseChildDiagnostics("FAIL B setup assignment replay call #2 — unexpected HTTP 409");
  assert(contextual.firstFailure.lessonId === "setup" && contextual.firstFailure.accountRole === "B" && contextual.firstFailure.concurrencyAttempt === 2, "security diagnostics did not preserve safe lesson/account/concurrency context");
  const blocked = parseChildDiagnostics("BLOCKED — disposable account sign-in failed with HTTP 400");
  assert(blocked.firstFailure.category === "FIXTURE_VALIDATION" && blocked.firstFailure.actual.includes("HTTP 400"), "top-level blocked child failure was not captured");
  const empty = parseChildDiagnostics("PASS complete\n");
  assert(empty.failureCount === 0 && empty.firstFailure === null, "successful child output was misclassified");
}

function testRunScopedFixtureBoundary() {
  const scoped = fs.readFileSync(path.join(root, "scripts", "lesson-task-security-run-scoped.cjs"), "utf8");
  const browser = fs.readFileSync(path.join(root, "scripts", "lesson-task-fresh-fixture-browser-e2e.cjs"), "utf8");
  const runnerSource = fs.readFileSync(runner, "utf8");
  assert(/acquireDisposableFixture\(\{[^}]*slot: "a"/.test(scoped) && /acquireDisposableFixture\(\{[^}]*slot: "b"/.test(scoped), "security run does not acquire two owned run-scoped fixtures");
  assert(/process\.env\.E2E_EMAIL\s*=\s*fixtures\[0\]\.email/.test(scoped) && /process\.env\.E2E_SECOND_EMAIL\s*=\s*fixtures\[1\]\.email/.test(scoped), "security run does not bind child authentication to owned fixtures");
  assert(/for \(const fixture of fixtures\.reverse\(\)\)/.test(scoped) && /releaseDisposableFixture\(fixture/.test(scoped), "security run lacks ownership-checked fixture release");
  assert(/cleanupOwnedFixtures\(runId/.test(scoped), "security run does not reclaim only previously owned fixtures for a resumed run");
  assert(/setRunOwnedFixtureContext\(process\.env/.test(scoped), "security run does not pass the authoritative parent-owned fixture context to the child");
  assert(/NSCHESS_E2E_FIXTURE_MODE/.test(scoped) && /fixtureAEmail/.test(scoped) && /fixtureBEmail/.test(scoped), "security run does not restore the parent-owned fixture context after the child exits");
  assert(!/provision-e2e-account|reset\s*\([^)]*assignment|deleteAssignment/i.test(scoped), "security run can fall back to permanent-account provisioning or destructive assignment reset");
  assert(/cleanupOwnedFixtures\(runId/.test(browser) && /acquireDisposableFixture/.test(browser) && /releaseDisposableFixture/.test(browser), "browser child does not share run-owned fixture cleanup and allocation");
  assert(/lesson-task-security-run-scoped\.cjs/.test(runnerSource) && !/scriptResult\([^\n]+lesson-task-security-e2e\.cjs/.test(runnerSource), "acceptance runner bypasses run-scoped fixture isolation");
}

function testCheckpointRecoveryDecisions() {
  assert(freshVerifyDecision(3) === "APPLY", "fresh absent contract did not proceed to apply");
  assert(freshVerifyDecision(0) === "VERIFIED", "fresh present contract was not accepted as verified");
  assert(freshVerifyDecision(4) === "BLOCK", "fresh partial contract did not block");
  assert(freshVerifyDecision(1) === "BLOCK", "fresh executor error did not block");
  assert(reconcileDecision("INSPECTING", 0) === "VERIFIED", "successful inspection was not resumable as verified");
  assert(reconcileDecision("APPLY_FAILED", 3) === "REPLAY", "pre-apply failure did not permit exact replay after absence proof");
  for (const status of ["APPLYING", "APPLIED", "VERIFYING"]) {
    assert(reconcileDecision(status, 3) === "BLOCK", `${status} checkpoint could replay after uncertain apply state`);
  }
  assert(reconcileDecision("VERIFIED", 3) === "BLOCK", "forged VERIFIED checkpoint could skip absent remote state");
  assert(reconcileDecision("APPLIED", 4) === "BLOCK", "verification contract failure did not stop the chain");
  assert(reconcileDecision("INSPECTING", 4) === "BLOCK", "unexpected inspection error did not stop the chain");
  assert(reconcileDecision("APPLY_FAILED", 0) === "VERIFIED", "lost apply response with present remote contract was not reconciled as verified");
  const runnerSource = fs.readFileSync(runner, "utf8");
  assert(/invokeSqlExecutor\("verify-absent"/.test(runnerSource), "uncertain checkpoints lack an explicit read-only absence proof before replay");
}

function testRunCollisionGuard() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nschess-run-collision-"));
  const previous = process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR;
  process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = directory;
  try {
    const runId = "rcollision123456";
    const paths = writeArtifact({ runId, status: "RUNNING", projectRef: approvedProjectRef, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), phases: [], migrationCheckpoints: {} });
    assert(fs.existsSync(paths.json), "collision fixture artifact was not created");
    expectBlocked(() => assertFreshArtifact(runId), "duplicate run ID");
  } finally {
    if (previous === undefined) delete process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR; else process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function testTargetAndOrderGuards() {
  assertExactTarget({ E2E_SUPABASE_URL: `https://${approvedProjectRef}.supabase.co/`, E2E_BASE_URL: "http://127.0.0.1:4173/" });
  expectBlocked(() => assertExactTarget({ E2E_SUPABASE_URL: "https://jfrvoykwowzthlvzwsmi.supabase.co/", E2E_BASE_URL: "http://127.0.0.1:4173/" }), "production project");
  expectBlocked(() => assertExactTarget({ E2E_SUPABASE_URL: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co/", E2E_BASE_URL: "http://127.0.0.1:4173/" }), "unregistered project");
  expectBlocked(() => assertMigrationSequence(migrationChain.slice(0, 4)), "missing 20260930 guard");
  expectBlocked(() => assertMigrationSequence([...migrationChain].reverse()), "wrong migration order");
  validateMigrationFiles();
}

function testCredentialShape() {
  const { requiredConfiguration } = require("./test-environment.cjs");
  const previous = { secret: process.env.SUPABASE_SECRET_KEY, service: process.env.SUPABASE_SERVICE_ROLE_KEY };
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const result = requiredConfiguration({
      E2E_ENVIRONMENT: "staging",
      E2E_BASE_URL: "http://127.0.0.1:4173/",
      E2E_SUPABASE_URL: `https://${approvedProjectRef}.supabase.co/`,
      E2E_SUPABASE_ANON_KEY: "anon-placeholder",
      E2E_EMAIL: "nschess-e2e-12345678@proton.me",
      E2E_PASSWORD: "safe-placeholder",
      E2E_REALTIME_ENABLED: "1"
    }, { requireSecondary: false });
    assert(result.missing.includes("SUPABASE_SECRET_KEY (preferred) or SUPABASE_SERVICE_ROLE_KEY"), "missing privileged credential was not reported");
  } finally {
    if (previous.secret === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = previous.secret;
    if (previous.service === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = previous.service;
  }
}

function testCleanupAndArtifact() {
  const runId = "rregression123456";
  assert(safeCleanupCommand(runId).includes(`--run-id ${runId}`), "cleanup command does not pin the run ID");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nschess-runner-regression-"));
  const prior = process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR;
  process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = directory;
  const paths = writeArtifact({
    runId,
    status: "BLOCKED",
    projectRef: approvedProjectRef,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    phases: [{ name: "negative", status: "BLOCKED", detail: "no secret" }],
    migrationCheckpoints: {},
    finalVerifierFailure: {
      phase: "security.final-sql",
      assertions: [{ assertionId: "final.ledger.fixed-exact-once", contract: "ledger", expected: true, actual: false, object: "private evidence", classification: "CONTRACT_PARTIAL" }]
    }
  });
  const json = fs.readFileSync(paths.json, "utf8");
  const markdown = fs.readFileSync(paths.markdown, "utf8");
  assert(fs.existsSync(paths.json) && fs.existsSync(paths.markdown), "runner artifacts were not generated");
  assert(!/SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY|Bearer\s+|password\s*=/i.test(`${json}\n${markdown}`), "artifact contains credential-like text");
  assert(markdown.includes("Structured final-verifier diagnostics") && markdown.includes("final.ledger.fixed-exact-once"), "artifact markdown omitted structured final-verifier diagnostics");
  const source = fs.readFileSync(runner, "utf8");
  assert(/delete state\.securityFailure/.test(source) && /delete state\.finalVerifierFailure/.test(source), "resumed runs retain stale phase diagnostics");
  if (prior === undefined) delete process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR; else process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = prior;
  fs.rmSync(directory, { recursive: true, force: true });
}

function main() {
  testInert();
  testExplicitAcknowledgement();
  testRepositoryOwnedSqlExecutor();
  testNoExternalHookDependency();
  testManagementTokenChildBoundary();
  testSecurityFailureDiagnostics();
  testRunScopedFixtureBoundary();
  testCheckpointRecoveryDecisions();
  testRunCollisionGuard();
  testTargetAndOrderGuards();
  testCredentialShape();
  testCleanupAndArtifact();
  console.log("PASS lesson acceptance runner regression (inert mode, repository-owned SQL allowlist/TOCTOU, target/order/credential guards, cleanup ownership, artifact redaction)");
}

main();
