/*
 * Local-only visual acceptance for Player Level and NsChess League badges.
 * The synthetic profile exists only in an isolated, in-memory browser context;
 * it never contacts Supabase or a hosted application.
 */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.PLAYER_PROGRESSION_PORT || 4331);
const baseUrl = `http://127.0.0.1:${port}`;
const output = path.join(root, "e2e-artifacts", "screenshots", "player-progression-ranks");
const pageErrors = [];

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const probe = () => {
      if (!server.pid || server.exitCode !== null) return reject(new Error("Player progression loopback server stopped before readiness."));
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) return resolve();
        retry();
      });
      request.once("error", retry);
    };
    const retry = () => Date.now() - startedAt > 15000
      ? reject(new Error("Player progression loopback server was not ready within 15 seconds."))
      : setTimeout(probe, 60);
    probe();
  });
}

async function prepareContext(browser, { viewport, hasTouch }) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  await context.addInitScript(() => {
    const account = {
      authUserId: "league-player-001",
      publicId: "league-player-001",
      username: "LeaguePlayer",
      email: "league-player@example.test",
      profileData: {
        public_id: "league-player-001",
        username: "LeaguePlayer",
        rating: 1650,
        xp: 1100,
        coins: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        title: ""
      }
    };
    const workspaceState = {
      completedGames: [{ id: "progression-review", result: "win", opponentName: "ArenaRook", opponentRating: 2500, mode: "Rated", moves: 42, completedAt: "2026-10-19T00:00:00Z", side: "White", termination: "Checkmate" }],
      gameStats: { wins: 7, draws: 0, played: 12 }
    };
    window.CheckmateQuestAuthProvider = {
      getSession: async () => ({ ...account, profileData: { ...account.profileData } }),
      getCachedAccount: () => ({ ...account, profileData: { ...account.profileData } }),
      onAuthStateChange: async () => () => {},
      getPlayerProgression: async () => ({ xp: 1100, puzzleAttempts: 0, puzzleCorrect: 0, puzzleFailed: 0, puzzleAccuracy: null, streak: 0, dailyPuzzleCompleted: false, dailyGoals: { puzzles: 0, puzzleTarget: 3 }, completedLessons: [] }),
      getLeaderboard: async () => ({ entries: [
        { publicId: "league-player-001", username: "LeaguePlayer", gameRating: 1650, puzzleRating: 800, statistics: { gamesPlayed: 12, wins: 7 }, updatedAt: "2026-10-19T00:00:00Z" },
        { publicId: "league-player-002", username: "ArenaRook", gameRating: 2500, puzzleRating: 1200, statistics: { gamesPlayed: 22, wins: 15 }, updatedAt: "2026-10-19T00:00:01Z" }
      ] }),
      subscribeLeaderboard: async () => () => {}
    };
    try {
      localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
      localStorage.setItem("checkmateQuest.accountWorkspaces.v1", JSON.stringify({
        version: 1,
        accounts: {
          "league-player-001": { updatedAt: "2026-10-19T00:00:00Z", values: { "checkmateQuest.puzzles.v1": JSON.stringify(workspaceState) } }
        }
      }));
    } catch {}
  });
  await context.route("https://**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.href === "https://cdn.jsdelivr.net/npm/lucide@0.468.0/dist/umd/lucide.min.js") {
      return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
    }
    if (url.hostname === "fonts.googleapis.com") return route.fulfill({ status: 200, contentType: "text/css", body: "" });
    if (url.hostname === "fonts.gstatic.com") return route.fulfill({ status: 200, contentType: "font/woff2", body: Buffer.alloc(0) });
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  return { context, page };
}

async function prepareGuestContext(browser, { viewport, hasTouch }) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  await context.addInitScript(() => {
    try { localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true })); } catch {}
  });
  await context.route("https://**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.href === "https://cdn.jsdelivr.net/npm/lucide@0.468.0/dist/umd/lucide.min.js") {
      return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
    }
    if (url.hostname === "fonts.googleapis.com") return route.fulfill({ status: 200, contentType: "text/css", body: "" });
    if (url.hostname === "fonts.gstatic.com") return route.fulfill({ status: 200, contentType: "font/woff2", body: Buffer.alloc(0) });
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  return { context, page };
}

