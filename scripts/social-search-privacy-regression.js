const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const normalize = (text) => text.replace(/\r\n/g, "\n");

const authSql = normalize(read("supabase/auth.sql"));
const migration = normalize(read("supabase/migrations/20260914_phase5_p0_social_search_privacy.sql"));
const messagingPrivacy = normalize(read("supabase/migrations/20260812_messaging_privacy.sql"));
const app = normalize(read("assets/app.js"));

function section(text, start, end) {
  const startIndex = text.indexOf(start);
  assert.notEqual(startIndex, -1, `Missing section start: ${start}`);
  const endIndex = text.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `Missing section end: ${end}`);
  return text.slice(startIndex, endIndex);
}

// Canonical installs and the forward migration must both enforce owner-only raw reads.
for (const [name, sql] of [["auth.sql", authSql], ["forward migration", migration]]) {
  assert.match(sql, /revoke (?:all(?: privileges)? on table public\.profiles from public, anon(?:, authenticated)?|select on public\.profiles from anon, authenticated);/i, `${name} revokes raw profile reads`);
  assert.match(sql, /grant select on public\.profiles to authenticated;/i, `${name} preserves authenticated owner reads`);
  assert.match(sql, /create policy "profile owner read"[\s\S]*?using \(auth\.uid\(\) = id\);/i, `${name} has an owner-only SELECT policy`);
  assert.doesNotMatch(sql, /create policy "public profile lookup"[\s\S]*?using \(true\)/i, `${name} does not restore public raw reads`);
}

const search = section(
  migration,
  "create function public.search_registered_players(\n  p_query text,",
  "revoke all on function public.search_registered_players(text, integer, integer)"
);

assert.match(search, /profile\.username as player_key/i, "search returns a public key instead of an auth UUID");
assert.match(search, /profile\.username ilike '%' \|\| query_text \|\| '%'/i, "search preserves partial username matching");
assert.match(search, /profile\.display_name ilike '%' \|\| query_text \|\| '%'/i, "search preserves partial display-name matching");
assert.match(search, /case when lower\(profile\.username\) = lower\(query_text\) then 0 else 1 end/i, "search ranks exact usernames first");
assert.match(search, /profile\.rating between min_rating and max_rating/i, "search preserves rating filters");
assert.match(search, /profile_visibility, 'friends'\) <> 'private'/i, "search excludes private profiles");
assert.match(search, /not public\.is_social_blocked\(current_user_id, profile\.id\)/i, "search excludes blocked relationships");
assert.match(messagingPrivacy, /return coalesce\(setting, 'show'\) = 'show' or \(coalesce\(setting, 'show'\) = 'friends' and friends\);/i,
  "the canonical presence rule only exposes friends-only presence to accepted friends");
assert.match(search, /when not public\.social_online_status_allowed\(current_user_id, profile\.id\) then false[\s\S]{0,180}presence\.connected/i,
  "search uses the canonical presence rule for the online boolean, including the friends-only setting");
assert.doesNotMatch(search, /request\.status/i, "search has no invalid request alias reference");
assert.doesNotMatch(search, /\bprofile\.id\s*(?:as\s+\w+)?\s*,/i, "search does not return auth UUIDs");

const searchReturn = section(search, "returns table (", ")\nlanguage plpgsql");
for (const forbidden of ["public_id", "coins", "xp", "friends", "last_login_at", "created_at", "updated_at"]) {
  assert.doesNotMatch(searchReturn, new RegExp(`\\b${forbidden}\\b`, "i"), `search does not expose ${forbidden}`);
}

