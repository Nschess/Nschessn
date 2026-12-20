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
  const browserRoots = [
    path.join(root, "node_modules", "playwright-core", ".local-browsers"),
    path.join(root, "e2e-artifacts", "playwright-browsers")
  ];
  const executableName = process.platform === "win32" ? "chrome.exe" : "chrome";
  return browserRoots.flatMap((browserRoot) => {
    if (!fs.existsSync(browserRoot)) return [];
    return fs.readdirSync(browserRoot, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name === executableName)
      .map((entry) => path.join(entry.parentPath || entry.path, entry.name))
      .filter((candidate) => isInside(root, path.resolve(candidate)) && fs.existsSync(candidate));
  });
}

function workspaceRuntimeDirectories(workspaceRoot = process.cwd()) {
  const root = path.resolve(workspaceRoot);
  const directories = {
    browsers: path.join(root, "e2e-artifacts", "playwright-browsers"),
    profiles: path.join(root, "e2e-artifacts", "playwright-profiles"),
    cache: path.join(root, "e2e-artifacts", "playwright-cache")
  };
  Object.values(directories).forEach((directory) => {
    fs.mkdirSync(directory, { recursive: true });
    if (!isInside(root, directory)) {
      throw new Error(`BLOCKED/WORKSPACE_BROWSER: Browser runtime directory escapes the workspace: ${directory}`);
    }
  });
  return directories;
}

function workspaceBrowserEnvironment(workspaceRoot = process.cwd(), suppliedEnvironment = {}) {
  const directories = workspaceRuntimeDirectories(workspaceRoot);
  return {
    ...process.env,
    ...suppliedEnvironment,
    PLAYWRIGHT_BROWSERS_PATH: directories.browsers,
    TMP: directories.profiles,
    TEMP: directories.profiles,
    TMPDIR: directories.profiles,
    XDG_CACHE_HOME: directories.cache
  };
}

function workspaceBrowserLaunchArgs(workspaceRoot = process.cwd(), suppliedArgs = []) {
  const directories = workspaceRuntimeDirectories(workspaceRoot);
  const args = Array.isArray(suppliedArgs) ? suppliedArgs.filter((arg) => !String(arg).startsWith("--disk-cache-dir=")) : [];
  return [
    ...args,
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-sync",
    "--no-default-browser-check",
    "--no-first-run",
    `--disk-cache-dir=${directories.cache}`
  ];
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
  return chromium.launch({
    ...options,
    headless: true,
    executablePath,
    env: workspaceBrowserEnvironment(workspaceRoot, options.env),
    args: workspaceBrowserLaunchArgs(workspaceRoot, options.args)
  });
}

module.exports = { launchChromium, workspaceBrowserEnvironment, workspaceBrowserLaunchArgs, workspaceChromiumCandidates, workspaceRuntimeDirectories };
