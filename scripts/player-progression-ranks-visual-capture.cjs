/* Workspace-only visual evidence generator for Phase 02. It never contacts a
 * hosted service: the account is an in-memory local fixture and the gallery
 * uses the exact current SVG crest paths and palette values. */
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.PLAYER_PROGRESSION_VISUAL_PORT || 4333);
const baseUrl = `http://127.0.0.1:${port}`;
const output = path.join(root, "e2e-artifacts", "screenshots", "player-progression-ranks", "review");
const galleryPath = path.join(root, "e2e-artifacts", "player-progression-ranks-artwork-gallery.html");

const silhouettes = Object.freeze({
  bronze: "M24 4 40 11v13c0 10-6.6 16-16 20C14.6 40 8 34 8 24V11L24 4Z",
  silver: "M24 3 42 12v12c0 10.9-7.4 17.8-18 21C13.4 41.8 6 34.9 6 24V12L24 3Z",
  gold: "M24 3 42 10l-3 23-15 12L9 33 6 10 24 3Z",
  platinum: "M24 2 38 7l8 15-8 17-14 7-14-7-8-17 8-15L24 2Z",
  diamond: "M24 2 44 15 35 40 24 47 13 40 4 15 24 2Z",
  master: "M24 2 34 10l11-3-4 12 5 8-12 16-10 5-10-5L2 27l5-8L3 7l11 3L24 2Z",
  grandmaster: "M24 2 31 9l7-5 2 11 8 5-7 20-17 7-17-7L1 20l8-5 2-11 7 5L24 2Z",
  legend: "M24 1 31 10l10-4-1 12 8 7-8 17-16 7-16-7L0 25l8-7L7 6l10 4L24 1Z"
});
const leagues = [
  ["bronze", "Bronze III"], ["silver", "Silver III"], ["gold", "Gold III"], ["platinum", "Platinum III"],
  ["diamond", "Diamond III"], ["master", "Master III"], ["grandmaster", "Grandmaster III"], ["legend", "Legend"]
];

function leagueSvg(key, scale = "") {
  const ornament = key === "legend"
    ? '<path class="ornament" d="m24 16 2.5 5.5 6 .5-4.5 4 1.4 5.8-5.4-3.1-5.4 3.1 1.4-5.8-4.5-4 6-.5L24 16Z"/>'
    : '<circle class="pip" cx="19" cy="26" r="1.55"/><circle class="pip" cx="24" cy="26" r="1.55"/><circle class="pip" cx="29" cy="26" r="1.55"/>';
  return `<svg class="league-mark ${scale}" viewBox="0 0 48 48" aria-hidden="true"><path class="crest" d="${silhouettes[key]}"/><path class="inset" d="M24 12 33 17v9c0 5.5-3.7 9.2-9 11-5.3-1.8-9-5.5-9-11v-9l9-5Z"/>${ornament}</svg>`;
}

function levelSvg(level, scale = "") {
  const prestige = level >= 100 ? "legend" : level >= 75 ? "grandmaster" : level >= 50 ? "master" : level >= 20 ? "guardian" : "explorer";
  const inner = level >= 20 ? '<circle class="inner-ring" cx="24" cy="24" r="15.1"/>' : "";
  const frame = level >= 50 ? '<path class="metal-frame" d="M24 3.8 33 10l7.2 14-7.2 14L24 44.2 15 38 7.8 24 15 10 24 3.8Z"/>' : "";
  const grandmaster = level >= 75 ? '<path class="laurel" d="M10.8 17.5c-3.2 3.1-3.4 10.2.5 14.6M8.9 23.6l4.8.2m-3 4.1 4.2-2.1M37.2 17.5c3.2 3.1 3.4 10.2-.5 14.6m1.9-8.5-4.8.2m3 4.1-4.2-2.1"/><path class="crown" d="M16.1 12.5 19.2 15l4.8-5.3 4.8 5.3 3.1-2.5-1 6.3H17.1l-1-6.3Z"/>' : "";
  const legend = level >= 100 ? '<path class="legend-rays" d="M24 1.6v4.2M24 42.2v4.2M1.6 24h4.2M42.2 24h4.2M8.2 8.2l3 3M36.8 36.8l3 3M39.8 8.2l-3 3M11.2 36.8l-3 3"/>' : "";
  return `<svg class="level-mark ${prestige} ${scale}" viewBox="0 0 48 48" aria-hidden="true"><circle class="orbit" cx="24" cy="24" r="19"/><path class="star" d="m24 8 3.8 11.8L40 24l-12.2 4.2L24 40l-4.2-11.8L8 24l11.8-4.2L24 8Z"/>${inner}${frame}${grandmaster}${legend}<path class="core" d="M24 16v16M16 24h16"/></svg>`;
}

