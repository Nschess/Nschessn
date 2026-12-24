"use strict";

// Static-only: verifies that the workspace credential handoff cannot transfer
// the E2E backend target/key into the production acceptance path.

const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "run-production-online-acceptance-from-workspace-e2e.ps1"), "utf8");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert(source.includes("node scripts/workspace-guard.cjs --project nschess --output ."), "Workspace guard is missing.");
assert(source.includes("Get-DotEnvValue $envFile 'E2E_EMAIL'") && source.includes("Get-DotEnvValue $envFile 'E2E_SECOND_PASSWORD'"), "Expected account credential pair is not read.");
assert(!source.includes("Get-DotEnvValue $envFile 'E2E_SUPABASE_URL'") && !source.includes("Get-DotEnvValue $envFile 'E2E_SUPABASE_ANON_KEY'"), "E2E backend configuration must not be read or transferred.");
assert(source.includes("Read-Host 'Production account email 1' -AsSecureString") && source.includes("Read-Host 'Production account email 2' -AsSecureString"), "Production dashboard comparison is not secure-input only.");
assert(source.includes("Same-AccountPair") && source.includes("Account pair mismatch. No production login was attempted."), "Exact account-pair match is not fail-closed.");
assert(source.includes("Read-Host 'Production public anon/publishable key' -AsSecureString"), "Production public configuration must be independently supplied.");
assert(source.includes("node scripts/production-online-acceptance-runner.cjs"), "Verified pair does not hand off to the controlled runner.");
assert(source.includes("Remove-Item Env:NSCHESS_ACCEPTANCE_ACCOUNT_A_PASSWORD"), "Sensitive environment variables are not cleared.");

console.log("production-workspace-e2e-credential-handoff-regression: PASS (pair-only comparison; production configuration stays independent)");
