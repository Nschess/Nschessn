#!/usr/bin/env node
/*
 * Training Hub browser acceptance. The default run is a deterministic
 * presentation-boundary check: it injects an in-memory AuthProvider before
 * the application loads and never talks to Supabase or mutates progression.
 *
 * --live is intentionally separate. It uses the reviewed local E2E frontend,
 * disposable A/B accounts, and read-only profile/progression hydration to
 * prove that the real authenticated UI does not retain account A's Hub state.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { loadPublicEnvironment, requiredConfiguration, EnvironmentBlockedError } = require("./test-environment.cjs");
const { assertApprovedE2EProject } = require("./e2e-config.cjs");
const { startE2EServer } = require("./e2e-local-server.cjs");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.E2E_PORT || 4188);
const baseUrl = `http://127.0.0.1:${port}`;
const live = process.argv.includes("--live");
const liveOnly = process.argv.includes("--live-only");
const screenshots = process.env.E2E_SCREENSHOTS === "1";
const scopeFlag = process.argv.find((value) => value.startsWith("--scope="));
const scope = scopeFlag ? scopeFlag.slice("--scope=".length) : "all";
const scenarioFlag = process.argv.find((value) => value.startsWith("--scenario="));
const scenarioFilter = scenarioFlag ? scenarioFlag.slice("--scenario=".length).toLowerCase() : "";
const pageErrors = [];
if (!["all", "layout", "recommendations", "lifecycle"].includes(scope)) throw new Error("--scope must be layout, recommendations, lifecycle, or all.");

function loadSupportedLessonIds() {
  const source = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
  const core = source.match(/const beginnerTutorialLessons = \[([\s\S]*?)\r?\n\s*\];\r?\n\s*function expandCoreBeginnerTutorialMoves/);
  const pack = source.match(/function buildBeginnerTutorialPack\(\) \{[\s\S]*?const seed = \[([\s\S]*?)\r?\n\s*\];\r?\n\s*return seed\.map/);
  assert(core && pack, "could not load production supported lesson catalog");
  const coreIds = [...core[1].matchAll(/\{ id: "([^"]+)"/g)].map((match) => match[1]);
  const packIds = [...pack[1].matchAll(/^\s*\["([^"]+)"/gm)].map((match) => `beginner-quest-${match[1]}`);
  const ids = [...coreIds, ...packIds];
  assert.equal(ids.length, 68, "expected the 68 supported lesson identities");
  return ids;
}
const supportedLessonIds = loadSupportedLessonIds();

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function report(name, detail = "") { console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`); }

function account(id, rating) {
  return {
    authUserId: id,
    publicId: `public-${id}`,
    username: `training_${id}`,
    email: `${id}@example.test`,
    profileData: { rating, xp: 0, wins: 0, losses: 0, draws: 0 }
  };
}

function progression(overrides = {}) {
  return {
    xp: 42,
    puzzleAttempts: 10,
    puzzleCorrect: 8,
    puzzleFailed: 2,
    puzzleAccuracy: 80,
    streak: 4,
    dailyPuzzleCompleted: false,
    dailyGoals: { puzzles: 0, puzzleTarget: 3 },
    weekly: { xp: 20 },
    completedLessons: [],
    ...overrides
  };
}

function fixtureScript(initial) {
  return `(() => {
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const state = { account: ${JSON.stringify(initial.account)}, progression: ${JSON.stringify(initial.progression)}, loading: ${Boolean(initial.loading)}, listener: null, resolve: null };
    const unavailableDaily = { assignmentId: "fixture-assignment", fen: "8/8/8/8/8/8/8/K6k w - - 0 1", revision: 1, completed: false, state: "active", attempts: 0, failedAttempts: 0, difficulty: "Beginner", rewardXp: 10 };
    const waitForReady = () => state.loading ? new Promise((resolve) => { state.resolve = resolve; }) : Promise.resolve(clone(state.account));
    const provider = {
      getSession: async () => waitForReady(),
      getCachedAccount: () => state.loading ? null : clone(state.account),
      onAuthStateChange: async (callback) => { state.listener = callback; return () => { if (state.listener === callback) state.listener = null; }; },
      getPlayerProgression: async () => clone(state.progression),
      getDailyPuzzle: async () => clone(unavailableDaily),
      submitDailyPuzzleMove: async () => clone(unavailableDaily)
    };
    window.CheckmateQuestAuthProvider = provider;
    window.__trainingHubBrowserFixture = {
      resolveLoading() { state.loading = false; state.resolve?.(clone(state.account)); },
      switchAccount(next) { state.account = clone(next.account); state.progression = clone(next.progression); state.loading = false; state.listener?.(clone(state.account), { status: "authenticated" }); },
      current() { return { account: clone(state.account), progression: clone(state.progression), loading: state.loading }; }
    };
  })();`;
}

async function waitForHub(page, expectedText) {
  // The Login route initializes authentication immediately; Home deliberately
  // defers it in the background for a faster anonymous first paint.
  await page.goto(`${baseUrl}/#top`, { waitUntil: "domcontentloaded" });
  const onboarding = page.locator("#firstVisitSetup");
  if (await onboarding.isVisible().catch(() => false)) {
    await page.locator("#firstVisitSetupSkip").click();
    await onboarding.waitFor({ state: "hidden", timeout: 5000 });
  }
  // Navigate directly to the auth route.  A first-visit overlay can be
  // created asynchronously after the Home shell paints and would otherwise
  // intercept the synthetic profile-chip click.
  await page.goto(`${baseUrl}/#login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(100);
  if (await onboarding.isVisible().catch(() => false)) {
    await page.locator("#firstVisitSetupSkip").click();
    await onboarding.waitFor({ state: "hidden", timeout: 5000 });
  }
  await page.goto(`${baseUrl}/#top`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(250);
  const initialState = await page.evaluate(() => ({
    auth: document.documentElement.dataset.authState || "",
    daily: document.querySelector("#homeTrainingDaily")?.textContent?.trim() || "",
    fixture: Boolean(window.__trainingHubBrowserFixture),
    provider: Boolean(window.CheckmateQuestAuthProvider),
    readyState: document.readyState,
    appLoaded: Boolean(window.__checkmateQuestPerformanceBound)
  }));
  console.log(`INFO hub bootstrap ${JSON.stringify(initialState)}`);
  await page.waitForFunction((expected) => {
    const text = document.querySelector("#homeTrainingDaily")?.textContent || "";
    return expected ? text.includes(expected) : document.documentElement.dataset.authState === "authenticated";
  }, expectedText, { timeout: 15000 });
}

async function assertLayout(page, viewport, label) {
  const geometry = await page.evaluate(() => {
    const card = document.getElementById("homeSessionCard");
    const metrics = [...document.querySelectorAll("#homeTrainingHubMetrics > .training-hub-metric")];
    const rect = card?.getBoundingClientRect();
    const details = metrics.map((metric) => {
      const metricRect = metric.getBoundingClientRect();
      const style = getComputedStyle(metric);
      return {
        left: metricRect.left, right: metricRect.right, top: metricRect.top, bottom: metricRect.bottom,
        width: metricRect.width, height: metricRect.height,
        text: (metric.textContent || "").trim(),
        overflowX: style.overflowX
      };
    });
    return {
      viewport: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      card: rect && { left: rect.left, right: rect.right, width: rect.width, height: rect.height },
      metrics: details,
      grid: getComputedStyle(document.getElementById("homeTrainingHubMetrics")).gridTemplateColumns,
      action: document.getElementById("homeSessionAction")?.getBoundingClientRect().toJSON(),
      meta: document.getElementById("homeSessionMeta")?.textContent?.trim() || "",
      reason: document.getElementById("homeSessionWhy")?.textContent?.trim() || "",
      duplicateHubCount: document.querySelectorAll("#homeTrainingHubMetrics").length,
      recommendationSurfaceCount: document.querySelectorAll("#homeSessionCard.training-hub").length,
      obsoleteRecommendationCount: document.querySelectorAll(".home-next-move, #homeNextAction, #homeNextReason, #homeRecommendations").length
    };
  });
  assert.equal(geometry.duplicateHubCount, 1, `${label}: duplicate Training Hub found`);
  assert.equal(geometry.recommendationSurfaceCount, 1, `${label}: expected exactly one personalized recommendation surface`);
  assert.equal(geometry.obsoleteRecommendationCount, 0, `${label}: obsolete Your Next Move presentation remains`);
  assert(geometry.scrollWidth <= geometry.viewport + 2, `${label}: horizontal overflow ${JSON.stringify(geometry)}`);
  assert(geometry.card && geometry.card.left >= -1 && geometry.card.right <= geometry.viewport + 1, `${label}: Hub card exceeds viewport`);
  assert.equal(geometry.metrics.length, 4, `${label}: expected four Hub metrics`);
  for (const metric of geometry.metrics) {
    assert(metric.width > 0 && metric.height > 0, `${label}: hidden metric ${metric.text}`);
    assert(metric.left >= -1 && metric.right <= geometry.viewport + 1, `${label}: metric exceeds viewport ${metric.text}`);
  }
  assert(geometry.action && geometry.action.width >= 43 && geometry.action.height >= 43, `${label}: primary action is below 44px ${JSON.stringify(geometry.action)}`);
  assert.match(geometry.meta, /Focus:/, `${label}: canonical learning focus is not surfaced`);
  assert.match(geometry.reason, /Why now:/, `${label}: recommendation explanation is not surfaced`);
  if (viewport.width <= 560) {
    const tops = geometry.metrics.map((metric) => Math.round(metric.top));
    assert.equal(new Set(tops).size, 4, `${label}: Hub metrics are not a readable single column`);
  }
  report(`${label} layout`, `${geometry.grid}; ${geometry.metrics.length} readable metrics`);
}

async function maybeScreenshot(page, name) {
  if (!screenshots) return;
  const artifactDir = path.join(root, "e2e-artifacts");
  fs.mkdirSync(artifactDir, { recursive: true });
  await page.screenshot({ path: path.join(artifactDir, `training-hub-${name}.png`), fullPage: true });
}

async function newFixturePage(browser, viewport, state) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
  await context.addInitScript({ content: fixtureScript(state) });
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
  page.on("pageerror", (error) => pageErrors.push({ url: page.url(), message: error.message }));
  return { context, page };
}

async function assertActionRoute(page, expectedHash, name) {
  const onboarding = page.locator("#firstVisitSetup");
  if (await onboarding.isVisible().catch(() => false)) {
    await page.locator("#firstVisitSetupSkip").click();
    await onboarding.waitFor({ state: "hidden", timeout: 5000 });
  }
  await page.locator("#homeSessionAction").click();
  await page.waitForTimeout(250);
  const routeState = await page.evaluate(() => ({
    hash: location.hash,
    action: document.getElementById("homeSessionAction")?.dataset.homeAction || "",
    active: document.querySelector("main > .is-active-panel")?.id || ""
  }));
  assert.equal(routeState.hash, expectedHash, `${name}: action route mismatch ${JSON.stringify(routeState)}`);
  report(`${name} action routing`, expectedHash);
  await page.goto(`${baseUrl}/#top`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => location.hash === "#top", null, { timeout: 8000 });
  assert(await page.locator("#homeTrainingHubMetrics").isVisible(), `${name}: Home did not restore the Hub`);
  report(`${name} Home return`, "Hub remained available after route return");
}

async function runPresentationAcceptance(browser) {
  const standard = { account: account("fixture-a", 1460), progression: progression() };
  if (scope === "all" || scope === "layout") {
    for (const [name, viewport] of [["desktop", { width: 1366, height: 900 }], ["375", { width: 375, height: 812 }], ["320", { width: 320, height: 720 }]]) {
      const { context, page } = await newFixturePage(browser, viewport, standard);
      try {
        await waitForHub(page, "Daily 0/3");
        await assertLayout(page, viewport, name);
        await maybeScreenshot(page, name);
      } finally { await context.close(); }
    }

    // Loading is intentionally a separate page state so no previous canonical
    // account can be present in the DOM before the provider resolves.
    {
      const { context, page } = await newFixturePage(browser, { width: 1366, height: 900 }, { ...standard, loading: true });
      try {
        await page.goto(`${baseUrl}/#top`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => document.documentElement.dataset.authState !== "authenticated", null, { timeout: 8000 });
        assert.equal(await page.locator("#homeTrainingMomentum").textContent(), "Elo — · XP — · Accuracy —", "loading Hub leaked authenticated momentum");
        await page.evaluate(() => window.__trainingHubBrowserFixture.resolveLoading());
        await page.waitForFunction(() => document.querySelector("#homeTrainingDaily")?.textContent === "Daily 0/3", null, { timeout: 10000 });
        report("auth loading", "placeholder remained neutral until canonical fixture hydration");
      } finally { await context.close(); }
    }

    {
      const { context, page } = await newFixturePage(browser, { width: 1366, height: 900 }, { account: account("no-elo", null), progression: progression() });
      try {
        await waitForHub(page, "Daily 0/3");
        assert.match(await page.locator("#homeTrainingMomentum").textContent(), /^— Elo/, "missing authoritative Elo did not render —");
        report("missing authoritative Elo", "— rendered; no local rating was supplied");
      } finally { await context.close(); }
    }

    {
      const { context, page } = await newFixturePage(browser, { width: 1366, height: 900 }, {
        account: account("no-accuracy", 1460),
        progression: progression({ puzzleAttempts: 0, puzzleCorrect: 0, puzzleFailed: 0, puzzleAccuracy: null })
      });
      try {
        await waitForHub(page, "Daily 0/3");
        assert.equal(await page.locator("#homePuzzleAccuracy").textContent(), "—", "missing canonical accuracy was rendered as a percentage");
        assert.match(await page.locator("#homePuzzleAccuracy").getAttribute("title"), /Solve a puzzle to establish accuracy/i);
        report("unavailable canonical accuracy", "— rendered before a verified attempt; no fabricated precision");
      } finally { await context.close(); }
    }
  }

  const scenarioCases = [
    { name: "unfinished Daily", state: { account: account("daily", 1400), progression: progression() }, expectedAction: "Open Daily Puzzle", expectedHash: "#puzzles" },
    { name: "low accuracy", state: { account: account("accuracy", 1400), progression: progression({ dailyGoals: { puzzles: 3, puzzleTarget: 3 }, puzzleAttempts: 10, puzzleAccuracy: 69 }) }, expectedAction: "Train tactics", expectedHash: "#puzzles" },
    { name: "next lesson", state: { account: account("lesson", 1400), progression: progression({ dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: [] }) }, expectedAction: "Open lesson", expectedHash: "#tutorial" },
    { name: "weekly target", state: { account: account("weekly", 1400), progression: progression({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: supportedLessonIds, weekly: { xp: 119 } }) }, expectedAction: "Start a short session", expectedHash: "#puzzles" },
    { name: "neutral fallback", state: { account: account("fallback", 1400), progression: progression({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: ["first-move", "board-map", "piece-moves", "check-safety", "capture-basics", "opening-principles", "tactics-intro", "endgame-basics", "castling", "en-passant", "promotion", "forks", "pins", "skewers", "discovered-attacks", "deflection", "removal-of-defender", "back-rank", "passed-pawns", "king-and-pawn", "rook-endings", "queen-endings", "bishop-vs-knight", "opposite-bishops", "pawn-structure", "space", "prophylaxis", "calculation", "candidate-moves", "blunder-check", "beginner-quest-board-vision", "beginner-quest-piece-value", "beginner-quest-safe-captures", "beginner-quest-center-control", "beginner-quest-develop-first", "beginner-quest-king-safety", "beginner-quest-open-files", "beginner-quest-seventh-rank", "beginner-quest-outposts", "beginner-quest-pawn-chains", "beginner-quest-isolated-pawn", "beginner-quest-doubled-pawns", "beginner-quest-passed-pawn", "beginner-quest-rook-activity", "beginner-quest-bishop-pair", "beginner-quest-knight-outpost", "beginner-quest-good-bad-bishop", "beginner-quest-opposite-bishops", "beginner-quest-queen-trade", "beginner-quest-king-activity", "beginner-quest-opposition", "beginner-quest-triangulation", "beginner-quest-zugzwang", "beginner-quest-lucena", "beginner-quest-philidor", "beginner-quest-tactical-motifs", "beginner-quest-forcing-moves", "beginner-quest-candidate-moves", "beginner-quest-calculation-tree", "beginner-quest-attacking-the-king", "beginner-quest-defensive-resource", "beginner-quest-time-management", "beginner-quest-practical-decisions", "beginner-quest-opening-plan", "beginner-quest-middlegame-plan", "beginner-quest-endgame-plan", "beginner-quest-review-habit"], weekly: { xp: 120 } }) }, expectedAction: "Play a game", expectedHash: "#play" }
  ];
  // The fallback must complete the exact production catalog, never an
  // independently maintained approximation of it.
  scenarioCases.find((scenario) => scenario.name === "neutral fallback").state.progression.completedLessons = supportedLessonIds;
  if (scope === "all" || scope === "recommendations") {
    const selectedScenarios = scenarioFilter
      ? scenarioCases.filter((scenario) => scenario.name.toLowerCase() === scenarioFilter)
      : scenarioCases;
    if (scenarioFilter && !selectedScenarios.length) throw new Error(`Unknown Training Hub scenario: ${scenarioFilter}`);
    for (const scenario of selectedScenarios) {
      console.log(`INFO scenario ${scenario.name}`);
      const { context, page } = await newFixturePage(browser, { width: 1366, height: 900 }, scenario.state);
      try {
        await waitForHub(page);
        assert.equal((await page.locator("#homeSessionAction").textContent()).trim(), scenario.expectedAction, `${scenario.name}: wrong primary action`);
        if (scenario.name === "low accuracy") {
          assert.match(await page.locator("#homeSessionMeta").textContent(), /Tactics & calculation/);
          assert.match(await page.locator("#homeSessionCopy").textContent(), /accuracy/);
        }
        await assertActionRoute(page, scenario.expectedHash, scenario.name);
      } finally { await context.close(); }
    }
  }

  if (scope === "all" || scope === "lifecycle") {
    const initial = { account: account("a", 1450), progression: progression({ xp: 22, dailyGoals: { puzzles: 1, puzzleTarget: 3 }, dailyPuzzleCompleted: true, streak: 2, weekly: { xp: 33 } }) };
    const next = { account: account("b", 1520), progression: progression({ xp: 80, dailyGoals: { puzzles: 0, puzzleTarget: 3 }, dailyPuzzleCompleted: false, streak: 0, weekly: { xp: 7 }, puzzleAccuracy: null, puzzleAttempts: 0 }) };
    const { context, page } = await newFixturePage(browser, { width: 1366, height: 900 }, initial);
    try {
      await waitForHub(page, "Daily 1/3");
      assert.match(await page.locator("#homeTrainingDailyStatus").textContent(), /Daily Puzzle complete/, "Daily complete 1/3 not shown as completed");
      assert.notEqual(await page.locator("#homeSessionAction").textContent(), "Start daily puzzle", "completed Daily was recommended");
      await page.evaluate((value) => window.__trainingHubBrowserFixture.switchAccount(value), next);
      await page.waitForFunction(() => document.querySelector("#homeTrainingDaily")?.textContent === "Daily 0/3", null, { timeout: 10000 });
      const bMomentum = await page.locator("#homeTrainingMomentum").textContent();
      assert.match(bMomentum, /^1520 Elo · 7 XP this week · Accuracy —$/, "Account B retained Account A momentum");
      await page.evaluate((value) => window.__trainingHubBrowserFixture.switchAccount(value), initial);
      await page.waitForFunction(() => document.querySelector("#homeTrainingDaily")?.textContent === "Daily 1/3", null, { timeout: 10000 });
      assert.match(await page.locator("#homeTrainingMomentum").textContent(), /^1450 Elo · 33 XP this week/, "Account A did not restore canonical Hub data");
      assert.match(await page.locator("#homeSessionRitual").getAttribute("aria-label"), /Daily goal progress 1\/3/);
      assert.match(await page.locator("#homeSessionRitual").textContent(), /Complete · 1\/3/);
      assert.equal(await page.locator("#homeSessionRitual .home-session-ritual-item").evaluate((element) => element.tagName), "DIV", "completed Daily ritual remained a replay link");
      assert.equal(await page.locator("#homeSessionRitual .home-session-ritual-item").getAttribute("href"), null, "completed Daily ritual still routes back to the assignment");
      report("account switch", "A → B → A replaced then restored only each fixture's canonical Hub state");
      report("Daily complete + 1/3", "visible as complete and never promoted as a repeat Daily action");
    } finally { await context.close(); }
  }
}

async function waitForAuth(page) {
  await page.waitForFunction(async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const result = await client?.auth?.getSession?.().catch(() => null);
    return document.documentElement.dataset.authState === "authenticated" && Boolean(result?.data?.session?.user?.id);
  }, null, { timeout: 20000 });
}

async function liveSignIn(page, email, password) {
  await page.goto(`${baseUrl}/#login`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-auth-tab="login"]').click();
  await page.locator("#authLoginEmail").fill(email);
  await page.locator("#authLoginPassword").fill(password);
  await page.locator("#authLoginForm button[type='submit']").click();
  await waitForAuth(page);
}

async function liveSignOut(page) {
  const result = await page.evaluate(async () => {
    const auth = window.CheckmateQuestSupabaseClient?.client?.auth;
    const outcome = await auth?.signOut?.();
    return { ok: !outcome?.error, error: outcome?.error?.message || "" };
  });
  assert(result.ok, `browser sign-out failed: ${result.error}`);
  await page.waitForFunction(() => document.documentElement.dataset.authState !== "authenticated", null, { timeout: 10000 });
}

async function liveOpenHome(page) {
  await page.locator("[data-home-link]").first().click();
  await page.waitForFunction(() => location.hash === "#top", null, { timeout: 8000 });
}

async function readLiveHub(page) {
  return page.evaluate(async () => {
    const provider = window.CheckmateQuestAuthProvider;
    const [progression, account] = await Promise.all([provider?.getPlayerProgression?.(), provider?.getCachedAccount?.()]);
    const text = (selector) => document.querySelector(selector)?.textContent?.trim() || "";
    return { progression, account: account?.authUserId || "", rating: account?.profileData?.rating ?? null, daily: text("#homeTrainingDaily"), momentum: text("#homeTrainingMomentum") };
  });
}

async function waitForLiveHub(page, label) {
  try {
    await page.waitForFunction(() => document.querySelector("#homeTrainingDaily")?.textContent !== "Daily —", null, { timeout: 20000 });
  } catch (error) {
    const snapshot = await page.evaluate(async () => {
      const provider = window.CheckmateQuestAuthProvider;
      let progression = null;
      let progressionError = "";
      try { progression = await provider?.getPlayerProgression?.(); }
      catch (caught) { progressionError = String(caught?.message || caught); }
      return {
        authState: document.documentElement.dataset.authState || "",
        daily: document.querySelector("#homeTrainingDaily")?.textContent?.trim() || "",
        momentum: document.querySelector("#homeTrainingMomentum")?.textContent?.trim() || "",
        provider: Boolean(provider?.getPlayerProgression),
        progression: progression && { xp: progression.xp, dailyGoals: progression.dailyGoals, weekly: progression.weekly },
        progressionError
      };
    });
    throw new Error(`${label}: canonical Training Hub hydration did not settle: ${JSON.stringify(snapshot)}`, { cause: error });
  }
}

async function runLiveReadOnlyAcceptance(browser) {
  const configuration = requiredConfiguration(loadPublicEnvironment(), { requireSecondary: true });
  if (configuration.issues.length || configuration.missing.length) {
    throw new EnvironmentBlockedError([...configuration.issues, ...configuration.missing.map((value) => `missing ${value}`)]);
  }
  assertApprovedE2EProject({ E2E_SUPABASE_URL: configuration.supabaseUrl, E2E_BASE_URL: configuration.baseUrl });
  const server = await startE2EServer({ root, baseUrl: configuration.baseUrl, stdio: "ignore" });
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    await liveSignIn(page, configuration.primaryEmail, configuration.primaryPassword);
    await liveOpenHome(page);
    await waitForLiveHub(page, "Account A");
    const a = await readLiveHub(page);
    assert.match(a.daily, /^Daily \d+\/\d+$/, "Account A live Daily text is not canonical-shaped");
    assert.match(a.momentum, new RegExp(`^${Number(a.rating) > 0 ? Math.round(Number(a.rating)) : "—"} Elo`), "Account A live Elo differs from profile snapshot");
    await liveSignOut(page);
    assert.equal(await page.locator("#homeTrainingMomentum").textContent(), "Elo — · XP — · Accuracy —", "sign-out leaked Account A Hub metrics");
    await liveSignIn(page, configuration.secondaryEmail, configuration.secondaryPassword);
    await liveOpenHome(page);
    await waitForLiveHub(page, "Account B");
    const b = await readLiveHub(page);
    assert.notEqual(b.account, a.account, "Account B reused Account A authenticated identity");
    assert.notEqual(`${b.daily}|${b.momentum}|${b.account}`, `${a.daily}|${a.momentum}|${a.account}`, "Account B rendered Account A Hub snapshot");
    await liveSignOut(page);
    await liveSignIn(page, configuration.primaryEmail, configuration.primaryPassword);
    await liveOpenHome(page);
    await page.waitForFunction((expectedDaily) => document.querySelector("#homeTrainingDaily")?.textContent === expectedDaily, a.daily, { timeout: 20000 });
    const aReturn = await readLiveHub(page);
    assert.equal(aReturn.account, a.account, "Account A identity did not restore");
    assert.equal(aReturn.momentum, a.momentum, "Account A Hub momentum did not restore from the server");
    report("live authenticated account switch", "A → sign out → B → sign out → A read-only hydration passed");
  } finally {
    await context.close();
    server.kill();
  }
}

async function main() {
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: {
      ...process.env,
      E2E_PORT: String(port),
      E2E_SUPABASE_URL: "",
      E2E_SUPABASE_ANON_KEY: ""
    },
    stdio: "ignore"
  });
  const browser = await launchChromium(chromium, { headless: true });
  try {
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(async () => {
        try {
          const response = await fetch(`${baseUrl}/`);
          if (response.ok) { clearInterval(timer); resolve(); }
        } catch {}
        if (Date.now() - started > 12000) { clearInterval(timer); reject(new Error("Credential-free Training Hub static server did not start.")); }
      }, 75);
    });
    if (!liveOnly) await runPresentationAcceptance(browser);
    if (live) await runLiveReadOnlyAcceptance(browser);
    assert.deepEqual(pageErrors, [], `Uncaught browser errors during Training Hub acceptance: ${JSON.stringify(pageErrors)}.`);
    report("Training Hub browser acceptance", live
      ? (liveOnly ? "live read-only checks passed" : "presentation and live read-only checks passed")
      : "presentation checks passed");
  } finally {
    await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
