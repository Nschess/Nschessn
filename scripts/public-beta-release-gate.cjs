#!/usr/bin/env node
"use strict";

// Read-only release preflight for the frozen Nschess RC. It evaluates a Git
// archive of the exact accepted commit, never the caller's dirty worktree.
// Production/evidence checks are owner attestations only; this tool makes no
// network requests and never reads environment-variable values.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const RELEASE_COMMIT = "e51be2e31a815eb4ef52183bfb5a8934e18b16cb";
const repo = path.resolve(__dirname, "..");
const evidenceFields = [
  ["hostingProjectAndDomainVerified", "Owner verified the active Vercel project/team/repository, production domain and ownership, root directory, production branch, and deployment target."],
  ["productionApiSmokeVerified", "Production /api/auth-config, /api/health, /api/leaderboard, and account-delete behavior were smoke-tested."],
  ["productionSupabaseAuthVerified", "Production Supabase project identity, Site URL, redirect allowlist, and OAuth callback were checked."],
  ["productionEnvironmentVerified", "Required production environment variable names are configured in the correct scopes; server credentials remain server-only."],
  ["productionSchemaReadOnlyMatch", "Read-only production catalog, constraints, trigger, RLS, policies, function definitions, grants, and effective ACL inventory matches the release contract."],
  ["schemaCleanReplayAndUpgradeRehearsed", "A sanitized non-production rehearsal proved both clean install and upgrade from the current production schema."],
  ["migrationSequenceApproved", "A DBA approved an explicit migration sequence/reconciliation plan without automated history repair."],
  ["backupAndRestoreDrillVerified", "PITR/backup coverage and a restore drill were verified with a named recovery owner."],
  ["githubPagesSettingsVerified", "Owner verified repository Pages settings do not publish this application, or are isolated from the production origin."],
  ["ciNode24AndProtectionVerified", "Node 24 CI checks, required branch protections, and deployment-environment approvals were verified."],
  ["adminApiScopeResolved", "The unimplemented /api/admin/* routes are either intentionally disabled/unreachable or separately implemented and reviewed."],
  ["releaseScopeVersionApproved", "The product owner approved the exact release version and feature scope; the recovered ZIP is v240, the local candidate is v241, and the complete v254 source is not present in that ZIP."],
  ["thirdPartyLicensingVerified", "A human reviewer cleared shipped and referenced third-party assets for this release, including Stockfish corresponding-source obligations, asset provenance, uploader rights, and applicable terms."],
  ["releaseOwnerApprovalRecorded", "The release owner approved the deployment and rollback window."]
];

const results = [];
const preparedOverlaySha256 = Object.freeze({
  "scripts/verify-site.js": "8ccc5506fc7e74bc4ad6b9edadf18aef3af9d9dc247d22cb3e1d2e86bb04fd77",
  "scripts/build-pages.js": "591fde916c3762866bad0e866b10d36b3bbbc0e0187641cba4357b47c5ef7313",
  "scripts/check-deploy-assets.js": "9a7698686d702c6308c07a2d8bfac6ea6aaf89492ae043ac6aa7b9402290b691",
  "scripts/accessibility-regression.js": "18ffb9a09e020be29beb9fe3fcb8a2fc0a9c31926ee231e478d4f6def77a262e",
  "third-party-notices.html": "cf640eafb5781b5a014d5147c10a573a661860e0595517d7fce2dfdef6d30c27",
  "THIRD-PARTY-NOTICES.md": "32c869b857cb2f331fb88cb51214a553457c5ec162922d00e358c24276fa68c2",
  "docs/STOCKFISH-CORRESPONDING-SOURCE.md": "8d9b5451572c5676e77c1d637cc25595120211fd7ad6d0a4544297b095fbdfec",
  "docs/THIRD-PARTY-SOURCE-MANIFEST.md": "dfa90a072e9453793acebcc746aece74d085cc4745876e7019a1ee00dac20d1f",
  "docs/licenses/README.md": "2a8cf07e3ada15a3b500f5682876bab1b1f4d86e3436481ec657a87bc5f3e91f",
  "scripts/auth-logout-regression.js": "33672589173c2d88a425ad816f55a53c15551b68f02fb27479673b1c54c19f02",
  "scripts/review-fullscreen-regression.js": "9617c93fa0214bbd0822d71d54b226d1492c7023d6b0352bc0f4a0c78985d949",
  ".github/workflows/deploy-pages.yml": "d3ff851eba0fff96be56f4a84bbb218366206b148203bd85b97048c32ee1ca42",
  ".github/workflows/verify.yml": "28f7b3612531b34b546a050d4102778e59fc5e58377654ebb19b0de3ec2d50a6",
  "scripts/public-admin-beta-regression.cjs": "233ba66bb2b52633462841b9ccdc38a18501e3a3cf83210d92c55ac64ee6b4a4",
  "scripts/public-admin-beta-browser-regression.cjs": "5cb22b4cdf5d7ed30d89a74de12d8726ed8e6c84893363864079a21b5f25854c",
  "scripts/api-release-regression.cjs": "258f4a6677b0e9f85e9df6e957ac71ce0de9c534e5b8d46b038ecd320cadb9d1",
  "scripts/playwright-runtime.cjs": "77172fa4110d704bc6cb265a813b5956721a2dc9ba5d30a3daa1bd7a983afad3"
});
function record(status, name, detail) {
  results.push({ status, name, detail });
}
function printResult(result) {
  const detail = result.detail ? ` — ${result.detail}` : "";
  console.log(`${result.status.padEnd(13)} ${result.name}${detail}`);
}
function run(command, args, cwd) {
  const env = { ...process.env };
  const workspaceNodeModules = path.join(repo, "node_modules");
  if (fs.existsSync(workspaceNodeModules)) env.NODE_PATH = [workspaceNodeModules, env.NODE_PATH].filter(Boolean).join(path.delimiter);
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return {
    ok: result.status === 0,
    output: `${result.stdout || ""}${result.stderr || ""}`.trim(),
    error: result.error ? result.error.code || result.error.name : ""
  };
}
function runSnapshotScript(sourceRoot, script, args = []) {
  const absolute = path.join(sourceRoot, script);
  if (!fs.existsSync(absolute)) return { ok: false, output: `Missing committed script: ${script}` };
  return run(process.execPath, [absolute, ...args], sourceRoot);
}
function reportCommand(name, result) {
  if (result.ok) record("PASS", name, preparedCandidate
    ? "completed on the isolated release-candidate overlay archive"
    : committedCandidate
    ? "completed on an isolated archive of the exact committed candidate"
    : "completed on the exact frozen source snapshot");
  else {
    const diagnostic = tempRoot ? result.output.replaceAll(tempRoot, "<temporary-release-snapshot>") : result.output;
    record("BLOCKED", name, diagnostic.slice(0, 500) || result.error || "command failed");
  }
}
function listCommittedMigrations(sourceRoot, sourceCommit) {
  const result = run("git", ["ls-tree", "-r", "--name-only", sourceCommit, "supabase/migrations"], repo);
  if (!result.ok) return null;
  return result.output.split(/\r?\n/).filter(Boolean).filter((entry) => entry.endsWith(".sql")).map((entry) => path.posix.basename(entry));
}
function readEvidence(evidencePath) {
  if (!evidencePath) return { state: "missing", values: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(evidencePath), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { state: "invalid", values: null };
    const keys = Object.keys(parsed);
    const allowed = new Set(evidenceFields.map(([key]) => key));
    if (keys.some((key) => !allowed.has(key)) || keys.some((key) => typeof parsed[key] !== "boolean")) {
      return { state: "invalid", values: null };
    }
    return { state: "loaded", values: parsed };
  } catch (error) {
    return { state: error.code === "ENOENT" ? "missing" : "invalid", values: null };
  }
}

