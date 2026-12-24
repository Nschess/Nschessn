"use strict";

// Owner-operated, two-account live acceptance runner for the already-reviewed
// production project.  This is deliberately separate from e2e-runner.cjs:
// that fixture runner blocks production and must remain incapable of touching
// it.  This runner never uses an admin/service key, never creates fixtures,
// never writes files containing test data, and only performs ordinary actions
// through the frozen browser client as the two owner-authorized accounts.

const { execFileSync, spawn } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");

const workspace = path.resolve(__dirname, "..");
const candidate = "dd11f50a6f29a5c5b9327ea4fc15362c6ff5afaf";
const productionUrl = "https://jfrvoykwowzthlvzwsmi.supabase.co";
const loopbackOrigin = "http://127.0.0.1:4173";
const expectedCapabilities = [
  "social-legacy-profiles",
  "social-legacy-challenges",
  "social-legacy-connections"
];
const actionTimeoutMs = 20_000;
const pollingTimeoutMs = 25_000;
const testMessage = "NsChess automated acceptance message.";

class AcceptanceFailure extends Error {
  constructor(message, { critical = false, status = "FAIL" } = {}) {
    super(message);
    this.critical = critical;
    this.status = status;
  }
}

function assert(condition, message, options = {}) {
  if (!condition) throw new AcceptanceFailure(message, options);
}

function conciseFailure(error) {
  if (error?.status === "UNVERIFIED") return "unverified prerequisite";
  if (/timeout/i.test(String(error?.message || ""))) return "timed out";
  if (/auth|login|session/i.test(String(error?.message || ""))) return "authentication was rejected or unavailable";
  return "operation was rejected or did not reach the required state";
}

function readRequiredEnvironment(name) {
  const value = String(process.env[name] || "").trim();
  if (!value) throw new AcceptanceFailure(`${name} was not supplied.`, { critical: true });
  return value;
}

function verifyPublicKey(key) {
  if (/service[_-]?role|secret|sb_secret/i.test(key)) {
    throw new AcceptanceFailure("Refusing a value that appears to be a server secret.", { critical: true });
  }
  const parts = key.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      if (payload?.role !== "anon") throw new Error("wrong role");
    } catch {
      throw new AcceptanceFailure("The supplied JWT is not a verifiable public anon key.", { critical: true });
    }
  }
}

function verifyFrozenCandidate() {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: workspace, encoding: "utf8", windowsHide: true }).trim();
  assert(head === candidate, "The frozen candidate is not checked out.", { critical: true });
  execFileSync("git", ["diff", "--quiet", candidate, "--"], { cwd: workspace, windowsHide: true });
}

function randomChallengeCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(10);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

function safeServerStop(server) {
  if (!server || server.exitCode !== null || server.signalCode) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { server.kill("SIGKILL"); } catch {}
      resolve();
    }, 3_000);
    server.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try { server.kill("SIGTERM"); } catch { clearTimeout(timer); resolve(); }
  });
}

async function waitForLoopbackConfig() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${loopbackOrigin}/api/auth-config`, { cache: "no-store" });
      if (response.ok) {
        const config = await response.json();
        assert(config?.url === productionUrl, "Loopback frontend is not limited to the approved production origin.", { critical: true });
        assert(JSON.stringify(config?.backendCapabilities) === JSON.stringify(expectedCapabilities), "Loopback capability manifest is not exact.", { critical: true });
        return;
      }
    } catch {
      // The server starts asynchronously; do not reveal its environment.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new AcceptanceFailure("The loopback acceptance server did not become ready.", { critical: true });
}

async function startLoopbackServer(anonKey) {
  const inheritedRuntime = Object.fromEntries([
    "ComSpec", "PATHEXT", "Path", "SystemDrive", "SystemRoot", "WINDIR"
  ].filter((name) => process.env[name]).map((name) => [name, process.env[name]]));
  const child = spawn(process.execPath, [path.join(workspace, "scripts", "production-acceptance-server.cjs")], {
    cwd: workspace,
    windowsHide: true,
    env: {
      ...inheritedRuntime,
      NSCHESS_ACCEPTANCE_SUPABASE_URL: productionUrl,
      NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY: anonKey,
      NSCHESS_ACCEPTANCE_PORT: "4173"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  // Intentionally drain without echoing: even a safe server diagnostic is not
  // useful acceptance evidence, and this guarantees no configuration appears
  // in the console transcript.
  child.stdout.resume();
  child.stderr.resume();
  child.once("error", () => {});
  await waitForLoopbackConfig();
  return child;
}

async function waitFor(page, predicate, argument, timeout = pollingTimeoutMs) {
  await page.waitForFunction(predicate, argument, { timeout, polling: 500 });
}

async function login(page, email, password) {
  await page.goto(`${loopbackOrigin}/#login`, { waitUntil: "domcontentloaded", timeout: actionTimeoutMs });
  await waitFor(page, () => Boolean(window.CheckmateQuestSupabaseClient?.client && document.querySelector('[data-auth-tab="login"]')));
  await page.locator('[data-auth-tab="login"]').click({ timeout: actionTimeoutMs });
  await page.locator("#authLoginEmail").fill(email, { timeout: actionTimeoutMs });
  await page.locator("#authLoginPassword").fill(password, { timeout: actionTimeoutMs });
  await page.locator("#authLoginForm button[type='submit']").click({ timeout: actionTimeoutMs });
  await waitFor(page, async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const session = await client?.auth?.getSession?.().catch(() => null);
    return document.documentElement.dataset.authState === "authenticated"
      && Boolean(session?.data?.session?.user?.id)
      && !document.getElementById("authAccountPanel")?.hidden;
  }, null, actionTimeoutMs);
  const identity = await page.evaluate(async () => {
    const provider = window.CheckmateQuestAuthProvider;
    const id = await provider?.getAuthenticatedUserId?.();
    return /^[0-9a-f-]{36}$/i.test(String(id || "")) ? String(id) : "";
  });
  assert(identity, "The authenticated identity was unavailable.", { critical: true });
  return identity;
}