async function open(page, hash, selector) {
  await page.goto(`${baseUrl}/${hash}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(selector, { state: "attached", timeout: 15000 });
  await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 15000 });
  await page.waitForTimeout(160);
}

async function capture(page, name, selector) {
  await page.locator(selector).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: false });
}

async function verifyViewport(browser, name, viewport, hasTouch) {
  const { context, page } = await prepareContext(browser, { viewport, hasTouch });
  try {
    await open(page, "#login", ".profile-progression-identity");
    const performanceSummary = page.locator("details.profile-performance > summary");
    if (await performanceSummary.getAttribute("aria-expanded") !== "true") await performanceSummary.click();
    await page.locator(".profile-progression-identity").waitFor({ state: "visible", timeout: 15000 });
    const profile = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      width: document.documentElement.scrollWidth,
      headerBadges: document.querySelectorAll(".player-flex-progression .progression-badge").length,
      profileBadges: document.querySelectorAll(".profile-progression-identity .progression-badge").length,
      playerLevel: document.querySelector(".profile-progression-identity [data-player-level]")?.dataset.playerLevel || "",
      league: document.querySelector(".profile-progression-identity [data-league]")?.dataset.league || "",
      division: document.querySelector(".profile-progression-identity [data-league]")?.dataset.leagueDivision || "",
      rating: document.querySelector('[data-profile-field="gameRating"]')?.textContent?.trim() || "",
      headerLevelNumber: document.querySelector(".player-flex-progression .progression-level-number")?.textContent?.trim() || "",
      levelPrestige: document.querySelector(".profile-progression-identity [data-player-level]")?.dataset.levelPrestige || ""
    }));
    assert(profile.width <= profile.viewport + 2, `${name}: profile must not overflow its viewport`);
    assert.equal(profile.headerBadges, 2, `${name}: authenticated header must have Player Level and League badges`);
    assert.equal(profile.profileBadges, 2, `${name}: profile must have Player Level and League badges`);
    assert.equal(profile.playerLevel, "50", `${name}: 1100 verified XP must render Level 50`);
    assert.equal(profile.league, "diamond", `${name}: 1650 verified Elo must render Diamond League`);
    assert.equal(profile.division, "III", `${name}: 1650 verified Elo must render Diamond III`);
    assert.match(profile.rating, /^1,650 Elo$/, `${name}: numerical rating must remain visible`);
    assert.equal(profile.headerLevelNumber, "50", `${name}: compact header must keep the Player Level number readable`);
    assert.equal(profile.levelPrestige, "master", `${name}: Level 50 must use the Master prestige variation`);
    await capture(page, `${name}-profile`, ".profile-progression-identity");

    await open(page, "#leaderboards", "#aiLeaderboardList");
    await page.waitForFunction(() => document.querySelectorAll("#aiLeaderboardList .progression-badge--leaderboard").length >= 2, null, { timeout: 15000 });
    const leaderboard = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      width: document.documentElement.scrollWidth,
      gameLeagueBadges: document.querySelectorAll("#aiLeaderboardList .progression-badge--leaderboard").length,
      puzzleLeagueBadges: document.querySelectorAll("#puzzleLeaderboardList .progression-badge--leaderboard").length,
      legend: [...document.querySelectorAll("#aiLeaderboardList [data-league]")].some((element) => element.dataset.league === "legend")
    }));
    assert(leaderboard.width <= leaderboard.viewport + 2, `${name}: leaderboards must not overflow their viewport`);
    assert.equal(leaderboard.gameLeagueBadges, 2, `${name}: verified game standings need League badges`);
    assert.equal(leaderboard.puzzleLeagueBadges, 0, `${name}: puzzle rating must never create a competitive League badge`);
    assert.equal(leaderboard.legend, true, `${name}: Legend crest must render from a verified 2500 Elo entry`);
    await capture(page, `${name}-leaderboards`, "#leaderboards");
    await open(page, "#login", ".profile-match-history");
    await page.locator("details.profile-enhancements > summary").click();
    await page.waitForFunction(() => document.querySelector(".profile-match-current-league")?.textContent?.includes("Your current League"), null, { timeout: 15000 });
    const match = await page.evaluate(() => ({
      currentLabel: document.querySelector(".profile-match-current-league")?.textContent?.trim() || "",
      currentTitle: document.querySelector(".profile-match-current-league")?.getAttribute("title") || ""
    }));
    assert.match(match.currentLabel, /Your current League · Diamond III/, `${name}: match history must label its League as the player's current rank`);
    assert.match(match.currentTitle, /not a historical rank/i, `${name}: match history must not imply a historical League`);
    return { name, profile, leaderboard, match };
  } finally {
    await context.close();
  }
}

async function verifyGuestUnavailable(browser) {
  const { context, page } = await prepareGuestContext(browser, { viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.goto(`${baseUrl}/#login`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.documentElement.dataset.authState === "guest", null, { timeout: 15000 });
    const guest = await page.evaluate(() => ({
      headerBadges: document.querySelectorAll(".player-flex-progression .progression-badge").length,
      profileBadges: document.querySelectorAll(".profile-progression-identity .progression-badge").length,
      profileVisible: !document.querySelector(".profile-progression-identity")?.hidden,
      rating: document.querySelector('[data-profile-field="gameRating"]')?.textContent?.trim() || ""
    }));
    assert.equal(guest.headerBadges, 0, "guest mode must not invent Player Level or League badges in the header");
    assert.equal(guest.profileBadges, 0, "guest mode must not invent Player Level or League badges in Profile");
    assert.equal(guest.profileVisible, false, "guest Profile progression mount must remain hidden when data is unavailable");
    assert.equal(guest.rating, "—", "guest mode must not present a placeholder Elo as an account rating");
    return guest;
  } finally {
    await context.close();
  }
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: { ...process.env, E2E_PORT: String(port) },
    stdio: ["ignore", "ignore", "ignore"]
  });
  let browser = null;
  try {
    await waitForServer(server);
    browser = await launchChromium(chromium, { headless: true });
    const results = [
      await verifyViewport(browser, "desktop-1440x900", { width: 1440, height: 900 }, false),
      await verifyViewport(browser, "mobile-390x844", { width: 390, height: 844 }, true)
    ];
    const guest = await verifyGuestUnavailable(browser);
    assert.deepEqual(pageErrors, [], `browser errors: ${pageErrors.join(" | ")}`);
    fs.writeFileSync(path.join(output, "metrics.json"), `${JSON.stringify({ authenticated: results, guest }, null, 2)}\n`);
    console.log(`PASS player progression browser acceptance ${JSON.stringify({ authenticated: results, guest })}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
