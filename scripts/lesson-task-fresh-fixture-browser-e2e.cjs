#!/usr/bin/env node
/*
 * Fresh-identity browser acceptance for the authenticated lesson-task pilot.
 *
 * Run only after `npm.cmd run test:environment` and with the explicit
 * --environment-preflighted acknowledgement. Dynamic identities are acquired
 * through e2e-fixtures.cjs and are deleted only after ownership revalidation.
 */
const path = require("path");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { assertApprovedE2EProject } = require("./e2e-config.cjs");
const { loadPublicEnvironment, requiredConfiguration } = require("./test-environment.cjs");
const { startE2EServer } = require("./e2e-local-server.cjs");
const {
  approvedProjectRef,
  makeRunId,
  getFixtureConfiguration,
  acquireDisposableFixture,
  releaseDisposableFixture,
  cleanupOwnedFixtures
} = require("./e2e-fixtures.cjs");

const execute = process.argv.includes("--execute");
const required = process.argv.includes("--required");
const preflighted = process.argv.includes("--environment-preflighted");
const root = path.resolve(__dirname, "..");
let failures = 0;

function report(kind, name, detail = "") { console.log(`${kind.padEnd(11)} ${name}${detail ? ` — ${detail}` : ""}`); }
function pass(name, detail = "") { report("PASS", name, detail); }
function fail(name, detail = "") { failures += 1; report("FAIL", name, detail); }
function assertCondition(condition, name, detail = "") { if (condition) pass(name, detail); else fail(name, detail); }

const pilot = {
  lessonId: "setup",
  title: "Set Up The Kingdom",
  initialFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  line: [["e2", "e4"], ["g1", "f3"], ["f1", "c4"]]
};

function projection(task) {
  const value = task || {};
  return {
    assignmentId: String(value.assignmentId || ""),
    lessonId: String(value.lessonId || ""),
    fen: String(value.fen || ""),
    state: String(value.state || ""),
    revision: Number(value.revision || 0),
    attempts: Number(value.attempts || 0),
    wrongAttempts: Number(value.wrongAttempts || 0),
    completed: Boolean(value.completed),
    rewarded: Boolean(value.rewarded)
  };
}

function numberAt(value, pathName) {
  const result = pathName.split(".").reduce((current, key) => current?.[key], value);
  return Number.isFinite(Number(result)) ? Number(result) : null;
}

function xpFromProgression(value) {
  return numberAt(value, "xp") ?? numberAt(value, "progression.xp");
}

