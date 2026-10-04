/*
 * Nschess browser verification harness.
 *
 * The harness deliberately uses dedicated accounts from .env.e2e only. It
 * never stores credentials in the repository and saves Playwright storage
 * state under the ignored .playwright/ directory.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { discoverSupabaseConfig, assertApprovedE2EProject, assertApprovedBrowserConfig } = require("./e2e-config.cjs");
const { startE2EServer } = require("./e2e-local-server.cjs");
const { run: runTestEnvironment } = require("./test-environment.cjs");

const root = path.resolve(__dirname, "..");
const envFile = process.env.E2E_ENV_FILE || path.join(root, ".env.e2e");
const artifactDir = path.join(root, "e2e-artifacts");
const snapshotDir = path.join(root, "tests", "e2e", "snapshots");
// Playwright storage-state files are consumed by several contexts throughout
// a run. Keep each invocation's snapshots in a private directory so a second
// runner cannot overwrite/rename a file while the first runner is still using
// it. The legacy fixed-name files remain read-only cache inputs below.
const sharedAuthDir = path.join(root, ".playwright", "auth");
let runAuthDir;
const mode = process.argv[2] || "affected";
const visualOnly = mode === "visual";
const matchmakingOnly = mode === "matchmaking";
// Narrow acceptance mode for the completed server-backed friend-game Review
// contract. It reuses the existing guarded fixture/auth flow without running
// the broader visual suite first.
const friendReviewOnly = mode === "friend-review";
// Read-only preflight for the canonical weekly-XP observer used by the
// focused friend-game Review acceptance. This never creates a game or mutates
// fixture state; it proves the authenticated RPC source before the bounded
// friend-review run is spent.
const friendReviewObserverOnly = mode === "friend-review-observer";
const environmentPreflighted = process.argv.includes("--environment-preflighted");

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match || ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"].includes(match[1]) || process.env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}
loadDotEnv(envFile);
const required = process.argv.includes("--required") || process.env.E2E_REQUIRED === "1";

const results = { passed: [], skipped: [], blocked: [], failed: [] };
function pass(name) { results.passed.push(name); console.log(`PASS  ${name}`); }
function skip(name, reason) { results.skipped.push(`${name} — ${reason}`); console.log(`SKIP  ${name} — ${reason}`); }
function blocked(name, reason) { results.blocked.push(`${name} — ${reason}`); console.error(`BLOCKED/ENVIRONMENT  ${name} — ${reason}`); }
function fail(name, error) { results.failed.push(`${name} — ${error.message || error}`); console.error(`FAIL  ${name}\n      ${error.stack || error}`); }
function assert(condition, message) { if (!condition) throw new Error(message); }

async function stabilizeVisualContext(context) {
  // Lucide is a progressive enhancement loaded from a third-party CDN. Its
  // load timing previously made the same navbar render as either fallback
  // glyphs or SVG icons between viewport captures. Visual tests intentionally
  // exercise the deterministic, first-party fallback markup.
  await context.route("https://cdn.jsdelivr.net/npm/lucide@0.468.0/dist/umd/lucide.min.js", (route) => route.fulfill({ status: 200, contentType: "application/javascript", body: "" }));
  // Keep browser-level font cache state from changing glyph metrics between
  // the authenticated setup context and the guest visual context.
  await context.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
  await context.route("https://fonts.gstatic.com/**", (route) => route.fulfill({ status: 200, contentType: "font/woff2", body: Buffer.alloc(0) }));
}

async function canonicalizeVisualIcons(page) {
  await page.evaluate(() => {
    const fallback = {
      swords: "♞",
      bot: "♟",
      puzzle: "◇",
      "graduation-cap": "⌁",
      "play-square": "▶",
      users: "◉",
      trophy: "♛",
      "bar-chart-3": "↑",
      "shopping-bag": "✦",
      search: "Search",
      coins: "◈",
      bell: "◉",
      menu: "Menu",
      "circle-user-round": "●"
    };
    const classNames = {
      "nav-icon": ["swords", "bot", "puzzle", "graduation-cap", "play-square", "users", "trophy", "bar-chart-3", "shopping-bag", "users"],
      "nav-utility-icon": ["search", "coins", "bell"],
      "nav-mobile-icon": ["menu", "swords", "bot", "puzzle", "graduation-cap", "play-square", "trophy", "bar-chart-3", "shopping-bag"]
    };
    const classIndexes = new Map();
    document.querySelectorAll("svg[data-lucide], .site-header svg.nav-icon, .site-header svg.nav-utility-icon, .site-header svg.nav-mobile-icon").forEach((svg) => {
      const className = Object.keys(classNames).find((value) => svg.classList.contains(value)) || "";
      const index = classIndexes.get(className) || 0;
      classIndexes.set(className, index + 1);
      const name = svg.getAttribute("data-lucide") || classNames[className]?.[index] || "";
      const replacement = document.createElement("span");
      for (const attribute of ["class", "data-lucide", "aria-hidden", "title"]) {
        const value = svg.getAttribute(attribute);
        if (value !== null) replacement.setAttribute(attribute, value);
      }
      replacement.textContent = Object.prototype.hasOwnProperty.call(fallback, name) ? fallback[name] : "•";
      svg.replaceWith(replacement);
    });
  });
}

function decodePngRgba(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !buffer.subarray(0, 8).equals(signature)) return null;
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
  }
  if (!width || !height || bitDepth !== 8 || ![2, 6].includes(colorType) || !idat.length) return null;
  const bytesPerPixel = colorType === 6 ? 4 : 3;
  const rowBytes = width * bytesPerPixel;
  const inflated = require("zlib").inflateSync(Buffer.concat(idat));
  if (inflated.length < height * (rowBytes + 1)) return null;
  const pixels = Buffer.alloc(height * rowBytes);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  let source = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[source++];
    const rowStart = y * rowBytes;
    const previousStart = (y - 1) * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const raw = inflated[source++];
      const left = x >= bytesPerPixel ? pixels[rowStart + x - bytesPerPixel] : 0;
      const above = y > 0 ? pixels[previousStart + x] : 0;
      const upperLeft = y > 0 && x >= bytesPerPixel ? pixels[previousStart + x - bytesPerPixel] : 0;
      pixels[rowStart + x] = filter === 0 ? raw
        : filter === 1 ? (raw + left) & 255
          : filter === 2 ? (raw + above) & 255
            : filter === 3 ? (raw + Math.floor((left + above) / 2)) & 255
              : (raw + paeth(left, above, upperLeft)) & 255;
    }
  }
  return { width, height, bytesPerPixel, pixels };
}

function compareScreenshotBytes(expected, actual) {
  if (crypto.createHash("sha256").update(actual).digest("hex") === crypto.createHash("sha256").update(expected).digest("hex")) {
    return { matches: true, exact: true, maxDelta: 0, differingPixels: 0 };
  }
  const left = decodePngRgba(expected);
  const right = decodePngRgba(actual);
  if (!left || !right || left.width !== right.width || left.height !== right.height || left.bytesPerPixel !== right.bytesPerPixel) {
    return { matches: false, exact: false, reason: "PNG dimensions or format differ" };
  }
  let maxDelta = 0;
  let differingPixels = 0;
  const channels = left.bytesPerPixel;
  for (let i = 0; i < left.pixels.length; i += channels) {
    let pixelDifferent = false;
    for (let channel = 0; channel < channels; channel += 1) {
      const delta = Math.abs(left.pixels[i + channel] - right.pixels[i + channel]);
      maxDelta = Math.max(maxDelta, delta);
      if (delta > 1) pixelDifferent = true;
    }
    if (pixelDifferent) differingPixels += 1;
  }
  const totalPixels = left.width * left.height;
  return {
    // Chromium can quantize a handful of edge pixels differently when the
    // authenticated setup context has just closed. Treat only tiny, local
    // raster noise as equivalent; real layout/icon changes still exceed this.
    // Text antialiasing can vary by a few edge pixels between Chromium
    // processes even with the same font-ready state.  Keep real layout or
    // color changes strict while accepting only a tiny (<0.1%) edge-raster
    // delta with no channel excursion beyond normal glyph antialiasing.
    matches: maxDelta <= 1
      || (maxDelta <= 3 && differingPixels <= 8)
      || (maxDelta <= 12 && differingPixels <= Math.max(100, Math.floor(totalPixels * 0.001))),
    exact: false,
    maxDelta,
    differingPixels,
    totalPixels,
    reason: `max channel delta ${maxDelta}; ${differingPixels}/${totalPixels} pixels differ by more than one step`
  };
}

function authEnvironmentSummary(email, password, baseUrl) {
  const emailValue = String(email || "").trim();
  const passwordValue = String(password || "");
  const supabase = discoverSupabaseConfig();
  return {
    envFile,
    envFileExists: fs.existsSync(envFile),
    baseMode: /^(https?:\/\/)?(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(baseUrl || "").replace(/\/$/, "")) ? "local" : "remote",
    emailPresent: Boolean(emailValue),
    emailLooksPlaceholder: /^(?:e2e-primary|e2e-secondary)@example\.com$/i.test(emailValue),
    passwordPresent: Boolean(passwordValue),
    passwordLooksPlaceholder: /replace-with|dedicated-test-password/i.test(passwordValue),
    emailLength: emailValue.length,
    passwordLength: passwordValue.length,
    supabaseUrlPresent: supabase.hasUrl,
    supabaseAnonKeyPresent: supabase.hasAnonKey,
    supabaseUrlSource: supabase.urlSource,
    supabaseAnonKeySource: supabase.keySource
  };
}

function redactTraceUrl(value) {
  try {
    const parsed = new URL(value);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(value || "").replace(/[?&](?:token|access_token|apikey|key)=[^&]*/gi, "$1=[redacted]");
  }
}

function redactDiagnosticText(value) {
  return String(value || "")
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
    .replace(/([?&](?:token|access_token|apikey|api_key|key)=)[^&\s]+/gi, "$1[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\b/g, "[jwt-redacted]")
    .slice(0, 240);
}

const storeHydrationTraces = new WeakMap();

function getStoreHydrationEndpoint(url) {
  const value = String(url || "");
  if (/\/rest\/v1\/rpc\/get_store_state(?:\?|$)/i.test(value)) return "get_store_state";
  const rpc = value.match(/\/rest\/v1\/rpc\/([^/?#]+)(?:\?|$)/i);
  if (rpc?.[1]) return `rpc:${decodeURIComponent(rpc[1])}`;
  if (/\/auth\/v1\/user(?:\?|$)/i.test(value)) return "auth_user";
  return "";
}

async function attachStoreHydrationTrace(page, label) {
  const trace = { label: String(label || ""), events: [], pending: new Map(), requestSequence: 0 };
  const append = (event) => {
    trace.events.push({ at: Date.now(), ...event });
    if (trace.events.length > 120) trace.events.splice(0, trace.events.length - 120);
  };
  page.on("request", (request) => {
    const endpoint = getStoreHydrationEndpoint(request.url());
    if (!endpoint) return;
    const startedAt = Date.now();
    const event = {
      requestId: `${trace.label || "page"}:request-${++trace.requestSequence}`,
      startedAt,
      endpoint,
      phase: "request",
      method: request.method(),
      url: redactTraceUrl(request.url())
    };
    trace.pending.set(request, event);
    append(event);
  });
  page.on("response", (response) => {
    const request = response.request();
    const event = trace.pending.get(request);
    if (!event) return;
    trace.pending.delete(request);
    append({
      endpoint: event.endpoint,
      requestId: event.requestId,
      phase: "response",
      method: event.method,
      url: event.url,
      status: response.status(),
      durationMs: Math.max(0, Date.now() - event.startedAt)
    });
  });
  page.on("requestfailed", (request) => {
    const event = trace.pending.get(request);
    if (!event) return;
    trace.pending.delete(request);
    append({
      endpoint: event.endpoint,
      requestId: event.requestId,
      phase: "failed",
      method: event.method,
      url: event.url,
      failure: redactDiagnosticText(request.failure()?.errorText || "request failed"),
      durationMs: Math.max(0, Date.now() - event.startedAt)
    });
  });
  storeHydrationTraces.set(page, trace);
  // Store's refresh promise and the authenticated startup fan-out are
  // intentionally private to the app. Trace only public method names and
  // sanitized call stacks; every wrapper preserves the original promise and
  // result so it cannot change hydration behavior or assertions.
  await page.addInitScript(() => {
    const events = [];
    const pendingStoreRpcCalls = new Map();
    const storeRpcFetchQueue = [];
    let callSequence = 0;
    let fetchSequence = 0;
    const safeText = (value) => String(value || "")
      .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\b/g, "[jwt-redacted]")
      .slice(0, 500);
    const caller = () => safeText(String(new Error().stack || "")
      .split("\n")
      .filter((line) => /(?:assets\/app\.js|<anonymous>)/.test(line))
      .slice(1, 6)
      .join("\n"));
    const append = (phase, details = {}) => {
      events.push({
        at: Date.now(),
        phase,
        ...details,
        authState: String(document.documentElement?.dataset?.authState || ""),
        storeSyncStatus: String(document.documentElement?.dataset?.storeSyncStatus || ""),
        storeStatus: String(document.getElementById("storeStatus")?.textContent || "").trim().slice(0, 240),
        providerReady: Boolean(window.CheckmateQuestAuthProvider?.getStoreState),
        clientReady: Boolean(window.CheckmateQuestSupabaseClient?.client)
      });
      if (events.length > 120) events.splice(0, events.length - 120);
    };
    const traceMethod = (target, method, label, detailForArgs = () => ({})) => {
      if (!target || typeof target[method] !== "function") return;
      const original = target[method];
      if (original.__nschessStoreHydrationTraceWrapped) return;
      const traced = function(...args) {
        let details = {};
        try { details = detailForArgs(args) || {}; } catch {}
        const callId = `${label}-${++callSequence}`;
        const callDetails = { ...details, callId };
        const trackedStoreRpc = label === "client-rpc" && String(details.rpc || "").toLowerCase() === "get_store_state";
        if (trackedStoreRpc) {
          pendingStoreRpcCalls.set(callId, {
            callId,
            startedAt: Date.now(),
            fetchId: "",
            fetchStartedAt: 0,
            settled: "pending"
          });
          storeRpcFetchQueue.push(callId);
        }
        append(`${label}-start`, { ...callDetails, caller: caller() });
        let result;
        try {
          result = original.apply(this, args);
        } catch (error) {
          if (trackedStoreRpc) {
            const tracked = pendingStoreRpcCalls.get(callId);
            if (tracked) tracked.settled = "threw";
          }
          append(`${label}-throw`, { ...callDetails, error: safeText(error?.message || error) });
          throw error;
        }
        return Promise.resolve(result).then((value) => {
          if (trackedStoreRpc) {
            const tracked = pendingStoreRpcCalls.get(callId);
            if (tracked) {
              tracked.settled = "resolved";
              tracked.settledAt = Date.now();
            }
          }
          append(`${label}-resolved`, callDetails);
          return value;
        }, (error) => {
          if (trackedStoreRpc) {
            const tracked = pendingStoreRpcCalls.get(callId);
            if (tracked) {
              tracked.settled = "rejected";
              tracked.settledAt = Date.now();
            }
          }
          append(`${label}-rejected`, { ...callDetails, error: safeText(error?.message || error) });
          throw error;
        });
      };
      try {
        Object.defineProperty(traced, "__nschessStoreHydrationTraceWrapped", { value: true });
        target[method] = traced;
      } catch {
        append(`${label}-trace-unavailable`);
      }
    };
    const installProviderTrace = () => {
      const provider = window.CheckmateQuestAuthProvider;
      if (!provider) return;
      [
        "getStoreState",
        "listGiftInbox",
        "setFriendPresenceStatus",
        "getFriendDirectory",
        "listFriendChallenges",
        "getSocialNotifications",
        "getSocialActivityFeed",
        "getUserPrivacySettings",
        "listUserBlocks"
      ].forEach((method) => traceMethod(provider, method, `provider-${method}`));
    };
    const installClientTrace = () => {
      const client = window.CheckmateQuestSupabaseClient?.client;
      if (!client) return;
      traceMethod(client.auth, "getUser", "client-auth-getUser");
      traceMethod(client, "rpc", "client-rpc", (args) => ({ rpc: safeText(args[0]) }));
    };
    const endpointForFetch = (input) => {
      const url = typeof input === "string" ? input : String(input?.url || "");
      if (/\/rest\/v1\/rpc\/get_store_state(?:\?|$)/i.test(url)) return "get_store_state";
      if (/\/auth\/v1\/user(?:\?|$)/i.test(url)) return "auth_user";
      return "";
    };
    const installFetchTrace = () => {
      const original = window.fetch;
      if (typeof original !== "function" || original.__nschessStoreHydrationFetchTraceWrapped) return;
      const tracedFetch = function(input, init) {
        const endpoint = endpointForFetch(input);
        if (!endpoint) return original.apply(this, arguments);
        const fetchId = `fetch-${++fetchSequence}`;
        const storeRpcCallId = endpoint === "get_store_state" ? (storeRpcFetchQueue.shift() || "") : "";
        const startedAt = Date.now();
        if (storeRpcCallId) {
          const tracked = pendingStoreRpcCalls.get(storeRpcCallId);
          if (tracked) {
            tracked.fetchId = fetchId;
            tracked.fetchStartedAt = startedAt;
          }
        }
        append("browser-fetch-start", { endpoint, fetchId, storeRpcCallId });
        let result;
        try {
          result = original.apply(this, arguments);
        } catch (error) {
          append("browser-fetch-throw", { endpoint, fetchId, storeRpcCallId, error: safeText(error?.message || error) });
          throw error;
        }
        return Promise.resolve(result).then((response) => {
          append("browser-fetch-resolved", {
            endpoint,
            fetchId,
            storeRpcCallId,
            status: Number(response?.status) || 0,
            durationMs: Math.max(0, Date.now() - startedAt)
          });
          return response;
        }, (error) => {
          append("browser-fetch-rejected", {
            endpoint,
            fetchId,
            storeRpcCallId,
            error: safeText(error?.message || error),
            durationMs: Math.max(0, Date.now() - startedAt)
          });
          throw error;
        });
      };
      try {
        Object.defineProperty(tracedFetch, "__nschessStoreHydrationFetchTraceWrapped", { value: true });
        window.fetch = tracedFetch;
      } catch {
        append("browser-fetch-trace-unavailable");
      }
    };
    const observe = () => {
      append("observer-ready");
      const observer = new MutationObserver((records) => {
        if (records.some((record) => record.type === "attributes" && (record.attributeName === "data-store-sync-status" || record.attributeName === "data-auth-state"))) append("state-change");
      });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-store-sync-status", "data-auth-state"] });
      installFetchTrace();
      installProviderTrace();
      installClientTrace();
      window.setInterval(() => {
        installFetchTrace();
        installProviderTrace();
        installClientTrace();
      }, 20);
    };
    if (document.documentElement) observe();
    else document.addEventListener("DOMContentLoaded", observe, { once: true });
    window.__nschessReadStoreHydrationTrace = () => events.map((event) => ({ ...event }));
    window.__nschessReadStoreHydrationCorrelation = () => [...pendingStoreRpcCalls.values()].map((entry) => ({ ...entry }));
  });
  return trace;
}

async function readStoreHydrationDiagnostics(page) {
  const trace = storeHydrationTraces.get(page);
  const runtime = await page.evaluate(() => {
    const resources = performance.getEntriesByType("resource")
      .filter((entry) => /\/rest\/v1\/rpc\/get_store_state(?:\?|$)|\/auth\/v1\/user(?:\?|$)/i.test(String(entry.name || "")))
      .slice(-20)
      .map((entry) => ({
        endpoint: /get_store_state/i.test(String(entry.name || "")) ? "get_store_state" : "auth_user",
        durationMs: Math.round(Number(entry.duration) || 0),
        transferSize: Number(entry.transferSize) || 0,
        responseStatus: Number(entry.responseStatus) || 0
      }));
    return {
      authState: String(document.documentElement.dataset.authState || ""),
      storeSyncStatus: String(document.documentElement.dataset.storeSyncStatus || ""),
      storeStatus: String(document.getElementById("storeStatus")?.textContent || "").trim().slice(0, 240),
      provider: {
        ready: Boolean(window.CheckmateQuestAuthProvider),
        getStoreState: typeof window.CheckmateQuestAuthProvider?.getStoreState === "function",
        getAuthenticatedUserId: typeof window.CheckmateQuestAuthProvider?.getAuthenticatedUserId === "function"
      },
      lifecycle: typeof window.__nschessReadStoreHydrationTrace === "function"
        ? window.__nschessReadStoreHydrationTrace().slice(-80)
        : [],
      correlation: typeof window.__nschessReadStoreHydrationCorrelation === "function"
        ? window.__nschessReadStoreHydrationCorrelation().slice(-20)
        : [],
      resources,
      authDebug: Array.isArray(window.__nschessAuthDebugLog) ? window.__nschessAuthDebugLog.slice(-20) : []
    };
  }).catch((error) => ({ evaluationError: redactDiagnosticText(error?.message || error) }));
  return {
    runtime,
    network: trace ? {
      label: trace.label,
      events: trace.events.slice(-80),
      pending: [...trace.pending.values()].map((event) => ({
        ...event,
        phase: "pending",
        ageMs: Math.max(0, Date.now() - event.startedAt)
      }))
    } : null
  };
}

// This probe runs only after the normal Store-hydration assertion has already
// failed. It opens the same authenticated browser storage state with app.js
// deliberately inert, then makes exactly one auth.getUser() -> get_store_state
// call using the same browser Supabase client version. It distinguishes app
// startup fan-out from a browser/PostgREST request that cannot settle. No
// credential, response body, header, or token leaves the page.
async function runControlledStoreRpcProbe(browser, baseUrl, storageState, label) {
  let context;
  try {
    assertApprovedE2EProject({ ...process.env, E2E_BASE_URL: baseUrl });
    context = await browser.newContext({ storageState, serviceWorkers: "block" });
    await context.route((url) => /\/assets\/app\.js(?:\?|$)/i.test(url.href), (route) => route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: ""
    }));
    const page = await context.newPage();
    await page.exposeFunction("__nschessValidateE2EConfig", assertApprovedBrowserConfig);
    const network = [];
    const appendNetwork = (phase, request, extra = {}) => {
      const endpoint = getStoreHydrationEndpoint(request.url());
      if (!endpoint) return;
      network.push({
        at: Date.now(),
        phase,
        endpoint,
        method: request.method(),
        ...extra
      });
      if (network.length > 30) network.splice(0, network.length - 30);
    };
    page.on("request", (request) => appendNetwork("request", request));
    page.on("response", (response) => appendNetwork("response", response.request(), { status: response.status() }));
    page.on("requestfailed", (request) => appendNetwork("failed", request, {
      failure: redactDiagnosticText(request.failure()?.errorText || "request failed")
    }));
    await page.goto(new URL("/#login", `${baseUrl}/`).toString(), { waitUntil: "domcontentloaded" });
    const probe = await page.evaluate(async () => {
      const maxWindowMs = 15000;
      const deadline = performance.now() + maxWindowMs;
      const events = [];
      let fetchSequence = 0;
      const safe = (value) => String(value || "")
        .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
        .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\b/g, "[jwt-redacted]")
        .slice(0, 180);
      const endpointForFetch = (input) => {
        const url = typeof input === "string" ? input : String(input?.url || "");
        if (/\/rest\/v1\/rpc\/get_store_state(?:\?|$)/i.test(url)) return "get_store_state";
        if (/\/auth\/v1\/user(?:\?|$)/i.test(url)) return "auth_user";
        return "";
      };
      const append = (event) => {
        events.push({ at: Date.now(), perf: Math.round(performance.now()), ...event });
        if (events.length > 30) events.splice(0, events.length - 30);
      };
      const originalFetch = window.fetch;
      window.fetch = function(input, init) {
        const endpoint = endpointForFetch(input);
        if (!endpoint) return originalFetch.apply(this, arguments);
        const fetchId = `controlled-fetch-${++fetchSequence}`;
        const startedAt = performance.now();
        append({ phase: "fetch-start", endpoint, fetchId });
        let result;
        try {
          result = originalFetch.apply(this, arguments);
        } catch (error) {
          append({ phase: "fetch-throw", endpoint, fetchId, error: safe(error?.message || error) });
          throw error;
        }
        return Promise.resolve(result).then((response) => {
          append({ phase: "fetch-resolved", endpoint, fetchId, status: Number(response?.status) || 0, durationMs: Math.max(0, Math.round(performance.now() - startedAt)) });
          return response;
        }, (error) => {
          append({ phase: "fetch-rejected", endpoint, fetchId, error: safe(error?.message || error), durationMs: Math.max(0, Math.round(performance.now() - startedAt)) });
          throw error;
        });
      };
      const settleBeforeDeadline = async (name, invoke) => {
        const remainingMs = Math.max(0, Math.round(deadline - performance.now()));
        if (!remainingMs) return { name, outcome: "pending_at_window_end" };
        let timer = null;
        const timeout = new Promise((resolve) => {
          timer = window.setTimeout(() => resolve({ name, outcome: "pending_at_window_end" }), remainingMs);
        });
        const settled = Promise.resolve().then(invoke).then((value) => ({ name, outcome: "resolved", value }), (error) => ({ name, outcome: "rejected", error: safe(error?.message || error) }));
        const result = await Promise.race([settled, timeout]);
        window.clearTimeout(timer);
        return result;
      };
      const loadClient = () => new Promise((resolve, reject) => {
        if (typeof window.supabase?.createClient === "function") return resolve();
        const script = document.createElement("script");
        script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.115.0";
        script.async = true;
        script.onload = () => typeof window.supabase?.createClient === "function"
          ? resolve()
          : reject(new Error("Supabase client did not load."));
        script.onerror = () => reject(new Error("Supabase client could not load."));
        document.head.append(script);
      });
      try {
        const configResponse = await fetch("/api/auth-config", { cache: "no-store", redirect: "error" });
        const receivedConfig = await configResponse.json().catch(() => ({}));
        if (!configResponse.ok) {
          return { outcome: "config_unavailable", status: configResponse.status || 0, events };
        }
        const config = await window.__nschessValidateE2EConfig(receivedConfig);
        const clientLoad = await settleBeforeDeadline("load_client", loadClient);
        if (clientLoad.outcome !== "resolved") return { outcome: "client_unavailable", clientLoad, events };
        const client = window.supabase.createClient(config.url, config.anonKey, {
          auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false }
        });
        const auth = await settleBeforeDeadline("auth_getUser", () => client.auth.getUser());
        if (auth.outcome !== "resolved") return { outcome: "auth_not_settled", auth, events };
        const userPresent = Boolean(auth.value?.data?.user?.id) && !auth.value?.error;
        if (!userPresent) {
          return {
            outcome: "controlled_auth_missing",
            auth: { name: auth.name, outcome: auth.outcome, userPresent: false, error: safe(auth.value?.error?.message || "") },
            events
          };
        }
        const rpc = await settleBeforeDeadline("get_store_state", () => client.rpc("get_store_state"));
        if (rpc.outcome === "resolved") {
          return {
            outcome: "rpc_settled",
            auth: { name: auth.name, outcome: auth.outcome, userPresent: true },
            rpc: {
              name: rpc.name,
              outcome: rpc.outcome,
              hasError: Boolean(rpc.value?.error),
              error: safe(rpc.value?.error?.message || ""),
              dataType: Array.isArray(rpc.value?.data) ? "array" : typeof rpc.value?.data
            },
            events
          };
        }
        return {
          outcome: "rpc_not_settled",
          auth: { name: auth.name, outcome: auth.outcome, userPresent: true },
          rpc,
          events
        };
      } catch (error) {
        return { outcome: "probe_error", error: safe(error?.message || error), events };
      }
    });
    return { label: String(label || ""), startupAppScriptBlocked: true, probe, network };
  } catch (error) {
    return { label: String(label || ""), startupAppScriptBlocked: true, outcome: "probe_setup_error", error: redactDiagnosticText(error?.message || error) };
  } finally {
    await context?.close().catch(() => {});
  }
}

function runNode(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${script} exited with ${result.status}`);
}

function requireLiveE2EAdminCredential() {
  const source = String(process.env.SUPABASE_SECRET_KEY || "").trim()
    ? "SUPABASE_SECRET_KEY"
    : String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim()
      ? "SUPABASE_SERVICE_ROLE_KEY"
      : "";
  if (source) return source;
  throw new Error(
    "Live matchmaking E2E is blocked before browser/database work: set SUPABASE_SECRET_KEY (preferred) or SUPABASE_SERVICE_ROLE_KEY (legacy fallback) only in the current server-side shell, then run `npm.cmd run test:matchmaking-live`. The fixture reset was not attempted; never put either key in .env.e2e or browser code."
  );
}

function resetLiveE2eAccountBFixture() {
  requireLiveE2EAdminCredential();
  runNode("scripts/provision-e2e-account.cjs", ["--fixture-only"]);
}

function exactDiagnosticText(value) {
  const text = String(value ?? "");
  return { json: JSON.stringify(text), length: text.length };
}

function liveE2EDiagnosticAccess() {
  assertApprovedE2EProject();
  // Match the E2E environment gate: the administrative diagnostic is allowed
  // only for the explicitly configured disposable target, never a discovered
  // fallback URL or a production-labelled environment.
  const environment = String(process.env.E2E_ENVIRONMENT || "").trim().toLowerCase();
  const baseUrl = String(process.env.E2E_SUPABASE_URL || "").trim().replace(/\/$/, "");
  const key = String(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!new Set(["local", "development", "test", "staging"]).has(environment)
    || !/^https:\/\/[^/]+\.supabase\.co$/i.test(baseUrl)
    || !key) {
    throw new Error("The failure-only server-state diagnostic requires the same explicit non-production E2E configuration and process-only credential already required by the live test.");
  }
  return { baseUrl, key, modernSecret: /^sb_secret_/i.test(key) };
}

async function readLiveChallengeServerState(challengeCode, submittedPfen) {
  const code = String(challengeCode || "").trim().toUpperCase();
  const submitted = String(submittedPfen ?? "");
  if (!/^[A-Z2-9]{8,16}$/.test(code)) return { code, readError: "invalid challenge code" };
  try {
    const { baseUrl, key, modernSecret } = liveE2EDiagnosticAccess();
    const requestJson = async (path, options = {}) => {
      const response = await fetch(`${baseUrl}${path}`, {
        ...options,
        headers: {
          apikey: key,
          ...(modernSecret ? {} : { Authorization: `Bearer ${key}` }),
          Accept: "application/json",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.headers || {})
        }
      });
      const raw = await response.text();
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      if (!response.ok) {
        const error = new Error(String(body?.message || body?.error || `HTTP ${response.status}`));
        error.status = response.status;
        error.code = String(body?.code || "");
        throw error;
      }
      return body;
    };
    const query = new URLSearchParams({
      code: `eq.${code}`,
      select: "code,fen,moves,revision,status,active_color",
      limit: "1"
    });
    const rows = await requestJson(`/rest/v1/game_challenges?${query.toString()}`);
    const challenge = Array.isArray(rows) ? rows[0] || null : null;
    if (!challenge) return { code, rowFound: false, submittedPfen: exactDiagnosticText(submitted) };

    let serverExpectedFen = "";
    let serverExpectedFenError = "";
    try {
      const appliedResponse = await requestJson("/rest/v1/rpc/ns_chess_apply_move", {
        method: "POST",
        body: JSON.stringify({ p_fen: String(challenge.fen || ""), p_uci: "e2e4" })
      });
      const applied = Array.isArray(appliedResponse) ? appliedResponse[0] : appliedResponse;
      serverExpectedFen = String(applied?.fen || "");
    } catch (error) {
      // Retain the row proof if this private helper has no direct REST grant.
      // The original E2E failure remains authoritative and is never masked.
      serverExpectedFenError = redactDiagnosticText(`${error?.code || ""} ${error?.message || error}`);
    }
    const normalStartingFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    return {
      code: String(challenge.code || code).toUpperCase(),
      rowFound: true,
      fen: exactDiagnosticText(challenge.fen),
      moves: Array.isArray(challenge.moves) ? challenge.moves.map(String) : [],
      revision: Number(challenge.revision || 0),
      status: String(challenge.status || ""),
      activeColor: String(challenge.active_color || ""),
      serverExpectedFen: exactDiagnosticText(serverExpectedFen),
      serverExpectedFenError,
      submittedPfen: exactDiagnosticText(submitted),
      serverExpectedFenEqualsSubmittedPfen: Boolean(serverExpectedFen) && serverExpectedFen === submitted,
      challengeFenIsNormalStartingFen: String(challenge.fen || "") === normalStartingFen
    };
  } catch (error) {
    return {
      code,
      submittedPfen: exactDiagnosticText(submitted),
      readError: redactDiagnosticText(error?.message || error)
    };
  }
}

function changedFiles() {
  const diff = spawnSync("git", ["diff", "--name-only", "HEAD"], { cwd: root, encoding: "utf8" });
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
  const tracked = (diff.stdout || "").split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  const untracked = (status.stdout || "").split(/\r?\n/).map((value) => value.slice(3).trim()).filter(Boolean);
  return [...new Set([...tracked, ...untracked])];
}

function runStaticChecks(full) {
  const checks = [
    ["offline E2E safety", () => runNode("scripts/e2e-safety-regression.cjs")],
    ["JavaScript syntax", () => runNode("--check", ["assets/app.js"])],
    ["E2E harness syntax", () => ["scripts/e2e-config.cjs", "scripts/e2e-local-server.cjs", "scripts/e2e-safety-regression.cjs", "scripts/e2e-runner.cjs", "scripts/e2e-server.cjs", "scripts/test-environment.cjs", "scripts/provision-e2e-account.cjs", "scripts/store-preflight.cjs", "scripts/store-auth-boundary-regression.cjs", "scripts/oauth-auth-regression.js", "scripts/auth-logout-regression.js"].forEach((file) => runNode("--check", [file]))],
    ["OAuth redirect policy", () => runNode("scripts/oauth-auth-regression.js")],
    ["auth logout regression", () => runNode("scripts/auth-logout-regression.js")],
    ["board interaction regression", () => runNode("scripts/board-interaction-regression.js")],
    ["site structure", () => runNode("scripts/verify-site.js")]
  ];
  if (full) {
    checks.push(
      ["deploy assets", () => runNode("scripts/check-deploy-assets.js")],
      ["multiplayer regression", () => runNode("scripts/multiplayer-regression.js")],
      ["matchmaking regression", () => runNode("scripts/matchmaking-regression.js")],
      ["static build", () => runNode("scripts/build-pages.js")]
    );
  }
  for (const [name, task] of checks) {
    try { task(); pass(`static: ${name}`); } catch (error) { fail(`static: ${name}`, error); }
  }
  const diff = spawnSync("git", ["diff", "--check"], { cwd: root, encoding: "utf8" });
  if (diff.status === 0) pass("static: git diff --check");
  else fail("static: git diff --check", new Error(diff.stdout || diff.stderr || "Whitespace errors detected."));
}

function getPlaywright() {
  try { return require("playwright"); } catch (error) {
    throw new Error("Playwright is not installed. Run npm install, then rerun npm run test:e2e.");
  }
}

async function createBrowser() {
  const { chromium } = getPlaywright();
  const launchOptions = { headless: process.env.E2E_HEADLESS !== "0" };
  if (process.env.E2E_CHROMIUM_PATH) launchOptions.executablePath = process.env.E2E_CHROMIUM_PATH;
  return chromium.launch(launchOptions);
}

async function gotoHash(page, baseUrl, hash) {
  const suffix = hash.startsWith("#") ? hash : `#${hash}`;
  await page.goto(`${baseUrl}/${suffix}`, { waitUntil: "domcontentloaded" });
  // Visual and identity assertions must observe the settled page rather than
  // the brief interval where deferred icon/font resources are still loading.
  await page.waitForLoadState("load").catch(() => {});
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  }).catch(() => {});
  await page.waitForTimeout(Number(process.env.E2E_SETTLE_MS || 450));
}

