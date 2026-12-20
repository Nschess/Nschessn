/*
 * Phase 4 review navigation regression.
 *
 * Uses a generated local-only chess record and the workspace-contained
 * Chromium runtime. The fixture covers en passant and castling without an
 * account, hosted service, or external browser.
 */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { installOptionalCdnFixtures } = require("./e2e-runtime-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.E2E_PORT || 4294);
const baseUrl = `http://127.0.0.1:${port}`;
const label = String(process.env.PHASE4_CAPTURE_LABEL || "after").replace(/[^a-z0-9_-]/gi, "-");
const expectImproved = process.env.PHASE4_EXPECT_IMPROVED !== "0";
const output = path.join(root, "e2e-artifacts", "screenshots", "phase4");
const fixtureUserId = "00000000-0000-4000-8000-000000000004";

function installAuthenticatedReviewFixture(context, review) {
  return context.addInitScript(({ userId, savedReview }) => {
    const user = {
      id: userId,
      email: "phase4-review@example.invalid",
      created_at: "2026-01-01T00:00:00.000Z",
      user_metadata: { username: "Phase4Review" }
    };
    const session = {
      access_token: "phase4-review-access-token",
      refresh_token: "phase4-review-refresh-token",
      user
    };
    const savedState = {
      bankVersion: "strict-stockfish-verified-v7",
      activePlan: "main",
      currentPuzzle: 0,
      solved: [],
      xp: 250,
      coins: 0,
      matchReviews: [savedReview],
      completedGames: [],
      store: {},
      flexBadges: { badges: ["rookie"], equippedBadge: "rookie" }
    };
    localStorage.setItem("checkmateQuest.accountWorkspaceOwner.v1", userId);
    // The startup account-isolation guard snapshots the current workspace
    // before clearing it. Seed both sides of that documented contract so the
    // fixture models an existing signed-in browser, not an invented bypass.
    localStorage.setItem("checkmateQuest.puzzles.v1", JSON.stringify(savedState));
    localStorage.setItem("checkmateQuest.accountWorkspaces.v1", JSON.stringify({
      version: 1,
      accounts: {
        [userId]: {
          updatedAt: "2026-10-19T00:00:00.000Z",
          values: { "checkmateQuest.puzzles.v1": JSON.stringify(savedState) }
        }
      }
    }));
    const unavailable = () => ({ data: null, error: { code: "E2E_SUPABASE_OFFLINE", message: "Supabase is intentionally unavailable in this deterministic test." } });
    window.supabase = {
      createClient: () => ({
        auth: {
          getSession: async () => ({ data: { session }, error: null }),
          getUser: async () => ({ data: { user }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } }, error: null }),
          signOut: async () => ({ data: null, error: null }),
          startAutoRefresh() {},
          stopAutoRefresh() {}
        },
        rpc: async () => unavailable(),
        from: () => ({ select: async () => ({ data: [], error: null }) }),
        channel: () => ({ on() { return this; }, subscribe() { return this; }, unsubscribe() {} }),
        removeChannel() {}
      })
    };
  }, { userId: fixtureUserId, savedReview: review });
}

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (!server.pid || server.exitCode !== null) {
        reject(new Error(`Phase 4 review server exited before it became ready (code=${server.exitCode}).`));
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
      if (Date.now() - started > 15000) reject(new Error("Phase 4 review server did not start."));
      else setTimeout(check, 50);
    };
    check();
  });
}

