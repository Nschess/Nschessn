#!/usr/bin/env node
/*
 * Opt-in browser acceptance for the authenticated Daily Puzzle rollout.
 *
 * This uses only the reviewed local E2E frontend and the established A/B
 * disposable accounts. It neither provisions accounts nor resets/deletes
 * assignments. The fixture move map is test-only knowledge of the three
 * reviewed server fixtures; it never reads a solution from the browser RPC.
 *
 * Run only after the normal environment preflight:
 *   node scripts/daily-puzzle-browser-e2e.cjs --execute --required
 */
const path = require("path");
const fs = require("fs");
const { chromium, request: playwrightRequest } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { assertApprovedE2EProject } = require("./e2e-config.cjs");
const { loadPublicEnvironment, requiredConfiguration, EnvironmentBlockedError } = require("./test-environment.cjs");
const { startE2EServer } = require("./e2e-local-server.cjs");

const execute = process.argv.includes("--execute");
const required = process.argv.includes("--required");
const inspectOnly = process.argv.includes("--inspect");
const finishExisting = process.argv.includes("--finish-existing");
const probeSolution = process.argv.includes("--probe-solution");
const awaitCanonical = process.argv.includes("--await-canonical");
const postCompletion = process.argv.includes("--post-completion");
const fastTransitions = process.argv.includes("--fast-transitions");
const sequentialAcceptance = process.argv.includes("--sequential");
const completeExisting = process.argv.includes("--complete-existing");
const retryReloadOnly = process.argv.includes("--retry-reload-only");
const accountIsolationOnly = process.argv.includes("--account-isolation-only");
const otherModesOnly = process.argv.includes("--other-modes-only");
const actorSecondary = process.argv.includes("--actor-secondary");
const selectionProbe = process.argv.includes("--selection-probe");
const wrongMoveProbe = process.argv.includes("--wrong-move-probe");
const navigationRaceOnly = process.argv.includes("--navigation-race-only");
const root = path.resolve(__dirname, "..");
let failures = 0;
const reports = [];

function report(kind, name, detail = "") {
  reports.push({ kind, name, detail });
  console.log(`${kind.padEnd(5)} ${name}${detail ? ` — ${detail}` : ""}`);
}
function pass(name, detail = "") { report("PASS", name, detail); }
function fail(name, detail = "") { failures += 1; report("FAIL", name, detail); }
function assert(condition, name, detail = "") { if (condition) pass(name, detail); else fail(name, detail); }
function requireCondition(condition, message) { if (!condition) throw new Error(message); }

function persistOptionalReport(error = null) {
  const reportFile = String(process.env.E2E_BROWSER_REPORT_FILE || "").trim();
  if (!reportFile) return;
  // This is an opt-in, local-only test artifact. It never includes config,
  // account credentials, tokens, assignment IDs, FEN, or RPC payloads.
  fs.writeFileSync(reportFile, `${JSON.stringify({ reports, error: error ? String(error.message || error) : null }, null, 2)}\n`, "utf8");
}

function safeConfiguration() {
  const configuration = requiredConfiguration(loadPublicEnvironment(), { requireSecondary: true });
  const missing = [...configuration.missing];
  if (!configuration.secondaryEmail) missing.push("E2E_SECOND_EMAIL");
  if (!configuration.secondaryPassword) missing.push("E2E_SECOND_PASSWORD");
  if (configuration.issues.length || missing.length) {
    throw new EnvironmentBlockedError([
      ...configuration.issues.map((item) => `BLOCKED/ENVIRONMENT: ${item}`),
      ...(missing.length ? [`BLOCKED/ENVIRONMENT: missing required disposable configuration: ${[...new Set(missing)].join(", ")}`] : [])
    ]);
  }
  assertApprovedE2EProject({ E2E_SUPABASE_URL: configuration.supabaseUrl, E2E_BASE_URL: configuration.baseUrl });
  return configuration;
}

// The public response intentionally includes only difficulty/reward/prompt,
// so this map permits real UI moves without inspecting solution-bearing data.
const reviewedFixtures = Object.freeze({
  "Beginner|10": { solution: "f7g7", wrong: "f7f6" },
  "Intermediate|16": { solution: "f6g7", wrong: "f6f7" },
  "Advanced|22": { solution: "f2h2", wrong: "f2f1" }
});

async function waitForAuth(page) {
  await page.waitForFunction(async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const result = await client?.auth?.getSession?.().catch(() => null);
    return document.documentElement.dataset.authState === "authenticated" && Boolean(result?.data?.session?.user?.id);
  }, null, { timeout: 20000 });
}

async function dismissTransientOnboarding(page) {
  const dialog = page.locator("#firstVisitSetup");
  // Setup is scheduled after the initial app paint. Give that one transient
  // task a bounded chance to appear before driving the authentication UI.
  await dialog.waitFor({ state: "visible", timeout: 1500 }).catch(() => {});
  if (await dialog.isVisible().catch(() => false)) {
    await page.locator("#firstVisitSetupSkip").click();
    await dialog.waitFor({ state: "hidden", timeout: 5000 });
  }
}

