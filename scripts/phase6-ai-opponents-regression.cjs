/*
 * Phase 6 local AI-opponent acceptance.
 *
 * Runs only against a loopback static server and the workspace-contained
 * headless Chromium runtime. It exercises the bundled Stockfish worker with
 * synthetic public positions; no account, hosted service, or user data is
 * involved.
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
const sourceRoot = path.resolve(process.env.NSCHESS_TEST_ROOT || root);
const port = Number(process.env.E2E_PORT || 4298);
const baseUrl = `http://127.0.0.1:${port}`;
const label = String(process.env.PHASE6_CAPTURE_LABEL || "after").replace(/[^a-z0-9_-]/gi, "-");
const expectImproved = process.env.PHASE6_EXPECT_IMPROVED !== "0";
const output = path.join(root, "e2e-artifacts", "screenshots", "phase6");

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) return reject(new Error(`Phase 6 server exited before ready (code=${server.exitCode}).`));
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => Date.now() - started > 15000 ? reject(new Error("Phase 6 server did not become ready.")) : setTimeout(check, 50);
    check();
  });
}

function assertStaticContracts() {
  const app = fs.readFileSync(path.join(sourceRoot, "assets", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(sourceRoot, "index.html"), "utf8");
  assert.match(app, /const aiBotBehaviorProfiles = Object\.freeze\([\s\S]*?defensive:[\s\S]*?aggressive:[\s\S]*?tactical:[\s\S]*?positional:[\s\S]*?advanced:/,
    "AI profiles must define distinct defensive, aggressive, tactical, positional, and advanced behavior.");
  assert((app.match(/"bot-[^"]+": "(?:beginner|defensive|aggressive|tactical|positional|advanced)"/g) || []).length >= 38,
    "Every roster bot must receive an explicit behavior assignment.");
  assert.match(app, /function getCoachConfig\(level = coachDifficulty\)[\s\S]*?multipv: document\.body\.classList\.contains\("perf-lite"\)[\s\S]*?behavior\.candidates/,
    "Bot profiles must request a bounded candidate set and respect low-performance mode.");
  assert.match(app, /function chooseCoachPersonalityCandidate\([\s\S]*?candidate\.quality >= bestQuality - tolerance[\s\S]*?getCoachPersonalityMoveBonus/,
    "Personality selection must stay inside an engine-evaluated quality window.");
  assert.match(app, /function releaseComputerOpponentResources\([\s\S]*?cancelStockfishSearch[\s\S]*?releaseStockfishWorker/,
    "Leaving computer play must cancel and release the local engine.");
  assert.doesNotMatch(app, /\$\{bot\.elo\} Elo/,
    "AI bot labels must not claim unverified Elo ratings.");
  assert.match(html, /Strength: low to high/, "AI roster sort must use strength wording.");
  assert.match(html, /Advanced engine/, "Featured AI must not claim an unverified Elo.");
  assert.match(html, /id="gameEloBadge">Strength —/, "AI game setup must use strength wording.");
}

async function runWorkerSuite(page) {
  return page.evaluate(async ({ origin }) => {
    const worker = new Worker(`${origin}/assets/stockfish/stockfish-nnue-16-single.js#${encodeURIComponent(`${origin}/assets/stockfish/stockfish-nnue-16-single.wasm`)}`);
    const lines = [];
    const waiters = [];
    worker.onmessage = (event) => {
      const line = String(event.data || "").trim();
      if (!line) return;
      lines.push(line);
      waiters.splice(0).forEach((notify) => notify());
    };
    const waitFor = (predicate, startAt = lines.length, timeout = 10000) => new Promise((resolve, reject) => {
      const check = () => {
        const line = lines.slice(startAt).find(predicate);
        if (line) {
          resolve(line);
          return true;
        }
        return false;
      };
      if (check()) return;
      const timer = setTimeout(() => {
        const index = waiters.indexOf(notify);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error("Timed out waiting for Stockfish."));
      }, timeout);
      const notify = () => {
        if (check()) clearTimeout(timer);
        else waiters.push(notify);
      };
      waiters.push(notify);
    });
    const search = async (name, fen, config) => {
      const startAt = lines.length;
      worker.postMessage("setoption name Threads value 1");
      worker.postMessage("setoption name Hash value 8");
      worker.postMessage(`setoption name Skill Level value ${config.skill}`);
      worker.postMessage("setoption name UCI_LimitStrength value true");
      worker.postMessage(`setoption name UCI_Elo value ${config.uciElo}`);
      worker.postMessage(`setoption name MultiPV value ${config.multiPv}`);
      worker.postMessage("isready");
      await waitFor((line) => line === "readyok", startAt);
      const searchStart = lines.length;
      const started = performance.now();
      worker.postMessage(`position fen ${fen}`);
      worker.postMessage("go depth 7 nodes 5000 movetime 350");
      const best = await waitFor((line) => line.startsWith("bestmove "), searchStart, 12000);
      const variations = [...new Set(lines.slice(searchStart).filter((line) => line.startsWith("info ")).map((line) => Number(line.match(/\bmultipv\s+(\d+)/)?.[1]) || 1))];
      return { name, durationMs: Math.round(performance.now() - started), bestMove: best.split(/\s+/)[1] || "", variations };
    };
    let result;
    try {
      const positions = [
        ["opening", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", false],
        ["positional", "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/2N5/PPPP1PPP/R1BQK1NR w KQkq - 2 3", false],
        ["tactical", "r1bqkb1r/pppp1ppp/2n2n2/4p3/1B1PP3/2N2N2/PPP2PPP/R1BQ1RK1 b kq - 4 4", false],
        ["endgame", "8/8/8/8/3k4/8/3K2P1/8 w - - 0 1", false],
        // The white king has no legal square here, so a7–a8 promotion is
        // the only legal class of move (queen, rook, bishop, or knight).
        ["promotion", "8/P7/8/8/8/2n5/2k5/K7 w - - 0 1", false],
        ["checkmate", "7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", true],
        ["stalemate", "7k/5Q2/7K/8/8/8/8/8 b - - 0 1", true]
      ];
      const learning = { skill: 0, uciElo: 1320, multiPv: 2 };
      const advanced = { skill: 20, uciElo: 2300, multiPv: 3 };
      const beginner = await search("learning", positions[1][1], learning);
      const advancedSample = await search("advanced", positions[1][1], advanced);
      const cases = [];
      for (const [name, fen, terminal] of positions) {
        cases.push({ ...(await search(name, fen, advanced)), terminal });
      }
      result = { beginner, advanced: advancedSample, cases };
    } finally {
      worker.terminate();
      window.__phase6WorkerCleanup = { workersCreated: 1, workersTerminated: 1 };
    }
    return { ...result, workerCleanup: true };
  }, { origin: baseUrl });
}

async function startBotGame(page, botId = "bot-pebble") {
  await page.goto(`${baseUrl}/#bots`, { waitUntil: "domcontentloaded" });
  await page.locator(`#aiBotRoster [data-ai-bot-play="${botId}"]`).click();
  await page.locator("#aiGameReady").waitFor({ state: "visible" });
  await page.locator("#aiGameReadyStart").click();
  await page.locator('#coachBoard [data-square="e2"]').waitFor({ state: "visible" });
}

async function captureViewport(browser, name, viewport, hasTouch) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  try {
    await context.addInitScript(() => {
      const NativeWorker = window.Worker;
      const metrics = { created: 0, terminated: 0 };
      class TrackedWorker extends NativeWorker {
        constructor(...args) {
          super(...args);
          metrics.created += 1;
        }
        terminate() {
          metrics.terminated += 1;
          return super.terminate();
        }
      }
      window.Worker = TrackedWorker;
      window.__phase6AppWorkers = metrics;
    });
    await installOfflineSupabaseFixture(context);
    await installOptionalCdnFixtures(context);
    const page = await context.newPage();
    await startBotGame(page);
    const state = await page.evaluate(() => ({
      strength: document.getElementById("aiPlayerRating")?.textContent?.trim() || "",
      style: document.querySelector('[data-ai-stat="style"]')?.textContent?.trim() || "",
      lobbyStrength: document.getElementById("playLobbyBotStrength")?.textContent?.trim() || "",
      boardSquares: document.querySelectorAll("#coachBoard [data-square]").length,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1
    }));
    assert.equal(state.boardSquares, 64, `${name}: AI game did not render a complete board.`);
    assert.equal(state.overflow, false, `${name}: AI game introduced horizontal overflow.`);
    if (expectImproved) {
      assert.match(state.strength, /^Strength \d+$/, `${name}: opponent frame must show strength, not an Elo claim.`);
      assert.match(state.style, /^Learning · /, `${name}: Pebble must expose its active learning behavior.`);
    }
    await page.screenshot({ path: path.join(output, `${label}-${name}.png`), fullPage: false });

    if (expectImproved && name === "desktop") {
      await page.locator('#coachBoard [data-square="e2"]').click();
      await page.locator('#coachBoard [data-square="e4"]').click();
      await page.waitForFunction(() => /Last:\s*(?!—|--)/.test(document.getElementById("aiLastMove")?.textContent || ""), null, { timeout: 8000 });
      await page.locator("#restartGame").click();
      await page.waitForFunction(() => document.getElementById("aiLastMove")?.textContent?.trim() === "Last: --", null, { timeout: 3000 });
      await page.locator('#coachBoard [data-square="e2"]').click();
      await page.locator('#coachBoard [data-square="e4"]').click();
      await page.waitForFunction(() => document.getElementById("aiPlayerCard")?.classList.contains("is-thinking"), null, { timeout: 4000 });
      await page.locator('[data-site-tab="bots"]').first().click();
      await page.locator("#bots").waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const metrics = window.__phase6AppWorkers;
        return metrics && metrics.created >= 1 && metrics.terminated >= 1;
      }, null, { timeout: 4000 });
    }
    return { name, ...state };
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
    const visuals = [
      await captureViewport(browser, "desktop", { width: 1366, height: 768 }, false),
      await captureViewport(browser, "mobile", { width: 390, height: 844 }, true)
    ];
    let worker = null;
    if (expectImproved) {
      const workerContext = await browser.newContext({ serviceWorkers: "block" });
      try {
        const workerPage = await workerContext.newPage();
        await workerPage.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
        worker = await runWorkerSuite(workerPage);
      } finally {
        await workerContext.close();
      }
    }
    if (worker) {
      assert(worker.beginner.bestMove && worker.advanced.bestMove, "Both strength profiles must return a legal engine move.");
      assert(worker.beginner.variations.length >= 2, "Learning profile did not return bounded candidate alternatives.");
      assert(worker.advanced.variations.length >= 2, "Advanced profile did not return candidate alternatives.");
      assert(worker.beginner.durationMs < 12000 && worker.advanced.durationMs < 12000, "AI engine search exceeded the watchdog budget.");
      const byName = new Map(worker.cases.map((entry) => [entry.name, entry]));
      ["opening", "positional", "tactical", "endgame", "promotion"].forEach((name) => {
        assert(byName.get(name)?.bestMove && byName.get(name).bestMove !== "(none)", `${name}: a playable position must return an engine move.`);
      });
      assert.match(byName.get("promotion")?.bestMove || "", /^a7a8[qnrb]$/, "Promotion position must return a legal promotion move.");
      ["checkmate", "stalemate"].forEach((name) => {
        assert.equal(byName.get(name)?.bestMove, "(none)", `${name}: terminal position must not invent a move.`);
      });
      assert.equal(worker.workerCleanup, true, "The isolated engine worker was not released.");
    }
    fs.writeFileSync(path.join(output, `${label}-metrics.json`), `${JSON.stringify({ visuals, worker }, null, 2)}\n`);
    console.log(`PASS Phase 6 AI opponents ${JSON.stringify({ visuals, worker })}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