function galleryHtml() {
  const leagueTiles = leagues.map(([key, label]) => `<article class="league-tile ${key}"><div class="large-mark">${leagueSvg(key)}</div><div class="tile-copy"><strong>${label}</strong><small>NsChess League</small></div><span class="interface-sample">${leagueSvg(key, "small")}<b>${label}</b></span></article>`).join("");
  const levels = [[1, "Explorer", 0], [20, "Guardian", 360], [50, "Master", 1100], [75, "Grandmaster", 1700], [100, "Legend", 2500]]
    .map(([level, title, xp]) => `<article class="level-tile"><div class="large-mark">${levelSvg(level)}</div><div class="tile-copy"><strong>Level ${level}</strong><small>${title} · ${xp.toLocaleString()} XP</small></div><span class="interface-sample level-sample">${levelSvg(level, "small")}<b>${level}</b></span></article>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NsChess progression artwork</title><style>
    :root{color-scheme:dark;--ink:#edf3f6;--muted:#aab7c7;--panel:#10243b;--line:#314a64;--gold:#e0bd68;--navy:#071220}*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 50% 0,#142d49 0,#071220 52%,#040a13 100%);color:var(--ink);font-family:Arial,sans-serif}main{width:min(1520px,calc(100% - 64px));margin:0 auto;padding:46px 0 56px}.eyebrow{color:var(--gold);font-size:12px;font-weight:800;letter-spacing:.13em;text-transform:uppercase}h1{font-size:40px;margin:8px 0 6px}p{color:var(--muted);max-width:68ch;line-height:1.5;margin:0 0 34px}.section{border:1px solid rgba(224,189,104,.24);border-radius:22px;background:linear-gradient(150deg,rgba(16,36,59,.94),rgba(8,19,34,.94));box-shadow:inset 0 1px rgba(255,255,255,.04);padding:25px;margin-block:22px}.section h2{margin:0 0 17px;font-size:21px}.league-grid{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:10px}.league-tile,.level-tile{--accent:#bf8a62;display:grid;justify-items:center;gap:9px;padding:14px 8px 12px;min-width:0;border:1px solid color-mix(in srgb,var(--accent) 50%,transparent);border-radius:14px;background:linear-gradient(145deg,color-mix(in srgb,var(--accent) 14%,#0c1d31),rgba(5,14,25,.86))}.league-tile.silver{--accent:#becadb}.league-tile.gold{--accent:#e0bd68}.league-tile.platinum{--accent:#83c9c8}.league-tile.diamond{--accent:#83b9e4}.league-tile.master{--accent:#c08cc8}.league-tile.grandmaster{--accent:#e48383}.league-tile.legend{--accent:#f1cf70}.large-mark{width:96px;height:96px;display:grid;place-items:center;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--accent) 20%,transparent),transparent 68%)}.league-mark,.level-mark{width:88px;height:88px;color:var(--accent)}.crest{fill:currentColor;opacity:.82}.inset{fill:rgba(7,17,31,.74);stroke:rgba(255,249,228,.78);stroke-width:1.35}.pip,.ornament{fill:#fff6d9}.tile-copy{text-align:center}.tile-copy strong{display:block;font-size:14px}.tile-copy small{display:block;margin-top:3px;color:color-mix(in srgb,var(--accent) 76%,var(--muted));font-size:11px;font-weight:700}.interface-sample{display:inline-flex;align-items:center;gap:5px;min-height:27px;padding:3px 7px 3px 3px;border:1px solid color-mix(in srgb,var(--accent) 45%,transparent);border-radius:8px;background:rgba(8,20,35,.65);font-size:10px;white-space:nowrap}.league-mark.small,.level-mark.small{width:21px;height:21px}.level-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:11px}.level-tile{--accent:#99cec8;grid-template-columns:auto 1fr;justify-items:start;padding:16px}.level-tile .large-mark{grid-row:span 2;width:76px;height:76px}.level-tile .level-mark{width:66px;height:66px}.orbit{fill:rgba(104,177,169,.09);stroke:currentColor;stroke-width:2.2}.star{fill:currentColor;opacity:.78}.core{fill:none;stroke:#e5f3ec;stroke-linecap:round;stroke-width:1.65}.inner-ring,.metal-frame,.laurel,.crown,.legend-rays{fill:none;stroke:#dfc579;stroke-linecap:round;stroke-linejoin:round}.guardian .inner-ring{stroke:rgba(229,243,236,.8);stroke-dasharray:2 2.2;stroke-width:1.15}.master .inner-ring,.grandmaster .inner-ring,.legend .inner-ring{stroke:rgba(229,243,236,.8);stroke-width:1.1}.master .metal-frame,.grandmaster .metal-frame{stroke-width:1.35}.grandmaster .laurel,.legend .laurel{stroke-width:1.3}.grandmaster .crown,.legend .crown{fill:rgba(222,197,121,.14);stroke-width:1.2}.legend .metal-frame{stroke:#f1cf70;stroke-width:1.5}.legend .crown{fill:rgba(241,207,112,.18);stroke-width:1.25}.legend .legend-rays{stroke:#f8df91;stroke-width:1.35}.level-tile .tile-copy{text-align:left}.level-tile .interface-sample{grid-column:2}.note{font-size:12px;color:var(--muted);margin-top:14px}@media(max-width:980px){.league-grid{grid-template-columns:repeat(4,minmax(0,1fr))}.level-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:560px){main{width:min(100% - 28px,620px);padding:24px 0}.league-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.level-grid{grid-template-columns:1fr}h1{font-size:29px}.section{padding:16px}}
  </style></head><body><main><span class="eyebrow">Phase 02R · exact current geometry</span><h1>NsChess League & Player Level artwork</h1><p>Static visual reference only. These are the same lightweight inline SVG paths and palette values used by the current local implementation; no account values or live data are represented.</p><section class="section"><h2>Competitive League crest lineup</h2><div class="league-grid">${leagueTiles}</div><p class="note">Each tile shows the enlarged artwork and its actual compact interface treatment.</p></section><section class="section"><h2>Player Level prestige path</h2><div class="level-grid">${levels}</div><p class="note">Player Level remains a circular compass-star system; guard ring, metal frame, laurels/crown, and static Legend rays progressively add prestige without becoming a League crest.</p></section></main></body></html>`;
}

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const tryRequest = () => {
      if (!server.pid || server.exitCode !== null) return reject(new Error("Visual capture server ended before readiness."));
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) return resolve();
        retry();
      });
      request.once("error", retry);
    };
    const retry = () => Date.now() - startedAt > 15000 ? reject(new Error("Visual capture server did not become ready.")) : setTimeout(tryRequest, 50);
    tryRequest();
  });
}

