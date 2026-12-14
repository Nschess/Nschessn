#!/usr/bin/env node
"use strict";

/*
 * Offline browser acceptance for the authenticated Daily Puzzle client.
 * The real app is served locally; a deterministic in-memory provider models
 * only the public RPC responses. No Supabase credentials or outbound HTTPS are
 * used. Server-side trust and progression remain covered by the SQL/model and
 * opt-in staging suites.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.DAILY_PUZZLE_FIXTURE_PORT || 4192);
const baseUrl = `http://127.0.0.1:${port}`;
const fixturePath = path.join(root, "scripts", "fixtures", "daily-puzzle-development.json");

async function loadSeedFixture() {
  const fixtures = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const row = fixtures.find((fixture) => fixture.key === "dailydevA4k9Q2mX7pL");
  assert(row, "reviewed Beginner Daily test fixture is missing");
  const solution = row.solution.map((move) => move.toLowerCase());
  assert.equal(solution.length, 1, "fixture acceptance expects the reviewed one-move Daily fixture");

  const { Chess } = await import(pathToFileURL(path.join(root, "assets", "vendor", "chess.js-1.0.0.mjs")).href);
  const game = new Chess(row.fen);
  const legalMoves = game.moves({ verbose: true });
  const toUci = (move) => `${move.from}${move.to}${move.promotion || ""}`.toLowerCase();
  const winningMove = legalMoves.find((move) => toUci(move) === solution[0]);
  const wrongMove = legalMoves.find((move) => toUci(move) !== solution[0]);
  assert(winningMove, "server-owned solution must remain a legal move in the seeded position");
  assert(wrongMove, "seeded position must have a legal non-solution move for retry acceptance");
  game.move({ from: winningMove.from, to: winningMove.to, promotion: winningMove.promotion });
  assert(game.isCheckmate(), "reviewed Daily solution must still reach checkmate");

  return {
    fen: row.fen,
    solution,
    wrongMove: toUci(wrongMove),
    terminalFen: game.fen(),
    difficulty: row.difficulty,
    prompt: row.prompt,
    theme: row.theme,
    rewardXp: row.rewardXp
  };
}

function fixtureScript(seed) {
  return `(() => {
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const seed = ${JSON.stringify(seed)};
    const account = (suffix, username, rating) => ({
      authUserId: \`00000000-0000-4000-8000-00000000000\${suffix}\`,
      publicId: \`fixture-\${suffix}\`, username, email: \`\${username}@example.test\`,
      profileData: { rating, xp: 40, wins: 0, losses: 0, draws: 0 }
    });
    const makeDaily = ({ assignmentId, revision, attempts, failedAttempts }) => ({
      assignmentId, serverDate: new Date().toISOString().slice(0, 10), fen: seed.fen,
      state: "in_progress", revision, completed: false, attempts, failedAttempts,
      difficulty: seed.difficulty, prompt: seed.prompt, theme: seed.theme, rewardXp: seed.rewardXp
    });
    const makeProgression = (values) => ({
      xp: values.xp, puzzleAttempts: values.attempts, puzzleCorrect: values.correct,
      puzzleFailed: values.failed, puzzleAccuracy: values.attempts ? Math.round(values.correct / values.attempts * 100) : null,
      streak: values.completed ? 3 : 2, dailyPuzzleCompleted: values.completed,
      dailyGoals: { puzzles: values.puzzles, puzzleTarget: 3 },
      weekly: { xp: values.xp - 20, puzzles: values.puzzles, puzzleTarget: 12 },
      lessonsCompleted: 0, completedLessons: []
    });
    const accounts = {
      A: {
        account: account("1", "daily_fixture_a", 1280),
        daily: makeDaily({ assignmentId: "fixture-daily-a", revision: 0, attempts: 0, failedAttempts: 0 }),
        progression: makeProgression({ xp: 40, attempts: 0, correct: 0, failed: 0, completed: false, puzzles: 0 }),
        getCalls: 0
      },
      B: {
        account: account("2", "daily_fixture_b", 1410),
        daily: makeDaily({ assignmentId: "fixture-daily-b", revision: 2, attempts: 2, failedAttempts: 1 }),
        progression: makeProgression({ xp: 24, attempts: 2, correct: 1, failed: 1, completed: false, puzzles: 0 }),
        getCalls: 0
      }
    };
    let active = "A";
    let authListener = null;
    let holdNextSubmission = false;
    let failNextSubmission = false;
    let failNextDailyRead = false;
    let pendingSubmission = null;
    const submissions = [];
    const finishSubmission = (response) => {
      if (!holdNextSubmission) return response;
      holdNextSubmission = false;
      return new Promise((resolve) => {
        pendingSubmission = { account: active, response: clone(response), resolve };
      });
    };
    const publicDaily = (record) => ({
      assignmentId: record.daily.assignmentId, serverDate: record.daily.serverDate,
      fen: record.daily.fen, state: record.daily.state, revision: record.daily.revision,
      completed: record.daily.completed, accepted: record.daily.accepted ?? null,
      reason: record.daily.reason || "", attempts: record.daily.attempts,
      failedAttempts: record.daily.failedAttempts, difficulty: record.daily.difficulty,
      prompt: record.daily.prompt, theme: record.daily.theme, rewardXp: record.daily.rewardXp,
      progression: clone(record.progression)
    });
    const provider = {
      getSession: async () => clone(accounts[active].account),
      getCachedAccount: () => clone(accounts[active].account),
      onAuthStateChange: async (callback) => { authListener = callback; return () => { if (authListener === callback) authListener = null; }; },
      getPlayerProgression: async () => clone(accounts[active].progression),
      getDailyPuzzle: async () => {
        accounts[active].getCalls += 1;
        if (failNextDailyRead) {
          failNextDailyRead = false;
          throw new Error("fixture_daily_read_interrupted");
        }
        return publicDaily(accounts[active]);
      },
      submitDailyPuzzleMove: async (assignmentId, uci, expectedRevision) => {
        const record = accounts[active];
        const submitted = { account: active, assignmentId: String(assignmentId), uci: String(uci).toLowerCase(), expectedRevision: Number(expectedRevision) };
        submissions.push(submitted);
        if (failNextSubmission) {
          failNextSubmission = false;
          throw new Error("fixture_network_interrupted");
        }
        if (record.daily.assignmentId !== submitted.assignmentId || record.daily.completed || record.daily.revision !== submitted.expectedRevision) {
          record.daily.accepted = false;
          record.daily.reason = "stale_or_unavailable";
          return finishSubmission(publicDaily(record));
        }
        record.daily.revision += 1;
        record.daily.attempts += 1;
        record.daily.accepted = submitted.uci === seed.solution[0];
        if (!record.daily.accepted) {
          record.daily.failedAttempts += 1;
          record.progression = makeProgression({
            xp: record.progression.xp, attempts: record.progression.puzzleAttempts + 1,
            correct: record.progression.puzzleCorrect, failed: record.progression.puzzleFailed + 1,
            completed: false, puzzles: record.progression.dailyGoals.puzzles
          });
          record.daily.reason = "incorrect_move";
          return finishSubmission(publicDaily(record));
        }
        record.daily.completed = true;
        record.daily.state = "completed";
        record.daily.fen = seed.terminalFen;
        record.progression = makeProgression({
          xp: record.progression.xp + record.daily.rewardXp,
          attempts: record.progression.puzzleAttempts + 1,
          correct: record.progression.puzzleCorrect + 1,
          failed: record.progression.puzzleFailed,
          completed: true,
          puzzles: Math.min(record.progression.dailyGoals.puzzleTarget, record.progression.dailyGoals.puzzles + 1)
        });
        record.daily.reason = "completed";
        return finishSubmission(publicDaily(record));
      }
    };
    try { localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true })); } catch {}
    window.CheckmateQuestAuthProvider = provider;
    window.__dailyPuzzleBrowserFixture = {
      switchAccount(name) {
        if (!accounts[name]) throw new Error("unknown Daily fixture account");
        active = name;
        authListener?.(clone(accounts[active].account), { status: "authenticated" });
      },
      holdNextSubmission() { holdNextSubmission = true; },
      failNextSubmission() { failNextSubmission = true; },
      failNextDailyRead() { failNextDailyRead = true; },
      releasePendingSubmission() {
        if (!pendingSubmission) return false;
        const pending = pendingSubmission;
        pendingSubmission = null;
        pending.resolve(clone(pending.response));
        return true;
      },
      snapshot() {
        const record = accounts[active];
        return { account: active, accountId: record.account.authUserId, daily: publicDaily(record), progression: clone(record.progression), getCalls: record.getCalls, submissions: clone(submissions), pendingSubmission: pendingSubmission ? { account: pendingSubmission.account } : null };
      }
    };
  })();`;
}

function waitForServer(server, getOutput) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) {
        reject(new Error(`Daily fixture server exited before readiness (code=${server.exitCode}, signal=${server.signalCode}). ${getOutput()}`));
        return;
      }
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => {
      if (Date.now() - started > 15000) reject(new Error(`Daily fixture server did not start. ${getOutput()}`));
      else setTimeout(check, 50);
    };
    check();
  });
}

async function waitForDaily(page, phase) {
  await page.waitForFunction((expected) => {
    const root = document.getElementById("realPuzzles");
    return root?.dataset.puzzlePhase === expected
      && root.dataset.loading === "false"
      && document.querySelectorAll("#realPuzzleBoard [data-square]").length === 64;
  }, phase, { timeout: 15000 });
}

async function playUci(page, uci) {
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  await page.locator(`#realPuzzleBoard [data-square="${from}"]`).click();
  await page.waitForFunction((square) => document.querySelector(`#realPuzzleBoard [data-square="${square}"]`)?.classList.contains("selected"), from, { timeout: 3000 });
  await page.locator(`#realPuzzleBoard [data-square="${to}"]`).click();
}

async function playUciByKeyboard(page, uci) {
  const from = page.locator(`#realPuzzleBoard [data-square="${uci.slice(0, 2)}"]`);
  const to = page.locator(`#realPuzzleBoard [data-square="${uci.slice(2, 4)}"]`);
  await from.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction((square) => document.querySelector(`#realPuzzleBoard [data-square="${square}"]`)?.classList.contains("selected"), uci.slice(0, 2), { timeout: 3000 });
  await to.focus();
  await page.keyboard.press("Enter");
}

async function playUciByTouch(page, uci) {
  for (const squareName of [uci.slice(0, 2), uci.slice(2, 4)]) {
    const square = page.locator(`#realPuzzleBoard [data-square="${squareName}"]`);
    const rect = await square.boundingBox();
    assert(rect, `Daily square ${squareName} must have a touchable layout box.`);
    await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (squareName === uci.slice(0, 2)) {
      await page.waitForFunction((expected) => document.querySelector(`#realPuzzleBoard [data-square="${expected}"]`)?.classList.contains("selected"), squareName, { timeout: 3000 });
    }
  }
}

async function dismissFirstVisitSetup(page) {
  const dialog = page.locator("#firstVisitSetup");
  const skip = page.locator("#firstVisitSetupSkip");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await dialog.isVisible().catch(() => false)) {
      await skip.click();
      await dialog.waitFor({ state: "hidden", timeout: 5000 });
      return;
    }
    await page.waitForTimeout(100);
  }
}

function assertNoPrivateDailyData(value, label) {
  const visit = (item, currentPath = "") => {
    if (!item || typeof item !== "object") return [];
    return Object.entries(item).flatMap(([key, child]) => {
      const fullPath = currentPath ? `${currentPath}.${key}` : key;
      const forbidden = /solution|catalog|source|next_solution_step|event_key/i.test(key) ? [fullPath] : [];
      return [...forbidden, ...visit(child, fullPath)];
    });
  };
  assert.deepEqual(visit(value), [], `${label} exposed private Daily fields.`);
}

async function main() {
  const seed = await loadSeedFixture();
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: { ...process.env, E2E_PORT: String(port), E2E_SUPABASE_URL: "", E2E_SUPABASE_ANON_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let serverOutput = "";
  server.stdout.setEncoding("utf8");
  server.stderr.setEncoding("utf8");
  server.stdout.on("data", (chunk) => { serverOutput += chunk; });
  server.stderr.on("data", (chunk) => { serverOutput += chunk; });

  let browser = null;
  let context = null;
  const pageErrors = [];
  try {
    browser = await launchChromium(chromium, { headless: true });
    await waitForServer(server, () => serverOutput.trim());
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block", hasTouch: true });
    await context.addInitScript({ content: fixtureScript(seed) });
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
    await page.goto(`${baseUrl}/#top`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 15000 });
    await dismissFirstVisitSetup(page);

    const homeAction = page.locator("#homeSessionAction");
    await homeAction.waitFor({ state: "visible", timeout: 10000 });
    await dismissFirstVisitSetup(page);
    assert.match((await homeAction.textContent()).trim(), /Daily/i, "new account Home action should recommend today's Daily puzzle");
    await homeAction.click();
    try {
      await page.waitForFunction(() => location.hash === "#puzzles", null, { timeout: 5000 });
    } catch (error) {
      const state = await page.evaluate(() => ({
        url: location.href,
        puzzlePanelActive: document.getElementById("puzzles")?.classList.contains("is-active-panel") || false,
        activeTab: document.querySelector("[data-site-tab][aria-selected='true']")?.dataset.siteTab || "",
        homeAction: document.getElementById("homeSessionAction")?.textContent?.trim() || "",
        onboardingVisible: Boolean(document.getElementById("firstVisitSetup")?.getClientRects().length)
      }));
      throw new Error(`${error.message} Home-to-Daily navigation state: ${JSON.stringify(state)}`, { cause: error });
    }
    await page.locator('[data-real-mode="Daily"]').click();
    await waitForDaily(page, "PlayerTurn");

    const initial = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(initial.account, "A");
    assert.equal(initial.daily.assignmentId, "fixture-daily-a");
    assert.equal(initial.daily.fen, seed.fen);
    assert.equal(initial.daily.attempts, 0);
    assert.equal(await page.locator("#realPuzzleTitle").textContent(), "Today's verified puzzle");
    assert.match(await page.locator("#realPuzzleHint").textContent(), /Hints and solution replay are unavailable/i);
    assertNoPrivateDailyData(initial.daily, "Daily get response");
    console.log("PASS Home recommendation opens the authenticated Daily board with a sanitized server fixture");

    await page.evaluate(() => window.__dailyPuzzleBrowserFixture.failNextSubmission());
    await playUci(page, seed.wrongMove);
    await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn"
      && document.getElementById("realPuzzleFeedback")?.textContent?.startsWith("We couldn't confirm that move."), null, { timeout: 8000 });
    const afterInterruptedMove = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(afterInterruptedMove.daily.revision, 0, "failed request must rehydrate the unchanged server revision");
    assert.equal(afterInterruptedMove.daily.attempts, 0, "failed request must not count as a server attempt");
    assert.equal(afterInterruptedMove.daily.failedAttempts, 0);
    assert.equal(afterInterruptedMove.progression.xp, 40, "unconfirmed request must not award XP");
    assert(afterInterruptedMove.getCalls > initial.getCalls, "failed submission should refresh the authoritative assignment");
    console.log("PASS move request error restores the server position and tells the user it was not confirmed");

    const readsBeforeOfflineRetry = afterInterruptedMove.getCalls;
    await page.evaluate(() => window.__dailyPuzzleBrowserFixture.failNextDailyRead());
    await page.locator("#realPuzzleRestart").click();
    await page.waitForFunction((count) => window.__dailyPuzzleBrowserFixture.snapshot().getCalls > count
      && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Failed"
      && document.getElementById("realPuzzleFeedback")?.textContent === "Today's verified puzzle is unavailable. Try again.", readsBeforeOfflineRetry, { timeout: 8000 });
    const afterFailedRefresh = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(afterFailedRefresh.daily.attempts, 0);
    assert.equal(afterFailedRefresh.progression.xp, 40);
    const readsBeforeRecoveryRetry = afterFailedRefresh.getCalls;
    await page.locator("#realPuzzleRestart").click();
    await page.waitForFunction((count) => window.__dailyPuzzleBrowserFixture.snapshot().getCalls > count
      && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn", readsBeforeRecoveryRetry, { timeout: 8000 });
    const afterRecoveryRetry = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(afterRecoveryRetry.daily.revision, 0);
    assert.equal(afterRecoveryRetry.daily.attempts, 0);
    assert.equal(afterRecoveryRetry.progression.xp, 40);
    console.log("PASS failed Daily refresh shows an unavailable state and retry reconnects without replaying a move");

    await playUci(page, seed.wrongMove);
    try {
      await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn"
        && document.getElementById("realPuzzleFeedback")?.textContent?.startsWith("Not the server-verified move"), null, { timeout: 8000 });
    } catch (error) {
      const state = await page.evaluate(() => ({
        phase: document.getElementById("realPuzzles")?.dataset.puzzlePhase || "",
        feedback: document.getElementById("realPuzzleFeedback")?.textContent || "",
        selected: document.querySelector("#realPuzzleBoard [data-square].selected")?.dataset.square || "",
        fixture: window.__dailyPuzzleBrowserFixture.snapshot()
      }));
      throw new Error(`${error.message} Daily wrong-move state: ${JSON.stringify(state)}`, { cause: error });
    }
    const afterWrong = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(afterWrong.daily.revision, 1);
    assert.equal(afterWrong.daily.fen, seed.fen, "wrong move must restore the last server-confirmed position");
    assert.equal(afterWrong.daily.attempts, 1);
    assert.equal(afterWrong.daily.failedAttempts, 1);
    assert.equal(afterWrong.progression.xp, 40, "failed move must not award XP");
    assert.equal(afterWrong.progression.dailyGoals.puzzles, 0, "failed move must not count as a completed Daily");
    assert.equal(afterWrong.submissions.at(-1).uci, seed.wrongMove);
    const rejectedBoard = await page.locator("#realPuzzleBoard").evaluate((board) => Object.fromEntries(
      [...board.querySelectorAll("[data-square]")].map((square) => [square.dataset.square, square.dataset.pieceKey || ""])
    ));
    assert.ok(rejectedBoard.f7.endsWith(":wq"), "rejected move must visibly restore the white queen to f7");
    assert.ok(rejectedBoard.h8.endsWith(":bk"), "rejected move must visibly restore the black king to h8");
    assert.equal(rejectedBoard.e8, "empty", "rejected move must visibly clear its optimistic destination");
    await page.waitForFunction(() => document.querySelector("#realPuzzleBoard")?.closest(".puzzle-board-wrap")?.classList.contains("is-wrong"), null, { timeout: 2000 });
    assertNoPrivateDailyData(afterWrong, "wrong-move response");
    console.log("PASS rejected move visibly restores the confirmed board, keeps rejection feedback, increments only failure state, and awards no XP");

    const readsBeforeRetry = afterWrong.getCalls;
    await page.locator("#realPuzzleRestart").click();
    await page.waitForFunction((count) => window.__dailyPuzzleBrowserFixture.snapshot().getCalls > count
      && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn", readsBeforeRetry, { timeout: 8000 });
    const afterRetry = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(afterRetry.daily.revision, 1, "retry must rehydrate the authoritative revision, not reset it locally");
    assert.equal(afterRetry.daily.failedAttempts, 1, "retry must preserve server-owned failed attempts");
    assert.equal(afterRetry.daily.fen, seed.fen, "retry must rehydrate the confirmed position");
    console.log("PASS Daily retry refreshes the assignment from its authoritative snapshot");

    await playUciByKeyboard(page, seed.solution[0]);
    try {
      await waitForDaily(page, "Completed");
    } catch (error) {
      const state = await page.evaluate(() => ({
        phase: document.getElementById("realPuzzles")?.dataset.puzzlePhase || "",
        loading: document.getElementById("realPuzzles")?.dataset.loading || "",
        feedback: document.getElementById("realPuzzleFeedback")?.textContent || "",
        fixture: window.__dailyPuzzleBrowserFixture.snapshot()
      }));
      throw new Error(`${error.message} Daily completion state: ${JSON.stringify(state)}`, { cause: error });
    }
    const afterComplete = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(afterComplete.daily.completed, true);
    assert.equal(afterComplete.daily.revision, 2);
    assert.equal(afterComplete.daily.fen, seed.terminalFen);
    assert.equal(afterComplete.progression.xp, 50, "completion XP must arrive only in the authoritative response");
    assert.equal(afterComplete.progression.dailyPuzzleCompleted, true);
    assert.equal(afterComplete.progression.dailyGoals.puzzles, 1);
    const completedBoard = await page.locator("#realPuzzleBoard").evaluate((board) => Object.fromEntries(
      [...board.querySelectorAll("[data-square]")].map((square) => [square.dataset.square, square.dataset.pieceKey || ""])
    ));
    assert.ok(completedBoard.g7.endsWith(":wq"), "completed position must visibly place the queen on g7");
    assert.ok(completedBoard.h8.endsWith(":bk"), "completed position must visibly preserve the black king on h8");
    assert.match(await page.locator("#realPuzzleFeedback").textContent(), /Daily Puzzle complete\. Your progress is saved/i);
    assert.equal(await page.locator("#realPuzzleNext").isDisabled(), true, "completed Daily cannot advance to another assignment");
    assertNoPrivateDailyData(afterComplete, "completion response");
    const completedSubmissions = afterComplete.submissions.length;
    console.log("PASS correct move completes once, adopts canonical progression, and presents the saved completion state");

    const readsBeforeCompletedRetry = afterComplete.getCalls;
    await page.locator("#realPuzzleRestart").click();
    await page.waitForFunction((count) => window.__dailyPuzzleBrowserFixture.snapshot().getCalls > count
      && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed", readsBeforeCompletedRetry, { timeout: 8000 });
    assert.equal((await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot())).submissions.length, completedSubmissions,
      "refreshing a completed Daily must not submit or replay the move");
    console.log("PASS refresh after completion preserves the completed Daily without replaying it");

    await page.evaluate(() => window.__dailyPuzzleBrowserFixture.switchAccount("B"));
    try {
      await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated"
        && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn"
        && document.querySelector('[data-real-mode="Trainer"]')?.getAttribute("aria-pressed") === "true"
        && document.getElementById("realPuzzleAccuracy")?.textContent !== "Server verified", null, { timeout: 12000 });
    } catch (error) {
      const state = await page.evaluate(() => ({
        auth: document.documentElement.dataset.authState || "",
        phase: document.getElementById("realPuzzles")?.dataset.puzzlePhase || "",
        solved: document.getElementById("realPuzzleSolved")?.textContent || "",
        accountName: document.getElementById("authAccountName")?.textContent || "",
        dailyPressed: document.querySelector('[data-real-mode="Daily"]')?.getAttribute("aria-pressed") || "",
        trainerPressed: document.querySelector('[data-real-mode="Trainer"]')?.getAttribute("aria-pressed") || "",
        fixture: window.__dailyPuzzleBrowserFixture.snapshot()
      }));
      state.errors = pageErrors;
      throw new Error(`${error.message} Account A→B state: ${JSON.stringify(state)}`, { cause: error });
    }
    const accountB = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(accountB.account, "B");
    assert.match(await page.locator("#realPuzzleSolved").textContent(), /^\d+\/\d+$/, "Account B's Trainer view must replace Account A's completed Daily board");
    assert.equal(accountB.progression.xp, 24, "Account B must not inherit Account A's completion XP");
    console.log("PASS A→B switch replaces the completed Daily board with Account B's saved Trainer view");

    const readsBeforeAccountBDaily = accountB.getCalls;
    await page.locator('[data-real-mode="Daily"]').click();
    await page.waitForFunction((count) => window.__dailyPuzzleBrowserFixture.snapshot().getCalls > count
      && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn"
      && document.getElementById("realPuzzleSolved")?.textContent?.trim() === "2 attempts", readsBeforeAccountBDaily, { timeout: 12000 });
    const accountBDaily = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(accountBDaily.daily.assignmentId, "fixture-daily-b");
    assert.equal(accountBDaily.daily.revision, 2);
    assert.equal(accountBDaily.daily.attempts, 2);
    assertNoPrivateDailyData(accountBDaily, "Account B Daily response");
    console.log("PASS Account B's Daily opens its own server assignment and progression");

    for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(150);
      const geometry = await page.evaluate(() => {
        const board = document.getElementById("realPuzzleBoard");
        const stage = board?.parentElement;
        const boardRect = board?.getBoundingClientRect();
        const stageRect = stage?.getBoundingClientRect();
        const retry = document.getElementById("realPuzzleRestart")?.getBoundingClientRect();
        return {
          viewport: window.innerWidth,
          pageWidth: document.documentElement.scrollWidth,
          board: boardRect ? { left: boardRect.left, right: boardRect.right, width: boardRect.width } : null,
          stageWidth: stageRect?.width || 0,
          retry: retry ? { width: retry.width, height: retry.height } : null
        };
      });
      assert(geometry.board && geometry.stageWidth > 0, `Daily board must remain mounted at ${viewport.width}px.`);
      assert(geometry.board.width <= geometry.stageWidth + 1, `Daily board exceeds its stage at ${viewport.width}px: ${JSON.stringify(geometry)}.`);
      assert(geometry.board.left >= -1 && geometry.board.right <= viewport.width + 1,
        `Daily board clips outside the viewport at ${viewport.width}px: ${JSON.stringify(geometry)}.`);
      assert(geometry.pageWidth <= viewport.width + 1, `Authenticated Daily page overflows horizontally at ${viewport.width}px: ${JSON.stringify(geometry)}.`);
      assert(geometry.retry && geometry.retry.width >= 43.5 && geometry.retry.height >= 43.5,
        `Daily retry must remain a touch-sized target at ${viewport.width}px: ${JSON.stringify(geometry)}.`);
    }
    await playUciByTouch(page, seed.wrongMove);
    await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn"
      && document.getElementById("realPuzzleFeedback")?.textContent?.startsWith("Not the server-verified move"), null, { timeout: 8000 });
    const accountBTouchMove = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(accountBTouchMove.daily.revision, 3);
    assert.equal(accountBTouchMove.daily.failedAttempts, 2);
    assert.equal(accountBTouchMove.daily.fen, seed.fen);
    assert.equal(accountBTouchMove.progression.xp, 24, "touch rejection must not award XP");
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log("PASS authenticated Daily board fits at 390px and 320px; keyboard completion and touch rejection work");

    await page.evaluate(() => window.__dailyPuzzleBrowserFixture.holdNextSubmission());
    await playUci(page, seed.solution[0]);
    await page.waitForFunction(() => window.__dailyPuzzleBrowserFixture.snapshot().pendingSubmission?.account === "B", null, { timeout: 5000 });
    const delayedAccountB = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(delayedAccountB.daily.completed, true);
    assert.equal(delayedAccountB.progression.xp, 34);

    await page.evaluate(() => window.__dailyPuzzleBrowserFixture.switchAccount("A"));
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated"
      && document.getElementById("authAccountName")?.textContent?.trim() === "daily_fixture_a", null, { timeout: 12000 });
    const accountAReadsBeforeDaily = (await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot())).getCalls;
    await page.locator('[data-real-mode="Daily"]').click();
    await page.waitForFunction((count) => window.__dailyPuzzleBrowserFixture.snapshot().getCalls > count
      && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed"
      && document.getElementById("realPuzzleSolved")?.textContent?.trim() === "Complete", accountAReadsBeforeDaily, { timeout: 12000 });
    const accountAAgain = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(accountAAgain.account, "A");
    assert.equal(accountAAgain.daily.assignmentId, "fixture-daily-a");
    assert.equal(accountAAgain.progression.xp, 50);
    assert.equal(accountAAgain.progression.dailyGoals.puzzles, 1);
    console.log("PASS B→A switch restores Account A's completed Daily before the delayed B response resolves");
    const accountAXpBeforeStaleResponse = await page.locator("#homeXp").textContent();
    assert.equal(accountAXpBeforeStaleResponse, "50 XP");

    assert.equal(await page.evaluate(() => window.__dailyPuzzleBrowserFixture.releasePendingSubmission()), true,
      "held Account B response should resolve so its stale client callback is exercised");
    await page.waitForFunction(() => window.__dailyPuzzleBrowserFixture.snapshot().pendingSubmission === null, null, { timeout: 3000 });
    await page.waitForTimeout(150);
    assert.equal((await page.locator("#authAccountName").textContent()).trim(), "daily_fixture_a");
    assert.equal(await page.locator("#homeXp").textContent(), accountAXpBeforeStaleResponse,
      "late Account B completion must not repaint Account A's canonical XP");
    const accountAAfterStaleResponse = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(accountAAfterStaleResponse.account, "A");
    assert.equal(accountAAfterStaleResponse.daily.assignmentId, "fixture-daily-a");
    assert.equal(accountAAfterStaleResponse.progression.xp, 50);

    await page.evaluate(() => window.__dailyPuzzleBrowserFixture.switchAccount("B"));
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated"
      && document.getElementById("authAccountName")?.textContent?.trim() === "daily_fixture_b", null, { timeout: 12000 });
    const accountBReadsBeforeCompletedDaily = (await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot())).getCalls;
    await page.locator('[data-real-mode="Daily"]').click();
    await page.waitForFunction((count) => window.__dailyPuzzleBrowserFixture.snapshot().getCalls > count
      && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "Completed"
      && document.getElementById("realPuzzleSolved")?.textContent?.trim() === "Complete", accountBReadsBeforeCompletedDaily, { timeout: 12000 });
    const accountBAfterStaleResponse = await page.evaluate(() => window.__dailyPuzzleBrowserFixture.snapshot());
    assert.equal(accountBAfterStaleResponse.account, "B");
    assert.equal(accountBAfterStaleResponse.daily.assignmentId, "fixture-daily-b");
    assert.equal(accountBAfterStaleResponse.progression.xp, 34);
    assert.equal(await page.locator("#homeXp").textContent(), "34 XP");
    console.log("PASS delayed B completion response cannot repaint A; B's completion remains account-scoped on rehydrate");

    await page.evaluate(() => window.__dailyPuzzleBrowserFixture.switchAccount("A"));
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated"
      && document.getElementById("authAccountName")?.textContent?.trim() === "daily_fixture_a", null, { timeout: 12000 });
    await page.locator('[data-real-mode="Trainer"]').click();
    await page.waitForFunction(() => document.querySelector('[data-real-mode="Trainer"]')?.getAttribute("aria-pressed") === "true"
      && document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn", null, { timeout: 12000 });
    assert.notEqual(await page.locator("#realPuzzleAccuracy").textContent(), "Server verified",
      "switching back to Trainer should keep local practice available after Daily completion");
    assert.deepEqual(pageErrors, [], `Daily Puzzle browser acceptance raised uncaught JavaScript errors: ${JSON.stringify(pageErrors)}.`);
    console.log("PASS local Trainer remains available after the verified Daily flow");
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
