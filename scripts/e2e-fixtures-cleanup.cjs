#!/usr/bin/env node
/* Explicit, run-scoped cleanup for interrupted disposable E2E fixture runs. */
const { getFixtureConfiguration, cleanupOwnedFixtures } = require("./e2e-fixtures.cjs");

const execute = process.argv.includes("--execute");
const required = process.argv.includes("--required");
const preflighted = process.argv.includes("--environment-preflighted");
const runIndex = process.argv.indexOf("--run-id");
const runId = runIndex >= 0 ? String(process.argv[runIndex + 1] || "") : "";

async function main() {
  if (!execute) {
    console.log("NOT TESTABLE fixture cleanup is inert; invoke with --execute --required --environment-preflighted --run-id <run-id>");
    return;
  }
  if (!required || !preflighted) throw new Error("fixture cleanup requires --required and --environment-preflighted after npm.cmd run test:environment");
  if (!runId) throw new Error("fixture cleanup requires an explicit --run-id; arbitrary account cleanup is forbidden");
  const configuration = getFixtureConfiguration();
  const count = await cleanupOwnedFixtures(runId, { configuration });
  console.log(`PASS released ${count} owned disposable fixture(s) for the requested run`);
}

main().catch((error) => {
  console.error(`BLOCKED fixture cleanup: ${error.message || error}`);
  process.exitCode = error.exitCode || 1;
});
