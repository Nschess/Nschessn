/*
 * Phase 9 community-trust acceptance.
 *
 * Runs entirely against a loopback copy of the static application. External
 * routes are blocked so guest and unavailable-backend states cannot be
 * mistaken for live community activity.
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
const sourceRoot = path.resolve(process.env.NSCHESS_TEST_ROOT || root);
const port = Number(process.env.PHASE9_PORT || 4309);
const baseUrl = `http://127.0.0.1:${port}`;
const label = String(process.env.PHASE9_CAPTURE_LABEL || "after").replace(/[^a-z0-9_-]/gi, "-");
const expectImproved = process.env.PHASE9_EXPECT_IMPROVED !== "0";
const output = path.join(root, "e2e-artifacts", "screenshots", "phase9");
const pageErrors = [];

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) return reject(new Error(`Phase 9 server exited before readiness (code=${server.exitCode}).`));
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => Date.now() - started > 15000
      ? reject(new Error("Phase 9 server did not become ready."))
      : setTimeout(check, 50);
    check();
  });
}

function assertStaticContracts() {
  const app = fs.readFileSync(path.join(sourceRoot, "assets", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(sourceRoot, "index.html"), "utf8");
  if (!expectImproved) {
    assert.doesNotMatch(html, /id="profileDataStatus"/, "baseline unexpectedly discloses profile data scope");
    return;
  }
  assert.match(html, /id="profileDataStatus"/, "Profiles must disclose whether their metrics are account-backed.");
  assert.match(app, /Guest mode — sign in before NsChess shows ratings, records, or achievements as account data\./, "Guest profiles must not present placeholder statistics as account data.");
  assert.match(app, /Shared rankings are unavailable\. This device's private data is not a community leaderboard\./, "Local rankings must not be presented as community standings.");
  assert.match(app, /const communityConnected = Boolean\(isApplicationAuthenticated\(\) && provider\);/, "Friends presence must require both a signed-in account and a community provider.");
  assert.match(app, /get_public_player_profile_by_key/, "Public profiles must keep using the sanitized key RPC.");
  assert.doesNotMatch(app, /profiles\?username=eq\./, "Community UI must not reintroduce raw profile lookup.");
}

async function installAuthenticatedProvider(context) {
  await context.addInitScript(() => {
    const account = {
      authUserId: "phase9-community-account",
      publicId: "phase9-community-account",
      username: "Community Tester",
      email: "community@example.test",
      profileData: { rating: 1212, xp: 0, wins: 0, losses: 0, draws: 0 }
    };
    window.CheckmateQuestAuthProvider = {
      getSession: async () => ({ ...account, profileData: { ...account.profileData } }),
      getCachedAccount: () => ({ ...account, profileData: { ...account.profileData } }),
      onAuthStateChange: async () => () => {},
      getPlayerProgression: async () => ({ xp: 0, puzzleAttempts: 0, puzzleCorrect: 0, puzzleFailed: 0, puzzleAccuracy: null, streak: 0, dailyPuzzleCompleted: false, dailyGoals: { puzzles: 0, puzzleTarget: 3 }, completedLessons: [] }),
      createFriendChallenge: async () => ({}),
      getFriendDirectory: async () => [],
      listFriendChallenges: async () => [],
      subscribeFriendChallenges: async () => () => {},
      touchFriendPresence: async () => true,
      getLeaderboard: async () => [],
      subscribeLeaderboard: () => () => {}
    };
  });
}

async function newPage(browser, viewport, hasTouch, { authenticated = false } = {}) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  if (authenticated) await installAuthenticatedProvider(context);
  await context.addInitScript(() => {
    try { localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true })); } catch {}
  });
  await context.route("https://**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.href === "https://cdn.jsdelivr.net/npm/lucide@0.468.0/dist/umd/lucide.min.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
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
  await page.waitForTimeout(160);
}

async function capturePage(page, name) {
  await page.evaluate(() => document.querySelector(".site-panel:not([hidden]), section:not([hidden])")?.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: path.join(output, `${label}-${name}.png`), fullPage: false });
}

async function captureViewport(browser, name, viewport, hasTouch) {
  const { context, page } = await newPage(browser, viewport, hasTouch);
  try {
    await open(page, "#login", "#login");
    const profile = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      gameRating: document.querySelector('[data-profile-field="gameRating"]')?.textContent?.trim() || "",
      puzzleRating: document.querySelector('[data-profile-field="puzzleRating"]')?.textContent?.trim() || "",
      disclosure: document.getElementById("profileDataStatus")?.textContent?.trim() || ""
    }));
    assert(profile.width <= profile.viewport + 2, `${name}: profile view must not overflow.`);
    if (expectImproved) {
      assert.equal(profile.gameRating, "—", `${name}: guest profile must not show a placeholder game Elo.`);
      assert.equal(profile.puzzleRating, "—", `${name}: guest profile must not show a placeholder puzzle rating.`);
      assert.match(profile.disclosure, /Guest mode/i, `${name}: guest profile data scope is not clear.`);
    }
    await capturePage(page, `${name}-profile`);

    await open(page, "#friends", "#friendsHubStatus");
    const friends = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      live: document.getElementById("friendsHubLiveStatus")?.textContent?.trim() || "",
      state: document.getElementById("friendsHubLiveStatus")?.dataset.state || "",
      status: document.getElementById("friendsHubStatus")?.textContent?.trim() || "",
      empty: document.getElementById("friendsHubList")?.textContent?.trim() || "",
      challengeHref: document.getElementById("friendsHubChallengeLink")?.getAttribute("href") || "",
      challengeLabel: document.getElementById("friendsHubChallengeLink")?.textContent?.trim() || ""
    }));
    assert(friends.width <= friends.viewport + 2, `${name}: Friends view must not overflow.`);
    if (expectImproved) {
      assert.match(friends.live, /Sign in required/i, `${name}: Friends header implied live community data while signed out.`);
      assert.equal(friends.state, "unavailable", `${name}: Friends header must expose unavailable state.`);
      assert.match(friends.status, /Sign in/i, `${name}: Friends status must gate account functionality.`);
      assert.match(friends.empty, /Connect to find players/i, `${name}: Friends empty state must not fabricate users.`);
      assert.equal(friends.challengeHref, "#login", `${name}: signed-out visitors must not enter an unusable private challenge flow.`);
      assert.match(friends.challengeLabel, /Sign in to challenge/i, `${name}: challenge entry must disclose its account requirement.`);
    }
    await capturePage(page, `${name}-friends`);

    await open(page, "#leaderboards", "#leaderboardStatus");
    const leaderboard = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      source: document.querySelector("[data-leaderboard-source]")?.textContent?.trim() || "",
      status: document.getElementById("leaderboardStatus")?.textContent?.trim() || "",
      rows: document.querySelectorAll(".leaderboard-row").length,
      empty: document.getElementById("aiLeaderboardList")?.textContent?.trim() || ""
    }));
    assert(leaderboard.width <= leaderboard.viewport + 2, `${name}: leaderboard view must not overflow.`);
    if (expectImproved) {
      assert.match(leaderboard.source, /On this device/i, `${name}: unavailable shared standings must be labelled device-only.`);
      assert.match(leaderboard.status, /not a community leaderboard/i, `${name}: unavailable shared standings need an explicit safety explanation.`);
      assert.equal(leaderboard.rows, 0, `${name}: guest mode must not invent leaderboard rows.`);
      assert.match(leaderboard.empty, /local rankings are empty/i, `${name}: leaderboard empty state is not clear.`);
    }
    await capturePage(page, `${name}-leaderboards`);

    await open(page, "#play?mode=tournament", "#tournamentSyncStatus");
    const tournaments = await page.evaluate(() => ({
      sync: document.getElementById("tournamentSyncStatus")?.textContent?.trim() || "",
      live: document.getElementById("tournamentLiveList")?.textContent?.trim() || "",
      joinButtons: [...document.querySelectorAll("#tournamentLobby button")].filter((button) => /join tournament|^join$/i.test(button.textContent || "")).length
    }));
    if (expectImproved) {
      assert.match(tournaments.sync, /Sign in/i, `${name}: tournament sync must be gated while signed out.`);
      assert.match(tournaments.live, /Sign in to browse, host, and join/i, `${name}: tournament discovery must not show fake events.`);
      assert.equal(tournaments.joinButtons, 0, `${name}: guest mode must not expose a live tournament join action.`);
    }
    return { name, profile, friends, leaderboard, tournaments };
  } finally {
    await context.close();
  }
}

async function captureAuthenticatedViewport(browser, name, viewport, hasTouch) {
  const { context, page } = await newPage(browser, viewport, hasTouch, { authenticated: true });
  try {
    await open(page, "#login", "#login");
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 15000 });
    const profile = await page.evaluate(() => ({
      gameRating: document.querySelector('[data-profile-field="gameRating"]')?.textContent?.trim() || "",
      disclosure: document.getElementById("profileDataStatus")?.textContent?.trim() || "",
      challengeDisabled: Boolean(document.querySelector("[data-profile-challenge]")?.disabled)
    }));
    assert.match(profile.gameRating, /Elo$/, `${name}: authenticated account rating did not render.`);
    assert.match(profile.disclosure, /Account profile/i, `${name}: authenticated profile scope is not clear.`);
    assert.equal(profile.challengeDisabled, false, `${name}: authenticated profile challenge must remain available.`);
    await capturePage(page, `${name}-profile`);

    await open(page, "#friends", "#friendsHubStatus");
    await page.waitForFunction(() => document.getElementById("friendsHubLiveStatus")?.dataset.state === "live", null, { timeout: 15000 });
    const friends = await page.evaluate(() => ({
      live: document.getElementById("friendsHubLiveStatus")?.textContent?.trim() || "",
      status: document.getElementById("friendsHubStatus")?.textContent?.trim() || "",
      challengeHref: document.getElementById("friendsHubChallengeLink")?.getAttribute("href") || ""
    }));
    assert.match(friends.live, /^Live$/, `${name}: authenticated Friends state was not enabled.`);
    assert.match(friends.status, /updates arrive live/i, `${name}: authenticated Friends status was not updated.`);
    assert.equal(friends.challengeHref, "#play?mode=friend", `${name}: authenticated challenge entry must retain the private challenge route.`);
    return { name, profile, friends };
  } finally {
    await context.close();
  }
}

async function main() {
  assertStaticContracts();
  fs.mkdirSync(output, { recursive: true });
  const server = spawn(process.execPath, [path.join(sourceRoot, "scripts", "e2e-server.cjs")], {
    cwd: sourceRoot,
    env: { ...process.env, E2E_PORT: String(port) },
    stdio: ["ignore", "ignore", "ignore"]
  });
  let browser = null;
  try {
    await waitForServer(server);
    browser = await launchChromium(chromium, { headless: true });
    const results = [
      await captureViewport(browser, "desktop", { width: 1366, height: 900 }, false),
      await captureViewport(browser, "mobile", { width: 390, height: 844 }, true)
    ];
    const authenticatedResults = [
      await captureAuthenticatedViewport(browser, "desktop-authenticated", { width: 1366, height: 900 }, false),
      await captureAuthenticatedViewport(browser, "mobile-authenticated", { width: 390, height: 844 }, true)
    ];
    assert.equal(pageErrors.length, 0, `browser errors: ${pageErrors.join(" | ")}`);
    fs.writeFileSync(path.join(output, `${label}-metrics.json`), `${JSON.stringify({ results, authenticatedResults }, null, 2)}\n`);
    console.log(`PASS Phase 9 community trust ${JSON.stringify({ results, authenticatedResults })}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
