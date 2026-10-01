#!/usr/bin/env node
/*
 * Opt-in live proof for Interactive Lessons Phase 2 / Slice 1.
 *
 * This harness never applies migrations, resets/deletes assignments, or uses
 * a service credential for lesson RPCs. It is inert without --execute and
 * requires the repository's existing approved-project and disposable-account
 * gates before it authenticates or mutates a lesson assignment.
 *
 * Run after 20260925 has been applied to the reviewed E2E project:
 *   node scripts/lesson-task-security-e2e.cjs --execute --required
 */
const path = require("path");
const { spawnSync } = require("child_process");
const { assertApprovedE2EProject } = require("./e2e-config.cjs");
const { EnvironmentBlockedError, loadPublicEnvironment, requiredConfiguration } = require("./test-environment.cjs");
const { fixturePilots, fixtureChoices } = require("./lesson-task-fixtures.cjs");

const execute = process.argv.includes("--execute");
const required = process.argv.includes("--required");
let failures = 0;

const pilots = fixturePilots(path.resolve(__dirname, ".."));
const choices = fixtureChoices(path.resolve(__dirname, ".."));

const verifiedLessonIds = [...Object.keys(pilots), ...Object.keys(choices)];

function report(kind, name, detail = "") {
  console.log(`${kind.padEnd(5)} ${name}${detail ? ` — ${detail}` : ""}`);
}
function pass(name, detail = "") { report("PASS", name, detail); }
function skip(name, detail = "") { report("SKIP", name, detail); }
function fail(name, detail = "") { failures += 1; report("FAIL", name, detail); }
function assertCondition(condition, name, detail = "") {
  if (condition) pass(name, detail);
  else fail(name, detail);
}

// PostgREST masks an RPC that is present but not executable by the current
// role as HTTP 404 (often PGRST202).  A denied anonymous call is therefore
// not limited to 401/403. Any successful response remains a security failure;
// authenticated calls below independently prove the function surface exists.
function isDeniedRpcResponse(result) {
  return Boolean(result) && !result.ok && [401, 403, 404].includes(Number(result.status));
}

function requireDisposableE2EConfiguration() {
  const configuration = requiredConfiguration(loadPublicEnvironment(), { requireSecondary: true });
  const missing = [...configuration.missing];
  if (!configuration.secondaryEmail) missing.push("E2E_SECOND_EMAIL");
  if (!configuration.secondaryPassword) missing.push("E2E_SECOND_PASSWORD");
  if (configuration.issues.length || missing.length) {
    throw new EnvironmentBlockedError([
      ...configuration.issues.map((message) => `BLOCKED/ENVIRONMENT: ${message}`),
      ...(missing.length ? [`BLOCKED/ENVIRONMENT: missing required disposable E2E configuration: ${[...new Set(missing)].join(", ")}`] : [])
    ]);
  }
  return configuration;
}

async function requestJson(url, anonKey, { token = "", method = "POST", body, headers = {} } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      apikey: anonKey,
      Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, ok: response.ok, data, text };
}

async function passwordLogin(baseUrl, anonKey, email, password) {
  const result = await requestJson(`${baseUrl}/auth/v1/token?grant_type=password`, anonKey, {
    method: "POST",
    body: { email, password }
  });
  if (!result.ok || !result.data?.access_token) throw new Error(`disposable account sign-in failed with HTTP ${result.status}`);
  return result.data.access_token;
}

function assignmentProjection(value) {
  const task = value || {};
  return {
    assignmentId: String(task.assignmentId || ""),
    lessonId: String(task.lessonId || ""),
    state: String(task.state || ""),
    fen: String(task.fen || ""),
    revision: Number(task.revision || 0),
    attempts: Number(task.attempts || 0),
    wrongAttempts: Number(task.wrongAttempts || 0),
    completed: Boolean(task.completed),
    rewarded: Boolean(task.rewarded)
  };
}

function progressionProjection(value) {
  const progression = value || {};
  return {
    xp: Number(progression.xp || 0),
    // get_player_progression() exposes the canonical weekly projection as
    // { weekly: { xp, ... } }. Never treat a legacy/local top-level field as
    // the server value when checking verified lesson settlement.
    weeklyXp: Number(progression.weekly?.xp || 0),
    completedLessons: [...new Set(Array.isArray(progression.completedLessons) ? progression.completedLessons.map(String) : [])].sort()
  };
}

