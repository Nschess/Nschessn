"use strict";

const fs = require("node:fs");

function systemChromiumCandidates() {
  if (process.platform === "win32") {
    return [
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
    ].filter(Boolean);
  }
  if (process.platform === "darwin") {
    return [
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    ].filter(Boolean);
  }
  return [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
}

async function launchChromium(chromium, options = { headless: true }) {
  try {
    return await chromium.launch(options);
  } catch (error) {
    const missingManagedExecutable = /Executable doesn't exist|Please run the following command to download new browsers/i.test(String(error?.message || error));
    if (!missingManagedExecutable) throw error;
    const fallback = systemChromiumCandidates().find((candidate) => fs.existsSync(candidate));
    if (!fallback) throw error;
    return chromium.launch({ ...options, executablePath: fallback });
  }
}

module.exports = { launchChromium, systemChromiumCandidates };