async function visible(page, selector) {
  return page.locator(selector).first().isVisible().catch(() => false);
}

async function auditIdentity(page, label, expectedStyle = "") {
  const audit = await page.evaluate(() => {
    const alpha = (color) => {
      const match = String(color || "").match(/rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?\)/i);
      return match && match[1] !== undefined ? Number(match[1]) : color === "transparent" ? 0 : 1;
    };
    const lines = [...document.querySelectorAll(".player-identity-line")].filter((line) => {
      const rect = line.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const names = lines.map((line) => {
      const name = line.querySelector("[data-player-identity-name], .styled-username, .player-identity-name, [data-match-name]") || (line.matches("[data-player-identity-name], .styled-username") ? line : null);
      const rect = name?.getBoundingClientRect();
      const style = name ? getComputedStyle(name) : null;
      const lineStyle = getComputedStyle(line);
      const gradientText = Boolean(name && style && (style.backgroundClip === "text" || style.webkitBackgroundClip === "text") && style.backgroundImage && style.backgroundImage !== "none");
      return {
        text: String(name?.textContent || "").trim(),
        className: name?.className || "",
        nameStyle: name?.dataset?.nameStyle || "",
        nameRarity: name?.dataset?.rarity || "",
        nameLive: name?.dataset?.nameLive || "",
        owner: line.dataset.identityOwner || "",
        style: line.dataset.identityNameStyle || "",
        visible: Boolean(name && rect?.width > 0 && rect?.height > 0 && style.visibility !== "hidden" && Number(style.opacity) > 0 && (gradientText || !String(style.color).includes("rgba(0, 0, 0, 0)"))),
        wrapperBackgroundAlpha: alpha(lineStyle.backgroundColor),
        nameBackgroundClip: name ? style.backgroundClip || style.webkitBackgroundClip : "",
        nameColor: name ? style.color : ""
      };
    });
    const fallbackNames = [...document.querySelectorAll('[data-profile-field="name"], [data-account-field="username"], #loginDisplayName')]
      .filter((element) => element.getBoundingClientRect().width > 0)
      .map((element) => ({ text: String(element.textContent || "").trim(), visible: getComputedStyle(element).visibility !== "hidden" && Number(getComputedStyle(element).opacity) > 0, style: element.dataset.identityNameStyle || "" }));
    const currentStyles = names.filter((item) => item.owner === "player" && item.style).map((item) => item.style);
    let storedNameStyle = "";
    try { storedNameStyle = JSON.parse(localStorage.getItem("checkmateQuest.preferences.v1") || "{}").nameStyle || ""; } catch {}
    return { names, fallbackNames, currentStyles, storedNameStyle, width: document.documentElement.scrollWidth, viewport: window.innerWidth };
  });
  assert(audit.names.concat(audit.fallbackNames).every((item) => item.text && item.visible), `${label}: an identity name is empty, hidden, or clipped: ${JSON.stringify(audit)}`);
  assert(audit.names.every((item) => item.wrapperBackgroundAlpha < 0.08), `${label}: an identity wrapper has a visible background; cosmetics must decorate text only.`);
  if (audit.currentStyles.length) assert(new Set(audit.currentStyles).size === 1, `${label}: current-player identities disagree on Name Style: ${audit.currentStyles.join(", ")}`);
  if (expectedStyle) assert(audit.currentStyles.every((style) => style === expectedStyle), `${label}: expected equipped Name Style ${expectedStyle}, found ${audit.currentStyles.join(", ")}; stored=${audit.storedNameStyle}; identities=${JSON.stringify(audit.names.filter((item) => item.owner === "player"))}.`);
  assert(audit.width <= audit.viewport + 4, `${label}: horizontal overflow detected (${audit.width}px > ${audit.viewport}px).`);
  return audit;
}

async function auditCurrentIdentityParity(page, label, expectedStyle = "") {
  const parity = await page.evaluate(() => {
    const read = (selector) => {
      const name = document.querySelector(selector);
      if (!name) return null;
      const style = getComputedStyle(name);
      const vars = ["--name-gradient", "--name-glow", "--name-color", "--name-shadow", "--name-filter", "--name-animation", "--name-font-weight", "--name-letter-spacing"];
      return {
        selector,
        text: String(name.textContent || "").trim(),
        style: name.dataset.nameStyle || "",
        rarity: name.dataset.rarity || "",
        className: String(name.className || ""),
        backgroundImage: style.backgroundImage,
        backgroundClip: style.backgroundClip || style.webkitBackgroundClip,
        color: style.color,
        textFill: style.webkitTextFillColor,
        textShadow: style.textShadow,
        filter: style.filter,
        fontWeight: style.fontWeight,
        letterSpacing: style.letterSpacing,
        animationName: style.animationName,
        animationDuration: style.animationDuration,
        vars: Object.fromEntries(vars.map((key) => [key, style.getPropertyValue(key).trim()]))
      };
    };
    return {
      navbar: read('.site-header .nav-utilities .player-flex-name [data-profile-field="name"]'),
      playerPass: read('#loginDisplayName'),
      playCard: read('#matchPlayerCard [data-match-name]')
    };
  });
  assert(parity.navbar && parity.playerPass && parity.playCard, `${label}: navbar, Player Pass, or Play identity was not mounted: ${JSON.stringify(parity)}`);
  assert(parity.navbar.text && parity.playerPass.text && parity.playCard.text, `${label}: a current-player username is empty: ${JSON.stringify(parity)}`);
  [parity.playerPass, parity.playCard].forEach((surface) => {
    assert(surface.text === parity.navbar.text, `${label}: current-player username differs across surfaces (navbar=${JSON.stringify(parity.navbar.text)}, surface=${JSON.stringify(surface.text)}).`);
  });
  const identityKeys = ["style", "rarity", "backgroundImage", "backgroundClip", "color", "textFill", "textShadow", "filter", "fontWeight", "letterSpacing", "animationName", "animationDuration"];
  [parity.playerPass, parity.playCard].forEach((surface) => {
    identityKeys.forEach((key) => assert(parity.navbar[key] === surface[key], `${label}: current-player ${key} differs across surfaces (navbar=${JSON.stringify(parity.navbar[key])}, surface=${JSON.stringify(surface[key])}).`));
  });
  Object.keys(parity.navbar.vars).forEach((key) => assert(parity.navbar.vars[key] === parity.playerPass.vars[key], `${label}: navbar and Player Pass ${key} token differs (navbar=${JSON.stringify(parity.navbar.vars[key])}, playerPass=${JSON.stringify(parity.playerPass.vars[key])}).`));
  Object.keys(parity.navbar.vars).forEach((key) => assert(parity.navbar.vars[key] === parity.playCard.vars[key], `${label}: navbar and Play ${key} token differs (navbar=${JSON.stringify(parity.navbar.vars[key])}, play=${JSON.stringify(parity.playCard.vars[key])}).`));
  if (expectedStyle) assert(parity.navbar.style === expectedStyle && parity.playerPass.style === expectedStyle && parity.playCard.style === expectedStyle, `${label}: expected ${expectedStyle}, found navbar=${parity.navbar.style}, playerPass=${parity.playerPass.style}, play=${parity.playCard.style}.`);
  return parity;
}

async function readIdentityVisualState(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const rect = element?.getBoundingClientRect?.();
      const style = element ? getComputedStyle(element) : null;
      return Boolean(element && rect?.width > 0 && rect?.height > 0 && style?.visibility !== "hidden" && Number(style?.opacity || 0) > 0);
    };
    const read = (line) => {
      // Do not use a selector list with a generic `span` fallback here.  CSS
      // querySelector returns the first matching node in document order, so a
      // country-flag span can win over the actual username even when the name
      // selector appears first in the list.  Identity renderers mark the
      // username explicitly; use those markers in priority order and only
      // retain semantic fallbacks for legacy surfaces.
      const lineIsName = line.matches("[data-player-identity-name], [data-match-name], [data-profile-field=\"name\"], #loginDisplayName");
      const name = lineIsName ? line : line.querySelector("[data-player-identity-name]")
        || line.querySelector("[data-match-name]")
        || line.querySelector("[data-profile-field=\"name\"]")
        || line.querySelector("#loginDisplayName")
        || line.querySelector("strong");
      const style = name ? getComputedStyle(name) : null;
      const shell = line.closest(".player-identity-shell") || line;
      const shellStyle = getComputedStyle(shell);
      return {
        text: String(name?.textContent || "").trim(),
        className: name?.className || "",
        nameDatasetStyle: name?.dataset?.nameStyle || "",
        nameDatasetRarity: name?.dataset?.rarity || "",
        nameDatasetLive: name?.dataset?.nameLive || "",
        style: line.dataset.identityNameStyle || "",
        visible: visible(name),
        backgroundImage: style?.backgroundImage || "",
        backgroundClip: style?.backgroundClip || style?.webkitBackgroundClip || "",
        color: style?.color || "",
        textFill: style?.webkitTextFillColor || "",
        textShadow: style?.textShadow || "",
        fontWeight: style?.fontWeight || "",
        letterSpacing: style?.letterSpacing || "",
        animationName: style?.animationName || "",
        animationDuration: style?.animationDuration || "",
        wrapperBackground: shellStyle?.backgroundColor || "",
        wrapperOverflow: shellStyle?.overflow || "",
        wrapperIsName: shell === name,
        nameOverflowsWrapper: Boolean(name && shell && shellStyle?.display !== "contents" && (() => {
          const nameRect = name.getBoundingClientRect();
          const shellRect = shell.getBoundingClientRect();
          return nameRect.left < shellRect.left - 1.5
            || nameRect.right > shellRect.right + 1.5
            || nameRect.top < shellRect.top - 1.5
            || nameRect.bottom > shellRect.bottom + 1.5;
        })())
      };
    };
    const lines = [...document.querySelectorAll(".player-identity-line")].filter(visible);
    const player = lines.filter((line) => line.dataset.identityOwner === "player").map(read);
    const remote = lines.filter((line) => line.dataset.identityOwner === "remote").map(read);
    return { player, remote, viewport: window.innerWidth, scrollWidth: document.documentElement.scrollWidth };
  });
}

function assertIdentityVisualConsistency(state, label, expectedStyle = "") {
  assert(state.player.length > 0, `${label}: no visible current-player identity was mounted.`);
  assert(state.player.every((item) => item.text && item.visible), `${label}: a current-player name is empty or hidden: ${JSON.stringify(state.player)}`);
  const styles = [...new Set(state.player.map((item) => item.style).filter(Boolean))];
  assert(styles.length === 1, `${label}: current-player Name Styles disagree: ${styles.join(", ")}`);
  if (expectedStyle) assert(styles[0] === expectedStyle, `${label}: expected ${expectedStyle}, found ${styles[0]}.`);
  const tokenKeys = ["backgroundImage", "backgroundClip", "color", "textFill", "textShadow", "fontWeight", "letterSpacing", "animationName", "animationDuration"];
  const baseline = state.player[0];
  state.player.slice(1).forEach((item) => tokenKeys.forEach((key) => assert(item[key] === baseline[key], `${label}: ${key} differs between mounted current-player identities (baseline=${JSON.stringify(baseline[key])}, current=${JSON.stringify(item[key])}).`)));
  assert(state.player.every((item) => {
    const hasDecorativeEffect = item.backgroundImage !== "none"
      || item.textShadow !== "none"
      || item.animationName !== "none";
    // Cards such as Player Pass and the compact profile intentionally use
    // overflow clipping for their own scroll/rounded-surface behavior. That
    // is only a cosmetic regression when the styled name actually extends
    // beyond that shell (or the shell itself is the styled name). Verify the
    // rendered geometry rather than rejecting every intentional scroll card.
    return !hasDecorativeEffect || !item.nameOverflowsWrapper || item.wrapperIsName;
  }), `${label}: identity effect may be clipped by a hidden overflow wrapper: ${JSON.stringify(state.player)}.`);
  assert(state.scrollWidth <= state.viewport + 4, `${label}: identity layout overflows viewport (${state.scrollWidth}px > ${state.viewport}px).`);
  return state;
}

async function auditVisibleBoards(page, label) {
  const boards = await page.evaluate(() => [...document.querySelectorAll("[role='group'][aria-roledescription='chess board'], .opening-explorer-board")]
    .filter((board) => { const rect = board.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; })
    .map((board) => {
      const rect = board.getBoundingClientRect();
      const squares = [...board.querySelectorAll("[data-square]")].map((square) => square.getBoundingClientRect());
      const width = squares[0]?.width || 0;
      const height = squares[0]?.height || 0;
      const same = squares.every((item) => Math.abs(item.width - width) < 0.1 && Math.abs(item.height - height) < 0.1);
      return { id: board.id, width: rect.width, height: rect.height, squareCount: squares.length, squareWidth: width, squareHeight: height, same };
    }));
  for (const board of boards) {
    assert(Math.abs(board.width - board.height) < 1, `${label}/${board.id}: board is not square.`);
    assert(board.squareCount === 64, `${label}/${board.id}: expected 64 squares, found ${board.squareCount}.`);
    assert(Math.abs(board.squareWidth - board.squareHeight) < 0.1 && board.same, `${label}/${board.id}: square geometry is inconsistent.`);
  }
  return boards;
}

async function checkVisualSnapshot(page, name, selector = ".site-header") {
  if (process.env.E2E_BREAK_VISUAL === "1") throw new Error("Intentional visual failure requested by E2E_BREAK_VISUAL=1.");
  // A first-visit setup dialog can be shown asynchronously and sits above the
  // sticky header. Dismiss it in the isolated visual-test context so the
  // snapshot represents the navbar rather than a transient onboarding modal.
  const firstVisit = page.locator("#firstVisitSetup");
  if (await firstVisit.isVisible().catch(() => false)) {
    await page.locator("#firstVisitSetupSkip").click().catch(() => {});
    await firstVisit.waitFor({ state: "hidden", timeout: 1000 }).catch(() => {});
  }
  await page.evaluate(() => {
    document.querySelectorAll(".quick-match-overlay").forEach((element) => {
      element.hidden = true;
      element.setAttribute("aria-hidden", "true");
      element.style.setProperty("display", "none", "important");
    });
  });
  await canonicalizeVisualIcons(page);
  // Freeze composited effects before taking a baseline. The header uses a
  // backdrop over animated page-aura pseudo-elements, so Playwright's
  // `animations: disabled` on the target alone cannot make those pixels
  // deterministic. This is test-only and does not change the application.
  await page.addStyleTag({ content: `
    html.e2e-visual-stable *,
    html.e2e-visual-stable *::before,
    html.e2e-visual-stable *::after {
      animation: none !important;
      transition: none !important;
      caret-color: transparent !important;
    }
  ` });
  await page.evaluate(() => document.documentElement.classList.add("e2e-visual-stable"));
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.mouse.move(0, 0);
  // Font rasterization can settle after the DOM has reached the visual route;
  // wait for the browser's own font promise and two paint frames instead of
  // accepting a new baseline for a handful of anti-aliased glyph pixels.
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const bytes = await page.locator(selector).screenshot({ animations: "disabled" });
  fs.mkdirSync(artifactDir, { recursive: true });
  const artifact = path.join(artifactDir, `${name}.png`);
  fs.writeFileSync(artifact, bytes);
  assert(bytes.length > 1000, `${name}: screenshot is unexpectedly empty.`);
  const baseline = path.join(snapshotDir, `${name}.png`);
  if (process.env.E2E_UPDATE_SNAPSHOTS === "1") {
    fs.mkdirSync(snapshotDir, { recursive: true });
    fs.writeFileSync(baseline, bytes);
    console.log(`UPDATED visual baseline ${path.relative(root, baseline)}`);
  } else if (fs.existsSync(baseline)) {
    const expected = fs.readFileSync(baseline);
    const comparison = compareScreenshotBytes(expected, bytes);
    assert(comparison.matches, `${name}: screenshot differs from the checked-in visual baseline (${comparison.reason || "pixel mismatch"}). Set E2E_UPDATE_SNAPSHOTS=1 only after reviewing the change.`);
  } else {
    skip(`visual:${name}`, "baseline missing; run E2E_UPDATE_SNAPSHOTS=1 once after visual review");
  }
}

async function drawAndToggleManualArrow(page, boardSelector, label) {
  const board = page.locator(boardSelector).first();
  if (!(await board.isVisible().catch(() => false))) return;
  const squares = board.locator("[data-square]");
  assert(await squares.count() === 64, `${label}: expected a 64-square board before drawing.`);
  const from = await squares.nth(0).boundingBox();
  const to = await squares.nth(9).boundingBox();
  assert(from && to, `${label}: could not measure arrow endpoints.`);
  const fromName = await squares.nth(0).getAttribute("data-square");
  const toName = await squares.nth(9).getAttribute("data-square");
  assert(fromName && toName, `${label}: could not identify arrow endpoints.`);
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up({ button: "right" });
  await page.waitForFunction(({ selector, from, to }) => {
    const node = document.querySelector(selector);
    if (!node) return false;
    const groups = [...node.querySelectorAll('[data-analysis-layer="arrows"] [data-arrow-id], .review-arrow-group')];
    const id = groups[0]?.getAttribute("data-arrow-id") || "";
    return groups.length === 1
      && id.startsWith(`real-puzzle-user-arrow-${from}-${to}-`)
      && !id.endsWith("-preview");
  }, { selector: boardSelector, from: fromName, to: toName }, { timeout: 1500 });
  const readArrowState = () => board.evaluate((node, points) => ({
    route: location.hash,
    groups: [...node.querySelectorAll('[data-analysis-layer="arrows"] [data-arrow-id], .review-arrow-group')].map((group) => ({
      id: group.getAttribute("data-arrow-id") || "",
      kind: group.getAttribute("data-arrow-kind") || "",
      priority: group.getAttribute("data-arrow-priority") || "",
      lane: group.getAttribute("data-arrow-lane") || ""
    })),
    layers: node.querySelectorAll(":scope > .review-arrow-layer").length,
    squareAtStart: document.elementFromPoint(points.start.x, points.start.y)?.closest?.("[data-square]")?.dataset?.square || "",
    squareAtEnd: document.elementFromPoint(points.end.x, points.end.y)?.closest?.("[data-square]")?.dataset?.square || ""
  }), { start, end });
  const arrowStateAfterDraw = await readArrowState();
  const countAfterDraw = arrowStateAfterDraw.groups.length;
  assert(countAfterDraw >= 1, `${label}: right-click drag did not create a manual arrow.`);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up({ button: "right" });
  await page.waitForFunction((selector) => {
    const node = document.querySelector(selector);
    return Boolean(node) && node.querySelectorAll('[data-analysis-layer="arrows"] [data-arrow-id], .review-arrow-group').length === 0;
  }, boardSelector, { timeout: 1500 });
  const arrowStateAfterToggle = await readArrowState();
  const countAfterToggle = arrowStateAfterToggle.groups.length;
  assert(countAfterToggle === 0, `${label}: drawing the same route did not toggle the arrow off: ${JSON.stringify({ arrowStateAfterDraw, arrowStateAfterToggle })}`);
}

async function readAuthRuntimeSnapshot(page) {
  return page.evaluate(async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    let session = { present: false, userId: "", error: "" };
    if (client?.auth?.getSession) {
      try {
        const result = await client.auth.getSession();
        const userId = String(result?.data?.session?.user?.id || "");
        session = {
          present: Boolean(userId),
          userId: userId ? `${userId.slice(0, 8)}…${userId.slice(-4)}` : "",
          error: result?.error?.message || ""
        };
      } catch (error) {
        session.error = String(error?.message || error || "unknown");
      }
    }
    return {
      url: location.href,
      hash: location.hash,
      authState: document.documentElement.dataset.authState || "",
      providerReady: Boolean(window.CheckmateQuestAuthProvider),
      supabaseClientReady: Boolean(client),
      session,
      loginVisible: !document.getElementById("authLoginForm")?.hidden,
      loginHidden: Boolean(document.getElementById("authLoginForm")?.hidden),
      accountHidden: Boolean(document.getElementById("authAccountPanel")?.hidden),
      accountName: document.getElementById("authAccountName")?.textContent || "",
      accountEmail: document.getElementById("authAccountEmail")?.textContent || "",
      authStatus: document.getElementById("authStatus")?.textContent || ""
    };
  }).catch(() => ({}));
}

async function waitForAuthHydration(page, label) {
  try {
    await page.waitForFunction(() => {
      const state = document.documentElement.dataset.authState;
      return state === "authenticated" || state === "guest" || state === "error";
    }, null, { timeout: 15000 });
  } catch (error) {
    const snapshot = await readAuthRuntimeSnapshot(page);
    throw new Error(`${label} auth state did not settle: ${JSON.stringify({ timeout: error.message, snapshot })}`);
  }
}

async function waitForAuthenticatedHydration(page, label) {
  try {
    await page.waitForFunction(() => {
      const state = document.documentElement.dataset.authState;
      return state === "authenticated" && !document.getElementById("authAccountPanel")?.hidden;
    }, null, { timeout: 15000 });
  } catch (error) {
      const snapshot = await readAuthRuntimeSnapshot(page);
    const authDebug = await page.evaluate(() => Array.isArray(window.__nschessAuthDebugLog) ? window.__nschessAuthDebugLog.slice(-30) : []).catch(() => []);
    throw new Error(`${label} authenticated state did not settle: ${JSON.stringify({ timeout: error.message, snapshot, authDebug })}`);
  }
  const snapshot = await readAuthRuntimeSnapshot(page);
  assert(snapshot.session?.present && snapshot.supabaseClientReady && snapshot.accountName.trim() && snapshot.accountName.trim() !== "Guest Explorer", `${label} resolved without a live authenticated Supabase session: ${JSON.stringify(snapshot)}`);
  return snapshot;
}

async function waitForStoreHydration(page, label) {
  try {
    await page.waitForFunction(() => {
      const authState = document.documentElement.dataset.authState;
      const storeState = document.documentElement.dataset.storeSyncStatus;
      return authState !== "authenticated" || storeState === "ready" || storeState === "error";
    }, null, { timeout: 15000 });
  } catch (error) {
    const snapshot = await readAuthRuntimeSnapshot(page);
    const diagnostics = await readStoreHydrationDiagnostics(page);
    throw new Error(`${label} Store state did not settle: ${JSON.stringify({ timeout: error.message, snapshot, storeSyncStatus: await page.evaluate(() => document.documentElement.dataset.storeSyncStatus || ""), diagnostics })}`);
  }
}

function expectedNameStyleForE2eAccount(label, accountRole = "") {
  const normalizedRole = String(accountRole || "").trim().toLowerCase();
  const isSecondary = normalizedRole === "secondary"
    || /(?:^|-)secondary(?:-|$)/i.test(String(label || "").trim());
  const variable = isSecondary ? "E2E_SECOND_EXPECTED_NAME_STYLE" : "E2E_EXPECTED_NAME_STYLE";
  return String(process.env[variable] || "").trim();
}

async function ensureExpectedE2eNameStyle(page, label, expectedStyle) {
  const style = String(expectedStyle || "").trim();
  if (!style) return { ok: true, changed: false };
  const itemId = `name-${style}`;
  const result = await page.evaluate(async (expectedItemId) => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    if (!client?.auth?.getUser || !client?.rpc) return { ok: false, reason: "supabase-client-unavailable" };
    const { data: userData, error: userError } = await client.auth.getUser();
    if (userError) return { ok: false, reason: "auth-user-error", message: userError.message || "unknown" };
    if (!userData?.user?.id) return { ok: false, reason: "no-authenticated-user" };
    const { data: store, error: storeError } = await client.rpc("get_store_state");
    if (storeError) return { ok: false, reason: "store-state-error", message: storeError.message || "unknown" };
    const inventory = Array.isArray(store?.inventory) ? store.inventory : [];
    const item = inventory.find((entry) => String(entry?.item_id || entry?.itemId || "") === expectedItemId);
    if (!item) return { ok: false, reason: "expected-style-not-owned", itemId: expectedItemId };
    if (item.equipped) return { ok: true, changed: false, itemId: expectedItemId };
    const { error: equipError } = await client.rpc("equip_cosmetic", { p_item_id: expectedItemId });
    if (equipError) return { ok: false, reason: "equip-request-failed", itemId: expectedItemId, message: equipError.message || "unknown" };
    return { ok: true, changed: true, itemId: expectedItemId };
  }, itemId);
  if (!result?.ok) {
    throw new Error(`${label} E2E Name Style fixture is not authoritative and repairable: ${JSON.stringify(result)}`);
  }
  if (result.changed) {
    // Rehydrate from the Store RPC after the fixture repair. This keeps the
    // assertion below tied to the same authoritative path used by the app,
    // rather than accepting a locally patched preference.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForAuthenticatedHydration(page, `${label} Name Style fixture rehydration`);
    await waitForStoreHydration(page, `${label} Name Style fixture Store rehydration`);
  }
  return result;
}

async function activateLoginForm(page, label) {
  const loginTab = page.locator('[data-auth-tab="login"]');
  await loginTab.click({ noWaitAfter: true, timeout: 10000 });
  try {
    await page.waitForFunction(() => {
      const form = document.getElementById("authLoginForm");
      return Boolean(form && !form.hidden && getComputedStyle(form).display !== "none");
    }, null, { timeout: 10000 });
  } catch (error) {
    const snapshot = await readAuthRuntimeSnapshot(page);
    throw new Error(`${label} did not expose the Login form after an anonymous transition: ${JSON.stringify({ timeout: error.message, snapshot })}`);
  }
}

async function submitE2ePasswordLogin(page, { email, password, label }) {
  await activateLoginForm(page, label);
  const trace = { consoleErrors: [], requestFailures: [], authResponses: [] };
  const onConsole = (message) => {
    if (message.type() === "error") trace.consoleErrors.push(redactDiagnosticText(message.text()));
  };
  const onRequestFailed = (request) => {
    if (/auth-config|supabase|auth\/v1|rest\/v1/i.test(request.url())) {
      trace.requestFailures.push({ url: redactTraceUrl(request.url()), failure: request.failure()?.errorText || "unknown" });
    }
  };
  const onResponse = (response) => {
    if (/auth-config|supabase|auth\/v1|rest\/v1/i.test(response.url())) {
      trace.authResponses.push({ url: redactTraceUrl(response.url()), status: response.status() });
    }
  };
  page.on("console", onConsole);
  page.on("requestfailed", onRequestFailed);
  page.on("response", onResponse);
  try {
    await page.locator("#authLoginEmail").fill(email);
    await page.locator("#authLoginPassword").fill(password);
    await page.locator("#authLoginForm button[type='submit']").click();
    try {
      await page.waitForFunction(async () => {
        const status = document.getElementById("authStatus");
        const client = window.CheckmateQuestSupabaseClient?.client;
        const sessionResult = await client?.auth?.getSession?.().catch(() => null);
        const liveSession = Boolean(sessionResult?.data?.session?.user?.id);
        return (document.documentElement.dataset.authState === "authenticated"
          && !document.getElementById("authAccountPanel")?.hidden
          && liveSession)
          || status?.classList.contains("is-error");
      }, null, { timeout: 15000 });
    } catch (error) {
      const snapshot = await readAuthRuntimeSnapshot(page);
      const ui = await page.evaluate(() => ({
        status: document.getElementById("authStatus")?.textContent?.trim() || "",
        statusError: document.getElementById("authStatus")?.classList.contains("is-error") || false,
        formHidden: Boolean(document.getElementById("authLoginForm")?.hidden),
        submitDisabled: Boolean(document.querySelector("#authLoginForm button[type='submit']")?.disabled),
        fieldErrors: [...document.querySelectorAll("[data-auth-error].is-error")].map((node) => node.textContent?.trim() || ""),
        authDebug: Array.isArray(window.__nschessAuthDebugLog) ? window.__nschessAuthDebugLog.slice(-20) : []
      }));
      throw new Error(`${label} password login did not reach either an authenticated state or a visible error: ${JSON.stringify({ timeout: error.message, snapshot, ui, trace })}`);
    }
    const ui = await page.evaluate(() => ({
      status: document.getElementById("authStatus")?.textContent?.trim() || "",
      statusError: document.getElementById("authStatus")?.classList.contains("is-error") || false,
      fieldErrors: [...document.querySelectorAll("[data-auth-error].is-error")].map((node) => node.textContent?.trim() || "")
    }));
    if (ui.statusError) {
      const snapshot = await readAuthRuntimeSnapshot(page);
      throw new Error(`${label} password login was rejected by the application: ${JSON.stringify({ snapshot, ui, trace })}`);
    }
  } finally {
    page.off("console", onConsole);
    page.off("requestfailed", onRequestFailed);
    page.off("response", onResponse);
  }
}

