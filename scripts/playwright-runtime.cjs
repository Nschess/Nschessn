"use strict";

const fs = require("node:fs");
const path = require("node:path");

function isInside(root, candidate) {
  let resolvedRoot;
  let resolvedCandidate;
  try {
    resolvedRoot = fs.realpathSync(root);
    resolvedCandidate = fs.realpathSync(candidate);
  } catch {
    return false;
  }
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  return Boolean(relative) && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

function workspaceChromiumCandidates(workspaceRoot = process.cwd()) {
  const root = path.resolve(workspaceRoot);
  const browserRoot = path.join(root, "node_modules", "playwright-core", ".local-browsers");
  if (!fs.existsSync(browserRoot)) return [];
  const executableName = process.platform === "win32" ? "chrome.exe" : "chrome";
  return fs.readdirSync(browserRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === executableName)
    .map((entry) => path.join(entry.parentPath || entry.path, entry.name))
    .filter((candidate) => isInside(root, path.resolve(candidate)) && fs.existsSync(candidate));
}

async function launchChromium(chromium, options = { headless: true }) {
  const workspaceRoot = path.resolve(process.cwd());
  const explicit = String(process.env.NSCHESS_PLAYWRIGHT_EXECUTABLE || "").trim();
  const candidates = [
    ...(explicit && isInside(workspaceRoot, path.resolve(explicit)) ? [path.resolve(explicit)] : []),
    ...workspaceChromiumCandidates(workspaceRoot)
  ];
  const executablePath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executablePath) {
    const error = new Error("BLOCKED/WORKSPACE_BROWSER: No workspace-contained Playwright Chromium executable is available. System browsers and external browser caches are intentionally forbidden.");
    error.code = "WORKSPACE_BROWSER_UNAVAILABLE";
    throw error;
  }
  return chromium.launch({ ...options, executablePath });
}

module.exports = { launchChromium, workspaceChromiumCandidates };