// The browser-role harness cannot read the private progression ledger. Keep a
// bounded, secret-free observation beside the strict reward assertion so a
// failed live run explains the observed state without weakening the contract.
function rewardObservation({ lessonId, beforeProjection, afterProjection, finalProjection, finalResult, replay, replayAfter }) {
  const before = beforeProjection || { xp: null, weeklyXp: null, completedLessons: [] };
  const after = afterProjection || { xp: null, weeklyXp: null, completedLessons: [] };
  const numericDelta = (left, right) => Number.isFinite(left) && Number.isFinite(right) ? right - left : null;
  return {
    assertionId: `${lessonId} completion awards exactly one canonical 50 XP reward`,
    lessonId: String(lessonId),
    expectedXpDelta: 50,
    actualXpDelta: numericDelta(before.xp, after.xp),
    xpBefore: before.xp,
    xpAfter: after.xp,
    expectedWeeklyXpDelta: 50,
    actualWeeklyXpDelta: numericDelta(before.weeklyXp, after.weeklyXp),
    weeklyXpBefore: before.weeklyXp,
    weeklyXpAfter: after.weeklyXp,
    completedBefore: before.completedLessons.includes(lessonId),
    completedAfter: after.completedLessons.includes(lessonId),
    expectedLedgerRows: 1,
    actualLedgerRows: null,
    ledgerVisibility: "private ledger; browser role cannot inspect rows",
    assignmentIdPresent: Boolean(finalProjection?.assignmentId),
    completionState: finalProjection?.state || null,
    rewardState: Boolean(finalProjection?.rewarded),
    completedState: Boolean(finalProjection?.completed),
    assignmentRevision: Number.isFinite(finalProjection?.revision) ? finalProjection.revision : null,
    finalRpcStatus: Number.isFinite(finalResult?.status) ? finalResult.status : null,
    finalRpcErrorCode: finalResult?.data?.code || finalResult?.data?.error_code || null,
    replayRpcStatus: Number.isFinite(replay?.status) ? replay.status : null,
    replayIdempotent: replay?.data?.idempotent === true,
    replayXpDelta: replayAfter ? numericDelta(after.xp, progressionProjection(replayAfter.data).xp) : null
  };
}

function rewardObservationDetail(observation) {
  return `reward_observation=${JSON.stringify(observation)}`;
}

