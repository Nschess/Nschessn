const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { launchChromium } = require("./playwright-runtime.cjs");
const { installOfflineSupabaseFixture, installOptionalCdnFixtures } = require("./e2e-runtime-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const port = 4179;
const baseUrl = `http://127.0.0.1:${port}`;
const focusedOnly = process.argv.includes("--focused");
const accessibleControlRoles = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch",
  "tab", "menuitem", "option", "slider", "spinbutton"
]);

function assertNoPageErrors(pageErrors, scope) {
  assert.deepEqual(pageErrors, [], `${scope}: uncaught browser errors: ${JSON.stringify(pageErrors)}.`);
}

function waitForServer() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      const request = http.get(`${baseUrl}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) {
          resolve();
          return;
        }
        request.destroy();
        retry();
      });
      request.on("error", retry);
    };
    const retry = () => {
      if (Date.now() - started > 15000) reject(new Error("Accessibility regression test server did not start."));
      else setTimeout(check, 50);
    };
    check();
  });
}

async function waitForRoute(page, route) {
  await page.goto(`${baseUrl}/#${route}`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForFunction((id) => {
      const section = document.getElementById(id);
      if (!section || section.hidden || getComputedStyle(section).display === "none") return false;
      const rect = section.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }, route, { timeout: 12000 });
  } catch (error) {
    const probe = await page.evaluate((id) => {
      const section = document.getElementById(id);
      const rect = section?.getBoundingClientRect();
      const style = section ? getComputedStyle(section) : null;
      return {
        route: id,
        url: location.href,
        viewport: [innerWidth, innerHeight],
        exists: Boolean(section),
        hidden: section?.hidden ?? null,
        display: style?.display || "",
        rect: rect ? [rect.width, rect.height] : null,
        activePanel: document.querySelector("main > .is-active-panel")?.id || ""
      };
    }, route);
    throw new Error(`Route readiness timed out: ${JSON.stringify(probe)}`, { cause: error });
  }
  await page.waitForTimeout(180);
}

async function measureVisibleControls(page, route, selectors) {
  const measurements = await page.evaluate(({ route: routeName, selectors: targets }) => targets.flatMap((selector) => {
    return [...document.querySelectorAll(selector)]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden";
      })
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          route: routeName,
          selector,
          tag: element.tagName,
          text: (element.innerText || element.value || "").trim().slice(0, 32),
          width: rect.width,
          height: rect.height
        };
      });
  }), { route, selectors });

  assert(measurements.length > 0, `${route}: no visible controls matched ${selectors.join(", ")}.`);
  const undersized = measurements.filter(({ width, height }) => width < 43.5 || height < 43.5);
  assert.equal(undersized.length, 0,
    `${route}: essential control below the 44px target: ${JSON.stringify(undersized)}.`);
  return measurements;
}

async function assertNoHorizontalOverflow(page, route) {
  const geometry = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  assert(geometry.scrollWidth <= geometry.viewport + 2,
    `${route}: horizontal overflow detected: ${JSON.stringify(geometry)}.`);
}

async function checkInteractiveAccessibleNames(accessibility, route) {
  const { nodes } = await accessibility.send("Accessibility.getFullAXTree");
  const controls = nodes.filter((node) => !node.ignored && accessibleControlRoles.has(node.role?.value));
  const unnamed = controls.filter((node) => !String(node.name?.value || "").trim())
    .map((node) => ({ role: node.role?.value, backendDOMNodeId: node.backendDOMNodeId }));
  assert(controls.length > 0, `${route}: accessibility tree exposed no interactive controls.`);
  assert.equal(unnamed.length, 0,
    `${route}: interactive controls must have screen-reader names: ${JSON.stringify(unnamed)}.`);
  return controls.length;
}

async function checkAccessibleDialogName(accessibility) {
  const { nodes } = await accessibility.send("Accessibility.getFullAXTree");
  const dialog = nodes.find((node) => !node.ignored && node.role?.value === "dialog");
  const name = String(dialog?.name?.value || "").trim();
  assert(name, "Search dialog must have an accessible name.");
  return name;
}

