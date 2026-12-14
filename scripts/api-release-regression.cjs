"use strict";

const assert = require("node:assert/strict");

process.env.SUPABASE_URL = "https://release-contract-test.supabase.co";
process.env.SUPABASE_PUBLISHABLE_KEY = "public-contract-key";
process.env.SUPABASE_ANON_KEY = "anon-contract-key";
process.env.SUPABASE_SECRET_KEY = "test-only-preferred-server-key";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-legacy-server-key";
process.env.AUTH_SITE_URL = "https://nschessn.vercel.app";
process.env.AUTH_REDIRECT_ORIGINS = "https://preview.nschessn.invalid,https://nschessn.vercel.app";
process.env.NSCHESS_RELEASE_BACKEND_CAPABILITIES = "username-availability,social,daily-puzzle,lessons,progression,unknown-capability";

const calls = [];
let healthProbeStatus = 200;
global.fetch = async (input, options = {}) => {
  const url = String(input);
  calls.push({ url, method: options.method || "GET", headers: options.headers || {} });
  if (url.endsWith("/auth/v1/user")) return jsonResponse(200, { id: "user-contract-1" });
  if (/\/rest\/v1\/(?:profiles\?select=id&limit=1|leaderboard_entries\?select=public_id&limit=1)$/.test(url)) {
    if (healthProbeStatus !== 200) return jsonResponse(healthProbeStatus, { message: "Health probe permission denied." });
    return jsonResponse(200, []);
  }
  if (url.includes("leaderboard_entries?select=public_id,username")) {
    return jsonResponse(200, [{
      public_id: "player_contract_1",
      username: "SafePlayer",
      country_flag: "♟",
      title: "Candidate",
      puzzle_rating: 1200,
      game_rating: 1300,
      achievements: ["First win"],
      statistics: { gamesPlayed: 3, wins: 1, puzzlesSolved: 4, puzzleAccuracy: 75, lessonsCompleted: 2, cleanGames: 1, bossClears: 0 },
      updated_at: "2026-10-01T00:00:00.000Z"
    }]);
  }
  if (url.includes("leaderboard_entries?select=public_id")) return jsonResponse(200, []);
  if (url.includes("leaderboard_entries?public_id=eq.")) return jsonResponse(204, null);
  if (url.includes("/auth/v1/admin/users/")) return jsonResponse(204, null);
  return jsonResponse(500, { message: "Unexpected API request in local contract test." });
};

function jsonResponse(status, payload) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

function responseRecorder() {
  return {
    statusCode: 0,
    headers: {},
    payload: undefined,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    json(payload) { this.payload = payload; return this; }
  };
}

async function invoke(handler, request) {
  const response = responseRecorder();
  await handler(request, response);
  return response;
}

async function main() {
  const authConfig = require("../api/auth-config");
  const health = require("../api/health");
  const leaderboard = require("../api/leaderboard");
  const accountDelete = require("../api/account-delete");

  let response = await invoke(authConfig, { method: "GET" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(response.payload, {
    url: process.env.SUPABASE_URL,
    anonKey: process.env.SUPABASE_PUBLISHABLE_KEY,
    authRedirectOrigins: ["https://nschessn.vercel.app", "https://preview.nschessn.invalid"],
    backendCapabilities: ["username-availability", "social", "daily-puzzle", "lessons", "progression"]
  });
  assert.equal(response.payload.backendCapabilities.includes("unknown-capability"), false, "unknown public capability values must fail closed");
  assert.equal(JSON.stringify(response.payload).includes(process.env.SUPABASE_SECRET_KEY), false, "auth config must never return the preferred server credential");
  assert.equal(JSON.stringify(response.payload).includes(process.env.SUPABASE_SERVICE_ROLE_KEY), false, "auth config must never return the legacy server credential");

  response = await invoke(health, { method: "GET" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(response.payload, { ok: true, service: "supabase", tables: [healthProbeRelation()] });
  assert(calls.some((call) => /\/rest\/v1\/(?:profiles\?select=id&limit=1|leaderboard_entries\?select=public_id&limit=1)$/.test(call.url)));
  healthProbeStatus = 403;
  response = await invoke(health, { method: "GET" });
  assert.equal(response.statusCode, 403, "a denied health probe must not report Supabase as healthy");
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.payload.ok, false);
  assert.equal(JSON.stringify(response.payload).includes(process.env.SUPABASE_SECRET_KEY), false);
  healthProbeStatus = 200;

  response = await invoke(leaderboard, { method: "GET", query: { limit: "3" } });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["cache-control"], /^public, max-age=5/);
  assert.equal(response.payload.entries.length, 1);
  assert.equal(response.payload.entries[0].username, "SafePlayer");
  response = await invoke(leaderboard, { method: "POST" });
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.allow, "GET");

  const beforeUnauthenticatedDelete = calls.length;
  response = await invoke(accountDelete, { method: "POST", headers: {} });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, beforeUnauthenticatedDelete, "account deletion must reject before any remote operation without a bearer token");

  response = await invoke(accountDelete, { method: "GET", headers: {} });
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.allow, "POST");

  response = await invoke(accountDelete, { method: "POST", headers: { authorization: "Bearer contract-user-token" } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload, { deleted: true });
  const deleteRequests = calls.filter((call) => call.method === "DELETE");
  assert.equal(deleteRequests.length, 2, "authenticated account deletion must remove its leaderboard projection and auth account");
  const expectedServerKey = require("../api/_supabase").getSupabaseServiceRoleKey();
  assert(deleteRequests.every((call) => call.headers.apikey === expectedServerKey), "privileged credential must stay server-to-server");
  assert.equal([process.env.SUPABASE_SECRET_KEY, process.env.SUPABASE_SERVICE_ROLE_KEY].includes(expectedServerKey), true);
  assert.equal(JSON.stringify(response.payload).includes(process.env.SUPABASE_SECRET_KEY), false);
  assert.equal(JSON.stringify(response.payload).includes(process.env.SUPABASE_SERVICE_ROLE_KEY), false);

  console.log("api-release-regression: auth-config, health, leaderboard, and account-delete handler contracts passed with network stubbed");
}

function healthProbeRelation() {
  const request = calls.findLast((call) => /\/rest\/v1\/(?:profiles\?select=id&limit=1|leaderboard_entries\?select=public_id&limit=1)$/.test(call.url));
  assert(request, "health must perform a recognized Supabase availability probe");
  return request.url.includes("/profiles?") ? "profiles" : "leaderboard_entries";
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
