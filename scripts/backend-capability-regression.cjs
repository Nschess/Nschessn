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
assert.match(supabaseHelper, /const publicBackendCapabilityNames = new Set\(/, "the server must have an explicit public capability allowlist");
assert.match(supabaseHelper, /NSCHESS_RELEASE_BACKEND_CAPABILITIES/, "capabilities must be deployment-configured");
assert.match(supabaseHelper, /filter\(\(value\) => publicBackendCapabilityNames\.has\(value\)\)/, "unknown capability values must fail closed");
assert.match(authConfig, /backendCapabilities: getPublicBackendCapabilities\(\)/, "the client config endpoint must provide the reviewed capability manifest");

console.log("backend-capability-regression: unrehearsed release RPC groups are fail-closed before network invocation");