async function waitForFriend(page, otherId, status) {
  await waitFor(page, async ({ targetId, expectedStatus }) => {
    const directory = await window.CheckmateQuestAuthProvider?.getFriendDirectory?.().catch(() => null);
    return Array.isArray(directory) && directory.some((entry) =>
      String(entry?.public_id || entry?.publicId || entry?.id || "") === targetId
      && String(entry?.request_status || entry?.requestStatus || "") === expectedStatus
    );
  }, { targetId: otherId, expectedStatus: status });
}

async function acceptIncomingRequest(page, otherId) {
  const accepted = await page.evaluate(async (targetId) => {
    const provider = window.CheckmateQuestAuthProvider;
    const directory = await provider?.getFriendDirectory?.();
    const incoming = Array.isArray(directory) && directory.find((entry) =>
      String(entry?.public_id || entry?.publicId || entry?.id || "") === targetId
      && String(entry?.request_status || entry?.requestStatus || "") === "pending"
      && String(entry?.request_direction || entry?.requestDirection || "") === "incoming"
    );
    const requestId = incoming?.request_id || incoming?.requestId;
    if (!requestId) return false;
    await provider.respondFriendRequest(requestId, true);
    return true;
  }, otherId);
  assert(accepted, "The recipient did not receive an acceptible friend request.");
}

async function establishFriendship(pageA, pageB, accountA, accountB) {
  // Test accounts are deliberately returned to an unblocked, non-friend state
  // before this check.  These are ordinary user actions and leave no privileged
  // state behind.  They also make repeat runs deterministic without an admin
  // reset or fixture setup.
  await pageA.evaluate(async (target) => {
    const provider = window.CheckmateQuestAuthProvider;
    await provider.unblockUser(target);
    await provider.removeFriend(target);
  }, accountB);
  await pageB.evaluate(async (target) => {
    const provider = window.CheckmateQuestAuthProvider;
    await provider.unblockUser(target);
    await provider.removeFriend(target);
  }, accountA);
  await pageA.evaluate((target) => window.CheckmateQuestAuthProvider.sendFriendRequest(target), accountB);
  await waitForFriend(pageB, accountA, "pending");
  await acceptIncomingRequest(pageB, accountA);
  await waitForFriend(pageA, accountB, "accepted");
  await waitForFriend(pageB, accountA, "accepted");
}

async function verifyPrivateChat(pageA, pageB, accountA, accountB) {
  const conversationId = await pageA.evaluate((target) => window.CheckmateQuestAuthProvider.getOrCreateConversation(target), accountB);
  assert(/^[0-9a-f-]{36}$/i.test(String(conversationId || "")), "A private conversation was not created.");
  await pageA.evaluate(async ({ id, message }) => {
    await window.CheckmateQuestAuthProvider.sendDirectMessage(id, message);
  }, { id: conversationId, message: testMessage });
  await waitFor(pageB, async ({ id, message }) => {
    const messages = await window.CheckmateQuestAuthProvider?.getConversationMessages?.(id, null, 20).catch(() => null);
    return Array.isArray(messages) && messages.some((entry) => String(entry?.body || "") === message);
  }, { id: conversationId, message: testMessage });
  return conversationId;
}

