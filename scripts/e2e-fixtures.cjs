/*
 * Run-scoped disposable E2E fixture accounts.
 *
 * This utility is deliberately separate from the permanent Account A/B
 * provisioner. It creates only generated fixture identities on the reviewed
 * non-production project, keeps passwords in process memory, and deletes only
 * accounts whose ownership metadata is revalidated immediately before delete.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { parseEnvFile, assertApprovedE2EProject } = require("./e2e-config.cjs");
const {
  approvedProjectRef,
  fixtureOwner,
  fixtureVersion,
  legacyFixtureVersion,
  runIdPattern,
  makeRunOwnedFixtureEmail,
  isRunOwnedFixtureEmail,
  classifyFixtureEmail
} = require("./e2e-fixture-authority.cjs");

const root = path.resolve(__dirname, "..");
const envFile = process.env.E2E_ENV_FILE || path.join(root, ".env.e2e");
const safeTargetEnvironments = new Set(["local", "development", "test", "staging"]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const purposePattern = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

function fail(message) {
  throw Object.assign(new Error(`E2E fixture blocked: ${message}`), { status: "BLOCKED/ENVIRONMENT", exitCode: 2 });
}

function envValue(name, values = {}) {
  return String(process.env[name] || values[name] || "").trim();
}

function makeRunId() {
  return `r${Date.now().toString(36)}${crypto.randomBytes(8).toString("hex")}`.slice(0, 49);
}

function safePurpose(value) {
  const purpose = String(value || "browser").trim().toLowerCase();
  if (!purposePattern.test(purpose)) fail("fixture purpose is not a safe generated value");
  return purpose;
}

function assertRunId(runId) {
  if (!runIdPattern.test(String(runId || ""))) fail("fixture run ID is invalid");
  return String(runId);
}

function assertFixtureProject(values = {}) {
  const approved = assertApprovedE2EProject({
    E2E_SUPABASE_URL: String(values.E2E_SUPABASE_URL || ""),
    E2E_BASE_URL: String(values.E2E_BASE_URL || "")
  });
  if (approved.projectRef !== approvedProjectRef) fail("fixture target does not equal the reviewed E2E project");
  const target = String(values.E2E_ENVIRONMENT || "").trim().toLowerCase();
  if (!safeTargetEnvironments.has(target)) fail("fixture target environment is not an allowed non-production environment");
  return approved;
}

function getFixtureConfiguration() {
  const values = fs.existsSync(envFile) ? parseEnvFile(envFile) : {};
  if (String(values.SUPABASE_SECRET_KEY || values.SUPABASE_SERVICE_ROLE_KEY || "").trim()) {
    fail("privileged credentials must not be stored in .env.e2e");
  }
  const supabaseUrl = envValue("E2E_SUPABASE_URL", values).replace(/\/$/, "");
  const baseUrl = envValue("E2E_BASE_URL", values);
  const target = envValue("E2E_ENVIRONMENT", values).toLowerCase();
  const approved = assertFixtureProject({ E2E_SUPABASE_URL: supabaseUrl, E2E_BASE_URL: baseUrl, E2E_ENVIRONMENT: target });
  const serviceKey = String(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!serviceKey) fail("SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY is missing from the current process");
  return { baseUrl: supabaseUrl, projectRef: approved.projectRef, serviceKey };
}

function createFixtureIdentity({ runId = makeRunId(), purpose = "browser", slot = "1" } = {}) {
  const safeRun = assertRunId(runId);
  const safeSlot = String(slot || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,15}$/.test(safeSlot)) fail("fixture slot is not a safe generated value");
  const token = crypto.randomBytes(6).toString("hex");
  const email = makeRunOwnedFixtureEmail({ runId: safeRun, slot: safeSlot, token });
  const username = `fx_${safeRun.slice(1, 9)}_${safeSlot}`.slice(0, 20);
  const createdAt = new Date().toISOString();
  return {
    email,
    username,
    password: `NscFixture!${crypto.randomBytes(24).toString("base64url")}`,
    runId: safeRun,
    slot: safeSlot,
    purpose: safePurpose(purpose),
    createdAt,
    metadata: {
      e2e: true,
      e2e_fixture: true,
      e2e_fixture_version: fixtureVersion,
      e2e_fixture_owner: fixtureOwner,
      e2e_fixture_run_id: safeRun,
      e2e_fixture_slot: safeSlot,
      e2e_fixture_purpose: safePurpose(purpose),
      e2e_fixture_project_ref: approvedProjectRef,
      e2e_fixture_created_at: createdAt,
      username
    }
  };
}

function isFixtureEmail(email) {
  return isRunOwnedFixtureEmail(email);
}

function assertOwnedFixtureUser(user, expected = {}) {
  const candidate = user || {};
  const metadata = candidate.user_metadata || {};
  const identity = classifyFixtureEmail(candidate.email);
  if (!uuidPattern.test(String(candidate.id || ""))) fail("fixture ownership check received an invalid Auth user ID");
  if (!isFixtureEmail(candidate.email)) fail("refusing a non-fixture email during ownership validation");
  if (!identity || identity.kind !== "run-owned") fail("Auth user is not a run-owned fixture identity");
  const storedVersion = Number(metadata.e2e_fixture_version);
  const legacyOwnedFixture = storedVersion === legacyFixtureVersion && !metadata.e2e_fixture_project_ref;
  if (metadata.e2e !== true || metadata.e2e_fixture !== true || metadata.e2e_fixture_owner !== fixtureOwner
    || (!legacyOwnedFixture && storedVersion !== fixtureVersion) || (!legacyOwnedFixture && metadata.e2e_fixture_project_ref !== approvedProjectRef)
    || !runIdPattern.test(String(metadata.e2e_fixture_run_id || "")) || String(metadata.e2e_fixture_run_id) !== identity.runId
    || String(metadata.e2e_fixture_slot || "").toLowerCase() !== identity.slot) {
    fail("Auth user is not marked as an owned disposable E2E fixture");
  }
  if (metadata.e2e_role === "account_a" || metadata.e2e_role === "account_b"
    || metadata.e2e_account === "primary" || metadata.e2e_account === "secondary") {
    fail("permanent Account A/B identities cannot be treated as dynamic fixtures");
  }
  if (expected.userId && String(candidate.id) !== String(expected.userId)) fail("fixture user ID changed during ownership validation");
  if (expected.runId && String(metadata.e2e_fixture_run_id) !== String(expected.runId)) fail("fixture run ownership does not match");
  return { id: String(candidate.id), email: String(candidate.email).toLowerCase(), runId: String(metadata.e2e_fixture_run_id) };
}

async function requestJson(configuration, pathName, options = {}) {
  const modernSecret = /^sb_secret_/i.test(String(configuration.serviceKey || ""));
  const response = await fetch(`${configuration.baseUrl}${pathName}`, {
    ...options,
    headers: {
      apikey: configuration.serviceKey,
      ...(modernSecret ? {} : { Authorization: `Bearer ${configuration.serviceKey}` }),
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    error.body = text.slice(0, 240);
    throw error;
  }
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

async function readAdminUser(configuration, userId) {
  if (!uuidPattern.test(String(userId || ""))) fail("refusing to read an invalid fixture user ID");
  const result = await requestJson(configuration, `/auth/v1/admin/users/${encodeURIComponent(userId)}`);
  return result?.user || result;
}

async function verifyProfile(configuration, userId) {
  const rows = await requestJson(configuration, `/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,public_id,username&limit=1`);
  if (!Array.isArray(rows) || rows.length !== 1 || String(rows[0]?.id) !== String(userId)) {
    fail("Auth user did not receive its isolated public profile");
  }
  return rows[0];
}

async function acquireDisposableFixture(options = {}) {
  const configuration = options.configuration || getFixtureConfiguration();
  const identity = createFixtureIdentity(options);
  const created = await requestJson(configuration, "/auth/v1/admin/users", {
    method: "POST",
    body: JSON.stringify({ email: identity.email, password: identity.password, email_confirm: true, user_metadata: identity.metadata })
  });
  const user = created?.user || created;
  let owned;
  try {
    owned = assertOwnedFixtureUser(user, { runId: identity.runId });
    await verifyProfile(configuration, owned.id);
  } catch (error) {
    // Best-effort cleanup is still ownership-checked; preserve the original
    // failure if cleanup itself cannot be proven safe.
    try {
      if (user?.id) {
        const confirmed = await readAdminUser(configuration, user.id);
        assertOwnedFixtureUser(confirmed, { userId: user.id, runId: identity.runId });
        await requestJson(configuration, `/auth/v1/admin/users/${encodeURIComponent(user.id)}`, { method: "DELETE" });
      }
    } catch {}
    throw error;
  }
  return { ...identity, userId: owned.id, projectRef: configuration.projectRef, baseUrl: configuration.baseUrl };
}

async function releaseDisposableFixture(fixture, options = {}) {
  const configuration = options.configuration || getFixtureConfiguration();
  if (!fixture || !fixture.userId || !fixture.runId) fail("fixture release requires the owned fixture identity");
  const confirmed = await readAdminUser(configuration, fixture.userId);
  assertOwnedFixtureUser(confirmed, { userId: fixture.userId, runId: fixture.runId });
  if (String(confirmed.email).toLowerCase() !== String(fixture.email).toLowerCase()) fail("fixture email changed during release");
  await requestJson(configuration, `/auth/v1/admin/users/${encodeURIComponent(fixture.userId)}`, { method: "DELETE" });
  return true;
}

async function listAdminUsers(configuration) {
  const users = [];
  for (let page = 1; page <= 100; page += 1) {
    const result = await requestJson(configuration, `/auth/v1/admin/users?page=${page}&per_page=1000`);
    const batch = Array.isArray(result?.users) ? result.users : Array.isArray(result) ? result : [];
    users.push(...batch);
    if (batch.length < 1000) break;
  }
  return users;
}

function selectOwnedFixtureUsers(users, runId) {
  const safeRun = assertRunId(runId);
  return (Array.isArray(users) ? users : []).filter((candidate) => {
    const metadata = candidate?.user_metadata || {};
    return metadata.e2e_fixture === true && String(metadata.e2e_fixture_run_id) === safeRun;
  });
}

async function cleanupOwnedFixtures(runId, options = {}) {
  const configuration = options.configuration || getFixtureConfiguration();
  const safeRun = assertRunId(runId);
  const users = await listAdminUsers(configuration);
  const owned = selectOwnedFixtureUsers(users, safeRun);
  for (const user of owned) {
    assertOwnedFixtureUser(user, { runId: safeRun });
    await releaseDisposableFixture({ userId: user.id, email: user.email, runId: safeRun }, { configuration });
  }
  return owned.length;
}

module.exports = {
  approvedProjectRef,
  fixtureOwner,
  makeRunId,
  assertFixtureProject,
  createFixtureIdentity,
  isFixtureEmail,
  assertOwnedFixtureUser,
  getFixtureConfiguration,
  acquireDisposableFixture,
  releaseDisposableFixture,
  selectOwnedFixtureUsers,
  cleanupOwnedFixtures
};
