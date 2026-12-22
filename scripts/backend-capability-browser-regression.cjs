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
const socialActionNames = [
  "profile", "activeGame", "friendRequest", "removeFriend", "block", "unblock",
  "conversation", "report", "challenge"
];

async function runSocialCompatibilityCase(browser, origin, capabilities, actions = socialActionNames) {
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
    return await page.evaluate(async ({ targetId, requestedActions }) => {
      const provider = window.CheckmateQuestAuthProvider;
      if (!provider) throw new Error("social compatibility provider was not created");
      window.__socialCompatibilityFixture.rpcCalls = [];
      const operations = {
        profile: () => provider.getSocialPlayerProfile(targetId),
        activeGame: () => provider.getActiveFriendGame(targetId),
        friendRequest: () => provider.sendFriendRequest(targetId),
        removeFriend: () => provider.removeFriend(targetId),
        block: () => provider.blockUser(targetId),
        unblock: () => provider.unblockUser(targetId),
        conversation: () => provider.getOrCreateConversation(targetId),
        report: () => provider.submitPlayerReport(targetId, "other", "fixture", "Fixture report"),
        challenge: () => provider.createFriendChallenge({ targetId, code: "FIXTURE42", inviteType: "private", gameType: "casual", color: "random", clock: "5+0" })
      };
      const outcomes = {};
      for (const action of requestedActions) {
        try {
          outcomes[action] = { value: await operations[action]() };
        } catch (error) {
          outcomes[action] = { error: { message: String(error?.message || error), code: String(error?.code || "") } };
        }
      }
      return { outcomes, rpcCalls: window.__socialCompatibilityFixture.rpcCalls };
    }, { targetId: socialTargetId, requestedActions: actions });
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

    const disabledSocial = await runSocialCompatibilityCase(browser, origin, [], ["profile"]);
    assert.equal(disabledSocial.outcomes.profile?.error?.code, "BACKEND_FEATURE_UNAVAILABLE", `missing social capability must fail closed: ${JSON.stringify(disabledSocial)}`);
    assert.deepEqual(disabledSocial.rpcCalls, [], "missing social capability must not attempt a legacy or key RPC");

    const keySocial = await runSocialCompatibilityCase(browser, origin, ["social"]);
    for (const action of socialActionNames) assert.equal(keySocial.outcomes[action]?.error, undefined, `key-based ${action} contract failed: ${JSON.stringify(keySocial)}`);
    assert.deepEqual(keySocial.rpcCalls.map((call) => call.name), keySocialRpcs, "social capability must call only key-based RPCs");

    const narrowLegacy = await runSocialCompatibilityCase(browser, origin, ["social-legacy-profiles", "social-legacy-challenges"], ["profile", "activeGame", "challenge", "friendRequest", "report"]);
    for (const action of ["profile", "activeGame", "challenge"]) assert.equal(narrowLegacy.outcomes[action]?.error, undefined, `narrow legacy ${action} contract failed: ${JSON.stringify(narrowLegacy)}`);
    assert.equal(narrowLegacy.outcomes.friendRequest?.error?.code, "BACKEND_FEATURE_UNAVAILABLE", "unapproved connection RPC must fail before network invocation");
    assert.equal(narrowLegacy.outcomes.report?.error?.code, "BACKEND_FEATURE_UNAVAILABLE", "missing report RPC must remain hard-gated");
    assert.deepEqual(narrowLegacy.rpcCalls.map((call) => call.name), ["get_public_player_profile", "get_active_friend_game", "create_game_challenge"], "narrow capabilities must call only their reviewed legacy RPCs");
    assert.equal(Object.hasOwn(narrowLegacy.outcomes.profile?.value || {}, "id"), false, "legacy profile compatibility must strip the internal UUID");
    assert.equal(Object.hasOwn(narrowLegacy.outcomes.profile?.value || {}, "publicId"), false, "legacy profile compatibility must strip the public identifier");
    assert.equal(narrowLegacy.rpcCalls[0]?.args?.p_target_user, socialTargetId, "legacy profile compatibility must preserve the validated target UUID");

    const connectionLegacy = await runSocialCompatibilityCase(browser, origin, ["social-legacy-connections"], ["friendRequest", "removeFriend", "block", "unblock", "conversation"]);
    for (const action of ["friendRequest", "removeFriend", "block", "unblock", "conversation"]) assert.equal(connectionLegacy.outcomes[action]?.error, undefined, `connection capability routing failed for ${action}: ${JSON.stringify(connectionLegacy)}`);
    assert.deepEqual(connectionLegacy.rpcCalls.map((call) => call.name), ["send_friend_request", "remove_friend", "block_user", "unblock_user", "get_or_create_conversation"], "connection capability must call only its five legacy RPCs");
    console.log("backend-capability-browser-regression: username and granular key/legacy social contracts are capability-gated and fail closed by default");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
