/*
 * Phase 8 local puzzle-training acceptance.
 *
 * This test serves only the repository checkout over loopback and blocks
 * external routes. It validates the learner-facing controls against the real
 * bundled puzzle collection; it never contacts Supabase or creates accounts.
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
const port = Number(process.env.PHASE8_PORT || 4308);
const baseUrl = `http://127.0.0.1:${port}`;
const label = String(process.env.PHASE8_CAPTURE_LABEL || "after").replace(/[^a-z0-9_-]/gi, "-");
const expectImproved = process.env.PHASE8_EXPECT_IMPROVED !== "0";
const output = path.join(root, "e2e-artifacts", "screenshots", "phase8");
const pageErrors = [];

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) return reject(new Error(`Phase 8 server exited before readiness (code=${server.exitCode}).`));
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => Date.now() - started > 15000
      ? reject(new Error("Phase 8 server did not become ready."))
      : setTimeout(check, 50);
    check();
  });
}

function assertStaticContracts() {
  const app = fs.readFileSync(path.join(sourceRoot, "assets", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(sourceRoot, "index.html"), "utf8");
  const catalog = JSON.parse(fs.readFileSync(path.join(sourceRoot, "data", "puzzles.json"), "utf8"));
  if (!expectImproved) {
    assert.doesNotMatch(html, /data-real-theme=/, "baseline unexpectedly has a real theme filter");
    return;
  }
  assert.match(html, /data-real-theme="fork"/, "Puzzle training must offer a Forks / double attacks filter.");
  assert.match(html, /data-real-theme="endgame"/, "Puzzle training must offer an Endgame tactics filter.");
  assert.match(html, /id="realPuzzleStorage"/, "Puzzle training must disclose where practice progress is stored.");
  assert.match(html, /id="realPuzzleReviewMissed"/, "Puzzle training must expose a missed-puzzle review control.");
  assert.match(html, /id="realPuzzleReplay">Show solution</, "Puzzle training must label its verified solution reveal clearly.");
  assert.match(app, /function matchesRealPuzzleThemeFilter\(/, "Theme filtering must be enforced by the collection query, not just the UI.");
  assert.match(app, /function reviewMissedRealPuzzles\(/, "Missed-puzzle review must have a dedicated local handler.");
  assert.match(app, /guestRealPuzzleStorageKey/, "Anonymous training state must remain separate from authenticated workspaces.");
  assert.match(app, /Final hint shown\. Use Show solution/, "Final hints must guide to a deliberate solution reveal instead of dumping raw UCI.");
  const tags = new Set((catalog.puzzles || []).flatMap((puzzle) => puzzle.themes || []).map((theme) => String(theme).replace(/[^a-z0-9]/gi, "").toLowerCase()));
  const requiredThemes = {
    fork: ["fork"], pin: ["pin"], skewer: ["skewer"], discovered: ["discoveredattack", "discoveredcheck"],
    defense: ["defensivemove"], mate: ["mate"], endgame: ["endgame"]
  };
  for (const [name, supportedTags] of Object.entries(requiredThemes)) {
    assert(supportedTags.some((tag) => tags.has(tag)), `bundled catalog does not contain verified ${name} content`);
  }
}

async function newPage(browser, viewport, hasTouch) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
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

async function openPuzzles(page) {
  await page.goto(`${baseUrl}/#puzzles`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const panel = document.getElementById("realPuzzles");
    return panel?.dataset.loading === "false" && document.querySelectorAll("#realPuzzleBoard [data-square]").length === 64;
  }, null, { timeout: 15000 });
}

async function playUci(page, uci) {
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  await page.locator(`#realPuzzleBoard [data-square="${from}"]`).click();
  await page.waitForFunction((square) => document.querySelector(`#realPuzzleBoard [data-square="${square}"]`)?.classList.contains("selected"), from, { timeout: 3000 });
  await page.locator(`#realPuzzleBoard [data-square="${to}"]`).click();
}

async function captureViewport(browser, name, viewport, hasTouch) {
  const { context, page } = await newPage(browser, viewport, hasTouch);
  try {
    await openPuzzles(page);
    const before = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      puzzleSource: document.getElementById("realPuzzleSource")?.textContent?.trim() || "",
      sourceVisible: (() => {
        const source = document.querySelector(".real-puzzle-source");
        return Boolean(source && !source.hidden && source.getClientRects().length);
      })(),
      themeFilters: [...document.querySelectorAll("[data-real-theme]")].map((button) => button.getAttribute("data-real-theme")),
      labels: [...document.querySelectorAll(".real-puzzle-stats span")].map((item) => item.textContent?.trim()),
      boardSquares: document.querySelectorAll("#realPuzzleBoard [data-square]").length,
      runtime: window.checkmatePuzzleRuntime || null
    }));
    assert.equal(before.boardSquares, 64, `${name}: puzzle board must render 64 squares.`);
    assert(before.scrollWidth <= before.viewport + 2, `${name}: puzzle view overflows horizontally.`);
    if (!expectImproved) {
      assert.equal(before.themeFilters.length, 0, `${name}: baseline unexpectedly exposes theme filters.`);
      await page.screenshot({ path: path.join(output, `${label}-${name}.png`), fullPage: false });
      return { name, before };
    }

    assert(before.sourceVisible, `${name}: provenance and local-storage status must be visible.`);
    assert.match(before.puzzleSource, /Lichess|built-in/i, `${name}: source provenance is not explained.`);
    assert(before.labels.includes("Practice score"), `${name}: local practice score is still presented as a puzzle rating.`);
    assert(before.labels.includes("Practice rewards"), `${name}: local rewards are not labelled as local practice data.`);
    assert.equal(before.themeFilters.length, 8, `${name}: expected the eight verified tactical focus filters.`);

    await page.locator('[data-real-theme="fork"]').click();
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-real-theme="fork"]');
      const runtime = window.checkmatePuzzleRuntime || {};
      return button?.getAttribute("aria-pressed") === "true" && Array.isArray(runtime.themes)
        && runtime.themes.some((theme) => String(theme).toLowerCase().includes("fork"));
    }, null, { timeout: 8000 });
    const filtered = await page.evaluate(() => ({
      runtime: window.checkmatePuzzleRuntime || null,
      storage: document.getElementById("realPuzzleStorage")?.textContent?.trim() || "",
      difficulty: document.getElementById("realPuzzleDifficulty")?.textContent?.trim() || ""
    }));
    assert.match(filtered.storage, /this device/i, `${name}: local and account-backed training progress are not distinguished.`);
    assert.match(filtered.difficulty, /source/i, `${name}: source difficulty rating is not labelled as source data.`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(output, `${label}-${name}.png`), fullPage: false });

    const hint = page.locator("#realPuzzleHintButton");
    await hint.click();
    await hint.click();
    await hint.click();
    const hinted = await page.evaluate(() => ({
      hint: document.getElementById("realPuzzleHint")?.textContent?.trim() || "",
      feedback: document.getElementById("realPuzzleFeedback")?.textContent?.trim() || ""
    }));
    assert(hinted.hint.length > 12, `${name}: progressive hints were not rendered.`);
    assert.match(hinted.feedback, /Final hint shown\. Use Show solution/i, `${name}: final hint did not guide to the solution reveal.`);
    assert.doesNotMatch(hinted.feedback, /Full line:/i, `${name}: final hint leaked raw UCI instead of a deliberate solution reveal.`);

    await page.locator("#realPuzzleReplay").click();
    await page.waitForFunction(() => /Solution shown\./i.test(document.getElementById("realPuzzleFeedback")?.textContent || ""), null, { timeout: 10000 });
    const shown = await page.evaluate(() => ({
      feedback: document.getElementById("realPuzzleFeedback")?.textContent?.trim() || "",
      moves: document.getElementById("realPuzzleMoves")?.textContent?.trim() || "",
      boardDisabled: [...document.querySelectorAll("#realPuzzleBoard [data-square]")].every((square) => square.disabled)
    }));
    assert(shown.moves.length > 0, `${name}: solution reveal did not show a readable line.`);
    assert.equal(shown.boardDisabled, true, `${name}: solution replay must not allow puzzle moves.`);
    await page.screenshot({ path: path.join(output, `${label}-solution-${name}.png`), fullPage: false });

    // 000Pw is the first bundled fork puzzle. Its original first move is a
    // primer, so the player solves a genuine two-move continuation as Black.
    await page.locator("#realPuzzleRestart").click();
    await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn", null, { timeout: 5000 });
    await playUci(page, "g8h8");
    await page.waitForFunction(() => /Nice try\./i.test(document.getElementById("realPuzzleFeedback")?.textContent || ""), null, { timeout: 5000 });
    const rejected = await page.evaluate(() => ({
      feedback: document.getElementById("realPuzzleFeedback")?.textContent?.trim() || "",
      reviewDisabled: document.getElementById("realPuzzleReviewMissed")?.disabled,
      reviewLabel: document.getElementById("realPuzzleReviewMissed")?.textContent?.trim() || ""
    }));
    assert.equal(rejected.reviewDisabled, false, `${name}: an incorrect legal move must enter the local review queue.`);
    assert.match(rejected.reviewLabel, /\(1\)/, `${name}: missed-puzzle review count was not updated.`);
    const savedBeforeReload = await page.evaluate(() => localStorage.getItem("checkmateQuest.guestRealPuzzles.v1") || "");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => {
      const panel = document.getElementById("realPuzzles");
      return panel?.dataset.loading === "false" && document.querySelectorAll("#realPuzzleBoard [data-square]").length === 64;
    }, null, { timeout: 15000 });
    const restored = await page.evaluate(() => ({
      focusPressed: document.querySelector('[data-real-theme="fork"]')?.getAttribute("aria-pressed") || "",
      reviewLabel: document.getElementById("realPuzzleReviewMissed")?.textContent?.trim() || "",
      reviewDisabled: document.getElementById("realPuzzleReviewMissed")?.disabled,
      runtime: window.checkmatePuzzleRuntime || null,
      saved: localStorage.getItem("checkmateQuest.guestRealPuzzles.v1") || ""
    }));
    assert.equal(restored.focusPressed, "true", `${name}: focus theme did not persist on this device. Before: ${savedBeforeReload}; after: ${JSON.stringify(restored)}`);
    assert.equal(restored.reviewDisabled, false, `${name}: missed-puzzle review did not persist on this device.`);
    assert.match(restored.reviewLabel, /\(1\)/, `${name}: persisted missed-puzzle review count was lost.`);
    await page.locator("#realPuzzleReviewMissed").click();
    await page.waitForFunction(() => /Review mode:/i.test(document.getElementById("realPuzzleFeedback")?.textContent || ""), null, { timeout: 5000 });
    await page.locator("#realPuzzleRestart").click();
    await page.waitForFunction(() => document.getElementById("realPuzzles")?.dataset.puzzlePhase === "PlayerTurn", null, { timeout: 5000 });
    await playUci(page, "d4e2");
    await page.waitForFunction(() => /Your turn\.|Solved in/i.test(document.getElementById("realPuzzleFeedback")?.textContent || ""), null, { timeout: 5000 });
    await playUci(page, "e2c3");
    await page.waitForFunction(() => /Solved in/i.test(document.getElementById("realPuzzleFeedback")?.textContent || ""), null, { timeout: 5000 });
    const solved = await page.evaluate(() => ({
      feedback: document.getElementById("realPuzzleFeedback")?.textContent?.trim() || "",
      moves: document.getElementById("realPuzzleMoves")?.textContent?.trim() || "",
      phase: document.getElementById("realPuzzles")?.dataset.puzzlePhase || ""
    }));
    assert.match(solved.moves, /Ne2\+.*Kf1.*Nxc3/i, `${name}: multi-move local puzzle did not preserve the real SAN line.`);
    assert.equal(solved.phase, "Completed", `${name}: solved puzzle did not reach a completed state.`);
    return { name, before, filtered, hinted, shown, rejected, restored, solved };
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
    assert.equal(pageErrors.length, 0, `browser errors: ${pageErrors.join(" | ")}`);
    fs.writeFileSync(path.join(output, `${label}-metrics.json`), `${JSON.stringify({ results }, null, 2)}\n`);
    console.log(`PASS Phase 8 training ${JSON.stringify({ results })}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
