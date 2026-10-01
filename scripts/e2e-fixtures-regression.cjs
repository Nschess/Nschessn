/* Offline contract checks for the shared run-scoped disposable fixture utility. */
const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const fixtures = require("./e2e-fixtures.cjs");
const authority = require("./e2e-fixture-authority.cjs");

let passed = 0;
function pass(name) { passed += 1; console.log(`PASS ${name}`); }
function expectThrow(fn, pattern, name) {
  assert.throws(fn, pattern);
  pass(name);
}

const runA = "rfixturea123456";
const runB = "rfixtureb123456";
const identityA = fixtures.createFixtureIdentity({ runId: runA, slot: "a", purpose: "lesson-browser" });
const identityA2 = fixtures.createFixtureIdentity({ runId: runA, slot: "a", purpose: "lesson-browser" });
const identityB = fixtures.createFixtureIdentity({ runId: runA, slot: "b", purpose: "lesson-security-b" });
assert.notEqual(identityA.email, identityA2.email);
assert.match(identityA.email, /^nschess-e2e-fixture-rfixturea123456-a-[a-f0-9]{12}@proton\.me$/i);
assert.equal(identityA.metadata.e2e_fixture, true);
assert.equal(identityA.metadata.e2e_fixture_run_id, runA);
assert.equal(identityA.metadata.e2e_fixture_purpose, "lesson-browser");
assert.equal(Object.prototype.hasOwnProperty.call(identityA.metadata, "password"), false);
pass("independent fixture identities use unique run-scoped generated emails");

const ownedUser = {
  id: "11111111-1111-4111-8111-111111111111",
  email: identityA.email,
  user_metadata: identityA.metadata
};
assert.deepEqual(fixtures.assertOwnedFixtureUser(ownedUser, { runId: runA }).id, ownedUser.id);
pass("owned fixture identity and metadata validate");

const legacyOwnedUser = {
  ...ownedUser,
  user_metadata: { ...identityA.metadata, e2e_fixture_version: authority.legacyFixtureVersion }
};
delete legacyOwnedUser.user_metadata.e2e_fixture_project_ref;
assert.deepEqual(fixtures.assertOwnedFixtureUser(legacyOwnedUser, { runId: runA }).id, ownedUser.id);
pass("pre-consolidation run-owned fixtures remain safely releasable");

assert.equal(authority.classifyFixtureEmail("nschess-e2e-deadbeef@proton.me").kind, "legacy");
assert.equal(authority.classifyFixtureEmail(identityA.email).kind, "run-owned");
assert.equal(authority.isRunOwnedFixtureEmail(identityA.email, { runId: runA, slot: "a" }), true);
assert.equal(authority.isRunOwnedFixtureEmail(identityA.email, { runId: runB, slot: "a" }), false);
pass("authoritative fixture policy distinguishes legacy identities from run-owned identities");

const parentContext = {
  NSCHESS_E2E_FIXTURE_MODE: "run-owned",
  NSCHESS_E2E_FIXTURE_OWNER: authority.fixtureOwner,
  NSCHESS_E2E_FIXTURE_VERSION: String(authority.fixtureVersion),
  NSCHESS_E2E_FIXTURE_PROJECT_REF: authority.approvedProjectRef,
  NSCHESS_E2E_FIXTURE_RUN_ID: runA,
  NSCHESS_E2E_FIXTURE_A_EMAIL: identityA.email,
  NSCHESS_E2E_FIXTURE_B_EMAIL: identityB.email
};
assert.deepEqual(authority.validateConfiguredFixtureContract({
  primaryEmail: identityA.email,
  secondaryEmail: identityB.email,
  requireSecondary: true,
  projectRef: authority.approvedProjectRef,
  env: parentContext
}).issues, []);
pass("parent-provisioned A/B context validates through the shared authority");

const unsafeContext = { ...parentContext, NSCHESS_E2E_FIXTURE_RUN_ID: runB };
assert.notDeepEqual(authority.validateConfiguredFixtureContract({
  primaryEmail: identityA.email,
  secondaryEmail: identityB.email,
  requireSecondary: true,
  projectRef: authority.approvedProjectRef,
  env: unsafeContext
}).issues, []);
pass("foreign run context is rejected before child authentication");