function replaceExactlyOnce(source, pattern, replacement, description) {
  const matches = [...source.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))];
  if (matches.length !== 1) throw new Error(`Prepared candidate overlay expected one ${description} anchor, found ${matches.length}.`);
  return source.replace(pattern, replacement);
}

function copyPreparedFile(relativePath, sourceRoot) {
  const source = path.join(repo, relativePath);
  if (!fs.existsSync(source)) throw new Error(`Prepared candidate file is missing: ${relativePath}`);
  const expectedHash = preparedOverlaySha256[relativePath];
  const normalizedContent = fs.readFileSync(source, "utf8").replace(/\r\n/g, "\n");
  const actualHash = crypto.createHash("sha256").update(normalizedContent).digest("hex");
  if (!expectedHash || actualHash !== expectedHash) {
    throw new Error(`Prepared candidate overlay does not match its reviewed content hash: ${relativePath}`);
  }
  const destination = path.join(sourceRoot, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function copyPreparedStockfishSource(sourceRoot) {
  const relativePath = "docs/licenses/vendor/stockfish-16.0.0-source.tgz";
  const source = path.join(repo, relativePath);
  if (!fs.existsSync(source)) throw new Error(`Prepared candidate file is missing: ${relativePath}`);
  const expectedIntegrity = "sha512-uu4AqsE2x0tD+SsYzZy4UtqeH4U9zDi1V8loDFDbMwCtvumGXF9j81Pg1ZmIkUgZhwQqPxQAv8IN5oy6hZa7Bw==";
  const actualIntegrity = `sha512-${crypto.createHash("sha512").update(fs.readFileSync(source)).digest("base64")}`;
  if (actualIntegrity !== expectedIntegrity) throw new Error(`Prepared candidate source archive failed its integrity check: ${relativePath}`);
  const destination = path.join(sourceRoot, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function applyPreparedCandidateOverlays(sourceRoot) {
  // Copy the reviewed, hash-pinned source, CI, and compliance overlays. Product
  // markup is patched onto the clean frozen source with exact anchors; unrelated
  // dirty hunks never enter this snapshot.
  for (const file of [
    "scripts/verify-site.js",
    "scripts/build-pages.js",
    "scripts/check-deploy-assets.js",
    "scripts/accessibility-regression.js",
    "third-party-notices.html",
    "THIRD-PARTY-NOTICES.md",
    "docs/STOCKFISH-CORRESPONDING-SOURCE.md",
    "docs/THIRD-PARTY-SOURCE-MANIFEST.md",
    "docs/licenses/README.md",
    "scripts/auth-logout-regression.js",
    "scripts/review-fullscreen-regression.js",
    ".github/workflows/deploy-pages.yml",
    ".github/workflows/verify.yml",
    "scripts/public-admin-beta-regression.cjs",
    "scripts/public-admin-beta-browser-regression.cjs",
    "scripts/api-release-regression.cjs",
    "scripts/playwright-runtime.cjs"
  ]) copyPreparedFile(file, sourceRoot);
  copyPreparedStockfishSource(sourceRoot);

  const appPath = path.join(sourceRoot, "assets", "app.js");
  let app = fs.readFileSync(appPath, "utf8");
  app = replaceExactlyOnce(app, /^\s*admin: setupAdminPanel,\r?\n/m, "", "Admin feature initializer removal");
  app = replaceExactlyOnce(app, /^\s*admin: "admin",?\r?\n/m, "", "Admin route-module removal");
  app = replaceExactlyOnce(app, /if \(cleanHash === "admin"\) return \{ tab: "admin", panel: "admin", focus: "admin" \};/, "if (cleanHash === \"admin\") return null;", "direct Admin-route rejection");
  fs.writeFileSync(appPath, app);

  const indexPath = path.join(sourceRoot, "index.html");
  let html = fs.readFileSync(indexPath, "utf8");
  html = replaceExactlyOnce(html, /(<a href="account-deletion\.html">Delete Account<\/a>)(\s*<\/nav>)/, "$1\n        <a href=\"third-party-notices.html\">Open-source notices</a>$2", "open-source notices footer link");
  html = replaceExactlyOnce(html, /<section id="admin" class="section-dark" aria-labelledby="admin-title" data-admin-panel>/, "<section id=\"admin\" class=\"section-dark\" aria-labelledby=\"admin-title\" data-admin-panel hidden>", "hidden Admin panel markup");
  html = replaceExactlyOnce(html, /<h2 id="admin-title">Admin Control Panel<\/h2>/, "<h2 id=\"admin-title\">Admin tools unavailable</h2>", "Admin placeholder heading");
  html = replaceExactlyOnce(html, /<p class="section-intro">Server-gated tools for authorized admins only\. This panel stays locked unless your backend confirms an admin session\.<\/p>/, "<p class=\"section-intro\">Administrative tools are disabled for the public beta until reviewed server-side authorization and API routes are available.</p>", "Admin availability explanation");
  fs.writeFileSync(indexPath, html);

  for (const file of ["privacy.html", "terms.html", "account-deletion.html"]) {
    const pagePath = path.join(sourceRoot, file);
    let page = fs.readFileSync(pagePath, "utf8");
    page = replaceExactlyOnce(page, /<\/footer>/, " · <a href=\"third-party-notices.html\">Open-source notices</a></footer>", `${file} notices footer link`);
    fs.writeFileSync(pagePath, page);
  }

  const packagePath = path.join(sourceRoot, "package.json");
  let packageJson = fs.readFileSync(packagePath, "utf8");
  packageJson = replaceExactlyOnce(packageJson, /("description"\s*:\s*"[^"]+"\s*,\r?\n)(\s*"scripts"\s*:)/, "$1  \"engines\": { \"node\": \"24.x\" },\n$2", "Node 24 package engine declaration");
  fs.writeFileSync(packagePath, packageJson);
  const lockPath = path.join(sourceRoot, "package-lock.json");
  let packageLock = fs.readFileSync(lockPath, "utf8");
  packageLock = replaceExactlyOnce(packageLock, /("version"\s*:\s*"[^"]+"\s*,\r?\n)(\s*"devDependencies"\s*:)/, "$1      \"engines\": { \"node\": \"24.x\" },\n$2", "Node 24 lockfile engine declaration");
  fs.writeFileSync(lockPath, packageLock);

  const currentApp = fs.readFileSync(path.join(repo, "assets", "app.js"), "utf8");
  // The dormant function definition is retained for compatibility, but neither
  // public route nor deferred initializer may make it reachable.
  if (!currentApp.includes('if (cleanHash === "admin") return null;')
      || currentApp.includes("admin: setupAdminPanel,")
      || currentApp.includes('admin: "admin"')) {
    throw new Error("Current Admin disablement does not match the reviewed exact overlay.");
  }
}

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Read-only public-beta release gate based on ${RELEASE_COMMIT}.\n\nUsage:\n  node scripts/public-beta-release-gate.cjs [--prepared-candidate | --committed-candidate] [--evidence <owner-attestation.json>]\n\n--prepared-candidate applies only the locally reviewed release overlays to an isolated archive of the frozen commit.\n--committed-candidate audits a clean Git archive of HEAD, and requires HEAD to descend from the frozen release commit.\nThe evidence file may contain only boolean fields documented in docs/PUBLIC-BETA-RELEASE-RUNBOOK.md. No secrets or credential values are accepted.`);
  process.exit(0);
}

let evidencePath = "";
let preparedCandidate = false;
let committedCandidate = false;
for (let index = 2; index < process.argv.length; index += 1) {
  if (process.argv[index] === "--evidence" && process.argv[index + 1]) {
    evidencePath = process.argv[index + 1];
    index += 1;
  } else if (process.argv[index] === "--prepared-candidate") {
    preparedCandidate = true;
  } else if (process.argv[index] === "--committed-candidate") {
    committedCandidate = true;
  } else {
    console.error(`Unknown or incomplete option: ${process.argv[index]}`);
    process.exit(2);
  }
}
if (preparedCandidate && committedCandidate) {
  console.error("Choose either --prepared-candidate or --committed-candidate, not both.");
  process.exit(2);
}

const head = run("git", ["rev-parse", "HEAD"], repo);
const actualHead = head.ok ? head.output.trim() : "";
const candidateDescendsFromRelease = actualHead && run("git", ["merge-base", "--is-ancestor", RELEASE_COMMIT, actualHead], repo).ok;
const sourceCommit = committedCandidate ? actualHead : RELEASE_COMMIT;
const sourceIdentityOk = committedCandidate
  ? Boolean(actualHead && candidateDescendsFromRelease)
  : actualHead === RELEASE_COMMIT;
record(sourceIdentityOk ? "PASS" : "BLOCKED", committedCandidate ? "Committed candidate ancestry" : "Exact frozen release commit", committedCandidate
  ? actualHead ? `candidate ${actualHead}; frozen base ancestor=${candidateDescendsFromRelease}` : "could not determine HEAD"
  : actualHead ? `expected ${RELEASE_COMMIT}; found ${actualHead}` : "could not determine HEAD");

const nodeMajor = Number(process.versions.node.split(".")[0]);
record(nodeMajor === 24 ? "PASS" : "BLOCKED", "Node.js runtime", `required major 24; current runtime is ${process.versions.node}`);

const evidence = readEvidence(evidencePath);
for (const [key, label] of evidenceFields) {
  const value = evidence.values?.[key];
  record(value === true ? "PASS" : "NOT VERIFIED", `Owner evidence: ${key}`, value === true ? label : evidence.state === "invalid" ? "Evidence file has invalid shape; accepted boolean fields only." : label);
}

let tempRoot = "";
try {
  if (!sourceIdentityOk) {
    record("BLOCKED", "Committed-source checks", committedCandidate
      ? "HEAD is not a verified descendant of the frozen release commit; no other source is substituted."
      : "HEAD is not the frozen release commit; no different commit is substituted.");
  } else {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nschess-beta-gate-"));
    const archivePath = path.join(tempRoot, "release.tar");
    const sourceRoot = path.join(tempRoot, "source");
    fs.mkdirSync(sourceRoot);
    const archiveFd = fs.openSync(archivePath, "wx");
    let archived;
    try {
      archived = spawnSync("git", ["archive", "--format=tar", sourceCommit], {
        cwd: repo,
        stdio: ["ignore", archiveFd, "pipe"],
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024
      });
    } finally {
      fs.closeSync(archiveFd);
    }
    if (archived.status !== 0) throw new Error(`Unable to create exact release snapshot (${archived.error?.code || archived.status}).`);
    const extracted = run("tar", ["-xf", archivePath, "-C", sourceRoot], repo);
    if (!extracted.ok) throw new Error(`Unable to extract exact release snapshot (${extracted.error || "tar failed"}).`);
    if (preparedCandidate) applyPreparedCandidateOverlays(sourceRoot);

    const sourceLabel = preparedCandidate || committedCandidate ? "Candidate" : "Committed";
    const verification = runSnapshotScript(sourceRoot, "scripts/verify-site.js");
    reportCommand(sourceLabel + " site verification", verification);
    const built = runSnapshotScript(sourceRoot, "scripts/build-pages.js");
    reportCommand(sourceLabel + " static build", built);
    if (built.ok) reportCommand(sourceLabel + " deploy asset audit", runSnapshotScript(sourceRoot, "scripts/check-deploy-assets.js", ["dist"]));
    else record("BLOCKED", "Committed deploy asset audit", "static build did not produce a candidate dist/ artifact");

    const apiRoot = path.join(sourceRoot, "api");
    const apiFiles = fs.existsSync(apiRoot) ? fs.readdirSync(apiRoot).filter((name) => name.endsWith(".js")).sort() : [];
    const apiSyntaxErrors = apiFiles.filter((name) => !run(process.execPath, ["--check", path.join(apiRoot, name)], sourceRoot).ok);
    record(apiFiles.length && !apiSyntaxErrors.length ? "PASS" : "BLOCKED", "API function syntax", apiSyntaxErrors.length ? `syntax failed: ${apiSyntaxErrors.join(", ")}` : `checked ${apiFiles.length} committed api/*.js files`);

    const app = fs.readFileSync(path.join(sourceRoot, "assets", "app.js"), "utf8");
    const apiDirectory = fs.existsSync(apiRoot) ? fs.readdirSync(apiRoot).filter((name) => name.endsWith(".js")).map((name) => name.replace(/\.js$/, "")) : [];
    const expectedApiRoutes = ["auth-config", "health", "leaderboard", "account-delete"];
    const missingApi = expectedApiRoutes.filter((route) => !apiDirectory.includes(route));
    record(missingApi.length ? "BLOCKED" : "PASS", "Required API function coverage", missingApi.length ? `missing handlers: ${missingApi.map((route) => `/api/${route}`).join(", ")}` : `required handlers exist: ${expectedApiRoutes.map((route) => `/api/${route}`).join(", ")}`);
    const adminRegression = runSnapshotScript(sourceRoot, "scripts/public-admin-beta-regression.cjs");
    reportCommand("Admin workflow disabled in public beta", adminRegression);
    reportCommand("Rendered Admin route is unreachable", runSnapshotScript(sourceRoot, "scripts/public-admin-beta-browser-regression.cjs"));
    const unexpectedAdminHandler = apiDirectory.some((name) => name === "admin" || name.startsWith("admin-"));
    record(adminRegression.ok && !unexpectedAdminHandler ? "PASS" : "BLOCKED", "Admin endpoint disposition", unexpectedAdminHandler ? "Unexpected generic admin handler exists; review its authorization contract." : adminRegression.ok ? "No /api/admin/* handlers; public route and handler initialization are explicitly disabled." : "Admin workflow is not proven unreachable while handlers are absent.");
    reportCommand("Mocked API behavior/security contracts", runSnapshotScript(sourceRoot, "scripts/api-release-regression.cjs"));

    const packageJson = JSON.parse(fs.readFileSync(path.join(sourceRoot, "package.json"), "utf8"));
    const packageLock = JSON.parse(fs.readFileSync(path.join(sourceRoot, "package-lock.json"), "utf8"));
    const packageNode24 = packageJson.engines?.node === "24.x"
      && packageLock.packages?.[""]?.engines?.node === "24.x";
    record(packageNode24 ? "PASS" : "BLOCKED", "Node 24 deployment declaration", packageNode24 ? "package.json and lockfile both pin Vercel/build runtime compatibility to Node 24.x" : "package.json and package-lock.json must both declare Node 24.x");

    const verifyWorkflow = fs.readFileSync(path.join(sourceRoot, ".github", "workflows", "verify.yml"), "utf8");
    const ciNode24 = /node-version:\s*24\b/.test(verifyWorkflow);
    const safetyPackageScript = packageJson.scripts?.["test:e2e-safety"] === "node scripts/e2e-safety-regression.cjs";
    const ciSafetyRegression = safetyPackageScript && /npm run test:e2e-safety/.test(verifyWorkflow);
    const socialPackageScripts = packageJson.scripts?.["test:social-search-privacy"] === "node scripts/social-search-privacy-regression.js"
      && packageJson.scripts?.["test:player-progression"] === "node scripts/player-progression-regression.js";
    const ciSocialProgression = socialPackageScripts
      && /npm run test:social-search-privacy\s*&&\s*npm run test:player-progression/.test(verifyWorkflow);
    const multiplayerPackageScript = packageJson.scripts?.["test:multiplayer"] === "node scripts/multiplayer-regression.js && node scripts/matchmaking-regression.js";
    const ciMultiplayerRegression = multiplayerPackageScript && /npm run test:multiplayer/.test(verifyWorkflow);
    const ciAdminRegression = /node scripts\/public-admin-beta-regression\.cjs/.test(verifyWorkflow);
    const ciAdminBrowserRegression = /node scripts\/public-admin-beta-browser-regression\.cjs/.test(verifyWorkflow);
    const ciApiRegression = /node scripts\/api-release-regression\.cjs/.test(verifyWorkflow);
    const ciLogoutRegression = /node scripts\/auth-logout-regression\.js/.test(verifyWorkflow);
    const ciFullscreenRegression = /node scripts\/review-fullscreen-regression\.js/.test(verifyWorkflow)
      && /playwright install --with-deps chromium/.test(verifyWorkflow);
    const accessibilityRegressionPath = path.join(sourceRoot, "scripts", "accessibility-regression.js");
    const accessibilityRegressionSource = fs.existsSync(accessibilityRegressionPath)
      ? fs.readFileSync(accessibilityRegressionPath, "utf8")
      : "";
    const accessibilityPackageScript = packageJson.scripts?.["test:accessibility"] === "node scripts/accessibility-regression.js";
    const accessibilityRegressionChecksNames = /Accessibility\.getFullAXTree/.test(accessibilityRegressionSource)
      && /interactive controls must have screen-reader names/.test(accessibilityRegressionSource)
      && /role\?\.value === "dialog"/.test(accessibilityRegressionSource)
      && /Search dialog must have an accessible name/.test(accessibilityRegressionSource)
      && /page\.on\("pageerror"/.test(accessibilityRegressionSource)
      && /uncaught browser errors/.test(accessibilityRegressionSource);
    const ciAccessibilityRegression = accessibilityPackageScript && accessibilityRegressionChecksNames
      && /npm run test:accessibility/.test(verifyWorkflow)
      && /playwright install --with-deps chromium/.test(verifyWorkflow);
    const recoveryPackageScript = packageJson.scripts?.["test:supabase-logical-recovery"] === "node scripts/supabase-logical-recovery-regression.cjs";
    const ciRecoveryRegression = recoveryPackageScript && /npm run test:supabase-logical-recovery/.test(verifyWorkflow);
    const p0SecurityPackageScripts = packageJson.scripts?.["test:security-rc77"] === "node scripts/rc77-security-regression.js"
      && packageJson.scripts?.["test:security-rc710-rpc-acl"] === "node scripts/rc710-rpc-acl-regression.cjs"
      && packageJson.scripts?.["test:security-rc710-profile-isolation"] === "node scripts/rc710-profile-isolation-regression.cjs";
    const ciP0SecurityRegression = p0SecurityPackageScripts
      && /npm run test:security-rc77\s*&&\s*npm run test:security-rc710-rpc-acl\s*&&\s*npm run test:security-rc710-profile-isolation/.test(verifyWorkflow);
    const backendCapabilityPackageScript = packageJson.scripts?.["test:backend-capabilities"] === "node scripts/backend-capability-regression.cjs";
    const backendCapabilityBrowserPackageScript = packageJson.scripts?.["test:backend-capabilities-browser"] === "node scripts/backend-capability-browser-regression.cjs";
    const ciBackendCapabilityRegression = backendCapabilityPackageScript && backendCapabilityBrowserPackageScript
      && /npm run test:backend-capabilities/.test(verifyWorkflow)
      && /npm run test:backend-capabilities-browser/.test(verifyWorkflow)
      && /playwright install --with-deps chromium/.test(verifyWorkflow);
    const signupMigrationPackageScript = packageJson.scripts?.["test:release-signup-migration"] === "node scripts/release-signup-migration-regression.cjs";
    const ciSignupMigrationRegression = signupMigrationPackageScript
      && /npm run test:release-signup-migration/.test(verifyWorkflow);
    const learningSecurityFiles = [
      "scripts/daily-puzzle-security-regression.js",
      "scripts/daily-puzzle-verifier-regression.js",
      "scripts/lesson-task-security-regression.js",
      "scripts/lesson-task-verifier-regression.js",
      "scripts/lesson-task-choice-regression.js",
      "scripts/lesson-task-capability-regression.js",
      "scripts/lesson-acceptance-runner-regression.cjs"
    ];
    const learningSecurityPackageScript = typeof packageJson.scripts?.["test:learning-security"] === "string"
      && learningSecurityFiles.every((file) => packageJson.scripts["test:learning-security"].includes(file));
    const ciLearningSecurity = learningSecurityPackageScript && /npm run test:learning-security/.test(verifyWorkflow);
    const dailyLoopPackageScript = packageJson.scripts?.["test:daily-loop"] === "node scripts/daily-loop-regression.js";
    const ciDailyLoopRegression = dailyLoopPackageScript && /npm run test:daily-loop/.test(verifyWorkflow);
    const trainingHubBrowserPath = path.join(sourceRoot, "scripts", "training-hub-browser-e2e.cjs");
    const trainingHubBrowserSource = fs.existsSync(trainingHubBrowserPath)
      ? fs.readFileSync(trainingHubBrowserPath, "utf8")
      : "";
    const trainingHubPackageScript = packageJson.scripts?.["test:training-hub-browser"] === "node scripts/training-hub-browser-e2e.cjs --scope=all";
    const trainingHubPageErrorsFailTheTest = /page\.on\("pageerror"/.test(trainingHubBrowserSource)
      && /assert\.deepEqual\(pageErrors, \[\], `Uncaught browser errors during Training Hub acceptance:/.test(trainingHubBrowserSource);
    const trainingHubFixtureIsCredentialFree = /E2E_SUPABASE_URL:\s*""/.test(trainingHubBrowserSource)
      && /E2E_SUPABASE_ANON_KEY:\s*""/.test(trainingHubBrowserSource)
      && /context\.route\("https:\/\/\*\*\/\*"/.test(trainingHubBrowserSource)
      && /return route\.abort\(\)/.test(trainingHubBrowserSource);
    const ciTrainingHubBrowser = trainingHubPackageScript && trainingHubFixtureIsCredentialFree
      && trainingHubPageErrorsFailTheTest
      && /npm run test:training-hub-browser/.test(verifyWorkflow)
      && /playwright install --with-deps chromium/.test(verifyWorkflow);
    const dailyPuzzleFixtureBrowserPath = path.join(sourceRoot, "scripts", "daily-puzzle-fixture-browser-e2e.cjs");
    const dailyPuzzleFixtureBrowserSource = fs.existsSync(dailyPuzzleFixtureBrowserPath)
      ? fs.readFileSync(dailyPuzzleFixtureBrowserPath, "utf8")
      : "";
    const dailyPuzzleFixtureBrowserPackageScript = packageJson.scripts?.["test:daily-puzzle-fixture-browser"]
      === "node scripts/daily-puzzle-fixture-browser-e2e.cjs";
    const dailyPuzzleFixtureBrowserIsSafe = /E2E_SUPABASE_URL:\s*""/.test(dailyPuzzleFixtureBrowserSource)
      && /E2E_SUPABASE_ANON_KEY:\s*""/.test(dailyPuzzleFixtureBrowserSource)
      && /context\.route\("https:\/\/\*\*\/\*"/.test(dailyPuzzleFixtureBrowserSource)
      && /return route\.abort\(\)/.test(dailyPuzzleFixtureBrowserSource)
      && /page\.on\("pageerror"/.test(dailyPuzzleFixtureBrowserSource)
      && /assert\.deepEqual\(pageErrors, \[\], `Daily Puzzle browser acceptance raised uncaught JavaScript errors:/.test(dailyPuzzleFixtureBrowserSource)
      && /PASS rejected move visibly restores the confirmed board/.test(dailyPuzzleFixtureBrowserSource)
      && /PASS move request error restores the server position and tells the user it was not confirmed/.test(dailyPuzzleFixtureBrowserSource)
      && /failNextSubmission/.test(dailyPuzzleFixtureBrowserSource)
      && /failNextDailyRead/.test(dailyPuzzleFixtureBrowserSource)
      && /PASS failed Daily refresh shows an unavailable state and retry reconnects/.test(dailyPuzzleFixtureBrowserSource)
      && /recoveryFeedback: revisionConflict/.test(app)
      && /recoveryFeedback && !response\.completed/.test(app)
      && /PASS correct move completes once/.test(dailyPuzzleFixtureBrowserSource)
      && /rejectedBoard\.f7\.endsWith\(":wq"\)/.test(dailyPuzzleFixtureBrowserSource)
      && /completedBoard\.g7\.endsWith\(":wq"\)/.test(dailyPuzzleFixtureBrowserSource)
      && /PASS A→B switch/.test(dailyPuzzleFixtureBrowserSource)
      && /PASS B→A switch/.test(dailyPuzzleFixtureBrowserSource)
      && /hasTouch:\s*true/.test(dailyPuzzleFixtureBrowserSource)
      && /async function playUciByKeyboard/.test(dailyPuzzleFixtureBrowserSource)
      && /async function playUciByTouch/.test(dailyPuzzleFixtureBrowserSource)
      && /geometry\.pageWidth <= viewport\.width \+ 1/.test(dailyPuzzleFixtureBrowserSource)
      && /geometry\.retry\.width >= 43\.5 && geometry\.retry\.height >= 43\.5/.test(dailyPuzzleFixtureBrowserSource)
      && /holdNextSubmission/.test(dailyPuzzleFixtureBrowserSource)
      && /releasePendingSubmission/.test(dailyPuzzleFixtureBrowserSource)
      && /late Account B completion must not repaint Account A's canonical XP/.test(dailyPuzzleFixtureBrowserSource)
      && /PASS delayed B completion response cannot repaint A/.test(dailyPuzzleFixtureBrowserSource)
      && /keyboard completion and touch rejection work/.test(dailyPuzzleFixtureBrowserSource);
    const ciDailyPuzzleFixtureBrowser = dailyPuzzleFixtureBrowserPackageScript && dailyPuzzleFixtureBrowserIsSafe
      && /npm run test:daily-puzzle-fixture-browser/.test(verifyWorkflow)
      && /playwright install --with-deps chromium/.test(verifyWorkflow);
    const ciSiteBuildAssets = /node scripts\/verify-site\.js/.test(verifyWorkflow)
      && /node scripts\/build-pages\.js/.test(verifyWorkflow)
      && /node scripts\/check-deploy-assets\.js dist/.test(verifyWorkflow);
    const avoidsDuplicateFixturePreflight = /node scripts\/e2e-runner\.cjs matchmaking --required --environment-preflighted/.test(verifyWorkflow)
      && !/npm run test:matchmaking-live/.test(verifyWorkflow);
    const offlineCiContracts = ciSafetyRegression && ciSocialProgression && ciMultiplayerRegression
      && ciAdminRegression && ciAdminBrowserRegression && ciApiRegression && ciLogoutRegression
      && ciFullscreenRegression && ciAccessibilityRegression && ciTrainingHubBrowser && ciDailyPuzzleFixtureBrowser
      && ciRecoveryRegression && ciP0SecurityRegression && ciBackendCapabilityRegression && ciSignupMigrationRegression && ciLearningSecurity && ciDailyLoopRegression && ciSiteBuildAssets;
    record(ciNode24 && offlineCiContracts && avoidsDuplicateFixturePreflight ? "PASS" : "BLOCKED", "CI release contracts", "Node 24=" + ciNode24 + "; safety/social/progression/multiplayer=" + (ciSafetyRegression && ciSocialProgression && ciMultiplayerRegression) + "; P0 profile/RPC containment=" + ciP0SecurityRegression + "; unrehearsed backend RPCs fail closed=" + ciBackendCapabilityRegression + "; containment-gated signup repair=" + ciSignupMigrationRegression + "; Admin/API/logout/fullscreen=" + (ciAdminRegression && ciAdminBrowserRegression && ciApiRegression && ciLogoutRegression && ciFullscreenRegression) + "; accessible names/touch/no uncaught page errors=" + ciAccessibilityRegression + "; credential-free Training Hub/no uncaught page errors=" + ciTrainingHubBrowser + "; credential-free Daily Puzzle rejection/completion/account isolation/no uncaught page errors=" + ciDailyPuzzleFixtureBrowser + "; recovery safety=" + ciRecoveryRegression + "; Daily Puzzle/lesson security=" + ciLearningSecurity + "; adaptive Daily Training Hub=" + ciDailyLoopRegression + "; site/build/assets=" + ciSiteBuildAssets + "; live job reuses its one guarded preflight=" + avoidsDuplicateFixturePreflight);

    const helper = fs.readFileSync(path.join(apiRoot, "_supabase.js"), "utf8");
    const authConfig = fs.readFileSync(path.join(apiRoot, "auth-config.js"), "utf8");
    const requiredEnv = ["SUPABASE_URL", "AUTH_SITE_URL", "AUTH_REDIRECT_ORIGINS"];
    const envFound = requiredEnv.filter((name) => helper.includes(`process.env.${name}`));
    const publicKeyContract = /process\.env\.SUPABASE_PUBLISHABLE_KEY[\s\S]{0,100}process\.env\.SUPABASE_ANON_KEY/.test(helper);
    const serviceKeyContract = /process\.env\.SUPABASE_SECRET_KEY/.test(helper) || /process\.env\.SUPABASE_SERVICE_ROLE_KEY/.test(helper);
    const serviceCredInBrowser = /SUPABASE_(?:SECRET_KEY|SERVICE_ROLE_KEY)/.test(app);
    const authNoStore = /Cache-Control",\s*"no-store"/.test(authConfig);
    const envContractOk = envFound.length === requiredEnv.length && publicKeyContract && serviceKeyContract && !serviceCredInBrowser && authNoStore;
    record(envContractOk ? "PASS" : "BLOCKED", "Environment contract shape", `verified required names ${envFound.join(", ")}; public-key alias contract=${publicKeyContract}; server-key contract=${serviceKeyContract}; values were not read; auth-config no-store=${authNoStore}; server credential referenced in browser=${serviceCredInBrowser}`);

    const pagesWorkflow = fs.readFileSync(path.join(sourceRoot, ".github", "workflows", "deploy-pages.yml"), "utf8");
    const pagesBuild = fs.readFileSync(path.join(sourceRoot, "scripts", "build-pages.js"), "utf8");
    const pagesDeploysOnMain = /branches:\s*\[main, master\]/.test(pagesWorkflow);
    const pagesOmitsApi = /"assets"/.test(pagesBuild) && !/"api"/.test(pagesBuild);
    const vercelConfigPresent = fs.existsSync(path.join(sourceRoot, "vercel.json"));
    const pagesActionDeploys = /uses:\s*actions\/(?:deploy-pages|upload-pages-artifact)@/i.test(pagesWorkflow);
    const pagesPermissions = /pages:\s*write|id-token:\s*write/.test(pagesWorkflow);
    const pagesConflict = pagesActionDeploys || pagesPermissions;
    record(pagesConflict ? "BLOCKED" : "PASS", "GitHub Pages static-deploy prevention", `push verification=${pagesDeploysOnMain}; deploy/upload action=${pagesActionDeploys}; Pages write permissions=${pagesPermissions}; static build includes api/=${!pagesOmitsApi}; Vercel config present=${vercelConfigPresent}`);
    const migrations = listCommittedMigrations(sourceRoot, sourceCommit) || [];
    const versionGroups = new Map();
    for (const name of migrations) {
      const version = name.match(/^(\d{8,14})_/ )?.[1];
      if (version) versionGroups.set(version, [...(versionGroups.get(version) || []), name]);
    }
    const duplicates = [...versionGroups.entries()].filter(([, files]) => files.length > 1).map(([version, files]) => `${version} (${files.length})`);
    const reachesLatest = migrations.some((name) => name.startsWith("20261024_"));
    record(reachesLatest ? "PASS" : "BLOCKED", "Committed migration inventory", `migration files through 20261024=${reachesLatest}; duplicate prefixes=${duplicates.join(", ") || "none"}; automated CLI apply/history repair is prohibited`);
    const worktree = run("git", ["status", "--porcelain", "--untracked-files=all"], repo);
    // Prefer the manifest inside the exact source archive. Prepared-candidate
    // mode may fall back to the locally reviewed manifest because it is not
    // part of the frozen base; committed-candidate mode must not read dirty
    // worktree content to satisfy the check.
    let schemaManifestPath = path.join(sourceRoot, "docs", "PRODUCTION-SCHEMA-COMPATIBILITY.md");
    if (!fs.existsSync(schemaManifestPath) && preparedCandidate) {
      schemaManifestPath = path.join(repo, "docs", "PRODUCTION-SCHEMA-COMPATIBILITY.md");
    }
    if (fs.existsSync(schemaManifestPath)) {
      const schemaManifest = fs.readFileSync(schemaManifestPath, "utf8");
      const missingFromManifest = migrations.filter((name) => !schemaManifest.includes(`\`${name}\``));
      const sequenceRows = [...schemaManifest.matchAll(/^\|\s*(\d+)\s*\|\s*`([^`]+\.sql)`\s*\|/gm)]
        .map((match) => ({ order: Number(match[1]), file: match[2] }));
      const sequenceFiles = sequenceRows.map((row) => row.file);
      const sequenceIsContiguous = sequenceRows.every((row, index) => row.order === index + 1);
      const sequenceIsUnique = new Set(sequenceFiles).size === sequenceFiles.length;
      const sequenceMatchesInventory = sequenceFiles.length === migrations.length
        && migrations.every((name) => sequenceFiles.includes(name));
      const untrackedP0Migrations = worktree.ok
        ? worktree.output.split(/\r?\n/).filter((line) => /^\?\?\s+supabase\/migrations\/20260914_phase5_p0_.*\.sql$/i.test(line)).map((line) => path.posix.basename(line.slice(3).replace(/\\/g, "/")))
        : [];
      const excludedUntrackedP0 = untrackedP0Migrations.every((name) => !sequenceFiles.includes(name));
      const sequenceDocumented = /Explicit forward-only execution sequence/.test(schemaManifest)
        && /duplicate-version reconciliation rule/i.test(schemaManifest);
      const manifestValid = !missingFromManifest.length && sequenceDocumented && sequenceIsContiguous
        && sequenceIsUnique && sequenceMatchesInventory && excludedUntrackedP0;
      const manifestDetail = missingFromManifest.length
        ? `committed migration files not named in the local operator manifest: ${missingFromManifest.join(", ")}`
        : !sequenceDocumented
        ? "Manifest must explicitly document forward-only order and duplicate-version reconciliation."
        : !sequenceIsContiguous || !sequenceIsUnique || !sequenceMatchesInventory
        ? `numbered sequence mismatch: rows=${sequenceRows.length}/${migrations.length}, contiguous=${sequenceIsContiguous}, unique=${sequenceIsUnique}, inventoryMatch=${sequenceMatchesInventory}`
        : !excludedUntrackedP0
        ? "An untracked Phase 5 P0 migration appears in the committed-candidate execution sequence."
        : `numbered sequence contains all ${sequenceFiles.length} committed migration files exactly once; ${untrackedP0Migrations.length} untracked P0 file(s) excluded; duplicate groups=${duplicates.join(", ") || "none"}`;
      record(manifestValid ? "PASS" : "BLOCKED", "Migration manifest completeness and order", manifestDetail);
    } else {
      record("BLOCKED", "Migration manifest completeness", "PRODUCTION-SCHEMA-COMPATIBILITY.md is missing from the local operator review set");
    }

    const untrackedMigrations = worktree.ok
      ? worktree.output.split(/\r?\n/).filter((line) => /^\?\?\s+supabase\/migrations\//.test(line)).map((line) => path.posix.basename(line.slice(3).replace(/\\/g, "/")))
      : [];
      record(worktree.ok ? "PASS" : "BLOCKED", "Dirty-worktree isolation", worktree.ok ? `source checks used only git archive of ${sourceCommit}; excluded ${untrackedMigrations.length} untracked migration file(s)${untrackedMigrations.length ? ` (${untrackedMigrations.join(", ")})` : ""}` : "could not confirm the working-tree snapshot was kept out of checks");
  }
} catch (error) {
  record("BLOCKED", "Exact committed snapshot validation", error.message || "snapshot validation failed");
} finally {
  if (tempRoot) {
    const tempBase = path.resolve(os.tmpdir());
    const target = path.resolve(tempRoot);
    if (target.startsWith(`${tempBase}${path.sep}`) && path.basename(target).startsWith("nschess-beta-gate-")) {
      fs.rmSync(target, { recursive: true, force: true });
    } else {
      record("BLOCKED", "Temporary snapshot cleanup", "refused cleanup because target was outside this run's generated temp directory");
    }
  }
}

console.log(`\nPublic Beta release gate — ${sourceCommit || RELEASE_COMMIT}`);
for (const result of results) printResult(result);
const blocked = results.filter((result) => result.status === "BLOCKED").length;
const notVerified = results.filter((result) => result.status === "NOT VERIFIED").length;
console.log(`\nSUMMARY ${blocked ? "BLOCKED" : notVerified ? "NOT VERIFIED" : "PASS"}: ${blocked} blocked, ${notVerified} external/owner evidence items not verified.`);
if (blocked || notVerified) process.exitCode = 1;