async function login(page, email, password, label) {
  await dismissTransientOnboarding(page);
  await page.locator('[href="#login"]').first().click();
  await page.locator('[data-auth-tab="login"]').click();
  await page.waitForFunction(() => {
    const form = document.getElementById("authLoginForm");
    return Boolean(form && !form.hidden && getComputedStyle(form).display !== "none");
  }, null, { timeout: 10000 });
  await page.locator("#authLoginEmail").fill(email);
  await page.locator("#authLoginPassword").fill(password);
  await page.locator("#authLoginForm button[type='submit']").click();
  await waitForAuth(page);
  pass(`${label} authenticated in browser`);
}

async function logout(page, label) {
  await page.locator("#authPanelLogout").click({ noWaitAfter: true });
  await page.waitForFunction(() => document.documentElement.dataset.authState !== "authenticated"
    && Boolean(document.getElementById("authAccountPanel")?.hidden), null, { timeout: 10000 });
  const sessionPresent = await page.evaluate(async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const result = await client?.auth?.getSession?.().catch(() => null);
    return Boolean(result?.data?.session);
  });
  requireCondition(!sessionPresent, `${label} logout left a live Supabase session.`);
  pass(`${label} sign-out clears browser session`);
}

async function browserAuthTransition(page, { email = "", password = "", signOut = false, label }) {
  const result = await page.evaluate(async (input) => {
    const auth = window.CheckmateQuestSupabaseClient?.client?.auth;
    if (!auth) return { ok: false, reason: "supabase-auth-unavailable" };
    const action = input.signOut
      ? await auth.signOut()
      : await auth.signInWithPassword({ email: input.email, password: input.password });
    return { ok: !action?.error, error: action?.error?.message || "" };
  }, { email, password, signOut });
  requireCondition(result?.ok, `${label} browser authentication transition failed.`);
  if (signOut) {
    await page.waitForFunction(() => document.documentElement.dataset.authState !== "authenticated"
      && Boolean(document.getElementById("authAccountPanel")?.hidden), null, { timeout: 10000 });
  } else {
    await waitForAuth(page);
  }
  pass(label);
}

async function openDaily(page) {
  await page.locator('[href="#puzzles"]').first().click();
  await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.loading === "false", null, { timeout: 15000 });
  await page.locator('[data-real-mode="Daily"]').click();
  await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn"
    || document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed", null, { timeout: 20000 });
}

async function browserState(page) {
  return page.evaluate(async () => {
    const provider = window.CheckmateQuestAuthProvider;
    const [progression, daily] = await Promise.all([
      provider?.getPlayerProgression?.(),
      provider?.getDailyPuzzle?.()
    ]);
    const text = (selector) => document.querySelector(selector)?.textContent?.trim() || "";
    return {
      progression,
      phase: document.getElementById("realPuzzles")?.dataset.puzzlePhase || "",
      title: text("#realPuzzleTitle"),
      feedback: text("#realPuzzleFeedback"),
      daily,
      counter: text("#realPuzzleCounter"),
      solved: text("#realPuzzleSolved"),
      streak: text("#realPuzzleStreak"),
      homeDaily: text("#homeDailyGoal"),
      homeXp: text("#homeCurrentXp"),
      rating: text("[data-profile-field='gameRating']"),
      account: text("#authAccountName"),
      boardSquares: document.querySelectorAll("#realPuzzleBoard [data-square]").length
    };
  });
}

async function waitForCanonicalDailyRender(page, daily) {
  await page.waitForFunction((expected) => document.getElementById("homeDailyGoal")?.textContent?.trim() === expected,
    `Daily: ${daily}`, { timeout: 10000 });
}

function progressionProjection(data) {
  const p = data || {};
  return {
    xp: Number(p.xp || 0), weeklyXp: Number(p.weeklyXp || 0), streak: Number(p.streak || 0),
    attempts: Number(p.puzzleAttempts || 0), correct: Number(p.puzzleCorrect || 0), failed: Number(p.puzzleFailed || 0),
    accuracy: Number(p.puzzleAccuracy || 0), completed: Boolean(p.dailyPuzzleCompleted),
    daily: `${Number(p.dailyGoals?.puzzles || 0)}/${Number(p.dailyGoals?.puzzleTarget || 0)}`
  };
}

function assertNoPrivateDailyData(value) {
  const serialized = JSON.stringify(value || {});
  return !/(solution|catalog|source(?:Id)?|solutionUci|catalogKey)/i.test(serialized);
}

