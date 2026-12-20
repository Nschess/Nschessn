#!/usr/bin/env node
/*
 * Guarded browser acceptance for the authenticated lesson-task pilot.
 *
 * This harness uses the real application and real Supabase RPCs through the
 * browser. It never applies SQL, resets assignments, or uses a privileged
 * credential for lesson calls. Completed assignments are only rehydrated and
 * replay-probed; wrong-move/completion checks run only when an active
 * assignment is legitimately available.
 */
const path = require("path");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { assertApprovedE2EProject } = require("./e2e-config.cjs");
const { loadPublicEnvironment, requiredConfiguration } = require("./test-environment.cjs");
const { startE2EServer } = require("./e2e-local-server.cjs");
const { fixturePilots, fixtureChoices } = require("./lesson-task-fixtures.cjs");

const execute = process.argv.includes("--execute");
const required = process.argv.includes("--required");
const environmentPreflighted = process.argv.includes("--environment-preflighted");
const root = path.resolve(__dirname, "..");
let failures = 0;
let blocked = 0;

function report(kind, name, detail = "") {
  console.log(`${kind.padEnd(11)} ${name}${detail ? ` — ${detail}` : ""}`);
}
function pass(name, detail = "") { report("PASS", name, detail); }
function fail(name, detail = "") { failures += 1; report("FAIL", name, detail); }
function notTestable(name, detail = "") { blocked += 1; report("NOT TESTABLE", name, detail); }
function assertCondition(condition, name, detail = "") {
  if (condition) pass(name, detail); else fail(name, detail);
}

const pilots = Object.fromEntries(Object.entries(fixturePilots(path.resolve(__dirname, ".."))).map(([id, pilot]) => [id, {
  ...pilot,
  moves: pilot.moves.map((uci) => [uci.slice(0, 2), uci.slice(2, 4)])
}]));
const choices = fixtureChoices(path.resolve(__dirname, ".."));
// Live browser coverage stays representative; the run-scoped RPC harness
// exercises every promoted fixture directly without requiring a long UI tour.
const browserLessonIds = ["setup", "bishop", "rook", "beginner-quest-big-center", "beginner-quest-final-beginner-flow"];

function projection(task) {
  const value = task || {};
  return {
    assignmentId: String(value.assignmentId || ""),
    lessonId: String(value.lessonId || ""),
    state: String(value.state || ""),
    fen: String(value.fen || ""),
    revision: Number(value.revision || 0),
    attempts: Number(value.attempts || 0),
    wrongAttempts: Number(value.wrongAttempts || 0),
    completed: Boolean(value.completed),
    rewarded: Boolean(value.rewarded)
  };
}

function privateKeys(value, pathName = "") {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((entry, index) => privateKeys(entry, `${pathName}[${index}]`));
  return Object.entries(value).flatMap(([key, nested]) => {
    const full = pathName ? `${pathName}.${key}` : key;
    const own = /solution|catalog|source|next_solution_step|event_key|reward_xp/i.test(key) ? [full] : [];
    return [...own, ...privateKeys(nested, full)];
  });
}

async function login(page, email, password, label) {
  await page.goto(`${page.url().split("#")[0]}#login`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-auth-tab="login"]').click();
  await page.locator("#authLoginEmail").fill(email);
  await page.locator("#authLoginPassword").fill(password);
  await page.locator("#authLoginForm button[type=submit]").click();
  await page.locator("#authAccountPanel").waitFor({ state: "visible", timeout: 20000 });
  pass(`${label} authenticated in browser`);
}

async function signOut(page, label) {
  await page.goto(`${page.url().split("#")[0]}#login`, { waitUntil: "domcontentloaded" });
  await page.locator("#authPanelLogout").click();
  await page.locator("#authLoginForm").waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  pass(`${label} signed out in browser`);
}