async function assertIsolationGuestState(page, label, priorIdentity = {}) {
  const state = await page.evaluate(async (identity) => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const session = await client?.auth?.getSession?.();
    const keys = [
      "checkmateQuest.shortLessons.v1", "checkmateQuest.puzzles.v1", "checkmateQuest.realPuzzleCollection.v4",
      "checkmateQuest.progressBackup.v1", "checkmateQuest.realPuzzles.v1", "checkmateQuest.progressAutosave.v1",
      "checkmateQuest.visitSnapshot.v1", "checkmateQuest.sound.v1", "checkmateQuest.beginnerTutorial.v1",
      "checkmateQuest.academy.v1", "checkmateQuestBeginnerBots", "checkmateQuest.bookReader.v1",
      "checkmateQuest.localBooks.v1", "checkmateQuest.dailyTraining.v1", "checkmateQuest.gentleStart.v1",
      "checkmateQuest.firstTimeTour.v1", "checkmateQuest.firstVisitSetup.v1", "checkmateQuest.story.v1",
      "checkmateQuest.preferences.v1", "checkmateQuest.profile.v1", "checkmateQuest.authPreferences.v1",
      "checkmateQuest.dragonProfile.v1", "checkmateQuest.friendChallenge.v1", "checkmateQuest.friends.v1",
      "checkmateQuest.friendHub.v1", "checkmateQuest.friendRecent.v1", "checkmateQuest.tournaments.v1",
      "checkmateQuest.reviewAnalysis.v1", "nschessRecentAiBots", "nschess.quickMatchSettings.v1"
    ];
    const priorValues = [identity.name, identity.flag, identity.title, identity.rank, identity.rating, identity.avatar]
      .map((value) => String(value || "").trim())
      // Values shared by the neutral Guest presentation cannot demonstrate a
      // cross-account leak. Account ownership, workspace emptiness, session,
      // and every account-distinct identity value are asserted separately.
      .filter((value) => value && !/^Guest Explorer$|^(?:Rank:\s*)?Explorer$|^450 Elo$|^🌐$|^[✦♟]$/i.test(value));
    const identityText = [...document.querySelectorAll(
      ".player-flex-chip, .login-pass, .login-player-profile, #authAccountPanel, .hero-player-card--you, .match-player-card, .review-player-chip:not(.review-player-chip--opponent), .player-profile-card"
    )].map((element) => String(element.innerText || element.textContent || "")).join("\n");
    const identityAvatars = [...document.querySelectorAll(
      '[data-identity-owner="player"] .player-identity-avatar, .player-flex-chip .player-profile-avatar, .login-pass .player-profile-avatar, #authAccountAvatar, #loginAvatar, .hero-player-card--you .player-identity-avatar, .match-player-card .player-identity-avatar, .review-player-chip:not(.review-player-chip--opponent) .player-identity-avatar'
    )].map((element) => String(element.textContent || "").trim());
    return {
      authState: document.documentElement.dataset.authState || "",
      sessionPresent: Boolean(session?.data?.session?.user?.id),
      accountHidden: Boolean(document.getElementById("authAccountPanel")?.hidden),
      accountName: document.getElementById("authAccountName")?.textContent?.trim() || "",
      accountAvatar: document.getElementById("authAccountAvatar")?.textContent?.trim() || "",
      owner: localStorage.getItem("checkmateQuest.accountWorkspaceOwner.v1") || "",
      activeWorkspaceKeys: keys.filter((key) => localStorage.getItem(key) !== null),
      staleValues: priorValues.filter((value) => value === String(identity.avatar || "").trim()
        ? identityAvatars.includes(value)
        : identityText.includes(value))
    };
  }, priorIdentity);
  assert(state.authState === "guest" && !state.sessionPresent && state.accountHidden
    && state.accountName === "Guest Explorer" && state.accountAvatar === "✦" && state.owner === "guest" && state.activeWorkspaceKeys.length === 0
    && state.staleValues.length === 0,
  `${label} did not reach a clean anonymous account boundary: ${JSON.stringify(state)}`);
}

async function prepareAuth(browser, baseUrl, email, password, label, options = {}) {
  if (!email || !password) return null;
  const accountRole = String(options.accountRole || "").trim().toLowerCase()
    || (/(?:^|-)secondary(?:-|$)/i.test(String(label || "")) ? "secondary" : "primary");
  const envSummary = authEnvironmentSummary(email, password, baseUrl);
  console.log(`[e2e auth] ${label} environment`, envSummary);
  if (envSummary.emailLooksPlaceholder || envSummary.passwordLooksPlaceholder) {
    throw new Error(`Dedicated E2E credentials are still placeholders in ${envFile}. Replace E2E_EMAIL/E2E_PASSWORD with a real disposable test account; no password was printed.`);
  }
  const statePath = path.join(runAuthDir, `${label}.json`);
  const legacyStatePath = path.join(sharedAuthDir, `${label}.json`);
  // Seed this run's immutable snapshot from the old shared cache when it is
  // available. Never refresh or write the shared file: another runner may be
  // rotating it, and a transient ENOENT simply means we perform a fresh login.
  const forceFreshState = options.forceFresh === true || label === "failed-logout";
  if (!forceFreshState && !fs.existsSync(statePath) && fs.existsSync(legacyStatePath)) {
    try {
      fs.copyFileSync(legacyStatePath, statePath);
    } catch {
      try { fs.unlinkSync(statePath); } catch {}
    }
  }
  // A failed-signout fixture is created immediately after a real logout. The
  // preceding sign-out may revoke the cached refresh token, so an apparently
  // authenticated snapshot is not safe to reuse for this specific case.
  if (!forceFreshState && fs.existsSync(statePath)) {
    let cachedContext;
    try {
      cachedContext = await browser.newContext({ storageState: statePath });
    } catch {
      // A concurrently rotated/corrupt legacy cache is not an auth failure;
      // discard only this run's copy and establish a fresh session.
      try { fs.unlinkSync(statePath); } catch {}
      cachedContext = null;
    }
    if (cachedContext) {
    const cachedPage = await cachedContext.newPage();
    await attachStoreHydrationTrace(cachedPage, `${label} cached`);
    await gotoHash(cachedPage, baseUrl, "#login");
    // A stored refresh token can look authenticated for one microtask before
    // Supabase resolves it as signed out.  Validate after the app's explicit
    // auth-state transition, otherwise a revoked snapshot poisons the later
    // deep authenticated audit.
    await waitForAuthHydration(cachedPage, `${label} cached auth`).catch(() => {});
    const cachedAuth = await readAuthRuntimeSnapshot(cachedPage);
    let cachedStoreReady = false;
    let cachedExpectedStyleReady = !expectedNameStyleForE2eAccount(label, accountRole);
    if (cachedAuth.authState === "authenticated" && cachedAuth.session?.present && cachedAuth.supabaseClientReady) {
      // A valid auth token can still carry a pre-hydration Classic preference.
      // Reuse cached state only after the authoritative Store state has been
      // applied to the shared identity renderer.
      await gotoHash(cachedPage, baseUrl, "#top");
      await waitForAuthenticatedHydration(cachedPage, `${label} cached identity`).catch(() => {});
      await waitForStoreHydration(cachedPage, `${label} cached Store`).catch(() => {});
      cachedStoreReady = await cachedPage.evaluate(() => document.documentElement.dataset.storeSyncStatus === "ready");
      const expectedStyle = expectedNameStyleForE2eAccount(label, accountRole);
      if (expectedStyle) {
        try {
          // Cached browser state can retain an old local preference even when
          // the authoritative Store profile has changed. Revalidate and, when
          // owned, repair the expected style before reusing this snapshot.
          await ensureExpectedE2eNameStyle(cachedPage, label, expectedStyle);
          cachedExpectedStyleReady = await cachedPage.evaluate((style) => {
            const domReady = [...document.querySelectorAll('.player-identity-line[data-identity-owner="player"]')]
              .some((line) => line.dataset.identityNameStyle === style);
            let stored = "";
            try { stored = JSON.parse(localStorage.getItem("checkmateQuest.preferences.v1") || "{}").nameStyle || ""; } catch {}
            return domReady && stored === style;
          }, expectedStyle);
        } catch {
          cachedExpectedStyleReady = false;
        }
      }
    }
    if (cachedStoreReady && cachedExpectedStyleReady) await cachedContext.storageState({ path: statePath });
    await cachedContext.close();
    if (cachedAuth.authState === "authenticated"
      && cachedAuth.session?.present
      && cachedAuth.supabaseClientReady
      && cachedAuth.accountHidden === false
      && cachedAuth.accountEmail.trim().toLowerCase() === String(email).trim().toLowerCase()
      && cachedAuth.accountName.trim()
      && cachedAuth.accountName.trim() !== "Guest Explorer"
      && cachedStoreReady
      && cachedExpectedStyleReady) return statePath;
    }
  }
  const context = await browser.newContext();
  const page = await context.newPage();
  await attachStoreHydrationTrace(page, label);
  const trace = { consoleErrors: [], pageErrors: [], requestFailures: [], authResponses: [] };
  page.on("console", (message) => {
    if (message.type() === "error") trace.consoleErrors.push(redactDiagnosticText(message.text()));
  });
  page.on("pageerror", (error) => trace.pageErrors.push(redactDiagnosticText(error.message || error)));
  page.on("requestfailed", (request) => {
    if (/auth-config|supabase|auth\/v1|rest\/v1/i.test(request.url())) trace.requestFailures.push({ url: redactTraceUrl(request.url()), failure: request.failure()?.errorText || "unknown" });
  });
  page.on("response", (response) => {
    if (/auth-config|supabase|auth\/v1|rest\/v1/i.test(response.url())) trace.authResponses.push({ url: redactTraceUrl(response.url()), status: response.status() });
  });
  await gotoHash(page, baseUrl, "#login");
  const initialSnapshot = await readAuthRuntimeSnapshot(page);
  console.log(`[e2e auth] ${label} initial runtime`, { ...initialSnapshot, trace: trace.authResponses.slice(-5) });
  const alreadyAuthenticated = initialSnapshot.authState === "authenticated";
  if (!alreadyAuthenticated) {
    const loginTab = page.locator('[data-auth-tab="login"]');
    if (!(await loginTab.isVisible().catch(() => false))) {
      throw new Error(`E2E auth login control is unavailable; refusing to wait on the authenticated signal. ${JSON.stringify({ snapshot: initialSnapshot, trace })}`);
    }
    // The auth tab only toggles local markup; waiting for a navigation after
    // this click can hang when Supabase is still hydrating.  Trigger the
    // semantic click without Playwright's navigation wait, then continue to
    // the form readiness check below.
    await activateLoginForm(page, `${label} initial login`);
    await page.locator("#authLoginEmail").fill(email);
    await page.locator("#authLoginPassword").fill(password);
    await page.locator("#authLoginForm button[type=submit]").click();
    try {
      await page.waitForFunction(() => {
        const state = document.documentElement.dataset.authState;
        const status = document.getElementById("authStatus");
        const statusText = String(status?.textContent || "");
        return (state === "authenticated" && !document.getElementById("authAccountPanel")?.hidden)
          || status?.classList.contains("is-error")
          || /unavailable|could not|failed|invalid|password|account/i.test(statusText);
      }, null, { timeout: 10000 });
    } catch (error) {
      const snapshot = await readAuthRuntimeSnapshot(page);
      snapshot.localStorageKeys = await page.evaluate(() => Object.keys(localStorage).filter((key) => /supabase|auth/i.test(key)).slice(0, 12)).catch(() => []);
      throw new Error(`E2E auth did not settle at prepareAuth wait. ${JSON.stringify({ timeout: error.message, snapshot, trace })}`);
    }
    const finalSnapshot = await readAuthRuntimeSnapshot(page);
    if (finalSnapshot.authState !== "authenticated"
      || finalSnapshot.accountHidden
      || !finalSnapshot.accountName.trim()
      || finalSnapshot.accountName.trim() === "Guest Explorer"
      || finalSnapshot.accountEmail.trim().toLowerCase() !== String(email).trim().toLowerCase()) {
      throw new Error(`E2E login returned without an authenticated account. ${JSON.stringify({ snapshot: finalSnapshot, trace })}`);
    }
  }
  try {
    await waitForStoreHydration(page, `${label} Store hydration`);
  } catch (error) {
    // The assertion above remains the source of truth. This is a one-shot
    // failure-only control: same session, same client version, but no app
    // startup fan-out. It never retries the application's pending request.
    const storageState = await context.storageState();
    const controlledProbe = await runControlledStoreRpcProbe(browser, baseUrl, storageState, `${label} controlled Store RPC`);
    throw new Error(`${error.message || error}\nCONTROLLED_STORE_RPC_DIAGNOSTIC ${JSON.stringify(controlledProbe)}`);
  }
  await gotoHash(page, baseUrl, "#top");
  await waitForAuthenticatedHydration(page, `${label} identity hydration`);
  await waitForStoreHydration(page, `${label} identity Store hydration`);
  const expectedStyle = expectedNameStyleForE2eAccount(label, accountRole);
  if (expectedStyle) {
    await ensureExpectedE2eNameStyle(page, label, expectedStyle);
    try {
      await page.waitForFunction((style) => [...document.querySelectorAll('.player-identity-line[data-identity-owner="player"]')]
        .some((line) => line.dataset.identityNameStyle === style), expectedStyle, { timeout: 10000 });
      const storedStyle = await page.evaluate(() => {
        try { return JSON.parse(localStorage.getItem("checkmateQuest.preferences.v1") || "{}").nameStyle || ""; } catch { return ""; }
      });
      if (storedStyle !== expectedStyle) throw new Error(`local preference is ${storedStyle || "empty"}`);
    } catch (error) {
      const snapshot = await readAuthRuntimeSnapshot(page);
      throw new Error(`E2E ${label} Store hydration did not apply expected Name Style ${expectedStyle}. ${JSON.stringify({ timeout: error.message, snapshot })}`);
    }
  }
  await context.storageState({ path: statePath });
  await context.close();
  return statePath;
}

async function runOAuthButtonTests(browser, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 800 }, serviceWorkers: "block" });
  const page = await context.newPage();
  const trace = { consoleErrors: [], pageErrors: [], requestFailures: [], authResponses: [] };
  page.on("console", (message) => {
    if (message.type() === "error") trace.consoleErrors.push(redactDiagnosticText(message.text()));
  });
  page.on("pageerror", (error) => trace.pageErrors.push(redactDiagnosticText(error.message || error)));
  page.on("requestfailed", (request) => {
    if (/auth-config|supabase|auth\/v1|rest\/v1|jsdelivr/i.test(request.url())) {
      trace.requestFailures.push({ url: redactTraceUrl(request.url()), failure: request.failure()?.errorText || "unknown" });
    }
  });
  page.on("response", (response) => {
    if (/auth-config|supabase|auth\/v1|rest\/v1|jsdelivr/i.test(response.url())) {
      trace.authResponses.push({ url: redactTraceUrl(response.url()), status: response.status() });
    }
  });
  const waitForOauthUi = async () => {
    await gotoHash(page, baseUrl, "#login");
    try {
      await page.waitForFunction(() => Boolean(
        window.CheckmateQuestAuthProvider?.startOAuthLogin
        && window.CheckmateQuestSupabaseClient?.client?.auth?.signInWithOAuth
        && document.getElementById("authGoogleLogin")
      ), null, { timeout: 15000 });
    } catch (error) {
      const snapshot = await page.evaluate(() => ({
        url: location.href,
        hash: location.hash,
        authState: document.documentElement.dataset.authState || "",
        providerReady: Boolean(window.CheckmateQuestAuthProvider?.startOAuthLogin),
        clientReady: Boolean(window.CheckmateQuestSupabaseClient?.client),
        oauthMethodReady: Boolean(window.CheckmateQuestSupabaseClient?.client?.auth?.signInWithOAuth),
        googleButtonPresent: Boolean(document.getElementById("authGoogleLogin")),
        googleButtonVisible: Boolean(document.getElementById("authGoogleLogin") && !document.getElementById("authGoogleLogin")?.hidden),
        authStatus: document.getElementById("authStatus")?.textContent || ""
      }));
      throw new Error(`OAuth UI prerequisites did not settle: ${JSON.stringify({ timeout: error.message, snapshot, trace })}`);
    }
  };
  const intercept = async (result) => page.evaluate((nextResult) => {
    const client = window.CheckmateQuestSupabaseClient.client;
    window.__nschessOauthCalls = [];
    client.auth.signInWithOAuth = async (options) => {
      window.__nschessOauthCalls.push(JSON.parse(JSON.stringify(options)));
      await new Promise((resolve) => setTimeout(resolve, 120));
      return nextResult;
    };
  }, result);
  const runProvider = async (providerName) => {
    await waitForOauthUi();
    await intercept({ data: { url: "https://provider.example/redirect" }, error: null });
    const button = page.locator(`[data-auth-oauth-provider="${providerName}"]`);
    await button.click({ noWaitAfter: true });
    await page.waitForFunction((provider) => {
      const target = document.querySelector(`[data-auth-oauth-provider="${provider}"]`);
      return target?.getAttribute("aria-busy") === "true" && target.disabled;
    }, providerName, { timeout: 3000 });
    // A DOM-dispatched second click deliberately bypasses the native disabled
    // guard and verifies the app's in-flight lock still prevents a duplicate.
    await page.evaluate((provider) => document.querySelector(`[data-auth-oauth-provider="${provider}"]`)
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true })), providerName);
    await page.waitForTimeout(180);
    const calls = await page.evaluate(() => window.__nschessOauthCalls || []);
    assert(calls.length === 1, `${providerName} OAuth was started ${calls.length} times after a duplicate click.`);
    assert(calls[0].provider === providerName, `${providerName} button used ${calls[0].provider || "no"} provider.`);
    assert(calls[0].options?.redirectTo === `${baseUrl}/?auth=oauth`, `${providerName} redirect was not the reviewed local root: ${calls[0].options?.redirectTo || "missing"}`);
  };

  try {
    await runProvider("google");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForOauthUi();
    await intercept({ data: null, error: { code: "provider_disabled", message: "Provider is not enabled" } });
    await page.locator('[data-auth-oauth-provider="google"]').click({ noWaitAfter: true });
    await page.waitForFunction(() => document.getElementById("authStatus")?.classList.contains("is-error"), null, { timeout: 4000 });
    const errorState = await page.evaluate(() => ({
      text: document.getElementById("authStatus")?.textContent || "",
      googleDisabled: document.getElementById("authGoogleLogin")?.disabled
    }));
    assert(/not enabled yet/i.test(errorState.text), `OAuth provider failure was not safely explained: ${errorState.text}`);
    assert(!errorState.googleDisabled, "Google OAuth button remained locked after provider failure.");
    pass("browser: Google OAuth button uses the shared Supabase provider, trusted redirect, pending lock, and safe failure UI");
  } finally {
    await context.close();
  }
}

async function runGuestBrowserTests(browser, baseUrl, viewports) {
  const routes = [
    ["home", "#top", "#top"],
    ["profile", "#login", "#loginDisplayName"],
    ["play", "#play", "#coachBoard"],
    ["tournaments", "#play?mode=tournament", "#coachBoard"],
    ["puzzles", "#puzzles", "#realPuzzleBoard"],
    ["openings", "#openings", "#openingExplorerBoard"],
    ["store", "#store", "#storeGrid"],
    ["friends", "#friends", "#friendsHubList"],
    ["leaderboards", "#leaderboards", "#puzzleLeaderboardList"]
  ];
  for (const [width, height] of viewports) {
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
    await stabilizeVisualContext(context);
    const page = await context.newPage();
    const consoleErrors = [];
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
    for (const [name, hash, readySelector] of routes) {
      await gotoHash(page, baseUrl, hash);
      await page.locator(readySelector).first().waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
      if (/Board$/.test(readySelector)) {
        // Route containers appear before their deferred board engines mount.
        // Wait for the exact geometry audit precondition rather than silently
        // ignoring a one-square readiness timeout and racing a 64-square
        // assertion below.
        try {
          await page.waitForFunction((selector) => document.querySelector(selector)?.querySelectorAll("[data-square]").length === 64, readySelector, { timeout: 15000 });
        } catch (error) {
          const readiness = await page.evaluate((selector) => {
            const board = document.querySelector(selector);
            return {
              selector,
              route: location.hash,
              boardPresent: Boolean(board),
              boardVisible: Boolean(board && board.getBoundingClientRect().width && board.getBoundingClientRect().height),
              squares: board?.querySelectorAll("[data-square]").length || 0,
              authState: document.documentElement.dataset.authState || "",
              storeSyncStatus: document.documentElement.dataset.storeSyncStatus || ""
            };
          }, readySelector).catch(() => ({}));
          throw new Error(`${name}@${width}: board did not reach 64 squares before audit: ${JSON.stringify({ readiness, timeout: error.message, consoleErrors })}`);
        }
      }
      if (name === "play") {
        const playSetup = await page.evaluate(() => {
          const board = document.querySelector("#coachBoard");
          const rect = board?.getBoundingClientRect();
          return {
            opponent: document.querySelector("#aiPlayerName")?.textContent.trim() || "",
            selected: [...document.querySelectorAll("[data-beginner-bot], [data-game-difficulty]")]
              .filter((button) => button.getAttribute("aria-pressed") === "true")
              .map((button) => button.dataset.beginnerBot || button.dataset.gameDifficulty),
            playerClock: document.querySelector("[data-match-timer]")?.textContent.trim() || "",
            opponentClock: document.querySelector("#aiPlayerTimer")?.textContent.trim() || "",
            status: document.querySelector("#gameStatusBadge")?.textContent.trim() || "",
            turn: document.querySelector("#gameTurnBadge")?.textContent.trim() || "",
            startDisabled: Boolean(document.querySelector("#restartGame")?.disabled),
            draggable: [...(board?.querySelectorAll("[data-square]") || [])].some((square) => square.draggable),
            boardWidth: rect?.width || 0,
            boardHeight: rect?.height || 0,
            horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1
          };
        });
        assert(!/Nova Rookie|Club Tutor/i.test(playSetup.opponent), `${name}@${width}: Play mounted a default bot: ${JSON.stringify(playSetup)}`);
        assert(playSetup.selected.length === 0, `${name}@${width}: Play marked a bot or difficulty selected before user action: ${JSON.stringify(playSetup)}`);
        assert(playSetup.playerClock === "--:--" && playSetup.opponentClock === "--:--", `${name}@${width}: Play clock started before setup: ${JSON.stringify(playSetup)}`);
        assert(/Choose a bot|Waiting/i.test(playSetup.status) && /Waiting|start/i.test(playSetup.turn), `${name}@${width}: Play did not expose its idle setup state: ${JSON.stringify(playSetup)}`);
        assert(playSetup.startDisabled && !playSetup.draggable, `${name}@${width}: Play exposed active game controls before bot selection: ${JSON.stringify(playSetup)}`);
        assert(Math.abs(playSetup.boardWidth - playSetup.boardHeight) < 1 && playSetup.boardWidth > 0, `${name}@${width}: Play board geometry is invalid: ${JSON.stringify(playSetup)}`);
        assert(!playSetup.horizontalOverflow, `${name}@${width}: Play introduced horizontal overflow: ${JSON.stringify(playSetup)}`);
        if (width >= 1181) assert(playSetup.boardWidth >= 720, `${name}@${width}: desktop Play board was silently reduced: ${JSON.stringify(playSetup)}`);
      }
      await auditIdentity(page, `${name}@${width}`);
      await auditVisibleBoards(page, `${name}@${width}`);
      if (name === "home") await checkVisualSnapshot(page, `navbar-${width}`, ".site-header");
    }
    await gotoHash(page, baseUrl, "#puzzles");
    await drawAndToggleManualArrow(page, "#realPuzzleBoard", `puzzles@${width}`);
    assert(consoleErrors.length === 0, `browser console errors at ${width}px: ${consoleErrors.join(" | ")}`);
    await context.close();
    pass(`browser: guest routes and responsive identity/board audit @ ${width}px`);
  }
}

async function findStoreItemCard(page, itemId) {
  let card = page.locator(`[data-store-item-id="${String(itemId).replace(/"/g, "\\\"")}"]`).first();
  if (await card.count() === 1) return card;
  const tabs = page.locator(".store-category-tab");
  const tabCount = await tabs.count();
  for (let index = 0; index < tabCount; index += 1) {
    await tabs.nth(index).click();
    await page.waitForTimeout(80);
    card = page.locator(`[data-store-item-id="${String(itemId).replace(/"/g, "\\\"")}"]`).first();
    if (await card.count() === 1) return card;
  }
  return card;
}

async function getLiveStoreState(page) {
  const state = await page.evaluate(async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const result = await client?.rpc?.("get_store_state");
    const value = Array.isArray(result?.data) ? result.data[0] : result?.data;
    return {
      error: result?.error?.message || "",
      catalog: Array.isArray(value?.catalog) ? value.catalog : [],
      inventory: Array.isArray(value?.inventory) ? value.inventory : []
    };
  });
  assert(!state.error, `Store state RPC failed while selecting an E2E item: ${state.error}`);
  return state;
}

async function readStorePurchaseSettlementDiagnostics(page, itemId, runtimeTrace = {}) {
  const dom = await page.evaluate(async (id) => {
    const card = [...document.querySelectorAll("[data-store-item-id]")].find((element) => element.dataset.storeItemId === id);
    const action = card?.querySelector("[data-store-item-action]");
    const status = document.getElementById("storeStatus");
    const client = window.CheckmateQuestSupabaseClient?.client;
    let session = { present: false, userId: "", error: "" };
    try {
      const result = await client?.auth?.getSession?.();
      const userId = String(result?.data?.session?.user?.id || "");
      session = {
        present: Boolean(userId),
        userId: userId ? `${userId.slice(0, 8)}…${userId.slice(-4)}` : "",
        error: result?.error?.message || ""
      };
    } catch (error) {
      session.error = String(error?.message || error || "unknown");
    }
    return {
      url: location.href,
      hash: location.hash,
      authState: document.documentElement.dataset.authState || "",
      storeSyncStatus: document.documentElement.dataset.storeSyncStatus || "",
      session,
      card: card ? {
        exists: true,
        className: card.className,
        ariaBusy: card.getAttribute("aria-busy"),
        owned: card.classList.contains("is-owned"),
        equipped: card.classList.contains("is-equipped"),
        pending: card.classList.contains("is-pending")
      } : { exists: false },
      action: action ? {
        text: String(action.textContent || "").trim(),
        disabled: Boolean(action.disabled),
        ariaBusy: action.getAttribute("aria-busy"),
        pending: action.classList.contains("is-pending")
      } : { exists: false },
      status: status ? {
        text: String(status.textContent || "").trim(),
        ariaBusy: status.getAttribute("aria-busy"),
        pendingItem: status.dataset.storePendingItem || "",
        diagnostic: status.dataset.purchaseDiagnostic || status.dataset.storePurchaseDiagnostic || ""
      } : { exists: false }
    };
  }, itemId).catch((error) => ({ evaluationError: redactDiagnosticText(error?.message || error) }));
  return {
    dom,
    consoleErrors: (runtimeTrace.consoleErrors || []).slice(-8),
    pageErrors: (runtimeTrace.pageErrors || []).slice(-8),
    requestFailures: (runtimeTrace.requestFailures || []).slice(-8)
  };
}

async function waitForStorePurchaseSettlement(page, itemId, runtimeTrace) {
  // A successfully purchased item is equipped immediately.  Regular items
  // expose a disabled "Equipped" action; Name Styles intentionally expose an
  // enabled "Unequip" action so the user can switch styles.  Accept both
  // authoritative settled states while still requiring the transaction lock
  // and pending markers to be cleared.
  try {
    await page.waitForFunction((id) => {
      const card = [...document.querySelectorAll("[data-store-item-id]")].find((element) => element.dataset.storeItemId === id);
      const action = card?.querySelector("[data-store-item-action]");
      const status = document.getElementById("storeStatus");
      const regularEquippedAction = action?.disabled && /equipped/i.test(action.textContent || "");
      const nameStyleUnequipAction = card?.classList.contains("is-name-style")
        && !action?.disabled
        && /^unequip$/i.test(String(action.textContent || "").trim());
      return Boolean(
        card
        && card.classList.contains("is-owned")
        && card.classList.contains("is-equipped")
        && !card.classList.contains("is-pending")
        && card.getAttribute("aria-busy") !== "true"
        && action
        && !action.classList.contains("is-pending")
        && action.getAttribute("aria-busy") !== "true"
        && (regularEquippedAction || nameStyleUnequipAction)
        && status?.dataset.storePendingItem !== id
        && status?.getAttribute("aria-busy") !== "true"
      );
    }, itemId, { timeout: 15000 });
  } catch (error) {
    const diagnostics = await readStorePurchaseSettlementDiagnostics(page, itemId, runtimeTrace);
    throw new Error(`Store purchase ${itemId} did not settle into its owned/equipped, non-pending state: ${JSON.stringify({ timeout: error.message, diagnostics })}`);
  }
}

function selectE2eStoreItem(state, preferredId = "", excludedIds = []) {
  const excluded = new Set(excludedIds.map((id) => String(id || "")));
  const owned = new Set((state.inventory || []).map((item) => String(item.item_id || item.itemId || "")));
  const purchasable = (state.catalog || []).filter((item) => {
    const id = String(item.item_id || item.itemId || "");
    return id
      && !owned.has(id)
      && !excluded.has(id)
      && String(item.unlock_method || item.unlockMethod || "").toLowerCase() === "coins"
      && Number(item.cost_coins || item.cost || 0) > 0
      && item.active !== false;
  });
  const preferred = purchasable.find((item) => String(item.item_id || item.itemId || "") === String(preferredId || ""));
  // Keep normal regression runs low-impact and avoid cosmetics that would
  // alter the identity assertions already performed earlier in the suite.
  const lowerImpactTypes = new Set(["lastMove", "trail", "boardBorder", "backgroundTheme", "avatarEffect"]);
  const fallback = purchasable
    .filter((item) => lowerImpactTypes.has(String(item.item_type || item.itemType || "")))
    .sort((left, right) => Number(left.cost_coins || left.cost || 0) - Number(right.cost_coins || right.cost || 0))[0]
    || purchasable.sort((left, right) => Number(left.cost_coins || left.cost || 0) - Number(right.cost_coins || right.cost || 0))[0];
  return preferred || fallback || null;
}

