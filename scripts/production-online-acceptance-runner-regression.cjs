"use strict";

// Static guard for the production-specific runner.  It deliberately does not
// start a browser or touch a hosted service; actual acceptance is owner-run.

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const runner = fs.readFileSync(path.join(__dirname, "production-online-acceptance-runner.cjs"), "utf8");
const wrapper = fs.readFileSync(path.join(__dirname, "run-production-online-acceptance.ps1"), "utf8");
const server = fs.readFileSync(path.join(__dirname, "production-acceptance-server.cjs"), "utf8");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert(runner.includes('const candidate = "dd11f50a6f29a5c5b9327ea4fc15362c6ff5afaf"'), "Runner does not pin dd11f50.");
assert(runner.includes('const productionUrl = "https://jfrvoykwowzthlvzwsmi.supabase.co"'), "Runner target is not production-only.");
assert(runner.includes('launchChromium(chromium'), "Runner does not use the workspace browser guard.");
assert((runner.match(/browser\.newContext/g) || []).length === 2, "Runner must use exactly two isolated browser contexts.");
assert(!/screenshot\s*\(/i.test(runner) && !/video:/i.test(runner), "Runner must not capture visual artifacts.");
assert(!/SUPABASE_SERVICE|SERVICE_ROLE_KEY|createClient\(/i.test(runner), "Runner contains an unexpected privileged Supabase path.");
assert(runner.includes('NSCHESS_ACCEPTANCE_RATED_CONSENT === "YES"'), "Rated acceptance is not explicitly consent-gated.");
assert(runner.includes('human matchmaking pairing') && runner.includes('intentionally not queued'), "Unisolated matchmaking is not fail-safe gated.");
assert(wrapper.includes('Read-Host "Account A email" -AsSecureString') && wrapper.includes('Read-Host "Account A password" -AsSecureString'), "Account A credentials are not securely prompted.");
assert(wrapper.includes('Read-Host "Account B email" -AsSecureString') && wrapper.includes('Read-Host "Account B password" -AsSecureString'), "Account B credentials are not securely prompted.");
assert(wrapper.includes('Read-Host "Production public anon/publishable key" -AsSecureString'), "Public key input is not securely prompted.");
assert(wrapper.includes('Remove-Item Env:NSCHESS_ACCEPTANCE_ACCOUNT_A_PASSWORD'), "Wrapper does not clear Account A password.");
assert(server.includes('payload?.role !== "anon"'), "Loopback server does not validate JWT anon role.");
assert(runner.includes('...inheritedRuntime') && !runner.includes('...process.env,\n      NSCHESS_ACCEPTANCE_SUPABASE_URL'), "Loopback server inherits an unsafe full environment.");

console.log("production-online-acceptance-runner-regression: PASS (isolated, consent-gated, credential-safe wiring)");