function verifyRunPrivateLedger(target, assignmentIds) {
  const ids = [...new Set(assignmentIds.map((value) => String(value || "").toLowerCase()))];
  if (!ids.length || ids.some((value) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))) {
    fail("private run-scoped ledger exact-once proof", "assignment ownership evidence is unavailable");
    return;
  }
  const runId = String(process.env.NSCHESS_E2E_FIXTURE_RUN_ID || process.env.NSCHESS_ACCEPTANCE_RUN_ID || "").trim();
  if (!/^r[a-z0-9]{12,48}$/i.test(runId)) {
    fail("private run-scoped ledger exact-once proof", "owned fixture run context is unavailable");
    return;
  }
  const args = [
    path.join(__dirname, "lesson-acceptance-sql.cjs"),
    "--action", "verify-run-ledger",
    "--project-ref", target.projectRef,
    "--run-id", runId,
    ...ids.flatMap((assignmentId) => ["--assignment-id", assignmentId])
  ];
  const result = spawnSync(process.execPath, args, {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env },
    encoding: "utf8",
    windowsHide: true,
    shell: false,
    timeout: 20 * 60 * 1000
  });
  const lines = `${result.stdout || ""}\n${result.stderr || ""}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let evidence = null;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const candidate = JSON.parse(lines[index]);
      if (candidate && typeof candidate === "object") { evidence = candidate; break; }
    } catch { /* ignore non-JSON CLI diagnostics */ }
  }
  if (result.status !== 0 || evidence?.ok !== true || evidence?.action !== "verify-run-ledger") {
    const detail = typeof evidence?.message === "string" ? evidence.message.slice(0, 400) : "private SQL verifier did not return passing evidence";
    fail("private run-scoped ledger exact-once proof", detail);
    return;
  }
  pass("private run-scoped ledger exact-once proof", "completed assignment rows and fixed-50 ledger events verified before fixture release");
}

function assignmentInvariant(task) {
  return task.attempts >= 0
    && task.wrongAttempts >= 0
    && task.wrongAttempts <= task.attempts
    && (task.state === "completed") === task.completed
    && (task.state === "completed") === task.rewarded;
}

function containsPrivateField(value) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsPrivateField);
  return Object.entries(value).some(([key, nested]) => /solution|catalog|reward_xp|event_key|next_solution_step|source/i.test(key) || containsPrivateField(nested));
}

function rpcMissing(result, name) {
  return result.status === 404 && new RegExp(`${name}|function .* does not exist|PGRST202`, "i").test(`${result.text} ${JSON.stringify(result.data)}`);
}

async function getProgression(target, anonKey, token) {
  return requestJson(`${target.url}/rest/v1/rpc/get_player_progression`, anonKey, { token, body: {} });
}

async function getTask(target, anonKey, token, lessonId) {
  return requestJson(`${target.url}/rest/v1/rpc/get_lesson_task`, anonKey, { token, body: { p_lesson_id: lessonId } });
}

async function submitMove(target, anonKey, token, assignmentId, move, revision) {
  return requestJson(`${target.url}/rest/v1/rpc/submit_lesson_task_move`, anonKey, {
    token,
    body: { p_assignment_id: assignmentId, p_move_uci: move, p_expected_revision: revision }
  });
}

async function submitChoice(target, anonKey, token, assignmentId, choice, revision) {
  return requestJson(`${target.url}/rest/v1/rpc/submit_lesson_task_choice`, anonKey, {
    token,
    body: { p_assignment_id: assignmentId, p_choice: choice, p_expected_revision: revision }
  });
}

async function assertPrivateRelationNotExposedViaApi(target, anonKey, token, relation, primaryKey) {
  const base = `${target.url}/rest/v1/${relation}`;
  const privateProfile = { "Accept-Profile": "private", "Content-Profile": "private" };
  const probes = [
    ["SELECT", { method: "GET", headers: privateProfile }],
    ["INSERT", { method: "POST", body: {}, headers: privateProfile }],
    ["UPDATE", { method: "PATCH", body: {}, headers: privateProfile }],
    ["DELETE", { method: "DELETE", headers: privateProfile }]
  ];
  for (const [operation, options] of probes) {
    const suffix = operation === "UPDATE" || operation === "DELETE"
      ? `?${primaryKey}=eq.00000000-0000-0000-0000-000000000000`
      : "";
    const result = await requestJson(`${base}${suffix}`, anonKey, { token, ...options });
    assertCondition(!result.ok, `authenticated API access to private ${relation} ${operation} is rejected`, `HTTP ${result.status}`);
  }
}

async function observeNoMutation(target, anonKey, token, lessonId, expected, label) {
  const afterTask = await getTask(target, anonKey, token, lessonId);
  const afterProgression = await getProgression(target, anonKey, token);
  const same = afterTask.ok && afterProgression.ok
    && JSON.stringify(assignmentProjection(afterTask.data)) === JSON.stringify(expected.task)
    && JSON.stringify(progressionProjection(afterProgression.data)) === JSON.stringify(expected.progression);
  assertCondition(same, `${label} is non-mutating`, "assignment and canonical progression unchanged");
}

async function completeSequentialPilot(target, anonKey, actor, lessonId, assignment) {
  const before = await getProgression(target, anonKey, actor.token);
  if (!before.ok) {
    fail(`${lessonId} canonical snapshot before completion`, `HTTP ${before.status}`);
    return;
  }
  let current = assignmentProjection(assignment);
  let finalResult = null;
  for (const move of pilots[lessonId].moves) {
    const result = await submitMove(target, anonKey, actor.token, current.assignmentId, move, current.revision);
    finalResult = result;
    if (!result.ok) {
      const failedAfter = await getProgression(target, anonKey, actor.token);
      const failedTask = await getTask(target, anonKey, actor.token, lessonId);
      const observation = rewardObservation({
        lessonId,
        beforeProjection: progressionProjection(before.data),
        afterProjection: failedAfter.ok ? progressionProjection(failedAfter.data) : null,
        finalProjection: failedTask.ok ? assignmentProjection(failedTask.data) : current,
        finalResult: result
      });
      fail(`${lessonId} accepts verified move ${move}`, `HTTP ${result.status}; ${rewardObservationDetail(observation)}`);
      return;
    }
    const next = assignmentProjection(result.data);
    const expectedRevision = current.revision + 1;
    assertCondition(result.data?.accepted === true && next.revision === expectedRevision && assignmentInvariant(next),
      `${lessonId} server applies ${move}`, `revision ${next.revision}`);
    current = next;
  }
  const after = await getProgression(target, anonKey, actor.token);
  const finalTask = await getTask(target, anonKey, actor.token, lessonId);
  const beforeProjection = progressionProjection(before.data);
  const afterProjection = progressionProjection(after.data);
  const finalProjection = assignmentProjection(finalTask.data);
  assertCondition(finalTask.ok && finalProjection.state === "completed" && finalProjection.completed && finalProjection.rewarded
    && assignmentInvariant(finalProjection), `${lessonId} final assignment is completed and rewarded`, rewardObservationDetail(rewardObservation({
      lessonId, beforeProjection, afterProjection, finalProjection, finalResult
    })));
  const replayBefore = progressionProjection(after.data);
  const replay = await submitMove(target, anonKey, actor.token, current.assignmentId, pilots[lessonId].moves.at(-1), current.revision);
  const replayAfter = await getProgression(target, anonKey, actor.token);
  const rehydrated = await getTask(target, anonKey, actor.token, lessonId);
  const observation = rewardObservation({
    lessonId, beforeProjection, afterProjection, finalProjection, finalResult, replay, replayAfter
  });
  assertCondition(after.ok && afterProjection.xp === beforeProjection.xp + 50
    && afterProjection.weeklyXp === beforeProjection.weeklyXp + 50
    && afterProjection.completedLessons.includes(lessonId), `${lessonId} completion awards exactly one canonical 50 XP reward`, rewardObservationDetail(observation));
  assertCondition(replay.ok && replay.data?.idempotent === true && rehydrated.ok
    && assignmentProjection(rehydrated.data).assignmentId === current.assignmentId
    && JSON.stringify(progressionProjection(replayAfter.data)) === JSON.stringify(replayBefore),
  `${lessonId} replay and rehydration remain idempotent`, rewardObservationDetail(observation));
}

async function completeSequentialChoice(target, anonKey, actor, lessonId, assignment) {
  const before = await getProgression(target, anonKey, actor.token);
  if (!before.ok) { fail(`${lessonId} canonical snapshot before choice completion`, `HTTP ${before.status}`); return; }
  const fixture = choices[lessonId];
  let current = assignmentProjection(assignment);
  const wrong = await submitChoice(target, anonKey, actor.token, current.assignmentId, fixture.wrongChoice, current.revision);
  const wrongProjection = assignmentProjection(wrong.data);
  assertCondition(wrong.ok && wrong.data?.accepted === false && wrong.data?.reason === "incorrect"
    && wrongProjection.revision === current.revision + 1
    && wrongProjection.attempts === current.attempts + 1
    && wrongProjection.wrongAttempts === current.wrongAttempts + 1
    && assignmentInvariant(wrongProjection), `${lessonId} wrong choice preserves the assignment invariants`);
  current = wrongProjection;
  const finalResult = await submitChoice(target, anonKey, actor.token, current.assignmentId, fixture.correctChoice, current.revision);
  const after = await getProgression(target, anonKey, actor.token);
  const finalTask = await getTask(target, anonKey, actor.token, lessonId);
  const beforeProjection = progressionProjection(before.data);
  const afterProjection = progressionProjection(after.data);
  const finalProjection = assignmentProjection(finalTask.data);
  const observation = rewardObservation({ lessonId, beforeProjection, afterProjection, finalProjection, finalResult });
  assertCondition(finalResult.ok && finalProjection.completed && finalProjection.rewarded && assignmentInvariant(finalProjection),
    `${lessonId} final choice is completed and rewarded`, rewardObservationDetail(observation));
  assertCondition(after.ok && afterProjection.xp === beforeProjection.xp + 50
    && afterProjection.weeklyXp === beforeProjection.weeklyXp + 50
    && afterProjection.completedLessons.includes(lessonId), `${lessonId} choice completion awards exactly one canonical 50 XP reward`, rewardObservationDetail(observation));
  const replay = await submitChoice(target, anonKey, actor.token, current.assignmentId, fixture.correctChoice, current.revision + 1);
  const replayAfter = await getProgression(target, anonKey, actor.token);
  const rehydrated = await getTask(target, anonKey, actor.token, lessonId);
  assertCondition(replay.ok && replay.data?.idempotent === true && rehydrated.ok
    && JSON.stringify(progressionProjection(replayAfter.data)) === JSON.stringify(afterProjection),
  `${lessonId} choice replay and rehydration remain idempotent`, rewardObservationDetail(rewardObservation({ lessonId, beforeProjection, afterProjection, finalProjection, finalResult, replay, replayAfter })));
}

async function completeMateConcurrently(target, anonKey, actor, assignment) {
  const before = await getProgression(target, anonKey, actor.token);
  const current = assignmentProjection(assignment);
  const [first, second] = await Promise.all([
    submitMove(target, anonKey, actor.token, current.assignmentId, "f1f8", current.revision),
    submitMove(target, anonKey, actor.token, current.assignmentId, "f1f8", current.revision)
  ]);
  const after = await getProgression(target, anonKey, actor.token);
  const rehydrated = await getTask(target, anonKey, actor.token, "mate");
  const beforeProjection = progressionProjection(before.data);
  const afterProjection = progressionProjection(after.data);
  const finalTask = assignmentProjection(rehydrated.data);
  const responseStates = [first, second].filter((response) => response.ok).map((response) => response.data || {});
  const observation = rewardObservation({
    lessonId: "mate", beforeProjection, afterProjection, finalProjection: finalTask,
    finalResult: responseStates.find((response) => response.accepted === true) ? first : second,
    replay: responseStates.find((response) => response.idempotent === true) ? second : first,
    replayAfter: after
  });
  assertCondition(first.ok && second.ok && responseStates.some((response) => response.accepted === true)
    && responseStates.some((response) => response.idempotent === true),
  "mate concurrent first submissions serialize into one completion and one replay");
  assertCondition(rehydrated.ok && finalTask.state === "completed" && assignmentInvariant(finalTask)
    && afterProjection.xp === beforeProjection.xp + 50
    && afterProjection.weeklyXp === beforeProjection.weeklyXp + 50
    && afterProjection.completedLessons.includes("mate"),
  "mate concurrency records exactly one state transition and 50 XP reward", rewardObservationDetail(observation));
}

async function verifyGenericLegacyPath(target, anonKey, actor) {
  const before = await getProgression(target, anonKey, actor.token);
  if (!before.ok) {
    fail("generic lesson_completed precondition", `HTTP ${before.status}`);
    return;
  }
  const completed = new Set(progressionProjection(before.data).completedLessons);
  // Keep the generic compatibility probe on known practice-only lessons.
  // Pawn and every later promoted capability must fail closed through the
  // verified task adapter instead of being used as a legacy fallback.
  const candidate = ["bishop", "king", "check", "fork", "pin", "skewer", "beginner-quest-bishop-trail", "beginner-quest-knight-hop", "beginner-quest-skewer-mini"]
    .filter((lessonId) => !verifiedLessonIds.includes(lessonId))
    .find((lessonId) => !completed.has(lessonId));
  if (!candidate) {
    skip("generic lesson_completed temporary Slice 1 path", "all safe non-pilot fixture lessons are already canonically complete");
    return;
  }
  const first = await requestJson(`${target.url}/rest/v1/rpc/settle_player_progression`, anonKey, {
    token: actor.token,
    body: { p_event_key: `lesson-task-e2e:${candidate}:first`, p_event_type: "lesson_completed", p_activity_id: candidate, p_correct: true, p_xp_award: 1 }
  });
  const retry = await requestJson(`${target.url}/rest/v1/rpc/settle_player_progression`, anonKey, {
    token: actor.token,
    body: { p_event_key: `lesson-task-e2e:${candidate}:retry`, p_event_type: "lesson_completed", p_activity_id: candidate, p_correct: true, p_xp_award: 250 }
  });
  assertCondition(first.ok && first.data?.xpAwarded === 50 && first.data?.duplicate === false
    && retry.ok && retry.data?.xpAwarded === 0 && retry.data?.duplicate === true,
  "generic lesson_completed remains available with fixed exact-once 50 XP behavior");
}

async function verifyGenericVerifiedRejections(target, anonKey, actor) {
  for (const lessonId of verifiedLessonIds) {
    const before = await getProgression(target, anonKey, actor.token);
    const forged = await requestJson(`${target.url}/rest/v1/rpc/settle_player_progression`, anonKey, {
      token: actor.token,
      body: {
        p_event_key: `lesson-task-e2e:forged:${lessonId}`,
        p_event_type: "lesson_completed",
        p_activity_id: lessonId,
        p_correct: true,
        p_xp_award: 250
      }
    });
    const after = await getProgression(target, anonKey, actor.token);
    assertCondition(!forged.ok && before.ok && after.ok
      && JSON.stringify(progressionProjection(before.data)) === JSON.stringify(progressionProjection(after.data)),
    `generic lesson_completed rejects verified ${lessonId} without mutation`, `HTTP ${forged.status}`);
  }
}

async function main() {
  if (!execute) {
    skip("Interactive Lesson Task live security harness", "inert; invoke with --execute only after the guarded migration is applied");
    return;
  }
  if (!required) {
    fail("Interactive Lesson Task live security harness", "refusing mutation without --required");
    process.exitCode = 1;
    return;
  }

  const configuration = requireDisposableE2EConfiguration();
  const target = assertApprovedE2EProject({ E2E_SUPABASE_URL: configuration.supabaseUrl, E2E_BASE_URL: configuration.baseUrl });
  const anonKey = configuration.anonKey;

  // Check the public surface before authentication. A missing migration or an
  // anonymous ACL regression fails closed before any account mutation.
  const anonymousGet = await getTask(target, anonKey, "", "setup");
  if (!isDeniedRpcResponse(anonymousGet)) {
    fail("anonymous get_lesson_task is rejected", `unexpected HTTP ${anonymousGet.status}; stopping before authentication`);
    process.exitCode = 1;
    return;
  }
  pass("anonymous get_lesson_task is rejected", `HTTP ${anonymousGet.status}`);

  const anonymousSubmit = await submitMove(target, anonKey, "", null, "a1a1", 0);
  if (!isDeniedRpcResponse(anonymousSubmit)) {
    fail("anonymous submit_lesson_task_move is rejected", `unexpected HTTP ${anonymousSubmit.status}; stopping before authentication`);
    process.exitCode = 1;
    return;
  }
  pass("anonymous submit_lesson_task_move is rejected", `HTTP ${anonymousSubmit.status}`);
  const anonymousChoice = await submitChoice(target, anonKey, "", null, 1, 0);
  assertCondition(isDeniedRpcResponse(anonymousChoice), "anonymous submit_lesson_task_choice is rejected", `HTTP ${anonymousChoice.status}`);

  const primary = { label: "A", token: await passwordLogin(target.url, anonKey, configuration.primaryEmail, configuration.primaryPassword) };
  const authenticatedGet = await getTask(target, anonKey, primary.token, "setup");
  if (rpcMissing(authenticatedGet, "get_lesson_task")) {
    fail("authenticated get_lesson_task surface exists", `HTTP ${authenticatedGet.status}; no lesson mutation was attempted`);
    process.exitCode = 1;
    return;
  }
  pass("authenticated get_lesson_task surface exists", `HTTP ${authenticatedGet.status}`);
  const authenticatedSubmit = await submitMove(target, anonKey, primary.token, null, "a1a1", 0);
  if (rpcMissing(authenticatedSubmit, "submit_lesson_task_move")) {
    fail("authenticated submit_lesson_task_move surface exists", `HTTP ${authenticatedSubmit.status}; no lesson mutation was attempted`);
    process.exitCode = 1;
    return;
  }
  pass("authenticated submit_lesson_task_move surface exists", `HTTP ${authenticatedSubmit.status}`);
  const authenticatedChoice = await submitChoice(target, anonKey, primary.token, null, 1, 0);
  if (rpcMissing(authenticatedChoice, "submit_lesson_task_choice")) {
    fail("authenticated submit_lesson_task_choice surface exists", `HTTP ${authenticatedChoice.status}; no choice mutation was attempted`);
    process.exitCode = 1;
    return;
  }
  pass("authenticated submit_lesson_task_choice surface exists", `HTTP ${authenticatedChoice.status}`);
  const secondary = { label: "B", token: await passwordLogin(target.url, anonKey, configuration.secondaryEmail, configuration.secondaryPassword) };

  // The private schema barrier is exercised as the authenticated browser role.
  // It proves API/schema exposure, not direct PostgreSQL role privilege.
  await assertPrivateRelationNotExposedViaApi(target, anonKey, primary.token, "lesson_task_catalog", "lesson_id");
  await assertPrivateRelationNotExposedViaApi(target, anonKey, primary.token, "lesson_task_assignments", "assignment_id");
  const privateHelper = await requestJson(`${target.url}/rest/v1/rpc/settle_verified_lesson_task`, anonKey, {
    token: primary.token,
    body: { p_user_id: null, p_assignment_id: null },
    headers: { "Accept-Profile": "private", "Content-Profile": "private" }
  });
  assertCondition(!privateHelper.ok, "private settlement helper is not exposed through the authenticated API", `HTTP ${privateHelper.status}`);
  await verifyGenericVerifiedRejections(target, anonKey, primary);

  const assignments = { A: {}, B: {} };
  for (const lessonId of verifiedLessonIds) {
    for (const actor of [primary, secondary]) {
      const first = await getTask(target, anonKey, actor.token, lessonId);
      const second = await getTask(target, anonKey, actor.token, lessonId);
      const task = assignmentProjection(first.data);
      assertCondition(first.ok && second.ok && task.assignmentId && task.lessonId === lessonId
        && task.assignmentId === assignmentProjection(second.data).assignmentId && assignmentInvariant(task),
      `${actor.label} ${lessonId} issuance is stable and constraint-valid`);
      assertCondition(!containsPrivateField(first.data), `${actor.label} ${lessonId} response omits private solution/catalog/reward data`);
      assignments[actor.label][lessonId] = task;
    }
    assertCondition(assignments.A[lessonId].assignmentId !== assignments.B[lessonId].assignmentId,
      `A/B ${lessonId} assignments are distinct and account-scoped`);
  }

  // Use an active disposable assignment without deleting/resetting any prior
  // state. B is preferred because the established preflight creates it as the
  // permanent disposable companion fixture; if it is legacy-complete, A can
  // still prove the task. If both are already complete, fail closed rather
  // than manufacturing a new account or deleting assignments.
  const activeActorFor = (lessonId) => {
    if (assignments.B[lessonId].state === "active") return secondary;
    if (assignments.A[lessonId].state === "active") return primary;
    return null;
  };
  const actors = Object.fromEntries(verifiedLessonIds.map((lessonId) => [lessonId, activeActorFor(lessonId)]));
  for (const [lessonId, actor] of Object.entries(actors)) {
    if (!actor) fail(`${lessonId} active disposable assignment`, "both approved accounts already hold legacy-completed assignments; harness refuses destructive reset");
  }
  if (failures) {
    process.exitCode = 1;
    return;
  }

  const foreignTarget = primary;
  const foreignAttempt = secondary;
  const foreignBefore = {
    task: assignments.A.setup,
    progression: progressionProjection((await getProgression(target, anonKey, foreignTarget.token)).data)
  };
  const foreign = await submitMove(target, anonKey, foreignAttempt.token, foreignBefore.task.assignmentId, "e2e4", foreignBefore.task.revision);
  assertCondition(!foreign.ok, "foreign account submission fails without exposing assignment ownership", `HTTP ${foreign.status}`);
  await observeNoMutation(target, anonKey, foreignTarget.token, "setup", foreignBefore, "B submission against A assignment");

  const setupActor = actors.setup;
  const setupBefore = {
    task: assignments[setupActor.label].setup,
    progression: progressionProjection((await getProgression(target, anonKey, setupActor.token)).data)
  };

  const malformed = await submitMove(target, anonKey, setupActor.token, setupBefore.task.assignmentId, pilots.setup.malformed, setupBefore.task.revision);
  assertCondition(!malformed.ok, "malformed UCI is rejected", `HTTP ${malformed.status}`);
  await observeNoMutation(target, anonKey, setupActor.token, "setup", setupBefore, "malformed UCI");

  const illegal = await submitMove(target, anonKey, setupActor.token, setupBefore.task.assignmentId, pilots.setup.illegal, setupBefore.task.revision);
  assertCondition(!illegal.ok, "syntactically valid illegal move is rejected", `HTTP ${illegal.status}`);
  await observeNoMutation(target, anonKey, setupActor.token, "setup", setupBefore, "illegal move");

  const legalWrong = await submitMove(target, anonKey, setupActor.token, setupBefore.task.assignmentId, pilots.setup.wrong, setupBefore.task.revision);
  const wrongTask = assignmentProjection(legalWrong.data);
  assertCondition(legalWrong.ok && legalWrong.data?.accepted === false && legalWrong.data?.reason === "incorrect"
    && wrongTask.revision === setupBefore.task.revision + 1
    && wrongTask.attempts === setupBefore.task.attempts + 1
    && wrongTask.wrongAttempts === setupBefore.task.wrongAttempts + 1
    && wrongTask.fen === setupBefore.task.fen && !wrongTask.completed && assignmentInvariant(wrongTask),
  "legal wrong move advances only attempt, wrong-attempt, and revision state");
  const afterWrongProgression = progressionProjection((await getProgression(target, anonKey, setupActor.token)).data);
  assertCondition(JSON.stringify(afterWrongProgression) === JSON.stringify(setupBefore.progression), "legal wrong move leaves canonical XP/completion unchanged");

  const stale = await submitMove(target, anonKey, setupActor.token, wrongTask.assignmentId, "e2e4", setupBefore.task.revision);
  assertCondition(!stale.ok, "obsolete revision is rejected", `HTTP ${stale.status}`);
  await observeNoMutation(target, anonKey, setupActor.token, "setup", { task: wrongTask, progression: afterWrongProgression }, "stale revision");

  await completeSequentialPilot(target, anonKey, setupActor, "setup", wrongTask);
  await completeSequentialPilot(target, anonKey, actors.castle, "castle", assignments[actors.castle.label].castle);
  await completeMateConcurrently(target, anonKey, actors.mate, assignments[actors.mate.label].mate);
  for (const lessonId of verifiedLessonIds.filter((lessonId) => !["setup", "castle", "mate"].includes(lessonId))) {
    const actor = actors[lessonId];
    if (choices[lessonId]) await completeSequentialChoice(target, anonKey, actor, lessonId, assignments[actor.label][lessonId]);
    else await completeSequentialPilot(target, anonKey, actor, lessonId, assignments[actor.label][lessonId]);
  }
  await verifyGenericLegacyPath(target, anonKey, primary);

  for (const lessonId of verifiedLessonIds) {
    for (const actor of [primary, secondary]) {
      const rehydrated = await getTask(target, anonKey, actor.token, lessonId);
      if (rehydrated.ok) {
        const task = assignmentProjection(rehydrated.data);
        assertCondition(assignmentInvariant(task), `${actor.label} ${lessonId} live assignment satisfies completion/reward and attempt invariants`);
      } else {
        fail(`${actor.label} ${lessonId} live assignment invariant read`, `HTTP ${rehydrated.status}`);
      }
    }
  }

  // The browser role cannot inspect the private progression ledger. Verify the
  // run-owned completed assignments while they still exist, before the wrapper
  // releases the disposable Auth users in its finally block.
  verifyRunPrivateLedger(target, Object.entries(actors).map(([lessonId, actor]) => assignments[actor.label][lessonId].assignmentId));

  skip("direct PostgreSQL CHECK-violation rollback probe", "deferred: no approved role-scoped SQL transaction mechanism is available to this harness; sanitized live rows above satisfy the constraints");
  skip("direct PostgreSQL role/ACL probe", "deferred in child: API/schema exposure is live-proven; the parent guarded SQL verifier checks effective ACL/RLS before browser");
  process.exitCode = failures ? 1 : 0;
}

if (require.main === module) {
  main().catch((error) => {
    fail("Interactive Lesson Task live security harness", error.message || String(error));
    process.exitCode = 1;
  });
}

module.exports = { main, pilots, assignmentProjection, progressionProjection, isDeniedRpcResponse };