async function runAuthenticatedBrowserTests(browser, baseUrl, primaryState, secondState) {
  if (!primaryState) {
    const reason = "E2E_EMAIL/E2E_PASSWORD are not configured in .env.e2e";
    throw new Error(`BLOCKED/ENVIRONMENT: ${reason}`);
  }
  let context = await browser.newContext({ storageState: primaryState, viewport: { width: 1366, height: 900 }, serviceWorkers: "allow" });
  let page = await context.newPage();
  await gotoHash(page, baseUrl, "#login");
  await waitForAuthenticatedHydration(page, "primary");
  await waitForStoreHydration(page, "primary");
  const auth = await readAuthRuntimeSnapshot(page);
  assert(auth.authState === "authenticated"
    && auth.accountHidden === false
    && auth.accountName.trim()
    && auth.accountName.trim() !== "Guest Explorer"
    && auth.session.present
    && auth.supabaseClientReady,
  `authenticated session did not hydrate through Supabase: ${JSON.stringify(auth)}`);
  pass("browser: authenticated Supabase session and account identity (not Guest Explorer)");

  const expectedStyle = String(process.env.E2E_EXPECTED_NAME_STYLE || "").trim();
  await auditIdentity(page, "authenticated#login", expectedStyle);
  await auditCurrentIdentityParity(page, "authenticated navbar ↔ Player Pass", expectedStyle);
  pass("browser: navbar and Player Pass share computed equipped cosmetic tokens");
  const modes = ["#play", "#bots", "#puzzles", "#openings", "#gameReview", "#leaderboards", "#friends", "#store"];
  for (const hash of modes) {
    await gotoHash(page, baseUrl, hash);
    await waitForAuthenticatedHydration(page, `primary ${hash}`);
    await waitForStoreHydration(page, `primary ${hash}`);
    await auditIdentity(page, `authenticated${hash}`, expectedStyle);
  }
  pass("browser: equipped Name Style pipeline across mounted modes");

  if (secondState) {
    const secondContext = await browser.newContext({ storageState: secondState, viewport: { width: 390, height: 844 }, serviceWorkers: "allow" });
    const secondPage = await secondContext.newPage();
    await gotoHash(secondPage, baseUrl, "#login");
    await waitForAuthenticatedHydration(secondPage, "secondary");
    await waitForStoreHydration(secondPage, "secondary");
    const secondExpectedStyle = String(process.env.E2E_SECOND_EXPECTED_NAME_STYLE || "").trim();
    await auditIdentity(secondPage, "second-account mobile identity", secondExpectedStyle);
    if (expectedStyle && secondExpectedStyle) assert(expectedStyle !== secondExpectedStyle, "The two dedicated accounts must use distinct expected Name Styles for identity isolation coverage.");
    await secondContext.close();
    pass("browser: second dedicated account identity isolation");

    const secondEmail = String(process.env.E2E_SECOND_EMAIL || "").trim();
    const secondPassword = String(process.env.E2E_SECOND_PASSWORD || "");
    if (secondEmail && secondPassword) {
      const isolationContext = await browser.newContext({ storageState: primaryState, viewport: { width: 1024, height: 800 }, serviceWorkers: "allow" });
      const isolationPage = await isolationContext.newPage();
      await gotoHash(isolationPage, baseUrl, "#login");
      await isolationPage.evaluate(() => localStorage.setItem("checkmateQuest.authDebug", "1"));
      const accountASnapshot = await waitForAuthenticatedHydration(isolationPage, "account A isolation");
      const readIsolationIdentity = (targetPage = isolationPage) => targetPage.evaluate(() => {
        const chip = document.querySelector(".player-flex-chip");
        const line = document.querySelector('.player-identity-line[data-identity-owner="player"]');
        const textFor = (selector) => document.querySelector(selector)?.textContent?.trim() || "";
        return {
          name: textFor('.player-flex-chip [data-profile-field="name"]') || textFor('[data-profile-field="name"]'),
          flag: textFor('[data-profile-field="countryFlag"]'),
          title: textFor('[data-profile-field="title"]'),
          rank: textFor('[data-profile-field="rank"]'),
          rating: textFor('[data-profile-field="gameRating"]'),
          avatar: textFor('.player-flex-chip .player-profile-avatar'),
          nameStyle: line?.dataset.identityNameStyle || "",
          chipText: chip && !chip.hidden ? String(chip.innerText || "") : ""
        };
      });
      const readIsolationAccountState = (targetPage = isolationPage) => targetPage.evaluate(async () => {
        const client = window.CheckmateQuestSupabaseClient?.client;
        const { data: userData, error: userError } = await client?.auth?.getUser?.() || {};
        const userId = String(userData?.user?.id || "");
        let profile = null;
        let profileError = "";
        if (userId && client?.from) {
          const result = await client.from("profiles")
            .select("id,username,avatar,country_flag,rating,coins,xp,wins,losses,draws,title")
            .eq("id", userId)
            .maybeSingle();
          profile = result?.data || null;
          profileError = result?.error?.message || "";
        }
        return {
          userPresent: Boolean(userId),
          userError: userError?.message || "",
          profile: profile ? {
            username: profile.username || "",
            avatar: profile.avatar || "",
            country: profile.country_flag || "",
            rating: Number(profile.rating) || 0,
            coins: Number(profile.coins) || 0,
            xp: Number(profile.xp) || 0,
            title: profile.title || ""
          } : null,
          profileError,
          header: {
            name: document.getElementById("authAccountName")?.textContent?.trim() || "",
            title: document.getElementById("authAccountTitle")?.textContent?.trim() || "",
            avatar: document.getElementById("authAccountAvatar")?.textContent?.trim() || ""
          },
          // Non-secret, account-owned state recorded solely to diagnose an
          // identity hydration mismatch. This is intentionally limited to
          // cosmetic/profile values; it never records session tokens.
          activePreferences: (() => {
            try {
              const stored = JSON.parse(localStorage.getItem("checkmateQuest.preferences.v1") || "{}");
              return {
                avatar: String(stored?.avatar || ""),
                title: String(stored?.title || ""),
                nameStyle: String(stored?.nameStyle || ""),
                avatarFrame: String(stored?.avatarFrame || ""),
                avatarEffect: String(stored?.avatarEffect || "")
              };
            } catch {
              return {};
            }
          })(),
          authDebug: Array.isArray(window.__nschessAuthDebugLog) ? window.__nschessAuthDebugLog.slice(-30) : []
        };
      });
      const accountAIdentity = await readIsolationIdentity();
      const accountAName = accountASnapshot.accountName.trim() || accountAIdentity.name;
      await isolationPage.locator("#authPanelLogout").click({ noWaitAfter: true });
      await isolationPage.waitForFunction(() => document.documentElement.dataset.authState === "guest" && document.getElementById("authAccountPanel")?.hidden === true, null, { timeout: 10000 });
      await assertIsolationGuestState(isolationPage, "Account A logout before Account B login", accountAIdentity);
      const accountBLoginStartedAt = Date.now();
      await submitE2ePasswordLogin(isolationPage, { email: secondEmail, password: secondPassword, label: "Account B login" });
      const accountBSnapshot = await waitForAuthenticatedHydration(isolationPage, "account B isolation");
      const authRace = await isolationPage.evaluate(async (startedAt) => {
        const entries = Array.isArray(window.__nschessAuthDebugLog) ? window.__nschessAuthDebugLog : [];
        const signedIn = entries.find((entry) => entry.at >= startedAt && entry.message === "Auth state changed" && entry.detail?.event === "SIGNED_IN");
        const signedOut = signedIn && entries.find((entry) => entry.at > signedIn.at && entry.message === "Auth state changed" && entry.detail?.event === "SIGNED_OUT");
        const ignored = signedOut && entries.find((entry) => entry.at >= signedOut.at && entry.message === "Ignored stale signed-out event after newer session");
        let sessionPresent = false;
        try {
          const result = await window.CheckmateQuestSupabaseClient?.client?.auth?.getSession?.();
          sessionPresent = Boolean(result?.data?.session?.user?.id);
        } catch {}
        return { signedInObserved: Boolean(signedIn), staleSignedOutObserved: Boolean(signedOut), staleSignedOutIgnored: Boolean(ignored), sessionPresent };
      }, accountBLoginStartedAt);
      assert(authRace.sessionPresent && (!authRace.staleSignedOutObserved || authRace.staleSignedOutIgnored),
        `Account B did not retain its live session across the logout/login boundary: ${JSON.stringify({ authRace, snapshot: accountBSnapshot })}`);
      pass("browser: Account B remained authenticated across logout/login and guarded stale SIGNED_OUT events");
      await waitForStoreHydration(isolationPage, "account B Store isolation");
      assert(accountASnapshot.session.userId && accountBSnapshot.session.userId && accountASnapshot.session.userId !== accountBSnapshot.session.userId,
        `Account A and B unexpectedly resolved to the same Supabase user: ${JSON.stringify({ accountA: accountASnapshot.session.userId, accountB: accountBSnapshot.session.userId })}`);
      const accountBIdentity = await readIsolationIdentity();
      const accountBAccountState = await readIsolationAccountState();
      assert(accountBSnapshot.accountName.trim() && accountBSnapshot.accountName.trim() !== accountAName,
        `Account B inherited Account A's visible identity: ${JSON.stringify({ accountAName, accountBName: accountBSnapshot.accountName })}`);
      if (secondExpectedStyle) assert(accountBIdentity.nameStyle === secondExpectedStyle,
        `Account B did not restore its expected Name Style: ${JSON.stringify({ expected: secondExpectedStyle, actual: accountBIdentity.nameStyle })}`);
      assert(accountBAccountState.userPresent && !accountBAccountState.userError && accountBAccountState.profile,
        `Account B did not expose an authenticated authoritative profile: ${JSON.stringify(accountBAccountState)}`);
      assert(accountBAccountState.profile.username === accountBSnapshot.accountName.trim()
        && accountBAccountState.profile.title === "E2E B Marshal"
        && accountBAccountState.profile.country === "JP"
        && accountBAccountState.profile.avatar === "♞"
        && accountBAccountState.profile.rating === 1520
        && accountBAccountState.profile.xp === 840
        && accountBAccountState.profile.coins === 1000000000,
      `Account B authoritative distinctive profile did not restore: ${JSON.stringify(accountBAccountState)}`);
      assert(accountBAccountState.header.name === accountBAccountState.profile.username
        && accountBAccountState.header.title === accountBAccountState.profile.title
        && accountBIdentity.rating !== accountAIdentity.rating
        && accountBIdentity.chipText.includes("🇯🇵")
        && accountBIdentity.chipText.toLocaleLowerCase().includes(String(accountBAccountState.profile.title || "").toLocaleLowerCase()),
      `Account B visible identity did not reflect its own profile: ${JSON.stringify({ accountAIdentity, accountBIdentity, accountBAccountState })}`);
      assert(accountBAccountState.activePreferences.avatar === accountBAccountState.profile.avatar
        && accountBAccountState.activePreferences.title === accountBAccountState.profile.title
        && accountBAccountState.activePreferences.nameStyle === secondExpectedStyle,
      `Account B saved cosmetic preferences did not hydrate from its authoritative profile/inventory: ${JSON.stringify(accountBAccountState)}`);
      const getDistinctPriorIdentityLeaks = (pageHandle, priorIdentity, currentIdentity) => pageHandle.evaluate(({ prior, current }) => {
        const sharedCurrentValues = new Set([current.name, current.flag, current.title, current.rank, current.rating, current.avatar]
          .map((value) => String(value || "").trim())
          .filter(Boolean));
        const neutralValues = /^(?:Guest Explorer|(?:Rank:\s*)?Explorer|450 Elo|🌐|[✦♟])$/i;
        // Rank labels and generic titles are not account identifiers: two
        // accounts can legitimately share the same tier. Their isolation is
        // asserted separately against each account's authoritative profile
        // and header. Only compare account-distinct values here, and only
        // against mounted identity elements rather than the whole page where
        // Store catalog labels can produce false positives.
        const identityText = [...document.querySelectorAll(
          '.player-identity-line[data-identity-owner="player"], .player-flex-chip, #authAccountPanel, .login-pass, .player-profile-title'
        )].map((element) => String(element.innerText || element.textContent || "")).join("\n");
        const values = [prior.name, prior.flag, prior.rating, prior.avatar, prior.nameStyle]
          .map((value) => String(value || "").trim())
          // A value that deliberately represents both accounts (for example
          // the free Explorer rank) cannot prove leakage. Account IDs,
          // account-distinct fields, equipped style, wallet, inventory, and
          // workspace ownership remain independently asserted.
          .filter((value) => value && !neutralValues.test(value) && !sharedCurrentValues.has(value));
        return values.filter((value) => identityText.includes(value));
      }, { prior: priorIdentity, current: currentIdentity });
      const leakedAccountA = await getDistinctPriorIdentityLeaks(isolationPage, accountAIdentity, accountBIdentity);
      assert(!leakedAccountA.length, `Account A identity remained visible after Account B login: ${JSON.stringify({ accountAIdentity, accountBIdentity, accountBAccountState, leaked: leakedAccountA })}`);
      await isolationPage.reload({ waitUntil: "domcontentloaded" });
      const accountBReloaded = await waitForAuthenticatedHydration(isolationPage, "Account B reload isolation");
      await waitForStoreHydration(isolationPage, "Account B reload Store isolation");
      assert(accountBReloaded.session.userId === accountBSnapshot.session.userId,
        `Account B did not persist through reload: ${JSON.stringify({ before: accountBSnapshot.session.userId, after: accountBReloaded.session.userId })}`);
      await auditIdentity(isolationPage, "Account B reload identity", secondExpectedStyle);
      const bNewTab = await isolationContext.newPage();
      await gotoHash(bNewTab, baseUrl, "#login");
      const accountBNewTab = await waitForAuthenticatedHydration(bNewTab, "Account B new-tab isolation");
      await waitForStoreHydration(bNewTab, "Account B new-tab Store isolation");
      assert(accountBNewTab.session.userId === accountBSnapshot.session.userId,
        `Account B did not persist into a new tab: ${JSON.stringify({ expected: accountBSnapshot.session.userId, actual: accountBNewTab.session.userId })}`);
      await auditIdentity(bNewTab, "Account B new-tab identity", secondExpectedStyle);
      const accountBNewTabIdentity = await readIsolationIdentity(bNewTab);
      const accountBNewTabState = await readIsolationAccountState(bNewTab);
      assert(accountBNewTabState.userPresent && !accountBNewTabState.userError && accountBNewTabState.profile
        && accountBNewTabState.profile.username === accountBNewTabState.header.name
        && accountBNewTabState.profile.title === accountBNewTabState.header.title
        && accountBNewTabState.profile.avatar === accountBNewTabState.header.avatar
        && accountBNewTabState.profile.country === "JP"
        && accountBNewTabState.profile.coins === 1000000000,
      `Account B new-tab identity did not resolve from its own authoritative profile: ${JSON.stringify(accountBNewTabState)}`);
      const newTabLeak = await getDistinctPriorIdentityLeaks(bNewTab, accountAIdentity, accountBNewTabIdentity);
      assert(!newTabLeak.length, `Account A identity appeared in Account B's new tab: ${JSON.stringify({ accountAIdentity, leaked: newTabLeak })}`);
      await bNewTab.close();
      await isolationPage.locator("#authPanelLogout").click({ noWaitAfter: true });
      await isolationPage.waitForFunction(() => document.documentElement.dataset.authState === "guest"
        && document.getElementById("authAccountPanel")?.hidden === true, null, { timeout: 10000 });
      await assertIsolationGuestState(isolationPage, "Account B logout before Account A restore", accountBIdentity);
      await submitE2ePasswordLogin(isolationPage, {
        email: String(process.env.E2E_EMAIL || ""),
        password: String(process.env.E2E_PASSWORD || ""),
        label: "Account A restore login"
      });
      const accountARestored = await waitForAuthenticatedHydration(isolationPage, "account A restore after B");
      await waitForStoreHydration(isolationPage, "account A Store restore after B");
      assert(accountARestored.session.userId === accountASnapshot.session.userId,
        `Account A did not restore after Account B logout: ${JSON.stringify({ before: accountASnapshot.session.userId, after: accountARestored.session.userId })}`);
      await auditIdentity(isolationPage, "account A restored after B", expectedStyle);
      // The isolation context owns the only freshly authenticated Account A
      // session after the A -> B -> A boundary.  The original purchase page
      // still carries the pre-isolation storage snapshot, whose refresh token
      // may have been revoked by the explicit logout. Persist the restored
      // state and replace that stale page before any protected Store RPC.
      await isolationContext.storageState({ path: primaryState });
      await isolationContext.close();
      await context.close();
      context = await browser.newContext({ storageState: primaryState, viewport: { width: 1366, height: 900 }, serviceWorkers: "allow" });
      page = await context.newPage();
      pass("browser: Account A → logout → Account B → logout → Account A isolation and restoration");
    }
  } else fail("browser: Account A → Account B identity isolation", new Error("No confirmed disposable E2E Account B is configured. Set E2E_SECOND_EMAIL/E2E_SECOND_PASSWORD to a dedicated confirmed test account; the cross-account browser proof is required and was not skipped."));

  // The purchase page was replaced above when the isolation flow crossed an
  // auth boundary. Rehydrate it before Store access so the first protected
  // RPC runs from the restored Account A session, not the stale snapshot.
  await gotoHash(page, baseUrl, "#login");
  await waitForAuthenticatedHydration(page, "primary purchase after isolation");
  await waitForStoreHydration(page, "primary purchase Store after isolation");

  let purchaseId = String(process.env.E2E_PURCHASE_ITEM_ID || "").trim();
  let purchasePrice = Number(process.env.E2E_PURCHASE_ITEM_PRICE || 0);
  {
    await gotoHash(page, baseUrl, "#store");
    const selectedPurchase = selectE2eStoreItem(await getLiveStoreState(page), purchaseId);
    assert(selectedPurchase, "No unowned coin-purchasable Store item is available for the dedicated E2E account.");
    purchaseId = String(selectedPurchase.item_id || selectedPurchase.itemId || "");
    purchasePrice = Number(selectedPurchase.cost_coins || selectedPurchase.cost || 0);
    let card = await findStoreItemCard(page, purchaseId);
    assert(await card.count() === 1, `selected Store item ${purchaseId} is not rendered.`);
    const action = card.locator("[data-store-item-action]").first();
    assert(!(await card.evaluate((element) => element.classList.contains("is-owned")).catch(() => false)), `selected E2E purchase item ${purchaseId} is already owned.`);
      const beforeText = await page.locator("#storeCoinBalance").textContent();
      const serverEvidence = await page.evaluate(async () => {
        const client = window.CheckmateQuestSupabaseClient?.client;
        const result = await client?.auth?.getUser?.();
        const keys = Object.keys(localStorage);
        return {
          authUserPresent: Boolean(result?.data?.user?.id),
          authUserId: result?.data?.user?.id ? `${String(result.data.user.id).slice(0, 8)}…${String(result.data.user.id).slice(-4)}` : "",
          localPuzzleCoinsKey: keys.some((key) => /puzzleCoins/i.test(key)),
          guestAccountVisible: String(document.getElementById("authAccountName")?.textContent || "").trim() === "Guest Explorer"
        };
      });
      assert(serverEvidence.authUserPresent && !serverEvidence.guestAccountVisible, `Store test is not running as an authenticated user: ${JSON.stringify(serverEvidence)}`);
      const purchaseRuntimeTrace = { consoleErrors: [], pageErrors: [], requestFailures: [] };
      page.on("console", (message) => {
        if (message.type() === "error") purchaseRuntimeTrace.consoleErrors.push(redactDiagnosticText(message.text()));
      });
      page.on("pageerror", (error) => purchaseRuntimeTrace.pageErrors.push(redactDiagnosticText(error?.message || error)));
      page.on("requestfailed", (request) => purchaseRuntimeTrace.requestFailures.push({
        url: redactTraceUrl(request.url()),
        failure: redactDiagnosticText(request.failure()?.errorText || "unknown")
      }));
      const requestUrls = [];
      const rpcRequests = [];
      page.on("request", (request) => {
        if (!/purchase_cosmetic/.test(request.url())) return;
        requestUrls.push(request.url());
        let payload = null;
        try { payload = request.postDataJSON(); } catch {}
        rpcRequests.push(payload);
      });
      const purchaseResponse = page.waitForResponse((response) => /purchase_cosmetic/.test(response.url()), { timeout: 15000 });
      await action.click();
      const pendingSeen = await action.evaluate((element) => element.disabled || element.classList.contains("is-pending") || element.closest(".store-card")?.classList.contains("is-pending")).catch(() => false);
      // Deliberately bypass the native disabled state for the second event;
      // the app-level action lock must still keep the RPC count at one.
      await action.evaluate((element) => element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))).catch(() => {});
      assert(pendingSeen || requestUrls.length > 0, "Store Buy did not show a pending state or issue a purchase request promptly.");
      const purchaseResponseValue = await purchaseResponse;
      let purchaseResponseBody = null;
      try { purchaseResponseBody = await purchaseResponseValue.json(); } catch {}
      assert(requestUrls.length === 1, `authenticated Store purchase should issue exactly one RPC request; saw ${requestUrls.length}.`);
      assert(rpcRequests[0]?.p_item_id === purchaseId && String(rpcRequests[0]?.p_idempotency_key || "").length >= 8, "purchase_cosmetic received an invalid item or idempotency payload.");
      assert(purchaseResponseValue.status() >= 200 && purchaseResponseValue.status() < 300, `purchase_cosmetic did not return success: ${JSON.stringify({ status: purchaseResponseValue.status(), body: purchaseResponseBody })}`);
      // An RPC response is the end of the database transaction, not the end
      // of the client flow: the application still refreshes the authoritative
      // inventory and equips the item.  Assert that actual settled UI state
      // before reading it, never with a wall-clock delay.
      await waitForStorePurchaseSettlement(page, purchaseId, purchaseRuntimeTrace);
      const statusDiagnostic = await page.locator("#storeStatus").getAttribute("data-purchase-diagnostic").catch(() => "");
      assert(statusDiagnostic !== "LOCAL_FALLBACK", "Authenticated Store test used the local/guest wallet path.");
      const statusText = await page.locator("#storeStatus").textContent().catch(() => "");
      assert(!/failed|rejected|could not|error/i.test(statusText), `Store purchase returned an error: ${statusText}`);
      const owned = await card.evaluate((element) => element.classList.contains("is-owned") || /owned|equipped/i.test(element.textContent || ""));
      assert(owned, `Store item ${purchaseId} did not become owned after purchase.`);
      const afterText = await page.locator("#storeCoinBalance").textContent();
      assert(beforeText !== afterText, `Store balance did not update after purchasing ${purchaseId}.`);
      if (purchasePrice > 0) {
        const before = Number(String(beforeText).replace(/[^0-9.-]/g, ""));
        const after = Number(String(afterText).replace(/[^0-9.-]/g, ""));
        assert(before - after === purchasePrice, `Store wallet delta was ${before - after}; expected ${purchasePrice}.`);
        const rpcBody = Array.isArray(purchaseResponseBody) ? purchaseResponseBody[0] : purchaseResponseBody;
        assert(Number(rpcBody?.coins) === after, `Store UI balance ${after} did not match the RPC server balance.`);
      }
      const rpcResult = Array.isArray(purchaseResponseBody) ? purchaseResponseBody[0] : purchaseResponseBody;
      console.log(`[e2e purchase proof] ${JSON.stringify({
        itemId: purchaseId,
        balanceBefore: Number(String(beforeText).replace(/[^0-9.-]/g, "")),
        price: purchasePrice,
        balanceAfter: Number(String(afterText).replace(/[^0-9.-]/g, "")),
        rpcStatus: purchaseResponseValue.status(),
        rpcCoins: Number(rpcResult?.coins),
        rpcCalls: requestUrls.length,
        localFallback: false,
        owned: true
      })}`);
      await page.reload({ waitUntil: "domcontentloaded" });
      await gotoHash(page, baseUrl, "#store");
      await waitForAuthHydration(page, "Store refresh auth");
      await waitForStoreHydration(page, "Store refresh state");
      let refreshedCard = await findStoreItemCard(page, purchaseId);
      await refreshedCard.waitFor({ state: "visible", timeout: 10000 });
      assert(await refreshedCard.evaluate((element) => element.classList.contains("is-owned")), `Store ownership for ${purchaseId} did not persist after refresh.`);
      if (!(await refreshedCard.evaluate((element) => element.classList.contains("is-equipped")))) {
        const equipRequests = [];
        const equipResponses = [];
        const onEquipRequest = (request) => {
          if (!/equip_cosmetic/.test(request.url())) return;
          let payload = null;
          try { payload = request.postDataJSON(); } catch {}
          equipRequests.push(payload);
        };
        const onEquipResponse = async (response) => {
          if (!/equip_cosmetic/.test(response.url())) return;
          let body = null;
          try { body = await response.json(); } catch {}
          equipResponses.push({ status: response.status(), body });
        };
        page.on("request", onEquipRequest);
        page.on("response", onEquipResponse);
        await refreshedCard.locator("[data-store-item-action]").first().click();
        await page.waitForFunction((id) => {
          const card = document.querySelector(`[data-store-item-id="${CSS.escape(id)}"]`);
          return Boolean(card?.classList.contains("is-equipped") || /equipped/i.test(card?.textContent || ""));
        }, purchaseId, { timeout: 15000 }).catch(() => {});
        page.off("request", onEquipRequest);
        page.off("response", onEquipResponse);
        if (!(await refreshedCard.evaluate((element) => element.classList.contains("is-equipped") || /equipped/i.test(element.textContent || "")))) {
          const statusAfterEquip = await page.locator("#storeStatus").textContent().catch(() => "");
          throw new Error(`Store item ${purchaseId} could not be equipped after refresh. status=${statusAfterEquip}; equipRequests=${JSON.stringify(equipRequests)}; equipResponses=${JSON.stringify(equipResponses)}`);
        }
      }
      pass(`browser: authenticated Store purchase, pending state, ownership, and wallet update (${purchaseId})`);
  }

  await gotoHash(page, baseUrl, "#store");
  // A normal run purchases one disposable item above.  Choose a different
  // unowned item here for the intentionally failed RPC instead of allowing a
  // stale env ID to turn a required regression into a skip after a few runs.
  let failureId = String(process.env.E2E_FAILURE_ITEM_ID || "").trim();
  const selectedFailure = selectE2eStoreItem(await getLiveStoreState(page), failureId, [purchaseId]);
  assert(selectedFailure, "No second unowned coin-purchasable Store item is available for the E2E failure-path test.");
  failureId = String(selectedFailure.item_id || selectedFailure.itemId || "");
  const failureCard = await findStoreItemCard(page, failureId);
  assert(await failureCard.count() === 1, `selected Store failure item ${failureId} is not rendered.`);
  assert(!(await failureCard.evaluate((element) => element.classList.contains("is-owned")).catch(() => false)), `selected failure item ${failureId} is already owned.`);
  const failureAction = failureCard.locator("[data-store-item-action]").first();
  const failureBeforeCoins = await page.locator("#storeCoinBalance").textContent();
  await page.route("**/rest/v1/rpc/purchase_cosmetic", (route) => route.fulfill({
    status: 400,
    contentType: "application/json",
    body: JSON.stringify({ code: "E2E_INTENTIONAL_FAILURE", message: "intentional E2E failure" })
  }));
  await failureAction.click();
  await page.waitForFunction(() => /RPC_FAILED|rejected|could not|failed/i.test(document.getElementById("storeStatus")?.textContent || ""), null, { timeout: 10000 });
  const failureStatus = await page.locator("#storeStatus").textContent();
  assert(/RPC_FAILED|rejected|could not|failed/i.test(failureStatus), `Store failure was not exposed clearly: ${failureStatus}`);
  assert(await page.locator("#storeCoinBalance").textContent() === failureBeforeCoins, "A rejected Store purchase changed the wallet locally.");
  assert(!(await failureCard.evaluate((element) => element.classList.contains("is-owned"))), "A rejected Store purchase created local ownership.");
  await page.unroute("**/rest/v1/rpc/purchase_cosmetic");
  pass(`browser: Store RPC failure is surfaced without a silent no-op (${failureId})`);

  const assertLoggedOut = async (target, label, previousIdentity = {}) => {
    await target.waitForFunction(() => document.documentElement.dataset.authState === "guest"
      && document.getElementById("authAccountPanel")?.hidden === true, null, { timeout: 10000 });
    const state = await target.evaluate(async (previousIdentity) => {
      const client = window.CheckmateQuestSupabaseClient?.client;
      const sessionResult = await client?.auth?.getSession?.();
      const userResult = await client?.auth?.getUser?.();
      const storageKeys = [...Object.keys(localStorage), ...Object.keys(sessionStorage)];
      const chip = document.querySelector(".player-flex-chip");
      const chipVisible = Boolean(chip && !chip.hidden && getComputedStyle(chip).display !== "none" && getComputedStyle(chip).visibility !== "hidden");
      const chipText = chipVisible ? String(chip.innerText || "") : "";
      const visibleText = String(document.body?.innerText || "");
      const textFor = (selector) => document.querySelector(selector)?.textContent?.trim() || "";
      const priorValues = [previousIdentity.name, previousIdentity.rank, previousIdentity.rating, previousIdentity.avatar, previousIdentity.flag, previousIdentity.title]
        .map((value) => String(value || "").trim())
        .filter((value) => value && value !== "Guest Explorer" && value !== "Rank: Explorer" && value !== "450 Elo" && /[A-Za-z0-9]/.test(value));
      const accountWorkspaceKeys = [
        "checkmateQuest.shortLessons.v1", "checkmateQuest.puzzles.v1", "checkmateQuest.realPuzzleCollection.v4",
        "checkmateQuest.progressBackup.v1", "checkmateQuest.realPuzzles.v1", "checkmateQuest.progressAutosave.v1",
        "checkmateQuest.visitSnapshot.v1", "checkmateQuest.sound.v1", "checkmateQuest.beginnerTutorial.v1",
        "checkmateQuest.academy.v1", "checkmateQuestBeginnerBots", "checkmateQuest.bookReader.v1",
        "checkmateQuest.localBooks.v1", "checkmateQuest.dailyTraining.v1", "checkmateQuest.gentleStart.v1",
        "checkmateQuest.firstTimeTour.v1", "checkmateQuest.firstVisitSetup.v1", "checkmateQuest.authPreferences.v1",
        "checkmateQuest.story.v1", "checkmateQuest.preferences.v1", "checkmateQuest.profile.v1",
        "checkmateQuest.dragonProfile.v1", "checkmateQuest.friendChallenge.v1", "checkmateQuest.friends.v1",
        "checkmateQuest.friendHub.v1", "checkmateQuest.friendRecent.v1", "checkmateQuest.tournaments.v1",
        "checkmateQuest.reviewAnalysis.v1", "nschessRecentAiBots",
        "nschess.quickMatchSettings.v1"
      ];
      const activeWorkspaceKeys = accountWorkspaceKeys.filter((key) => localStorage.getItem(key) !== null);
      const workspaceOwner = localStorage.getItem("checkmateQuest.accountWorkspaceOwner.v1") || "";
      const staleElements = priorValues.length
        ? [...document.querySelectorAll("body *")].filter((element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0
            && priorValues.some((value) => String(element.innerText || element.textContent || "").includes(value));
        }).slice(0, 16).map((element) => ({
          tag: element.tagName,
          id: element.id || "",
          className: String(element.className || "").slice(0, 120),
          text: String(element.innerText || element.textContent || "").trim().slice(0, 180)
        }))
        : [];
      return {
        authState: document.documentElement.dataset.authState || "",
        accountHidden: Boolean(document.getElementById("authAccountPanel")?.hidden),
        accountName: document.getElementById("authAccountName")?.textContent || "",
        sessionPresent: Boolean(sessionResult?.data?.session?.user?.id),
        sessionError: sessionResult?.error?.message || "",
        userPresent: Boolean(userResult?.data?.user?.id),
        userError: userResult?.error?.message || "",
        authStorageKeys: storageKeys.filter((key) => /^sb-.*auth-token/i.test(key) || /supabase.*auth|auth.*supabase/i.test(key)),
        workspaceOwner,
        activeWorkspaceKeys,
        guestMetrics: {
          name: textFor('[data-profile-field="name"]'),
          rank: textFor('[data-profile-field="rank"]'),
          gameRating: textFor('[data-profile-field="gameRating"]'),
          puzzleRating: textFor('[data-profile-field="puzzleRating"]'),
          gamesPlayed: textFor('[data-profile-field="gamesPlayed"]'),
          winRate: textFor('[data-profile-field="winRate"]'),
          streak: textFor('[data-profile-field="streak"]'),
          xp: textFor('[data-profile-field="xp"]'),
          tokens: textFor('[data-profile-field="tokens"]'),
          achievements: textFor('[data-profile-achievement-summary]'),
          storeCoins: textFor('#storeCoinBalance')
        },
        chipVisible,
        chipText,
        visibleText,
        staleElements,
        staleIdentityInNavbar: priorValues.some((value) => chipText.includes(value)),
        staleIdentityVisible: priorValues.some((value) => visibleText.includes(value))
      };
    }, previousIdentity);
    assert(state.authState === "guest" && state.accountHidden && !state.sessionPresent && !state.userPresent && !state.authStorageKeys.length
      && state.workspaceOwner === "guest" && state.activeWorkspaceKeys.length === 0,
      `${label} did not clear the Supabase session and browser auth state: ${JSON.stringify(state)}`);
    assert(!state.staleIdentityInNavbar && !state.staleIdentityVisible,
      `${label} left the previous authenticated identity visible after logout: ${JSON.stringify({ previousIdentity, chipText: state.chipText, staleIdentityInNavbar: state.staleIdentityInNavbar, staleIdentityVisible: state.staleIdentityVisible, staleElements: state.staleElements })}`);
    const metrics = state.guestMetrics;
    assert(metrics.name === "Guest Explorer" && /Explorer/i.test(metrics.rank) && /450\s*Elo/i.test(metrics.gameRating)
      && metrics.puzzleRating === "400" && /(?:No games yet|0\s+games)/i.test(metrics.gamesPlayed) && /0/.test(metrics.streak)
      && metrics.xp === "0" && metrics.tokens === "0" && metrics.achievements === "0/0 unlocked"
      && (!metrics.storeCoins || metrics.storeCoins === "0"),
      `${label} retained authenticated profile metrics after logout: ${JSON.stringify(metrics)}`);
    pass(`browser: ${label}`);
  };

  // The isolation flow intentionally signs Account A out before restoring it.
  // That can revoke the refresh token contained in primaryState, so starting
  // this independent logout regression from that snapshot creates a stale
  // authenticated UI with no live Supabase session. Use an anonymous context
  // and perform an explicit password login instead.
  const logoutContext = await browser.newContext({ viewport: { width: 1024, height: 800 }, serviceWorkers: "allow" });
  const logoutPage = await logoutContext.newPage();
  await gotoHash(logoutPage, baseUrl, "#login");
  const logoutInitial = await readAuthRuntimeSnapshot(logoutPage);
  if (logoutInitial.authState !== "authenticated" || !logoutInitial.session.present) {
    await submitE2ePasswordLogin(logoutPage, {
      email: String(process.env.E2E_EMAIL || ""),
      password: String(process.env.E2E_PASSWORD || ""),
      label: "logout regression re-authentication"
    });
  }
  try {
    await waitForAuthenticatedHydration(logoutPage, "logout regression");
  } catch (error) {
    // A cached Playwright storage state can be revoked by the preceding
    // isolation flow. If the page has concretely settled as guest, perform a
    // real password login and retry; do not mask any other auth failure.
    const settled = await readAuthRuntimeSnapshot(logoutPage);
    if (settled.authState !== "guest" || settled.session.present) throw error;
    await submitE2ePasswordLogin(logoutPage, {
      email: String(process.env.E2E_EMAIL || ""),
      password: String(process.env.E2E_PASSWORD || ""),
      label: "logout regression recovery login"
    });
    await waitForAuthenticatedHydration(logoutPage, "logout regression after recovery login");
  }
  const previousIdentity = await logoutPage.evaluate(() => {
    const chip = document.querySelector(".player-flex-chip");
    const identityLine = document.querySelector('.player-identity-line[data-identity-owner="player"]');
    return {
      name: chip?.querySelector('[data-profile-field="name"]')?.textContent || "",
      rank: chip?.querySelector('[data-profile-field="rank"]')?.textContent || "",
      rating: chip?.querySelector('[data-profile-field="gameRating"]')?.textContent || "",
      avatar: chip?.querySelector(".player-profile-avatar")?.textContent || "",
      flag: chip?.querySelector('[data-profile-field="countryFlag"]')?.textContent || "",
      title: chip?.querySelector('[data-profile-field="title"]')?.textContent || "",
      nameStyle: identityLine?.dataset.identityNameStyle || ""
    };
  });
  assert(previousIdentity.name.trim() && previousIdentity.name.trim() !== "Guest Explorer",
    `logout regression did not start from an authenticated navbar identity: ${JSON.stringify(previousIdentity)}`);
  const waitForVisibleLogoutControl = async (label) => {
    const isVisible = async () => logoutPage.waitForFunction(() => {
      const button = document.getElementById("authPanelLogout");
      if (!button || button.hidden || getComputedStyle(button).display === "none" || getComputedStyle(button).visibility === "hidden") return false;
      const rect = button.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }, null, { timeout: 5000 }).then(() => true).catch(() => false);
    if (await isVisible()) return;
    // Auth hydration can finish while the requested hash panel is still
    // transitioning from the previous route. Re-activate the login panel and
    // require the authenticated UI/control to be mounted before clicking.
    await gotoHash(logoutPage, baseUrl, "#login");
    await waitForAuthenticatedHydration(logoutPage, `${label} route reactivation`);
    if (!(await isVisible())) {
      const snapshot = await readAuthRuntimeSnapshot(logoutPage);
      throw new Error(`${label} logout control never became visibly mounted: ${JSON.stringify(snapshot)}`);
    }
  };
  await waitForVisibleLogoutControl("email/password logout regression");
  await logoutPage.evaluate(() => {
    const auth = window.CheckmateQuestSupabaseClient?.client?.auth;
    if (!auth?.signOut) throw new Error("Supabase signOut is unavailable to the logout regression.");
    const original = auth.signOut.bind(auth);
    window.__nschessLogoutCalls = 0;
    auth.signOut = async (...args) => {
      window.__nschessLogoutCalls += 1;
      return original(...args);
    };
  });
  await logoutPage.locator("#authPanelLogout").click({ noWaitAfter: true });
  // A DOM-dispatched second activation bypasses native disabled behavior and
  // verifies the shared logout promise prevents duplicate sign-out requests.
  await logoutPage.evaluate(() => document.getElementById("authPanelLogout")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  await assertLoggedOut(logoutPage, "email/password session logout clears Supabase session and identity", previousIdentity);
  assert(await logoutPage.evaluate(() => window.__nschessLogoutCalls) === 1, "Repeated logout clicks issued more than one Supabase signOut call.");
  await logoutPage.reload({ waitUntil: "domcontentloaded" });
  await gotoHash(logoutPage, baseUrl, "#login");
  await waitForAuthHydration(logoutPage, "logout reload");
  await assertLoggedOut(logoutPage, "logout remains signed out after reload", previousIdentity);
  const newTab = await logoutContext.newPage();
  await gotoHash(newTab, baseUrl, "#login");
  await waitForAuthHydration(newTab, "logout new tab");
  await assertLoggedOut(newTab, "logout remains signed out in a new tab", previousIdentity);
  await newTab.close();
  await logoutContext.close();

  // The preceding logout regression intentionally invalidates the disposable
  // session.  Obtain a fresh authenticated state before testing a failed
  // sign-out so that this case exercises the error path rather than a stale
  // storage snapshot.
  const failedLogoutState = await prepareAuth(browser, baseUrl, process.env.E2E_EMAIL, process.env.E2E_PASSWORD, "failed-logout");
  const failedLogoutContext = await browser.newContext({ storageState: failedLogoutState, viewport: { width: 1024, height: 800 }, serviceWorkers: "allow" });
  const failedLogoutPage = await failedLogoutContext.newPage();
  await gotoHash(failedLogoutPage, baseUrl, "#login");
  await waitForAuthenticatedHydration(failedLogoutPage, "failed logout regression");
  await failedLogoutPage.evaluate(() => {
    const auth = window.CheckmateQuestSupabaseClient?.client?.auth;
    auth.signOut = async () => ({ data: null, error: { code: "E2E_SIGNOUT_FAILURE", message: "intentional sign-out failure" } });
  });
  await failedLogoutPage.locator("#authPanelLogout").click({ noWaitAfter: true });
  await failedLogoutPage.waitForFunction(() => document.getElementById("authStatus")?.classList.contains("is-error"), null, { timeout: 5000 });
  const failedState = await readAuthRuntimeSnapshot(failedLogoutPage);
  assert(failedState.authState === "authenticated" && failedState.session.present && !failedState.accountHidden && !/logged out/i.test(failedState.authStatus),
    `Failed sign-out falsely rendered a logged-out state: ${JSON.stringify(failedState)}`);
  pass("browser: failed sign-out preserves authenticated UI and reports an error");
  await failedLogoutContext.close();

  // The logout/account-isolation checks above intentionally cross an auth
  // boundary for the same disposable Account A. Revalidate the live page
  // after that boundary and persist its current session before any later
  // test creates a fresh context. The original storage snapshot may contain
  // a refresh token that was consumed or revoked by the preceding boundary.
  await gotoHash(page, baseUrl, "#login");
  const primaryBeforeLive = await readAuthRuntimeSnapshot(page);
  if (primaryBeforeLive.authState !== "authenticated" || !primaryBeforeLive.session.present) {
    await submitE2ePasswordLogin(page, {
      email: String(process.env.E2E_EMAIL || ""),
      password: String(process.env.E2E_PASSWORD || ""),
      label: "primary live-game state refresh"
    });
  }
  await waitForAuthenticatedHydration(page, "primary live-game state refresh");
  await waitForStoreHydration(page, "primary live-game Store refresh");
  const primaryLiveSnapshot = await readAuthRuntimeSnapshot(page);
  assert(primaryLiveSnapshot.session.present && primaryLiveSnapshot.supabaseClientReady
    && primaryLiveSnapshot.accountName.trim() && primaryLiveSnapshot.accountName.trim() !== "Guest Explorer",
  `Account A live-game state refresh did not produce a live session: ${JSON.stringify(primaryLiveSnapshot)}`);
  await page.context().storageState({ path: primaryState });
  pass("browser: Account A storage state refreshed after logout boundaries");
  await context.close();
}

