/*
 * Phase 7 local multiplayer acceptance.
 *
 * A synthetic in-page authenticated provider exercises the Quick Match
 * lifecycle entirely on loopback: ticket acknowledgement, cancellation,
 * interruption, retry, and timer cleanup. It never creates an account,
 * calls Supabase, or represents a synthetic player as a human opponent.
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
const port = Number(process.env.E2E_PORT || 4299);
const baseUrl = `http://127.0.0.1:${port}`;
const label = String(process.env.PHASE7_CAPTURE_LABEL || "after").replace(/[^a-z0-9_-]/gi, "-");
const expectImproved = process.env.PHASE7_EXPECT_IMPROVED !== "0";
const output = path.join(root, "e2e-artifacts", "screenshots", "phase7");

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) return reject(new Error(`Phase 7 server exited before ready (code=${server.exitCode}).`));
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => Date.now() - started > 15000 ? reject(new Error("Phase 7 server did not become ready.")) : setTimeout(check, 50);
    check();
  });
}

function assertStaticContracts() {
  const app = fs.readFileSync(path.join(sourceRoot, "assets", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(sourceRoot, "index.html"), "utf8");
  assert.match(html, /id="quickMatchWaitItem"[\s\S]*?id="quickMatchWaitTime"/, "Quick Match must expose a local elapsed-search indicator.");
  assert.match(html, /id="quickMatchRetry" hidden>Retry search/, "Quick Match must keep retry unavailable until a search error.");
  assert.match(app, /const beginMatchmakingWait = \(token\) => \{[\s\S]*?window\.setInterval\(\(\) => updateMatchmakingWait\(token\), 1000\)/,
    "Search wait feedback must use one bounded local timer.");
  assert.match(app, /const updateMatchmakingWait = \(token\) => \{[\s\S]*?state\.queueTicketId && elapsedMs >= 15000/,
    "Extended-search feedback must require an acknowledged server ticket.");
  assert.match(app, /const clearSearch = \(\) => \{[\s\S]*?stopSearchTimers\(\);[\s\S]*?resetMatchmakingWait\(\);[\s\S]*?state\.controller\?\.abort\(\);/,
    "Cancellation must release local timers before aborting the server search.");
  assert.match(app, /retry\?\.addEventListener\("click", async \(\) => \{[\s\S]*?await closeSearch\(\{ restoreFocus: false \}\);[\s\S]*?openSearch\(\);/,
    "Retry must finish the preceding lifecycle before joining a fresh queue.");
}

function installSyntheticProvider(context) {
  return context.addInitScript(() => {
    const nativeSetInterval = window.setInterval.bind(window);
    const nativeClearInterval = window.clearInterval.bind(window);
    const elapsedIntervals = new Set();
    window.__phase7Timers = { created: 0, cleared: 0, active: 0 };
    window.setInterval = (callback, delay, ...args) => {
      const id = nativeSetInterval(callback, delay, ...args);
      if (String(callback).includes("updateMatchmakingWait")) {
        elapsedIntervals.add(id);
        window.__phase7Timers.created += 1;
        window.__phase7Timers.active = elapsedIntervals.size;
      }
      return id;
    };
    window.clearInterval = (id) => {
      if (elapsedIntervals.delete(id)) {
        window.__phase7Timers.cleared += 1;
        window.__phase7Timers.active = elapsedIntervals.size;
      }
      return nativeClearInterval(id);
    };

    const queue = { joins: [], leaves: [], heartbeats: 0 };
    window.__phase7Queue = queue;
    window.CheckmateQuestAuthProvider = {
      getCachedAccount: () => ({ publicId: "phase7-local-player", authUserId: "phase7-local-player", username: "Local Player" }),
      createFriendChallenge: async () => ({}),
      getFriendDirectory: async () => [],
      listFriendChallenges: async () => [],
      subscribeFriendChallenges: async () => () => {},
      touchFriendPresence: async () => true,
      joinMatchmakingQueue: async (options) => {
        const attempt = queue.joins.length + 1;
        queue.joins.push({ attempt, options: { ...options } });
        if (attempt === 2) throw new Error("Synthetic connection interruption");
        return {
          status: "waiting",
          ticketId: `phase7-ticket-${attempt}`,
          ratingRange: 100,
          fallbackSeconds: 120,
          queueState: "waiting"
        };
      },
      getMatchmakingStatus: async (ticketId) => ({ status: "waiting", ticketId, ratingRange: 100, queueState: "waiting" }),
      resolveMatchmakingTimeout: async (ticketId) => ({ status: "waiting", ticketId, ratingRange: 100, queueState: "waiting" }),
      heartbeatMatchmakingQueue: async () => { queue.heartbeats += 1; return { status: "waiting" }; },
      leaveMatchmakingQueue: async (ticketId) => { queue.leaves.push(String(ticketId)); return { status: "expired", ticketId }; }
    };
  });
}

async function openSetup(page) {
  await page.goto(`${baseUrl}/#play?mode=quick`, { waitUntil: "domcontentloaded" });
  await page.locator("#quickMatchSetup").waitFor({ state: "visible" });
  await page.locator("#quickMatchSetupForm").waitFor({ state: "visible" });
}

async function startSearch(page) {
  await page.locator("#quickMatchSetupForm button[type=submit]").click();
  await page.locator("#quickMatchOverlay").waitFor({ state: "visible" });
}

async function captureViewport(browser, name, viewport, hasTouch) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  try {
    await installSyntheticProvider(context);
    const page = await context.newPage();
    const startedAt = Date.now();
    await openSetup(page);
    await startSearch(page);
    await page.waitForTimeout(1150);
    const searching = await page.evaluate(() => ({
      status: document.getElementById("quickMatchStatus")?.textContent?.trim() || "",
      waitVisible: Boolean(document.getElementById("quickMatchWaitItem") && !document.getElementById("quickMatchWaitItem")?.hidden),
      wait: document.getElementById("quickMatchWaitTime")?.textContent?.trim() || "",
      retryVisible: (() => {
        const retry = document.getElementById("quickMatchRetry");
        return Boolean(retry && getComputedStyle(retry).display !== "none" && retry.getClientRects().length);
      })(),
      ratingRange: document.getElementById("quickMatchMetaRange")?.textContent?.trim() || "",
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      queue: window.__phase7Queue,
      timers: window.__phase7Timers
    }));
    assert.match(searching.status, expectImproved ? /queue request is active/i : /Searching for a human opponent/i,
      `${name}: matchmaking search state was not shown.`);
    assert.equal(searching.ratingRange, "±100 Elo", `${name}: server rating range was not shown.`);
    assert.equal(searching.overflow, false, `${name}: matchmaking overlay introduced horizontal overflow.`);
    assert.equal(searching.queue.joins.length, 1, `${name}: initial action must create exactly one queue join.`);
    if (expectImproved) {
      assert.equal(searching.waitVisible, true, `${name}: acknowledged search must show elapsed time.`);
      assert.match(searching.wait, /^0:0[1-9]$/, `${name}: elapsed search must update once per second, got ${searching.wait}.`);
      assert.equal(searching.retryVisible, false, `${name}: retry must not be visible during a healthy search.`);
      assert.equal(searching.timers.active, 1, `${name}: one wait-feedback timer should be active while queued.`);
    }
    await page.screenshot({ path: path.join(output, `${label}-${name}.png`), fullPage: false });
    await page.locator("#quickMatchStop").click();
    await page.locator("#quickMatchOverlay").waitFor({ state: "hidden" });
    const cancelled = await page.evaluate(() => ({
      queue: window.__phase7Queue,
      timers: window.__phase7Timers,
      waitHidden: Boolean(document.getElementById("quickMatchWaitItem")?.hidden),
      wait: document.getElementById("quickMatchWaitTime")?.textContent?.trim() || ""
    }));
    assert.deepEqual(cancelled.queue.leaves, ["phase7-ticket-1"], `${name}: cancellation must release only the active server ticket.`);
    if (!expectImproved) return { name, searching, cancelled, durationMs: Date.now() - startedAt };
    assert.equal(cancelled.timers.active, 0, `${name}: cancelling search leaked an elapsed-time interval.`);
    assert.equal(cancelled.waitHidden, true, `${name}: elapsed time must be hidden after cancellation.`);
    assert.equal(cancelled.wait, "0:00", `${name}: elapsed time must reset after cancellation.`);

    await openSetup(page);
    await startSearch(page);
    await page.getByText("Synthetic connection interruption", { exact: false }).waitFor({ state: "visible" });
    await page.locator("#quickMatchRetry").waitFor({ state: "visible" });
    await page.locator("#quickMatchRetry").click();
    await page.waitForFunction(() => window.__phase7Queue?.joins?.length === 3, null, { timeout: 3000 });
    await page.waitForTimeout(1150);
    const retried = await page.evaluate(() => ({
      status: document.getElementById("quickMatchStatus")?.textContent?.trim() || "",
      waitVisible: Boolean(document.getElementById("quickMatchWaitItem") && !document.getElementById("quickMatchWaitItem")?.hidden),
      wait: document.getElementById("quickMatchWaitTime")?.textContent?.trim() || "",
      retryVisible: (() => {
        const retry = document.getElementById("quickMatchRetry");
        return Boolean(retry && getComputedStyle(retry).display !== "none" && retry.getClientRects().length);
      })(),
      queue: window.__phase7Queue,
      timers: window.__phase7Timers
    }));
    assert.match(retried.status, /queue request is active/i, `${name}: retry did not create an acknowledged fresh search.`);
    assert.equal(retried.waitVisible, true, `${name}: retry did not restore elapsed wait feedback.`);
    assert.match(retried.wait, /^0:0[1-9]$/, `${name}: retry timer did not restart, got ${retried.wait}.`);
    assert.equal(retried.retryVisible, false, `${name}: retry must hide after a successful fresh ticket.`);
    assert.equal(retried.queue.joins.length, 3, `${name}: retry must create exactly one new queue join after the failed attempt.`);
    await page.locator("#quickMatchStop").click();
    await page.locator("#quickMatchOverlay").waitFor({ state: "hidden" });
    const recovered = await page.evaluate(() => ({ queue: window.__phase7Queue, timers: window.__phase7Timers }));
    assert.deepEqual(recovered.queue.leaves, ["phase7-ticket-1", "phase7-ticket-3"], `${name}: retry must not leak or duplicate queue tickets.`);
    assert.equal(recovered.timers.active, 0, `${name}: retry cancellation leaked an elapsed-time interval.`);
    return { name, searching, cancelled, retried, recovered, durationMs: Date.now() - startedAt };
  } finally {
    await context.close();
  }
}

async function main() {
  if (expectImproved) assertStaticContracts();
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
      await captureViewport(browser, "desktop", { width: 1366, height: 768 }, false),
      await captureViewport(browser, "mobile", { width: 390, height: 844 }, true)
    ];
    fs.writeFileSync(path.join(output, `${label}-metrics.json`), `${JSON.stringify({ results }, null, 2)}\n`);
    console.log(`PASS Phase 7 online multiplayer ${JSON.stringify({ results })}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