assert.match(migration, /select \* from public\.search_registered_players\(p_query, 400, 3000\);/i, "legacy search delegates to the fixed allowlist");
assert.match(migration, /revoke all on function public\.resolve_public_player_key\(text\) from public, anon, authenticated;/i, "UUID resolver is server-only");
assert.match(migration, /revoke all on function public\.get_public_player_profile\(uuid\) from public, anon, authenticated;/i, "UUID profile RPC is no longer client-callable");
assert.match(migration, /revoke all on table public\.profiles from public, anon;/i, "anon has no raw profile table privileges");
assert.match(migration, /revoke all on table public\.friend_requests from public, anon;/i, "anon has no raw friend-graph table privileges");
assert.match(migration, /revoke all on function public\.create_game_challenge\(uuid, text, text, text, text, text\) from public, anon;/i, "existing challenge RPC direct anon ACL is removed");
assert.match(migration, /revoke all on function public\.create_social_notification\(uuid, uuid, text, uuid, text, jsonb\) from public, anon, authenticated;/i, "notification writer remains an internal helper");
assert.match(migration, /revoke all on function public\.notify_game_challenge_change\(\) from public, anon, authenticated;/i, "challenge trigger function is not client-callable");
for (const signature of [
  "search_registered_players(text, integer, integer)",
  "search_registered_players(text)",
  "get_public_player_profile_by_key(text)",
  "send_friend_request_by_key(text)",
  "remove_friend_by_key(text)",
  "block_user_by_key(text)",
  "unblock_user_by_key(text)",
  "get_or_create_conversation_by_key(text)",
  "get_active_friend_game_by_key(text)",
  "submit_user_report_by_key(text, text, text, text)",
  "create_game_challenge_by_key(text, text, text, text, text, text)"
]) {
  const escaped = signature.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(migration, new RegExp(`revoke all on function public\\.${escaped} from public, anon;`, "i"), `${signature} cannot retain a direct anon grant`);
}
assert.match(migration, /revoke all on function public\.username_exists\(text\) from public, anon, authenticated;[\s\S]*?grant execute on function public\.username_exists\(text\) to anon, authenticated;/i, "only the bounded boolean signup check remains anonymous");

const publicProfile = section(
  migration,
  "create or replace function public.get_public_player_profile_by_key",
  "revoke all on function public.get_public_player_profile(uuid)"
);
assert.match(publicProfile, /jsonb_build_object\(/i, "public profile is rebuilt from an explicit allowlist");
for (const forbidden of ["'id'", "'publicId'", "coins", "xp", "friends", "last_login_at"]) {
  assert.doesNotMatch(publicProfile, new RegExp(forbidden, "i"), `public profile does not expose ${forbidden}`);
}

assert.match(app, /row\.player_key \|\| row\.playerKey \|\| row\.public_id/, "client recognizes public player keys");
for (const rpc of [
  "get_public_player_profile_by_key",
  "get_active_friend_game_by_key",
  "send_friend_request_by_key",
  "remove_friend_by_key",
  "block_user_by_key",
  "unblock_user_by_key",
  "get_or_create_conversation_by_key",
  "submit_user_report_by_key",
  "create_game_challenge_by_key"
]) {
  assert.match(app, new RegExp(`keyName: "${rpc}"`), `client retains the key-based ${rpc} contract`);
}
const compatibilityStart = app.indexOf("const legacySocialCapabilityByRpc = Object.freeze({");
const compatibilityEnd = app.indexOf("// Keep global rankings available", compatibilityStart);
const compatibility = compatibilityStart >= 0 && compatibilityEnd > compatibilityStart
  ? app.slice(compatibilityStart, compatibilityEnd)
  : "";
assert.match(compatibility, /legacySocialCapabilityByRpc\[legacyName\][\s\S]*?assertReleaseCapability\(legacyCapability\)/,
  "legacy social paths require an explicit per-contract capability");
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
  assert.match(compatibility, new RegExp(`${rpc}:\\s*"${capability}"`), `${rpc} has the intended narrow capability`);
}
assert.doesNotMatch(compatibility, /catch\s*\(/, "legacy social paths cannot retry after a key-RPC failure");
assert.match(compatibility, /sanitizeLegacyPublicProfile[\s\S]*?id:\s*_internalId[\s\S]*?public_id:\s*_publicIdSnake/, "legacy profile compatibility strips identifiers before returning UI data");
assert.match(app, /supabase\.rpc\("username_exists"/, "signup uses the boolean username RPC");
assert.doesNotMatch(app, /profiles\?username=eq\./, "signup no longer queries raw profiles");
assert.match(app, /const ownerId = String\(account\?\.authUserId \|\| account\?\.publicId \|\| ""\);/, "profile updates target the authenticated owner ID");
assert.match(app, /profiles\?id=eq\.\$\{encodeURIComponent\(ownerId\)\}/, "owner profile updates remain compatible with owner-only RLS");

console.log("social search/privacy regression checks passed");
