/* Captures isolated Phase 2 board evidence; never opens a desktop browser. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { installOfflineSupabaseFixture, installOptionalCdnFixtures } = require("./e2e-runtime-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.E2E_PORT || 4273);
const label = String(process.env.PHASE2_CAPTURE_LABEL || "before").replace(/[^a-z0-9_-]/gi, "-");
const output = path.join(root, "e2e-artifacts", "screenshots", "phase2");
const baseUrl = `http://127.0.0.1:${port}`;

function waitForServer() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tryRequest = () => {
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => {
      if (Date.now() - started > 15000) reject(new Error("Phase 2 visual capture server did not start."));
      else setTimeout(tryRequest, 50);
    };
    tryRequest();
  });
}

async function startPlayGame(page) {
  await page.locator("#aiBotRoster [data-ai-bot-play]").first().click();
  await page.locator("#aiGameReady").waitFor({ state: "visible" });
  await page.locator("#aiGameReadyStart").click();
  await page.locator("#coachBoard [data-square]").first().waitFor({ state: "visible" });
}

async function capture(browser, name, viewport, touch) {
  const context = await browser.newContext({ viewport, hasTouch: touch, serviceWorkers: "block" });
  try {
    await installOfflineSupabaseFixture(context);
    await installOptionalCdnFixtures(context);
    const page = await context.newPage();
    await page.goto(`${baseUrl}/#bots`, { waitUntil: "domcontentloaded" });
    await startPlayGame(page);
    const state = await page.evaluate(() => {
      const board = document.querySelector("#coachBoard");
      const rect = board?.getBoundingClientRect();
      return {
        board: rect ? { width: Math.round(rect.width), height: Math.round(rect.height) } : null,
        squares: board?.querySelectorAll("[data-square]").length || 0,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        playerCards: document.querySelectorAll("#play .ai-player-card, #play .match-player-card").length
      };
    });
    assert.equal(state.squares, 64, `${name}: board did not render all squares.`);
    assert.equal(state.overflow, false, `${name}: board introduced horizontal overflow.`);
    assert.equal(state.playerCards, 2, `${name}: player cards did not render.`);
    await page.screenshot({ path: path.join(output, `${label}-${name}.png`), fullPage: false });
    const source = page.locator('#coachBoard [data-square="e2"]');
    await source.click();
    const selection = await page.evaluate(() => ({
      selected: document.querySelectorAll("#coachBoard .play-square.selected").length,
      legal: document.querySelectorAll("#coachBoard .play-square.legal, #coachBoard .play-square.capture").length,
      message: document.getElementById("coachMessage")?.textContent.trim() || ""
    }));
    assert.equal(selection.selected, 1, `${name}: selected piece did not render.`);
    assert(selection.legal > 0, `${name}: legal move indicators did not render.`);
    await page.screenshot({ path: path.join(output, `${label}-${name}-selected.png`), fullPage: false });
    await page.locator('#coachBoard [data-square="e4"]').click();
    await page.waitForFunction(() => document.querySelectorAll("#coachBoard .play-square.last-move").length === 2);
    const playerMove = await page.evaluate(() => [...document.querySelectorAll("#coachBoard .play-square.last-move")]
      .map((square) => square.dataset.square).sort());
    assert.deepEqual(playerMove, ["e2", "e4"], `${name}: player last-move feedback did not identify e2–e4.`);
    await page.waitForTimeout(450);
    await page.waitForFunction(() => [...document.querySelectorAll("#coachBoard .play-square.last-move")]
      .every((square) => square.getAnimations().every((animation) => animation.playState !== "running")), null, { timeout: 3000 });
    const move = await page.evaluate(() => ({
      lastMove: [...document.querySelectorAll("#coachBoard .play-square.last-move")].map((square) => square.dataset.square).sort(),
      history: document.getElementById("coachMoveHistory")?.textContent.trim() || "",
      feedback: [...document.querySelectorAll("#coachBoard .play-square.last-move")].map((square) => ({
        square: square.dataset.square,
        backgroundImage: getComputedStyle(square).backgroundImage,
        boxShadow: getComputedStyle(square).boxShadow
      }))
    }));
    assert.equal(move.lastMove.length, 2, `${name}: settled last-move feedback did not retain two squares.`);
    assert(move.feedback.every((feedback) => feedback.backgroundImage !== "none" && !/0 \/ 0\)/.test(feedback.boxShadow)),
      `${name}: last-move feedback did not provide both a color layer and a contrast ring.`);
    await page.screenshot({ path: path.join(output, `${label}-${name}-moved.png`), fullPage: false });
    return { name, viewport, ...state, selection, playerMove, move };
  } finally {
    await context.close();
  }
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: { ...process.env, E2E_PORT: String(port) },
    stdio: ["ignore", "ignore", "pipe"]
  });
  const browser = await launchChromium(chromium, { headless: true });
  try {
    await waitForServer();
    const results = [
      await capture(browser, "desktop", { width: 1366, height: 768 }, false),
      await capture(browser, "mobile", { width: 390, height: 844 }, true)
    ];
    fs.writeFileSync(path.join(output, `${label}-metrics.json`), `${JSON.stringify(results, null, 2)}\n`);
    console.log(`PASS Phase 2 visual capture (${label}) ${JSON.stringify(results)}`);
  } finally {
    await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
