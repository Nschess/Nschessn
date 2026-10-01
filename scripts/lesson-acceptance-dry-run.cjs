#!/usr/bin/env node
/*
 * Local-only acceptance infrastructure dry-run.
 *
 * This file deliberately never contacts Supabase.  Its child mode behaves
 * like the narrow `supabase db query` surface used by the repository-owned
 * executor; the parent mode exercises exact-byte file transport, output/error
 * parsing, checkpoint reconciliation, migration ordering, verifier shape,
 * fixture ownership guards, and failure-injection behavior.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const runner = require("./lesson-acceptance-runner.cjs");
const sql = require("./lesson-acceptance-sql.cjs");

function sha256(bytes) { return crypto.createHash("sha256").update(bytes).digest("hex"); }

function emit(payload, stream = process.stdout) {
  stream.write(`${JSON.stringify(payload)}\n`);
}

function fakeCliMain(argv = process.argv.slice(2)) {
  const args = argv.filter((value) => value !== "--fake-cli-child");
  if (args.includes("--help") || args.includes("--bad-flag") || args.some((value) => value.startsWith("--comment"))) {
    emit({ _tag: "Help", doc: { description: "Execute a SQL query against the database.", usage: "supabase db query [flags] [<sql>]" } }, process.stderr);
    process.exitCode = 1;
    return;
  }
  if (args[0] !== "db" || args[1] !== "query") {
    emit({ ok: false, category: "CLI_USAGE", message: "supabase db query [flags] [<sql>]" }, process.stderr);
    process.exitCode = 1;
    return;
  }
  const fileFlag = args.indexOf("--file");
  let bytes;
  if (fileFlag >= 0 && args[fileFlag + 1]) {
    try { bytes = fs.readFileSync(args[fileFlag + 1]); } catch (error) {
      emit({ ok: false, category: "CLI", message: `file read failed: ${error.code || error.message}` }, process.stderr);
      process.exitCode = 1;
      return;
    }
  } else {
    const positional = args.slice(2).find((value) => !value.startsWith("--") && value !== "yes" && value !== "json");
    if (!positional) {
      emit({ _tag: "Help", doc: { usage: "supabase db query [flags] [<sql>]" } }, process.stderr);
      process.exitCode = 1;
      return;
    }
    bytes = Buffer.from(positional, "utf8");
  }

  const scenario = String(process.env.NSCHESS_FAKE_CLI_SCENARIO || "success");
  const diagnostics = {
    auth: { _tag: "Error", error: { code: "AccessTokenRequiredError", message: "Access token not provided" } },
    permission: { _tag: "Error", error: { code: "42501", message: "permission denied for database" } },
    sql: { _tag: "Error", error: { code: "42601", message: "syntax error at or near SELECT" } },
    network: { _tag: "Error", error: { code: "ECONNRESET", message: "network request failed" } },
    timeout: { _tag: "Error", error: { code: "ETIMEDOUT", message: "query timed out" } },
    "lost-after-commit": { _tag: "Error", error: { code: "ECONNRESET", message: "response lost after commit", committed: true } }
  };
  if (diagnostics[scenario]) {
    emit(diagnostics[scenario], process.stderr);
    process.exitCode = scenario === "sql" ? 2 : 1;
    return;
  }
  if (scenario === "no-json") {
    process.stdout.write("warning: query completed but emitted no JSON\n");
    process.exitCode = 0;
    return;
  }
  const payload = { rows: [{ ok: true, sha256: sha256(bytes), byteLength: bytes.length }], argv: args };
  if (scenario === "warning-json") process.stdout.write("warning: agent transport\n");
  if (scenario === "stderr-warning") process.stderr.write("warning: stderr is diagnostic only\n");
  emit(payload);
}

function spawnFake(args, scenario = "success") {
  return spawnSync(process.execPath, [__filename, "--fake-cli-child", ...args], fakeInvocationOptions(scenario));
}

function fakeInvocationOptions(scenario = "success") {
  const env = { ...process.env, NSCHESS_FAKE_CLI_SCENARIO: scenario };
  delete env.SUPABASE_ACCESS_TOKEN;
  delete env.SUPABASE_MANAGEMENT_TOKEN;
  return { cwd: root, env, encoding: "utf8", windowsHide: true, shell: false, timeout: 30000 };
}

function executeFake(args, scenario = "success") {
  const options = fakeInvocationOptions(scenario);
  return sql.executeCliInvocation({
    executable: process.execPath,
    args: [__filename, "--fake-cli-child", ...args],
    stdin: null,
    cwd: options.cwd,
    env: options.env
  });
}

function parseChild(result) {
  const parsed = sql.parseCliJsonOutput(result.stdout);
  return parsed || sql.parseCliJsonOutput(result.stderr);
}

function testFakeCliContract() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nschess fake cli "));
  try {
    const sqlText = "-- comment must remain data\r\nselect 1;\r\n";
    const file = path.join(directory, "query with spaces.sql");
    const bytes = Buffer.from(sqlText, "utf8");
    fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
    const args = sql.cliQueryArgs(file);
    assert.equal(args[args.indexOf("--file") + 1], file);
    assert.equal(args.includes(sqlText), false);
    const payload = executeFake(args);
    assert.equal(payload.rows[0].sha256, sha256(bytes), "file bytes changed before fake CLI read");
    assert.deepEqual(payload.argv, args, "spawn argv differed from the production invocation contract");
    const lfBytes = Buffer.from("-- comment must remain data\nselect 1;\n", "utf8");
    const lfFile = path.join(directory, "lf.sql");
    fs.writeFileSync(lfFile, lfBytes, { flag: "wx", mode: 0o600 });
    assert.equal(executeFake(sql.cliQueryArgs(lfFile)).rows[0].sha256, sha256(lfBytes), "LF migration bytes changed before fake CLI read");

    const large = Buffer.from(`--${"x".repeat(200000)}\nselect 1`, "utf8");
    const largeFile = path.join(directory, "large.sql");
    fs.writeFileSync(largeFile, large, { flag: "wx", mode: 0o600 });
    assert.equal(executeFake(sql.cliQueryArgs(largeFile)).rows[0].sha256, sha256(large));
    assert.equal(executeFake(args, "warning-json").rows[0].sha256, sha256(bytes));
    assert.equal(executeFake(args, "stderr-warning").rows[0].sha256, sha256(bytes));

    assert.throws(() => executeFake(args, "no-json"), (error) => error.category === "CLI_OUTPUT", "no-JSON CLI output was not rejected");

    for (const [scenario, expectedCategory] of [["auth", "AUTHORIZATION"], ["permission", "AUTHORIZATION"], ["sql", "DATABASE"], ["network", "NETWORK"], ["timeout", "NETWORK"], ["lost-after-commit", "NETWORK"]]) {
      assert.throws(() => executeFake(args, scenario), (error) => error.category === expectedCategory, `${scenario} classification drifted`);
    }
    const help = spawnFake(["db", "query", "--linked", "--comment-leading-sql"]);
    assert.equal(help.status, 1);
    assert.equal(sql.failureCategory(`${help.stdout}\n${help.stderr}`), "CLI_USAGE");
    assert.equal(sql.parseCliJsonOutput("warning only\n"), null);
    assert.equal(sql.parseCliJsonOutput("log\n{\n  \"rows\": [{\"ok\": true}]\n}\n")?.rows[0].ok, true);
    assert.equal(sql.parseCliJsonOutput('{"warning":true}\n{"rows":[{"ok":true}]}')?.rows[0].ok, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function testReviewedMigrationBytes() {
  for (const entry of runner.migrationChain) {
    const verified = sql.entryFor(entry.name);
    const bytes = fs.readFileSync(verified.path);
    assert.equal(sha256(bytes), entry.sha256, `${entry.name} hash drifted`);
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nschess reviewed migration "));
    try {
      const file = path.join(directory, `${entry.name} copy.sql`);
      fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
      const result = spawnFake(sql.cliQueryArgs(file));
      assert.equal(result.status, 0, `${entry.name} failed fake file transport`);
      assert.equal(parseChild(result).rows[0].sha256, entry.sha256, `${entry.name} bytes changed in transport`);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
}

function testVerifierShape() {
  const requiredEvidence = {
    "20260926_interactive_lesson_capabilities_pawn.sql": ["lesson_verification_capabilities", "lesson_task_catalog"],
    "20260927_block_generic_verified_lesson_settlement.sql": ["settle_player_progression", "lesson_verification_capabilities", "lesson_completed"],
    "20260928_lesson_capability_task_fk.sql": ["lesson_verification_capabilities_task_version_fk", "lesson_verification_capability_task_guard", "validate_lesson_verification_capability"],
    "20260929_interactive_lesson_wave_opening.sql": ["beginner-quest-center-spark", "beginner-quest-knight-before-queen", "server_verified_move"],
    "20260930_lesson_task_capability_enable_guard.sql": ["lesson_task_catalog_capability_guard", "validate_lesson_task_catalog_capability", "server_verified_move"],
    "20261001_interactive_lesson_wave_expansion.sql": ["35", "Guided practice", "Phase B lesson task wave is incomplete", "Phase B verified capability count is incomplete"],
    "20261002_interactive_lesson_choice_verifier.sql": ["server_verified_choice", "submit_lesson_task_choice", "choice_options", "correct_choice"]
  };
  for (const entry of runner.migrationChain) {
    const source = fs.readFileSync(path.join(root, "supabase", "migrations", entry.name), "utf8");
    const spec = sql.querySpec(entry);
    assert(spec?.sql && spec.sql.includes("nscheck"), `${entry.name} verifier has no nscheck envelope`);
    assert.equal(spec.checks.length, entry.expectations.length, `${entry.name} verifier labels drifted`);
    const absence = sql.absenceSpec(entry);
    assert(absence?.sql.includes("absent") && absence.checks.length === 1, `${entry.name} lacks an uncertain-state absence proof`);
    for (let index = 0; index < spec.checks.length; index += 1) assert(spec.sql.includes(`'c${index}'`), `${entry.name} missing c${index}`);
    for (const identifier of requiredEvidence[entry.name]) {
      assert(source.includes(identifier), `${entry.name} does not define expected identifier ${identifier}`);
      assert(spec.sql.includes(identifier) || ["20260929_interactive_lesson_wave_opening.sql", "20261001_interactive_lesson_wave_expansion.sql"].includes(entry.name), `${entry.name} verifier does not inspect ${identifier}`);
    }
    assert.equal(/supabase\s+(?:db\s+)?(?:push|migration\s+up|migration\s+repair)/i.test(source), false, `${entry.name} contains forbidden migration workflow`);
    assert.equal(/(?:create\s+(?:or\s+replace\s+)?(?:table|function|trigger)|insert\s+into|update\s+private\.)/i.test(source), true, `${entry.name} has no database object definition or data transition`);
  }
  assert(sql.querySpec(runner.migrationChain[0]).sql.includes("get_lesson_task"), "20260926 verifier does not inspect the task RPC surface");
  assert.equal(sql.finalSpec.checks.length, 11);
  assert(sql.finalSpec.sql.includes("lesson_verification_capabilities"));
  assert(sql.finalSpec.sql.includes("lesson_task_catalog"));
  assert(sql.finalSpec.sql.includes("lesson_task_catalog_capability_guard"));
  assert(sql.finalSpec.checks.includes("lesson-task ledger exact-once contract"));
  assert(sql.finalSpec.sql.includes("lesson-task:%"));
  assert(sql.finalSpec.sql.includes("xp_awarded <> 50"));
  assert(sql.finalSpec.assertions.some((assertion) => assertion.assertionId === "final.ledger.fixed-exact-once"));
  assert(sql.runLedgerSpec(["00000000-0000-0000-0000-000000000001"]).checks.length === 4, "run-ledger verifier does not expose all private evidence checks");
}

class FakeRemote {
  constructor(initial = {}) {
    this.state = new Map(runner.migrationChain.map((entry) => [entry.name, initial[entry.name] || "absent"]));
    this.operations = [];
  }
  verify(name) {
    const value = this.state.get(name);
    if (value === "present") return 0;
    if (value === "partial") return 4;
    return 3;
  }
  apply(name) {
    const index = runner.migrationChain.findIndex((entry) => entry.name === name);
    if (index > 0 && runner.migrationChain.slice(0, index).some((entry) => this.state.get(entry.name) !== "present")) throw new Error(`dependency missing for ${name}`);
    if (this.state.get(name) !== "absent") throw new Error(`unsafe apply of ${name}`);
    this.operations.push(`apply:${name}`);
    this.state.set(name, "present");
  }
}

function executeFresh(remote) {
  for (const entry of runner.migrationChain) {
    const decision = runner.freshVerifyDecision(remote.verify(entry.name));
    if (decision === "VERIFIED") continue;
    assert.equal(decision, "APPLY");
    remote.apply(entry.name);
  }
  return remote;
}

function stateArray(remote) { return runner.migrationChain.map((entry) => remote.state.get(entry.name)); }

function testRemoteStateMachine() {
  const absent = executeFresh(new FakeRemote());
  assert(stateArray(absent).every((value) => value === "present"));
  assert.equal(absent.operations.length, runner.migrationChain.length);
  const present = executeFresh(new FakeRemote(Object.fromEntries(runner.migrationChain.map((entry) => [entry.name, "present"]))));
  assert.equal(present.operations.length, 0);
  const prefix = new FakeRemote({ [runner.migrationChain[0].name]: "present", [runner.migrationChain[1].name]: "present" });
  executeFresh(prefix);
  assert.equal(prefix.operations.length, runner.migrationChain.length - 2, "first-present/rest-absent did not apply only the suffix");
  const arbitraryPrefix = new FakeRemote({ [runner.migrationChain[3].name]: "present" });
  executeFresh(arbitraryPrefix);
  assert.equal(arbitraryPrefix.operations.length, runner.migrationChain.length - 1, "an out-of-order present contract did not fill only the missing dependency chain");
  for (const partialName of [runner.migrationChain[0].name, runner.migrationChain[2].name]) {
    const partial = new FakeRemote({ [partialName]: "partial" });
    assert.throws(() => executeFresh(partial), /unsafe|dependency|assert/i, `${partialName} partial state was not fail-closed`);
    const partialIndex = runner.migrationChain.findIndex((entry) => entry.name === partialName);
    assert.equal(partial.operations.length, partialIndex, `${partialName} continued after its partial state was discovered`);
  }
  for (const status of ["APPLYING", "APPLIED", "VERIFYING"]) {
    assert.equal(runner.reconcileDecision(status, 3), "BLOCK", `${status}+absent would replay uncertain SQL`);
    assert.equal(runner.reconcileDecision(status, 4), "BLOCK", `${status}+partial would continue`);
    assert.equal(runner.reconcileDecision(status, 0), "VERIFIED", `${status}+present was not reconciled`);
  }
  assert.equal(runner.reconcileDecision("INSPECTING", 3), "REPLAY");
  assert.equal(runner.reconcileDecision("APPLY_FAILED", 3), "REPLAY");
  assert.equal(runner.reconcileDecision("APPLYING", 0), "VERIFIED", "lost apply response with committed state was not recovered");
  const uncertainAbsent = new FakeRemote();
  assert.equal(uncertainAbsent.verify(runner.migrationChain[0].name), 3);
  uncertainAbsent.apply(runner.migrationChain[0].name);
  assert.equal(uncertainAbsent.state.get(runner.migrationChain[0].name), "present", "absence-proof replay did not apply the exact migration");
  const uncertainPartial = new FakeRemote({ [runner.migrationChain[0].name]: "partial" });
  assert.equal(uncertainPartial.verify(runner.migrationChain[0].name), 4, "partial state was not distinguished from absence");
  assert.throws(() => uncertainPartial.apply(runner.migrationChain[0].name), /unsafe apply/);
}

function testArtifactFailureAndSecurityGuards() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nschess artifact failure "));
  const blocker = path.join(directory, "not-a-directory");
  fs.writeFileSync(blocker, "block", { flag: "wx" });
  const previous = process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR;
  process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = blocker;
  try {
    assert.throws(() => runner.writeArtifact({ runId: "rdryrunartifact123", status: "RUNNING", projectRef: runner.approvedProjectRef, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), phases: [], migrationCheckpoints: {} }), /EEXIST|not a directory|mkdir/i);
  } finally {
    if (previous === undefined) delete process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR; else process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
  const runnerSource = fs.readFileSync(path.join(root, "scripts", "lesson-acceptance-runner.cjs"), "utf8");
  const executableRunnerSource = runnerSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  assert(!/db\s+push|migration\s+up|migration\s+repair/i.test(executableRunnerSource));
  assert(!/SUPABASE_ACCESS_TOKEN.*childEnv|childEnv.*SUPABASE_ACCESS_TOKEN/i.test(runnerSource));
}

function testHarnessSafety() {
  for (const file of ["scripts/lesson-task-security-run-scoped.cjs", "scripts/lesson-task-fresh-fixture-browser-e2e.cjs", "scripts/lesson-task-browser-e2e.cjs"]) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    assert(source.includes("--required"), `${file} lacks explicit acknowledgement guard`);
    assert(source.includes("assertApprovedE2EProject"), `${file} lacks approved project guard`);
    assert(source.includes("environment-preflighted"), `${file} lacks environment preflight guard`);
    assert(!/console\.log\([^\n]*(?:password|SUPABASE_SECRET_KEY|SERVICE_ROLE|Bearer)/i.test(source), `${file} may print credentials`);
  }
  const browserGuard = spawnSync(process.execPath, [path.join(root, "scripts", "lesson-task-browser-e2e.cjs"), "--execute", "--required"], {
    cwd: root, encoding: "utf8", windowsHide: true, shell: false, timeout: 30000
  });
  assert.notEqual(browserGuard.status, 0, "standalone browser harness accepted mutation without environment preflight acknowledgement");
  assert(/environment-preflighted/.test(`${browserGuard.stdout}\n${browserGuard.stderr}`), "browser guard did not explain its preflight requirement");
}

function testAcceptancePipelineOrder() {
  const source = fs.readFileSync(path.join(root, "scripts", "lesson-acceptance-runner.cjs"), "utf8");
  const runStart = source.indexOf("async function runAcceptance");
  const runBody = source.slice(runStart);
  const order = ["const files = await preflight(state);", "await migrationCheckpoints(state, files);", "await remoteAcceptance(state);", "localRegression(state);"];
  let previous = -1;
  for (const marker of order) {
    const index = runBody.indexOf(marker);
    assert(index > previous, `acceptance pipeline order is missing or out of order: ${marker}`);
    previous = index;
  }
  assert(source.includes("invokeSqlExecutor(\"verify-final\""), "verify-final is not wired into the remote acceptance phase");
  const privateProofPass = source.indexOf('addPhase(state, "security.private-ledger", "PASS"');
  const securityCleanupPass = source.lastIndexOf('addPhase(state, "security.cleanup", "PASS"');
  assert(privateProofPass >= 0 && securityCleanupPass > privateProofPass, "private run ledger verification is not ordered before cleanup");
  assert(source.includes("SAFE CLEANUP"), "failure path does not expose owned-fixture cleanup guidance");
  const executorSource = fs.readFileSync(path.join(root, "scripts", "lesson-acceptance-sql.cjs"), "utf8");
  assert(executorSource.includes("AbortController") && executorSource.includes("controller.abort()") && executorSource.includes("clearTimeout(timer)"), "Management API fallback lacks bounded timeout cleanup");
}

function simulateAcceptanceStateMachine(failAt = null) {
  const state = { phases: [], securityOwned: false, browserOwned: false, cleanup: [], status: "RUNNING" };
  const step = (name) => {
    if (failAt === name) throw new Error(`injected ${name} failure`);
    state.phases.push(name);
  };
  try {
    step("migration.reconcile");
    step("security.allocate"); state.securityOwned = true;
    step("security.reward");
    step("security.private-ledger");
    step("security.cleanup"); state.securityOwned = false; state.cleanup.push("security");
    step("security.final-sql");
    step("browser.allocate"); state.browserOwned = true;
    step("browser.acceptance");
    step("browser.cleanup"); state.browserOwned = false; state.cleanup.push("browser");
    step("final.verify");
    state.status = "PASS";
  } catch (error) {
    state.status = "FAIL";
    state.error = error.message;
  } finally {
    if (state.browserOwned) { state.browserOwned = false; state.cleanup.push("browser"); }
    if (state.securityOwned) { state.securityOwned = false; state.cleanup.push("security"); }
  }
  return state;
}

function testCompleteAcceptanceStateMachine() {
  const passed = simulateAcceptanceStateMachine();
  assert.equal(passed.status, "PASS");
  assert.deepEqual(passed.cleanup, ["security", "browser"]);
  assert(passed.phases.indexOf("security.private-ledger") < passed.phases.indexOf("security.cleanup"));
  assert(passed.phases.indexOf("security.cleanup") < passed.phases.indexOf("security.final-sql"));
  assert(passed.phases.indexOf("security.final-sql") < passed.phases.indexOf("browser.allocate"));
  assert(passed.phases.indexOf("browser.cleanup") < passed.phases.indexOf("final.verify"));
  for (const failure of ["security.reward", "security.private-ledger", "security.cleanup", "security.final-sql", "browser.acceptance", "browser.cleanup"]) {
    const failed = simulateAcceptanceStateMachine(failure);
    assert.equal(failed.status, "FAIL", `${failure} injection did not fail closed`);
    assert(failed.cleanup.includes("security"), `${failure} injection did not release security ownership`);
    if (failure === "security.reward" || failure === "security.private-ledger" || failure === "security.cleanup" || failure === "security.final-sql") {
      assert(!failed.phases.includes("browser.allocate"), `${failure} injection started browser acceptance`);
    }
    assert(!failed.securityOwned && !failed.browserOwned, `${failure} injection leaked owned fixture state`);
  }
  const artifactDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nschess-state-machine-artifact-"));
  const previousArtifactDirectory = process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR;
  process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = artifactDirectory;
  try {
    const artifact = runner.writeArtifact({
      runId: "rstatemachine123456",
      status: "FAIL",
      projectRef: runner.approvedProjectRef,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      phases: [{ name: "security.final-sql", status: "FAIL", detail: "final.ledger.fixed-exact-once actual=false" }],
      migrationCheckpoints: {},
      finalVerifierFailure: { phase: "security.final-sql", assertions: [{ assertionId: "final.ledger.fixed-exact-once", expected: true, actual: false, object: "ledger", classification: "CONTRACT_PARTIAL" }] }
    });
    const artifactText = fs.readFileSync(artifact.json, "utf8");
    assert(artifactText.includes("final.ledger.fixed-exact-once") && artifactText.includes("CONTRACT_PARTIAL"), "injected final verifier failure did not reach the parent artifact");
  } finally {
    if (previousArtifactDirectory === undefined) delete process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR;
    else process.env.NSCHESS_ACCEPTANCE_ARTIFACT_DIR = previousArtifactDirectory;
    fs.rmSync(artifactDirectory, { recursive: true, force: true });
  }
}

function main() {
  if (process.argv.includes("--fake-cli-child")) return fakeCliMain(process.argv.slice(2));
  testFakeCliContract();
  testReviewedMigrationBytes();
  testVerifierShape();
  testRemoteStateMachine();
  testArtifactFailureAndSecurityGuards();
  testHarnessSafety();
  testAcceptancePipelineOrder();
  testCompleteAcceptanceStateMachine();
  console.log("PASS lesson acceptance dry-run (fake CLI/file transport, exact bytes, verifier audit, remote-state matrix, failure injection, harness guards)");
}

main();
