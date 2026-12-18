/* Enforces the repository-only browser boundary in AGENTS.md. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "playwright-runtime.cjs"), "utf8");

assert.match(source, /"node_modules", "playwright-core", "\.local-browsers"/, "Browser lookup must remain inside the workspace dependency tree.");
assert.match(source, /fs\.realpathSync\(root\)[\s\S]*?fs\.realpathSync\(candidate\)/, "Browser paths must resolve symlinks before the workspace boundary check.");
assert.match(source, /WORKSPACE_BROWSER_UNAVAILABLE/, "Missing local browsers must fail closed with an actionable boundary error.");
assert.doesNotMatch(source, /Microsoft\\\\Edge|Google\\\\Chrome|\/usr\/bin\/chromium|PLAYWRIGHT_CHROMIUM_EXECUTABLE/, "System browser fallbacks are forbidden.");
assert.doesNotMatch(source, /chromium\.launch\(options\)/, "The helper must not defer executable selection to Playwright's external cache.");

console.log("PASS Playwright runtime boundary: workspace-contained browsers only; no system fallback");
