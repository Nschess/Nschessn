"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");

const app = fs.readFileSync("assets/app.js", "utf8");
const authConfig = fs.readFileSync("api/auth-config.js", "utf8");
const supabaseHelper = fs.readFileSync("api/_supabase.js", "utf8");

const requiredCapabilities = {
  "username-availability": ["username_exists"],
  social: [
    "get_public_player_profile_by_key",
    "send_friend_request_by_key",
    "remove_friend_by_key",
    "block_user_by_key",
    "unblock_user_by_key",
    "get_or_create_conversation_by_key",
    "get_active_friend_game_by_key",
    "create_game_challenge_by_key",
    "submit_user_report_by_key"
  ],
  "daily-puzzle": ["get_daily_puzzle", "submit_daily_puzzle_move"],
  lessons: ["get_lesson_task", "submit_lesson_task_move", "submit_lesson_task_choice"],
  progression: ["get_player_progression", "settle_player_progression"]
};

for (const [capability, rpcNames] of Object.entries(requiredCapabilities)) {
  assert.match(app, new RegExp(`"${capability}"`), `release capability ${capability} must be declared`);
  for (const rpcName of rpcNames) {
    assert.match(app, new RegExp(`${rpcName}:\\s*"${capability}"`), `${rpcName} must be gated by ${capability}`);
  }
}

assert.match(app, /const assertReleaseCapability = async \(capability\) => \{[\s\S]{0,420}BACKEND_FEATURE_UNAVAILABLE[\s\S]{0,180}throw capabilityError;/, "the shared capability guard must fail closed");
assert.match(app, /const callFriendRpc = async \(name, args = \{\}\) => \{\s*await assertReleaseCapability\(rpcCapabilityByName\[name\]\);[\s\S]{0,620}supabase\.rpc\(name, args\)/, "gated authenticated RPCs must fail before the Supabase RPC call");
const usernameRpcStart = app.indexOf("usernameExists: async (username) => {");
const usernameRpcEnd = app.indexOf("emailExists:", usernameRpcStart);
const usernameRpc = usernameRpcStart >= 0 && usernameRpcEnd > usernameRpcStart
  ? app.slice(usernameRpcStart, usernameRpcEnd)
  : "";
assert.match(usernameRpc, /await assertReleaseCapability\("username-availability"\)[\s\S]{0,300}supabase\.rpc\("username_exists"/, "anonymous username availability must be gated before the RPC call");
assert.match(app, /const \{ data, error \} = await supabase\.rpc\(name, args\);/, "the normal RPC path must remain available after a capability is enabled");
const socialCompatibilityStart = app.indexOf("const legacySocialRpcNames = new Set([");
const socialCompatibilityEnd = app.indexOf("// Keep global rankings available", socialCompatibilityStart);
const socialCompatibility = socialCompatibilityStart >= 0 && socialCompatibilityEnd > socialCompatibilityStart
  ? app.slice(socialCompatibilityStart, socialCompatibilityEnd)
  : "";
assert.match(socialCompatibility, /config\.backendCapabilities\.includes\("social"\)[\s\S]{0,220}config\.backendCapabilities\.includes\("social-legacy"\)/,
  "legacy social compatibility must require an explicit, separate capability");
assert.doesNotMatch(socialCompatibility, /catch\s*\(/,
  "social compatibility must not retry legacy writes after a key-RPC failure");
assert.match(socialCompatibility, /const legacySocialUuid[\s\S]{0,500}That player is unavailable on this deployment/,
  "legacy social compatibility must validate UUID targets before invoking a legacy RPC");
assert.match(socialCompatibility, /sanitizeLegacyPublicProfile[\s\S]{0,500}id:\s*_internalId[\s\S]{0,240}public_id:\s*_publicIdSnake/,
  "legacy profile compatibility must strip internal identifiers from the UI payload");
for (const legacyRpc of [
  "get_public_player_profile", "send_friend_request", "remove_friend", "block_user", "unblock_user",
  "get_or_create_conversation", "get_active_friend_game", "create_game_challenge", "submit_user_report"
]) {
  assert.match(socialCompatibility, new RegExp(`"${legacyRpc}"`), `reviewed legacy RPC ${legacyRpc} must remain allowlisted`);
}
for (const rpc of [
  "getSocialPlayerProfile", "sendFriendRequest", "removeFriend", "blockUser", "unblockUser",
  "getOrCreateConversation", "getActiveFriendGame", "createFriendChallenge", "submitPlayerReport"
]) {
  const start = app.indexOf(`${rpc}:`);
  const end = app.indexOf(",\n", start);
  assert(start >= 0 && end > start && app.slice(start, end).includes("callCompatibleSocialRpc"), `${rpc} must use the reviewed compatibility adapter`);
}
assert.match(supabaseHelper, /const publicBackendCapabilityNames = new Set\(/, "the server must have an explicit public capability allowlist");
assert.match(supabaseHelper, /"social-legacy"/, "the server must only expose the reviewed legacy compatibility flag when configured");
assert.match(supabaseHelper, /NSCHESS_RELEASE_BACKEND_CAPABILITIES/, "capabilities must be deployment-configured");
assert.match(supabaseHelper, /filter\(\(value\) => publicBackendCapabilityNames\.has\(value\)\)/, "unknown capability values must fail closed");
assert.match(authConfig, /backendCapabilities: getPublicBackendCapabilities\(\)/, "the client config endpoint must provide the reviewed capability manifest");

console.log("backend-capability-regression: unrehearsed release RPC groups are fail-closed before network invocation");