async function auditRouteAccessibleNames(browser) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, serviceWorkers: "block" });
  await installOfflineSupabaseFixture(context);
  await installOptionalCdnFixtures(context);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push({ route: new URL(page.url()).hash, message: error.message }));
  let accessibility = null;
  const routes = [
    { hash: "top", name: "home", selector: "#top", activePanel: "" },
    ...["play", "bots", "puzzles", "tutorial", "academy", "paths", "adventures", "rules", "openings", "videos", "books", "notation", "leaderboards", "friends", "store", "login", "settings", "plan"]
      .map((route) => ({ hash: route, name: route, selector: `#${route}`, activePanel: route })),
    { hash: "game-review", name: "game review", selector: "#gameReview", activePanel: "gameReview" }
  ];
  const results = [];
  try {
    accessibility = await context.newCDPSession(page);
    await accessibility.send("Accessibility.enable");
    for (const route of routes) {
      await page.goto(`${baseUrl}/#${route.hash}`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction((selector) => {
        const element = document.querySelector(selector);
        if (!element || element.hidden) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(element).display !== "none";
      }, route.selector, { timeout: 12000 });
      await page.waitForTimeout(180);
      const activePanel = await page.evaluate(() => document.querySelector("main > .is-active-panel")?.id || "");
      assert.equal(activePanel, route.activePanel, `${route.name}: route did not activate the expected panel.`);
      const controls = await checkInteractiveAccessibleNames(accessibility, route.name);
      results.push({ route: route.name, controls });
    }
    await page.locator("#siteSearchOpen").click();
    await page.waitForFunction(() => {
      const dialog = document.getElementById("siteSearchDialog");
      return Boolean(dialog && !dialog.hidden && getComputedStyle(dialog).display !== "none");
    }, null, { timeout: 3000 });
    results.push({
      route: "search dialog",
      name: await checkAccessibleDialogName(accessibility),
      controls: await checkInteractiveAccessibleNames(accessibility, "search dialog")
    });
    assertNoPageErrors(pageErrors, "primary-route accessible-name audit");
    return results;
  } finally {
    if (accessibility) await accessibility.detach();
    await context.close();
  }
}

async function auditThirdPartyNotices(browser) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, serviceWorkers: "block" });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push({ route: new URL(page.url()).pathname, message: error.message }));
  try {
    await page.goto(`${baseUrl}/privacy.html`, { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "Open-source notices", exact: true }).click();
    await page.waitForURL("**/third-party-notices.html");
    await page.getByRole("heading", { name: "Open-source notices", exact: true }).waitFor();
    const sourceLink = page.getByRole("link", { name: "Download corresponding source package (62.8 MB)", exact: true });
    assert.equal(await sourceLink.getAttribute("href"), "docs/licenses/vendor/stockfish-16.0.0-source.tgz");
    assert.equal(await sourceLink.getAttribute("download"), "");
    const accessibility = await context.newCDPSession(page);
    try {
      await accessibility.send("Accessibility.enable");
      const controls = await checkInteractiveAccessibleNames(accessibility, "open-source notices");
      const results = [];
      for (const viewport of [
        { width: 1366, height: 900 },
        { width: 390, height: 844 },
        { width: 320, height: 844 }
      ]) {
        await page.setViewportSize(viewport);
        const box = await sourceLink.boundingBox();
        assert.ok(box && box.width >= 43.5 && box.height >= 43.5,
          `open-source notices: source download link must be a usable touch target at ${viewport.width}px, got ${JSON.stringify(box)}.`);
        await assertNoHorizontalOverflow(page, `open-source notices ${viewport.width}px`);
        results.push({ viewport: `${viewport.width}x${viewport.height}`, controls, downloadTarget: { width: box.width, height: box.height } });
      }
      assertNoPageErrors(pageErrors, "open-source notices");
      return results;
    } finally {
      await accessibility.detach();
    }
  } finally {
    await context.close();
  }
}

async function checkRoute(page, route, selectors) {
  await waitForRoute(page, route);
  await page.waitForFunction((targets) => targets.some((selector) => [...document.querySelectorAll(selector)].some((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden";
  })), selectors, { timeout: 5000 });
  const measurements = await measureVisibleControls(page, route, selectors);
  await assertNoHorizontalOverflow(page, route);
  return measurements;
}

async function checkPlay(page) {
  await waitForRoute(page, "play");
  const humanEntryMeasurements = await measureVisibleControls(page, "human Play entry", [
    "#humanPlayEntry .human-play-entry-option"
  ]);
  assert.equal(humanEntryMeasurements.length, 3,
    `human Play entry: expected Play Now, Play a Friend, and Challenge a Player, got ${JSON.stringify(humanEntryMeasurements)}.`);
  assert.equal(humanEntryMeasurements[0].text.includes("Play Now"), true,
    `human Play entry: Quick Match must remain the primary Play Now action, got ${JSON.stringify(humanEntryMeasurements[0])}.`);
  await assertNoHorizontalOverflow(page, "play");
  return humanEntryMeasurements;
}

async function checkBotPlayTouchTarget(page) {
  await waitForRoute(page, "bots");
  const measurements = await page.evaluate(() => [...document.querySelectorAll("#aiBotRoster [data-ai-bot-play]:not(:disabled)")]
    .filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
    })
    .slice(0, 1)
    .map((element) => {
      const rect = element.getBoundingClientRect();
      return { text: (element.innerText || "").trim().slice(0, 32), width: rect.width, height: rect.height };
    }));
  assert.equal(measurements.length, 1, "bots: expected one visible enabled Bot Play control for frozen-debt reporting.");
  const undersized = measurements.filter(({ width, height }) => width < 43.5 || height < 43.5);
  assert.equal(undersized.length, 0,
    `bots: Bot Play control must meet the 44px touch target: ${JSON.stringify(undersized)}.`);
  await assertNoHorizontalOverflow(page, "bots");
  return measurements;
}