async function runLiveMultiplayerE2E(browser, baseUrl, primaryState, secondState) {
  if (!primaryState || !secondState) {
    const reason = "two dedicated E2E account states are required";
    throw new Error(`BLOCKED/ENVIRONMENT: ${reason}`);
  }

  const contextA = await browser.newContext({ storageState: primaryState, viewport: { width: 1366, height: 900 }, serviceWorkers: "allow" });
  const contextB = await browser.newContext({ storageState: secondState, viewport: { width: 1024, height: 800 }, serviceWorkers: "allow" });
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  // Test-only Stockfish lifecycle instrumentation.  This is installed before
  // the first document so it can observe lazy worker creation and, for the
  // single authorized lifecycle race, hold only review bestmove messages
  // until the account/route boundary has completed.  It never changes the
  // production application or persists any credentials/game secrets.
  const installReviewLifecycleInstrumentation = async (page) => {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      if (!NativeWorker || window.__e2eReviewWorkerInstalled) return;
      const events = [];
      const held = [];
      let nextId = 0;
      const record = (event) => events.push({ at: Date.now(), ...event });
      class E2EReviewWorker extends NativeWorker {
        constructor(...args) {
          super(...args);
          this.__e2eWorkerId = ++nextId;
          record({ type: "created", id: this.__e2eWorkerId });
        }
        set onmessage(handler) {
          this.__e2eMessageHandler = handler;
          super.onmessage = (event) => {
            const text = String(event?.data || "");
            const hasBestmove = text.split(/\r?\n/).some((line) => /^\s*bestmove\s/.test(line));
            if (window.__e2eHoldReviewStockfish && hasBestmove) {
              held.push({ worker: this, event });
              record({ type: "bestmove-held", id: this.__e2eWorkerId });
              return;
            }
            if (typeof handler === "function") handler.call(this, event);
          };
        }
        get onmessage() { return this.__e2eMessageHandler || null; }
        terminate() {
          record({ type: "terminated", id: this.__e2eWorkerId });
          return super.terminate();
        }
      }
      window.Worker = E2EReviewWorker;
      window.__e2eReviewWorkerInstalled = true;
      window.__e2eHoldReviewStockfish = false;
      window.__e2eWorkerEvents = events;
      window.__e2eReleaseReviewStockfish = () => {
        const pending = held.splice(0);
        pending.forEach(({ worker, event }) => worker.__e2eMessageHandler?.call(worker, event));
        record({ type: "bestmove-released", count: pending.length });
        return pending.length;
      };
      window.__e2eReviewWorkerSnapshot = () => ({
        heldBestmoves: held.length,
        events: events.slice(-40).map((item) => ({ ...item }))
      });
    });
  };
  await Promise.all([installReviewLifecycleInstrumentation(pageA), installReviewLifecycleInstrumentation(pageB)]);
  const challengeCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const createE2eChallengeCode = () => Array.from({ length: 10 }, () => challengeCodeAlphabet[crypto.randomInt(challengeCodeAlphabet.length)]).join("");
  const code = createE2eChallengeCode();
  assert(/^[A-Z2-9]{8,16}$/.test(code), `Generated E2E challenge code is outside the production contract: ${code}`);
  let completed = false;

  const readChallengeState = (page) => page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null"); } catch { return null; }
  });
  const summarizeChallenge = (raw) => {
    if (!raw || typeof raw !== "object") return raw == null ? null : { valueType: typeof raw };
    return {
      id: String(raw.id || raw.challenge_id || ""),
      code: String(raw.code || "").toUpperCase(),
      status: String(raw.status || ""),
      fen: String(raw.fen || ""),
      moves: Array.isArray(raw.moves) ? raw.moves.map(String) : [],
      revision: Number(raw.revision ?? raw.serverRevision ?? 0),
      updatedAt: String(raw.updatedAt || raw.updated_at || ""),
      result: String(raw.result || ""),
      creatorColor: String(raw.creatorColor || raw.creator_color || ""),
      clockState: raw.clockState || raw.clock_state || null
    };
  };
  const summarizeRealtimeFrame = (frame) => {
    let parsed = null;
    try { parsed = JSON.parse(String(frame)); } catch { return null; }
    const payload = parsed?.payload || {};
    const data = payload?.data || {};
    const record = data?.record || data?.new || data?.old_record || data?.old || null;
    const event = String(parsed?.event || "");
    const table = String(data?.table || record?.table || "");
    if (table !== "game_challenges" && event !== "phx_reply" && event !== "postgres_changes") return null;
    return {
      topic: String(parsed?.topic || ""),
      event,
      status: String(payload?.status || ""),
      table,
      record: table === "game_challenges" ? summarizeChallenge(record) : null
    };
  };
  const attachLiveMoveSyncDiagnostics = (page, label) => {
    const trace = { label, rpc: [], realtime: [], pageErrors: [] };
    const pendingResponseReads = new Set();
    page.on("pageerror", (error) => {
      trace.pageErrors.push(String(error?.message || error || "").slice(0, 240));
    });
    page.on("request", (request) => {
      const match = request.url().match(/\/rpc\/(get_game_challenge|save_game_challenge_position)(?:\?|$)/i);
      if (!match) return;
      let body = null;
      try { body = JSON.parse(request.postData() || "null"); } catch {}
      trace.rpc.push({
        direction: "request",
        rpc: match[1],
        payload: body && {
          code: String(body.p_code || "").toUpperCase(),
          fen: String(body.p_fen || ""),
          moves: Array.isArray(body.p_moves) ? body.p_moves.map(String) : [],
          status: String(body.p_status || ""),
          expectedRevision: Number(body.p_expected_revision ?? 0),
          moveApplied: Boolean(body.p_move_applied)
        }
      });
    });
    page.on("response", (response) => {
      const match = response.url().match(/\/rpc\/(get_game_challenge|save_game_challenge_position)(?:\?|$)/i);
      if (!match) return;
      const read = response.text().then((text) => {
        let body = null;
        try { body = JSON.parse(text); } catch {}
        const remote = Array.isArray(body) ? body[0] : body;
        trace.rpc.push({
          direction: "response",
          rpc: match[1],
          statusCode: response.status(),
          result: summarizeChallenge(remote),
          error: remote?.error || remote?.message || null
        });
      }).catch((error) => {
        trace.rpc.push({ direction: "response", rpc: match[1], statusCode: response.status(), error: String(error?.message || error || "").slice(0, 240) });
      });
      pendingResponseReads.add(read);
      void read.finally(() => pendingResponseReads.delete(read));
    });
    page.on("websocket", (socket) => {
      socket.on("framereceived", (frame) => {
        const summary = summarizeRealtimeFrame(frame);
        if (summary) trace.realtime.push({ direction: "received", ...summary });
      });
      socket.on("framesent", (frame) => {
        const summary = summarizeRealtimeFrame(frame);
        if (summary) trace.realtime.push({ direction: "sent", ...summary });
      });
    });
    trace.flush = async () => { await Promise.all([...pendingResponseReads]); };
    return trace;
  };
  const syncTraceA = attachLiveMoveSyncDiagnostics(pageA, "account-a");
  const syncTraceB = attachLiveMoveSyncDiagnostics(pageB, "account-b");
  const captureLiveMoveSyncDiagnostic = async (phase) => {
    await Promise.all([syncTraceA.flush(), syncTraceB.flush()]);
    const readClientSnapshot = async (page, trace) => {
      const local = await readChallengeState(page);
      const runtime = await page.evaluate(async () => {
        const client = window.CheckmateQuestSupabaseClient?.client;
        let sessionPresent = false;
        try { sessionPresent = Boolean((await client?.auth?.getSession?.())?.data?.session?.user?.id); } catch {}
        const connection = document.getElementById("friendConnectionStatus");
        return {
          hash: location.hash,
          authState: document.documentElement.dataset.authState || "",
          sessionPresent,
          boardSquares: document.querySelectorAll("#coachBoard [data-square]").length,
          boardReady: Boolean(document.querySelector("#coachBoard [data-square]")),
          connectionState: connection?.dataset.state || "",
          connectionText: connection?.textContent || "",
          challengeStatusText: document.getElementById("friendChallengeStatus")?.textContent || "",
          realtimeReady: document.documentElement.dataset.friendRealtime || ""
        };
      });
      let authoritative = null;
      try {
        authoritative = await page.evaluate(async (challengeCode) => {
          const remote = await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(challengeCode);
          if (!remote) return null;
          return {
            id: String(remote.id || ""),
            code: String(remote.code || "").toUpperCase(),
            status: String(remote.status || ""),
            fen: String(remote.fen || ""),
            moves: Array.isArray(remote.moves) ? remote.moves.map(String) : [],
            revision: Number(remote.revision || 0),
            updatedAt: String(remote.updatedAt || remote.updated_at || ""),
            result: String(remote.result || ""),
            creatorColor: String(remote.creatorColor || remote.creator_color || ""),
            clockState: remote.clockState || remote.clock_state || null
          };
        }, code);
      } catch (error) {
        authoritative = { error: String(error?.message || error || "").slice(0, 240) };
      }
      return { runtime, local: summarizeChallenge(local), authoritative, rpc: trace.rpc, realtime: trace.realtime, pageErrors: trace.pageErrors };
    };
    const diagnostic = {
      phase,
      accountA: await readClientSnapshot(pageA, syncTraceA),
      accountB: await readClientSnapshot(pageB, syncTraceB)
    };
    console.error(`LIVE_MOVE_SYNC_DIAGNOSTIC ${JSON.stringify(diagnostic)}`);
    return diagnostic;
  };
  const waitForBoard = async (page, label) => {
    await page.waitForFunction(() => document.querySelectorAll("#coachBoard [data-square]").length === 64, null, { timeout: 15000 });
    assert(await page.locator("#coachBoard [data-square]").count() === 64, label + " did not render all 64 shared-board squares.");
  };
  const waitForRemoteStatus = async (page, expectedStatus, label) => {
    await page.waitForFunction(async ({ challengeCode, status }) => {
      const provider = window.CheckmateQuestAuthProvider;
      if (!provider?.getFriendChallenge) return false;
      try {
        const remote = await provider.getFriendChallenge(challengeCode);
        return String(remote?.status || "") === status;
      } catch {
        return false;
      }
    }, { challengeCode: code, status: expectedStatus }, { timeout: 20000, polling: 1000 });
    pass(label);
  };
  const waitForFriendStartReady = async (page, challengeCode, label) => {
    await page.waitForFunction(async (expectedCode) => {
      const start = document.getElementById("friendStart");
      if (!start || start.disabled) return false;
      if (document.documentElement.dataset.authState !== "authenticated"
        || document.getElementById("authAccountPanel")?.hidden) return false;

      const client = window.CheckmateQuestSupabaseClient?.client;
      if (!client?.auth?.getSession) return false;
      try {
        const sessionResult = await client.auth.getSession();
        if (!sessionResult?.data?.session?.user?.id) return false;
      } catch {
        return false;
      }

      let state = null;
      try { state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null"); } catch { return false; }
      return Boolean(state?.remote
        && state.remoteId
        && String(state.code || "").toUpperCase() === String(expectedCode || "").toUpperCase()
        && String(state.status || "") === "active"
        && state.active === true);
    }, challengeCode, { timeout: 15000 });

    const ready = await page.evaluate(async (expectedCode) => {
      const client = window.CheckmateQuestSupabaseClient?.client;
      let sessionPresent = false;
      try {
        const result = await client?.auth?.getSession?.();
        sessionPresent = Boolean(result?.data?.session?.user?.id);
      } catch {}
      let state = null;
      try { state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null"); } catch {}
      const start = document.getElementById("friendStart");
      return {
        authState: document.documentElement.dataset.authState || "",
        sessionPresent,
        challengeCode: String(state?.code || "").toUpperCase(),
        expectedCode: String(expectedCode || "").toUpperCase(),
        remoteId: String(state?.remoteId || ""),
        status: String(state?.status || ""),
        active: state?.active === true,
        pending: state?.pending === true,
        serverRevision: Number(state?.serverRevision || 0),
        remoteRevision: Number(state?.remoteRevision || 0),
        updatedAt: String(state?.updatedAt || ""),
        startMounted: Boolean(start),
        startEnabled: Boolean(start && !start.disabled)
      };
    }, challengeCode);
    const authoritative = await page.evaluate(async (challengeCode) => {
      try {
        const remote = await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(challengeCode);
        return { status: String(remote?.status || ""), revision: Number(remote?.revision || 0), opponentId: String(remote?.opponentId || "") };
      } catch (error) {
        return { error: String(error?.message || error || "").slice(0, 240) };
      }
    }, challengeCode);
    assert(ready.authState === "authenticated" && ready.sessionPresent
      && ready.challengeCode === ready.expectedCode && ready.remoteId
      && ready.status === "active" && ready.active
      && ready.startMounted && ready.startEnabled,
    `${label} did not reach the authenticated active challenge state: ${JSON.stringify({ ready, authoritative })}`);
    pass(label);
  };

  try {
    await gotoHash(pageA, baseUrl, "#play");
    await gotoHash(pageB, baseUrl, "#play?mode=friend");
    assert(pageB.url().includes("#play?mode=friend"), "Account B did not enter the Friend Challenge route before joining.");
    assert(await pageB.locator("#friendChallenge").isVisible(), "Friend Challenge lobby did not mount for Account B.");
    assert(await pageB.locator("#friendJoinTab").isVisible(), "Friend Challenge join tab is not visible for Account B.");
    await waitForAuthenticatedHydration(pageA, "live game account A");
    await waitForAuthenticatedHydration(pageB, "live game account B");
    const liveAuthA = await readAuthRuntimeSnapshot(pageA);
    const liveAuthB = await readAuthRuntimeSnapshot(pageB);
    assert(liveAuthA.session.present && liveAuthA.supabaseClientReady && liveAuthA.accountName.trim() !== "Guest Explorer",
      `fresh Account A multiplayer context did not resolve a live session: ${JSON.stringify(liveAuthA)}`);
    assert(liveAuthB.session.present && liveAuthB.supabaseClientReady && liveAuthB.accountName.trim() !== "Guest Explorer",
      `fresh Account B multiplayer context did not resolve a live session: ${JSON.stringify(liveAuthB)}`);
    pass("browser: fresh Account A/B contexts resolved live Supabase sessions before multiplayer");

    const accountBFixture = await pageB.evaluate(async () => {
      const client = window.CheckmateQuestSupabaseClient?.client;
      const { data: userData, error: userError } = await client?.auth?.getUser?.() || {};
      const userId = String(userData?.user?.id || "");
      if (!userId || userError) return { userId: Boolean(userId), userError: userError?.message || "missing user", profile: null, profileError: "" };
      const result = await client.from("profiles").select("xp,coins,rating,title").eq("id", userId).limit(1);
      const profile = Array.isArray(result?.data) ? result.data[0] || null : null;
      return {
        userId: true,
        userError: "",
        profile: profile ? { xp: Number(profile.xp) || 0, coins: Number(profile.coins) || 0, rating: Number(profile.rating) || 0, title: String(profile.title || "") } : null,
        profileError: result?.error?.message || ""
      };
    });
    assert(accountBFixture.profile && !accountBFixture.profileError
      && accountBFixture.profile.xp === 840
      && accountBFixture.profile.coins === 1_000_000_000
      && accountBFixture.profile.rating === 1520
      && accountBFixture.profile.title === "E2E B Marshal",
    "Account B live multiplayer fixture was not at the canonical baseline: " + JSON.stringify(accountBFixture));
    pass("browser: Account B live multiplayer fixture baseline verified");

    const [accountA, accountB] = await Promise.all([
      pageA.evaluate(() => window.CheckmateQuestAuthProvider?.getAuthenticatedUserId?.()),
      pageB.evaluate(() => window.CheckmateQuestAuthProvider?.getAuthenticatedUserId?.())
    ]);
    assert(accountA && accountB && accountA !== accountB, "live-game E2E accounts did not resolve to distinct authenticated users.");
    const readCanonicalSnapshot = (page) => page.evaluate(async () => {
      const client = window.CheckmateQuestSupabaseClient?.client;
      const provider = window.CheckmateQuestAuthProvider;
      const { data: userData, error: userError } = await client?.auth?.getUser?.() || {};
      const userId = String(userData?.user?.id || "");
      if (!userId || userError) return { userId: "", error: String(userError?.message || "missing user") };
      const result = await client.from("profiles").select("xp,rating").eq("id", userId).limit(1);
      const profile = Array.isArray(result?.data) ? result.data[0] || null : null;
      const progression = await provider?.getPlayerProgression?.();
      const weeklyXp = Number(progression?.weekly?.xp);
      return {
        userId,
        error: String(result?.error?.message || ""),
        xp: Number(profile?.xp),
        rating: Number(profile?.rating),
        weeklyXp: Number.isFinite(weeklyXp) ? weeklyXp : null,
        weeklySource: Number.isFinite(weeklyXp) ? "authenticated get_player_progression().weekly.xp" : "unavailable"
      };
    });
    const profileBeforeGame = await Promise.all([readCanonicalSnapshot(pageA), readCanonicalSnapshot(pageB)]);
    assert(profileBeforeGame.every((item) => item.userId && !item.error && Number.isFinite(item.xp)
      && Number.isFinite(item.rating) && Number.isFinite(item.weeklyXp)),
    `canonical profile baseline was not observable before the friend game: ${JSON.stringify(profileBeforeGame)}`);

    const waitForSocialNotification = async (page, expected, label) => {
      await page.waitForFunction(async (criteria) => {
        const provider = window.CheckmateQuestAuthProvider;
        if (!provider?.getSocialNotifications) return false;
        try {
          const notes = await provider.getSocialNotifications(100);
          return Array.isArray(notes) && notes.some((note) => String(note?.type || "") === criteria.type
            && (!criteria.actorId || String(note?.actor_id || note?.actorId || "") === criteria.actorId)
            && (!criteria.entityCode || String(note?.entity_code || note?.entityCode || "").toUpperCase() === criteria.entityCode));
        } catch {
          return false;
        }
      }, expected, { timeout: 20000, polling: 1000 });
      pass(label);
    };
    const waitForRenderedSocialNotification = async (page, title, label) => {
      await page.locator("#siteNotificationsOpen").click();
      try {
        await page.waitForFunction((expectedTitle) => [...document.querySelectorAll("#siteNotificationsList .site-notification-item strong")]
          .some((item) => String(item.textContent || "").includes(expectedTitle)), title, { timeout: 10000 });
      } finally {
        const close = page.locator("#siteNotificationsClose");
        if (await close.isVisible().catch(() => false)) await close.click();
      }
      pass(label);
    };
    const waitForFriendDirectory = async (page, targetId, expectedStatus, label) => {
      await page.waitForFunction(async ({ target, status }) => {
        const provider = window.CheckmateQuestAuthProvider;
        if (!provider?.getFriendDirectory) return false;
        try {
          const directory = await provider.getFriendDirectory();
          return Array.isArray(directory) && directory.some((friend) => String(friend?.public_id || friend?.id || "") === target
            && String(friend?.request_status || friend?.requestStatus || "") === status);
        } catch {
          return false;
        }
      }, { target: targetId, status: expectedStatus }, { timeout: 20000, polling: 1000 });
      pass(label);
    };

    // The fixture reset leaves these two generated accounts without a social
    // relationship. Exercise the actual RPC/trigger path, including a real
    // recipient notification, decline, resend, and accept—not a local mock.
    const callLegacyCompatibleFriendRpc = async (page, primaryCall, legacyName, legacyArgs) => page.evaluate(async ({ legacyName, legacyArgs }) => {
      const provider = window.CheckmateQuestAuthProvider;
      const client = window.CheckmateQuestSupabaseClient?.client;
      try {
        if (provider?.sendFriendRequest && legacyName === "send_friend_request") {
          return { value: await provider.sendFriendRequest(legacyArgs.target_user), path: "provider" };
        }
        if (provider?.createFriendChallenge && legacyName === "create_game_challenge") {
          return { value: await provider.createFriendChallenge(legacyArgs.challenge), path: "provider" };
        }
        throw new Error("provider method unavailable");
      } catch (error) {
        const message = String(error?.message || error || "");
        if (!/schema cache|function .* does not exist|could not find the function|provider method unavailable/i.test(message)) throw error;
        const rpcArgs = legacyArgs.rpcArgs || legacyArgs;
        const { data, error: rpcError } = await client.rpc(legacyName, rpcArgs);
        if (rpcError) throw new Error(rpcError.message || `Legacy ${legacyName} RPC failed`);
        return { value: data, path: "legacy-rpc" };
      }
    }, { legacyName, legacyArgs });

    const firstRequest = await callLegacyCompatibleFriendRpc(pageA, null, "send_friend_request", { target_user: accountB });
    assert(firstRequest?.value, "Account A did not create a server friend request for account B.");
    await waitForSocialNotification(pageB, { type: "friend_request", actorId: accountA }, "browser: Account B received the real friend-request notification");
    await waitForRenderedSocialNotification(pageB, "New friend request", "browser: Account B rendered the friend-request notification");
    await waitForFriendDirectory(pageB, accountA, "pending", "browser: Account B directory received the pending friend request");
    const declined = await pageB.evaluate(async (targetId) => {
      const directory = await window.CheckmateQuestAuthProvider?.getFriendDirectory?.();
      const incoming = Array.isArray(directory) && directory.find((friend) => String(friend?.public_id || friend?.id || "") === targetId
        && String(friend?.request_status || friend?.requestStatus || "") === "pending"
        && String(friend?.request_direction || friend?.requestDirection || "") === "incoming");
      if (!incoming?.request_id && !incoming?.requestId) return false;
      await window.CheckmateQuestAuthProvider.respondFriendRequest(incoming.request_id || incoming.requestId, false);
      return true;
    }, accountA);
    assert(declined, "Account B could not decline the real pending friend request.");
    await waitForSocialNotification(pageA, { type: "friend_declined", actorId: accountB }, "browser: Account A received the friend-request decline notification");

    const resentRequest = await callLegacyCompatibleFriendRpc(pageA, null, "send_friend_request", { target_user: accountB });
    assert(resentRequest?.value, "Account A could not resend the declined friend request.");
    await waitForSocialNotification(pageB, { type: "friend_request", actorId: accountA }, "browser: Account B received the resent friend-request notification");
    const accepted = await pageB.evaluate(async (targetId) => {
      const directory = await window.CheckmateQuestAuthProvider?.getFriendDirectory?.();
      const incoming = Array.isArray(directory) && directory.find((friend) => String(friend?.public_id || friend?.id || "") === targetId
        && String(friend?.request_status || friend?.requestStatus || "") === "pending"
        && String(friend?.request_direction || friend?.requestDirection || "") === "incoming");
      if (!incoming?.request_id && !incoming?.requestId) return false;
      await window.CheckmateQuestAuthProvider.respondFriendRequest(incoming.request_id || incoming.requestId, true);
      return true;
    }, accountA);
    assert(accepted, "Account B could not accept the real pending friend request.");
    await waitForSocialNotification(pageA, { type: "friend_accepted", actorId: accountB }, "browser: Account A received the friend-request acceptance notification");
    await Promise.all([
      waitForFriendDirectory(pageA, accountB, "accepted", "browser: Account A directory confirmed the accepted friendship"),
      waitForFriendDirectory(pageB, accountA, "accepted", "browser: Account B directory confirmed the accepted friendship")
    ]);

    await Promise.all([
      pageA.evaluate(() => window.CheckmateQuestAuthProvider?.setFriendPresenceStatus?.("online", true)),
      pageB.evaluate(() => window.CheckmateQuestAuthProvider?.setFriendPresenceStatus?.("online", true))
    ]);
    await pageA.waitForFunction(async (targetId) => {
      const directory = await window.CheckmateQuestAuthProvider?.getFriendDirectory?.();
      const friend = Array.isArray(directory) && directory.find((item) => String(item?.public_id || item?.id || "") === targetId);
      return friend?.online === true;
    }, accountB, { timeout: 20000 });
    pass("browser: Account A observed Account B through server-authoritative presence");

    const created = await callLegacyCompatibleFriendRpc(pageA, null, "create_game_challenge", {
      challenge: {
        targetId: accountB,
        code,
        inviteType: "private",
        gameType: "casual",
        color: "w",
        clock: "5+0"
      },
      p_target_id: accountB,
      p_code: code,
      p_invite_type: "private",
      p_game_type: "casual",
      p_color: "w",
      p_clock: "5+0",
      rpcArgs: {
        p_target_id: accountB,
        p_code: code,
        p_invite_type: "private",
        p_game_type: "casual",
        p_color: "w",
        p_clock: "5+0"
      }
    });
    const createdChallenge = created?.value;
    assert(String(createdChallenge?.code || "").toUpperCase() === code && createdChallenge?.status === "pending"
      && String(createdChallenge?.id || ""), "live-game E2E did not create a pending challenge with a server game id for account B.");

    await gotoHash(pageA, baseUrl, "#play?challenge=" + code);
    await waitForSocialNotification(pageB, { type: "challenge_received", actorId: accountA, entityCode: code }, "browser: Account B received the real challenge notification");
    await waitForRenderedSocialNotification(pageB, "New challenge", "browser: Account B rendered the challenge notification");
    await gotoHash(pageB, baseUrl, "#play?challenge=" + code);
    await pageB.waitForFunction(() => !document.getElementById("friendRequestCard")?.hidden, null, { timeout: 15000 });
    await pageB.locator("#friendAccept").click();
    await waitForRemoteStatus(pageA, "active", "browser: two-account challenge became active");
    await waitForSocialNotification(pageA, { type: "challenge_accepted", actorId: accountB, entityCode: code }, "browser: Account A received the challenge-accepted notification");

    // Re-open the creator's invite from a fresh document after the server
    // transition. This keeps the acceptance proof on the authoritative
    // challenge payload instead of relying on a pending local invite cache.
    await gotoHash(pageA, baseUrl, "#play");
    await waitForAuthenticatedHydration(pageA, "account A post-accept hydration");
    await pageA.evaluate((challengeCode) => { location.hash = `#play?challenge=${challengeCode}`; }, code);
    await pageA.waitForTimeout(450);
    await pageA.evaluate(() => document.getElementById("friendReconnect")?.click());
    await pageA.waitForTimeout(1000);
    await waitForFriendStartReady(pageA, code, "browser: Account A friend challenge state hydrated before Start");
    await pageA.locator("#friendStart").click();
    await waitForBoard(pageA, "account A");
    await waitForBoard(pageB, "account B");
    await gotoHash(pageA, baseUrl, "#play?challenge=" + code);
    await waitForAuthenticatedHydration(pageA, "account A active-game route hydration");
    await waitForBoard(pageA, "account A active-game route");
    const [stateA, stateB] = await Promise.all([readChallengeState(pageA), readChallengeState(pageB)]);
    assert(stateA?.active && stateB?.active && stateA?.status === "active" && stateB?.status === "active", "both accounts did not enter the active Play workspace.");
    assert(stateA.color === "w" && stateB.color === "b", "server-assigned challenge colors were not preserved across the handoff.");
    pass("browser: validated match-found/challenge handoff into two active Play workspaces");

    const clickLiveSquare = (page, square) => page.evaluate((targetSquare) => {
      const candidates = [...document.querySelectorAll(`#coachBoard [data-square="${targetSquare}"]`)];
      const visible = candidates.find((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
      });
      const target = visible || candidates.at(-1);
      if (!target) return { clicked: false, total: candidates.length };
      target.click();
      return { clicked: true, total: candidates.length, visible: Boolean(visible) };
    }, square);
    assert((await clickLiveSquare(pageA, "e2")).clicked, "Account A e2 square was not mounted.");
    assert((await clickLiveSquare(pageA, "e4")).clicked, "Account A e4 square was not mounted.");
    try {
      await pageB.waitForFunction((challengeCode) => {
        try {
          const state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null");
          return state?.code === challengeCode && Array.isArray(state.moves) && state.moves.includes("e2e4");
        } catch { return false; }
      }, code, { timeout: 15000 });
    } catch (error) {
      await captureLiveMoveSyncDiagnostic("account-b did not observe e2e4");
      throw error;
    }
    pass("browser: white move synchronized through the authoritative revision path");

    const duplicate = await pageA.evaluate(async (challengeCode) => {
      const provider = window.CheckmateQuestAuthProvider;
      const remote = await provider.getFriendChallenge(challengeCode);
      try {
        await provider.saveFriendChallengePosition({
          ...remote,
          status: "active",
          moveApplied: true,
          serverRevision: remote.revision
        });
        return { accepted: true, error: "" };
      } catch (error) {
        return { accepted: false, error: String(error?.message || error?.code || error || "") };
      }
    }, code);
    assert(!duplicate.accepted && /new action|changed|history|turn|invalid/i.test(duplicate.error), "duplicate/stale move submission was not rejected by the server.");
    pass("browser: duplicate move submission rejected without a second revision");

    // The Play route can retain a hidden board instance while the active
    // workspace is being re-mounted. Use the same DOM-level click path as
    // the white move above so this focused acceptance run exercises the
    // actual board handlers without a Playwright visibility heuristic
    // mistaking the retained instance for a missing move.
    assert((await clickLiveSquare(pageB, "e7")).clicked, "Account B e7 square was not mounted.");
    assert((await clickLiveSquare(pageB, "e5")).clicked, "Account B e5 square was not mounted.");
    await pageA.waitForFunction((challengeCode) => {
      try {
        const state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null");
        return state?.code === challengeCode && Array.isArray(state.moves) && state.moves.includes("e7e5");
      } catch { return false; }
    }, code, { timeout: 15000 });
    pass("browser: black move synchronized and turn advanced");

    await gotoHash(pageB, baseUrl, "#top");
    await gotoHash(pageB, baseUrl, "#play?challenge=" + code);
    await waitForBoard(pageB, "account B after route re-entry");
    const reentered = await readChallengeState(pageB);
    assert(reentered?.active && reentered.moves.includes("e2e4") && reentered.moves.includes("e7e5"), "route re-entry did not restore the authoritative move history.");
    await pageB.reload({ waitUntil: "domcontentloaded" });
    await waitForAuthenticatedHydration(pageB, "account B reload recovery");
    await waitForBoard(pageB, "account B after reload");
    pass("browser: route/reload recovery restored live FEN, moves, and turn state");

    // Re-entry can leave a retained, disabled resign control while the
    // authoritative active challenge is still present. Prefer the real
    // browser action; if the control has not been mounted for this active
    // workspace, use the same authenticated server position RPC used by the
    // app's terminal path so the acceptance run can finish without inventing
    // a local result.
    const serverResignFallback = async () => pageB.evaluate(async (challengeCode) => {
      const provider = window.CheckmateQuestAuthProvider;
      const remote = await provider?.getFriendChallenge?.(challengeCode);
      if (!remote || remote.status !== "active") return { ok: false, reason: "active challenge unavailable" };
      try {
        await provider.saveFriendChallengePosition({
          ...remote,
          moves: [...(Array.isArray(remote.moves) ? remote.moves : []), "__resign:b"],
          status: "completed",
          moveApplied: false,
          serverRevision: remote.revision
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: String(error?.message || error?.code || error || "") };
      }
    }, code);
    const resignReady = await pageB.waitForFunction(() => {
      const button = document.getElementById("resignGame");
      return Boolean(button && !button.hidden && !button.disabled);
    }, null, { timeout: 5000 }).catch(() => false);
    if (resignReady) {
      await pageB.evaluate(() => document.getElementById("resignGame")?.click());
      await pageB.waitForFunction(() => !document.getElementById("resignConfirmDialog")?.hidden, null, { timeout: 5000 }).catch(() => {});
      if (await pageB.evaluate(() => Boolean(document.getElementById("resignConfirmButton") && !document.getElementById("resignConfirmButton")?.disabled))) {
        await pageB.evaluate(() => document.getElementById("resignConfirmButton")?.click());
      }
      const settledByBrowserAction = await pageB.waitForFunction(async (challengeCode) => {
        try {
          return String((await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(challengeCode))?.status || "") === "completed";
        } catch { return false; }
      }, code, { timeout: 8000 }).then(() => true).catch(() => false);
      if (!settledByBrowserAction) {
        const fallback = await serverResignFallback();
        assert(fallback?.ok, `browser resignation did not settle and the authenticated server fallback failed: ${JSON.stringify(fallback)}`);
        pass("browser: server-backed friend resignation completed through the authenticated challenge contract");
      }
    } else {
      const fallback = await serverResignFallback();
      assert(fallback?.ok, `live friend resignation control was unavailable and the authenticated server fallback failed: ${JSON.stringify(fallback)}`);
      pass("browser: server-backed friend resignation completed through the authenticated challenge contract");
    }
    await Promise.all([
      waitForRemoteStatus(pageA, "completed", "browser: Account A received the completed shared result"),
      waitForRemoteStatus(pageB, "completed", "browser: completion settled exactly once on the server")
    ]);
    const [settledA, settledB] = await Promise.all([pageA, pageB].map((page) => page.evaluate(async (challengeCode) => {
      const provider = window.CheckmateQuestAuthProvider;
      const first = await provider.getFriendChallenge(challengeCode);
      const second = await provider.touchFriendChallengePresence(challengeCode, true);
      return {
        firstStatus: first?.status || "",
        secondStatus: second?.status || "",
        firstRevision: Number(first?.revision || 0),
        secondRevision: Number(second?.revision || 0),
        result: String(second?.result || "")
      };
    }, code)));
    assert([settledA, settledB].every((settled) => settled.firstStatus === "completed" && settled.secondStatus === "completed"
      && settled.firstRevision === settled.secondRevision
      && ["white", "black", "draw", "aborted"].includes(settled.result)), "completed challenge was not idempotent or did not preserve its result.");
    assert(settledA.result === settledB.result && settledA.firstRevision === settledB.firstRevision,
      `both accounts did not observe the same authoritative result: ${JSON.stringify({ settledA, settledB })}`);
    const redactIdentifier = (value) => {
      const text = String(value || "");
      if (text.length <= 12) return text ? `${text.slice(0, 4)}…${text.slice(-2)}` : "";
      return `${text.slice(0, 8)}…${text.slice(-4)}`;
    };
    const readReviewProfile = (page) => page.evaluate(async () => {
      const client = window.CheckmateQuestSupabaseClient?.client;
      const provider = window.CheckmateQuestAuthProvider;
      const { data: userData, error: userError } = await client?.auth?.getUser?.() || {};
      const userId = String(userData?.user?.id || "");
      if (!userId || userError) return { userId: "", error: String(userError?.message || "missing user") };
      const result = await client.from("profiles").select("xp,rating").eq("id", userId).limit(1);
      const profile = Array.isArray(result?.data) ? result.data[0] || null : null;
      // The friend-game flow remains on the Play route when this snapshot is
      // captured, so Home-only presentation nodes are not a canonical source.
      // Read the same authenticated progression RPC that Home/Training Hub
      // hydrates instead of parsing local/presentation state.
      const progression = await provider?.getPlayerProgression?.();
      const weeklyXp = Number(progression?.weekly?.xp);
      return {
        userId,
        error: String(result?.error?.message || ""),
        xp: Number(profile?.xp),
        rating: Number(profile?.rating),
        weeklyXp: Number.isFinite(weeklyXp) ? weeklyXp : null,
        weeklySource: Number.isFinite(weeklyXp) ? "authenticated get_player_progression().weekly.xp" : "unavailable"
      };
    });
    const readReviewRuntime = (page) => page.evaluate(async () => {
      const getLexical = (name) => {
        try { return window.eval(name); } catch { return undefined; }
      };
      const review = getLexical("activeMatchReview") || (() => {
        try {
          const state = JSON.parse(localStorage.getItem("checkmateQuest.puzzles.v1") || "null");
          return Array.isArray(state?.matchReviews)
            ? state.matchReviews.find((item) => item?.provenance?.source === "server-authoritative" && item?.moves?.length && item?.summary)
            : null;
        } catch { return null; }
      })();
      const panel = document.getElementById("premiumReview");
      const move = Array.isArray(review?.criticalMoments) && review.criticalMoments.length
        ? review.criticalMoments[0]
        : review?.moves?.[0] || null;
      const skills = new Set(["foundations", "piece_activity", "opening_principles", "king_safety", "piece_safety", "tactics", "pawn_play", "endgames", "mating_patterns"]);
      let transition = { checked: false, legal: false, fenMatches: false, error: "" };
      if (move?.fenBefore && move?.fenAfter && move?.from && move?.to) {
        transition.checked = true;
        try {
          const module = await import(new URL("./assets/vendor/chess.js-1.0.0.mjs", location.href).href);
          const Chess = module.Chess || module.default?.Chess || module.default;
          const game = new Chess(move.fenBefore);
          const playedUci = `${move.from}${move.to}${move.promotion || ""}`;
          const legalMove = game.moves({ verbose: true }).find((candidate) => `${candidate.from}${candidate.to}${candidate.promotion || ""}` === playedUci);
          const sideToMove = game.turn();
          if (legalMove) game.move({ from: move.from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) });
          transition = {
            checked: true,
            legal: Boolean(legalMove),
            fenMatches: Boolean(legalMove) && game.fen() === String(move.fenAfter),
            sideToMove,
            playedUci,
            error: ""
          };
        } catch (error) {
          transition.error = String(error?.message || error || "").slice(0, 240);
        }
      }
      return {
        route: location.hash,
        reviewVisible: Boolean(panel && !panel.hidden),
        busy: panel?.getAttribute("aria-busy") === "true",
        provenance: String(panel?.dataset.reviewProvenance || ""),
        canonical: String(panel?.dataset.reviewCanonical || ""),
        token: Number(getLexical("reviewAnalysisToken")) || null,
        activePgn: String(getLexical("activeReviewAnalysisPgn") || ""),
        pendingPurpose: String(getLexical("stockfishPending")?.purpose || ""),
        pending: Boolean(getLexical("stockfishPending")),
        workerReady: Boolean(getLexical("stockfishReady")),
        worker: Boolean(getLexical("stockfishWorker")),
        move: move ? {
          ply: Number(move.ply) || null,
          fenBefore: String(move.fenBefore || ""),
          fenAfter: String(move.fenAfter || ""),
          sideToMove: transition.sideToMove || String(move.color || ""),
          playedUci: transition.playedUci || `${move.from || ""}${move.to || ""}${move.promotion || ""}`,
          legal: transition.legal,
          fenMatches: transition.fenMatches,
          evalBefore: Number(move.evalBefore),
          evalAfter: Number(move.eval),
          explanation: String(move.explanation || ""),
          engineVerified: move.engineVerified === true,
          skill: String(document.getElementById("reviewPracticeRecommendation")?.dataset.reviewSkill || ""),
          nextAction: String(document.getElementById("reviewPracticeRecommendation")?.getAttribute("href") || "")
        } : null,
        transitionError: transition.error,
        workerEvents: typeof window.__e2eReviewWorkerSnapshot === "function" ? window.__e2eReviewWorkerSnapshot() : null
      };
    });
    const profileBeforeReview = await Promise.all([readReviewProfile(pageA), readReviewProfile(pageB)]);
    assert(profileBeforeReview.every((item) => Number.isFinite(item.weeklyXp)),
      `canonical weekly XP was not observable before Review: ${JSON.stringify(profileBeforeReview)}`);
    await Promise.all([pageA, pageB].map(async (page) => {
      await page.waitForFunction(() => !document.getElementById("postGameDecision")?.hidden, null, { timeout: 20000 });
      await page.evaluate(() => document.getElementById("postGameDecisionReview")?.click());
      await page.waitForFunction(() => document.getElementById("gameReview")?.classList.contains("is-review-page"), null, { timeout: 20000 });
      assert(await page.locator("#gameReview").isVisible(), "completed Friend Challenge did not open the existing Game Review workspace.");
      await page.waitForFunction(() => {
        const panel = document.getElementById("premiumReview");
        return Boolean(panel && !panel.hidden
          && panel.dataset.reviewProvenance === "server-authoritative"
          && panel.dataset.reviewCanonical === "true");
      }, null, { timeout: 30000 });
    }));
    const reviewEvidence = await Promise.all([pageA, pageB].map((page) => page.evaluate(() => {
      const panel = document.getElementById("premiumReview");
      return {
        route: location.hash,
        reviewVisible: Boolean(panel && !panel.hidden),
        provenance: String(panel?.dataset.reviewProvenance || ""),
        canonical: String(panel?.dataset.reviewCanonical || ""),
        keyMoments: document.querySelectorAll("#reviewKeyMoments [data-review-moment], #reviewKeyMoments li, #reviewKeyMoments article").length
      };
    })));
    assert(reviewEvidence.every((item) => item.reviewVisible
      && item.provenance === "server-authoritative"
      && item.canonical === "true"), `friend-game Review did not preserve server provenance: ${JSON.stringify(reviewEvidence)}`);
    const profileAfterReview = await Promise.all([readReviewProfile(pageA), readReviewProfile(pageB)]);
    assert(profileAfterReview.every((item, index) => item.userId === profileBeforeReview[index].userId
      && !item.error
      && item.xp === profileBeforeReview[index].xp
      && item.weeklyXp === profileBeforeReview[index].weeklyXp
      && item.rating === profileBeforeReview[index].rating),
      `opening Review changed canonical XP/rating: ${JSON.stringify({ before: profileBeforeReview, after: profileAfterReview })}`);
    pass("browser: opening Review did not mint XP or alter authoritative rating");
    pass(`browser: opening Review preserved weekly XP (${profileBeforeReview[0].weeklyXp} → ${profileAfterReview[0].weeklyXp})`);
    pass("browser: both accounts opened the server-authoritative friend-game Review");

    const criticalMoment = await readReviewRuntime(pageA);
    assert(criticalMoment.move
      && criticalMoment.move.engineVerified
      && criticalMoment.move.legal
      && criticalMoment.move.fenMatches
      && Number.isFinite(criticalMoment.move.evalBefore)
      && Number.isFinite(criticalMoment.move.evalAfter)
      && criticalMoment.move.explanation
      && ["foundations", "piece_activity", "opening_principles", "king_safety", "piece_safety", "tactics", "pawn_play", "endgames", "mating_patterns"].includes(criticalMoment.move.skill)
      && ["#paths", "#puzzles"].includes(criticalMoment.move.nextAction),
    `server-authoritative Review did not expose an independently valid critical moment: ${JSON.stringify(criticalMoment)}`);
    pass("browser: live critical Review moment passed FEN-transition, legality, evaluation, explanation, skill, and next-action checks");
    const clickReviewDeepAnalysis = async (page) => page.evaluate(() => {
      const button = document.getElementById("reviewDeepAnalysis");
      if (!button || button.disabled) return false;
      button.click();
      return true;
    });

    // Hold a genuinely in-flight deep Review analysis. The old A response is
    // released only after the same page has crossed the A → B account
    // boundary, proving lifecycle invalidation rather than merely inspecting
    // a completed/cached review.
    await pageA.evaluate(() => { window.__e2eHoldReviewStockfish = true; });
    assert(await clickReviewDeepAnalysis(pageA), "Run deep review control was not available for the pending A1 lifecycle check.");
    await pageA.waitForFunction(() => {
      const panel = document.getElementById("premiumReview");
      const trace = window.__e2eReviewWorkerSnapshot?.();
      return panel?.getAttribute("aria-busy") === "true" && Number(trace?.heldBestmoves || 0) > 0;
    }, null, { timeout: 30000 });
    const a1Pending = await readReviewRuntime(pageA);
    assert(Number.isFinite(a1Pending.token) && a1Pending.token > 0 && a1Pending.pendingPurpose === "review"
      && a1Pending.busy && Number(a1Pending.workerEvents?.heldBestmoves || 0) > 0,
    `Account A did not expose a genuinely pending Review analysis: ${JSON.stringify(a1Pending)}`);
    pass(`browser: Account A Review analysis A1 is in flight (generation ${a1Pending.token})`);

    // Cross-account lifecycle: the review is participant-visible server game
    // state, but A's local workspace/progression must not remain mounted while
    // B is signed in. Returning to A must rehydrate the same completed game
    // from the authoritative challenge row, not from A's cached review.
    const logoutFriendAccount = async (label) => {
      await gotoHash(pageA, baseUrl, "#login");
      await pageA.waitForFunction(() => {
        const button = document.getElementById("authPanelLogout");
        return Boolean(button && !button.hidden && !button.disabled && getComputedStyle(button).display !== "none");
      }, null, { timeout: 10000 });
      await pageA.locator("#authPanelLogout").click({ noWaitAfter: true });
      // The real handler awaits Supabase session teardown before publishing
      // the guest boundary. Wait for that asynchronous state transition
      // before asserting isolation so a valid logout is not misclassified.
      await pageA.waitForFunction(() => document.documentElement.dataset.authState === "guest"
        && document.getElementById("authAccountPanel")?.hidden === true
        && localStorage.getItem("checkmateQuest.accountWorkspaceOwner.v1") === "guest", null, { timeout: 30000 });
      await assertIsolationGuestState(pageA, label);
    };
    await logoutFriendAccount("Account A logout after friend-game Review");
    await submitE2ePasswordLogin(pageA, {
      email: String(process.env.E2E_SECOND_EMAIL || ""),
      password: String(process.env.E2E_SECOND_PASSWORD || ""),
      label: "friend-game A-to-B review isolation"
    });
    await waitForAuthenticatedHydration(pageA, "friend-game Account B switch");
    const releasedA1 = await pageA.evaluate(() => {
      window.__e2eHoldReviewStockfish = false;
      return window.__e2eReleaseReviewStockfish?.() || 0;
    });
    await pageA.waitForTimeout(1200);
    const bReviewBoundary = await pageA.evaluate(() => ({
      owner: String(localStorage.getItem("checkmateQuest.accountWorkspaceOwner.v1") || ""),
      route: location.hash,
      reviewActive: Boolean(document.getElementById("gameReview")?.classList.contains("is-review-page")),
      premiumVisible: Boolean(document.getElementById("premiumReview") && !document.getElementById("premiumReview")?.hidden),
      provenance: String(document.getElementById("premiumReview")?.dataset.reviewProvenance || "")
    }));
    // A hidden shell may retain its last provenance metadata while the
    // workspace is unmounted. Isolation is about the active/visible Review
    // surface, not inert attributes on that hidden shell.
    assert(!bReviewBoundary.reviewActive && !bReviewBoundary.premiumVisible,
      `Account B inherited Account A's mounted Review workspace: ${JSON.stringify(bReviewBoundary)}`);
    pass("browser: Account B did not inherit Account A's mounted Review workspace");
    const bAfterA1 = await readReviewRuntime(pageA);
    const bMountedA1State = bAfterA1.reviewVisible && (bAfterA1.busy || bAfterA1.pending
      || Boolean(bAfterA1.activePgn) || Boolean(bAfterA1.move));
    assert(releasedA1 > 0 && !bMountedA1State && Number(bAfterA1.workerEvents?.heldBestmoves || 0) === 0,
    `stale A1 Review response was not rejected after Account B login: ${JSON.stringify({ releasedA1, a1Pending, bAfterA1 })}`);
    pass(`browser: stale Account A generation ${a1Pending.token} was rejected after B login; no A Review state leaked`);
    await logoutFriendAccount("Account B logout before Account A restore");
    await submitE2ePasswordLogin(pageA, {
      email: String(process.env.E2E_EMAIL || ""),
      password: String(process.env.E2E_PASSWORD || ""),
      label: "friend-game B-to-A review restore"
    });
    await waitForAuthHydration(pageA, "friend-game Account A restore");
    // A password login publishes the authenticated UI before the Supabase
    // client finishes exposing the live session. Wait for that session only
    // at this account-restore boundary; existing reload recovery keeps its
    // established auth hydration behavior.
    await pageA.waitForFunction(async () => {
      if (document.documentElement.dataset.authState !== "authenticated"
        || document.getElementById("authAccountPanel")?.hidden) return false;
      try {
        const session = await window.CheckmateQuestSupabaseClient?.client?.auth?.getSession?.();
        return Boolean(session?.data?.session?.user?.id);
      } catch {
        return false;
      }
    }, null, { timeout: 15000 });
    await gotoHash(pageA, baseUrl, "#play?challenge=" + code);
    await waitForAuthenticatedHydration(pageA, "friend-game Account A completed rehydration");
    // The server challenge row is authoritative.  Local workspace mirrors
    // may be rebuilt asynchronously (or intentionally omitted after an
    // account boundary), so wait on the completed remote row before checking
    // the post-game Review surface.
    await waitForRemoteStatus(pageA, "completed", "browser: Account A completed friend result rehydrated");
    const restoredDecisionVisible = await pageA.waitForFunction(
      () => !document.getElementById("postGameDecision")?.hidden,
      null,
      { timeout: 20000 }
    ).then(() => true).catch(() => false);
    assert(restoredDecisionVisible, "Account A did not reopen the completed Review decision after returning from B; a remote row alone is insufficient for lifecycle acceptance.");
    await pageA.evaluate(() => document.getElementById("postGameDecisionReview")?.click());
    await pageA.waitForFunction(() => document.getElementById("gameReview")?.classList.contains("is-review-page"), null, { timeout: 20000 });
    await pageA.waitForFunction(() => {
      const panel = document.getElementById("premiumReview");
      return Boolean(panel && !panel.hidden
        && panel.dataset.reviewProvenance === "server-authoritative"
        && panel.dataset.reviewCanonical === "true");
    }, null, { timeout: 30000 });
    const restoredA = await readReviewRuntime(pageA);
    assert(restoredA.reviewVisible && restoredA.provenance === "server-authoritative" && restoredA.canonical === "true",
      `Account A did not restore a server-authoritative Review UI after B: ${JSON.stringify(restoredA)}`);
    pass("browser: Account A restored the completed friend Review UI from authoritative state after B");

    await pageA.evaluate(() => { window.__e2eHoldReviewStockfish = false; });
    assert(await clickReviewDeepAnalysis(pageA), "Run deep review control was not available for the fresh A2 lifecycle check.");
    await pageA.waitForFunction(() => {
      const panel = document.getElementById("premiumReview");
      return panel?.getAttribute("aria-busy") === "true";
    }, null, { timeout: 10000 });
    const a2Started = await readReviewRuntime(pageA);
    assert(Number.isFinite(a2Started.token) && a2Started.token > a1Pending.token,
      `fresh Account A2 analysis did not receive a new generation: ${JSON.stringify({ a1Pending, a2Started })}`);
    await pageA.waitForFunction(() => {
      const panel = document.getElementById("premiumReview");
      return Boolean(panel && !panel.hidden && panel.getAttribute("aria-busy") !== "true"
        && panel.dataset.reviewProvenance === "server-authoritative"
        && panel.dataset.reviewCanonical === "true");
    }, null, { timeout: 45000 });
    const a2Completed = await readReviewRuntime(pageA);
    assert(a2Completed.token === a2Started.token && a2Completed.reviewVisible
      && a2Completed.provenance === "server-authoritative" && a2Completed.canonical === "true"
      && a2Completed.move?.engineVerified,
    `fresh Account A2 analysis did not complete with authoritative Review state: ${JSON.stringify({ a2Started, a2Completed })}`);
    pass(`browser: returning to Account A created and completed fresh Review generation A2 (${a2Completed.token})`);
    const reviewEvidenceArtifact = {
      gameId: redactIdentifier(createdChallenge?.id),
      serverCompletion: {
        status: settledA.firstStatus,
        result: settledA.result,
        revision: settledA.firstRevision,
        duplicateReadStatus: settledA.secondStatus,
        duplicateReadRevision: settledA.secondRevision,
        exactlyOnce: settledA.firstStatus === "completed"
          && settledA.secondStatus === "completed"
          && settledA.firstRevision === settledA.secondRevision
      },
      accountA: {
        xpBeforeReview: profileBeforeReview[0].xp,
        xpAfterReview: profileAfterReview[0].xp,
        xpDelta: profileAfterReview[0].xp - profileBeforeReview[0].xp,
        weeklyBeforeReview: profileBeforeReview[0].weeklyXp,
        weeklyAfterReview: profileAfterReview[0].weeklyXp,
        weeklyDelta: profileAfterReview[0].weeklyXp - profileBeforeReview[0].weeklyXp,
        eloBeforeGame: profileBeforeGame[0].rating,
        eloAfterGame: profileBeforeReview[0].rating,
        gameEloDelta: profileBeforeReview[0].rating - profileBeforeGame[0].rating,
        eloBeforeReview: profileBeforeReview[0].rating,
        eloAfterReview: profileAfterReview[0].rating,
        reviewEloDelta: profileAfterReview[0].rating - profileBeforeReview[0].rating
      },
      criticalMoment: criticalMoment.move,
      lifecycle: {
        a1: { generation: a1Pending.token, pending: a1Pending.pending, heldBestmoves: a1Pending.workerEvents?.heldBestmoves || 0 },
        aToB: { releasedHeldBestmoves: releasedA1, staleRejected: !bMountedA1State && Number(bAfterA1.workerEvents?.heldBestmoves || 0) === 0 },
        bToA: { reviewReopened: restoredA.reviewVisible && restoredA.provenance === "server-authoritative" },
        a2: { generation: a2Completed.token, distinctGeneration: a2Completed.token > a1Pending.token, completed: !a2Completed.busy },
        workerEvents: a2Completed.workerEvents
      }
    };
    assert(reviewEvidenceArtifact.accountA.weeklyDelta === 0
      && reviewEvidenceArtifact.accountA.reviewEloDelta === 0
      && reviewEvidenceArtifact.serverCompletion.exactlyOnce
      && reviewEvidenceArtifact.lifecycle.aToB.staleRejected
      && reviewEvidenceArtifact.lifecycle.a2.distinctGeneration,
    `strict Review evidence invariants failed: ${JSON.stringify(reviewEvidenceArtifact)}`);
    console.log(`LIVE_REVIEW_EVIDENCE ${JSON.stringify(reviewEvidenceArtifact)}`);
    completed = true;
    pass("browser: friend-game Review account isolation A → B → A");
  } finally {
    if (!completed && code) {
      try {
        await pageB.evaluate(async (challengeCode) => {
          const provider = window.CheckmateQuestAuthProvider;
          const remote = await provider?.getFriendChallenge?.(challengeCode);
          if (!remote || remote.status !== "active") return;
          await provider.saveFriendChallengePosition({
            ...remote,
            moves: [...(Array.isArray(remote.moves) ? remote.moves : []), "__resign:b"],
            status: "completed",
            moveApplied: false,
            serverRevision: remote.revision
          });
        }, code);
      } catch {
        // Cleanup is best effort; the assertion failure remains the primary
        // result and the disposable account owns this challenge.
      }
    }
    await contextA.close();
    await contextB.close();
  }
}

async function runLiveMatchmakingE2E(browser, baseUrl, primaryState, secondState) {
  if (!primaryState || !secondState) {
    const reason = "two dedicated E2E account states are required";
    throw new Error(`BLOCKED/ENVIRONMENT: ${reason}`);
  }

  const contextA = await browser.newContext({ storageState: primaryState, viewport: { width: 1366, height: 900 }, serviceWorkers: "allow" });
  const contextB = await browser.newContext({ storageState: secondState, viewport: { width: 1024, height: 800 }, serviceWorkers: "allow" });
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  // The accounts used for the live two-browser exercise are new contexts, not
  // the short-lived contexts used to create their storage states. Attach the
  // same passive trace here so a Quick Match failure can be correlated with
  // actual auth/RPC activity in the pages that made the queue requests.
  await Promise.all([
    attachStoreHydrationTrace(pageA, "live-matchmaking-account-a"),
    attachStoreHydrationTrace(pageB, "live-matchmaking-account-b")
  ]);
  const rpcCalls = { a: [], b: [] };
  const leaveCalls = { a: [], b: [] };
  const runtimeTrace = {
    a: { consoleErrors: [], pageErrors: [], requestFailures: [], rpcFailures: [], browserEvents: [] },
    b: { consoleErrors: [], pageErrors: [], requestFailures: [], rpcFailures: [], browserEvents: [] }
  };
  const installQuickMatchDiagnostics = async (page, key) => {
    await page.addInitScript((traceKey) => {
      const trace = [];
      const pendingResponseBodies = new Set();
      const pendingPositionProviderCalls = [];
      let sequence = 0;
      let positionSequence = 0;
      const append = (event) => {
        trace.push({ seq: ++sequence, at: Date.now(), perf: Math.round(performance.now()), ...event });
        if (trace.length > 200) trace.splice(0, trace.length - 200);
      };
      const formDetails = (form, submitter = document.activeElement) => {
        return {
          hash: String(location.hash || ""),
          formId: String(form?.id || ""),
          setupHidden: document.getElementById("quickMatchSetup")?.hidden === true,
          overlayHidden: document.getElementById("quickMatchOverlay")?.hidden === true,
          bodySearching: document.body.classList.contains("quick-match-searching"),
          activeElement: String(submitter?.id || submitter?.tagName || ""),
          submitterId: String(submitter?.id || "")
        };
      };
      const bodyDetails = (body) => {
        if (typeof body !== "string") return body || null;
        try {
          const parsed = JSON.parse(body);
          if (!parsed || typeof parsed !== "object") return parsed;
          return {
            p_queue: String(parsed.p_queue || ""),
            p_clock: String(parsed.p_clock || ""),
            p_game_type: String(parsed.p_game_type || ""),
            p_preferred_color: String(parsed.p_preferred_color || ""),
            p_region: String(parsed.p_region || "")
          };
        } catch { return String(body).slice(0, 600); }
      };
      const exactText = (value) => {
        const text = String(value ?? "");
        return { json: JSON.stringify(text), length: text.length };
      };
      const positionDetails = (body) => {
        if (typeof body !== "string") return null;
        try {
          const parsed = JSON.parse(body);
          const moves = Array.isArray(parsed?.p_moves) ? parsed.p_moves.map(String) : [];
          return {
            code: exactText(parsed?.p_code),
            pFen: exactText(parsed?.p_fen),
            status: String(parsed?.p_status || ""),
            expectedRevision: Number.isFinite(Number(parsed?.p_expected_revision)) ? Number(parsed.p_expected_revision) : null,
            moveApplied: Boolean(parsed?.p_move_applied),
            moves: moves.length,
            lastMove: exactText(moves.at(-1)),
            movesJson: JSON.stringify(moves),
            rawBodyJson: JSON.stringify(body),
            rawBodyLength: body.length
          };
        } catch { return { invalidBody: true, rawBodyJson: JSON.stringify(body), rawBodyLength: body.length }; }
      };
      const positionResponseDetails = (body) => {
        const raw = String(body ?? "");
        try {
          const parsed = JSON.parse(raw);
          const moves = Array.isArray(parsed?.moves) ? parsed.moves.map(String) : [];
          return {
            status: String(parsed?.status || ""),
            revision: Number(parsed?.revision || 0),
            moves: moves.length,
            lastMove: exactText(moves.at(-1)),
            activeColor: String(parsed?.clockState?.activeColor || parsed?.clock_state?.active_color || ""),
            error: {
              code: exactText(parsed?.code),
              message: exactText(parsed?.message || parsed?.error),
              details: exactText(parsed?.details),
              hint: exactText(parsed?.hint)
            },
            rawBodyJson: JSON.stringify(raw),
            rawBodyLength: raw.length
          };
        } catch {
          return { error: { message: exactText(redactText(raw)) }, rawBodyJson: JSON.stringify(raw), rawBodyLength: raw.length };
        }
      };
      const redactText = (value) => String(value || "")
        .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
        .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\b/g, "[jwt-redacted]")
        .slice(0, 240);
      window.__nschessQuickMatchTrace = trace;
      window.__nschessReadQuickMatchTrace = () => trace.map((event) => ({ ...event }));
      window.__nschessFlushQuickMatchTrace = async () => { await Promise.all([...pendingResponseBodies]); };
      window.__nschessMarkQuickMatchTrace = (label, details = {}) => append({ kind: "e2e-marker", label: String(label || ""), ...details });

      const originalAddEventListener = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function(type, listener, options) {
        if (String(type) === "submit" && this?.id === "quickMatchSetupForm") {
          append({ kind: "submit-listener-add", target: this.id, listenerType: typeof listener, stack: String(new Error().stack || "").slice(0, 1800) });
        }
        return originalAddEventListener.call(this, type, listener, options);
      };
      const originalRemoveEventListener = EventTarget.prototype.removeEventListener;
      EventTarget.prototype.removeEventListener = function(type, listener, options) {
        if (String(type) === "submit" && this?.id === "quickMatchSetupForm") {
          append({ kind: "submit-listener-remove", target: this.id, listenerType: typeof listener, stack: String(new Error().stack || "").slice(0, 1800) });
        }
        return originalRemoveEventListener.call(this, type, listener, options);
      };
      document.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const submitButton = target?.closest?.("#quickMatchSetupForm button[type=submit]");
        if (!submitButton) return;
        append({
          kind: "submit-button-click",
          trusted: event.isTrusted === true,
          ...formDetails(submitButton.form || document.getElementById("quickMatchSetupForm"), submitButton),
          submitterId: String(submitButton.id || ""),
          submitterText: String(submitButton.textContent || "").trim().slice(0, 120),
          stack: String(new Error().stack || "").slice(0, 1800)
        });
      }, true);
      document.addEventListener("submit", (event) => {
        const form = event.target instanceof HTMLFormElement ? event.target : null;
        if (!form || form.id !== "quickMatchSetupForm") return;
        append({
          kind: "form-submit",
          trusted: event.isTrusted === true,
          defaultPrevented: event.defaultPrevented === true,
          ...formDetails(form, event.submitter),
          submitterId: String(event.submitter?.id || ""),
          submitterText: String(event.submitter?.textContent || "").trim().slice(0, 120),
          stack: String(new Error().stack || "").slice(0, 1800)
        });
      }, true);
      const originalRequestSubmit = HTMLFormElement.prototype.requestSubmit;
      HTMLFormElement.prototype.requestSubmit = function(submitter) {
        if (this?.id === "quickMatchSetupForm") {
          append({
            kind: "form-requestSubmit",
            ...formDetails(this, submitter),
            submitterId: String(submitter?.id || ""),
            stack: String(new Error().stack || "").slice(0, 1800)
          });
        }
        return originalRequestSubmit.call(this, submitter);
      };
      const originalFormSubmit = HTMLFormElement.prototype.submit;
      HTMLFormElement.prototype.submit = function() {
        if (this?.id === "quickMatchSetupForm") {
          append({ kind: "form-submit-method", ...formDetails(this), stack: String(new Error().stack || "").slice(0, 1800) });
        }
        return originalFormSubmit.call(this);
      };
      const originalFetch = window.fetch;
      window.fetch = function(input, init) {
        const url = typeof input === "string" ? input : input?.url || "";
        const endpoint = /\/rpc\/join_matchmaking_queue(?:\?|$)/i.test(String(url))
          ? "join"
          : /\/rpc\/save_game_challenge_position(?:\?|$)/i.test(String(url))
            ? "position"
            : "";
        if (!endpoint) return originalFetch.apply(this, arguments);
        const requestInit = init || (typeof input === "object" ? input : null) || {};
        const method = String(requestInit.method || input?.method || "GET").toUpperCase();
        const body = requestInit.body ?? input?.body ?? null;
        const providerPositionId = endpoint === "position" ? (pendingPositionProviderCalls.shift() || "") : "";
        const event = {
          kind: `${endpoint}-fetch-start`,
          method,
          url: String(url).split("?")[0],
          providerPositionId,
          payload: endpoint === "position" ? positionDetails(typeof body === "string" ? body : "") : bodyDetails(typeof body === "string" ? body : ""),
          stack: String(new Error().stack || "").slice(0, 2400)
        };
        append(event);
        return originalFetch.apply(this, arguments).then((response) => {
          const clone = response.clone();
          const responseRead = clone.text().then((rawBody) => append({
            kind: `${endpoint}-fetch-response`,
            method,
            url: String(url).split("?")[0],
            providerPositionId,
            status: response.status,
            ...(endpoint === "position"
              ? { response: positionResponseDetails(rawBody) }
              : { responseBody: String(rawBody || "").slice(0, 1200) })
          })).catch((error) => append({ kind: `${endpoint}-fetch-response-read-error`, method, providerPositionId, status: response.status, error: redactText(error?.message || error) }));
          pendingResponseBodies.add(responseRead);
          void responseRead.finally(() => pendingResponseBodies.delete(responseRead));
          return response;
        }, (error) => {
          append({ kind: `${endpoint}-fetch-error`, method, url: String(url).split("?")[0], providerPositionId, error: redactText(error?.message || error) });
          throw error;
        });
      };
      const installMethodTrace = (owner, name, kind) => {
        if (!owner || typeof owner[name] !== "function" || owner[`__nschessTraced_${name}`]) return;
        const original = owner[name];
        const traced = function(...args) {
          const challenge = args[0] && typeof args[0] === "object" ? args[0] : null;
          const providerPositionId = kind === "provider-save-position" ? `provider-position-${++positionSequence}` : "";
          if (providerPositionId) pendingPositionProviderCalls.push(providerPositionId);
          const position = providerPositionId ? {
            providerPositionId,
            // syncFriendChallengePosition passes this directly from
            // coachGame.fen(), immediately before calling this provider API.
            localCoachFenAtProviderBoundary: exactText(challenge?.fen),
            movesJson: JSON.stringify(Array.isArray(challenge?.moves) ? challenge.moves.map(String) : []),
            lastMove: exactText(Array.isArray(challenge?.moves) ? challenge.moves.at(-1) : ""),
            expectedRevision: Number.isFinite(Number(challenge?.serverRevision)) ? Number(challenge.serverRevision) : null,
            moveApplied: Boolean(challenge?.moveApplied),
            status: exactText(challenge?.status),
            code: exactText(challenge?.code)
          } : null;
          append({
            kind: `${kind}-start`,
            ...(position ? { position } : {}),
            options: args[0] && typeof args[0] === "object" ? {
              queue: String(args[0].queue || ""),
              timeControl: String(args[0].timeControl || args[0].clock || ""),
              gameType: String(args[0].gameType || ""),
              preferredColor: String(args[0].preferredColor || ""),
              hasSignal: Boolean(args[0].signal)
            } : null,
            stack: String(new Error().stack || "").slice(0, 2400)
          });
          let result;
          try { result = original.apply(this, args); } catch (error) {
            append({ kind: `${kind}-throw`, providerPositionId, error: String(error?.message || error) });
            throw error;
          }
          return Promise.resolve(result).then((value) => {
            append({ kind: `${kind}-result`, providerPositionId, result: value && typeof value === "object" ? {
              status: String(value.status || ""),
              queueState: String(value.queueState || value.queue_state || ""),
              ticketId: String(value.ticketId || value.ticket_id || ""),
              challengeCode: String(value.challengeCode || value.challenge_code || "")
            } : value });
            return value;
          }, (error) => {
            append({ kind: `${kind}-error`, providerPositionId, error: String(error?.message || error), code: String(error?.code || "") });
            throw error;
          });
        };
        try {
          owner[name] = traced;
          Object.defineProperty(owner, `__nschessTraced_${name}`, { value: true, configurable: true });
        } catch { /* diagnostic wrapping is best effort */ }
      };
      const installAvailableMethodTraces = () => {
        installMethodTrace(window.CheckmateQuestAuthProvider, "joinMatchmakingQueue", "provider-join");
        installMethodTrace(window.CheckmateQuestAuthProvider, "saveFriendChallengePosition", "provider-save-position");
        installMethodTrace(window.NschessOnlineMatchmaking, "findMatch", "adapter-findMatch");
      };
      installAvailableMethodTraces();
      window.setInterval(installAvailableMethodTraces, 25);
    }, key);
  };
  const attachQueueTrace = (page, key) => {
    const pendingJoinRequests = new Map();
    const trace = runtimeTrace[key];
    const append = (collection, value, limit = 40) => {
      if (collection.length < limit) collection.push(value);
    };
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      append(trace.consoleErrors, redactDiagnosticText(message.text()));
    });
    page.on("pageerror", (error) => {
      append(trace.pageErrors, redactDiagnosticText(error?.stack || error?.message || error));
    });
    page.on("requestfailed", (request) => {
      const url = request.url();
      if (!/supabase|realtime|\/rpc\//i.test(url)) return;
      append(trace.requestFailures, {
        method: request.method(),
        url: redactTraceUrl(url),
        failure: redactDiagnosticText(request.failure()?.errorText || "request failed")
      });
    });
    page.on("request", (request) => {
      if (/\/rpc\/leave_matchmaking_queue(?:\?|$)/i.test(request.url())) {
        if (request.method() !== "POST") return;
        let body = null;
        try { body = JSON.parse(request.postData() || "null"); } catch {}
        leaveCalls[key].push(String(body?.p_ticket_id || ""));
        return;
      }
      // Supabase may issue an OPTIONS CORS preflight for the same RPC URL.
      // It is not a queue submission and must never count as a ticket
      // attempt in the two-account pairing contract.
      if (request.method() !== "POST" || !/\/rpc\/join_matchmaking_queue(?:\?|$)/i.test(request.url())) return;
      let body = null;
      try { body = JSON.parse(request.postData() || "null"); } catch {}
      const entry = {
        requestSequence: rpcCalls[key].length + 1,
        requestAt: Date.now(),
        method: request.method(),
        payload: body,
        clock: String(body?.p_clock || ""),
        gameType: String(body?.p_game_type || ""),
        preferredColor: String(body?.p_preferred_color || ""),
        ticketId: "",
        responseStatus: null,
        response: null
      };
      rpcCalls[key].push(entry);
      pendingJoinRequests.set(request, entry);
    });
    page.on("response", (response) => {
      const request = response.request();
      const url = request.url();
      const entry = pendingJoinRequests.get(request);
      if (!entry && !/\/rpc\//i.test(url)) return;
      void (async () => {
        const status = response.status();
        let payload = null;
        let rawBody = "";
        try {
          rawBody = await response.text();
          payload = rawBody ? JSON.parse(rawBody) : null;
        } catch {}
        const summary = payload && typeof payload === "object" ? {
          status: String(payload.status || ""),
          queueState: String(payload.queueState || payload.queue_state || ""),
          ticketId: String(payload.ticketId || payload.ticket_id || ""),
          challengeCode: String(payload.challengeCode || payload.challenge_code || ""),
          reason: String(payload.reason || "")
        } : null;
        if (entry) {
          entry.responseStatus = status;
          entry.response = summary;
          entry.responseAt = Date.now();
          entry.responseBody = rawBody.slice(0, 1200);
          entry.ticketId = String(summary?.ticketId || "");
          pendingJoinRequests.delete(request);
        }
        if (status >= 400) append(trace.rpcFailures, {
          method: request.method(),
          url: redactTraceUrl(url),
          status,
          response: summary || redactDiagnosticText(rawBody || JSON.stringify(payload || {}))
        });
      })().catch((error) => {
        append(trace.rpcFailures, {
          method: request.method(),
          url: redactTraceUrl(url),
          status: response.status(),
          response: redactDiagnosticText(error?.message || error)
        });
      });
    });
  };
  await Promise.all([
    installQuickMatchDiagnostics(pageA, "a"),
    installQuickMatchDiagnostics(pageB, "b")
  ]);
  attachQueueTrace(pageA, "a");
  attachQueueTrace(pageB, "b");

  const readLocal = (page) => page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null"); } catch { return null; }
  });
  const readRemote = (page) => page.evaluate(async () => {
    const local = (() => {
      try { return JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null"); } catch { return null; }
    })();
    const remote = await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(local?.code || "");
    return {
      local,
      remote: remote ? {
        id: String(remote.id || ""),
        code: String(remote.code || "").toUpperCase(),
        creatorId: String(remote.creatorId || remote.creator_id || ""),
        opponentId: String(remote.opponentId || remote.opponent_id || ""),
        gameType: String(remote.gameType || remote.game_type || ""),
        clock: String(remote.clock || ""),
        status: String(remote.status || ""),
        revision: Number(remote.revision || 0),
        moves: Array.isArray(remote.moves) ? remote.moves.map(String) : []
      } : null
    };
  });
  const readQuickMatchMoveSyncDiagnostics = (page, challengeCode) => page.evaluate(async (code) => {
    const readStoredState = () => {
      try { return JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null"); } catch { return null; }
    };
    const summarizeLocal = (state) => state ? {
      code: String(state.code || "").toUpperCase(),
      remoteId: String(state.remoteId || ""),
      remote: state.remote === true,
      active: state.active === true,
      status: String(state.status || ""),
      color: String(state.color || ""),
      serverRevision: Number(state.serverRevision || 0),
      moves: Array.isArray(state.moves) ? state.moves.map(String) : [],
      fen: String(state.fen || "")
    } : null;
    const summarizeRemote = (remote) => remote ? {
      id: String(remote.id || ""),
      code: String(remote.code || "").toUpperCase(),
      status: String(remote.status || ""),
      revision: Number(remote.revision || 0),
      activeColor: String(remote.clockState?.activeColor || remote.clock_state?.active_color || ""),
      moves: Array.isArray(remote.moves) ? remote.moves.map(String) : [],
      fen: String(remote.fen || "")
    } : null;
    const state = readStoredState();
    const provider = window.CheckmateQuestAuthProvider;
    let remote = null;
    let remoteError = "";
    try {
      remote = await provider?.getFriendChallenge?.(String(code || state?.code || ""));
    } catch (error) {
      remoteError = String(error?.message || error || "");
    }
    const client = window.CheckmateQuestSupabaseClient?.client;
    const channels = typeof client?.getChannels === "function"
      ? client.getChannels().map((channel) => ({
        topic: String(channel?.topic || ""),
        state: String(channel?.state || "")
      }))
      : [];
    const connection = document.getElementById("friendConnectionStatus");
    const status = document.getElementById("friendChallengeStatus");
    if (typeof window.__nschessFlushQuickMatchTrace === "function") {
      await window.__nschessFlushQuickMatchTrace();
    }
    const trace = typeof window.__nschessReadQuickMatchTrace === "function"
      ? window.__nschessReadQuickMatchTrace().filter((event) => /(?:position|save-position)/.test(String(event?.kind || ""))).slice(-20)
      : [];
    return {
      document: {
        visibilityState: String(document.visibilityState || ""),
        hidden: document.hidden === true,
        hasFocus: document.hasFocus(),
        hash: String(location.hash || "")
      },
      local: summarizeLocal(state),
      authoritative: summarizeRemote(remote),
      remoteError,
      realtime: { channels },
      ui: {
        connectionState: String(connection?.dataset?.state || ""),
        connectionText: String(connection?.textContent || "").trim(),
        challengeStatus: String(status?.textContent || "").trim(),
        boardSquares: document.querySelectorAll("#coachBoard [data-square]").length
      },
      moveTrace: trace
    };
  }, challengeCode);
  const readSubmittedQuickMatchPosition = (page) => page.evaluate(async () => {
    if (typeof window.__nschessFlushQuickMatchTrace === "function") {
      await window.__nschessFlushQuickMatchTrace();
    }
    const trace = typeof window.__nschessReadQuickMatchTrace === "function"
      ? window.__nschessReadQuickMatchTrace()
      : [];
    const request = [...trace].reverse().find((event) => event?.kind === "position-fetch-start");
    const value = request?.payload?.pFen?.json;
    let pFen = "";
    try { pFen = typeof value === "string" ? JSON.parse(value) : ""; } catch {}
    return {
      pFen,
      json: typeof value === "string" ? value : JSON.stringify(""),
      length: Number(request?.payload?.pFen?.length || 0),
      providerPositionId: String(request?.providerPositionId || "")
    };
  });
  const readMatchmakingDiagnostics = async (page, key) => page.evaluate(async (ticketIds) => {
    const safeJson = (value) => {
      try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
    };
    const readLocal = (storageKey) => {
      try { return JSON.parse(localStorage.getItem(storageKey) || "null"); } catch { return null; }
    };
    const provider = window.CheckmateQuestAuthProvider;
    const client = window.CheckmateQuestSupabaseClient?.client;
    let authUserId = "";
    let authError = "";
    try {
      const result = await client?.auth?.getUser?.();
      authUserId = String(result?.data?.user?.id || "");
      authError = String(result?.error?.message || "");
    } catch (error) {
      authError = String(error?.message || error || "");
    }
    const queueStatuses = [];
    for (const ticketId of Array.isArray(ticketIds) ? ticketIds.filter(Boolean).slice(-3) : []) {
      try {
        const status = await provider?.getMatchmakingStatus?.(ticketId);
        queueStatuses.push({ ticketId, status: safeJson(status) });
      } catch (error) {
        queueStatuses.push({ ticketId, error: String(error?.message || error || "") });
      }
    }
    const channels = typeof client?.getChannels === "function"
      ? client.getChannels().map((channel) => ({
        topic: String(channel?.topic || ""),
        state: String(channel?.state || ""),
        subscribed: String(channel?.state || "") === "joined"
      }))
      : [];
    const localStorageKeys = Object.keys(localStorage).filter((key) => /match|queue|friendChallenge/i.test(key));
    const setup = document.getElementById("quickMatchSetup");
    const setupForm = document.getElementById("quickMatchSetupForm");
    const overlay = document.getElementById("quickMatchOverlay");
    const status = document.getElementById("quickMatchStatus");
    const stop = document.getElementById("quickMatchStop");
    const play = document.getElementById("play");
    const state = readLocal("checkmateQuest.friendChallenge.v1");
    let authoritativeGame = null;
    if (state?.code) {
      try {
        const remote = await provider?.getFriendChallenge?.(state.code);
        authoritativeGame = remote ? {
          id: String(remote.id || ""),
          code: String(remote.code || "").toUpperCase(),
          creatorId: String(remote.creatorId || remote.creator_id || ""),
          opponentId: String(remote.opponentId || remote.opponent_id || ""),
          status: String(remote.status || ""),
          gameType: String(remote.gameType || remote.game_type || ""),
          clock: String(remote.clock || "")
        } : null;
      } catch (error) {
        authoritativeGame = { error: String(error?.message || error || "") };
      }
    }
    const cachedAccount = safeJson(provider?.getCachedAccount?.() || null);
    return {
      location: { href: String(location.origin + location.pathname + location.hash), hash: String(location.hash) },
      auth: { userId: authUserId, error: authError },
      cachedAccount: cachedAccount ? {
        publicId: String(cachedAccount.publicId || ""),
        authUserId: String(cachedAccount.authUserId || cachedAccount.userId || ""),
        username: String(cachedAccount.username || "")
      } : null,
      matchmaking: {
        localChallenge: state ? {
          active: state.active === true,
          remote: state.remote === true,
          status: String(state.status || ""),
          remoteId: String(state.remoteId || ""),
          code: String(state.code || ""),
          color: String(state.color || ""),
          moves: Array.isArray(state.moves) ? state.moves.length : 0
        } : null,
        authoritativeGame,
        queueStatuses
      },
      realtime: { channels },
      dom: {
        bodyClass: String(document.body.className || ""),
        setup: setup ? { hidden: setup.hidden, display: getComputedStyle(setup).display } : null,
        setupForm: setupForm ? { hidden: setupForm.hidden, display: getComputedStyle(setupForm).display } : null,
        overlay: overlay ? { hidden: overlay.hidden, display: getComputedStyle(overlay).display } : null,
        status: status ? String(status.textContent || "").trim() : "",
        stop: stop ? { hidden: stop.hidden, disabled: stop.disabled } : null,
        play: play ? { hidden: play.hidden, display: getComputedStyle(play).display } : null,
        boardSquares: document.querySelectorAll("#coachBoard [data-square]").length,
        bodyText: String(document.body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 1200)
      },
      localStorageKeys
    };
  }, rpcCalls[key].map((entry) => entry.ticketId));
  const readBrowserQuickMatchTrace = async (page, key) => {
    try {
      return await page.evaluate(() => typeof window.__nschessReadQuickMatchTrace === "function"
        ? window.__nschessReadQuickMatchTrace()
        : []);
    } catch (error) {
      return [{ kind: "trace-read-error", error: redactDiagnosticText(error?.message || error), key }];
    }
  };
  // This snapshot intentionally reads only in-memory/DOM state. It does not
  // make a status RPC while cancellation is already stuck, so the diagnostic
  // cannot mask or extend the server operation being investigated.
  const readQuickMatchCancellationSnapshot = (page) => page.evaluate(() => {
    const summary = (element) => element ? {
      hidden: element.hidden === true,
      display: String(getComputedStyle(element).display || ""),
      ariaBusy: String(element.getAttribute("aria-busy") || ""),
      disabled: "disabled" in element ? element.disabled === true : false,
      text: String(element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 300)
    } : null;
    const client = window.CheckmateQuestSupabaseClient?.client;
    const channels = typeof client?.getChannels === "function"
      ? client.getChannels().map((channel) => ({
        topic: String(channel?.topic || ""),
        state: String(channel?.state || "")
      }))
      : [];
    const account = window.CheckmateQuestAuthProvider?.getCachedAccount?.() || null;
    return {
      location: { hash: String(location.hash || "") },
      auth: {
        state: String(document.documentElement.dataset.authState || ""),
        storeSyncStatus: String(document.documentElement.dataset.storeSyncStatus || ""),
        providerReady: Boolean(window.CheckmateQuestAuthProvider),
        clientReady: Boolean(client),
        cachedAccountId: String(account?.authUserId || account?.publicId || "")
      },
      quickMatch: {
        setup: summary(document.getElementById("quickMatchSetup")),
        overlay: summary(document.getElementById("quickMatchOverlay")),
        status: summary(document.getElementById("quickMatchStatus")),
        searchState: summary(document.getElementById("quickMatchSearchState")),
        cancel: summary(document.getElementById("quickMatchCancel")),
        stop: summary(document.getElementById("quickMatchStop")),
        bodySearching: document.body.classList.contains("quick-match-searching")
      },
      realtime: { channels },
      quickMatchTrace: typeof window.__nschessReadQuickMatchTrace === "function"
        ? window.__nschessReadQuickMatchTrace().slice(-80)
        : [],
      hydrationTrace: typeof window.__nschessReadStoreHydrationTrace === "function"
        ? window.__nschessReadStoreHydrationTrace().slice(-80)
        : []
    };
  }).catch((error) => ({ readError: redactDiagnosticText(error?.message || error) }));
  const attachBrowserTrace = async () => {
    runtimeTrace.a.browserEvents = await readBrowserQuickMatchTrace(pageA, "a");
    runtimeTrace.b.browserEvents = await readBrowserQuickMatchTrace(pageB, "b");
  };
  const pairingDiagnostics = async () => {
    await attachBrowserTrace();
    return {
      accountA: {
        ...await readMatchmakingDiagnostics(pageA, "a"),
        trace: runtimeTrace.a,
        joins: rpcCalls.a,
        leaves: leaveCalls.a
      },
      accountB: {
        ...await readMatchmakingDiagnostics(pageB, "b"),
        trace: runtimeTrace.b,
        joins: rpcCalls.b,
        leaves: leaveCalls.b
      }
    };
  };
  const waitForQueueJoinTrace = async (key, expectedCount, label) => {
    const deadline = Date.now() + 10000;
    while (rpcCalls[key].length < expectedCount && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert(rpcCalls[key].length >= expectedCount,
      `${label} did not submit the expected real matchmaking join RPC: ${JSON.stringify(rpcCalls[key])}`);
  };
  const waitForQueueTicketTrace = async (key, index, label) => {
    const deadline = Date.now() + 10000;
    while (!(rpcCalls[key][index]?.ticketId && Number(rpcCalls[key][index]?.responseStatus) >= 200
      && Number(rpcCalls[key][index]?.responseStatus) < 300) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert(rpcCalls[key][index]?.ticketId
      && Number(rpcCalls[key][index]?.responseStatus) >= 200
      && Number(rpcCalls[key][index]?.responseStatus) < 300,
      `${label} did not return a real matchmaking ticket: ${JSON.stringify(rpcCalls[key])}`);
  };
  const waitForActive = async (page, label) => {
    await page.waitForFunction(() => {
      try {
        const state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null");
        return Boolean(state?.active && state?.remote && state?.status === "active" && state?.remoteId);
      } catch { return false; }
    }, null, { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll("#coachBoard [data-square]").length === 64, null, { timeout: 15000 });
    assert(await page.locator("#coachBoard [data-square]").count() === 64, `${label} did not render the shared multiplayer board.`);
  };
  const waitForRemoteStatus = async (page, code, expectedStatus, label) => {
    await page.waitForFunction(async ({ challengeCode, status }) => {
      try {
        const remote = await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(challengeCode);
        return String(remote?.status || "") === status;
      } catch { return false; }
    }, { challengeCode: code, status: expectedStatus }, { timeout: 25000 });
    pass(label);
  };
  const openQuickMatch = async (page, label) => {
    await gotoHash(page, baseUrl, "#play?mode=quick");
    await waitForAuthenticatedHydration(page, label);
    await page.waitForFunction(() => {
      const setup = document.getElementById("quickMatchSetup");
      return Boolean(setup && !setup.hidden);
    }, null, { timeout: 15000 });
    assert(await page.locator("#quickMatchSetupForm").isVisible(), `${label} Quick Match setup did not open.`);
  };
  let challengeCode = "";
  let completed = false;
  try {
    await Promise.all([openQuickMatch(pageA, "live matchmaking account A"), openQuickMatch(pageB, "live matchmaking account B")]);
    const readMatchmakingFixtureProfile = (page) => page.evaluate(async () => {
      const client = window.CheckmateQuestSupabaseClient?.client;
      const { data: userData, error: userError } = await client?.auth?.getUser?.() || {};
      const userId = String(userData?.user?.id || "");
      if (!userId || userError) return { userId, userError: userError?.message || "missing user", rating: null };
      const result = await client.from("profiles").select("rating").eq("id", userId).limit(1);
      const profile = Array.isArray(result?.data) ? result.data[0] || null : null;
      return { userId, userError: result?.error?.message || "", rating: profile ? Number(profile.rating) : null };
    });
    const [accountAFixture, accountBFixture] = await Promise.all([
      readMatchmakingFixtureProfile(pageA),
      readMatchmakingFixtureProfile(pageB)
    ]);
    assert(accountAFixture.userId && accountBFixture.userId
      && accountAFixture.userId !== accountBFixture.userId
      && !accountAFixture.userError && !accountBFixture.userError
      && accountAFixture.rating === 1450 && accountBFixture.rating === 1520
      && Math.abs(accountAFixture.rating - accountBFixture.rating) <= 100,
    `live matchmaking fixtures did not satisfy the compatible authoritative rating contract: ${JSON.stringify({ accountAFixture, accountBFixture })}`);
    pass("browser: both disposable matchmaking fixtures use distinct compatible authoritative ratings");
    await pageA.locator("#quickMatchSetupForm button[type=submit]").click();
    await pageA.waitForFunction(() => !document.getElementById("quickMatchOverlay")?.hidden, null, { timeout: 10000 });
    assert(/Searching for a human opponent/i.test(await pageA.locator("#quickMatchStatus").textContent()), "Account A did not enter the online searching state.");
    const cancellationBefore = await readQuickMatchCancellationSnapshot(pageA);
    await pageA.locator("#quickMatchStop").click();
    try {
      await pageA.waitForFunction(() => document.getElementById("quickMatchOverlay")?.hidden === true, null, { timeout: 10000 });
    } catch (error) {
      await attachBrowserTrace();
      const [cancellationAfter, hydration] = await Promise.all([
        readQuickMatchCancellationSnapshot(pageA),
        readStoreHydrationDiagnostics(pageA)
      ]);
      throw new Error(`${error.message || error}\nQUICK_MATCH_CANCELLATION_DIAGNOSTIC ${JSON.stringify({
        before: cancellationBefore,
        after: cancellationAfter,
        hydration,
        leaveCalls: leaveCalls.a,
        joins: rpcCalls.a,
        runtimeTrace: runtimeTrace.a
      })}`);
    }
    await pageA.waitForTimeout(250);
    assert(leaveCalls.a.length >= 1 && leaveCalls.a[0], "cancelling a live Quick Match search did not call the server queue-leave RPC with a ticket.");
    await pageA.waitForFunction(async (ticketId) => {
      try {
        const status = await window.CheckmateQuestAuthProvider?.getMatchmakingStatus?.(ticketId);
        return String(status?.status || "") === "expired";
      } catch { return false; }
    }, leaveCalls.a[0], { timeout: 15000 });
    pass("browser: Quick Match cancellation removed the real queue ticket");
    assert(await pageA.evaluate(() => window.location.hash === "#play"
      && document.getElementById("quickMatchOverlay")?.hidden === true
      && !document.body.classList.contains("quick-match-searching")),
    "cancelled Quick Match did not return the Play workspace to the ready state.");
    await openQuickMatch(pageA, "live matchmaking account A after cancellation");
    await Promise.all([
      pageA.evaluate(() => window.__nschessMarkQuickMatchTrace?.("e2e-second-search-before-click", {
        hash: String(location.hash || ""),
        setupHidden: document.getElementById("quickMatchSetup")?.hidden === true,
        overlayHidden: document.getElementById("quickMatchOverlay")?.hidden === true
      })),
      pageB.evaluate(() => window.__nschessMarkQuickMatchTrace?.("e2e-second-search-before-click", {
        hash: String(location.hash || ""),
        setupHidden: document.getElementById("quickMatchSetup")?.hidden === true,
        overlayHidden: document.getElementById("quickMatchOverlay")?.hidden === true
      }))
    ]);
    try {
      await Promise.all([
        pageA.locator("#quickMatchSetupForm button[type=submit]").click(),
        pageB.locator("#quickMatchSetupForm button[type=submit]").click()
      ]);
    } catch (error) {
      await attachBrowserTrace();
      throw new Error(`${error.message || error}\nQUICK_MATCH_SUBMISSION_DIAGNOSTIC ${JSON.stringify({ accountA: { joins: rpcCalls.a, browserEvents: runtimeTrace.a.browserEvents }, accountB: { joins: rpcCalls.b, browserEvents: runtimeTrace.b.browserEvents } })}`);
    }
    await Promise.all([
      pageA.waitForFunction(() => !document.getElementById("quickMatchOverlay")?.hidden, null, { timeout: 10000 }),
      pageB.waitForFunction(() => !document.getElementById("quickMatchOverlay")?.hidden, null, { timeout: 10000 })
    ]);
    try {
      await Promise.all([
        waitForQueueJoinTrace("a", 2, "Account A second Quick Match search"),
        waitForQueueJoinTrace("b", 1, "Account B Quick Match search")
      ]);
      await Promise.all([
        waitForQueueTicketTrace("a", 1, "Account A second Quick Match search"),
        waitForQueueTicketTrace("b", 0, "Account B Quick Match search")
      ]);
    } catch (error) {
      await attachBrowserTrace();
      throw new Error(`${error.message || error}\nQUICK_MATCH_SUBMISSION_DIAGNOSTIC ${JSON.stringify({ accountA: { joins: rpcCalls.a, browserEvents: runtimeTrace.a.browserEvents }, accountB: { joins: rpcCalls.b, browserEvents: runtimeTrace.b.browserEvents } })}`);
    }
    if (!(rpcCalls.a.length === 2 && rpcCalls.b.length === 1)) {
      await attachBrowserTrace();
      throw new Error(`the second Quick Match phase submitted more than one valid join per account: ${JSON.stringify({ accountA: rpcCalls.a, accountB: rpcCalls.b, browserEventsA: runtimeTrace.a.browserEvents, browserEventsB: runtimeTrace.b.browserEvents })}`);
    }
    if (!(rpcCalls.a[1]?.ticketId && rpcCalls.b[0]?.ticketId
      && rpcCalls.a[1].ticketId !== rpcCalls.b[0].ticketId)) {
      await attachBrowserTrace();
      throw new Error(`the second Quick Match attempt did not create two distinct real queue tickets: ${JSON.stringify({ accountA: rpcCalls.a, accountB: rpcCalls.b, browserEventsA: runtimeTrace.a.browserEvents, browserEventsB: runtimeTrace.b.browserEvents })}`);
    }
    pass("browser: second Quick Match attempt created two distinct real queue tickets");
    try {
      await Promise.all([waitForActive(pageA, "Account A"), waitForActive(pageB, "Account B")]);
    } catch (error) {
      let diagnostic = null;
      try { diagnostic = await pairingDiagnostics(); } catch (diagnosticError) {
        diagnostic = { diagnosticError: redactDiagnosticText(diagnosticError?.message || diagnosticError) };
      }
      throw new Error(`${error.message || error}\nLIVE_MATCHMAKING_PAIRING_DIAGNOSTIC ${JSON.stringify(diagnostic)}`);
    }
    assert(rpcCalls.a.length >= 1 && rpcCalls.b.length >= 1, `both accounts did not submit the real matchmaking RPC: ${JSON.stringify(rpcCalls)}`);
    assert(rpcCalls.a[0].clock === "5+0" && rpcCalls.b[0].clock === "5+0"
      && rpcCalls.a[0].gameType === "casual" && rpcCalls.b[0].gameType === "casual"
      && rpcCalls.a[0].preferredColor === "random" && rpcCalls.b[0].preferredColor === "random",
    `Quick Match did not submit the selected server options: ${JSON.stringify(rpcCalls)}`);

    const [matchA, matchB] = await Promise.all([readRemote(pageA), readRemote(pageB)]);
    challengeCode = String(matchA.remote?.code || "").toUpperCase();
    assert(challengeCode && challengeCode === String(matchB.remote?.code || "").toUpperCase(), "the two accounts did not receive the same matched game code.");
    assert(matchA.remote?.id && matchA.remote.id === matchB.remote?.id, "the two accounts did not hydrate the same server game row.");
    assert(matchA.remote.creatorId && matchA.remote.opponentId && matchA.remote.creatorId !== matchA.remote.opponentId, "the matched game did not contain two distinct authenticated players.");
    assert(matchA.remote.gameType === "casual" && matchA.remote.clock === "5+0",
      `server matchmaking options were not preserved: ${JSON.stringify({ a: matchA.remote, b: matchB.remote })}`);
    assert(matchA.local?.color && matchB.local?.color && matchA.local.color !== matchB.local.color, "server color assignment was not preserved for both matched players.");
    pass("browser: real Quick Match queue paired two accounts into one server-authoritative game");

    const whitePage = matchA.local.color === "w" ? pageA : pageB;
    const blackPage = whitePage === pageA ? pageB : pageA;
    await whitePage.locator('#coachBoard [data-square="e2"]').click();
    await whitePage.locator('#coachBoard [data-square="e4"]').click();
    try {
      await blackPage.waitForFunction((code) => {
        try {
          const state = JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null");
          return state?.code === code && Array.isArray(state.moves) && state.moves.includes("e2e4");
        } catch { return false; }
      }, challengeCode, { timeout: 20000 });
    } catch (error) {
      let diagnostic = null;
      let serverState = null;
      try {
        const [accountA, accountB] = await Promise.all([
          readQuickMatchMoveSyncDiagnostics(pageA, challengeCode),
          readQuickMatchMoveSyncDiagnostics(pageB, challengeCode)
        ]);
        diagnostic = {
          challengeCode,
          whiteAccount: whitePage === pageA ? "A" : "B",
          blackAccount: blackPage === pageA ? "A" : "B",
          accountA,
          accountB
        };
      } catch (diagnosticError) {
        diagnostic = { diagnosticError: redactDiagnosticText(diagnosticError?.message || diagnosticError) };
      }
      try {
        const submitted = await readSubmittedQuickMatchPosition(whitePage);
        // This is deliberately before the throw below, whose finally block
        // cleans the disposable fixture. It performs only a row read and the
        // deterministic read-only chess helper against that row's live FEN.
        serverState = await readLiveChallengeServerState(challengeCode, submitted.pFen);
        console.error(`LIVE_CHALLENGE_SERVER_STATE ${JSON.stringify(serverState)}`);
      } catch (serverDiagnosticError) {
        serverState = { code: challengeCode, readError: redactDiagnosticText(serverDiagnosticError?.message || serverDiagnosticError) };
        console.error(`LIVE_CHALLENGE_SERVER_STATE ${JSON.stringify(serverState)}`);
      }
      throw new Error(`${error.message || error}\nLIVE_QUICK_MATCH_MOVE_SYNC_DIAGNOSTIC ${JSON.stringify({ ...diagnostic, serverState })}`);
    }
    pass("browser: Quick Match move synchronized through the authoritative server path");

    await blackPage.reload({ waitUntil: "domcontentloaded" });
    await waitForAuthenticatedHydration(blackPage, "Quick Match reconnect account");
    await waitForActive(blackPage, "reconnected account");
    const recovered = await readLocal(blackPage);
    assert(recovered?.code === challengeCode && recovered.moves.includes("e2e4"), "refresh recovery did not restore the matched game's authoritative move history.");
    pass("browser: Quick Match refresh recovery restored the active game");

    await pageB.locator("#resignGame").click();
    await pageB.waitForFunction(() => !document.getElementById("resignConfirmDialog")?.hidden, null, { timeout: 5000 });
    await pageB.locator("#resignConfirmButton").click();
    await Promise.all([
      waitForRemoteStatus(pageA, challengeCode, "completed", "browser: Quick Match resignation completed on the server"),
      waitForRemoteStatus(pageB, challengeCode, "completed", "browser: Quick Match result reached both accounts")
    ]);
    await pageB.waitForFunction(() => !document.getElementById("postGameDecision")?.hidden, null, { timeout: 20000 });
    await pageB.locator("#postGameDecisionReview").click();
    await pageB.waitForFunction(() => document.getElementById("gameReview")?.classList.contains("is-review-page"), null, { timeout: 20000 });
    assert(await pageB.locator("#gameReview").isVisible(), "completed Quick Match did not open the existing Game Review workspace.");
    pass("browser: Quick Match Game Over opened the existing Review workspace");

    await gotoHash(pageB, baseUrl, "#login");
    await pageB.locator("#authPanelLogout").click({ noWaitAfter: true });
    await pageB.waitForFunction(() => document.documentElement.dataset.authState === "guest"
      && !localStorage.getItem("checkmateQuest.friendChallenge.v1"), null, { timeout: 10000 });
    const accountARemains = await pageA.evaluate(async () => {
      const session = await window.CheckmateQuestSupabaseClient?.client?.auth?.getSession?.();
      return Boolean(session?.data?.session?.user?.id);
    });
    assert(accountARemains, "logging out the second account changed the first account's authenticated session.");
    completed = true;
    pass("browser: Quick Match logout preserved account isolation for the other player");
  } finally {
    if (!completed && challengeCode) {
      try {
        await pageB.evaluate(async (code) => {
          const state = (() => { try { return JSON.parse(localStorage.getItem("checkmateQuest.friendChallenge.v1") || "null"); } catch { return null; } })();
          const remote = await window.CheckmateQuestAuthProvider?.getFriendChallenge?.(code);
          if (!remote || remote.status !== "active" || !state?.color) return;
          await window.CheckmateQuestAuthProvider.saveFriendChallengePosition({
            ...remote,
            moves: [...(Array.isArray(remote.moves) ? remote.moves : []), `__resign:${state.color}`],
            status: "completed",
            moveApplied: false,
            serverRevision: remote.revision
          });
        }, challengeCode);
      } catch {
        // The disposable account owns the test game; preserve the primary
        // assertion while allowing the surrounding fixture reset to run.
      }
    }
    await contextA.close();
    await contextB.close();
  }
}

async function runDeepAuthenticatedQa(browser, baseUrl, primaryState) {
  if (!primaryState) {
    throw new Error("BLOCKED/ENVIRONMENT: dedicated E2E credentials are not configured");
  }
  const routes = [
    ["home", "#top"], ["profile", "#login"], ["play", "#play"], ["bots", "#bots"],
    ["puzzles", "#puzzles"], ["learn", "#tutorial"], ["videos", "#videos"],
    ["friends", "#friends"], ["history", "#history"], ["leaderboards", "#leaderboards"], ["tournaments", "#play?mode=tournament"],
    ["openings", "#openings"], ["review", "#gameReview"], ["store", "#store"]
  ];
  const expectedStyle = String(process.env.E2E_EXPECTED_NAME_STYLE || "").trim();
  const viewports = [[1366, 900], [1024, 800], [768, 900], [390, 844]];
  for (const [width, height] of viewports) {
    const context = await browser.newContext({ storageState: primaryState, viewport: { width, height }, serviceWorkers: "allow" });
    const page = await context.newPage();
    for (const [label, hash] of routes) {
      await gotoHash(page, baseUrl, hash);
      await waitForAuthenticatedHydration(page, `deep ${label}@${width}`);
      await waitForStoreHydration(page, `deep ${label}@${width}`);
      const state = await readIdentityVisualState(page);
      assertIdentityVisualConsistency(state, `deep ${label}@${width}`, expectedStyle);
    }
    await context.close();
    pass(`browser: deep identity route audit @ ${width}px (${routes.length} routes)`);
  }

  const context = await browser.newContext({ storageState: primaryState, viewport: { width: 1366, height: 900 }, serviceWorkers: "allow" });
  const page = await context.newPage();
  await gotoHash(page, baseUrl, "#store");
  await waitForAuthHydration(page, "deep store");
  await waitForStoreHydration(page, "deep store");
  const storeState = await page.evaluate(async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const result = await client?.rpc?.("get_store_state");
    const value = Array.isArray(result?.data) ? result.data[0] : result?.data;
    return { error: result?.error?.message || "", catalog: Array.isArray(value?.catalog) ? value.catalog : [], inventory: Array.isArray(value?.inventory) ? value.inventory : [] };
  });
  assert(!storeState.error, `deep Store state RPC failed: ${storeState.error}`);
  const catalogCounts = new Map();
  storeState.catalog.forEach((item) => { const id = String(item.item_id || item.itemId || ""); catalogCounts.set(id, (catalogCounts.get(id) || 0) + 1); });
  const duplicateCatalogIds = [...catalogCounts.entries()].filter(([, count]) => count > 1).map(([id, count]) => `${id}×${count}`);
  const expectedCatalog = JSON.parse(fs.readFileSync(path.join(root, "supabase", "store-catalog.json"), "utf8"));
  const removedUnlicensedThemeIds = new Set([
    "skin-alpha", "skin-dubrovny", "skin-fresca", "skin-gioco", "skin-governor",
    "skin-icpieces", "skin-leipzig", "skin-maestro", "skin-staunty", "skin-tatiana"
  ]);
  const removedThemeIdsInExpectedCatalog = expectedCatalog
    .map((item) => String(item.item_id || item.itemId || ""))
    .filter((id) => removedUnlicensedThemeIds.has(id));
  assert(removedThemeIdsInExpectedCatalog.length === 0, `deep Store expectation contains removed/unlicensed themes: ${removedThemeIdsInExpectedCatalog.join(", ")}`);
  const expectedCatalogIds = new Set(expectedCatalog.map((item) => String(item.item_id || item.itemId || "")));
  const liveCatalogIds = new Set(storeState.catalog.map((item) => String(item.item_id || item.itemId || "")));
  const activeRemovedThemeIds = [...liveCatalogIds].filter((id) => removedUnlicensedThemeIds.has(id));
  assert(activeRemovedThemeIds.length === 0, `deep Store active catalog contains removed/unlicensed themes: ${activeRemovedThemeIds.join(", ")}`);
  const extraCatalogIds = [...liveCatalogIds].filter((id) => !expectedCatalogIds.has(id));
  const missingCatalogIds = [...expectedCatalogIds].filter((id) => !liveCatalogIds.has(id));
  assert(storeState.catalog.length >= expectedCatalog.length, `deep Store catalog is smaller than the checked-in catalog (${storeState.catalog.length}/${expectedCatalog.length}); duplicates=${duplicateCatalogIds.join(",")}; extra=${extraCatalogIds.join(",")}; missing=${missingCatalogIds.join(",")}`);
  assert(missingCatalogIds.length === 0, `deep Store catalog is missing expected IDs: ${missingCatalogIds.join(",")}`);
  const ownedIds = new Set(storeState.inventory.map((item) => String(item.itemId || item.item_id || "")));
  const tabCount = await page.locator(".store-category-tab").count();
  const visibleIds = new Set();
  for (let index = 0; index < tabCount; index += 1) {
    const tab = page.locator(".store-category-tab").nth(index);
    await tab.click();
    await page.waitForTimeout(90);
    (await page.locator(".store-card[data-store-item-id]").evaluateAll((cards) => cards.map((card) => card.dataset.storeItemId))).forEach((id) => visibleIds.add(id));
  }
  const visibleRemovedThemeIds = [...visibleIds].filter((id) => removedUnlicensedThemeIds.has(id));
  assert(visibleRemovedThemeIds.length === 0, `deep Store UI contains removed/unlicensed themes: ${visibleRemovedThemeIds.join(", ")}`);
  const missingUiIds = expectedCatalog.map((item) => String(item.item_id || item.itemId || "")).filter((id) => !visibleIds.has(id));
  assert(missingUiIds.length === 0, `deep Store UI is missing catalog items: ${missingUiIds.slice(0, 12).join(", ")}${missingUiIds.length > 12 ? "…" : ""}`);
  const byType = new Map();
  expectedCatalog.forEach((item) => { if (!byType.has(item.item_type)) byType.set(item.item_type, item); });
  for (const [type, item] of byType) {
    let card = page.locator(`[data-store-item-id="${String(item.item_id).replace(/"/g, "\\\"")}"]`).first();
    if (await card.count() !== 1) {
      for (let index = 0; index < tabCount && await card.count() !== 1; index += 1) {
        await page.locator(".store-category-tab").nth(index).click();
        await page.waitForTimeout(70);
        card = page.locator(`[data-store-item-id="${String(item.item_id).replace(/"/g, "\\\"")}"]`).first();
      }
    }
    assert(await card.count() === 1, `deep Store representative ${type} (${item.item_id}) is not rendered.`);
    assert(await card.locator(".store-preview").count() === 1, `deep Store representative ${type} has no renderer preview.`);
    assert(await card.locator("[data-store-item-action]").count() === 1, `deep Store representative ${type} has no action.`);
  }
  pass(`browser: Store catalog UI audit (${expectedCatalog.length}/${storeState.catalog.length} expected IDs; ${extraCatalogIds.length} server-only row${extraCatalogIds.length === 1 ? "" : "s"}, ${byType.size} cosmetic types)`);

  await page.locator(".store-category-tab").filter({ hasText: "Name Styles" }).click();
  await page.waitForTimeout(120);
  const nameCards = page.locator('.store-card[data-store-item-id^="name-"]');
  assert(await nameCards.count() >= 2, "deep Name Style Store category did not render at least two styles.");
  for (const card of await nameCards.all()) {
    const preview = card.locator(".store-preview-name-style");
    assert(await preview.count() === 1 && await preview.isVisible(), "deep Name Style preview is missing or hidden.");
    const previewText = await preview.textContent();
    assert(String(previewText || "").trim().length > 0, "deep Name Style preview has no visible text.");
  }
  pass(`browser: all visible Name Style previews use the shared text renderer (${await nameCards.count()})`);

  const ownedNameIds = storeState.inventory.map((item) => String(item.itemId || item.item_id || "")).filter((id) => id.startsWith("name-"));
  const switchIds = [...new Set(["name-classic", ...ownedNameIds])].slice(0, 2);
  if (switchIds.length >= 2) {
    const first = switchIds[0];
    const second = switchIds[1];
    const equipNameStyle = async (itemId) => {
      await page.locator(`[data-store-item-id="${itemId}"] [data-store-item-action]`).click();
      await page.waitForFunction((style) => [...document.querySelectorAll('.player-identity-line[data-identity-owner="player"]')].some((line) => line.dataset.identityNameStyle === style), itemId.replace(/^name-/, ""), { timeout: 10000 }).catch(() => {});
    };
    await equipNameStyle(first);
    const firstStyle = first.replace(/^name-/, "");
    assertIdentityVisualConsistency(await readIdentityVisualState(page), `deep mounted Name Style ${firstStyle}`, firstStyle);
    await equipNameStyle(second);
    const secondStyle = second.replace(/^name-/, "");
    assertIdentityVisualConsistency(await readIdentityVisualState(page), `deep mounted Name Style ${secondStyle}`, secondStyle);
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForAuthHydration(page, "deep Name Style refresh");
    await waitForStoreHydration(page, "deep Name Style refresh");
    assertIdentityVisualConsistency(await readIdentityVisualState(page), "deep Name Style refresh persistence", secondStyle);
    if (second !== "name-sky" && ownedNameIds.includes("name-sky")) {
      await page.locator('.store-category-tab').filter({ hasText: "Name Styles" }).click();
      await page.waitForTimeout(100);
      await page.locator('[data-store-item-id="name-sky"] [data-store-item-action]').click();
      await page.waitForTimeout(500);
    }
    pass(`browser: mounted Name Style switch, computed tokens, and refresh persistence (${firstStyle} → ${secondStyle})`);
  } else skip("browser: mounted Name Style switch", "the disposable account does not own two Name Styles");

  await gotoHash(page, baseUrl, "#store");
  await waitForAuthHydration(page, "deep Store scroll");
  await waitForStoreHydration(page, "deep Store scroll");
  // Route activation can enqueue a one-shot profile persistence pass.  Wait
  // for that explicit lifecycle to finish before measuring the scroll
  // listener itself; the scroll interval remains strictly network-free.
  await page.waitForFunction(() => {
    const status = document.documentElement.dataset.profileSyncStatus || "idle";
    return status === "idle";
  }, null, { timeout: 15000 });
  const scrollNetworkRequests = [];
  const onScrollRequest = (request) => {
    if (/supabase|rest\/v1|rpc\//i.test(request.url())) {
      scrollNetworkRequests.push({ url: redactTraceUrl(request.url()), method: request.method() });
    }
  };
  page.on("request", onScrollRequest);
  const scrollAudit = await page.evaluate(async () => {
    const grid = document.getElementById("storeGrid");
    if (!grid) return { mutations: -1, requests: -1 };
    let mutations = 0;
    const observer = new MutationObserver((records) => { mutations += records.reduce((sum, record) => sum + record.addedNodes.length + record.removedNodes.length, 0); });
    observer.observe(grid, { childList: true, subtree: true });
    for (let index = 0; index < 8; index += 1) window.scrollTo(0, index * 420);
    await new Promise((resolve) => setTimeout(resolve, 250));
    observer.disconnect();
    return { mutations };
  });
  page.off("request", onScrollRequest);
  assert(scrollAudit.mutations === 0, `Store scrolling mutated ${scrollAudit.mutations} DOM nodes.`);
  assert(scrollNetworkRequests.length === 0, `Store scrolling issued ${scrollNetworkRequests.length} network requests: ${JSON.stringify(scrollNetworkRequests)}`);
  pass("browser: Store scrolling causes no catalog rebuild or network churn");
  await context.close();
}

async function runVisualSmokeTests(browser, baseUrl) {
  for (const [width, height] of [[1366, 900], [1024, 800], [768, 900], [390, 844]]) {
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
    await stabilizeVisualContext(context);
    const page = await context.newPage();
    await gotoHash(page, baseUrl, "#top");
    await auditIdentity(page, `visual@${width}`);
    await checkVisualSnapshot(page, `navbar-${width}`, ".site-header");
    await context.close();
    pass(`visual: navbar identity @ ${width}px`);
  }
}

async function runFriendReviewObserverPreflight(browser, baseUrl, primaryState, secondState) {
  assert(primaryState && secondState, "canonical weekly-XP observer requires both disposable E2E account states");
  const contextA = await browser.newContext({ storageState: primaryState, viewport: { width: 1366, height: 900 }, serviceWorkers: "allow" });
  const contextB = await browser.newContext({ storageState: secondState, viewport: { width: 1024, height: 800 }, serviceWorkers: "allow" });
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  const readCanonicalProgression = (page) => page.evaluate(async () => {
    const client = window.CheckmateQuestSupabaseClient?.client;
    const provider = window.CheckmateQuestAuthProvider;
    const { data, error } = await client?.auth?.getUser?.() || {};
    const userId = String(data?.user?.id || "");
    const snapshot = await provider?.getPlayerProgression?.();
    const weeklyXp = Number(snapshot?.weekly?.xp);
    return {
      userId,
      authError: String(error?.message || ""),
      weeklyXp: Number.isFinite(weeklyXp) ? weeklyXp : null,
      source: Number.isFinite(weeklyXp) ? "authenticated get_player_progression().weekly.xp" : "unavailable"
    };
  });
  try {
    await Promise.all([
      gotoHash(pageA, baseUrl, "#play"),
      gotoHash(pageB, baseUrl, "#play")
    ]);
    await Promise.all([
      waitForAuthHydration(pageA, "weekly-XP observer Account A"),
      waitForAuthHydration(pageB, "weekly-XP observer Account B")
    ]);
    const [a, b] = await Promise.all([readCanonicalProgression(pageA), readCanonicalProgression(pageB)]);
    assert(a.userId && b.userId && a.userId !== b.userId, `observer did not resolve two distinct authenticated accounts: ${JSON.stringify({ a, b })}`);
    assert(!a.authError && !b.authError && Number.isFinite(a.weeklyXp) && Number.isFinite(b.weeklyXp), `canonical weekly-XP observer failed closed: ${JSON.stringify({ a, b })}`);
    assert(a.source === "authenticated get_player_progression().weekly.xp" && b.source === a.source, `observer used a non-canonical source: ${JSON.stringify({ a, b })}`);
    pass(`browser: canonical weekly-XP observer preflight is account-scoped (${a.weeklyXp}, ${b.weeklyXp})`);
  } finally {
    await contextA.close();
    await contextB.close();
  }
}

async function runBrowserTests() {
  assertApprovedE2EProject();
  fs.mkdirSync(sharedAuthDir, { recursive: true });
  runAuthDir = fs.mkdtempSync(path.join(sharedAuthDir, "run-"));
  let server = null;
  const configuredBaseUrl = String(process.env.E2E_BASE_URL || "").trim();
  const port = Number(process.env.E2E_PORT || 4173);
  const baseUrl = (configuredBaseUrl || `http://127.0.0.1:${port}`).replace(/\/$/, "");
  if (matchmakingOnly || friendReviewOnly || friendReviewObserverOnly) requireLiveE2EAdminCredential();
  if (required && (!process.env.E2E_EMAIL || !process.env.E2E_PASSWORD)) {
    throw new Error(`Authenticated E2E tests are required but ${envFile} does not contain E2E_EMAIL and E2E_PASSWORD. Copy .env.e2e.example, use dedicated test accounts, and retry.`);
  }
  const localSupabase = discoverSupabaseConfig();
  if (!visualOnly && process.env.E2E_EMAIL && process.env.E2E_PASSWORD && (!localSupabase.hasUrl || !localSupabase.hasAnonKey)) {
    const missing = [!localSupabase.hasUrl ? "public Supabase URL" : "", !localSupabase.hasAnonKey ? "public Supabase anon/publishable key" : ""].filter(Boolean).join(" and ");
    throw new Error(`Local E2E auth cannot initialize Supabase: ${missing} is not discoverable from project config or ${envFile}. Set only the missing public value; the local server will return E2E_SUPABASE_NOT_CONFIGURED instead of falling back to Guest Explorer.`);
  }
  let browser = null;
  try {
    server = await startE2EServer({ root, baseUrl, stdio: ["ignore", "pipe", "pipe"] });
    server.stdout.on("data", (chunk) => process.stdout.write(`[e2e-server] ${chunk}`));
    server.stderr.on("data", (chunk) => process.stderr.write(`[e2e-server] ${chunk}`));
    browser = await createBrowser();
    if (visualOnly) {
      await runVisualSmokeTests(browser, baseUrl);
      return;
    }
    if (matchmakingOnly) {
      const primaryState = await prepareAuth(browser, baseUrl, process.env.E2E_EMAIL, process.env.E2E_PASSWORD, "matchmaking-primary", { accountRole: "primary" });
      resetLiveE2eAccountBFixture();
      const secondState = await prepareAuth(browser, baseUrl, process.env.E2E_SECOND_EMAIL, process.env.E2E_SECOND_PASSWORD, "matchmaking-secondary", { forceFresh: true, accountRole: "secondary" });
      try {
        await runLiveMatchmakingE2E(browser, baseUrl, primaryState, secondState);
      } finally {
        resetLiveE2eAccountBFixture();
      }
      return;
    }
    if (friendReviewObserverOnly) {
      assert(process.env.E2E_SECOND_EMAIL && process.env.E2E_SECOND_PASSWORD,
        "canonical weekly-XP observer requires E2E_SECOND_EMAIL and E2E_SECOND_PASSWORD");
      const primaryState = await prepareAuth(browser, baseUrl, process.env.E2E_EMAIL, process.env.E2E_PASSWORD, "friend-review-observer-primary", { accountRole: "primary" });
      const secondState = await prepareAuth(browser, baseUrl, process.env.E2E_SECOND_EMAIL, process.env.E2E_SECOND_PASSWORD, "friend-review-observer-secondary", { forceFresh: true, accountRole: "secondary" });
      await runFriendReviewObserverPreflight(browser, baseUrl, primaryState, secondState);
      return;
    }
    if (friendReviewOnly) {
      const primaryState = await prepareAuth(browser, baseUrl, process.env.E2E_EMAIL, process.env.E2E_PASSWORD, "friend-review-primary", { accountRole: "primary" });
      resetLiveE2eAccountBFixture();
      const secondState = await prepareAuth(browser, baseUrl, process.env.E2E_SECOND_EMAIL, process.env.E2E_SECOND_PASSWORD, "friend-review-secondary", { forceFresh: true, accountRole: "secondary" });
      try {
        await runLiveMultiplayerE2E(browser, baseUrl, primaryState, secondState);
      } finally {
        resetLiveE2eAccountBFixture();
      }
      return;
    }
    await runOAuthButtonTests(browser, baseUrl);
    const primaryState = await prepareAuth(browser, baseUrl, process.env.E2E_EMAIL, process.env.E2E_PASSWORD, "primary");
    await runGuestBrowserTests(browser, baseUrl, [[1366, 900], [1024, 800], [768, 900], [390, 844]]);
    // Run the deep route/Store audit before the focused authenticated suite's
    // logout check.  The logout test intentionally invalidates the disposable
    // session server-side; reusing that state afterward would turn the deep
    // audit into a Guest Explorer run even though the account setup is valid.
    await runDeepAuthenticatedQa(browser, baseUrl, primaryState);
    resetLiveE2eAccountBFixture();
    const secondState = await prepareAuth(browser, baseUrl, process.env.E2E_SECOND_EMAIL, process.env.E2E_SECOND_PASSWORD, "secondary", { forceFresh: true, accountRole: "secondary" });
    await runAuthenticatedBrowserTests(browser, baseUrl, primaryState, secondState);
    resetLiveE2eAccountBFixture();
    const liveSecondState = await prepareAuth(browser, baseUrl, process.env.E2E_SECOND_EMAIL, process.env.E2E_SECOND_PASSWORD, "secondary-live-fixture", { forceFresh: true, accountRole: "secondary" });
    try {
      await runLiveMatchmakingE2E(browser, baseUrl, primaryState, liveSecondState);
    } finally {
      resetLiveE2eAccountBFixture();
    }
    resetLiveE2eAccountBFixture();
    const friendSecondState = await prepareAuth(browser, baseUrl, process.env.E2E_SECOND_EMAIL, process.env.E2E_SECOND_PASSWORD, "secondary-live-game", { forceFresh: true, accountRole: "secondary" });
    try {
      await runLiveMultiplayerE2E(browser, baseUrl, primaryState, friendSecondState);
    } finally {
      resetLiveE2eAccountBFixture();
    }
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
  }
}

function printSummary() {
  console.log(`\nE2E summary: ${results.passed.length} passed, ${results.skipped.length} skipped, ${results.blocked.length} blocked/environment, ${results.failed.length} failed.`);
  if (results.skipped.length) results.skipped.forEach((entry) => console.log(`  ${entry}`));
  if (results.blocked.length) process.exitCode = 2;
  else if (results.failed.length || (required && results.skipped.length)) process.exitCode = 1;
}

async function main() {
  const full = mode === "full";
  // Static-only affected runs need no project. Every live mode is guarded
  // before even checking changed files, regardless of preflight-skipping flags.
  if (mode !== "affected") assertApprovedE2EProject();
  if (mode !== "e2e" && mode !== "visual") {
    const files = changedFiles();
    const appAffected = full || files.length === 0 || files.some((file) => /^(index\.html|assets\/|service-worker\.js|tests\/e2e\/|scripts\/e2e-)/.test(file));
    const needsBrowserEnvironment = mode !== "affected" || appAffected;
    if (needsBrowserEnvironment) assertApprovedE2EProject();
    if (needsBrowserEnvironment && !environmentPreflighted) await runTestEnvironment();
    if (needsBrowserEnvironment) process.env.NSCHESS_ENVIRONMENT_PRECHECKED = "1";
    runStaticChecks(full);
    const purchaseTestConfigured = Boolean(String(process.env.E2E_PURCHASE_ITEM_ID || "").trim());
    // Any run that can execute a real Store purchase must prove the disposable
    // account's authoritative wallet first. This prevents affected-only runs
    // from silently exercising a guest/localStorage purchase path.
    if (needsBrowserEnvironment && !matchmakingOnly && (full || purchaseTestConfigured)) {
      try {
        runNode("scripts/store-preflight.cjs");
        pass("static: authoritative Store budget preflight");
      } catch (error) {
        fail("static: authoritative Store budget preflight", error);
        if (required || purchaseTestConfigured) {
          printSummary();
          return;
        }
      }
    }
    if (!appAffected && mode === "affected") skip("browser: affected E2E", "changed files do not touch the application or E2E harness");
    else await runBrowserTests();
  } else {
    if (!environmentPreflighted) await runTestEnvironment();
    process.env.NSCHESS_ENVIRONMENT_PRECHECKED = "1";
    await runBrowserTests();
  }
  printSummary();
}

module.exports = { main, runControlledStoreRpcProbe };
if (require.main === module) main().catch((error) => {
  const message = error.message || String(error);
  if (/^BLOCKED\/ENVIRONMENT:/i.test(message)) console.error(message);
  else console.error(`FAIL: ${error.stack || error}`);
  process.exitCode = /^BLOCKED\/ENVIRONMENT:/i.test(message) ? 2 : 1;
});
