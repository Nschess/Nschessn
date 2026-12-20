/*
 * Phase 3 clock feedback regression.
 *
 * This runs only against the local static server with the workspace-contained,
 * headless Chromium runtime. It verifies the visible clock state that a player
 * relies on during a timed game; no hosted service, account, or desktop browser
 * is used.
 */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { installOfflineSupabaseFixture, installOptionalCdnFixtures } = require("./e2e-runtime-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.E2E_PORT || 4283);
const baseUrl = `http://127.0.0.1:${port}`;
const output = path.join(root, "e2e-artifacts", "screenshots", "phase3");

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) {
        reject(new Error(`Phase 3 clock server exited before it became ready (code=${server.exitCode}).`));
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
      if (Date.now() - started > 15000) reject(new Error("Phase 3 clock server did not start."));
      else setTimeout(check, 50);
    };
    check();
  });
}

function readClock(value) {
  const match = String(value || "").match(/^(\d+):(\d{2})$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.NaN;
}

function staticContract() {
  const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
  assert.match(app, /const matchInProgress = Boolean\(coachSessionActive \|\| friendChallengeState\?\.active\);/,
    "Clock feedback must remain inactive before a game begins.");
  assert.match(app, /clock\.activeColor === coachPlayerColor[\s\S]*?timer\?\.classList\.toggle\("is-active", playerClockActive\);/,
    "The player clock must reflect the authoritative active color.");
  assert.match(app, /clock\.activeColor !== coachPlayerColor[\s\S]*?aiTimer\?\.classList\.toggle\("is-active", opponentClockActive\);/,
    "The opponent clock must reflect the authoritative active color.");
  assert.match(app, /function isLivePremoveEnabled\([\s\S]*?friendChallengeState\?\.remote[\s\S]*?!isLiveMatchSyncPending/,
    "Premove must stay limited to a synchronized, remote multiplayer match.");
  assert.match(app, /function tryRunCoachPremove\([\s\S]*?if \(!legalMove\)[\s\S]*?return false;[\s\S]*?return makeCoachMove\(/,
    "Queued premoves must be revalidated before they execute.");
}

async function startTimedGame(page) {
  await page.locator("#aiBotRoster [data-ai-bot-play]").first().click();
  await page.locator("#aiGameReady").waitFor({ state: "visible" });
  await page.locator('#aiGameReady [data-ai-game-ready-pace="10+0"]').click();
  await page.locator("#aiGameReadyStart").click();
  await page.locator("#coachBoard [data-square]").first().waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const timer = document.querySelector("[data-match-timer]");
    const opponent = document.getElementById("aiPlayerTimer");
    return /^\d+:\d{2}$/.test(timer?.textContent?.trim() || "")
      && /^\d+:\d{2}$/.test(opponent?.textContent?.trim() || "");
  });
}

async function readState(page) {
  return page.evaluate(() => {
    const player = document.querySelector("[data-match-timer]");
    const opponent = document.getElementById("aiPlayerTimer");
    const playerCard = document.getElementById("matchPlayerCard");
    const opponentCard = document.getElementById("aiPlayerCard");
    const active = [...document.querySelectorAll("#play .match-player-timer.is-active, #play .ai-player-timer.is-active")];
    return {
      player: player?.textContent?.trim() || "",
      opponent: opponent?.textContent?.trim() || "",
      playerActive: Boolean(player?.classList.contains("is-active")),
      opponentActive: Boolean(opponent?.classList.contains("is-active")),
      activeCount: active.length,
      playerCardActive: Boolean(playerCard?.classList.contains("is-player-turn")),
      opponentCardActive: Boolean(opponentCard?.classList.contains("is-active")),
      playerAnimation: player ? getComputedStyle(player).animationName : "",
      opponentAnimation: opponent ? getComputedStyle(opponent).animationName : "",
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1
    };
  });
}

async function captureViewport(browser, name, viewport, hasTouch) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  try {
    await installOfflineSupabaseFixture(context);
    await installOptionalCdnFixtures(context);
    const page = await context.newPage();
    await page.goto(`${baseUrl}/#bots`, { waitUntil: "domcontentloaded" });
    await startTimedGame(page);
    const initial = await readState(page);
    assert.equal(initial.activeCount, 1, `${name}: exactly one clock must be active at game start.`);
    assert.equal(initial.playerActive, true, `${name}: the player's opening clock must be active.`);
    assert.equal(initial.opponentActive, false, `${name}: the opponent clock must wait for the opening move.`);
    assert.equal(initial.playerCardActive, true, `${name}: the player frame must identify the opening turn.`);
    assert.equal(initial.overflow, false, `${name}: clock feedback introduced horizontal overflow.`);
    assert.match(initial.playerAnimation, /playClockPulse/, `${name}: active player clock lacks visible timing feedback: ${JSON.stringify(initial)}.`);
    await page.screenshot({ path: path.join(output, `${name}-opening-clock.png`), fullPage: false });

    const initialSeconds = readClock(initial.player);
    await page.waitForFunction((value) => {
      const current = document.querySelector("[data-match-timer]")?.textContent?.trim() || "";
      const match = current.match(/^(\d+):(\d{2})$/);
      return Boolean(match && (Number(match[1]) * 60 + Number(match[2])) < value);
    }, initialSeconds, { timeout: 4500 });

    // The compact desktop layout intentionally moves this utility out of the
    // visible play surface. Invoke its real click handler so we can keep the
    // board interaction itself user-driven while deterministically observing
    // the opponent clock between free-play moves.
    await page.locator("#toggleBot").evaluate((button) => button.click());
    await page.locator('#coachBoard [data-square="e2"]').click();
    await page.locator('#coachBoard [data-square="e4"]').click();
    await page.waitForFunction(() => document.getElementById("aiPlayerTimer")?.classList.contains("is-active"), null, { timeout: 3000 });
    const afterWhiteMove = await readState(page);
    assert.equal(afterWhiteMove.activeCount, 1, `${name}: exactly one clock must stay active after a move.`);
    assert.equal(afterWhiteMove.playerActive, false, `${name}: player clock must stop after White moves.`);
    assert.equal(afterWhiteMove.opponentActive, true, `${name}: opponent clock must activate after White moves.`);
    assert.equal(afterWhiteMove.opponentCardActive, true, `${name}: opponent frame must identify the active turn.`);
    assert.match(afterWhiteMove.opponentAnimation, /playClockPulse/, `${name}: active opponent clock lacks visible timing feedback: ${JSON.stringify(afterWhiteMove)}.`);
    await page.screenshot({ path: path.join(output, `${name}-opponent-clock.png`), fullPage: false });
    return { name, viewport, initial, afterWhiteMove };
  } finally {
    await context.close();
  }
}

async function main() {
  staticContract();
  fs.mkdirSync(output, { recursive: true });
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: { ...process.env, E2E_PORT: String(port) },
    stdio: ["ignore", "ignore", "ignore"]
  });
  const browser = await launchChromium(chromium, { headless: true });
  try {
    await waitForServer(server);
    const results = [
      await captureViewport(browser, "desktop", { width: 1366, height: 768 }, false),
      await captureViewport(browser, "mobile", { width: 390, height: 844 }, true)
    ];
    fs.writeFileSync(path.join(output, "clock-metrics.json"), `${JSON.stringify(results, null, 2)}\n`);
    console.log(`PASS Phase 3 clock presentation ${JSON.stringify(results)}`);
  } finally {
    await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