async function localContext(browser, { viewport, hasTouch, withAccount = false } = {}) {
  const context = await browser.newContext({ viewport, hasTouch, serviceWorkers: "block" });
  await context.addInitScript((authenticated) => {
    const accountId = "league-player-001";
    const account = {
      authUserId: accountId,
      publicId: accountId,
      username: "LeaguePlayer",
      email: "league-player@example.test",
      profileData: { public_id: accountId, username: "LeaguePlayer", rating: 1650, xp: 1100, coins: 0, wins: 8, losses: 3, draws: 1, title: "Castle Defender" }
    };
    try {
      localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
      if (authenticated) {
        const state = {
          completedGames: [{ id: "visual-reviewed-game", result: "win", opponentName: "ArenaRook", opponentTitle: "Chess Player", opponentRating: 2500, mode: "Rated", moves: 42, completedAt: "2026-10-19T00:00:00Z", side: "White", termination: "Checkmate" }],
          gameStats: { wins: 8, draws: 1, played: 12 }
        };
        localStorage.setItem("checkmateQuest.accountWorkspaces.v1", JSON.stringify({ version: 1, accounts: { [accountId]: { updatedAt: "2026-10-19T00:00:00Z", values: { "checkmateQuest.puzzles.v1": JSON.stringify(state) } } } }));
        window.CheckmateQuestAuthProvider = {
          getSession: async () => ({ ...account, profileData: { ...account.profileData } }),
          getCachedAccount: () => ({ ...account, profileData: { ...account.profileData } }),
          onAuthStateChange: async () => () => {},
          getPlayerProgression: async () => ({ xp: 1100, puzzleAttempts: 0, puzzleCorrect: 0, puzzleFailed: 0, puzzleAccuracy: null, streak: 0, dailyPuzzleCompleted: false, dailyGoals: { puzzles: 0, puzzleTarget: 3 }, completedLessons: [] }),
          getLeaderboard: async () => ({ entries: [
            { publicId: accountId, username: "LeaguePlayer", gameRating: 1650, puzzleRating: 800, statistics: { gamesPlayed: 12, wins: 8 }, updatedAt: "2026-10-19T00:00:00Z" },
            { publicId: "league-player-002", username: "ArenaRook", gameRating: 2500, puzzleRating: 1200, statistics: { gamesPlayed: 22, wins: 15 }, updatedAt: "2026-10-19T00:00:01Z" }
          ] }),
          subscribeLeaderboard: async () => () => {}
        };
      }
    } catch {}
  }, withAccount);
  await context.route("https://**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.href === "https://cdn.jsdelivr.net/npm/lucide@0.468.0/dist/umd/lucide.min.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
    if (url.hostname === "fonts.googleapis.com") return route.fulfill({ status: 200, contentType: "text/css", body: "" });
    if (url.hostname === "fonts.gstatic.com") return route.fulfill({ status: 200, contentType: "font/woff2", body: Buffer.alloc(0) });
    return route.abort();
  });
  return context;
}

