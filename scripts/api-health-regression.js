"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { getSupabaseServiceRoleKey } = require("../api/_supabase");

const supabase = fs.readFileSync("api/_supabase.js", "utf8");
const health = fs.readFileSync("api/health.js", "utf8");
const leaderboardApi = fs.readFileSync("api/leaderboard.js", "utf8");
const leaderboard = fs.readFileSync("supabase/leaderboard.sql", "utf8");
const privacy = fs.readFileSync("supabase/auth.sql", "utf8");

assert.match(supabase, /process\.env\.SUPABASE_SECRET_KEY \|\| process\.env\.SUPABASE_SERVICE_ROLE_KEY/, "server helpers must accept the preferred secret key before the legacy fallback");
const originalSecretKey = process.env.SUPABASE_SECRET_KEY;
const originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
try {
  process.env.SUPABASE_SECRET_KEY = "preferred-test-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "legacy-test-key";
  assert.equal(getSupabaseServiceRoleKey(), "preferred-test-key", "account deletion accepts the preferred server-only key");
} finally {
  if (originalSecretKey === undefined) delete process.env.SUPABASE_SECRET_KEY;
  else process.env.SUPABASE_SECRET_KEY = originalSecretKey;
  if (originalServiceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRoleKey;
}
assert.match(privacy, /create policy "profile owner read"[\s\S]*?auth\.uid\(\) = id/, "profiles are owner-only and cannot be anonymously probed");
assert.match(leaderboard, /grant select on public\.leaderboard_entries to anon, authenticated;/, "the health probe read model is available to anonymous clients");
assert.match(leaderboard, /create policy "public leaderboard read"[\s\S]*?using \(true\)/, "the health probe read model has an anonymous read policy");
assert.match(health, /supabaseRequest\("leaderboard_entries\?select=public_id&limit=1"\)/, "health must use the public read model");
assert.doesNotMatch(health, /supabaseRequest\("profiles\?select=id&limit=1"\)/, "health must not make an anonymous owner-only profile read");
assert.match(leaderboardApi, /const readCacheMaxEntries = 100;/, "public leaderboard cache must have a fixed memory bound");
assert.ok(leaderboardApi.includes("const cursorTimestampPattern = /^\\d{4}-\\d{2}-\\d{2}T"), "leaderboard cursors must have an explicit timestamp grammar");
assert.match(leaderboardApi, /cursorTimestampPattern\.test\(updatedAt\)[\s\S]*?Number\.isFinite\(Date\.parse\(updatedAt\)\)/, "leaderboard cursors must reject non-timestamp filter input");
assert.match(leaderboardApi, /const cacheKey = `\$\{pageLimit\}:\$\{decodedCursor \? cursor : ""\}`;/, "invalid cursors must share the default cache key");
assert.match(leaderboardApi, /for \(const \[key, entry\] of readCache\)[\s\S]*?readCache\.delete\(key\)/, "expired leaderboard cache entries must be removed");
assert.match(leaderboardApi, /if \(readCache\.size >= readCacheMaxEntries\) readCache\.delete\(readCache\.keys\(\)\.next\(\)\.value\);/, "leaderboard cache must evict before growing past its bound");

function loadLeaderboardRuntime() {
  const requests = [];
  const module = { exports: {} };
  vm.runInNewContext(`${leaderboardApi}\nmodule.exports = { decodeCursor, readEntries, readCache, readCacheMaxEntries };`, {
    module,
    Buffer,
    Date,
    URL,
    require(name) {
      if (name === "./_supabase") return { supabaseRequest: async (path) => { requests.push(path); return []; } };
      throw new Error(`Unexpected module: ${name}`);
    }
  }, { filename: "api/leaderboard.js" });
  return { ...module.exports, requests };
}

const runtime = loadLeaderboardRuntime();
const makeCursor = (updatedAt, publicId) => Buffer.from(JSON.stringify({ updatedAt, publicId })).toString("base64url");
const validTimestamp = "2026-09-17T01:02:03.123456+00:00";
const validCursor = makeCursor(validTimestamp, "player_123");
const decodedValidCursor = runtime.decodeCursor(validCursor);
assert.equal(decodedValidCursor?.updatedAt, validTimestamp, "valid cursor preserves its timestamp");
assert.equal(decodedValidCursor?.publicId, "player_123", "valid cursor preserves its player key");
const injectedCursor = makeCursor("2026-09-17T01:02:03Z),public_id.gt.anything", "player_123");
assert.equal(runtime.decodeCursor(injectedCursor), null, "cursor filter syntax is rejected");
void runtime.readEntries({ cursor: injectedCursor }).then(() => {
  assert(!runtime.requests[0].includes("or="), "rejected cursor is not interpolated into the backend filter");
}).then(async () => {
  for (let index = 0; index <= runtime.readCacheMaxEntries; index += 1) {
    await runtime.readEntries({ cursor: makeCursor(validTimestamp, `player_${String(index).padStart(8, "0")}`) });
  }
  assert(runtime.readCache.size <= runtime.readCacheMaxEntries, "unique valid cursors cannot grow the in-process cache without bound");
  for (const entry of runtime.readCache.values()) entry.createdAt = 0;
  await runtime.readEntries({ cursor: validCursor });
  assert.equal(runtime.readCache.size, 1, "expired cache entries are removed before the next request");
  console.log("api-health-regression: health, secret-key, cursor, and cache-boundary checks passed");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
