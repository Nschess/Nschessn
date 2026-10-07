"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");

const root = path.resolve(__dirname, "..");

async function main() {
  const htmlPath = path.join(root, "index.html");
  assert(fs.existsSync(htmlPath), "homepage document is missing");
  const pageUrl = pathToFileURL(htmlPath).href;
  let browser;
  try {
    browser = await launchChromium(chromium, { headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.__publicAdminFetchAttempts = [];
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, options) => {
        const value = typeof input === "string" ? input : String(input?.url || "");
        try {
          const requestUrl = new URL(value, window.location.href);
          if (/^\/api\/admin(?:\/|$)/.test(requestUrl.pathname)) window.__publicAdminFetchAttempts.push(requestUrl.pathname);
        } catch {
          // Malformed local-file relative fetches still cannot reach a server.
        }
        return nativeFetch(input, options);
      };
    });
    await page.goto(pageUrl + "#admin", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#top").isVisible(), true, "direct #admin navigation should resolve to the normal Home surface");
    assert.equal(await page.locator("#admin").isVisible(), false, "Admin section must remain hidden in the rendered page");
    assert.equal(await page.locator("[data-admin-panel] :visible").count(), 0, "no Admin control may be visible or interactive");
    assert.deepEqual(await page.evaluate(() => window.__publicAdminFetchAttempts), [], "opening the public page must not call an unimplemented Admin API");

    await page.goto(pageUrl + "#top", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForTimeout(250);
    assert.equal(await page.locator("#top").isVisible(), true, "normal Home navigation remains available");
    assert.equal(await page.locator("#admin").isVisible(), false);
    assert.deepEqual(await page.evaluate(() => window.__publicAdminFetchAttempts), [], "returning Home must not initialize the Admin workflow");
    await context.close();
    console.log("public-admin-beta-browser-regression: direct #admin and Home render without visible Admin controls or Admin API requests");
  } finally {
    if (browser) await browser.close();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
