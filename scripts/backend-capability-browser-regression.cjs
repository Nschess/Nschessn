"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");

const root = path.resolve(__dirname, "..");

function contentType(file) {
  return {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml"
  }[path.extname(file).toLowerCase()] || "application/octet-stream";
}

async function startStaticServer() {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(String(request.url || "/").split("?", 1)[0]);
    const requested = pathname === "/" ? "/index.html" : pathname;
    const file = path.resolve(root, `.${requested}`);
    if (!file.startsWith(root)) {
      response.writeHead(400).end("Bad path");
      return;
    }
    fs.readFile(file, (error, data) => {
      if (error) {
        response.writeHead(404).end("Not found");
        return;
      }
      response.writeHead(200, { "content-type": contentType(file), "cache-control": "no-store" }).end(data);
    });
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", (error) => error ? reject(error) : resolve()));
  const address = server.address();
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

async function runRegistrationCase(browser, origin, capabilities) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  await context.addInitScript(() => {
    localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
    const state = { rpcNames: [], signUps: 0 };
    window.__backendCapabilityFixture = state;
    window.supabase = {
      createClient() {
        return {
          auth: {
            getSession: async () => ({ data: { session: null }, error: null }),
            getUser: async () => ({ data: { user: null }, error: null }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } }, error: null }),
            signUp: async () => {
              state.signUps += 1;
              return { data: null, error: { message: "fixture registration stopped after availability check" } };
            },
            startAutoRefresh() {},
            stopAutoRefresh() {}
          },
          rpc: async (name) => {
            state.rpcNames.push(name);
            if (name === "username_exists") return { data: false, error: null };
            return { data: null, error: { message: `unexpected fixture RPC ${name}` } };
          },
          channel: () => ({ on() { return this; }, subscribe() { return this; }, unsubscribe() {} }),
          removeChannel() {}
        };
      }
    };
  });
  await context.route("**/api/auth-config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      url: "https://backend-capability-regression.invalid",
      anonKey: "backend-capability-regression-public-key",
      authRedirectOrigins: [origin],
      backendCapabilities: capabilities
    })
  }));
  await context.route("https://**/*", (route) => route.abort());
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error?.message || error)));
  try {
    await page.goto(`${origin}/#login`, { waitUntil: "domcontentloaded" });
    await page.locator("#authUsername").fill("CapabilityTest");
    await page.locator("#authEmail").fill("capability@example.test");
    await page.locator("#authPassword").fill("safe-test-password");
    await page.locator("#authConfirmPassword").fill("safe-test-password");
    await page.locator("#authRegisterForm button[type=submit]").click();
    const enabled = capabilities.includes("username-availability");
    try {
      await page.waitForFunction((isEnabled) => {
        const fixture = window.__backendCapabilityFixture;
        const usernameError = document.querySelector('[data-auth-error="username"]')?.textContent?.trim() || "";
        return isEnabled ? fixture?.signUps === 1 : /availability is temporarily unavailable/i.test(usernameError);
      }, enabled, { timeout: 8000 });
    } catch (error) {
      const diagnostic = await page.evaluate(() => ({
        provider: Boolean(window.CheckmateQuestAuthProvider),
        authState: document.documentElement.dataset.authState || "",
        usernameError: document.querySelector('[data-auth-error="username"]')?.textContent?.trim() || "",
        authMessage: document.querySelector("#authMessage")?.textContent?.trim() || "",
        fixture: window.__backendCapabilityFixture
      }));
      throw new Error(`Capability registration case did not settle: ${JSON.stringify({ diagnostic, pageErrors })}; ${error.message}`);
    }
    return await page.evaluate(() => ({
      usernameError: document.querySelector('[data-auth-error="username"]')?.textContent?.trim() || "",
      authMessage: document.querySelector("#authMessage")?.textContent?.trim() || "",
      fixture: window.__backendCapabilityFixture
    }));
  } finally {
    await context.close();
  }
}

const socialTargetId = "22222222-2222-4222-8222-222222222222";
const keySocialRpcs = [
  "get_public_player_profile_by_key",
  "get_active_friend_game_by_key",
  "send_friend_request_by_key",
  "remove_friend_by_key",
  "block_user_by_key",
  "unblock_user_by_key",
  "get_or_create_conversation_by_key",
  "submit_user_report_by_key",
  "create_game_challenge_by_key"
];
const legacySocialRpcs = [
  "get_public_player_profile",
  "get_active_friend_game",
  "send_friend_request",
  "remove_friend",
  "block_user",
  "unblock_user",
  "get_or_create_conversation",
  "submit_user_report",
  "create_game_challenge"
];