async function checkDialogKeyboardBehavior(page) {
  const searchOpen = page.locator("#siteSearchOpen");
  await searchOpen.focus();
  await searchOpen.press("Enter");
  const dialog = page.locator("#siteSearchDialog");
  await page.waitForFunction(() => {
    const node = document.getElementById("siteSearchDialog");
    return Boolean(node && !node.hidden && getComputedStyle(node).display !== "none");
  }, null, { timeout: 3000 });
  const input = page.locator("#siteSearchInput");
  assert.equal(await input.evaluate((element) => document.activeElement === element), true,
    "search dialog should move focus to its input.");
  const focusables = dialog.locator("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])");
  const count = await focusables.count();
  assert(count >= 2, "search dialog should expose a close control and input.");
  await focusables.first().focus();
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focusables.nth(count - 1).evaluate((element) => document.activeElement === element), true,
    "Shift+Tab at the first search control should wrap inside the dialog.");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.getAttribute("hidden"), "", "Escape should close the search dialog.");
  await searchOpen.focus();
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
  await installOfflineSupabaseFixture(context);
  await installOptionalCdnFixtures(context);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push({ route: new URL(page.url()).hash, message: error.message }));
  try {
    const results = { viewport: `${viewport.width}x${viewport.height}`, controls: 0 };
    const loginSelectors = [
      "#login .login-form input",
      "#login .login-form select",
      "#login .login-actions .button"
    ];
    if (!focusedOnly) loginSelectors.push("#login .profile-optional-detail > summary");
    const loginMeasurements = await checkRoute(page, "login", loginSelectors);
    assert.equal(loginMeasurements.filter(({ selector }) => selector !== "#login .profile-optional-detail > summary").length, 5,
      `login: expected the five confirmed Profile/Player Pass controls, got ${JSON.stringify(loginMeasurements)}.`);
    results.controls += loginMeasurements.length;
    results.controls += (await checkPlay(page)).length;
    await checkBotPlayTouchTarget(page);
    if (viewport.width <= 390) await checkDialogKeyboardBehavior(page);
    if (focusedOnly) {
      assertNoPageErrors(pageErrors, `accessibility ${viewport.width}x${viewport.height}`);
      return results;
    }
    const puzzleMeasurements = await checkRoute(page, "puzzles", [
      "#puzzles :is(.real-puzzle-modes, .real-puzzle-difficulties) .mission-button",
      "#puzzles .real-puzzle-card[for=\"realPuzzleSelect\"] select",
      "#puzzles .real-puzzle-actions .button"
    ]);
    const puzzleSelectMeasurement = puzzleMeasurements.find(({ selector }) => selector.includes("realPuzzleSelect"));
    assert.ok(puzzleSelectMeasurement && puzzleSelectMeasurement.width >= 43.5 && puzzleSelectMeasurement.height >= 43.5,
      `puzzles: #realPuzzleSelect must be at least 44x44px, got ${JSON.stringify(puzzleSelectMeasurement)}.`);
    results.controls += puzzleMeasurements.length;
    results.controls += (await checkRoute(page, "tutorial", ["#tutorial .tutorial-actions .button"])).length;
    results.controls += (await checkRoute(page, "adventures", [
      "#adventureWorldTabs .boss-world-tab",
      "#adventureBossBattles .boss-card > .button",
      "#storyMap .story-node"
    ])).length;
    const openingMeasurements = await checkRoute(page, "openings", [
      "#openingExplorerSearch",
      "#openings .opening-explorer-mode",
      "#openingExplorerFavorite",
      "#openings .opening-explorer-controls .button"
    ]);
    assert.equal(openingMeasurements.length, 8,
      `openings: expected the eight confirmed Explorer controls, got ${JSON.stringify(openingMeasurements)}.`);
    results.controls += openingMeasurements.length;
    results.controls += (await checkRoute(page, "settings", [
      "#settingsShell .settings-tab",
      "#settingsShell select",
      "#settingsShell .settings-actions .button"
    ])).length;
    assertNoPageErrors(pageErrors, `accessibility ${viewport.width}x${viewport.height}`);
    return results;
  } finally {
    await context.close();
  }
}

async function main() {
  const server = spawn(process.execPath, [path.join(root, "scripts", "e2e-server.cjs")], {
    cwd: root,
    env: {
      ...process.env,
      E2E_PORT: String(port),
      E2E_SUPABASE_URL: "",
      E2E_SUPABASE_ANON_KEY: ""
    },
    stdio: ["ignore", "ignore", "pipe"]
  });
  let browser = null;
  try {
    browser = await launchChromium(chromium, { headless: true });
    await waitForServer();
    const accessibleNameResults = await auditRouteAccessibleNames(browser);
    process.stdout.write(`PASS accessible names across primary routes ${JSON.stringify(accessibleNameResults)}\n`);
    const noticesResults = await auditThirdPartyNotices(browser);
    process.stdout.write(`PASS open-source notices accessibility and responsive layout ${JSON.stringify(noticesResults)}\n`);
    const results = [];
    for (const viewport of [
      { width: 1366, height: 900 },
      { width: 1024, height: 768 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
      { width: 375, height: 844 },
      { width: 320, height: 844 }
    ]) {
      results.push(await runViewport(browser, viewport));
    }
    process.stdout.write(`PASS accessibility ${focusedOnly ? "focused touch-target" : "touch-target"} regression ${JSON.stringify(results)}\n`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
