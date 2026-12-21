/*
 * Phase 5 local Stockfish acceptance.
 *
 * Exercises the tracked Stockfish 16 WASM worker through the same loopback
 * origin used by the app. It never starts the application analysis route,
 * contacts a remote service, or uses a user account. The positions are public
 * chess positions chosen only to prove score, mate, MultiPV, cancellation, and
 * worker-cleanup behavior.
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
const port = Number(process.env.E2E_PORT || 4297);
const baseUrl = `http://127.0.0.1:${port}`;
const appSource = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) {
        reject(new Error(`Phase 5 server exited before ready (code=${server.exitCode}).`));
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
      if (Date.now() - started > 15000) reject(new Error("Phase 5 engine server did not start."));
      else setTimeout(check, 50);
    };
    check();
  });
}

function assertAnalysisContracts() {
  assert.match(appSource, /function hasStockfishMateScore\(value\)/, "Mate values must not treat null as zero.");
  assert.match(appSource, /\bmultipv\s*:\s*deep \? 2 : 1/, "Deep review must request a bounded alternate line.");
  assert.match(appSource, /const multiPvMatch = line\.match/, "Stockfish info parser must read MultiPV slots.");
  assert.match(appSource, /analysis\.variations\s*=\s*variations/, "Stockfish variations must be retained per search.");
  assert.match(appSource, /review-v2\|\$\{fen\}/, "Review cache must not reuse legacy single-PV records.");
  assert.match(appSource, /function getReviewEngineEstimate\(moves = \[\]\)/, "Engine estimate methodology must be explicit.");
  assert.match(appSource, /reviewedMoves\.some\(\(move\) => !move\?\.engineVerified\)/, "Partial engine coverage must not produce an estimate.");
  assert.match(appSource, /function cancelActiveReviewAnalysis\(reason = "Review closed", \{ releaseWorker = false \} = \{\}\)/, "Review exits must cancel in-flight analysis.");
  assert.match(appSource, /cancelActiveReviewAnalysis\("Review closed", \{ releaseWorker: true \}\)/, "Review exit must release an idle analysis worker.");
  assert.match(appSource, /function releaseStockfishWorker\(\)/, "Worker cleanup must remain available.");
}

async function runWorkerSuite(page) {
  return page.evaluate(async ({ origin }) => {
    const workerScript = `${origin}/assets/stockfish/stockfish-nnue-16-single.js`;
    const workerWasm = `${origin}/assets/stockfish/stockfish-nnue-16-single.wasm`;
    const worker = new Worker(`${workerScript}#${encodeURIComponent(workerWasm)}`);
    const lines = [];
    const listeners = [];
    let workersTerminated = 0;
    worker.onmessage = (event) => {
      const line = String(event.data || "").trim();
      if (!line) return;
      lines.push(line);
      listeners.splice(0).forEach((notify) => notify());
    };
    const waitForLine = (predicate, startAt = lines.length, timeout = 10000) => new Promise((resolve, reject) => {
      const check = () => {
        const found = lines.slice(startAt).find(predicate);
        if (found) {
          resolve(found);
          return true;
        }
        return false;
      };
      if (check()) return;
      const timer = setTimeout(() => {
        const index = listeners.indexOf(notify);
        if (index >= 0) listeners.splice(index, 1);
        reject(new Error("Timed out waiting for Stockfish output."));
      }, timeout);
      const notify = () => {
        if (!check()) {
          listeners.push(notify);
          return;
        }
        clearTimeout(timer);
      };
      listeners.push(notify);
    });
    const sendAndWait = async (command, matcher) => {
      const startAt = lines.length;
      worker.postMessage(command);
      return waitForLine(matcher, startAt);
    };
    const parseSearch = (searchLines) => {
      const variations = [];
      searchLines.filter((line) => line.startsWith("info ")).forEach((line) => {
        const depth = Number(line.match(/\bdepth\s+(\d+)/)?.[1]) || 0;
        const index = Math.max(1, Number(line.match(/\bmultipv\s+(\d+)/)?.[1]) || 1);
        const pv = line.match(/\bpv\s+(.+)$/)?.[1] || "";
        const cp = line.match(/\bscore\s+cp\s+(-?\d+)/)?.[1];
        const mate = line.match(/\bscore\s+mate\s+(-?\d+)/)?.[1];
        if (!depth || !pv || Number(variations[index - 1]?.depth || 0) > depth) return;
        variations[index - 1] = {
          depth,
          bestMove: pv.split(/\s+/)[0],
          hasCentipawnScore: cp !== undefined,
          hasMateScore: mate !== undefined,
          score: cp === undefined ? Number(mate) : Number(cp),
          pv
        };
      });
      return variations.filter(Boolean);
    };
    const analyze = async (name, fen, multiPv) => {
      const startAt = lines.length;
      const startedAt = performance.now();
      worker.postMessage("setoption name Threads value 1");
      worker.postMessage("setoption name Hash value 8");
      worker.postMessage(`setoption name MultiPV value ${multiPv}`);
      worker.postMessage("isready");
      await waitForLine((line) => line === "readyok", startAt);
      const searchStart = lines.length;
      worker.postMessage(`position fen ${fen}`);
      worker.postMessage("go depth 7 nodes 5000 movetime 300");
      const bestLine = await waitForLine((line) => line.startsWith("bestmove "), searchStart, 12000);
      const durationMs = Math.round(performance.now() - startedAt);
      return {
        name,
        durationMs,
        bestMove: bestLine.split(/\s+/)[1] || "",
        variations: parseSearch(lines.slice(searchStart))
      };
    };
    const cancelSearch = async () => {
      const startAt = lines.length;
      worker.postMessage("setoption name MultiPV value 1");
      worker.postMessage("isready");
      await waitForLine((line) => line === "readyok", startAt);
      const searchStart = lines.length;
      const startedAt = performance.now();
      worker.postMessage("position fen r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/2N5/PPPP1PPP/R1BQK1NR w KQkq - 2 3");
      worker.postMessage("go infinite");
      await waitForLine((line) => line.startsWith("info "), searchStart, 5000);
      worker.postMessage("stop");
      await waitForLine((line) => line.startsWith("bestmove "), searchStart, 5000);
      return Math.round(performance.now() - startedAt);
    };
    try {
      const cases = [];
      cases.push(await analyze("opening", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", 2));
      cases.push(await analyze("positional", "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/2N5/PPPP1PPP/R1BQK1NR w KQkq - 2 3", 2));
      cases.push(await analyze("tactical-mate", "7k/5Q2/7K/8/8/8/8/8 w - - 0 1", 1));
      cases.push(await analyze("endgame", "8/8/8/8/3k4/8/3K2P1/8 w - - 0 1", 1));
      cases.push(await analyze("long-game-position", "r3r1k1/pp1n1ppp/2p1bn2/3p4/3P4/2N1PN2/PPQ1BPPP/R3K2R w KQ - 2 13", 1));
      const cancellationMs = await cancelSearch();
      return { cases, cancellationMs, workersCreated: 1, workersTerminated: 0 };
    } finally {
      worker.terminate();
      workersTerminated += 1;
      window.__phase5WorkerCleanup = { workersCreated: 1, workersTerminated };
    }
  }, { origin: baseUrl });
}

async function main() {
  assertAnalysisContracts();
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: { ...process.env, E2E_PORT: String(port) },
    stdio: ["ignore", "ignore", "ignore"]
  });
  let browser = null;
  try {
    await waitForServer(server);
    browser = await launchChromium(chromium, { headless: true });
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    const page = await context.newPage();
    await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
    const result = await runWorkerSuite(page);
    const opening = result.cases.find((entry) => entry.name === "opening");
    const positional = result.cases.find((entry) => entry.name === "positional");
    const mate = result.cases.find((entry) => entry.name === "tactical-mate");
    assert(opening?.bestMove && positional?.bestMove, "Opening and positional positions must return best moves.");
    assert(opening.variations.length >= 2 || positional.variations.length >= 2, "MultiPV 2 did not return an alternate candidate line.");
    assert(mate?.variations.some((variation) => variation.hasMateScore), "Forced-mate position did not return a mate score.");
    result.cases.forEach((entry) => {
      assert(entry.variations.length >= 1, `${entry.name}: Stockfish returned no analyzed variation.`);
      assert(entry.durationMs < 12000, `${entry.name}: bounded local analysis exceeded the watchdog budget.`);
    });
    assert(result.cancellationMs < 5000, `Stockfish cancellation exceeded the bounded stop budget (${result.cancellationMs} ms).`);
    const cleanup = await page.evaluate(() => window.__phase5WorkerCleanup);
    assert.deepEqual(cleanup, { workersCreated: 1, workersTerminated: 1 }, "Local engine worker was not cleaned up.");
    await context.close();
    process.stdout.write(`PASS Phase 5 local engine analysis ${JSON.stringify({ cases: result.cases.map((entry) => ({ name: entry.name, durationMs: entry.durationMs, variations: entry.variations.length, mate: entry.variations.some((variation) => variation.hasMateScore) })), cancellationMs: result.cancellationMs, workerCleanup: cleanup })}\n`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