async function runSocialCompatibilityCase(browser, origin, capabilities) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  await context.addInitScript(() => {
    localStorage.setItem("checkmateQuest.firstVisitSetup.v1", JSON.stringify({ done: true, skipped: true }));
    const state = { rpcCalls: [] };
    window.__socialCompatibilityFixture = state;
    window.supabase = {
      createClient() {
        return {
          auth: {
            getSession: async () => ({ data: { session: null }, error: null }),
            getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111", email: "fixture@example.test" } }, error: null }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } }, error: null }),
            startAutoRefresh() {},
            stopAutoRefresh() {}
          },
          rpc: async (name, args) => {
            state.rpcCalls.push({ name, args });
            if (name === "get_public_player_profile" || name === "get_public_player_profile_by_key") {
              return { data: { id: "internal-id-must-not-reach-legacy-ui", publicId: "public-id-must-not-reach-legacy-ui", username: "FixturePlayer", rating: 1500 }, error: null };
            }
            return { data: { ok: true }, error: null };
          },
          channel: () => ({ on() { return this; }, subscribe() { return this; }, unsubscribe() {} }),
          removeChannel() {}
        };
      }
    };
  });
  await context.route("**/api/auth-config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      url: "https://backend-capability-regression.invalid",
      anonKey: "backend-capability-regression-public-key",
      authRedirectOrigins: [origin],
      backendCapabilities: capabilities
    })
  }));
  await context.route("https://**/*", (route) => route.abort());
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/#friends`, { waitUntil: "domcontentloaded" });
    return await page.evaluate(async (targetId) => {
      const provider = window.CheckmateQuestAuthProvider;
      if (!provider) throw new Error("social compatibility provider was not created");
      window.__socialCompatibilityFixture.rpcCalls = [];
      try {
        const profile = await provider.getSocialPlayerProfile(targetId);
        await provider.getActiveFriendGame(targetId);
        await provider.sendFriendRequest(targetId);
        await provider.removeFriend(targetId);
        await provider.blockUser(targetId);
        await provider.unblockUser(targetId);
        await provider.getOrCreateConversation(targetId);
        await provider.submitPlayerReport(targetId, "other", "fixture", "Fixture report");
        await provider.createFriendChallenge({ targetId, code: "FIXTURE42", inviteType: "private", gameType: "casual", color: "random", clock: "5+0" });
        return { profile, rpcCalls: window.__socialCompatibilityFixture.rpcCalls };
      } catch (error) {
        return { error: { message: String(error?.message || error), code: String(error?.code || "") }, rpcCalls: window.__socialCompatibilityFixture.rpcCalls };
      }
    }, socialTargetId);
  } finally {
    await context.close();
  }
}

async function main() {
  const { server, origin } = await startStaticServer();
  const browser = await launchChromium(chromium, { headless: true });
  try {
    const disabled = await runRegistrationCase(browser, origin, []);
    assert.match(disabled.usernameError, /availability is temporarily unavailable/i, `disabled capability must show a clear retryable error: ${JSON.stringify(disabled)}`);
    assert.deepEqual(disabled.fixture.rpcNames, [], "disabled username capability must not issue an RPC");
    assert.equal(disabled.fixture.signUps, 0, "disabled username capability must not attempt registration");

    const enabled = await runRegistrationCase(browser, origin, ["username-availability"]);
    assert.deepEqual(enabled.fixture.rpcNames, ["username_exists"], "enabled username capability must retain the bounded availability RPC");
    assert.equal(enabled.fixture.signUps, 1, "enabled username capability must continue to the normal registration call");
    assert.doesNotMatch(enabled.usernameError, /availability is temporarily unavailable/i, "enabled username capability must not render the disabled-capability error");

    const disabledSocial = await runSocialCompatibilityCase(browser, origin, []);
    assert.equal(disabledSocial.error?.code, "BACKEND_FEATURE_UNAVAILABLE", `missing social capability must fail closed: ${JSON.stringify(disabledSocial)}`);
    assert.deepEqual(disabledSocial.rpcCalls, [], "missing social capability must not attempt a legacy or key RPC");

    const keySocial = await runSocialCompatibilityCase(browser, origin, ["social"]);
    assert.equal(keySocial.error, undefined, `key-based social contract failed: ${JSON.stringify(keySocial)}`);
    assert.deepEqual(keySocial.rpcCalls.map((call) => call.name), keySocialRpcs, "social capability must call only key-based RPCs");

    const legacySocial = await runSocialCompatibilityCase(browser, origin, ["social-legacy"]);
    assert.equal(legacySocial.error, undefined, `reviewed legacy social contract failed: ${JSON.stringify(legacySocial)}`);
    assert.deepEqual(legacySocial.rpcCalls.map((call) => call.name), legacySocialRpcs, "explicit legacy capability must call only the reviewed legacy RPCs");
    assert.equal(Object.hasOwn(legacySocial.profile || {}, "id"), false, "legacy profile compatibility must strip the internal UUID");
    assert.equal(Object.hasOwn(legacySocial.profile || {}, "publicId"), false, "legacy profile compatibility must strip the public identifier");
    assert.equal(legacySocial.rpcCalls[0]?.args?.p_target_user, socialTargetId, "legacy profile compatibility must preserve the validated target UUID");
    console.log("backend-capability-browser-regression: username and key/legacy social contracts are capability-gated and fail closed by default");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