async function verifyBlockAndUnblock(pageA, pageB, accountA, accountB) {
  await pageA.evaluate((target) => window.CheckmateQuestAuthProvider.blockUser(target), accountB);
  const blocked = await pageB.evaluate(async (target) => {
    try {
      await window.CheckmateQuestAuthProvider.getOrCreateConversation(target);
      return false;
    } catch {
      return true;
    }
  }, accountA);
  assert(blocked, "A blocked player retained message-conversation access.", { critical: true });
  await pageA.evaluate((target) => window.CheckmateQuestAuthProvider.unblockUser(target), accountB);
  await establishFriendship(pageA, pageB, accountA, accountB);
}

async function createAndAcceptChallenge(pageA, pageB, accountB, gameType) {
  const code = randomChallengeCode();
  const created = await pageA.evaluate(async ({ target, challengeCode, type }) => {
    const result = await window.CheckmateQuestAuthProvider.createFriendChallenge({
      targetId: target,
      code: challengeCode,
      inviteType: "private",
      gameType: type,
      color: "w",
      clock: "5+0"
    });
    return { code: String(result?.code || "").toUpperCase(), status: String(result?.status || "") };
  }, { target: accountB, challengeCode: code, type: gameType });
  assert(created.code === code && created.status === "pending", "The friendly challenge did not reach the pending authoritative state.");
  await pageB.goto(`${loopbackOrigin}/#play?challenge=${code}`, { waitUntil: "domcontentloaded", timeout: actionTimeoutMs });
  await waitFor(pageB, () => Boolean(document.getElementById("friendAccept") && !document.getElementById("friendRequestCard")?.hidden));
  await pageB.locator("#friendAccept").click({ timeout: actionTimeoutMs });
  await waitFor(pageA, async (challengeCode) => {
    const remote = await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(challengeCode).catch(() => null);
    return String(remote?.status || "") === "active";
  }, code);
  return code;
}

async function startChallengeBoard(page, code) {
  await page.goto(`${loopbackOrigin}/#play?challenge=${code}`, { waitUntil: "domcontentloaded", timeout: actionTimeoutMs });
  await waitFor(page, () => Boolean(window.CheckmateQuestAuthProvider && document.documentElement.dataset.authState === "authenticated"));
  const reconnect = page.locator("#friendReconnect");
  if (await reconnect.isVisible().catch(() => false)) await reconnect.click({ timeout: actionTimeoutMs });
  await waitFor(page, () => {
    const start = document.getElementById("friendStart");
    return Boolean(start && !start.disabled);
  });
  await page.locator("#friendStart").click({ timeout: actionTimeoutMs });
  await waitFor(page, () => document.querySelectorAll("#coachBoard [data-square]").length === 64);
}

async function clickSquare(page, square) {
  const clicked = await page.evaluate((target) => {
    const squareNode = [...document.querySelectorAll(`#coachBoard [data-square="${target}"]`)].find((node) => {
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== "hidden";
    });
    if (!squareNode) return false;
    squareNode.click();
    return true;
  }, square);
  assert(clicked, "A required live board square was not interactive.", { critical: true });
}

async function verifyLiveChallenge(pageA, pageB, code) {
  await startChallengeBoard(pageA, code);
  await waitFor(pageB, () => document.querySelectorAll("#coachBoard [data-square]").length === 64);
  await clickSquare(pageA, "e2");
  await clickSquare(pageA, "e4");
  await waitFor(pageB, (challengeCode) => {
    try {
      const state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null");
      return String(state?.code || "").toUpperCase() === challengeCode && Array.isArray(state?.moves) && state.moves.includes("e2e4");
    } catch {
      return false;
    }
  }, code);

  await pageA.evaluate(async ({ challengeCode, message }) => {
    await window.CheckmateQuestAuthProvider.sendFriendMessage(challengeCode, message);
  }, { challengeCode: code, message: testMessage });
  await waitFor(pageB, async ({ challengeCode, message }) => {
    const remote = await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(challengeCode).catch(() => null);
    return Array.isArray(remote?.messages) && remote.messages.some((entry) => String(entry?.body || "") === message);
  }, { challengeCode: code, message: testMessage });

  await pageB.reload({ waitUntil: "domcontentloaded", timeout: actionTimeoutMs });
  await waitFor(pageB, () => document.documentElement.dataset.authState === "authenticated");
  await waitFor(pageB, () => document.querySelectorAll("#coachBoard [data-square]").length === 64);
  await waitFor(pageB, (challengeCode) => {
    try {
      const state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null");
      return String(state?.code || "").toUpperCase() === challengeCode && Array.isArray(state?.moves) && state.moves.includes("e2e4");
    } catch {
      return false;
    }
  }, code);
  await clickSquare(pageB, "e7");
  await clickSquare(pageB, "e5");
  await waitFor(pageA, (challengeCode) => {
    try {
      const state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null");
      return String(state?.code || "").toUpperCase() === challengeCode && Array.isArray(state?.moves) && state.moves.includes("e7e5");
    } catch {
      return false;
    }
  }, code);
}

