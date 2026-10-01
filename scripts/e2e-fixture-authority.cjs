/*
 * Single source of truth for disposable E2E fixture identity policy.
 *
 * Legacy fixtures are the two explicitly configured Account A/B identities.
 * Run-owned fixtures are created by e2e-fixtures.cjs and may cross a child
 * process boundary only with the parent-owned context below.  Email shape is
 * a compatibility check; ownership metadata and the approved project/run
 * context are the authority for dynamic fixtures.
 */
const approvedProjectRef = "aecmlskxvhosslnbebui";
const fixtureOwner = "nschess-e2e";
const fixtureVersion = 2;
const legacyFixtureVersion = 1;
const runIdPattern = /^r[a-z0-9]{12,48}$/i;
const legacyPrimaryPattern = /^nschess-e2e-[a-f0-9]{8}@proton\.me$/i;
const legacySecondaryPattern = /^nschess-e2e-b-[a-f0-9]{8,32}@proton\.me$/i;
const runOwnedPattern = /^nschess-e2e-fixture-(r[a-z0-9]{12,48})-([a-z0-9][a-z0-9_-]{0,15})-([a-f0-9]{12})@proton\.me$/i;

function text(value) { return String(value || "").trim(); }

function classifyFixtureEmail(email) {
  const value = text(email).toLowerCase();
  if (legacyPrimaryPattern.test(value)) return { kind: "legacy", role: "primary", email: value };
  if (legacySecondaryPattern.test(value)) return { kind: "legacy", role: "secondary", email: value };
  const match = value.match(runOwnedPattern);
  if (match) return { kind: "run-owned", runId: match[1], slot: match[2], token: match[3], email: value };
  return null;
}

function isLegacyPrimaryFixtureEmail(email) { return legacyPrimaryPattern.test(text(email)); }
function isLegacySecondaryFixtureEmail(email) { return legacySecondaryPattern.test(text(email)); }
function isRunOwnedFixtureEmail(email, expected = {}) {
  const identity = classifyFixtureEmail(email);
  if (!identity || identity.kind !== "run-owned") return false;
  if (expected.runId && identity.runId !== text(expected.runId)) return false;
  if (expected.slot && identity.slot !== text(expected.slot).toLowerCase()) return false;
  return true;
}

function makeRunOwnedFixtureEmail({ runId, slot, token }) {
  const safeRun = text(runId);
  const safeSlot = text(slot).toLowerCase();
  const safeToken = text(token).toLowerCase();
  if (!runIdPattern.test(safeRun)) throw new Error("fixture run ID is invalid");
  if (!/^[a-z0-9][a-z0-9_-]{0,15}$/.test(safeSlot)) throw new Error("fixture slot is invalid");
  if (!/^[a-f0-9]{12}$/.test(safeToken)) throw new Error("fixture token is invalid");
  return `nschess-e2e-fixture-${safeRun}-${safeSlot}-${safeToken}@proton.me`;
}

function fixtureContextFromProcess(env = process.env) {
  return {
    mode: text(env.NSCHESS_E2E_FIXTURE_MODE),
    owner: text(env.NSCHESS_E2E_FIXTURE_OWNER),
    version: text(env.NSCHESS_E2E_FIXTURE_VERSION),
    projectRef: text(env.NSCHESS_E2E_FIXTURE_PROJECT_REF),
    runId: text(env.NSCHESS_E2E_FIXTURE_RUN_ID),
    aEmail: text(env.NSCHESS_E2E_FIXTURE_A_EMAIL).toLowerCase(),
    bEmail: text(env.NSCHESS_E2E_FIXTURE_B_EMAIL).toLowerCase()
  };
}

