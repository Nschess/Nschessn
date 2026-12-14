"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8").replace(/\r\n/g, "\n");
const migrationPath = "supabase/migrations/20261022_rc77_profile_and_rpc_security_forward.sql";
const migration = read(migrationPath);
const app = read("assets/app.js");
const authSql = read("supabase/auth.sql");
const multiplayerBase = read("supabase/migrations/20260914_phase5_p0_multiplayer_integrity.sql");
const castlingRecovery = read("supabase/migrations/20260915_phase5_p0_castling_square_type_fix.sql");
const dailySeed = read("supabase/migrations/20260921_daily_puzzle_trust_boundary.sql");
const dailyRetirement = read("supabase/migrations/20261021_daily_puzzle_disable_development_seed.sql");
const dailyFixtures = JSON.parse(read("scripts/fixtures/daily-puzzle-development.json"));

function extractFunction(sql, name) {
  const start = sql.indexOf(`create or replace function public.${name}`);
  assert.notEqual(start, -1, `Missing function source: ${name}`);
  const end = sql.indexOf("$$;", start);
  assert.notEqual(end, -1, `Missing function terminator: ${name}`);
  return sql.slice(start, end + 3);
}

function assertSecureDefinerSearchPaths(sql, sourceName) {
  const definitions = [...sql.matchAll(/create(?:\s+or\s+replace)?\s+function\b[\s\S]*?\bas\s+\$\$/gi)]
    .map((match) => match[0].slice(0, -"as $$".length));
  const definers = definitions.filter((definition) => /\bsecurity\s+definer\b/i.test(definition));
  assert.ok(definers.length > 0, `${sourceName} includes security-definer functions to audit`);
  for (const [index, definition] of definers.entries()) {
    assert.match(definition, /\bset\s+search_path\s*=\s*pg_catalog\b/i,
      `${sourceName} SECURITY DEFINER #${index + 1} uses only the trusted system schema`);
    assert.doesNotMatch(definition, /\bset\s+search_path\s*=[^;]*\b(?:public|pg_temp)\b/i,
      `${sourceName} SECURITY DEFINER #${index + 1} excludes writable application and temporary schemas`);
  }
}

assertSecureDefinerSearchPaths(migration, "forward migration");
assertSecureDefinerSearchPaths(authSql, "canonical auth bootstrap");

assert.match(migration, /^-- RC7\.7 profile and RPC security repair\.[\s\S]*?\nbegin;\n/i,
  "forward repair begins a transaction before its schema preflight");
assert.ok(migration.indexOf("begin;") < migration.indexOf("do $preflight$"), "preflight and all subsequent DDL share one rollback boundary");
assert.match(migration, /to_regclass\('public\.profiles'\)[\s\S]*?raise exception 'RC7\.7 preflight failed/i,
  "migration fails closed when required schema objects are missing");
assert.match(migration, /to_regprocedure\(required_signature\) is null[\s\S]*?raise exception/i,
  "migration requires every reviewed social dependency before changing grants");
assert.match(migration, /polname not in \('public profile lookup', 'profile owner read', 'profile owner update'\)/i,
  "migration refuses unreviewed profile policies instead of silently replacing them");

assert.match(migration, /revoke all privileges on table public\.profiles from public, anon, authenticated;/i,
  "all raw profile table privileges are revoked from browser roles");
assert.match(migration, /revoke all privileges \(%I\) on table public\.profiles from public, anon, authenticated/i,
  "column ACLs are also cleared before the allowlist is restored");
assert.match(migration, /grant select on table public\.profiles to authenticated;/i,
  "authenticated owner profile reads remain available");
assert.match(migration, /grant update \(avatar, country_flag, title, friends, last_login_at, updated_at, display_name\)[\s\S]{0,100}to authenticated;/i,
  "authenticated profile editing stays column-limited");
assert.match(migration, /create policy "profile owner read"[\s\S]*?for select to authenticated[\s\S]*?using \(auth\.uid\(\) = id\)/i,
  "raw profile SELECT is limited to the signed-in owner");
assert.match(migration, /create policy "profile owner update"[\s\S]*?for update to authenticated[\s\S]*?using \(auth\.uid\(\) = id\)[\s\S]*?with check \(auth\.uid\(\) = id\)/i,
  "profile updates are constrained to the same authenticated owner");
assert.doesNotMatch(migration, /create policy "public profile lookup"[\s\S]*?using\s*\(true\)/i,
  "repair does not recreate public raw profile reads");

assert.match(migration, /revoke all on function public\.get_friend_directory\(\) from public, anon;[\s\S]*?grant execute on function public\.get_friend_directory\(\) to authenticated;/i,
  "friend directory remains authenticated and unavailable to anonymous callers");