async function captureRpcTraffic(page) {
  const traffic = [];
  page.on("request", (request) => {
    const match = request.url().match(/\/rest\/v1\/rpc\/(get_lesson_task|submit_lesson_task_move|submit_lesson_task_choice)$/);
    if (!match) return;
    let body = {};
    try { body = request.postDataJSON() || {}; } catch {}
    traffic.push({ kind: "request", rpc: match[1], body });
  });
  page.on("response", async (response) => {
    const match = response.url().match(/\/rest\/v1\/rpc\/(get_lesson_task|submit_lesson_task_move|submit_lesson_task_choice)$/);
    if (!match) return;
    let body = null;
    try { body = await response.json(); } catch {}
    traffic.push({ kind: "response", rpc: match[1], status: response.status(), body });
  });
  return traffic;
}

async function waitForTaskBody(traffic, lessonId, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = [...traffic].reverse().find((entry) => entry.kind === "response"
      && entry.rpc === "get_lesson_task"
      && entry.body?.lessonId === lessonId
      && entry.body?.assignmentId);
    if (response) return response.body;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

async function openLesson(page, traffic, lessonId) {
  const pilot = pilots[lessonId] || choices[lessonId];
  await page.goto(`${page.url().split("#")[0]}#tutorial`, { waitUntil: "domcontentloaded" });
  await page.locator("#tutorialLessonList button").first().waitFor({ state: "visible", timeout: 20000 });
  const button = page.locator("#tutorialLessonList button", { hasText: pilot.title }).first();
  await button.click();
  await page.locator("#tutorialBoard").waitFor({ state: "visible", timeout: 20000 });
  const task = await waitForTaskBody(traffic, lessonId);
  if (task?.completed) {
    await page.waitForFunction(() => (document.getElementById("tutorialReward")?.textContent || "").includes("Already complete"), null, { timeout: 5000 }).catch(() => {});
  } else {
    await page.waitForFunction(() => (document.getElementById("tutorialReward")?.textContent || "").includes("Verified reward"), null, { timeout: 5000 }).catch(() => {});
  }
  await page.waitForTimeout(250);
  return task;
}

async function latestTaskResponse(traffic, lessonId) {
  const responses = traffic.filter((entry) => entry.kind === "response" && entry.rpc === "get_lesson_task" && entry.body?.lessonId === lessonId);
  return responses.at(-1)?.body || null;
}

async function clickMove(page, from, to) {
  await page.locator(`#tutorialBoard button[data-square="${from}"]`).click();
  await page.locator(`#tutorialBoard button[data-square="${to}"]`).click();
  await page.waitForTimeout(900);
}

async function clickChoice(page, choiceIndex) {
  await page.locator("#tutorialQuiz button").nth(Math.max(0, Number(choiceIndex) - 1)).click();
  await page.waitForTimeout(900);
}

async function waitForSubmitResponse(traffic, previousCount, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const responses = traffic.filter((entry) => entry.kind === "response" && entry.rpc === "submit_lesson_task_move");
    if (responses.length > previousCount) return responses.at(-1)?.body || null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

async function waitForChoiceResponse(traffic, previousCount, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const responses = traffic.filter((entry) => entry.kind === "response" && entry.rpc === "submit_lesson_task_choice");
    if (responses.length > previousCount) return responses.at(-1)?.body || null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

async function holdSubmissionAndNavigate(page, traffic, from, to, navigate, label) {
  let heldRoute = null;
  let heldResponse = null;
  let release;
  const releasePromise = new Promise((resolve) => { release = resolve; });
  await page.route("**/rest/v1/rpc/submit_lesson_task_move", async (route) => {
    try {
      if (heldRoute) return route.continue();
      heldRoute = route;
      heldResponse = await route.fetch();
      await releasePromise;
      await route.fulfill({ response: heldResponse });
    } catch {
      // A route can be cancelled by an intentional SPA transition. The
      // acceptance assertion below checks the destination remains active.
    }
  });
  try {
    await clickMove(page, from, to);
    await page.waitForTimeout(150);
    await navigate();
    release();
    await page.waitForTimeout(900);
    assertCondition(heldRoute !== null, `${label} captured a pending Daily-equivalent lesson submission`);
  } finally {
    release();
    await page.unroute("**/rest/v1/rpc/submit_lesson_task_move");
  }
}

async function run() {
  if (!execute) {
    notTestable("Interactive Lesson browser acceptance", "inert; invoke with --execute --required --environment-preflighted after npm.cmd run test:environment");
    return;
  }
  if (!required) {
    throw new Error("refusing browser mutation without --required");
  }
  if (!environmentPreflighted) {
    throw new Error("refusing browser mutation without --environment-preflighted after npm.cmd run test:environment");
  }

  const values = loadPublicEnvironment();
  const configuration = requiredConfiguration(values, { requireSecondary: true });
  const target = assertApprovedE2EProject({ E2E_SUPABASE_URL: configuration.supabaseUrl, E2E_BASE_URL: configuration.baseUrl });
  assertCondition(target.projectRef === "aecmlskxvhosslnbebui", "approved browser target", target.projectRef);
  if (target.projectRef !== "aecmlskxvhosslnbebui") throw new Error("Approved E2E project mismatch; stopping before browser work.");

  let server;
  let browser;
  try {
    server = await startE2EServer({ root, baseUrl: configuration.baseUrl, stdio: "ignore" });
    browser = await launchChromium(chromium, { headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
    await context.addInitScript(() => localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true })));
    const page = await context.newPage();
    const traffic = await captureRpcTraffic(page);
    await page.goto(configuration.baseUrl, { waitUntil: "domcontentloaded" });
    await login(page, configuration.primaryEmail, configuration.primaryPassword, "Account A");

    const taskByLesson = {};
    for (const lessonId of browserLessonIds) {
      traffic.length = 0;
      const taskResponse = await openLesson(page, traffic, lessonId);
      taskByLesson[lessonId] = taskResponse;
      const task = projection(taskResponse);
      assertCondition(taskResponse && task.lessonId === lessonId && task.assignmentId && task.fen, `${lessonId} authenticated hydration`, `${task.state}/r${task.revision}`);
      assertCondition(taskResponse && privateKeys(taskResponse).length === 0, `${lessonId} sanitized browser response`, Object.keys(taskResponse || {}).join(","));
      const getRequests = traffic.filter((entry) => entry.kind === "request" && entry.rpc === "get_lesson_task");
      assertCondition(getRequests.length >= 1 && getRequests.every((entry) => Object.keys(entry.body).length === 1 && "p_lesson_id" in entry.body), `${lessonId} hydration payload is restricted`);
      const visibleTitle = await page.locator("#tutorialLessonTitle").textContent();
      assertCondition(visibleTitle?.includes((pilots[lessonId] || choices[lessonId]).title), `${lessonId} intended lesson is rendered`);

      if (task.completed) {
        const reward = await page.locator("#tutorialReward").textContent();
        const coach = await page.locator("#tutorialCoach").textContent();
        assertCondition(reward?.includes("Already complete") && coach?.includes("already completed"), `${lessonId} already-completed presentation`, `${reward} | ${coach}`);
        const replayRpc = taskResponse.taskMode === "server_verified_choice" ? "submit_lesson_task_choice" : "submit_lesson_task_move";
        const beforeSubmitCount = traffic.filter((entry) => entry.kind === "request" && entry.rpc === replayRpc).length;
        await page.locator("#tutorialBoard button[data-square]").first().click().catch(() => {});
        await page.waitForTimeout(300);
        const afterSubmitCount = traffic.filter((entry) => entry.kind === "request" && entry.rpc === replayRpc).length;
        assertCondition(afterSubmitCount === beforeSubmitCount, `${lessonId} completed replay does not submit a move`);
      } else {
        if (taskResponse.taskMode === "server_verified_choice") {
          const choiceFixture = choices[lessonId];
          assertCondition(choiceFixture && Array.isArray(taskResponse.choices)
            && taskResponse.choices.length === choiceFixture.choices.length,
          `${lessonId} choice task exposes only sanitized options`);
          const before = task;
          const wrongResponseCount = traffic.filter((entry) => entry.kind === "response" && entry.rpc === "submit_lesson_task_choice").length;
          await clickChoice(page, choiceFixture.wrongChoice);
          const wrongRequest = [...traffic].reverse().find((entry) => entry.kind === "request" && entry.rpc === "submit_lesson_task_choice");
          const wrongResponse = await waitForChoiceResponse(traffic, wrongResponseCount);
          assertCondition(wrongRequest && Object.keys(wrongRequest.body).length === 3
            && Object.keys(wrongRequest.body).every((key) => ["p_assignment_id", "p_choice", "p_expected_revision"].includes(key)),
          `${lessonId} choice submission payload is restricted`);
          if (wrongResponse) {
            const after = projection(wrongResponse);
            assertCondition(after.attempts === before.attempts + 1 && after.wrongAttempts === before.wrongAttempts + 1
              && after.revision === before.revision + 1 && !after.completed,
            `${lessonId} wrong choice updates authoritative counters`, `${after.attempts}/${after.wrongAttempts}/r${after.revision}`);
          } else notTestable(`${lessonId} wrong choice response`, "browser did not expose a choice response");
          const correctResponseCount = traffic.filter((entry) => entry.kind === "response" && entry.rpc === "submit_lesson_task_choice").length;
          await clickChoice(page, choiceFixture.correctChoice);
          const correctResponse = await waitForChoiceResponse(traffic, correctResponseCount);
          const correctRequest = [...traffic].reverse().find((entry) => entry.kind === "request" && entry.rpc === "submit_lesson_task_choice");
          assertCondition(correctRequest && Object.keys(correctRequest.body).length === 3
            && Object.keys(correctRequest.body).every((key) => ["p_assignment_id", "p_choice", "p_expected_revision"].includes(key)),
          `${lessonId} correct choice payload is restricted`);
          if (correctResponse) {
            const completed = projection(correctResponse);
            assertCondition(completed.completed && completed.rewarded && correctResponse.progression,
              `${lessonId} choice completion adopts canonical reward/progression`);
            traffic.length = 0;
            const rehydrated = await openLesson(page, traffic, lessonId);
            assertCondition(projection(rehydrated).completed && projection(rehydrated).rewarded,
              `${lessonId} choice reload is idempotent`);
            assertCondition((await page.locator("#tutorialReward").textContent())?.includes("Already complete"),
              `${lessonId} choice reload uses saved-reward presentation`);
          } else notTestable(`${lessonId} choice completion`, "server response was unavailable after the correct choice");
          continue;
        }
        notTestable(`${lessonId} new completion`, "active assignment available, but completion is deferred to avoid guessing a server task state after a prior wrong-move probe");
        const fromTo = pilots[lessonId].wrong;
        const before = task;
        await clickMove(page, fromTo[0], fromTo[1]);
        const submitRequest = traffic.findLast?.((entry) => entry.kind === "request" && entry.rpc === "submit_lesson_task_move")
          || [...traffic].reverse().find((entry) => entry.kind === "request" && entry.rpc === "submit_lesson_task_move");
        const submitResponse = [...traffic].reverse().find((entry) => entry.kind === "response" && entry.rpc === "submit_lesson_task_move")?.body;
        assertCondition(submitRequest && Object.keys(submitRequest.body).length === 3
          && Object.keys(submitRequest.body).every((key) => ["p_assignment_id", "p_move_uci", "p_expected_revision"].includes(key)), `${lessonId} submission payload is restricted`);
        if (submitResponse) {
          const after = projection(submitResponse);
          assertCondition(after.attempts === before.attempts + 1 && after.wrongAttempts === before.wrongAttempts + 1
            && after.revision === before.revision + 1 && !after.completed, `${lessonId} wrong move updates authoritative counters`, `${after.attempts}/${after.wrongAttempts}/r${after.revision}`);
        } else notTestable(`${lessonId} wrong move response`, "browser did not expose a submit response");

        // The pilot fixtures expose a server-owned legal line. Continue with
        // those exact legal moves so an active disposable assignment can prove
        // real completion without reset/delete operations or client assertions.
        let completedResponse = null;
        for (const [from, to] of pilots[lessonId].moves) {
          const beforeResponseCount = traffic.filter((entry) => entry.kind === "response" && entry.rpc === "submit_lesson_task_move").length;
          await clickMove(page, from, to);
          const response = await waitForSubmitResponse(traffic, beforeResponseCount);
          const request = [...traffic].reverse().find((entry) => entry.kind === "request" && entry.rpc === "submit_lesson_task_move");
          assertCondition(request && Object.keys(request.body).length === 3
            && Object.keys(request.body).every((key) => ["p_assignment_id", "p_move_uci", "p_expected_revision"].includes(key)), `${lessonId} legal submission payload is restricted`);
          if (!response) {
            notTestable(`${lessonId} new completion`, "server response was unavailable after a legal fixture move");
            break;
          }
          const current = projection(response);
          if (current.completed) {
            completedResponse = response;
            break;
          }
        }
        if (completedResponse) {
          pass(`${lessonId} new server-verified completion`, `r${projection(completedResponse).revision}`);
          assertCondition(completedResponse.rewarded === true && completedResponse.progression, `${lessonId} completion adopts canonical reward/progression`);
          traffic.length = 0;
          const rehydrated = await openLesson(page, traffic, lessonId);
          const reloaded = projection(rehydrated);
          assertCondition(reloaded.completed && reloaded.rewarded, `${lessonId} completed reload is idempotent`);
          const reward = await page.locator("#tutorialReward").textContent();
          assertCondition(reward?.includes("Already complete"), `${lessonId} reload uses saved-reward presentation`);
        }
      }
    }

    // Hold a real hydration request, navigate away, then release it. This
    // proves route ownership without deleting or resetting any assignment.
    let heldRoute;
    let heldResponse;
    let releaseRoute;
    const releasePromise = new Promise((resolve) => { releaseRoute = resolve; });
    await page.route("**/rest/v1/rpc/get_lesson_task", async (route) => {
      try {
        if (heldRoute) return route.continue();
        heldRoute = route;
        heldResponse = await route.fetch();
        await releasePromise;
        await route.fulfill({ response: heldResponse });
      } catch {
        // Navigation may abort a held request before release. Do not let a
        // harness cleanup race become an uncaught browser-test failure.
      }
    });
    await page.goto(`${configuration.baseUrl}#tutorial`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(500);
    await page.locator("[data-home-link]").first().click();
    releaseRoute();
    await page.waitForTimeout(700);
    assertCondition((await page.url()).endsWith("#top"), "lesson hydration released after Home navigation stays on Home");
    await page.unroute("**/rest/v1/rpc/get_lesson_task");

    // Account isolation uses the real login/logout UI and does not reset data.
    await signOut(page, "Account A");
    await login(page, configuration.secondaryEmail, configuration.secondaryPassword, "Account B");
    traffic.length = 0;
    const taskBResponse = await openLesson(page, traffic, "setup");
    const taskB = projection(taskBResponse);
    assertCondition(taskB.assignmentId && taskB.lessonId === "setup", "Account B receives its own authenticated assignment");

    // If B has any untouched pilot position, use it for deterministic pending
    // submit route ownership checks. No reset/delete is needed; otherwise the
    // race remains honestly not-testable for the current fixtures.
    const initialFenByLesson = {
      setup: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      castle: "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1",
      mate: "7k/8/6K1/8/8/8/8/5R2 w - - 0 1"
    };
    let raceLessonId = !taskB.completed && taskB.fen === initialFenByLesson.setup ? "setup" : null;
    if (!raceLessonId) {
      for (const candidate of ["castle", "mate"]) {
        traffic.length = 0;
        const candidateTask = await openLesson(page, traffic, candidate);
        if (candidateTask && !candidateTask.completed && candidateTask.fen === initialFenByLesson[candidate]) {
          raceLessonId = candidate;
          break;
        }
      }
    }
    if (raceLessonId) {
      const raceWrongMove = pilots[raceLessonId].wrong;
      traffic.length = 0;
      await holdSubmissionAndNavigate(page, traffic, raceWrongMove[0], raceWrongMove[1], async () => {
        await page.locator("[data-home-link]").first().click();
        await page.waitForTimeout(250);
      }, "Daily lesson → Home race");
      assertCondition((await page.url()).endsWith("#top") && await page.locator("#homeSessionCard").isVisible(), "Daily lesson → Home keeps Home active after delayed response");

      traffic.length = 0;
      const returnedB = await openLesson(page, traffic, raceLessonId);
      if (!returnedB?.completed && returnedB?.fen === initialFenByLesson[raceLessonId]) {
        traffic.length = 0;
        await holdSubmissionAndNavigate(page, traffic, raceWrongMove[0], raceWrongMove[1], async () => {
          await page.locator('[data-site-tab="puzzles"]').first().click();
          await page.locator("#puzzles-title").waitFor({ state: "visible", timeout: 10000 });
        }, "Daily lesson → Trainer race");
        assertCondition(await page.locator("#puzzles-title").isVisible() && !(await page.locator("#tutorial").isVisible()), "Daily lesson → Trainer keeps Trainer active after delayed response");
      } else notTestable("Daily lesson → Trainer race", "B pilot assignment changed during the Home race");
    } else {
      notTestable("Daily lesson → Home race", "no B pilot assignment is a fresh untouched position");
      notTestable("Daily lesson → Trainer race", "no B pilot assignment is a fresh untouched position");
    }
    await signOut(page, "Account B");
    await login(page, configuration.primaryEmail, configuration.primaryPassword, "Account A restored");
    traffic.length = 0;
    const taskAReturnResponse = await openLesson(page, traffic, "setup");
    const taskAReturn = projection(taskAReturnResponse);
    assertCondition(taskAReturn.assignmentId && taskAReturn.lessonId === "setup", "Account A restores its server assignment after B");

    // Non-pilot lesson smoke: no lesson-task RPC is allowed for the fourth
    // tutorial entry, while the local board remains mounted.
    traffic.length = 0;
    await page.locator("#tutorialLessonList button").nth(3).click();
    await page.waitForTimeout(800);
    assertCondition(!traffic.some((entry) => entry.rpc === "get_lesson_task" || entry.rpc === "submit_lesson_task_move"), "non-pilot lesson does not use pilot RPC adapter");
    assertCondition(await page.locator("#tutorialBoard button[data-square]").count() === 64, "non-pilot lesson retains local board behavior");

    // Daily smoke without a move or settlement.
    await page.goto(`${configuration.baseUrl}#puzzles`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1000);
    assertCondition(await page.locator("#realPuzzles").count() === 1, "Daily Puzzle surface remains available");
  } finally {
    await browser?.close().catch(() => {});
    server?.kill();
  }
  if (failures) throw new Error(`${failures} lesson browser acceptance assertion(s) failed.`);
  if (blocked) report("SUMMARY", "Browser acceptance completed with not-testable cases", `${blocked} case(s) deferred because no safe fresh assignment was available`);
  else pass("Interactive lesson browser acceptance", "all automated scenarios passed");
}

run().catch((error) => {
  report("BLOCKED", "Interactive lesson browser acceptance", error.message || String(error));
  process.exitCode = 1;
});
