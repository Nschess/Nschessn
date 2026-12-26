/*
 * Local-only authenticated-session regression.
 *
 * A Supabase refresh/read failure must not be converted into a signed-out
 * user. This uses an in-memory Supabase-shaped client and workspace Chromium;
 * it never contacts a hosted project or uses account credentials.
 */
"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { installOptionalCdnFixtures } = require("./e2e-runtime-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.AUTH_SESSION_RESILIENCE_PORT || 4342);
const baseUrl = `http://127.0.0.1:${port}`;
const fixtureOrigin = "https://auth-session-fixture.invalid";

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const probe = () => {
      if (!server.pid || server.exitCode !== null) {
        reject(new Error("Auth session regression server stopped before readiness."));
        return;
      }
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.once("error", retry);
    };
    const retry = () => Date.now() - startedAt > 15000
      ? reject(new Error("Auth session regression server was not ready within 15 seconds."))
      : setTimeout(probe, 60);
    probe();
  });
}

async function installAuthFixture(context) {
  await context.addInitScript(() => {
    const user = {
      id: "00000000-0000-4000-8000-000000000042",
      email: "session-resilience@example.invalid",
      created_at: "2026-10-25T00:00:00.000Z",
      user_metadata: { username: "SessionResilience" }
    };
    const session = {
      access_token: "local-session-resilience-access-token",
      refresh_token: "local-session-resilience-refresh-token",
      user
    };
    const handlers = new Set();
    let mode = "live";
    let stopCount = 0;
    let setSessionCount = 0;
    const auth = {
      getSession: async () => {
        if (mode === "transport-error") throw new Error("Synthetic refresh transport failure");
        if (mode === "invalid-session-error") {
          return { data: { session: null }, error: { code: "invalid_refresh_token", status: 401, message: "Synthetic revoked refresh token" } };
        }
        return { data: { session: mode === "missing" ? null : session }, error: null };
      },
      getUser: async () => ({ data: { user: mode === "missing" ? null : user }, error: null }),
      setSession: async () => {
        setSessionCount += 1;
        if (mode === "missing") {
          return { data: { session: null }, error: { code: "invalid_refresh_token", message: "Synthetic revoked refresh token" } };
        }
        if (mode === "transport-error") throw new Error("Synthetic refresh transport failure");
        return { data: { session }, error: null };
      },
      onAuthStateChange: (handler) => {
        handlers.add(handler);
        return { data: { subscription: { unsubscribe: () => handlers.delete(handler) } }, error: null };
      },
      startAutoRefresh() {},
      stopAutoRefresh() { stopCount += 1; },
      signOut: async () => ({ data: null, error: null })
    };
    window.supabase = { createClient: () => ({ auth, rpc: async () => ({ data: null, error: null }), from: () => ({ select: async () => ({ data: [], error: null }) }) }) };
    window.__authSessionFixture = {
      emitSignedOut(nextMode) {
        mode = nextMode;
        handlers.forEach((handler) => handler("SIGNED_OUT", null));
      },
      snapshot() { return { mode, stopCount, setSessionCount, listeners: handlers.size }; }
    };
    localStorage.setItem("checkmateQuest.authDebug", "1");
    localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
  });
  await context.route("**/api/auth-config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      url: fixtureOrigin,
      anonKey: "local-session-resilience-public-key",
      authRedirectOrigins: [baseUrl],
      backendCapabilities: []
    })
  }));
  await context.route(`${fixtureOrigin}/rest/v1/profiles**`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify([{
      public_id: "00000000-0000-4000-8000-000000000042",
      username: "SessionResilience",
      avatar: "auto",
      country_flag: "",
      rating: 1200,
      coins: 0,
      xp: 80,
      wins: 0,
      losses: 0,
      draws: 0,
      title: "",
      friends: {},
      created_at: "2026-10-25T00:00:00.000Z",
      updated_at: "2026-10-25T00:00:00.000Z"
    }])
  }));
  await installOptionalCdnFixtures(context);
}

async function main() {
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: { ...process.env, E2E_PORT: String(port) },
    stdio: ["ignore", "ignore", "ignore"]
  });
  let browser;
  try {
    await waitForServer(server);
    browser = await launchChromium(chromium, { headless: true });
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, serviceWorkers: "block" });
    try {
      await installAuthFixture(context);
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(`${baseUrl}/#login`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 15000 });

      // Supabase can temporarily fail while reading/refreshing a session. An
      // unsolicited SIGNED_OUT paired with that error must not discard the
      // verified account, local workspace, or refresh lifecycle.
      await page.evaluate(() => window.__authSessionFixture.emitSignedOut("transport-error"));
      await page.waitForTimeout(180);
      const transient = await page.evaluate(() => ({
        authState: document.documentElement.dataset.authState,
        accountName: document.getElementById("authAccountName")?.textContent?.trim() || "",
        fixture: window.__authSessionFixture.snapshot(),
        debug: (window.__nschessAuthDebugLog || []).map((entry) => entry.message)
      }));
      assert.equal(transient.authState, "authenticated", "A transient session-read failure must retain the authenticated UI.");
      assert.match(transient.accountName, /SessionResilience/, "A transient session-read failure must retain the verified account identity.");
      assert.equal(transient.fixture.stopCount, 0, "A transient session-read failure must not stop session refresh.");
      assert.equal(transient.fixture.setSessionCount, 0, "A transient session-read failure must not attempt a destructive session replacement.");
      assert(transient.debug.includes("Session revalidation was unavailable; retained current account"), "The recovery path must record a non-sensitive diagnostic.");

      // An invalid/revoked refresh result is authoritative authentication
      // evidence, not a retryable transport failure. Resilience cannot
      // preserve that session.
      await page.evaluate(() => window.__authSessionFixture.emitSignedOut("invalid-session-error"));
      await page.waitForFunction(() => document.documentElement.dataset.authState === "guest", null, { timeout: 15000 });
      const rejected = await page.evaluate(() => ({
        authState: document.documentElement.dataset.authState,
        fixture: window.__authSessionFixture.snapshot()
      }));
      assert.equal(rejected.authState, "guest", "A revoked session must still sign the UI out.");
      assert.equal(rejected.fixture.setSessionCount, 0, "A rejected session must not attempt to resurrect a revoked credential.");
      assert(rejected.fixture.stopCount >= 1, "A rejected session must stop the refresh lifecycle.");
      assert.deepEqual(pageErrors, [], `Unexpected browser errors: ${pageErrors.join(" | ")}`);
      console.log(`PASS auth session resilience ${JSON.stringify({ transient, rejected })}`);
    } finally {
      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
