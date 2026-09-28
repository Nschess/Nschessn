#!/usr/bin/env node
/*
 * Opt-in live proof for the Daily Puzzle Slice 1 trust boundary.
 *
 * It never applies migrations, alters migration history, or uses a service
 * credential for puzzle calls. Run only after the compatible server/client
 * rollout is approved:
 *   node scripts/daily-puzzle-security-e2e.cjs --execute --required
 */
const { assertApprovedE2EProject } = require("./e2e-config.cjs");
const { EnvironmentBlockedError, loadPublicEnvironment, requiredConfiguration } = require("./test-environment.cjs");
const execute = process.argv.includes("--execute");
const required = process.argv.includes("--required");
const slice2Required = process.argv.includes("--slice2-required");
let failures = 0;

function report(kind, name, detail = "") {
  console.log(`${kind.padEnd(5)} ${name}${detail ? ` — ${detail}` : ""}`);
}

function pass(name, detail) { report("PASS", name, detail); }
function skip(name, detail) { report("SKIP", name, detail); }
function fail(name, detail) { failures += 1; report("FAIL", name, detail); }

function assertCondition(condition, name, detail) {
  if (condition) pass(name, detail);
  else fail(name, detail);
}

function requireDisposableE2EConfiguration() {
  // This reuses the repository's authoritative, read-only E2E policy. It
  // validates approved project identity, generated A/B addresses, credentials,
  // and forbidden credential files without invoking its fixture provisioner.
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

function containsPrivatePuzzleField(value) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsPrivatePuzzleField);
  return Object.entries(value).some(([key, nested]) => /solution|catalog|source|uci/i.test(key) || containsPrivatePuzzleField(nested));
}

function migrationMissing(result) {
  return result.status === 404 && /get_daily_puzzle|function .* does not exist|PGRST202/i.test(`${result.text} ${JSON.stringify(result.data)}`);
}

function verifierMissing(result) {
  return result.status === 404 && /submit_daily_puzzle_move|function .* does not exist|PGRST202/i.test(`${result.text} ${JSON.stringify(result.data)}`);
}

async function assertPrivateRelationNotExposedViaApi(baseUrl, anonKey, token, table, primaryKey) {
  const base = `${baseUrl}/rest/v1/${table}`;
  const privateProfile = { "Accept-Profile": "private", "Content-Profile": "private" };
  const attempts = [
    ["SELECT", { method: "GET", headers: privateProfile }],
    // Empty inserts cannot create data even if a later regression accidentally
    // exposes the relation: NOT NULL columns make the payload invalid.
    ["INSERT", { method: "POST", body: {}, headers: privateProfile }],
    // A reserved UUID filter matches no legitimate generated fixture row.
    ["UPDATE", { method: "PATCH", body: {}, headers: privateProfile, }],
    ["DELETE", { method: "DELETE", headers: privateProfile }]
  ];
  for (const [operation, options] of attempts) {
    const suffix = operation === "UPDATE" || operation === "DELETE"
      ? `?${primaryKey}=eq.00000000-0000-0000-0000-000000000000`
      : "";
    const result = await requestJson(`${base}${suffix}`, anonKey, { token, ...options });
    assertCondition(!result.ok, `authenticated API access to private ${table} ${operation} is rejected`, `HTTP ${result.status}`);
  }
}