async function buildReviewFixture() {
  const { Chess } = await import(pathToFileURL(path.join(root, "assets", "vendor", "chess.js-1.0.0.mjs")).href);
  const game = new Chess();
  const line = [
    ["e2", "e4"], ["a7", "a6"], ["e4", "e5"], ["d7", "d5"], ["e5", "d6"], ["g8", "f6"],
    ["g1", "f3"], ["e7", "e6"], ["f1", "e2"], ["f8", "e7"], ["e1", "g1"], ["e8", "g8"]
  ];
  const moves = line.map(([from, to], index) => {
    const fenBefore = game.fen();
    const made = game.move({ from, to });
    assert(made, `Fixture move ${from}-${to} must be legal.`);
    return {
      ply: index + 1,
      moveNumber: Math.ceil((index + 1) / 2),
      san: made.san,
      from: made.from,
      to: made.to,
      promotion: made.promotion || "",
      color: made.color,
      captured: made.captured || "",
      flags: made.flags || "",
      fenBefore,
      fenAfter: game.fen(),
      phase: "Opening",
      label: index === 4 ? "Excellent" : "Good",
      cpLoss: 0,
      engineVerified: false,
      evalBefore: 50,
      evalBeforeText: "--",
      eval: 50,
      evalText: "--",
      best: "",
      bestFrom: "",
      bestTo: "",
      bestPromotion: "",
      pvUci: "",
      pv: "",
      tactic: index === 4 ? "en passant" : index >= 10 ? "king safety" : "development",
      explanation: "Local regression fixture."
    };
  });
  return {
    id: "phase4-review-fixture",
    date: "2026-10-19T00:00:00.000Z",
    pgn: game.pgn(),
    fen: game.fen(),
    moves,
    whiteAccuracy: 92,
    blackAccuracy: 90,
    analysis: { mode: "Quick engine", verifiedMoves: 0, totalMoves: moves.length },
    provenance: { source: "local", authority: "client" },
    criticalMoments: [moves[4]],
    summary: {
      opening: "Local review fixture",
      turning: `${moves[4].ply}. ${moves[4].san}`,
      mvp: moves[4].san,
      mistake: "No major mistake found.",
      chances: "A concise local replay.",
      result: "Game finished.",
      tip: "Verify the historical board without changing the game."
    }
  };
}

