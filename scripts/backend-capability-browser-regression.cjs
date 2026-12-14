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
    console.log("backend-capability-browser-regression: disabled capability blocks username RPC; enabled capability preserves registration flow");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