async function finishWithVisibleResignation(pageA, pageB, code) {
  const resign = pageB.locator("#resignGame");
  assert(await resign.isVisible().catch(() => false), "The live-game resign control was unavailable.");
  await resign.click({ timeout: actionTimeoutMs });
  await waitFor(pageB, () => Boolean(document.getElementById("resignConfirmButton") && !document.getElementById("resignConfirmDialog")?.hidden));
  await pageB.locator("#resignConfirmButton").click({ timeout: actionTimeoutMs });
  for (const page of [pageA, pageB]) {
    await waitFor(page, async (challengeCode) => {
      const remote = await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(challengeCode).catch(() => null);
      return String(remote?.status || "") === "completed" && ["white", "black", "draw", "aborted"].includes(String(remote?.result || ""));
    }, code);
  }
}

async function readOwnRating(page) {
  return page.evaluate(async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const user = await client?.auth?.getUser?.().catch(() => null);
    const userId = String(user?.data?.user?.id || "");
    if (!userId) return null;
    const response = await client.from("profiles").select("rating").eq("id", userId).limit(1);
    const value = Array.isArray(response?.data) ? Number(response.data[0]?.rating) : Number.NaN;
    return Number.isFinite(value) ? value : null;
  });
}

function printResults(results) {
  const rank = { PASS: 0, UNVERIFIED: 1, FAIL: 2 };
  const overall = results.reduce((current, item) => rank[item.status] > rank[current] ? item.status : current, "PASS");
  console.log("\nNsChess production online acceptance (candidate dd11f50)");
  for (const result of results) console.log(`${result.status.padEnd(10)} ${result.name}${result.detail ? ` — ${result.detail}` : ""}`);
  console.log(`OVERALL: ${overall}`);
  return overall;
}

