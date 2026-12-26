/*
 * Regression for a startup auth-hydration race.
 *
 * The first session read represents a slow initial hydration. A user then
 * signs in successfully before that read returns. The delayed pre-login null
 * must never overwrite the newly authenticated account.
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
const port = Number(process.env.AUTH_STARTUP_RACE_PORT || 4343);
const baseUrl = `http://127.0.0.1:${port}`;
const fixtureOrigin = "https://auth-startup-race.invalid";

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const probe = () => {
      if (!server.pid || server.exitCode !== null) return reject(new Error("Auth startup-race server stopped before readiness."));
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else retry();
      });
      request.once("error", retry);
    };
    const retry = () => Date.now() - startedAt > 15000
      ? reject(new Error("Auth startup-race server was not ready within 15 seconds."))
      : setTimeout(probe, 60);
    probe();
  });
}

async function installFixture(context, initialResult) {
  await context.addInitScript((result) => {
    const accounts = Object.freeze({
      alpha: Object.freeze({
        id: "00000000-0000-4000-8000-000000000043",
        email: "startup-alpha@example.invalid",
        username: "StartupAlpha"
      }),
      bravo: Object.freeze({
        id: "00000000-0000-4000-8000-000000000044",
        email: "startup-bravo@example.invalid",
        username: "StartupBravo"
      })
    });
    const sessions = Object.fromEntries(Object.entries(accounts).map(([key, account]) => [key, {
      access_token: `local-startup-${key}-access-token`,
      refresh_token: `local-startup-${key}-refresh-token`,
      user: {
        id: account.id,
        email: account.email,
        created_at: "2026-12-26T00:00:00.000Z",
        user_metadata: { username: account.username }
      }
    }]));
    const handlers = new Set();
    let initialRequested = false;
    let releaseInitial = null;
    let sessionReadCount = 0;
    let activeAccountKey = "alpha";
    const currentSession = () => activeAccountKey ? sessions[activeAccountKey] : null;
    const keyForEmail = (email) => String(email || "").includes("bravo") ? "bravo" : "alpha";
    const auth = {
      getSession: async () => {
        sessionReadCount += 1;
        if (sessionReadCount === 1) {
          initialRequested = true;
          return new Promise((resolve, reject) => {
            releaseInitial = () => result === "error"
              ? reject(new Error("Synthetic stale startup session failure"))
              : resolve({ data: { session: result === "session" ? sessions.alpha : null }, error: null });
          });
        }
        return { data: { session: currentSession() }, error: null };
      },
      getUser: async () => ({ data: { user: currentSession()?.user || null }, error: null }),
      signInWithPassword: async ({ email }) => {
        activeAccountKey = keyForEmail(email);
        const nextSession = currentSession();
        queueMicrotask(() => handlers.forEach((handler) => handler("SIGNED_IN", nextSession)));
        return { data: { session: nextSession }, error: null };
      },
      onAuthStateChange: (handler) => {
        handlers.add(handler);
        return { data: { subscription: { unsubscribe: () => handlers.delete(handler) } }, error: null };
      },
      signOut: async () => {
        activeAccountKey = "";
        queueMicrotask(() => handlers.forEach((handler) => handler("SIGNED_OUT", null)));
        return { data: null, error: null };
      },
      startAutoRefresh() {},
      stopAutoRefresh() {}
    };
    window.supabase = {
      createClient: () => ({
        auth,
        rpc: async () => ({ data: null, error: null }),
        from: () => ({ select: async () => ({ data: [], error: null }) }),
        channel: () => ({ on() { return this; }, subscribe() { return this; }, unsubscribe() {} }),
        removeChannel() {}
      })
    };
    window.__authStartupRaceFixture = {
      initialRequested: () => initialRequested,
      releaseInitialNull: () => releaseInitial?.(),
      sessionReadCount: () => sessionReadCount,
      emitSignedIn: (key) => handlers.forEach((handler) => handler("SIGNED_IN", sessions[key] || null))
    };
    localStorage.setItem("checkmateQuest.authDebug", "1");
    localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
  }, initialResult);
  await context.route("**/api/auth-config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ url: fixtureOrigin, anonKey: "local-startup-race-public-key", authRedirectOrigins: [baseUrl], backendCapabilities: [] })
  }));
  await context.route(`${fixtureOrigin}/rest/v1/profiles**`, (route) => {
    const authorization = String(route.request().headers().authorization || "");
    const bravo = authorization.includes("bravo");
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{
      public_id: bravo ? "00000000-0000-4000-8000-000000000044" : "00000000-0000-4000-8000-000000000043",
      username: bravo ? "StartupBravo" : "StartupAlpha",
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
      created_at: "2026-12-26T00:00:00.000Z",
      updated_at: "2026-12-26T00:00:00.000Z"
      }])
    });
  });
  await installOptionalCdnFixtures(context);
}

