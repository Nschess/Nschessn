"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const apply = fs.readFileSync(
  path.join(root, "supabase", "emergency", "20261023_e2e_p0_containment.sql"),
  "utf8"
);
const rollback = fs.readFileSync(
  path.join(root, "supabase", "emergency", "20261023_e2e_p0_containment.rollback.sql"),
  "utf8"
);

function extractArray(source, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`${escaped}\\s+text\\[\\]\\s*:=\\s*array\\[([\\s\\S]*?)\\];`, "i"));
  assert.ok(match, `missing SQL signature array: ${name}`);
  return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
}

function sorted(values) {
  return [...values].sort((a, b) => a.localeCompare(b));
}

const applyInternal = extractArray(apply, "internal_signatures");
const applyClient = extractArray(apply, "authenticated_client_signatures");
const rollbackInternal = extractArray(rollback, "internal_signatures");
const rollbackClient = extractArray(rollback, "anon_client_signatures");
const expectedPublic = [
  "public.capture_competitive_xp_progression()",
  "public.notify_achievement_activity()",
  "public.notify_game_activity()",
  "public.validate_rated_game_challenge_update()",
  "public.join_matchmaking_queue(text,text,text,text,text)",
  "public.submit_user_report(uuid,text,text,text)"
];

assert.deepEqual(sorted(applyInternal), sorted(rollbackInternal), "rollback covers the exact internal function set");
assert.deepEqual(sorted(applyClient), sorted(rollbackClient), "rollback covers the exact authenticated client function set");
assert.equal(new Set(applyInternal).size, applyInternal.length, "internal signature set has no duplicates");
assert.equal(new Set(applyClient).size, applyClient.length, "client signature set has no duplicates");
assert.equal(applyInternal.length, 38, "reviewed internal/helper list size remains stable");
assert.equal(applyClient.length, 66, "current and retained client RPC list remains complete");

for (const source of [apply, rollback]) {
  assert.match(source, /^begin;[\s\S]*?^commit;/im, "each proposal is transaction-bounded");
  assert.match(source, /current_user\s*<>\s*'postgres'/i,
    "each proposal requires the reviewed database grantor role");
  assert.match(source, /set local lock_timeout = '3s'/i, "lock acquisition has a bounded timeout");
  assert.match(source, /set local statement_timeout = '20s'/i, "statement execution has a bounded timeout");
  assert.doesNotMatch(source, /^\s*(?:insert\s+into|update\s+[\w.]+\s+set|delete\s+from|drop\s+table|truncate\s+table)\b/im,
    "permission rollback contains no application-data or table destructive statements");
  assert.doesNotMatch(source, /execute\s+'[^']*\b(?:insert\s+into|update\s+[\w.]+\s+set|delete\s+from|drop\s+table|truncate\s+table)\b/i,
    "dynamic SQL contains no application-data or table destructive statements");
  assert.doesNotMatch(source, /alter\s+default\s+privileges/i, "emergency SQL does not alter defaults");
}

const applyExpectedPublic = extractArray(apply, "expected_public_signatures");
const rollbackExpectedPublic = extractArray(rollback, "expected_public_signatures");
assert.deepEqual(sorted(applyExpectedPublic), sorted(expectedPublic), "apply preflight matches the live direct PUBLIC ACL snapshot");
assert.deepEqual(sorted(rollbackExpectedPublic), sorted(expectedPublic), "rollback restores only the live direct PUBLIC ACL snapshot");

const rollbackPublicGrants = [...rollback.matchAll(/execute\s+'grant\s+execute\s+on\s+function\s+([^']+?)\s+to\s+public'/gi)]
  .map((match) => `public.${match[1].trim().replace(/^public\./i, "")}`);
assert.deepEqual(sorted(rollbackPublicGrants), sorted(expectedPublic), "rollback PUBLIC grants exactly match the pre-apply set");
assert.doesNotMatch(rollback, /make_game_challenge_code\(\)\s+to\s+public/i,
  "rollback does not broaden make_game_challenge_code to PUBLIC");

for (const signature of [
  "public.submit_user_report(uuid,text,text,text)",
  "public.publish_learning_activity(text,text,jsonb)",
  "public.search_registered_players(text,integer,integer)",
  "public.get_conversation_messages(uuid,timestamp with time zone,integer)",
  "public.touch_game_challenge_presence(text,boolean)",
  "public.touch_tournament_presence(text,boolean)"
]) {
  assert.ok(applyClient.includes(signature), `${signature} remains callable by authenticated clients and is removed from anon`);
}

assert.match(apply, /p\.proconfig\s*=\s*ARRAY\['search_path=public'\]/i,
  "apply fails closed if reviewed SECURITY DEFINER configuration changes");
assert.match(rollback, /p\.proconfig\s*=\s*ARRAY\['search_path=public'\]/i,
  "rollback fails closed if a target SECURITY DEFINER configuration changes after containment");
assert.match(rollback, /target routine identity\/owner\/security configuration changed/i,
  "rollback refuses to restore broad ACLs to a changed routine");
assert.match(rollback, /authenticated RPC identity guard\/delegation changed/i,
  "rollback rechecks authenticated RPC guard/delegation assumptions");
assert.match(apply, /direct PUBLIC RPC ACL snapshot changed/i,
  "apply preflight protects exact rollback ACL assumptions");
assert.match(rollback, /original direct PUBLIC EXECUTE set differs/i,
  "rollback postflight checks the restored PUBLIC grant set");
assert.match(apply, /touch_friend_presence\(boolean\)[\s\S]*?set_social_presence[\s\S]*?auth\.uid\(\)/i,
  "the authenticated identity check covers the presence wrapper and its guarded target");

process.stdout.write("PASS: E2E containment/rollback ACL contract; source-only checks, no hosted SQL executed.\n");
