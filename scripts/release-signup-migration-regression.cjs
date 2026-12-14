"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");

const source = fs.readFileSync("supabase/migrations/20261024_release_signup_username_availability.sql", "utf8");

assert.match(source, /^begin;[\s\S]*?^commit;\s*$/im, "signup migration must be transaction-bounded");
assert.match(source, /set local lock_timeout = '3s';/i, "signup migration must bound lock acquisition");
assert.match(source, /set local statement_timeout = '20s';/i, "signup migration must bound statement execution");
assert.match(source, /current_user <> 'postgres'/i, "signup migration must require the reviewed grantor role");
assert.match(source, /expected PostgreSQL 17/i, "signup migration must require the reviewed PostgreSQL major version");
assert.match(source, /P0 profile containment is not in the reviewed owner-only state/i, "signup migration must refuse to run before profile containment");
assert.match(source, /anonymous profile table access remains/i, "signup migration must reject raw anonymous profile access");
assert.match(source, /username_exists\(text\) already exists/i, "signup migration must not replace an unknown deployed routine");
assert.match(source, /security definer\s*\nset search_path = pg_catalog/i, "signup RPC must pin its SECURITY DEFINER search path");
assert.match(source, /revoke all on function public\.username_exists\(text\) from public, anon, authenticated;[\s\S]*?grant execute on function public\.username_exists\(text\) to anon, authenticated;/i, "signup RPC must expose only the bounded anonymous/authenticated check");
assert.match(source, /acl\.grantee = 0[\s\S]{0,160}acl\.privilege_type = 'EXECUTE'/i, "postflight must reject a direct PUBLIC EXECUTE grant");
assert.doesNotMatch(source, /^\s*(?:insert\s+into|update\s+[\w.]+\s+set|delete\s+from|truncate\s+table|drop\s+table)\b/im, "signup migration must not mutate or delete application data");

console.log("release-signup-migration-regression: transactional username availability repair is containment-gated and data-preserving");