async function main() {
  if (process.argv.includes("--self-test")) {
    verifyFrozenCandidate();
    console.log("production-online-acceptance runner self-test: PASS (frozen candidate and isolated runner wiring)");
    return;
  }

  verifyFrozenCandidate();
  const emailA = readRequiredEnvironment("NSCHESS_ACCEPTANCE_ACCOUNT_A_EMAIL");
  const passwordA = readRequiredEnvironment("NSCHESS_ACCEPTANCE_ACCOUNT_A_PASSWORD");
  const emailB = readRequiredEnvironment("NSCHESS_ACCEPTANCE_ACCOUNT_B_EMAIL");
  const passwordB = readRequiredEnvironment("NSCHESS_ACCEPTANCE_ACCOUNT_B_PASSWORD");
  const anonKey = readRequiredEnvironment("NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY");
  verifyPublicKey(anonKey);
  const ratedConsent = process.env.NSCHESS_ACCEPTANCE_RATED_CONSENT === "YES";
  // Keep the transient values in this process only.  The loopback server gets
  // just the public browser key, and Chromium gets none of these values.
  [
    "NSCHESS_ACCEPTANCE_ACCOUNT_A_EMAIL",
    "NSCHESS_ACCEPTANCE_ACCOUNT_A_PASSWORD",
    "NSCHESS_ACCEPTANCE_ACCOUNT_B_EMAIL",
    "NSCHESS_ACCEPTANCE_ACCOUNT_B_PASSWORD",
    "NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY"
  ].forEach((name) => { try { delete process.env[name]; } catch {} });
  const results = [];
  let abort = false;
  let server;
  let browser;

  const run = async (name, operation, { critical = false } = {}) => {
    if (abort) {
      results.push({ name, status: "UNVERIFIED", detail: "not run after the safety stop" });
      return undefined;
    }
    try {
      const value = await operation();
      results.push({ name, status: "PASS", detail: "" });
      return value;
    } catch (error) {
      const status = error?.status === "UNVERIFIED" ? "UNVERIFIED" : "FAIL";
      results.push({ name, status, detail: conciseFailure(error) });
      if (critical || error?.critical) abort = true;
      return undefined;
    }
  };

  try {
    server = await startLoopbackServer(anonKey);
    results.push({ name: "loopback production boundary and capability manifest", status: "PASS", detail: "" });
    browser = await launchChromium(chromium, {
      headless: true,
      args: ["--disable-gpu", "--disable-extensions", "--disable-renderer-backgrounding"]
    });
    const contextA = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "allow" });
    const contextB = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "allow" });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    pageA.setDefaultTimeout(actionTimeoutMs);
    pageB.setDefaultTimeout(actionTimeoutMs);

    const accountA = await run("Account A login", () => login(pageA, emailA, passwordA), { critical: true });
    const accountB = await run("Account B login", () => login(pageB, emailB, passwordB), { critical: true });
    await run("account isolation", async () => {
      assert(accountA && accountB && accountA !== accountB, "The two browser contexts did not resolve distinct authenticated users.", { critical: true });
    }, { critical: true });
    await run("friend request and acceptance", () => establishFriendship(pageA, pageB, accountA, accountB));
    await run("sanitized authorized profile access", async () => {
      const safe = await pageA.evaluate(async (target) => {
        const profile = await window.CheckmateQuestAuthProvider?.getSocialPlayerProfile?.(target);
        if (!profile || typeof profile !== "object" || Array.isArray(profile)) return false;
        return !["id", "publicId", "public_id", "email", "phone", "password", "access_token", "refresh_token", "role"].some((field) => Object.hasOwn(profile, field));
      }, accountB);
      assert(safe, "The browser compatibility profile contained a prohibited private field.", { critical: true });
    }, { critical: true });
    await run("private chat delivery", () => verifyPrivateChat(pageA, pageB, accountA, accountB));
    await run("blocking prevents conversation access and unblock restores ordinary social flow", () => verifyBlockAndUnblock(pageA, pageB, accountA, accountB), { critical: true });

    const gameType = ratedConsent ? "rated" : "casual";
    const beforeRatings = ratedConsent && !abort ? [await readOwnRating(pageA), await readOwnRating(pageB)] : null;
    const challengeCode = await run(`friendly ${gameType} challenge creation and acceptance`, () => createAndAcceptChallenge(pageA, pageB, accountB, gameType));
    await run("in-game chat, legal move synchronization, and reload reconnect", () => verifyLiveChallenge(pageA, pageB, challengeCode), { critical: true });
    await run("visible game completion", () => finishWithVisibleResignation(pageA, pageB, challengeCode), { critical: true });

    if (!ratedConsent) {
      results.push({ name: "ratings", status: "UNVERIFIED", detail: "no explicit rated-match consent" });
    } else {
      await run("rated result changes an authorized test-account rating", async () => {
        assert(beforeRatings?.every(Number.isFinite), "The pre-match ratings were not readable by their owners.");
        let after = [null, null];
        const deadline = Date.now() + pollingTimeoutMs;
        while (Date.now() < deadline) {
          after = [await readOwnRating(pageA), await readOwnRating(pageB)];
          if (after.every(Number.isFinite) && (after[0] !== beforeRatings[0] || after[1] !== beforeRatings[1])) break;
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        assert(after.every(Number.isFinite) && (after[0] !== beforeRatings[0] || after[1] !== beforeRatings[1]), "The completed rated test game did not yield an observable owner rating update.");
      });
    }

    results.push({
      name: "human matchmaking pairing",
      status: "UNVERIFIED",
      detail: "intentionally not queued: production has no isolated pairing lane, so a probe could involve an unrelated player"
    });
    results.push({ name: "registration", status: "UNVERIFIED", detail: "username_exists migration remains separately unauthorized" });
  } catch (error) {
    results.push({ name: "acceptance runner startup", status: "FAIL", detail: conciseFailure(error) });
  } finally {
    // Browser contexts contain sessions, but no persistent profiles are used;
    // closing the one browser process clears both isolated contexts.  The
    // loopback server is always stopped even on an assertion or timeout.
    await browser?.close().catch(() => {});
    await safeServerStop(server);
    ["NSCHESS_ACCEPTANCE_ACCOUNT_A_EMAIL", "NSCHESS_ACCEPTANCE_ACCOUNT_A_PASSWORD", "NSCHESS_ACCEPTANCE_ACCOUNT_B_EMAIL", "NSCHESS_ACCEPTANCE_ACCOUNT_B_PASSWORD", "NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY"].forEach((name) => {
      try { delete process.env[name]; } catch {}
    });
  }
  const overall = printResults(results);
  if (overall === "FAIL") process.exitCode = 2;
}

main().catch(() => {
  // No diagnostic is printed here because exceptions can contain provider text.
  console.error("NsChess online acceptance runner stopped before producing a safe result.");
  process.exitCode = 2;
});