function validateConfiguredFixtureContract({ primaryEmail, secondaryEmail, requireSecondary = true, projectRef, env = process.env } = {}) {
  const primary = text(primaryEmail).toLowerCase();
  const secondary = text(secondaryEmail).toLowerCase();
  const issues = [];
  const context = fixtureContextFromProcess(env);
  const hasRunContext = Boolean(context.mode || context.owner || context.version || context.projectRef || context.runId || context.aEmail || context.bEmail);

  if (hasRunContext) {
    if (context.mode !== "run-owned") issues.push("fixture context mode must be run-owned");
    if (context.owner !== fixtureOwner) issues.push("fixture context owner is not the approved fixture authority");
    if (context.version !== String(fixtureVersion)) issues.push("fixture context version is unsupported");
    if (context.projectRef !== approvedProjectRef || text(projectRef) !== approvedProjectRef) issues.push("fixture context project does not equal the approved E2E project");
    if (!runIdPattern.test(context.runId)) issues.push("fixture context run ID is invalid");
    if (primary !== context.aEmail || !isRunOwnedFixtureEmail(primary, { runId: context.runId, slot: "a" })) issues.push("E2E_EMAIL is not the parent-owned run fixture for slot a");
    if (requireSecondary) {
      if (!secondary || secondary !== context.bEmail || !isRunOwnedFixtureEmail(secondary, { runId: context.runId, slot: "b" })) issues.push("E2E_SECOND_EMAIL is not the parent-owned run fixture for slot b");
    } else if (secondary && (secondary !== context.bEmail || !isRunOwnedFixtureEmail(secondary, { runId: context.runId, slot: "b" }))) {
      issues.push("optional E2E_SECOND_EMAIL is not the parent-owned run fixture for slot b");
    }
    return { mode: "run-owned", context, issues };
  }

  if (primary && !isLegacyPrimaryFixtureEmail(primary)) issues.push("E2E_EMAIL must be the approved legacy generated form or a parent-owned run fixture");
  if (requireSecondary && secondary && !isLegacySecondaryFixtureEmail(secondary)) issues.push("E2E_SECOND_EMAIL must be the approved legacy generated form or a parent-owned run fixture");
  if (!requireSecondary && secondary && !isLegacySecondaryFixtureEmail(secondary)) issues.push("E2E_SECOND_EMAIL must be the approved legacy generated form or a parent-owned run fixture");
  return { mode: "legacy", context, issues };
}

function setRunOwnedFixtureContext(env, { projectRef = approvedProjectRef, runId, aEmail, bEmail } = {}) {
  if (text(projectRef) !== approvedProjectRef) throw new Error("fixture context project does not equal the approved E2E project");
  if (!runIdPattern.test(text(runId)) || !isRunOwnedFixtureEmail(aEmail, { runId, slot: "a" }) || !isRunOwnedFixtureEmail(bEmail, { runId, slot: "b" })) {
    throw new Error("run-owned fixture context does not match the allocated A/B identities");
  }
  Object.assign(env, {
    NSCHESS_E2E_FIXTURE_MODE: "run-owned",
    NSCHESS_E2E_FIXTURE_OWNER: fixtureOwner,
    NSCHESS_E2E_FIXTURE_VERSION: String(fixtureVersion),
    NSCHESS_E2E_FIXTURE_PROJECT_REF: approvedProjectRef,
    NSCHESS_E2E_FIXTURE_RUN_ID: text(runId),
    NSCHESS_E2E_FIXTURE_A_EMAIL: text(aEmail).toLowerCase(),
    NSCHESS_E2E_FIXTURE_B_EMAIL: text(bEmail).toLowerCase()
  });
}

module.exports = {
  approvedProjectRef,
  fixtureOwner,
  fixtureVersion,
  legacyFixtureVersion,
  runIdPattern,
  classifyFixtureEmail,
  isLegacyPrimaryFixtureEmail,
  isLegacySecondaryFixtureEmail,
  isRunOwnedFixtureEmail,
  makeRunOwnedFixtureEmail,
  fixtureContextFromProcess,
  validateConfiguredFixtureContract,
  setRunOwnedFixtureContext
};