async function main() {
  if (!execute) {
    skip("Daily Puzzle Slice 1 live security harness", "not run; invoke with --execute only after compatible Slice 1 rollout approval");
    return;
  }

  const configuration = requireDisposableE2EConfiguration();
  const target = assertApprovedE2EProject({
    E2E_SUPABASE_URL: configuration.supabaseUrl,
    E2E_BASE_URL: configuration.baseUrl
  });

  const anonKey = configuration.anonKey;
  // The anonymous call is a non-mutating migration precondition. It runs
  // before password authentication and before any account-scoped RPC.
  const anonymousDaily = await requestJson(`${target.url}/rest/v1/rpc/get_daily_puzzle`, anonKey, { body: {} });
  if (migrationMissing(anonymousDaily)) {
    skip("Daily Puzzle Slice 1 migration surface", "get_daily_puzzle is absent; harness made no mutation");
    if (required) {
      failures += 1;
      report("FAIL", "Daily Puzzle Slice 1 migration surface", "required migration is absent");
    }
    process.exitCode = failures ? 1 : 0;
    return;
  }
  if (anonymousDaily.ok || ![401, 403].includes(anonymousDaily.status)) {
    fail("anonymous get_daily_puzzle is rejected", `unexpected HTTP ${anonymousDaily.status}; stopping before authentication`);
    process.exitCode = 1;
    return;
  }
  pass("anonymous get_daily_puzzle is rejected", `HTTP ${anonymousDaily.status}`);

  // This probes the public function ACL before authentication. The function
  // cannot mutate without a user identity, and an ACL regression must fail
  // closed here rather than merely returning its in-function sign-in error.
  const anonymousSubmit = await requestJson(`${target.url}/rest/v1/rpc/submit_daily_puzzle_move`, anonKey, {
    body: { p_assignment_id: null, p_move_uci: "a1a1", p_expected_revision: 0 }
  });
  if (verifierMissing(anonymousSubmit)) {
    if (slice2Required) {
      fail("anonymous submit_daily_puzzle_move is rejected", "required verifier RPC is absent");
      process.exitCode = 1;
      return;
    }
    skip("anonymous submit_daily_puzzle_move is rejected", "verifier RPC is absent");
  } else if (anonymousSubmit.ok || ![401, 403].includes(anonymousSubmit.status)) {
    fail("anonymous submit_daily_puzzle_move is rejected", `unexpected HTTP ${anonymousSubmit.status}; stopping before authentication`);
    process.exitCode = 1;
    return;
  } else {
    pass("anonymous submit_daily_puzzle_move is rejected", `HTTP ${anonymousSubmit.status}`);
  }

  const anonymousSettlement = await requestJson(`${target.url}/rest/v1/rpc/settle_player_progression`, anonKey, {
    body: { p_event_key: "anonymous-acl-probe", p_event_type: "puzzle_attempt", p_activity_id: "anonymous-acl-probe", p_correct: false, p_xp_award: 0 }
  });
  if (anonymousSettlement.ok || ![401, 403].includes(anonymousSettlement.status)) {
    fail("anonymous settle_player_progression is rejected", `unexpected HTTP ${anonymousSettlement.status}; stopping before authentication`);
    process.exitCode = 1;
    return;
  }
  pass("anonymous settle_player_progression is rejected", `HTTP ${anonymousSettlement.status}`);

  const primaryToken = await passwordLogin(target.url, anonKey, configuration.primaryEmail, configuration.primaryPassword);
  const secondaryToken = await passwordLogin(target.url, anonKey, configuration.secondaryEmail, configuration.secondaryPassword);
  const firstA = await requestJson(`${target.url}/rest/v1/rpc/get_daily_puzzle`, anonKey, { token: primaryToken, body: {} });
  assertCondition(firstA.ok && firstA.data?.assignmentId, "authenticated get_daily_puzzle issues an assignment", `HTTP ${firstA.status}`);
  assertCondition(!containsPrivatePuzzleField(firstA.data), "Daily RPC JSON omits solution/catalog/source data");

  // This is a deliberately non-mutating verifier-surface probe. Full move,
  // concurrency, and browser coverage belongs to the compatible Slice 2/3
  // rollout suite because permanent A/B fixtures cannot safely manufacture a
  // fresh assignment/day. A malformed UCI must fail before any attempt state
  // can change.
  const progressionBeforeVerifier = await requestJson(`${target.url}/rest/v1/rpc/get_player_progression`, anonKey, { token: primaryToken, body: {} });
  const verifierProbe = await requestJson(`${target.url}/rest/v1/rpc/submit_daily_puzzle_move`, anonKey, {
    token: primaryToken,
    body: {
      p_assignment_id: firstA.data.assignmentId,
      p_move_uci: "malformed",
      p_expected_revision: Number(firstA.data.revision || 0)
    }
  });
  if (verifierMissing(verifierProbe)) {
    skip("Daily Puzzle Slice 2 verifier surface", "submit_daily_puzzle_move is absent; no move state was mutated");
    if (slice2Required) fail("Daily Puzzle Slice 2 verifier surface", "required verifier migration is absent");
  } else {
    if (firstA.data?.completed) {
      // A completed assignment is intentionally idempotent: the verifier may
      // return its confirmed completed state, but it must not mint another
      // reward or advance any counters. Compare both assignment and canonical
      // progression snapshots around the probe.
      const afterProgression = await requestJson(`${target.url}/rest/v1/rpc/get_player_progression`, anonKey, { token: primaryToken, body: {} });
      const sameState = progressionBeforeVerifier.ok && afterProgression.ok
        && JSON.stringify(progressionBeforeVerifier.data) === JSON.stringify(afterProgression.data)
        && verifierProbe.data?.assignmentId === firstA.data.assignmentId
        && Number(verifierProbe.data?.revision) === Number(firstA.data.revision);
      assertCondition(verifierProbe.ok && sameState,
        "completed Daily verifier probe is idempotent and non-mutating", `HTTP ${verifierProbe.status}`);
    } else {
      assertCondition(!verifierProbe.ok && verifierProbe.status !== 404,
        "Daily Puzzle Slice 2 rejects malformed UCI before mutation", `HTTP ${verifierProbe.status}`);
      const afterA = await requestJson(`${target.url}/rest/v1/rpc/get_daily_puzzle`, anonKey, { token: primaryToken, body: {} });
      const afterProgression = await requestJson(`${target.url}/rest/v1/rpc/get_player_progression`, anonKey, { token: primaryToken, body: {} });
      assertCondition(afterA.ok
        && Number(afterA.data?.revision) === Number(firstA.data?.revision)
        && Number(afterA.data?.attempts) === Number(firstA.data?.attempts)
        && Number(afterA.data?.failedAttempts) === Number(firstA.data?.failedAttempts)
        && Boolean(afterA.data?.completed) === Boolean(firstA.data?.completed)
        && progressionBeforeVerifier.ok && afterProgression.ok
        && JSON.stringify(progressionBeforeVerifier.data) === JSON.stringify(afterProgression.data),
      "malformed Daily verifier probe is non-mutating", "assignment and progression unchanged");
    }
  }

  const repeatA = await requestJson(`${target.url}/rest/v1/rpc/get_daily_puzzle`, anonKey, { token: primaryToken, body: {} });
  assertCondition(repeatA.ok && repeatA.data?.assignmentId === firstA.data?.assignmentId, "repeated issuance returns account A's same assignment");
  skip("true concurrent first issuance", "deferred: the permanent two-account fixture has no safe fresh Daily-assignment reset or third disposable-account provisioner; this harness will not fake a first-request race");
  const firstB = await requestJson(`${target.url}/rest/v1/rpc/get_daily_puzzle`, anonKey, { token: secondaryToken, body: {} });
  assertCondition(firstB.ok && firstB.data?.assignmentId && firstB.data.assignmentId !== firstA.data?.assignmentId,
    "account B is isolated from account A's assignment");

  // These calls prove the exposed Supabase API cannot reach private
  // relations. They do not claim direct PostgreSQL role/RLS proof, because
  // PostgREST can reject the private schema before table privilege evaluation.
  skip("direct PostgreSQL authenticated-role/RLS proof", "deferred: the approved E2E harness has no direct role-scoped SQL connection, and this harness will not introduce a database credential or bypass");
  await assertPrivateRelationNotExposedViaApi(target.url, anonKey, primaryToken, "daily_puzzle_catalog", "catalog_id");
  await assertPrivateRelationNotExposedViaApi(target.url, anonKey, primaryToken, "daily_puzzle_assignments", "assignment_id");

  const forgedPuzzle = await requestJson(`${target.url}/rest/v1/rpc/settle_player_progression`, anonKey, {
    token: primaryToken,
    body: { p_event_key: "daily-forgery:security", p_event_type: "puzzle_attempt", p_activity_id: "daily:forged", p_correct: true, p_xp_award: 44 }
  });
  assertCondition(!forgedPuzzle.ok, "forged generic puzzle settlement is rejected", `HTTP ${forgedPuzzle.status}`);
  const fabricatedLesson = await requestJson(`${target.url}/rest/v1/rpc/settle_player_progression`, anonKey, {
    token: primaryToken,
    body: { p_event_key: "lesson:forged:security", p_event_type: "lesson_completed", p_activity_id: "invented-lesson", p_correct: true, p_xp_award: 250 }
  });
  assertCondition(!fabricatedLesson.ok, "fabricated lesson ID is rejected", `HTTP ${fabricatedLesson.status}`);

  const snapshotBeforeLesson = await requestJson(`${target.url}/rest/v1/rpc/get_player_progression`, anonKey, { token: primaryToken, body: {} });
  assertCondition(snapshotBeforeLesson.ok && snapshotBeforeLesson.data && typeof snapshotBeforeLesson.data === "object", "canonical progression snapshot remains available");
  const completed = new Set(Array.isArray(snapshotBeforeLesson.data?.completedLessons) ? snapshotBeforeLesson.data.completedLessons : []);
  const availableLesson = ["setup", "pawn", "rook", "bishop", "knight", "queen", "king", "capture", "check", "mate", "castle", "en-passant", "promotion", "opening", "fork", "pin", "skewer", "discovered"]
    .find((lessonId) => !completed.has(lessonId));
  if (!availableLesson) {
    skip("legitimate lesson settlement", "all compact core lesson fixtures are already completed for this disposable account");
  } else {
    const lessonFirst = await requestJson(`${target.url}/rest/v1/rpc/settle_player_progression`, anonKey, {
      token: primaryToken,
      body: { p_event_key: `lesson:${availableLesson}:slice1-security`, p_event_type: "lesson_completed", p_activity_id: availableLesson, p_correct: true, p_xp_award: 1 }
    });
    assertCondition(lessonFirst.ok && lessonFirst.data?.xpAwarded === 50 && lessonFirst.data?.duplicate === false,
      "eligible lesson receives exactly one fixed 50 XP reward");
    const lessonRetry = await requestJson(`${target.url}/rest/v1/rpc/settle_player_progression`, anonKey, {
      token: primaryToken,
      body: { p_event_key: `lesson:${availableLesson}:different-event`, p_event_type: "lesson_completed", p_activity_id: availableLesson, p_correct: true, p_xp_award: 250 }
    });
    assertCondition(lessonRetry.ok && lessonRetry.data?.duplicate === true && lessonRetry.data?.xpAwarded === 0,
      "same eligible lesson is idempotent across distinct event IDs");
  }

  process.exitCode = failures ? 1 : 0;
}

main().catch((error) => {
  fail("Daily Puzzle Slice 1 live security harness", error.message || String(error));
  process.exitCode = 1;
});