assert.notDeepEqual(authority.validateConfiguredFixtureContract({
  primaryEmail: "personal@example.com",
  secondaryEmail: "someone@example.com",
  requireSecondary: true,
  projectRef: authority.approvedProjectRef,
  env: {}
}).issues, []);
pass("personal identities are rejected by the shared authority");

assert.notDeepEqual(authority.validateConfiguredFixtureContract({
  primaryEmail: identityA.email,
  secondaryEmail: identityB.email,
  requireSecondary: true,
  projectRef: authority.approvedProjectRef,
  env: {}
}).issues, []);
pass("generated-looking identities without parent ownership context are rejected");

assert.notDeepEqual(authority.validateConfiguredFixtureContract({
  primaryEmail: identityA.email,
  secondaryEmail: identityA.email,
  requireSecondary: true,
  projectRef: authority.approvedProjectRef,
  env: parentContext
}).issues, []);
pass("duplicate A/B identity is rejected");

assert.notDeepEqual(authority.validateConfiguredFixtureContract({
  primaryEmail: identityA.email,
  secondaryEmail: identityB.email,
  requireSecondary: true,
  projectRef: "aaaaaaaaaaaaaaaaaaaa",
  env: parentContext
}).issues, []);
pass("foreign project context is rejected");

expectThrow(() => fixtures.assertOwnedFixtureUser({
  ...ownedUser,
  email: "nschess-e2e-a-12345678@proton.me",
  user_metadata: { e2e: true, e2e_role: "account_a" }
}), /non-fixture|not marked|permanent/, "permanent Account A cannot be treated as a dynamic fixture");

expectThrow(() => fixtures.assertOwnedFixtureUser({
  ...ownedUser,
  user_metadata: { ...identityA.metadata, e2e_fixture_run_id: runB }
}, { runId: runA }), /run ownership|owned disposable/, "foreign run ownership is rejected");

expectThrow(() => fixtures.assertOwnedFixtureUser({
  ...ownedUser,
  user_metadata: { ...identityA.metadata, e2e_fixture_owner: "other-tool" }
}), /not marked/, "unowned fixture metadata is rejected");

expectThrow(() => fixtures.assertFixtureProject({
  E2E_SUPABASE_URL: "https://jfrvoykwowzthlvzwsmi.supabase.co",
  E2E_BASE_URL: "http://127.0.0.1:4173/",
  E2E_ENVIRONMENT: "staging"
}), /production/, "production project is rejected");

expectThrow(() => fixtures.assertFixtureProject({
  E2E_SUPABASE_URL: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co",
  E2E_BASE_URL: "http://127.0.0.1:4173/",
  E2E_ENVIRONMENT: "staging"
}), /registry/, "unregistered project is rejected");

expectThrow(() => fixtures.assertFixtureProject({
  E2E_SUPABASE_URL: "https://aecmlskxvhosslnbebui.supabase.co",
  E2E_BASE_URL: "http://127.0.0.1:4173/",
  E2E_ENVIRONMENT: "production"
}), /non-production/, "production-labelled fixture target is rejected");

const ownedRows = fixtures.selectOwnedFixtureUsers([
  ownedUser,
  { id: "22222222-2222-4222-8222-222222222222", email: "nschess-e2e-fixture-rfixtureb123456-slot-deadbeef@proton.me", user_metadata: { ...identityA.metadata, e2e_fixture_run_id: runB } },
  { id: "33333333-3333-4333-8333-333333333333", email: "normal@example.com", user_metadata: {} },
  { id: "44444444-4444-4444-8444-444444444444", email: "nschess-e2e-a-12345678@proton.me", user_metadata: { e2e: true, e2e_role: "account_a" } }
], runA);
assert.deepEqual(ownedRows.map((row) => row.id), [ownedUser.id]);
pass("cleanup selection is scoped to the exact owned run marker");

const source = fs.readFileSync(path.join(__dirname, "e2e-fixtures.cjs"), "utf8");
assert.doesNotMatch(source, /writeFileSync|writeEnvValue|console\.log\([^\n]*password/i);
assert.match(source, /user_metadata/);
assert.match(source, /assertOwnedFixtureUser\(confirmed/);
pass("fixture passwords remain process-local and cleanup revalidates ownership");

console.log(`PASS shared E2E fixture regression: ${passed} checks`);