async function playUci(page, uci) {
  const from = uci.slice(0, 2);
  await page.locator(`#realPuzzleBoard [data-square="${from}"]`).click();
  await page.waitForFunction((square) => document.querySelector(`#realPuzzleBoard [data-square="${square}"]`)?.classList.contains("selected"), from, { timeout: 3000 });
  await page.locator(`#realPuzzleBoard [data-square="${uci.slice(2, 4)}"]`).click();
}

async function delayNextDailySubmission(page, api) {
  let capture;
  let captureFailure;
  let release;
  let delivered;
  let deliveryFailure;
  const capturedPromise = new Promise((resolve, reject) => { capture = resolve; captureFailure = reject; });
  const deliveredPromise = new Promise((resolve, reject) => { delivered = resolve; deliveryFailure = reject; });
  const releasePromise = new Promise((resolve) => { release = resolve; });
  const matcher = "**/rest/v1/rpc/submit_daily_puzzle_move";
  let handled = false;
  await page.route(matcher, async (route) => {
    if (handled) {
      await route.continue();
      return;
    }
    handled = true;
    try {
      // Do not use route.fetch(): that response is tied to the intercepted
      // request's context. Send the captured browser request through this
      // explicitly-owned API context, buffer its response, and fulfil the
      // original browser request only after navigation is complete.
      const original = route.request();
      const requestHeaders = Object.fromEntries(Object.entries(original.headers()).filter(([key]) => ![
        "host", "content-length", "connection", "transfer-encoding"
      ].includes(key.toLowerCase())));
      const response = await api.fetch(original.url(), {
        method: original.method(),
        headers: requestHeaders,
        data: original.postDataBuffer()
      });
      const body = await response.body();
      const headers = Object.fromEntries(Object.entries(response.headers()).filter(([key]) => ![
        "content-length", "content-encoding", "transfer-encoding", "connection"
      ].includes(key.toLowerCase())));
      const snapshot = { status: response.status(), headers, body };
      capture({ status: snapshot.status });
      await releasePromise;
      await route.fulfill(snapshot);
      delivered();
    } catch (error) {
      captureFailure(error);
      deliveryFailure(error);
    }
  });
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out waiting for the intercepted Daily submission.")), 10000));
  return {
    captured: Promise.race([capturedPromise, timeout]),
    release: () => release(),
    delivered: deliveredPromise,
    cleanup: () => page.unroute(matcher)
  };
}

async function navigateHome(page) {
  await page.locator("[data-home-link]").first().click();
  await page.waitForFunction(() => location.hash === "#top" || location.hash === "", null, { timeout: 10000 });
}

async function assertOtherModeUsable(page, mode) {
  await page.locator(`[data-real-mode="${mode}"]`).click();
  await page.waitForFunction((expected) => document.querySelector(`[data-real-mode="${expected}"]`)?.getAttribute("aria-pressed") === "true"
    && document.querySelectorAll("#realPuzzleBoard [data-square]").length === 64, mode, { timeout: 10000 });
  pass(`${mode} local puzzle mode remains usable`);
}