assert.match(migration, /revoke all on function public\.get_player_progression\(\) from public, anon;[\s\S]*?grant execute on function public\.get_player_progression\(\) to authenticated;/i,
  "progression snapshot remains authenticated and unavailable to anonymous callers");
assert.match(migration, /revoke all on function public\.capture_competitive_xp_progression\(\) from public, anon, authenticated;/i,
  "trigger-only XP observer is not a browser RPC");
assert.match(migration, /revoke all on function public\.ns_chess_apply_move\(text, text\) from public, anon, authenticated;/i,
  "pure move helper is internal-only while its definer-owned callers remain intact");
assert.match(migration, /revoke all on function public\.save_game_challenge_position\([\s\S]*?from public, anon;[\s\S]*?grant execute on function public\.save_game_challenge_position\([\s\S]*?to authenticated;/i,
  "multiplayer position updates remain available to authenticated players only");
const anonymousFunctionGrants = [...migration.matchAll(/grant execute on function public\.([^;]+?) to ([^;]+);/gi)]
  .filter((match) => /\banon\b/i.test(match[2]) || /\bpublic\b/i.test(match[2]));
assert.equal(anonymousFunctionGrants.length, 1, "username existence is the only intentionally anonymous function grant in the repair");
assert.match(anonymousFunctionGrants[0][0], /username_exists\(text\).*to anon, authenticated/i,
  "anonymous signup exposes only the bounded boolean username check");

assert.match(authSql, /create policy "profile owner read"[\s\S]*?auth\.uid\(\) = id/i,
  "canonical fresh-install profile reads use the same owner boundary");
assert.match(authSql, /revoke all privileges on table public\.profiles from public, anon, authenticated;/i,
  "canonical bootstrap does not preserve stale broad browser grants");
assert.match(migration, /create or replace function public\.get_public_player_profile_by_key[\s\S]*?jsonb_build_object\(/i,
  "social profile functionality uses the existing explicit public-field allowlist");
assert.doesNotMatch(app, /profiles\?select=[^`\n]*order=updated_at\.desc/i,
  "public leaderboard no longer falls back to raw profiles");
assert.match(app, /leaderboard_entries\?select=public_id,username,country_flag,title,puzzle_rating,game_rating,achievements,statistics,updated_at/i,
  "public leaderboard still uses its sanitized public read model");
assert.match(app, /Sanitized leaderboard read model unavailable; raw profile fallback is disabled/i,
  "leaderboard failure is explicit and does not weaken profile privacy");
assert.match(app, /profiles\?id=eq\.\$\{encodeURIComponent\(user\.id\)\}/,
  "account hydration remains owner-filtered with the authenticated user token");
assert.match(app, /profiles\?id=eq\.\$\{encodeURIComponent\(ownerId\)\}/,
  "profile saving remains owner-filtered");

const recoveredFunction = extractFunction(castlingRecovery, "ns_chess_apply_move");
const baseFunction = extractFunction(multiplayerBase, "ns_chess_apply_move");
const historicalCall = "public.ns_chess_square(from_file + sign(file_delta), from_rank)";
const recoveredCall = "public.ns_chess_square((from_file + sign(file_delta))::integer, from_rank)";
assert.equal(baseFunction.split(historicalCall).length - 1, 1,
  "RC7.6 source contains exactly one castling type-fix target");
assert.equal(recoveredFunction, baseFunction.replace(historicalCall, recoveredCall),
  "recovered 20260915 body matches the original local 20260914 function with only the ledger-confirmed integer cast");
assert.match(castlingRecovery, /revoke all on function public\.ns_chess_apply_move\(text, text\) from public;\s*commit;\s*$/i,
  "recovered migration retains the ledger-recorded helper privilege correction and transaction end");

assert.equal(dailyFixtures.length, 3, "three deterministic development fixtures remain source-controlled");
assert.ok(dailyFixtures.every((fixture) => dailySeed.includes(fixture.key) && dailyRetirement.includes(fixture.key)),
  "fixture retirement refers to the exact pre-existing development fixture keys");
assert.match(dailyRetirement, /set\s+enabled\s*=\s*false/i,
  "Daily Puzzle safety migration disables development fixtures without deleting them");
assert.doesNotMatch(dailyRetirement, /\bdelete\s+from\b|\btruncate\b|\bdrop\s+table\b/i,
  "Daily Puzzle retirement does not delete catalog data");

console.log("RC7.7 security regression checks passed (static source contracts only; PostgreSQL RLS behavior is not exercised here).");