async function runScenario(browser, initialResult) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, serviceWorkers: "block" });
  try {
    await installFixture(context, initialResult);
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`${baseUrl}/#login`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__authStartupRaceFixture?.initialRequested(), null, { timeout: 15000 });

    await page.evaluate(async () => {
      await window.CheckmateQuestAuthProvider.login({ email: "startup-alpha@example.invalid", password: "fixture-only" });
    });
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 15000 });

    // Resolve the session read that began before login. It has the old
    // signed-out/error result and must be ignored instead of resetting the
    // new authenticated workspace.
    await page.evaluate(() => window.__authStartupRaceFixture.releaseInitialNull());
    await page.waitForTimeout(160);
    const state = await page.evaluate(() => ({
      authState: document.documentElement.dataset.authState,
      accountName: document.getElementById("authAccountName")?.textContent?.trim() || "",
      reads: window.__authStartupRaceFixture.sessionReadCount(),
      debug: (window.__nschessAuthDebugLog || []).map((entry) => entry.message)
    }));
    assert.equal(state.authState, "authenticated", `A delayed pre-login ${initialResult} session result reset the user to ${state.authState}: ${JSON.stringify(state)}`);
    assert.match(state.accountName, /StartupAlpha/, `A delayed pre-login ${initialResult} session result must retain the newer account identity.`);
    assert.deepEqual(pageErrors, [], `Unexpected browser errors: ${pageErrors.join(" | ")}`);
    return { initialResult, ...state };
  } finally {
    await context.close();
  }
}

async function runLogoutScenario(browser) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, serviceWorkers: "block" });
  try {
    await installFixture(context, "session");
    const page = await context.newPage();
    await page.goto(`${baseUrl}/#login`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__authStartupRaceFixture?.initialRequested(), null, { timeout: 15000 });
    await page.evaluate(() => window.CheckmateQuestAuthProvider.login({ email: "startup-alpha@example.invalid", password: "fixture-only" }));
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated", null, { timeout: 15000 });
    await page.locator("#authPanelLogout").click();
    await page.waitForFunction(() => document.documentElement.dataset.authState === "guest", null, { timeout: 15000 });
    await page.evaluate(() => window.__authStartupRaceFixture.releaseInitialNull());
    await page.waitForTimeout(160);
    const state = await page.evaluate(() => ({
      authState: document.documentElement.dataset.authState,
      accountName: document.getElementById("authAccountName")?.textContent?.trim() || "",
      reads: window.__authStartupRaceFixture.sessionReadCount()
    }));
    assert.equal(state.authState, "guest", `A delayed pre-logout session must not reauthenticate a signed-out user: ${JSON.stringify(state)}`);
    assert.match(state.accountName, /Guest Explorer/, "Explicit logout must retain the guest identity after delayed startup hydration.");
    return { transition: "explicit-logout", ...state };
  } finally {
    await context.close();
  }
}

async function runAccountSwitchScenario(browser) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, serviceWorkers: "block" });
  try {
    await installFixture(context, "session");
    const page = await context.newPage();
    await page.goto(`${baseUrl}/#login`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__authStartupRaceFixture?.initialRequested(), null, { timeout: 15000 });
    await page.evaluate(async () => {
      await window.CheckmateQuestAuthProvider.login({ email: "startup-alpha@example.invalid", password: "fixture-only" });
      await window.CheckmateQuestAuthProvider.login({ email: "startup-bravo@example.invalid", password: "fixture-only" });
      // Simulate a delayed auth notification from Account Alpha after
      // Account Bravo has been accepted. The client must retain Bravo.
      window.__authStartupRaceFixture.emitSignedIn("alpha");
    });
    await page.waitForFunction(() => document.documentElement.dataset.authState === "authenticated" && /StartupBravo/.test(document.getElementById("authAccountName")?.textContent || ""), null, { timeout: 15000 });
    await page.evaluate(() => window.__authStartupRaceFixture.releaseInitialNull());
    await page.waitForTimeout(180);
    const state = await page.evaluate(() => ({
      authState: document.documentElement.dataset.authState,
      accountName: document.getElementById("authAccountName")?.textContent?.trim() || "",
      workspaceOwner: localStorage.getItem("checkmateQuest.accountWorkspaceOwner.v1") || "",
      reads: window.__authStartupRaceFixture.sessionReadCount()
    }));
    assert.equal(state.authState, "authenticated", `A stale callback/startup session reset the switched account: ${JSON.stringify(state)}`);
    assert.match(state.accountName, /StartupBravo/, "A stale authentication callback must not overwrite the newer account identity.");
    assert.equal(state.workspaceOwner, "00000000-0000-4000-8000-000000000044", "Account switching must retain only the newer account workspace.");
    return { transition: "account-switch-and-stale-callback", ...state };
  } finally {
    await context.close();
  }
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
    const results = [];
    for (const initialResult of ["null", "error"]) {
      results.push(await runScenario(browser, initialResult));
    }
    results.push(await runLogoutScenario(browser));
    results.push(await runAccountSwitchScenario(browser));
    console.log(`PASS auth startup hydration race ${JSON.stringify(results)}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