async function assertDailyNavigationRace(page, api, { destination, fixture }) {
  const before = await browserState(page);
  const beforeProgression = progressionProjection(before.progression);
  const beforeAttempts = Number(before.daily?.attempts || 0);
  const beforeFailures = Number(before.daily?.failedAttempts || 0);
  const delayed = await delayNextDailySubmission(page, api);
  try {
    await playUci(page, fixture.wrong);
    const captured = await delayed.captured;
    assert(captured.status === 200, `Daily submission reaches the server before ${destination} navigation`);

    if (destination === "Home") {
      await navigateHome(page);
      await page.waitForFunction(() => !document.getElementById("puzzles")?.classList.contains("is-active-panel"), null, { timeout: 10000 });
    } else {
      await page.locator('[data-real-mode="Trainer"]').click();
      await page.waitForFunction(() => document.querySelector('[data-real-mode="Trainer"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 10000 });
    }

    delayed.release();
    await delayed.delivered;
    await page.waitForTimeout(400);

    if (destination === "Home") {
      assert(!locationIncludesDaily(await page.url())
        && !await page.locator("#puzzles").evaluate((panel) => panel.classList.contains("is-active-panel")),
      "delayed Daily response cannot repaint or reopen Home");
    } else {
      const trainerActive = await page.locator('[data-real-mode="Trainer"]').getAttribute("aria-pressed");
      const title = (await page.locator("#realPuzzleTitle").textContent() || "").trim();
      assert(trainerActive === "true" && title !== "Today's verified puzzle",
        "delayed Daily response cannot repaint Trainer");
    }

    await openDaily(page);
    const returned = await browserState(page);
    const returnedProgression = progressionProjection(returned.progression);
    assert(returned.phase === "PlayerTurn" && Number(returned.daily?.attempts || 0) === beforeAttempts + 1
      && Number(returned.daily?.failedAttempts || 0) === beforeFailures + 1,
    `returning from ${destination} rehydrates the authoritative playable Daily state`);
    assert(returnedProgression.xp === beforeProgression.xp && returnedProgression.weeklyXp === beforeProgression.weeklyXp
      && returnedProgression.daily === beforeProgression.daily && !returnedProgression.completed,
    `delayed Daily ${destination} response cannot adopt stale success-only progression`);
    pass(`${destination} navigation leaves no stuck Daily submission lock`, `phase=${returned.phase}; revision=${Number(returned.daily?.revision || 0)}`);
  } finally {
    delayed.release();
    await delayed.delivered.catch(() => {});
    await delayed.cleanup().catch(() => {});
  }
}

async function main() {
  if (!execute) {
    report("SKIP", "Daily Puzzle browser acceptance", "inert; invoke with --execute only after the approved rollout is ready");
    return;
  }
  const configuration = safeConfiguration();
  let server;
  let browser;
  let api;
  try {
    server = await startE2EServer({ root, baseUrl: configuration.baseUrl, stdio: "ignore" });
    browser = await launchChromium(chromium, { headless: true });
    api = await playwrightRequest.newContext();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      // Isolate the acceptance run from the non-product onboarding modal.
      // This is browser-local state only; it has no account or server effect.
      localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
    });
    const page = await context.newPage();
    // The application keeps auth/realtime activity alive, so networkidle is
    // not a readiness signal. Each action below has its own explicit UI/auth
    // wait instead.
    await page.goto(configuration.baseUrl, { waitUntil: "domcontentloaded" });

    const actor = actorSecondary
      ? { email: configuration.secondaryEmail, password: configuration.secondaryPassword, label: "Account B" }
      : { email: configuration.primaryEmail, password: configuration.primaryPassword, label: "Account A" };
    await login(page, actor.email, actor.password, actor.label);
    await openDaily(page);
    const initial = await browserState(page);
    const beforeWrong = progressionProjection(initial.progression);
    assert(initial.boardSquares === 64, "authenticated Daily board hydrates", `${initial.daily?.difficulty || "unknown"}, ${Number(initial.daily?.rewardXp || 0)} XP`);
    assert(assertNoPrivateDailyData(initial.daily), "Daily browser state contains no solution/catalog/source field");
    await waitForCanonicalDailyRender(page, beforeWrong.daily);
    initial.homeDaily = (await browserState(page)).homeDaily;
    assert(initial.homeDaily === `Daily: ${beforeWrong.daily}`, "homepage Daily counter renders canonical server state", initial.homeDaily);
    if (awaitCanonical) {
      const expected = { daily: `Daily: ${beforeWrong.daily}`, completed: Boolean(initial.daily?.completed) };
      let synchronized = true;
      await page.waitForFunction((state) => {
        const phase = document.getElementById("realPuzzles")?.dataset.puzzlePhase;
        const daily = document.getElementById("homeDailyGoal")?.textContent?.trim();
        return daily === state.daily && (!state.completed || phase === "Completed");
      }, expected, { timeout: 10000 }).catch(() => { synchronized = false; });
      const afterWait = await browserState(page);
      assert(synchronized, "Daily UI eventually adopts the authoritative completion and canonical daily counter",
        `phase=${afterWait.phase}; rendered=${afterWait.homeDaily}; expected=${expected.daily}`);
      pass("Daily browser canonical wait", `phase=${afterWait.phase}; rendered=${afterWait.homeDaily}`);
      return;
    }
    if (inspectOnly) {
      pass("Daily browser inspection", `phase=${initial.phase}; canonical daily=${beforeWrong.daily}; assignment=${initial.daily?.state || "unknown"}/r${Number(initial.daily?.revision || 0)}; attempts=${Number(initial.daily?.attempts || 0)}/${Number(initial.daily?.failedAttempts || 0)}; public fixture metadata=${initial.daily?.difficulty || "unknown"}/${Number(initial.daily?.rewardXp || 0)}`);
      return;
    }
    const reward = Number(initial.daily?.rewardXp || 0);
    const fixture = reviewedFixtures[`${initial.daily?.difficulty}|${reward}`];
    requireCondition(fixture, `Unknown reviewed Daily fixture (${initial.daily?.difficulty || "unknown"}|${reward}); refusing to submit a move.`);
    if (selectionProbe) {
      const from = fixture.wrong.slice(0, 2);
      const to = fixture.wrong.slice(2, 4);
      await page.locator(`#realPuzzleBoard [data-square="${from}"]`).click();
      const selected = await page.evaluate((value) => {
        const source = document.querySelector(`#realPuzzleBoard [data-square="${value.from}"]`);
        const target = document.querySelector(`#realPuzzleBoard [data-square="${value.to}"]`);
        return {
          sourceLabel: source?.getAttribute("aria-label") || "",
          sourceSelected: source?.classList.contains("selected") || false,
          targetLabel: target?.getAttribute("aria-label") || "",
          targetLegal: target?.classList.contains("legal") || false,
          phase: document.getElementById("realPuzzles")?.dataset.puzzlePhase || "",
          feedback: document.getElementById("realPuzzleFeedback")?.textContent?.trim() || ""
        };
      }, { from, to });
      pass("Daily board move-selection probe", JSON.stringify(selected));
      return;
    }
    if (wrongMoveProbe) {
      let submitStatus = 0;
      page.on("response", (response) => {
        if (/\/rest\/v1\/rpc\/submit_daily_puzzle_move(?:\?|$)/.test(response.url())) submitStatus = response.status();
      });
      await playUci(page, fixture.wrong);
      await page.waitForTimeout(3000);
      const probe = await browserState(page);
      pass("Daily UI wrong-move probe", `submit HTTP=${submitStatus || "not-observed"}; phase=${probe.phase}; assignment=${probe.daily?.state || "unknown"}/r${Number(probe.daily?.revision || 0)}; attempts=${Number(probe.daily?.attempts || 0)}/${Number(probe.daily?.failedAttempts || 0)}; feedback=${probe.feedback}`);
      return;
    }
    if (postCompletion) {
      requireCondition(Boolean(initial.daily?.completed), "Daily assignment is not completed; post-completion checks refuse to alter it.");
      const completedProjection = progressionProjection(initial.progression);
      const retry = await page.evaluate(async () => {
        const response = await window.CheckmateQuestAuthProvider.getDailyPuzzle();
        return window.CheckmateQuestAuthProvider.submitDailyPuzzleMove(response.assignmentId, "a1a1", response.revision);
      });
      const afterRetry = progressionProjection((await browserState(page)).progression);
      assert(Boolean(retry?.completed) && JSON.stringify(afterRetry) === JSON.stringify(completedProjection), "completed Daily retry cannot award twice");
      await page.reload({ waitUntil: "domcontentloaded" });
      await openDaily(page);
      const expected = { daily: `Daily: ${completedProjection.daily}` };
      await page.waitForFunction((state) => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed"
        && document.getElementById("homeDailyGoal")?.textContent?.trim() === state.daily, expected, { timeout: 10000 });
      const afterReload = await browserState(page);
      assert(JSON.stringify(progressionProjection(afterReload.progression)) === JSON.stringify(completedProjection), "completion and reward persist across reload");
      if (retryReloadOnly) return;

      const accountA = afterReload;
      if (fastTransitions) await browserAuthTransition(page, { signOut: true, label: "Account A browser sign-out clears session" });
      else await logout(page, "Account A");
      if (fastTransitions) await browserAuthTransition(page, { email: configuration.secondaryEmail, password: configuration.secondaryPassword, label: "Account B browser sign-in" });
      else await login(page, configuration.secondaryEmail, configuration.secondaryPassword, "Account B");
      await openDaily(page);
      const accountB = await browserState(page);
      const progressB = progressionProjection(accountB.progression);
      assert(accountB.account !== accountA.account && JSON.stringify(progressB) !== JSON.stringify(completedProjection),
        "Account B does not inherit Account A progression or identity");
      assert(accountB.rating !== accountA.rating || accountB.account !== accountA.account, "Account B does not inherit Account A Elo display");
      if (fastTransitions) await browserAuthTransition(page, { signOut: true, label: "Account B browser sign-out clears session" });
      else await logout(page, "Account B");
      if (fastTransitions) await browserAuthTransition(page, { email: configuration.primaryEmail, password: configuration.primaryPassword, label: "Account A browser sign-in restores session" });
      else await login(page, configuration.primaryEmail, configuration.primaryPassword, "Account A return");
      await openDaily(page);
      await page.waitForFunction((state) => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed"
        && document.getElementById("homeDailyGoal")?.textContent?.trim() === state.daily, expected, { timeout: 10000 });
      const accountAReturn = await browserState(page);
      assert(JSON.stringify(progressionProjection(accountAReturn.progression)) === JSON.stringify(completedProjection),
        "Account A restores only its authoritative progression after A → B → A");
      assert(accountAReturn.rating === accountA.rating, "Account A restores its authoritative Elo display");
      for (const mode of ["Trainer", "Rush", "Streak", "Battle"]) await assertOtherModeUsable(page, mode);
      return;
    }
    if (accountIsolationOnly) {
      const accountA = initial;
      const projectionA = progressionProjection(initial.progression);
      if (fastTransitions) await browserAuthTransition(page, { signOut: true, label: "Account A browser sign-out clears session" });
      else await logout(page, "Account A");
      if (fastTransitions) await browserAuthTransition(page, { email: configuration.secondaryEmail, password: configuration.secondaryPassword, label: "Account B browser sign-in" });
      else await login(page, configuration.secondaryEmail, configuration.secondaryPassword, "Account B");
      await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 10000 });
      const accountB = await browserState(page);
      assert(accountB.account !== accountA.account && JSON.stringify(progressionProjection(accountB.progression)) !== JSON.stringify(projectionA),
        "Account B does not inherit Account A progression or identity");
      assert(accountB.rating !== accountA.rating || accountB.account !== accountA.account, "Account B does not inherit Account A Elo display");
      if (fastTransitions) await browserAuthTransition(page, { signOut: true, label: "Account B browser sign-out clears session" });
      else await logout(page, "Account B");
      if (fastTransitions) await browserAuthTransition(page, { email: configuration.primaryEmail, password: configuration.primaryPassword, label: "Account A browser sign-in restores session" });
      else await login(page, configuration.primaryEmail, configuration.primaryPassword, "Account A return");
      const accountAReturn = await browserState(page);
      assert(JSON.stringify(progressionProjection(accountAReturn.progression)) === JSON.stringify(projectionA),
        "Account A restores only its authoritative progression after A → B → A");
      assert(accountAReturn.rating === accountA.rating, "Account A restores its authoritative Elo display");
      return;
    }
    if (otherModesOnly) {
      for (const mode of ["Trainer", "Rush", "Streak", "Battle"]) await assertOtherModeUsable(page, mode);
      return;
    }
    if (navigationRaceOnly) {
      requireCondition(initial.phase === "PlayerTurn" && !initial.daily?.completed,
        "This race proof requires an existing in-progress Daily assignment; refusing to create or reset fixture state.");
      // Both races deliberately use legal incorrect moves. They exercise the
      // real submission lifecycle without minting a completion reward.
      await assertDailyNavigationRace(page, api, { destination: "Home", fixture });
      await assertDailyNavigationRace(page, api, { destination: "Trainer", fixture });
      return;
    }
    requireCondition(initial.phase === "PlayerTurn", "Account A Daily assignment is already completed; refusing to alter fixture state.");
    if (completeExisting) {
      const wrongProjection = beforeWrong;
      assert(wrongProjection.attempts > 0 && wrongProjection.failed > 0 && !wrongProjection.completed,
        "existing wrong attempt is authoritative before completion");
      await playUci(page, fixture.solution);
      await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed", null, { timeout: 15000 });
      const completed = await browserState(page);
      const completedProjection = progressionProjection(completed.progression);
      assert(completedProjection.completed && completedProjection.xp === wrongProjection.xp + reward
        && completedProjection.weeklyXp === wrongProjection.weeklyXp + reward
        && completedProjection.correct === wrongProjection.correct + 1 && completedProjection.daily !== wrongProjection.daily,
      "correct completion settles the expected canonical reward exactly once", `${wrongProjection.xp} → ${completedProjection.xp}`);
      await page.waitForFunction((daily) => document.getElementById("homeDailyGoal")?.textContent?.trim() === daily,
        `Daily: ${completedProjection.daily}`, { timeout: 10000 });
      assert((await browserState(page)).homeDaily === `Daily: ${completedProjection.daily}`, "homepage Daily x/3 follows authoritative completion");
      const retry = await page.evaluate(async () => {
        const response = await window.CheckmateQuestAuthProvider.getDailyPuzzle();
        return window.CheckmateQuestAuthProvider.submitDailyPuzzleMove(response.assignmentId, "a1a1", response.revision);
      });
      assert(Boolean(retry?.completed) && JSON.stringify(progressionProjection((await browserState(page)).progression)) === JSON.stringify(completedProjection),
        "completed Daily retry cannot award twice");
      await page.reload({ waitUntil: "domcontentloaded" });
      await openDaily(page);
      await page.waitForFunction((daily) => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed"
        && document.getElementById("homeDailyGoal")?.textContent?.trim() === daily, `Daily: ${completedProjection.daily}`, { timeout: 10000 });
      assert(JSON.stringify(progressionProjection((await browserState(page)).progression)) === JSON.stringify(completedProjection),
        "completion and reward persist across reload");
      return;
    }
    if (sequentialAcceptance) {
      await playUci(page, fixture.wrong);
      await page.waitForFunction(() => /not the server-verified move/i.test(document.getElementById("realPuzzleFeedback")?.textContent || ""), null, { timeout: 15000 });
      const afterWrong = await browserState(page);
      const wrongProjection = progressionProjection(afterWrong.progression);
      assert(wrongProjection.attempts === beforeWrong.attempts + 1 && wrongProjection.failed === beforeWrong.failed + 1,
        "legal wrong move increments canonical attempts and failures", `${beforeWrong.attempts}/${beforeWrong.failed} → ${wrongProjection.attempts}/${wrongProjection.failed}`);
      assert(wrongProjection.xp === beforeWrong.xp && wrongProjection.weeklyXp === beforeWrong.weeklyXp
        && wrongProjection.correct === beforeWrong.correct && wrongProjection.completed === beforeWrong.completed
        && wrongProjection.streak === beforeWrong.streak, "wrong move grants no success-only progression");
      await page.reload({ waitUntil: "domcontentloaded" });
      await openDaily(page);
      await page.waitForFunction(() => /not the server-verified move|your turn/i.test(document.getElementById("realPuzzleFeedback")?.textContent || ""), null, { timeout: 10000 });
      const afterWrongReload = progressionProjection((await browserState(page)).progression);
      assert(JSON.stringify(afterWrongReload) === JSON.stringify(wrongProjection), "wrong-attempt canonical state persists across reload");

      await playUci(page, fixture.solution);
      await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed", null, { timeout: 15000 });
      const completed = await browserState(page);
      const completedProjection = progressionProjection(completed.progression);
      assert(completedProjection.completed && completedProjection.xp === wrongProjection.xp + reward
        && completedProjection.weeklyXp === wrongProjection.weeklyXp + reward
        && completedProjection.correct === wrongProjection.correct + 1 && completedProjection.daily !== wrongProjection.daily,
      "correct completion settles the expected canonical reward exactly once", `${wrongProjection.xp} → ${completedProjection.xp}`);
      await page.waitForFunction((daily) => document.getElementById("homeDailyGoal")?.textContent?.trim() === daily,
        `Daily: ${completedProjection.daily}`, { timeout: 10000 });
      assert((await browserState(page)).homeDaily === `Daily: ${completedProjection.daily}`, "homepage Daily x/3 follows authoritative completion");
      const retry = await page.evaluate(async () => {
        const response = await window.CheckmateQuestAuthProvider.getDailyPuzzle();
        return window.CheckmateQuestAuthProvider.submitDailyPuzzleMove(response.assignmentId, "a1a1", response.revision);
      });
      assert(Boolean(retry?.completed) && JSON.stringify(progressionProjection((await browserState(page)).progression)) === JSON.stringify(completedProjection),
        "completed Daily retry cannot award twice");
      await page.reload({ waitUntil: "domcontentloaded" });
      await openDaily(page);
      await page.waitForFunction((daily) => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed"
        && document.getElementById("homeDailyGoal")?.textContent?.trim() === daily, `Daily: ${completedProjection.daily}`, { timeout: 10000 });
      assert(JSON.stringify(progressionProjection((await browserState(page)).progression)) === JSON.stringify(completedProjection),
        "completion and reward persist across reload");
      return;
    }
    if (probeSolution) {
      let submitStatus = 0;
      let submitResult = null;
      page.on("response", async (response) => {
        if (/\/rest\/v1\/rpc\/submit_daily_puzzle_move(?:\?|$)/.test(response.url())) {
          submitStatus = response.status();
          const json = await response.json().catch(() => null);
          submitResult = json && typeof json === "object" ? {
            accepted: json.accepted, completed: json.completed, state: json.state,
            reason: json.reason, revision: json.revision, attempts: json.attempts,
            failedAttempts: json.failedAttempts, hasPrivateField: !assertNoPrivateDailyData(json)
          } : null;
        }
      });
      await playUci(page, fixture.solution);
      await page.waitForTimeout(3000);
      const probe = await browserState(page);
      pass("Daily UI solution probe", `submit HTTP=${submitStatus || "not-observed"}; phase=${probe.phase}; attempts=${Number(probe.daily?.attempts || 0)}/${Number(probe.daily?.failedAttempts || 0)}; result=${JSON.stringify(submitResult)}`);
      return;
    }

    let afterWrong;
    let wrongProjection;
    if (finishExisting) {
      // A prior UI request already produced this authoritative wrong-attempt
      // state. Recover it without resetting or manufacturing a new fixture.
      afterWrong = initial;
      wrongProjection = beforeWrong;
      assert(wrongProjection.attempts > 0 && wrongProjection.failed > 0, "existing legal wrong move is persisted authoritatively");
      assert(!wrongProjection.completed, "existing wrong move left Daily completion unchanged");
    } else {
      // A real wrong request is accepted by the server, but its delayed response
      // must be ignored after the user goes Home.
      const homeRace = await delayNextDailySubmission(page);
      await playUci(page, fixture.wrong);
      await homeRace.captured;
      await navigateHome(page);
      homeRace.release();
      await page.waitForTimeout(500);
      assert(!locationIncludesDaily(await page.url()), "Daily response cannot navigate Home back to Daily");

      await openDaily(page);
      afterWrong = await browserState(page);
      wrongProjection = progressionProjection(afterWrong.progression);
      assert(wrongProjection.attempts === beforeWrong.attempts + 1 && wrongProjection.failed === beforeWrong.failed + 1,
        "legal wrong move increments canonical attempts and failures", `${beforeWrong.attempts}/${beforeWrong.failed} → ${wrongProjection.attempts}/${wrongProjection.failed}`);
      assert(wrongProjection.xp === beforeWrong.xp && wrongProjection.weeklyXp === beforeWrong.weeklyXp
        && wrongProjection.correct === beforeWrong.correct && wrongProjection.completed === beforeWrong.completed
        && wrongProjection.streak === beforeWrong.streak,
      "wrong move grants no success-only progression");
      assert(afterWrong.phase === "PlayerTurn", "authoritative Daily state remains playable after wrong move");
      await page.reload({ waitUntil: "domcontentloaded" });
      await openDaily(page);
      const afterWrongReload = progressionProjection((await browserState(page)).progression);
      assert(JSON.stringify(afterWrongReload) === JSON.stringify(wrongProjection), "wrong-attempt canonical state persists across reload");
    }

    if (finishExisting) {
      await playUci(page, fixture.solution);
      await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed", null, { timeout: 15000 });
    } else {
      // This completion commits server-side while its browser response is held;
      // changing to Trainer must invalidate the old Daily view before delivery.
      const trainerRace = await delayNextDailySubmission(page);
      await playUci(page, fixture.solution);
      await trainerRace.captured;
      await page.locator('[data-real-mode="Trainer"]').click();
      await page.waitForFunction(() => document.querySelector('[data-real-mode="Trainer"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 10000 });
      trainerRace.release();
      await page.waitForTimeout(500);
      assert(await page.locator('[data-real-mode="Trainer"]').getAttribute("aria-pressed") === "true", "Daily response cannot repaint Trainer");
      assert((await page.locator("#realPuzzleTitle").textContent() || "") !== "Today's verified puzzle", "Trainer title remains active after delayed Daily completion");
      await openDaily(page);
    }
    const completed = await browserState(page);
    const completedProjection = progressionProjection(completed.progression);
    assert(completed.phase === "Completed" && completedProjection.completed, "correct server-accepted Daily completion hydrates as completed");
    assert(completedProjection.xp === wrongProjection.xp + reward && completedProjection.weeklyXp === wrongProjection.weeklyXp + reward
      && completedProjection.correct === wrongProjection.correct + 1 && completedProjection.daily !== wrongProjection.daily,
    "completion settles the expected canonical reward exactly once", `${wrongProjection.xp} → ${completedProjection.xp}`);
    assert(completed.homeDaily === `Daily: ${completedProjection.daily}`, "homepage Daily x/3 follows authoritative completion", completed.homeDaily);

    // The completed public RPC is intentionally idempotent. This is a browser
    // retry of the same provider path, then a full page reload.
    const retry = await page.evaluate(async () => {
      const response = await window.CheckmateQuestAuthProvider.getDailyPuzzle();
      return window.CheckmateQuestAuthProvider.submitDailyPuzzleMove(response.assignmentId, "a1a1", response.revision);
    });
    const afterRetry = progressionProjection((await browserState(page)).progression);
    assert(Boolean(retry?.completed) && JSON.stringify(afterRetry) === JSON.stringify(completedProjection), "completed Daily retry cannot award twice");
    await page.reload({ waitUntil: "domcontentloaded" });
    await openDaily(page);
    const afterCompletionReload = progressionProjection((await browserState(page)).progression);
    assert(JSON.stringify(afterCompletionReload) === JSON.stringify(completedProjection), "completion and reward persist across reload");

    const accountA = await browserState(page);
    await logout(page, "Account A");
    await login(page, configuration.secondaryEmail, configuration.secondaryPassword, "Account B");
    await openDaily(page);
    const accountB = await browserState(page);
    const progressB = progressionProjection(accountB.progression);
    assert(accountB.account !== accountA.account && JSON.stringify(progressB) !== JSON.stringify(completedProjection),
      "Account B does not inherit Account A progression or identity");
    assert(accountB.rating !== accountA.rating || accountB.account !== accountA.account, "Account B does not inherit Account A Elo display");
    await logout(page, "Account B");
    await login(page, configuration.primaryEmail, configuration.primaryPassword, "Account A return");
    await openDaily(page);
    const accountAReturn = await browserState(page);
    assert(JSON.stringify(progressionProjection(accountAReturn.progression)) === JSON.stringify(completedProjection),
      "Account A restores only its authoritative progression after A → B → A");
    assert(accountAReturn.rating === accountA.rating, "Account A restores its authoritative Elo display");

    for (const mode of ["Trainer", "Rush", "Streak", "Battle"]) await assertOtherModeUsable(page, mode);
  } finally {
    await api?.dispose().catch(() => {});
    await browser?.close().catch(() => {});
    server?.kill();
  }
  if (failures) throw new Error(`${failures} Daily Puzzle browser acceptance assertion(s) failed.`);
  pass("Daily Puzzle browser acceptance", "all automated browser scenarios passed");
}

function locationIncludesDaily(url) {
  return /#puzzles/i.test(String(url || ""));
}

main().then(() => {
  persistOptionalReport();
}).catch((error) => {
  persistOptionalReport(error);
  const status = error?.status || "FAIL";
  console.error(`${status}: ${error?.message || error}`);
  process.exitCode = error?.exitCode || 1;
});