async function captureApp(browser, name, { viewport, hasTouch, hash, selector, before = null, elementOnly = false }) {
  const context = await localContext(browser, { viewport, hasTouch, withAccount: true });
  try {
    const page = await context.newPage();
    await page.goto(`${baseUrl}/${hash}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 15000 });
    if (before) await before(page);
    const target = page.locator(selector);
    await target.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    if (elementOnly) await target.screenshot({ path: path.join(output, `${name}.png`) });
    else await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: false });
  } finally {
    await context.close();
  }
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(galleryPath, galleryHtml());
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], { cwd: root, env: { ...process.env, E2E_PORT: String(port) }, stdio: ["ignore", "ignore", "ignore"] });
  let browser = null;
  try {
    await waitForServer(server);
    browser = await launchChromium(chromium, { headless: true });
    const artwork = await browser.newPage({ viewport: { width: 1600, height: 960 } });
    await artwork.goto(`${baseUrl}/e2e-artifacts/player-progression-ranks-artwork-gallery.html`, { waitUntil: "domcontentloaded" });
    await artwork.screenshot({ path: path.join(output, "01-artwork-lineup.png"), fullPage: true });
    await artwork.close();
    await captureApp(browser, "02-authenticated-home-header-desktop", { viewport: { width: 1440, height: 900 }, hasTouch: false, hash: "#top", selector: ".home-command-deck" });
    await captureApp(browser, "03-authenticated-profile-desktop", { viewport: { width: 1440, height: 900 }, hasTouch: false, hash: "#login", selector: "details.profile-performance", before: async (page) => page.locator("details.profile-performance > summary").click(), elementOnly: true });
    await captureApp(browser, "04-competitive-leaderboard-desktop", { viewport: { width: 1440, height: 900 }, hasTouch: false, hash: "#leaderboards", selector: "#leaderboards" });
    await captureApp(browser, "05-completed-match-result-desktop", { viewport: { width: 1440, height: 900 }, hasTouch: false, hash: "#login", selector: ".profile-history-section", before: async (page) => page.locator("details.profile-enhancements > summary").click(), elementOnly: true });
    await captureApp(browser, "06-authenticated-mobile", { viewport: { width: 390, height: 844 }, hasTouch: true, hash: "#login", selector: ".profile-progression-identity", before: async (page) => page.locator("details.profile-performance > summary").click() });
    console.log(`Captured Phase 02 visual evidence in ${output}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
