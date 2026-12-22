"use strict";

// Static proof for the deliberately narrow frontend bridge. This validates the
// reviewed local SQL contracts only; deployment still requires a live catalog
// preflight before each narrow legacy capability is configured.
const assert = require("node:assert/strict");
const fs = require("node:fs");

const read = (path) => fs.readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const app = read("assets/app.js");
const friends = read("supabase/friends.sql");
const messaging = read("supabase/migrations/20260812_messaging_privacy.sql");
const social = read("supabase/migrations/20260812_strengthen_friend_security.sql");
const profiles = read("supabase/migrations/20260815_social_presence_profiles.sql");
const moderation = read("supabase/moderation.sql");
const containment = read("supabase/emergency/20261023_production_p0_containment.sql");

function section(source, start, end) {
  const startAt = source.indexOf(start);
  assert.notEqual(startAt, -1, `missing section: ${start}`);
  const endAt = source.indexOf(end, startAt + start.length);
  assert.notEqual(endAt, -1, `missing section end: ${end}`);
  return source.slice(startAt, endAt);
}

const compatibility = section(app, "const legacySocialCapabilityByRpc = Object.freeze({", "// Keep global rankings available");
assert.match(compatibility, /includes\("social"\)[\s\S]*?legacySocialCapabilityByRpc\[legacyName\][\s\S]*?assertReleaseCapability\(legacyCapability\)/, "legacy bridge requires a separate per-contract deployment capability");
assert.doesNotMatch(compatibility, /catch\s*\(/, "legacy bridge never retries after a modern-RPC error");
assert.match(compatibility, /legacySocialUuid[\s\S]*?\[1-5\]\[0-9a-f\]\{3\}[\s\S]*?That player is unavailable on this deployment/, "legacy bridge validates versioned UUID targets");
assert.match(compatibility, /sanitizeLegacyPublicProfile[\s\S]*?id:\s*_internalId[\s\S]*?publicId:\s*_publicId[\s\S]*?public_id:\s*_publicIdSnake/, "legacy profile responses lose internal identifiers");

for (const [rpc, capability] of Object.entries({
  get_public_player_profile: "social-legacy-profiles",
  get_active_friend_game: "social-legacy-profiles",
  create_game_challenge: "social-legacy-challenges",
  send_friend_request: "social-legacy-connections",
  remove_friend: "social-legacy-connections",
  block_user: "social-legacy-connections",
  unblock_user: "social-legacy-connections",
  get_or_create_conversation: "social-legacy-connections",
  submit_user_report: "social-legacy-reporting"
})) {
  assert.match(compatibility, new RegExp(`${rpc}:\\s*"${capability}"`), `legacy bridge gates ${rpc} with ${capability}`);
}

const request = section(friends, "create or replace function public.send_friend_request", "create or replace function public.respond_to_friend_request");
assert.match(request, /current_user_id uuid := auth\.uid\(\)/, "friend request derives actor from auth context");
assert.match(request, /target_user is null or target_user = current_user_id/, "friend request rejects self/null targets");
assert.match(request, /exists \(select 1 from public\.profiles where id = target_user\)/, "friend request requires an existing target");

const remove = section(friends, "create or replace function public.remove_friend", "drop function if exists public.get_friend_directory");
assert.match(remove, /sender_id = auth\.uid\(\)[\s\S]*?receiver_id = target_user/, "friend removal is scoped to the authenticated relationship");
assert.match(remove, /receiver_id = auth\.uid\(\)/, "friend removal cannot delete a third-party relationship");

const conversation = section(messaging, "create or replace function public.get_or_create_conversation", "create or replace function public.list_conversations");
assert.match(conversation, /me uuid := auth\.uid\(\)/, "conversation creation derives actor from auth context");
assert.match(conversation, /perform public\.assert_social_action\(me, p_target_user, 'message'\)/, "conversation creation enforces recipient messaging privacy");

const block = section(social, "create or replace function public.block_user", "create or replace function public.unblock_user");
assert.match(block, /auth\.uid\(\) is null or p_target_user is null or p_target_user = auth\.uid\(\)/, "block rejects anonymous/self targets");
assert.match(block, /consume_social_rate_limit\('block', 30, 86400\)/, "block has a bounded rate limit");
const unblock = section(social, "create or replace function public.unblock_user", "create or replace function public.list_user_blocks");
assert.match(unblock, /blocker_id = auth\.uid\(\) and blocked_id = p_target_user/, "unblock is scoped to the authenticated blocker");

const requestTrigger = section(social, "create or replace function public.security_check_friend_request", "create or replace function public.notify_friend_request_change");
assert.match(requestTrigger, /auth\.uid\(\) <> new\.sender_id/, "friend-request trigger verifies sender ownership");
assert.match(requestTrigger, /assert_social_action\(new\.sender_id, new\.receiver_id, 'friend_request'\)/, "friend-request trigger enforces privacy/block policy");
const challengeTrigger = section(social, "create or replace function public.security_check_game_challenge", "create or replace function public.notify_game_challenge_change");
assert.match(challengeTrigger, /auth\.uid\(\) <> new\.creator_id/, "challenge trigger verifies creator ownership");
assert.match(challengeTrigger, /assert_social_action\(new\.creator_id, new\.opponent_id, 'challenge'\)/, "challenge trigger enforces privacy/block policy");

const profile = section(profiles, "create or replace function public.get_public_player_profile", "revoke all on function public.get_public_player_profile");
assert.match(profile, /if viewer is null or p_target_user is null then return null/, "profile RPC rejects anonymous access");
assert.match(profile, /public\.is_social_blocked\(viewer, p_target_user\)/, "profile RPC respects blocks");
assert.match(profile, /visibility = 'public' or \(visibility = 'friends' and is_friend\)/, "profile RPC respects profile visibility");
const activeGame = section(profiles, "create or replace function public.get_active_friend_game", "revoke all on function public.get_active_friend_game");
assert.match(activeGame, /assert_social_spectating\(viewer, p_target_user\)/, "spectating RPC enforces social visibility");

const report = section(moderation, "create function public.submit_user_report", "grant execute on function public.submit_user_report");
assert.match(report, /if auth\.uid\(\) is null/, "report RPC rejects anonymous callers");
assert.match(report, /p_subject_user_id is null or p_subject_user_id = auth\.uid\(\)/, "report RPC rejects self/null targets");
assert.match(report, /length\(clean_reason\) < 3/, "report RPC validates report content");

for (const signature of [
  "public.create_game_challenge(uuid,text,text,text,text,text)",
  "public.get_active_friend_game(uuid)",
  "public.get_public_player_profile(uuid)"
]) {
  assert.match(containment, new RegExp(`'${signature.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`), `${signature} stays in the containment authenticated-client preflight`);
}

console.log("online-social-compatibility-regression: reviewed legacy social bridge remains explicit, authorization-bound, and fail-closed");
