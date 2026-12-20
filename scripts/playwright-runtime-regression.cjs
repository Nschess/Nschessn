/* Enforces the repository-only browser boundary in AGENTS.md. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "playwright-runtime.cjs"), "utf8");
const { workspaceBrowserEnvironment, workspaceBrowserLaunchArgs, workspaceRuntimeDirectories } = require("./playwright-runtime.cjs");

assert.match(source, /"node_modules", "playwright-core", "\.local-browsers"/, "Browser lookup must support a workspace dependency tree.");
assert.match(source, /"e2e-artifacts", "playwright-browsers"/, "Downloaded browser binaries must stay inside an ignored workspace artifact directory.");
assert.match(source, /fs\.realpathSync\(root\)[\s\S]*?fs\.realpathSync\(candidate\)/, "Browser paths must resolve symlinks before the workspace boundary check.");
assert.match(source, /WORKSPACE_BROWSER_UNAVAILABLE/, "Missing local browsers must fail closed with an actionable boundary error.");
assert.doesNotMatch(source, /Microsoft\\\\Edge|Google\\\\Chrome|\/usr\/bin\/chromium|PLAYWRIGHT_CHROMIUM_EXECUTABLE/, "System browser fallbacks are forbidden.");
assert.doesNotMatch(source, /chromium\.launch\(options\)/, "The helper must not defer executable selection to Playwright's external cache.");

const runtimeDirectories = workspaceRuntimeDirectories(path.resolve(__dirname, ".."));
const environment = workspaceBrowserEnvironment(path.resolve(__dirname, ".."), { TEMP: "outside-workspace" });
Object.values(runtimeDirectories).forEach((directory) => {
  assert.ok(path.relative(path.resolve(__dirname, ".."), directory) && !path.relative(path.resolve(__dirname, ".."), directory).startsWith(".."),
    `Browser runtime directory escaped the workspace: ${directory}`);
});
assert.equal(environment.PLAYWRIGHT_BROWSERS_PATH, runtimeDirectories.browsers, "Browser download path must be fixed inside the workspace.");
assert.equal(environment.TEMP, runtimeDirectories.profiles, "Temporary browser profiles must not inherit external paths.");
assert.equal(environment.TMP, runtimeDirectories.profiles, "Temporary browser profiles must not inherit external paths.");
assert.equal(environment.TMPDIR, runtimeDirectories.profiles, "Temporary browser profiles must not inherit external paths.");
assert.equal(environment.XDG_CACHE_HOME, runtimeDirectories.cache, "Browser cache must be fixed inside the workspace.");
const launchArgs = workspaceBrowserLaunchArgs(path.resolve(__dirname, ".."), ["--disk-cache-dir=outside-workspace"]);
assert(launchArgs.includes(`--disk-cache-dir=${runtimeDirectories.cache}`), "Browser disk cache must be fixed inside the workspace.");
assert(!launchArgs.includes("--disk-cache-dir=outside-workspace"), "Caller-supplied external cache locations must be discarded.");
assert.match(source, /headless: true/, "The shared launcher must enforce headless-only execution.");

const directLaunchers = fs.readdirSync(__dirname, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(?:cjs|js)$/.test(entry.name) && entry.name !== "playwright-runtime.cjs")
  .map((entry) => path.join(entry.parentPath || entry.path, entry.name))
  .filter((file) => /\bchromium\.launch\s*\(/.test(fs.readFileSync(file, "utf8")));
assert.deepEqual(directLaunchers, [], `Browser tests must use the workspace-only launcher: ${directLaunchers.join(", ")}`);

console.log("PASS Playwright runtime boundary: workspace-contained browsers, profiles, and caches only; no system fallback");