function staticContract() {
  const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(app, /function showReviewPly\(/, "Review navigation path is missing.");
  assert.match(app, /function renderReviewMoveHistory\(/, "Review move history is missing.");
  assert.match(app, /function isGameReviewRoute\(/, "Review must stay isolated from active Play.");
  assert.match(app, /playWorkspace\?\.setAttribute\("inert", ""\)/, "Review must make the live Play workspace inert.");
  assert.match(app, /function isReviewPlaybackPosition\([\s\S]*?is-review-page/, "Recorded review positions must be identified explicitly.");
  assert.match(app, /function makeCoachMove\([\s\S]*?if \(isReviewPlaybackPosition\(\)\) return false;/,
    "Review navigation must never enter the live move path.");
  assert.match(app, /event\.key === "ArrowLeft"[\s\S]*?stepReview\(-1\)[\s\S]*?event\.key === "ArrowRight"[\s\S]*?stepReview\(1\)/,
    "Review keyboard navigation must stay scoped to the review route.");
  if (expectImproved) {
    assert.match(html, /id="reviewFirst"/, "Review needs a First-position control.");
    assert.match(html, /id="reviewLatest"/, "Review needs a Latest-position control.");
    assert.match(app, /function getReviewNavigationKey\(/, "Review navigation should retain stable controls between positions.");
    assert.match(app, /function createReviewPosition\(/, "Review should use recorded position snapshots where available.");
    assert.match(app, /event\.key === "Home"[\s\S]*?showReviewPly\(0\)/, "Home must jump to the first review position.");
    assert.match(app, /event\.key === "End"[\s\S]*?showReviewPly\(activeMatchReview\.moves\.length - 1\)/, "End must jump to the latest review position.");
  }
}

async function openFixtureReview(page, fixture) {
  await page.goto(`${baseUrl}/#game-review`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForFunction(() => document.getElementById("gameReview")?.classList.contains("is-review-page")
      && document.querySelectorAll("#reviewBoardSlot [data-square]").length === 64, null, { timeout: 30000 });
  } catch (error) {
    const diagnostics = await page.evaluate(() => ({
      hash: location.hash,
      reviewClass: document.getElementById("gameReview")?.className || "",
      reviewHidden: document.getElementById("gameReviewWorkspace")?.hidden ?? null,
      savedReviews: JSON.parse(localStorage.getItem("checkmateQuest.puzzles.v1") || "{}").matchReviews?.length || 0,
      authState: document.documentElement.dataset.authState || "",
      workspaceOwner: localStorage.getItem("checkmateQuest.accountWorkspaceOwner.v1") || "",
      workspaceValues: Object.keys(JSON.parse(localStorage.getItem("checkmateQuest.accountWorkspaces.v1") || "{}").accounts || {}),
      authDebug: window.__nschessAuthDebugLog || [],
      squares: document.querySelectorAll("#reviewBoardSlot [data-square]").length,
      playReady: document.getElementById("playWorkspace")?.dataset.ready || ""
    }));
    throw new Error(`Fixture review did not open: ${JSON.stringify(diagnostics)}`, { cause: error });
  }
  const count = await page.locator("#reviewCenterTimeline .review-timeline-item").count();
  assert.equal(count, fixture.moves.length, "Review timeline did not contain the generated move record.");
}

async function goToPly(page, index) {
  const target = expectImproved
    ? page.locator(`#reviewCenterTimeline .review-timeline-item[data-review-index="${index}"]`)
    : page.locator("#reviewCenterTimeline .review-timeline-item").nth(index);
  await target.click();
  await page.waitForFunction((expected) => document.getElementById("reviewCurrentMoveStatus")?.textContent.includes(`Move ${expected}`), index + 1);
}

async function readState(page) {
  return page.evaluate(() => {
    const pieceAt = (square) => {
      const node = document.querySelector(`#coachBoard [data-square="${square}"] .piece-symbol, #coachBoard [data-square="${square}"] .piece-svg`);
      return node?.getAttribute("data-piece") || node?.dataset?.piece || node?.textContent?.trim() || "";
    };
    const selected = (selector) => [...document.querySelectorAll(selector)].filter((item) => item.getAttribute("aria-current") === "true");
    return {
      status: document.getElementById("reviewCurrentMoveStatus")?.textContent.trim() || "",
      reviewRoute: document.getElementById("gameReview")?.classList.contains("is-review-page") || false,
      playInert: document.getElementById("playWorkspace")?.hasAttribute("inert") || false,
      boardSquares: document.querySelectorAll("#coachBoard [data-square]").length,
      e5: pieceAt("e5"),
      d5: pieceAt("d5"),
      d6: pieceAt("d6"),
      e1: pieceAt("e1"),
      f1: pieceAt("f1"),
      g1: pieceAt("g1"),
      e8: pieceAt("e8"),
      f8: pieceAt("f8"),
      g8: pieceAt("g8"),
      activeTimeline: selected("#reviewCenterTimeline .review-timeline-item").length,
      activeHistory: selected("#moveHistory .review-move-history-item").length,
      activeGraph: selected("#reviewCenterGraph [role=button]").length,
      draggableSquares: [...document.querySelectorAll("#coachBoard [data-square]")].filter((square) => square.draggable).length,
      firstDisabled: document.getElementById("reviewFirst")?.disabled ?? null,
      previousDisabled: document.getElementById("reviewPrev")?.disabled ?? null,
      nextDisabled: document.getElementById("reviewNext")?.disabled ?? null,
      latestDisabled: document.getElementById("reviewLatest")?.disabled ?? null,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1
    };
  });
}

async function captureCase(browser, fixture, name, viewport, hasTouch) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  try {
    await context.route("**/api/auth-config", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        url: "https://phase4-review.invalid",
        anonKey: "phase4-review-public-key",
        authRedirectOrigins: [baseUrl]
      })
    }));
    await installAuthenticatedReviewFixture(context, fixture);
    await installOptionalCdnFixtures(context);
    const page = await context.newPage();
    await openFixtureReview(page, fixture);
    await goToPly(page, 4); // exd6 e.p.
    const enPassant = await readState(page);
    assert.equal(enPassant.boardSquares, 64, `${name}: review board did not render.`);
    assert.equal(enPassant.reviewRoute, true, `${name}: review route was not active.`);
    assert.equal(enPassant.playInert, true, `${name}: live Play workspace was not inert during review.`);
    assert(enPassant.d6.length > 0 && !enPassant.e5 && !enPassant.d5,
      `${name}: en passant position was not reconstructed: ${JSON.stringify(enPassant)}.`);
    assert.equal(enPassant.draggableSquares, 0, `${name}: historical review position exposed movable pieces.`);
    assert.equal(enPassant.overflow, false, `${name}: review introduced horizontal overflow.`);
    const boardBeforeReadOnlyClicks = await page.locator("#coachBoard [data-square]").evaluateAll((squares) => (
      squares.map((square) => `${square.dataset.square}:${square.dataset.pieceKey || "empty"}`).join("|")
    ));
    await page.locator('#coachBoard [data-square="d6"]').click();
    await page.locator('#coachBoard [data-square="d7"]').click();
    const boardAfterReadOnlyClicks = await page.locator("#coachBoard [data-square]").evaluateAll((squares) => (
      squares.map((square) => `${square.dataset.square}:${square.dataset.pieceKey || "empty"}`).join("|")
    ));
    assert.equal(boardAfterReadOnlyClicks, boardBeforeReadOnlyClicks,
      `${name}: a historical board click changed the review position.`);
    await page.screenshot({ path: path.join(output, `${label}-${name}-en-passant.png`), fullPage: false });

    if (!expectImproved) return { name, viewport, enPassant };

    const nodeRetention = await page.evaluate(() => {
      window.__phase4ReviewNodes = {
        timeline: document.querySelector("#reviewCenterTimeline .review-timeline-item"),
        history: document.querySelector("#moveHistory .review-move-history-item"),
        graph: document.querySelector("#reviewCenterGraph [role=button]")
      };
      return Boolean(window.__phase4ReviewNodes.timeline && window.__phase4ReviewNodes.history && window.__phase4ReviewNodes.graph);
    });
    assert.equal(nodeRetention, true, `${name}: expected stable review navigation nodes.`);

    const firstStarted = Date.now();
    await page.locator("#reviewFirst").click();
    await page.waitForFunction(() => document.getElementById("reviewCurrentMoveStatus")?.textContent.includes("Move 1"));
    const firstElapsed = Date.now() - firstStarted;
    const first = await readState(page);
    assert.equal(first.firstDisabled, true, `${name}: First must disable at the opening review position.`);
    assert.equal(first.previousDisabled, true, `${name}: Previous must disable at the opening review position.`);
    assert.equal(first.activeTimeline, 1, `${name}: timeline did not keep one current item.`);
    assert.equal(first.activeHistory, 1, `${name}: move history did not keep one current item.`);
    assert.equal(first.activeGraph, 1, `${name}: graph did not keep one current item.`);

    await page.keyboard.press("End");
    await page.waitForFunction((expected) => document.getElementById("reviewCurrentMoveStatus")?.textContent.includes(`Move ${expected}`), fixture.moves.length);
    const latest = await readState(page);
    assert.equal(latest.nextDisabled, true, `${name}: Next must disable at the latest review position.`);
    assert.equal(latest.latestDisabled, true, `${name}: Latest must disable at the latest review position.`);
    assert(latest.g1.length > 0 && latest.f1.length > 0 && latest.g8.length > 0 && latest.f8.length > 0,
      `${name}: castling position was not reconstructed: ${JSON.stringify(latest)}.`);
    assert.equal(latest.activeTimeline, 1, `${name}: latest position lost timeline selection.`);
    assert.equal(latest.activeHistory, 1, `${name}: latest position lost move-history selection.`);
    assert.equal(latest.activeGraph, 1, `${name}: latest position lost graph selection.`);

    const retained = await page.evaluate(() => {
      const expected = window.__phase4ReviewNodes;
      return Boolean(expected
        && expected.timeline === document.querySelector("#reviewCenterTimeline .review-timeline-item")
        && expected.history === document.querySelector("#moveHistory .review-move-history-item")
        && expected.graph === document.querySelector("#reviewCenterGraph [role=button]"));
    });
    assert.equal(retained, true, `${name}: review navigation unnecessarily rebuilt stable controls.`);
    assert(firstElapsed < 1000, `${name}: First-position navigation exceeded one second (${firstElapsed}ms).`);
    await page.screenshot({ path: path.join(output, `${label}-${name}-latest.png`), fullPage: false });
    return { name, viewport, enPassant, first, latest, firstElapsed, retained };
  } finally {
    await context.close();
  }
}

async function main() {
  staticContract();
  fs.mkdirSync(output, { recursive: true });
  const fixture = await buildReviewFixture();
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: { ...process.env, E2E_PORT: String(port) },
    stdio: ["ignore", "ignore", "ignore"]
  });
  const browser = await launchChromium(chromium, { headless: true });
  try {
    await waitForServer(server);
    const results = [
      await captureCase(browser, fixture, "desktop", { width: 1366, height: 768 }, false),
      await captureCase(browser, fixture, "mobile", { width: 390, height: 844 }, true)
    ];
    fs.writeFileSync(path.join(output, `${label}-metrics.json`), `${JSON.stringify(results, null, 2)}\n`);
    console.log(`PASS Phase 4 review navigation (${label}) ${JSON.stringify(results)}`);
  } finally {
    await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
