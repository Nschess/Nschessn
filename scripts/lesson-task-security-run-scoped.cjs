#!/usr/bin/env node
/*
 * Run-scoped wrapper for the Interactive Lesson live security harness.
 *
 * It provisions only generated fixture identities through e2e-fixtures.cjs,
 * passes their credentials in process memory, and ownership-checks cleanup.
 * It never resets or reuses permanent Account A/B assignments.
 */
const { assertApprovedE2EProject } = require("./e2e-config.cjs");
const { loadPublicEnvironment, requiredConfiguration } = require("./test-environment.cjs");
const {
  approvedProjectRef,
  makeRunId,
  getFixtureConfiguration,
  acquireDisposableFixture,
  releaseDisposableFixture,
  cleanupOwnedFixtures
} = require("./e2e-fixtures.cjs");
const { setRunOwnedFixtureContext } = require("./e2e-fixture-authority.cjs");
const { main } = require("./lesson-task-security-e2e.cjs");

const execute = process.argv.includes("--execute");
const required = process.argv.includes("--required");
const preflighted = process.argv.includes("--environment-preflighted");

function report(kind, detail = "") { console.log(`${kind}${detail ? ` — ${detail}` : ""}`); }

async function run() {
  if (!execute) {
    report("SKIP", "run-scoped lesson security harness is inert; invoke with --execute --required --environment-preflighted");
    return;
  }
  if (!required || !preflighted) {
    throw new Error("Run-scoped lesson security requires --required and --environment-preflighted after npm.cmd run test:environment.");
  }

  const configuration = requiredConfiguration(loadPublicEnvironment(), { requireSecondary: false });
  if (configuration.issues.length || configuration.missing.length) {
    throw new Error(`E2E preflight configuration is incomplete: ${[...configuration.issues, ...configuration.missing].join("; ")}`);
  }
  const target = assertApprovedE2EProject({ E2E_SUPABASE_URL: configuration.supabaseUrl, E2E_BASE_URL: configuration.baseUrl });
  if (target.projectRef !== approvedProjectRef) throw new Error("Approved E2E project mismatch; refusing fixture creation.");

  const fixtureConfiguration = getFixtureConfiguration();
  const requestedRunId = String(process.env.NSCHESS_ACCEPTANCE_RUN_ID || "").trim();
  const runId = requestedRunId || makeRunId();
  const fixtures = [];
  const previous = {
    email: process.env.E2E_EMAIL,
    password: process.env.E2E_PASSWORD,
    secondEmail: process.env.E2E_SECOND_EMAIL,
    secondPassword: process.env.E2E_SECOND_PASSWORD,
    fixtureMode: process.env.NSCHESS_E2E_FIXTURE_MODE,
    fixtureOwner: process.env.NSCHESS_E2E_FIXTURE_OWNER,
    fixtureVersion: process.env.NSCHESS_E2E_FIXTURE_VERSION,
    fixtureProjectRef: process.env.NSCHESS_E2E_FIXTURE_PROJECT_REF,
    fixtureRunId: process.env.NSCHESS_E2E_FIXTURE_RUN_ID,
    fixtureAEmail: process.env.NSCHESS_E2E_FIXTURE_A_EMAIL,
    fixtureBEmail: process.env.NSCHESS_E2E_FIXTURE_B_EMAIL
  };
  try {
    const reclaimed = await cleanupOwnedFixtures(runId, { configuration: fixtureConfiguration });
    if (reclaimed) report("PASS", `reclaimed ${reclaimed} prior owned fixture(s) for this run`);
    fixtures.push(await acquireDisposableFixture({ configuration: fixtureConfiguration, runId, slot: "a", purpose: "lesson-security-a" }));
    fixtures.push(await acquireDisposableFixture({ configuration: fixtureConfiguration, runId, slot: "b", purpose: "lesson-security-b" }));
    process.env.E2E_EMAIL = fixtures[0].email;
    process.env.E2E_PASSWORD = fixtures[0].password;
    process.env.E2E_SECOND_EMAIL = fixtures[1].email;
    process.env.E2E_SECOND_PASSWORD = fixtures[1].password;
    setRunOwnedFixtureContext(process.env, {
      projectRef: fixtureConfiguration.projectRef,
      runId,
      aEmail: fixtures[0].email,
      bEmail: fixtures[1].email
    });
    report("PASS", "run-scoped disposable identities provisioned; credentials remained process-local");
    await main();
  } finally {
    for (const key of ["email", "password", "secondEmail", "secondPassword"]) {
      const envName = key === "email" ? "E2E_EMAIL" : key === "password" ? "E2E_PASSWORD" : key === "secondEmail" ? "E2E_SECOND_EMAIL" : "E2E_SECOND_PASSWORD";
      if (previous[key] === undefined) delete process.env[envName];
      else process.env[envName] = previous[key];
    }
    const contextKeys = [
      ["NSCHESS_E2E_FIXTURE_MODE", "fixtureMode"],
      ["NSCHESS_E2E_FIXTURE_OWNER", "fixtureOwner"],
      ["NSCHESS_E2E_FIXTURE_VERSION", "fixtureVersion"],
      ["NSCHESS_E2E_FIXTURE_PROJECT_REF", "fixtureProjectRef"],
      ["NSCHESS_E2E_FIXTURE_RUN_ID", "fixtureRunId"],
      ["NSCHESS_E2E_FIXTURE_A_EMAIL", "fixtureAEmail"],
      ["NSCHESS_E2E_FIXTURE_B_EMAIL", "fixtureBEmail"]
    ];
    for (const [envName, key] of contextKeys) {
      if (previous[key] === undefined) delete process.env[envName];
      else process.env[envName] = previous[key];
    }
    for (const fixture of fixtures.reverse()) {
      try {
        await releaseDisposableFixture(fixture, { configuration: fixtureConfiguration });
        report("PASS", `owned fixture released (${fixture.purpose})`);
      } catch (error) {
        report("FAIL", `owned fixture release (${fixture.purpose}): ${error.message || String(error)}`);
        process.exitCode = 1;
      }
    }
  }
}

run().catch((error) => {
  report("BLOCKED", error.message || String(error));
  process.exitCode = 1;
});