async function waitForTraffic(traffic, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = [...traffic].reverse().find(predicate);
    if (found) return found.body;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

function captureTraffic(page) {
  const traffic = [];
  page.on("request", (request) => {
    const match = request.url().match(/\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (!match) return;
    let body = {};
    try { body = request.postDataJSON() || {}; } catch {}
    traffic.push({ kind: "request", rpc: match[1], body });
  });
  page.on("response", async (response) => {
    const match = response.url().match(/\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (!match) return;
    let body = null;
    try { body = await response.json(); } catch {}
    traffic.push({ kind: "response", rpc: match[1], status: response.status(), body });
  });
  return traffic;
}

async function login(page, configuration, fixture, traffic = []) {
  await page.goto(`${configuration.baseUrl}#login`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-auth-tab="login"]').click();
  await page.locator("#authLoginEmail").fill(fixture.email);
  await page.locator("#authLoginPassword").fill(fixture.password);
  await page.locator("#authLoginForm button[type=submit]").click();
  await page.locator("#authAccountPanel").waitFor({ state: "visible", timeout: 20000 });
  // The account panel becomes visible at the beginning of the auth transition;
  // wait for the application-level authenticated state before opening a pilot.
  await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 20000 });
  // The authenticated profile and canonical progression request are part of
  // the same ownership transition. Do not open a pilot while that transition
  // is still publishing its first snapshot.
  await waitForTraffic(traffic, (entry) => entry.kind === "response" && entry.rpc === "get_player_progression", 20000);
  await page.waitForTimeout(750);
  pass(`${fixture.purpose} authenticated`);
}

async function openPilot(page, configuration, traffic) {
  traffic.length = 0;
  await page.goto(`${configuration.baseUrl}#tutorial`, { waitUntil: "domcontentloaded" });
  await page.locator("#tutorialLessonList button").first().waitFor({ state: "visible", timeout: 20000 });
  await page.locator("#tutorialLessonList button", { hasText: pilot.title }).first().click();
  const task = await waitForTraffic(traffic, (entry) => entry.kind === "response"
    && entry.rpc === "get_lesson_task" && entry.body?.lessonId === pilot.lessonId && entry.body?.assignmentId);
  if (!task) {
    const observed = traffic.filter((entry) => entry.rpc === "get_lesson_task").slice(-10).map((entry) => ({
      kind: entry.kind,
      status: entry.status,
      keys: entry.body && typeof entry.body === "object" ? Object.keys(entry.body) : [],
      lessonId: entry.body?.lessonId || entry.body?.lesson_id || "",
      assignmentId: entry.body?.assignmentId ? "present" : "",
      state: entry.body?.state || "",
      revision: entry.body?.revision,
      error: entry.body?.message || entry.body?.error || entry.body?.code || ""
    }));
    throw new Error(`fresh pilot RPC was not observed with an assignment (${JSON.stringify(observed)})`);
  }
  await page.locator("#tutorialBoard").waitFor({ state: "visible", timeout: 20000 });
  try {
    await page.waitForFunction(() => {
      const coach = document.getElementById("tutorialCoach")?.textContent || "";
      return document.querySelectorAll("#tutorialBoard button[data-square]").length === 64
        && !/loading|could not load/i.test(coach);
    }, null, { timeout: 20000 });
  } catch (error) {
    // A route/auth transition can legitimately leave the first render in its
    // loading shell even after the RPC has returned. Re-selecting the same
    // lesson is the product's normal authoritative rehydration action; do it
    // once before treating the browser run as failed.
    await page.locator("#tutorialLessonList button", { hasText: pilot.title }).first().click().catch(() => {});
    try {
      await page.waitForFunction(() => {
        const coach = document.getElementById("tutorialCoach")?.textContent || "";
        return document.querySelectorAll("#tutorialBoard button[data-square]").length === 64
          && !/loading|could not load/i.test(coach);
      }, null, { timeout: 10000 });
      return traffic.slice().reverse().find((entry) => entry.kind === "response" && entry.rpc === "get_lesson_task" && entry.body?.assignmentId)?.body || task;
    } catch {}
    throw new Error(`pilot board did not become interactive (${JSON.stringify({
      url: page.url(),
      task: { lessonId: task?.lessonId || "", assignmentId: task?.assignmentId ? "present" : "", state: task?.state || "", revision: task?.revision, completed: task?.completed, fenLength: String(task?.fen || "").length },
      observed: traffic.filter((entry) => entry.rpc === "get_lesson_task").slice(-10).map((entry) => ({ kind: entry.kind, status: entry.status, lessonId: entry.body?.lessonId || entry.body?.lesson_id || "", assignmentId: entry.body?.assignmentId ? "present" : "", state: entry.body?.state || "", revision: entry.body?.revision })),
      coach: await page.locator("#tutorialCoach").textContent().catch(() => ""),
      reward: await page.locator("#tutorialReward").textContent().catch(() => ""),
      progress: await page.locator("#tutorialProgressText").textContent().catch(() => ""),
      authState: await page.evaluate(() => document.documentElement.dataset.authState || "").catch(() => ""),
      accountPanel: await page.locator("#authAccountPanel").isVisible().catch(() => false),
      squares: await page.locator("#tutorialBoard button[data-square]").count().catch(() => 0),
      title: await page.locator("#tutorialLessonTitle").textContent().catch(() => "")
    })}): ${error.message}`);
  }
  return task;
}

async function clickMove(page, from, to) {
  await page.locator(`#tutorialBoard button[data-square="${from}"]`).click();
  await page.locator(`#tutorialBoard button[data-square="${to}"]`).click();
  await page.waitForTimeout(500);
}

async function submitMoveAndWait(page, traffic, from, to, previousResponses) {
  await clickMove(page, from, to);
  return waitForTraffic(traffic, (entry) => entry.kind === "response"
    && entry.rpc === "submit_lesson_task_move"
    && traffic.filter((candidate) => candidate.kind === "response" && candidate.rpc === "submit_lesson_task_move").indexOf(entry) >= previousResponses);
}

async function completeFreshPilot(page, configuration, traffic, fixture) {
  const beforeProgression = await waitForTraffic(traffic, (entry) => entry.kind === "response" && entry.rpc === "get_player_progression", 12000);
  const beforeXp = xpFromProgression(beforeProgression);
  const task = projection(await openPilot(page, configuration, traffic));
  assertCondition(task.lessonId === pilot.lessonId && task.assignmentId && task.fen === pilot.initialFen && !task.completed
    && task.attempts === 0 && task.wrongAttempts === 0 && task.revision === 0,
  "fresh pilot starts with untouched assignment", `${task.state}/r${task.revision}`);
  let submissionsBefore = traffic.filter((entry) => entry.kind === "response" && entry.rpc === "submit_lesson_task_move").length;
  let final = null;
  for (const [from, to] of pilot.line) {
    final = await submitMoveAndWait(page, traffic, from, to, submissionsBefore);
    if (!final) break;
    submissionsBefore += 1;
    if (final.completed) break;
  }
  const completed = projection(final);
  assertCondition(completed.completed && completed.rewarded && completed.revision === 3, "fresh pilot completes through server verifier", `r${completed.revision}`);
  const reward = await page.locator("#tutorialReward").textContent();
  const coach = await page.locator("#tutorialCoach").textContent();
  assertCondition(reward?.includes("Reward earned: +50 XP"), "fresh completion displays +50 XP immediately", reward || "");
  assertCondition(coach?.includes("+50 XP was awarded canonically"), "fresh completion displays canonical reward explanation", coach || "");
  const afterXp = xpFromProgression(final?.progression);
  assertCondition(beforeXp !== null && afterXp === beforeXp + 50, "fresh completion increases canonical XP exactly once", `${beforeXp}→${afterXp}`);

  traffic.length = 0;
  const reloaded = projection(await openPilot(page, configuration, traffic));
  assertCondition(reloaded.completed && reloaded.rewarded, "fresh completed pilot reloads from server state");
  const savedReward = await page.locator("#tutorialReward").textContent();
  assertCondition(savedReward?.includes("Already complete · reward saved"), "completed reload uses saved-reward presentation", savedReward || "");
  const replayBefore = traffic.filter((entry) => entry.kind === "request" && entry.rpc === "submit_lesson_task_move").length;
  await page.locator("#tutorialBoard button[data-square]").first().click();
  await page.waitForTimeout(400);
  const replayAfter = traffic.filter((entry) => entry.kind === "request" && entry.rpc === "submit_lesson_task_move").length;
  assertCondition(replayAfter === replayBefore, "completed pilot replay does not submit a second reward");
  return { assignmentId: completed.assignmentId, beforeXp, afterXp, fixture: fixture.email };
}

async function holdSubmitAndNavigate(page, traffic, destination) {
  let held = null;
  let response = null;
  let release;
  const releasePromise = new Promise((resolve) => { release = resolve; });
  await page.route("**/rest/v1/rpc/submit_lesson_task_move", async (route) => {
    try {
      if (held) return route.continue();
      held = route;
      response = await route.fetch();
      await releasePromise;
      await route.fulfill({ response });
    } catch {}
  });
  try {
    await clickMove(page, "e2", "e4");
    await page.waitForTimeout(150);
    await destination();
    release();
    await page.waitForTimeout(900);
    assertCondition(Boolean(held), "pending lesson submission was captured before navigation");
  } finally {
    release();
    await page.unroute("**/rest/v1/rpc/submit_lesson_task_move");
  }
}

async function runRace(page, configuration, traffic, fixture, mode) {
  await login(page, configuration, fixture, traffic);
  const initial = projection(await openPilot(page, configuration, traffic));
  assertCondition(!initial.completed && initial.fen === pilot.initialFen, `${mode} race has an untouched pilot assignment`);
  if (!initial.completed && initial.fen === pilot.initialFen) {
    if (mode === "Home") {
      await holdSubmitAndNavigate(page, traffic, async () => {
        await page.locator("[data-home-link]").first().click();
        await page.waitForTimeout(250);
      });
      assertCondition((await page.url()).endsWith("#top") && await page.locator("#homeSessionCard").isVisible()
        && !(await page.locator("#tutorial").isVisible()), "pending submit → Home keeps Home active");
    } else {
      await holdSubmitAndNavigate(page, traffic, async () => {
        await page.locator('[data-site-tab="puzzles"]').first().click();
        await page.locator("#puzzles-title").waitFor({ state: "visible", timeout: 10000 });
        await page.locator('[data-real-mode="Trainer"]').first().click();
      });
      const trainerState = {
        url: page.url(),
        puzzlesVisible: await page.locator("#puzzles-title").isVisible(),
        tutorialVisible: await page.locator("#tutorial").isVisible(),
        mode: await page.locator('[data-real-mode="Trainer"]').getAttribute("aria-pressed").catch(() => null)
      };
      assertCondition(new URL(trainerState.url).hash === "#puzzles"
        && trainerState.puzzlesVisible && !trainerState.tutorialVisible, "pending submit → Trainer keeps Trainer active", JSON.stringify(trainerState));
    }
    const reconciled = projection(await openPilot(page, configuration, traffic));
    assertCondition(reconciled.assignmentId === initial.assignmentId && reconciled.attempts === 1
      && reconciled.revision === 1 && !reconciled.completed, `${mode} race rehydrates authoritative persisted state`, `${reconciled.attempts}/r${reconciled.revision}`);
  }
}

async function run() {
  if (!execute) { report("NOT TESTABLE", "Fresh fixture browser acceptance", "inert; invoke with --execute --required --environment-preflighted"); return; }
  if (!required || !preflighted) throw new Error("Fresh fixture browser acceptance requires --required and --environment-preflighted after npm.cmd run test:environment.");
  const values = loadPublicEnvironment();
  const configuration = requiredConfiguration(values, { requireSecondary: true });
  const target = assertApprovedE2EProject({ E2E_SUPABASE_URL: configuration.supabaseUrl, E2E_BASE_URL: configuration.baseUrl });
  assertCondition(target.projectRef === approvedProjectRef, "approved fresh-fixture browser target", target.projectRef);
  if (target.projectRef !== approvedProjectRef) throw new Error("Approved E2E project mismatch; stopping before fixture creation.");
  const fixtureConfiguration = getFixtureConfiguration();
  const requestedRunId = String(process.env.NSCHESS_ACCEPTANCE_RUN_ID || "").trim();
  const runId = requestedRunId || makeRunId();
  const fixtures = [];
  const contexts = [];
  let server;
  let browser;
  try {
    const reclaimed = await cleanupOwnedFixtures(runId, { configuration: fixtureConfiguration });
    if (reclaimed) pass("prior owned browser fixtures reclaimed", String(reclaimed));
    fixtures.push(await acquireDisposableFixture({ configuration: fixtureConfiguration, runId, slot: "completion", purpose: "lesson-completion" }));
    fixtures.push(await acquireDisposableFixture({ configuration: fixtureConfiguration, runId, slot: "home", purpose: "lesson-home-race" }));
    fixtures.push(await acquireDisposableFixture({ configuration: fixtureConfiguration, runId, slot: "trainer", purpose: "lesson-trainer-race" }));
    pass("fresh disposable identities provisioned", "three run-scoped fixtures; passwords remained process-local");
    server = await startE2EServer({ root, baseUrl: configuration.baseUrl, stdio: "ignore" });
    browser = await launchChromium(chromium, { headless: true });
    const createAcceptancePage = async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
      contexts.push(context);
      await context.addInitScript(() => localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true })));
      const page = await context.newPage();
      page.on("pageerror", (error) => report("BROWSER ERROR", "page exception", error.message));
      page.on("console", (message) => {
        if (message.type() === "error" && !/Failed to load resource/i.test(message.text()) || /lesson|auth|supabase/i.test(message.text())) {
          report("BROWSER LOG", message.type(), message.text().slice(0, 500));
        }
      });
      page.on("response", (response) => {
        const pathname = new URL(response.url()).pathname;
        if (response.status() >= 400 && /\/rpc\/(get_lesson_task|submit_lesson_task_move|get_player_progression)$/.test(pathname)) {
          report("BROWSER HTTP", String(response.status()), pathname);
        }
      });
      page.on("requestfailed", (request) => {
        const pathname = new URL(request.url()).pathname;
        if (/\/rpc\/(get_lesson_task|submit_lesson_task_move|get_player_progression)$/.test(pathname)) {
          report("BROWSER HTTP", "request failed", `${pathname} — ${request.failure()?.errorText || "unknown"}`);
        }
      });
      const traffic = captureTraffic(page);
      await page.goto(configuration.baseUrl, { waitUntil: "domcontentloaded" });
      return { context, page, traffic };
    };
    const completion = await createAcceptancePage();
    await login(completion.page, configuration, fixtures[0], completion.traffic);
    await completeFreshPilot(completion.page, configuration, completion.traffic, fixtures[0]);
    const home = await createAcceptancePage();
    await runRace(home.page, configuration, home.traffic, fixtures[1], "Home");
    const trainer = await createAcceptancePage();
    await runRace(trainer.page, configuration, trainer.traffic, fixtures[2], "Trainer");
    pass("fresh fixture browser acceptance", "completion, exact-once reload, Home race, Trainer race, and authoritative rehydration");
  } finally {
    for (const context of contexts.reverse()) await context.close().catch(() => {});
    await browser?.close().catch(() => {});
    server?.kill();
    for (const fixture of fixtures.reverse()) {
      try {
        await releaseDisposableFixture(fixture, { configuration: fixtureConfiguration });
        pass("owned fresh fixture released", fixture.purpose);
      } catch (error) {
        fail("owned fresh fixture release", error.message || String(error));
      }
    }
  }
  if (failures) throw new Error(`${failures} fresh-fixture browser assertion(s) failed.`);
}

run().catch((error) => {
  report("BLOCKED", "Fresh fixture browser acceptance", error.message || String(error));
  process.exitCode = 1;
});
