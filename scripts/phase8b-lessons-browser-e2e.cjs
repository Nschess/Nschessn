/*
 * Phase 8B local interactive-lesson acceptance.
 *
 * Serves the current checkout only over loopback and blocks every external
 * request. It exercises the real lesson board and anonymous local storage;
 * it never creates an account or contacts Supabase.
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
const port = Number(process.env.PHASE8B_PORT || 4309);
const baseUrl = `http://127.0.0.1:${port}`;
const label = String(process.env.PHASE8B_CAPTURE_LABEL || "after").replace(/[^a-z0-9_-]/gi, "-");
const expectImproved = process.env.PHASE8B_EXPECT_IMPROVED !== "0";
const output = path.join(root, "e2e-artifacts", "screenshots", "phase8b");
const pageErrors = [];

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) return reject(new Error(`Phase 8B server exited before readiness (code=${server.exitCode}).`));
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => Date.now() - started > 15000
      ? reject(new Error("Phase 8B server did not become ready."))
      : setTimeout(check, 50);
    check();
  });
}

function assertStaticContracts() {
  const app = fs.readFileSync(path.join(sourceRoot, "assets", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(sourceRoot, "index.html"), "utf8");
  if (!expectImproved) {
    assert.doesNotMatch(html, /id="tutorialPathTabs"/, "baseline unexpectedly contains learning-path controls");
    return;
  }
  assert.match(html, /id="tutorialPathTabs"/, "Interactive lessons need explicit learning-path controls.");
  assert.match(html, /id="tutorialObjective"/, "Interactive lessons need a visible objective panel.");
  assert.match(html, /id="tutorialContinue"/, "Interactive lessons need a continue-learning control.");
  assert.match(html, /id="tutorialReview"/, "Interactive lessons need a missed-exercise review control.");
  assert.match(app, /guestBeginnerTutorialStorageKey/, "Anonymous lesson progress must be isolated from account workspaces.");
  assert.match(app, /function getTutorialPathLessonIndexes\(/, "Learning-path filtering must be driven by a deterministic catalog mapping.");
  assert.match(app, /function getTutorialHintMessage\(/, "Hints must progress without revealing the answer immediately.");
  assert.match(app, /function recordTutorialMiss\(/, "Incorrect lesson work must be recorded for review.");
  assert.match(app, /catalog-verified line/i, "The client must disclose its catalog-verified lesson-line policy.");
  assert.match(app, /function getBeginnerTutorialStorageKey\(\)\s*\{\s*return activeAccountWorkspaceId \? beginnerTutorialStorageKey : guestBeginnerTutorialStorageKey;/, "Lesson storage must select the authenticated workspace only after identity is available.");
  const accountWorkspaceDefinition = app.slice(0, app.indexOf("const accountSessionWorkspaceKeys"));
  assert.doesNotMatch(accountWorkspaceDefinition, /checkmateQuest\.guestBeginnerTutorial\.v1/, "Guest lesson state must never become an account-workspace key.");
}

async function newPage(browser, viewport, hasTouch) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
      if (!localStorage.getItem("checkmateQuest.guestBeginnerTutorial.v1")) {
        localStorage.setItem("checkmateQuest.guestBeginnerTutorial.v1", JSON.stringify({
          current: 0, path: "beginner", completed: [], missed: [], achievements: [], rewarded: [],
          voice: false, coords: true, flipped: false
        }));
      }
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

async function openTutorial(page) {
  await page.goto(`${baseUrl}/#tutorial`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelectorAll("#tutorialBoard [data-square]").length === 64, null, { timeout: 15000 });
}

async function clickMove(page, from, to) {
  await page.locator(`#tutorialBoard [data-square="${from}"]`).click();
  await page.waitForFunction((square) => document.querySelector(`#tutorialBoard [data-square="${square}"]`)?.classList.contains("is-selected"), from, { timeout: 4000 });
  await page.locator(`#tutorialBoard [data-square="${to}"]`).click();
}

async function openLesson(page, title) {
  await page.locator("#tutorialLessonList button", { hasText: title }).click();
  await page.waitForFunction((expected) => document.getElementById("tutorialLessonTitle")?.textContent?.trim() === expected, title, { timeout: 5000 });
}

async function captureViewport(browser, name, viewport, hasTouch) {
  const { context, page } = await newPage(browser, viewport, hasTouch);
  try {
    await openTutorial(page);
    const baseline = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      squares: document.querySelectorAll("#tutorialBoard [data-square]").length,
      lessonCount: document.querySelectorAll("#tutorialLessonList button").length,
      title: document.getElementById("tutorialLessonTitle")?.textContent?.trim() || ""
    }));
    assert.equal(baseline.squares, 64, `${name}: lesson board must have 64 squares.`);
    assert(baseline.width <= baseline.viewport + 2, `${name}: tutorial view must not overflow horizontally.`);
    if (!expectImproved) {
      await page.screenshot({ path: path.join(output, `${label}-${name}.png`), fullPage: false });
      return { name, baseline };
    }

    const improved = await page.evaluate(() => ({
      pathButtons: [...document.querySelectorAll("#tutorialPathTabs [data-tutorial-path]")].map((button) => button.dataset.tutorialPath),
      objective: document.getElementById("tutorialObjective")?.textContent?.trim() || "",
      scope: document.getElementById("tutorialProgressScope")?.textContent?.trim() || "",
      continueText: document.getElementById("tutorialContinue")?.textContent?.trim() || "",
      reviewText: document.getElementById("tutorialReview")?.textContent?.trim() || "",
      firstRailCount: document.querySelectorAll("#tutorialLessonList button").length
    }));
    assert.deepEqual(improved.pathButtons, ["beginner", "intermediate", "advanced"], `${name}: learning paths are incomplete.`);
    assert.match(improved.objective, /Objective/i, `${name}: objective is not visible.`);
    assert.match(improved.scope, /this device/i, `${name}: lesson progress storage scope is not disclosed.`);
    assert.match(improved.continueText, /Continue/i, `${name}: continue-learning control is absent.`);
    assert.match(improved.reviewText, /Review/i, `${name}: missed-review control is absent.`);
    assert(improved.firstRailCount > 0 && improved.firstRailCount < 68, `${name}: the active path did not filter the 68-lesson catalog.`);
    await page.evaluate(() => document.getElementById("tutorial")?.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: path.join(output, `${label}-overview-${name}.png`), fullPage: false });

    await page.locator('[data-tutorial-path="intermediate"]').click();
    await page.waitForFunction(() => document.querySelector('[data-tutorial-path="intermediate"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 4000 });
    const intermediate = await page.evaluate(() => ({
      rail: document.querySelectorAll("#tutorialLessonList button").length,
      progress: document.getElementById("tutorialProgressText")?.textContent?.trim() || "",
      title: document.getElementById("tutorialLessonTitle")?.textContent?.trim() || ""
    }));
    assert(intermediate.rail > 0, `${name}: intermediate path has no verified lessons.`);
    assert.match(intermediate.progress, /Intermediate path/i, `${name}: path-specific progress is not shown.`);
    await page.locator('[data-tutorial-path="beginner"]').click();
    await page.waitForFunction(() => document.querySelector('[data-tutorial-path="beginner"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 4000 });

    // The first beginner lesson's e3 is legal but not its catalog-verified e4.
    await clickMove(page, "e2", "e3");
    await page.waitForFunction(() => /objective|practice/i.test(document.getElementById("tutorialCoach")?.textContent || ""), null, { timeout: 4000 });
    const missed = await page.evaluate(() => ({
      coach: document.getElementById("tutorialCoach")?.textContent?.trim() || "",
      review: document.getElementById("tutorialReview")?.textContent?.trim() || "",
      disabled: document.getElementById("tutorialReview")?.disabled
    }));
    assert.match(missed.coach, /catalog-verified|objective/i, `${name}: incorrect legal move did not receive contextual guidance.`);
    assert.equal(missed.disabled, false, `${name}: incorrect work did not enter the review queue.`);
    assert.match(missed.review, /\(1\)/, `${name}: review queue count was not shown.`);

    await page.locator("#tutorialHint").click();
    const firstHint = await page.locator("#tutorialCoach").textContent();
    assert.doesNotMatch(firstHint || "", /e4/i, `${name}: first hint reveals the answer too early.`);
    await page.locator("#tutorialHint").click();
    const secondHint = await page.locator("#tutorialCoach").textContent();
    assert.match(secondHint || "", /e2/i, `${name}: second hint should identify the starting piece.`);
    await page.locator("#tutorialHint").click();
    const finalHint = await page.locator("#tutorialCoach").textContent();
    assert.match(finalHint || "", /e4/i, `${name}: final hint should identify the target after progressive coaching.`);

    const storedBeforeReload = await page.evaluate(() => localStorage.getItem("checkmateQuest.guestBeginnerTutorial.v1") || "");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.querySelectorAll("#tutorialBoard [data-square]").length === 64, null, { timeout: 15000 });
    const restored = await page.evaluate(() => ({
      path: document.querySelector('[data-tutorial-path="beginner"]')?.getAttribute("aria-pressed") || "",
      review: document.getElementById("tutorialReview")?.textContent?.trim() || "",
      stored: localStorage.getItem("checkmateQuest.guestBeginnerTutorial.v1") || "",
      accountScoped: localStorage.getItem("checkmateQuest.beginnerTutorial.v1") || ""
    }));
    assert.equal(restored.path, "true", `${name}: anonymous lesson path did not survive reload.`);
    assert.match(restored.review, /\(1\)/, `${name}: anonymous missed-exercise state did not survive reload.`);
    assert.notEqual(restored.stored, "", `${name}: guest state was not saved.`);
    assert.equal(restored.accountScoped, "", `${name}: anonymous lesson state leaked into account-scoped storage.`);

    // The original lesson catalog's special-rule positions must still execute
    // through the same rules engine after the new path and storage layer.
    await openLesson(page, "Castle The King");
    await clickMove(page, "e1", "g1");
    await page.waitForFunction(() => /Practice step 2/i.test(document.getElementById("tutorialStepProgress")?.textContent || ""), null, { timeout: 4000 });
    const castle = await page.evaluate(() => ({
      e1: document.querySelector('#tutorialBoard [data-square="e1"]')?.getAttribute("aria-label") || "",
      f1: document.querySelector('#tutorialBoard [data-square="f1"]')?.getAttribute("aria-label") || "",
      g1: document.querySelector('#tutorialBoard [data-square="g1"]')?.getAttribute("aria-label") || ""
    }));
    assert.match(castle.e1, /empty/i, `${name}: castling must vacate e1.`);
    assert.match(castle.f1, /white rook/i, `${name}: castling must move the rook to f1.`);
    assert.match(castle.g1, /white king/i, `${name}: castling must move the king to g1.`);

    await openLesson(page, "En Passant Surprise");
    await clickMove(page, "e5", "d6");
    const enPassant = await page.evaluate(() => ({
      d5: document.querySelector('#tutorialBoard [data-square="d5"]')?.getAttribute("aria-label") || "",
      d6: document.querySelector('#tutorialBoard [data-square="d6"]')?.getAttribute("aria-label") || ""
    }));
    assert.match(enPassant.d5, /empty/i, `${name}: en passant must remove the passed pawn.`);
    assert.match(enPassant.d6, /white pawn/i, `${name}: en passant must place the pawn on d6.`);

    await openLesson(page, "Promotion Power");
    await clickMove(page, "a7", "a8");
    const promotion = await page.evaluate(() => document.querySelector('#tutorialBoard [data-square="a8"]')?.getAttribute("aria-label") || "");
    assert.match(promotion, /white queen/i, `${name}: promotion lesson must promote the pawn to the catalog-selected queen.`);

    await page.locator("#tutorialReview").click();
    await page.waitForFunction(() => /Reviewing/i.test(document.getElementById("tutorialCoach")?.textContent || ""), null, { timeout: 4000 });
    await clickMove(page, "e2", "e4");
    await page.waitForFunction(() => /Guided move 2\/3/i.test(document.getElementById("tutorialQuiz")?.textContent || ""), null, { timeout: 4000 });
    await clickMove(page, "g1", "f3");
    await page.waitForFunction(() => /Guided move 3\/3/i.test(document.getElementById("tutorialQuiz")?.textContent || ""), null, { timeout: 4000 });
    await clickMove(page, "f1", "c4");
    await page.waitForFunction(() => document.querySelectorAll("#tutorialQuiz button").length === 3, null, { timeout: 4000 });
    await page.locator("#tutorialQuiz button", { hasText: "Light square" }).click();
    await page.waitForFunction(() => document.getElementById("tutorialReview")?.disabled === true, null, { timeout: 4000 });
    const completed = await page.evaluate(() => ({
      review: document.getElementById("tutorialReview")?.textContent?.trim() || "",
      firstLesson: document.querySelector("#tutorialLessonList button")?.className || "",
      stored: localStorage.getItem("checkmateQuest.guestBeginnerTutorial.v1") || ""
    }));
    assert.match(completed.review, /\(0\)/, `${name}: finishing a reviewed lesson must clear its missed state.`);
    assert.match(completed.firstLesson, /is-complete/, `${name}: completed lesson is not shown as complete.`);
    assert.match(completed.stored, /"completed":\["setup"\]/, `${name}: completed guest lesson was not persisted.`);
    await page.screenshot({ path: path.join(output, `${label}-${name}.png`), fullPage: false });
    return { name, baseline, improved, intermediate, missed, firstHint, secondHint, finalHint, storedBeforeReload, restored, castle, enPassant, promotion, completed };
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
    console.log(`PASS Phase 8B interactive lessons ${JSON.stringify({ results })}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
