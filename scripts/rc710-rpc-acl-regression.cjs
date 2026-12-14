"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const migrationPath = path.join(
  root,
  "supabase",
  "migrations",
  "20261023_rc710_public_rpc_privilege_boundary.sql"
);
const migration = fs.readFileSync(migrationPath, "utf8");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
const storeMigration = fs.readFileSync(
  path.join(root, "supabase", "migrations", "20260819_release_candidate_security_hardening.sql"),
  "utf8"
);
const legacyRpcFixture = fs.readFileSync(
  path.join(root, "scripts", "fixtures", "rc710-origin-main-rpc-names.txt"),
  "utf8"
);

const allowlistMatch = migration.match(
  /client_rpc_names\s+text\[\]\s*:=\s*array\[([\s\S]*?)\];/i
);
assert.ok(allowlistMatch, "the migration declares a reviewed authenticated RPC allowlist");
const allowlist = new Set(
  [...allowlistMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1])
);

const appRpcNames = new Set();
for (const match of app.matchAll(/callFriendRpc\(\s*"([^"]+)"/g)) {
  appRpcNames.add(match[1]);
}
assert.ok(app.includes('supabase.rpc("username_exists"'), "signup's boolean availability RPC remains discoverable");
appRpcNames.delete("credit_store_reward");

const legacyRpcNames = new Set(
  legacyRpcFixture
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
);
for (const name of new Set([...appRpcNames, ...legacyRpcNames])) {
  assert.ok(allowlist.has(name), `deployed or candidate application RPC ${name} keeps its existing authenticated grant`);
}
assert.ok(!allowlist.has("credit_store_reward"), "the service-only reward RPC is not included in the client compatibility set");

assert.match(
  migration,
  /alter default privileges for role postgres\s+revoke execute on functions from public/i,
  "future postgres-owned functions do not inherit PostgreSQL's global PUBLIC EXECUTE default"
);
assert.match(
  migration,
  /alter default privileges for role postgres in schema public\s+revoke execute on functions from anon, authenticated/i,
  "future public-schema functions do not inherit explicit browser-role EXECUTE defaults"
);
assert.match(
  migration,
  /global\/public default execute remains for browser roles/i,
  "postflight fails closed if either global or public defaults still grant browser EXECUTE"
);
assert.match(
  migration,
  /existing storage function defaults were not preserved/i,
  "the global default change retains required storage-specific named grants"
);
assert.match(
  migration,
  /revoke execute on function %s from public, anon/i,
  "existing postgres-owned public functions lose PUBLIC and anonymous EXECUTE"
);
assert.doesNotMatch(
  migration,
  /grant execute on function %s to authenticated/i,
  "the ACL cleanup never adds authenticated grants to existing app RPCs"
);
assert.match(
  migration,
  /grant execute on function public\.username_exists\(text\) to anon, authenticated/i,
  "only the bounded signup availability RPC is restored for anonymous access"
);
assert.match(migration, /p\.proowner = 'postgres'::regrole/i, "the correction is scoped to project-owned routines");
assert.match(migration, /p\.prosecdef\s+and[\s\S]*?not \(p\.proname = any\(client_rpc_names\)\)/i,
  "authenticated execution is revoked from non-application SECURITY DEFINER helpers");
assert.match(migration, /has_schema_privilege\('anon', 'public', 'CREATE'\)/i,
  "the migration fails closed if anon can create shadow objects in public");
assert.match(migration, /RC7\.10 ACL postflight failed: anonymous EXECUTE remains/i,
  "the migration verifies anonymous EXECUTE after applying ACL changes");
assert.match(migration, /RC7\.10 ACL postflight failed: direct authenticated EXECUTE remains/i,
  "the migration verifies internal SECURITY DEFINER ACLs after applying changes");

const internalOnly = [
  "admin_upsert_store_catalog",
  "advance_tournament",
  "award_tournament_finish",
  "capture_competitive_xp_progression",
  "create_social_notification",
  "expire_game_challenges",
  "expire_matchmaking_queue",
  "expire_tournaments",
  "finalize_game_challenge",
  "notify_achievement_social_notification",
  "notify_game_challenge_change",
  "pair_tournament_players",
  "record_social_activity",
  "settle_tournament_pairing",
  "start_scheduled_tournaments",
  "tournament_create_pairing"
];
for (const name of internalOnly) {
  assert.ok(!allowlist.has(name), `${name} remains an internal helper, not a client RPC`);
}

assert.ok(!allowlist.has("credit_store_reward"), "service-only reward crediting is not granted to browser clients");
assert.match(storeMigration, /revoke execute on function public\.credit_store_reward\(bigint, text, text\) from anon, authenticated/i,
  "service-only reward crediting follows the existing security contract");
assert.match(storeMigration, /grant execute on function public\.credit_store_reward\(bigint, text, text\) to service_role/i,
  "the server-side store integration retains its service-role grant");

assert.doesNotMatch(migration, /\b(?:insert\s+into|update\s+[a-z_]|delete\s+from|drop\s+table|truncate|alter\s+table)\b/i,
  "the ACL correction does not alter application data or table schemas");

process.stdout.write(
  `PASS: RC7.10 ACL source contract (${appRpcNames.size} candidate RPCs and ${legacyRpcNames.size} deployed-main RPCs preserved); no database was contacted.\n`
);
