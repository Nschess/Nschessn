#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const project = "nschess";
const expectedRoot = String.raw`C:\Users\palo\Desktop\Nschessn`;
const root = path.resolve(__dirname, "..");
const required = [
  "package.json",
  "index.html",
  "service-worker.js",
  "scripts/build-pages.js",
];
const outputs = [".", "dist", "e2e-artifacts", "releases"];

function fail(message) {
  console.error(`WORKSPACE GUARD REJECTED: ${message}`);
  process.exit(2);
}

function physical(target) {
  let probe = path.resolve(target);
  const tail = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) fail(`cannot resolve path: ${target}`);
    tail.unshift(path.basename(probe));
    probe = parent;
  }
  return path.resolve(fs.realpathSync.native(probe), ...tail);
}

function inside(base, candidate) {
  const relative = path.relative(base, candidate);
  return relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

const args = process.argv.slice(2);
function value(flag) {
  const at = args.indexOf(flag);
  return at < 0 ? null : (args[at + 1] || null);
}

if (value("--project") !== project) fail(`expected --project ${project}`);
const declaredRoot = physical(expectedRoot);
const scriptRoot = physical(root);
if (scriptRoot.toLowerCase() !== declaredRoot.toLowerCase()) {
  fail(`script is in ${scriptRoot}; expected ${declaredRoot}`);
}
const cwd = physical(process.cwd());
if (cwd.toLowerCase() !== declaredRoot.toLowerCase()) {
  fail(`current directory is ${cwd}; start from ${declaredRoot}`);
}

for (const marker of required) {
  if (!fs.existsSync(path.join(declaredRoot, marker))) fail(`missing NsChess marker: ${marker}`);
}
const packageInfo = JSON.parse(fs.readFileSync(path.join(declaredRoot, "package.json"), "utf8"));
if (packageInfo.name !== "nschess-e2e") fail(`unexpected package identity: ${packageInfo.name}`);
const gitRoot = execFileSync("git", ["-C", declaredRoot, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
if (physical(gitRoot).toLowerCase() !== declaredRoot.toLowerCase()) fail(`Git root is ${gitRoot}`);

const outputArg = value("--output");
if (!outputArg) fail("supply a project-relative --output directory");
if (path.isAbsolute(outputArg)) fail("--output must be project-relative");
const output = path.resolve(declaredRoot, outputArg);
if (!inside(declaredRoot, output)) fail(`output escapes the NsChess workspace: ${outputArg}`);
const relativeOutput = path.relative(declaredRoot, output).split(path.sep).join("\\").toLowerCase() || ".";
if (!outputs.some((allowed) => relativeOutput === allowed || relativeOutput.startsWith(`${allowed}\\`))) {
  fail(`output is not an approved NsChess output area: ${outputArg}`);
}
const resolvedOutput = physical(output);
if (!inside(declaredRoot, resolvedOutput)) fail(`resolved output escapes through a symlink or junction: ${outputArg}`);

console.log(`WORKSPACE GUARD PASS: NsChess at ${declaredRoot}; output ${relativeOutput}; Git root verified.`);
