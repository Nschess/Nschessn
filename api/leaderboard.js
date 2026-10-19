const { supabaseRequest } = require("./_supabase");
const namePattern = /^[A-Za-z0-9_-]{3,20}$/;
const idPattern = /^[A-Za-z0-9_-]{8,80}$/;

const readCache = new Map();
const readCacheTtlMs = 5000;
const readCacheMaxEntries = 100;
const cursorTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function send(response, status, payload, cacheControl = "no-store") {
  response.status(status).setHeader("Cache-Control", cacheControl).json(payload);
}

function number(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, Number(value) || 0));
}

function normalizeEntry(input = {}) {
  const publicId = String(input.publicId || "").trim();
  const username = String(input.username || "").trim();
  if (!idPattern.test(publicId) || !namePattern.test(username)) return null;
  if (/(bot|npc|test|dummy|campaign|rival|guest)/i.test(username)) return null;
  const statistics = input.statistics && typeof input.statistics === "object" ? input.statistics : {};
  return {
    publicId,
    username,
    countryFlag: String(input.countryFlag || "").slice(0, 8),
    title: String(input.title || "").slice(0, 48),
    puzzleRating: number(input.puzzleRating, 400, 3000),
    gameRating: number(input.gameRating, 400, 3000),
    achievements: Array.isArray(input.achievements) ? input.achievements.slice(0, 12).map((item) => String(item).slice(0, 48)) : [],
    statistics: {
      gamesPlayed: number(statistics.gamesPlayed, 0, 1000000),
      wins: number(statistics.wins, 0, 1000000),
      puzzlesSolved: number(statistics.puzzlesSolved, 0, 1000000),
      puzzleAccuracy: number(statistics.puzzleAccuracy, 0, 100),
      lessonsCompleted: number(statistics.lessonsCompleted, 0, 1000000),
      cleanGames: number(statistics.cleanGames, 0, 1000000),
      bossClears: number(statistics.bossClears, 0, 1000000)
    },
    updatedAt: String(input.updatedAt || new Date().toISOString())
  };
}

function getQueryValue(request, key) {
  const direct = request?.query?.[key];
  if (direct !== undefined) return Array.isArray(direct) ? direct[0] : direct;
  try { return new URL(request?.url || "", "https://checkmate.local").searchParams.get(key); } catch { return null; }
}

function getPageLimit(value) {
  return Math.max(1, Math.min(100, Number.parseInt(value, 10) || 50));
}

function decodeCursor(value) {
  if (!value || typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    const updatedAt = String(parsed?.updatedAt || "");
    if (!cursorTimestampPattern.test(updatedAt) || !Number.isFinite(Date.parse(updatedAt)) || !idPattern.test(parsed?.publicId || "")) return null;
    return parsed;
  } catch {
    return null;
  }
}

function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ updatedAt: row.updated_at, publicId: row.public_id })).toString("base64url");
}

async function readEntries({ limit, cursor } = {}) {
  const pageLimit = getPageLimit(limit);
  const decodedCursor = decodeCursor(cursor);
  const cacheKey = `${pageLimit}:${decodedCursor ? cursor : ""}`;
  const now = Date.now();
  for (const [key, entry] of readCache) {
    if (now - entry.createdAt >= readCacheTtlMs) readCache.delete(key);
  }
  const cached = readCache.get(cacheKey);
  if (cached) return cached.payload;

  const filters = [
    "select=public_id,username,country_flag,title,puzzle_rating,game_rating,achievements,statistics,updated_at",
    "order=updated_at.desc,public_id.asc",
    `limit=${pageLimit + 1}`
  ];
  if (decodedCursor) {
    const after = `(updated_at.lt.${decodedCursor.updatedAt},and(updated_at.eq.${decodedCursor.updatedAt},public_id.gt.${decodedCursor.publicId}))`;
    filters.push(`or=${encodeURIComponent(after)}`);
  }
  const rows = await supabaseRequest(`leaderboard_entries?${filters.join("&")}`);
  const source = Array.isArray(rows) ? rows : [];
  const page = source.slice(0, pageLimit);
  const entries = page
    .map((row) => normalizeEntry({
      publicId: row.public_id,
      username: row.username,
      countryFlag: row.country_flag,
      title: row.title,
      puzzleRating: row.puzzle_rating,
      gameRating: row.game_rating,
      achievements: row.achievements,
      statistics: row.statistics,
      updatedAt: row.updated_at
    }))
    .filter(Boolean)
    .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)) || left.publicId.localeCompare(right.publicId));
  const payload = {
    entries,
    nextCursor: source.length > pageLimit && page.length ? encodeCursor(page[page.length - 1]) : null
  };
  if (readCache.size >= readCacheMaxEntries) readCache.delete(readCache.keys().next().value);
  readCache.set(cacheKey, { createdAt: now, payload });
  return payload;
}

module.exports = async (request, response) => {
  try {
    if (request.method === "GET") {
      const payload = await readEntries({ limit: getQueryValue(request, "limit"), cursor: getQueryValue(request, "cursor") });
      return send(response, 200, payload, "public, max-age=5, s-maxage=5, stale-while-revalidate=25");
    }
    response.setHeader("Allow", "GET");
    return send(response, 405, { error: "Method not allowed." });
  } catch (error) {
    const status = error?.code === "SUPABASE_NOT_CONFIGURED" ? 503 : (error?.status || 500);
    return send(response, status, { error: error?.message || "Leaderboard storage failed.", code: error?.code || "LEADERBOARD_STORAGE_ERROR" });
  }
};
