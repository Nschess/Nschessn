"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
const identityMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260921_daily_puzzle_trust_boundary.sql"), "utf8");
const foundationMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260925_interactive_lesson_task_foundation.sql"), "utf8");
const phaseAMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260926_interactive_lesson_capabilities_pawn.sql"), "utf8");
const correctionMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260927_block_generic_verified_lesson_settlement.sql"), "utf8");
const hardeningMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260928_lesson_capability_task_fk.sql"), "utf8");
const waveMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260929_interactive_lesson_wave_opening.sql"), "utf8");
const reciprocalGuardMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260930_lesson_task_capability_enable_guard.sql"), "utf8");
const expansionMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20261001_interactive_lesson_wave_expansion.sql"), "utf8");
const choiceMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20261002_interactive_lesson_choice_verifier.sql"), "utf8");
const { loadVerifiedLessonFixtures, loadChoiceLessonFixtures } = require("./lesson-task-fixtures.cjs");
const { validateCatalog } = require("./lesson-task-fixture-data.cjs");

function supportedIdsFromClient() {
  const core = app.match(/const beginnerTutorialLessons = \[([\s\S]*?)\r?\n\s*\];\r?\n\s*function expandCoreBeginnerTutorialMoves/);
  const pack = app.match(/function buildBeginnerTutorialPack\(\) \{[\s\S]*?const seed = \[([\s\S]*?)\r?\n\s*\];\r?\n\s*return seed\.map/);
  assert(core && pack, "could not extract the production lesson catalog");
  const coreIds = [...core[1].matchAll(/\{ id: "([^"]+)"/g)].map((match) => match[1]);
  const packIds = [...pack[1].matchAll(/^\s*\["([^"]+)"/gm)].map((match) => `beginner-quest-${match[1]}`);
  return [...coreIds, ...packIds];
}

function valuesBetween(source, startNeedle, endNeedle, pattern) {
  const start = source.indexOf(startNeedle);
  const end = source.indexOf(endNeedle, start);
  assert(start >= 0 && end > start, `missing ${startNeedle}`);
  return [...source.slice(start, end).matchAll(pattern)];
}

const clientIds = supportedIdsFromClient();
const identityRows = valuesBetween(
  identityMigration,
  "insert into private.player_progression_lesson_catalog",
  "on conflict (lesson_id) do nothing;",
  /\('([^']+)'\)/g
).map((match) => match[1]);
const capabilityRows = valuesBetween(
  phaseAMigration,
  "insert into private.lesson_verification_capabilities",
  "on conflict (lesson_id) do update",
  /\('([^']+)',\s*'(server_verified_move|practice_only)',\s*(null|\d+)\)/g
).map((match) => ({ id: match[1], mode: match[2], version: match[3] === "null" ? null : Number(match[3]) }));
const capabilities = new Map(capabilityRows.map((row) => [row.id, row]));
const expansionIds = [...loadVerifiedLessonFixtures(root).keys()].filter((id) => !["setup", "castle", "mate", "pawn", "beginner-quest-center-spark", "beginner-quest-queen-pawn-path", "beginner-quest-two-knights", "beginner-quest-space-builder", "beginner-quest-quiet-castle-plan", "beginner-quest-fianchetto-door", "beginner-quest-english-step", "beginner-quest-knight-before-queen"].includes(id));

assert.equal(clientIds.length, 68, "client catalog must contain 68 lessons");
assert.equal(identityRows.length, 68, "server identity catalog must contain 68 lessons");
assert.equal(capabilityRows.length, 68, "capability registry must contain 68 rows");
assert.equal(new Set(capabilityRows.map((row) => row.id)).size, 68, "capability IDs must be unique");
assert.deepEqual(capabilityRows.map((row) => row.id), identityRows, "capability IDs must exactly follow the server catalog");
assert.deepEqual(identityRows, clientIds, "server and client lesson catalogs must remain identical");

for (const id of ["setup", "castle", "mate", "pawn"]) {
  assert.deepEqual(capabilities.get(id), { id, mode: "server_verified_move", version: 1 });
}
for (const id of clientIds.filter((id) => !new Set(["setup", "castle", "mate", "pawn"]).has(id))) {
  assert.deepEqual(capabilities.get(id), { id, mode: "practice_only", version: null });
}

assert.match(phaseAMigration, /create table if not exists private\.lesson_verification_capabilities/);
assert.match(phaseAMigration, /alter table private\.lesson_verification_capabilities enable row level security/);
assert.match(phaseAMigration, /revoke all on table private\.lesson_verification_capabilities from public, anon, authenticated/);
assert.match(phaseAMigration, /check \(\(verification_mode = 'server_verified_move'\) = \(task_version is not null\)\)/);
assert.match(phaseAMigration, /'pawn', 1, 'move_sequence'/);
assert.match(phaseAMigration, /'8\/8\/8\/8\/8\/8\/4P3\/4K2k w - - 0 1'/);
assert.match(phaseAMigration, /array\['e2e4'\]/);

const correctionStart = correctionMigration.indexOf("create or replace function public.settle_player_progression");
const correctionEnd = correctionMigration.indexOf("$$;", correctionStart);
assert(correctionStart >= 0 && correctionEnd > correctionStart, "could not isolate the corrected settlement function");
const correctedSettlement = correctionMigration.slice(correctionStart, correctionEnd);
assert.match(correctedSettlement, /from private\.lesson_verification_capabilities/);
assert.match(correctedSettlement, /verification_mode = 'server_verified_move'/);
assert.match(correctedSettlement, /raise exception 'Lesson completion must be verified by its interactive task'/);
const capabilityGuard = correctedSettlement.indexOf("from private.lesson_verification_capabilities");
const firstMutation = correctedSettlement.search(/\b(insert into|update)\s+(public\.)?(player_progression_events|player_progression|profiles)/i);
assert(capabilityGuard >= 0 && firstMutation > capabilityGuard, "verified-capability rejection must precede progression mutation");
const capabilityGuardSection = correctedSettlement.slice(capabilityGuard, correctedSettlement.indexOf("end if;", capabilityGuard));
assert.doesNotMatch(capabilityGuardSection, /\band\s+enabled\b/i, "disabled verified capabilities must not reopen generic rewards");
assert.doesNotMatch(correctedSettlement, /p_task_version|p_verification_mode|p_solution|p_expected_move/);
for (const migratedId of ["setup", "castle", "mate", "pawn"]) {
  assert(capabilities.get(migratedId)?.mode === "server_verified_move", `${migratedId} must be guarded by capability policy`);
}
assert(capabilities.get("rook")?.mode === "practice_only", "rook must remain on the legacy generic path");
assert.match(correctionMigration, /revoke all on function public\.settle_player_progression\(text, text, text, boolean, integer\) from public;/);
assert.match(correctionMigration, /revoke all on function public\.settle_player_progression\(text, text, text, boolean, integer\) from anon;/);
assert.match(correctionMigration, /grant execute on function public\.settle_player_progression\(text, text, text, boolean, integer\) to authenticated;/);
assert.match(hardeningMigration, /lesson_verification_capabilities_task_version_fk/);
assert.match(hardeningMigration, /foreign key \(lesson_id, task_version\)/);
assert.match(hardeningMigration, /references private\.lesson_task_catalog \(lesson_id, task_version\)/);
assert.match(hardeningMigration, /if not exists \([\s\S]*pg_constraint/);
assert.match(hardeningMigration, /create or replace function private\.validate_lesson_verification_capability\(\)/);
assert.match(hardeningMigration, /security definer set search_path = private, pg_catalog/);
assert.match(hardeningMigration, /task_mode = 'move_sequence'/);
assert.match(hardeningMigration, /and enabled[\s\S]*raise exception 'Enabled verified lesson capability requires an enabled move-sequence task'/);
assert.match(hardeningMigration, /create trigger lesson_verification_capability_task_guard/);
assert.match(hardeningMigration, /revoke all on function private\.validate_lesson_verification_capability\(\) from public, anon, authenticated;/);
assert.match(reciprocalGuardMigration, /create or replace function private\.validate_lesson_task_catalog_capability\(\)/);
assert.match(reciprocalGuardMigration, /Cannot install lesson task guard while an enabled verified capability lacks an enabled move-sequence task/);
assert.match(reciprocalGuardMigration, /security definer set search_path = private, pg_catalog/);
assert.match(reciprocalGuardMigration, /verification_mode = 'server_verified_move'/);
assert.match(reciprocalGuardMigration, /not new\.enabled|new\.task_mode <> 'move_sequence'/);
assert.match(reciprocalGuardMigration, /before update or delete on private\.lesson_task_catalog/);
assert.match(reciprocalGuardMigration, /revoke all on function private\.validate_lesson_task_catalog_capability\(\) from public, anon, authenticated;/);
const nextWaveIds = [
  "beginner-quest-center-spark",
  "beginner-quest-queen-pawn-path",
  "beginner-quest-two-knights",
  "beginner-quest-space-builder",
  "beginner-quest-quiet-castle-plan",
  "beginner-quest-fianchetto-door",
  "beginner-quest-english-step",
  "beginner-quest-knight-before-queen"
];
assert.match(waveMigration, /insert into private\.lesson_task_catalog/);
assert.match(waveMigration, /update private\.lesson_verification_capabilities/);
for (const id of nextWaveIds) {
  assert.match(waveMigration, new RegExp(`'${id}', 1, 'move_sequence'`), `${id} must have a promoted task fixture`);
  assert.match(waveMigration, new RegExp(`'${id}'`), `${id} must be promoted in the capability update`);
}
assert.match(waveMigration, /array\['e2e4', 'b8c6', 'g1f3', 'a8b8', 'f1c4'\]/);
assert.match(waveMigration, /reward_xp = excluded\.reward_xp/);
assert.equal(expansionIds.length, 35, "Phase B must promote exactly the 35 remaining engine-ready fixtures");
assert.match(expansionMigration, /insert into private\.lesson_task_catalog/);
assert.match(expansionMigration, /update private\.lesson_verification_capabilities/);
for (const id of expansionIds) {
  assert.match(expansionMigration, new RegExp(`'${id}',1,'move_sequence'`), `${id} must have a Phase B task fixture`);
  assert.match(expansionMigration, new RegExp(`'${id}'`), `${id} must be promoted by Phase B`);
}
assert.match(expansionMigration, /Phase B lesson task wave is incomplete/);
assert.match(expansionMigration, /Phase B verified capability count is incomplete/);
const choiceFixtures = loadChoiceLessonFixtures(root);
assert.equal(choiceFixtures.size, 21, "Phase C must define exactly the 21 remaining choice fixtures");
for (const id of choiceFixtures.keys()) {
  assert.match(choiceMigration, new RegExp(`'${id}',1,'server_verified_choice'`), `${id} must have a choice task fixture`);
  assert.match(choiceMigration, new RegExp(`'${id}'`), `${id} must be promoted by Phase C`);
}
assert.match(choiceMigration, /create or replace function public\.submit_lesson_task_choice\(/);
assert.match(choiceMigration, /p_choice <> catalog\.correct_choice/);
assert.match(choiceMigration, /verification_mode <> 'practice_only'/);
assert.match(choiceMigration, /task_mode = 'server_verified_choice'/);
const choiceIds = new Set(choiceFixtures.keys());

const pilotBlock = app.slice(app.indexOf("const authenticatedLessonPilotIds"), app.indexOf("let streak =", app.indexOf("const authenticatedLessonPilotIds")));
for (const pilotId of [
  "setup", "castle", "mate", "pawn",
  "beginner-quest-center-spark",
  "beginner-quest-queen-pawn-path",
  "beginner-quest-two-knights",
  "beginner-quest-space-builder",
  "beginner-quest-quiet-castle-plan",
  "beginner-quest-fianchetto-door",
  "beginner-quest-english-step",
  "beginner-quest-knight-before-queen"
]) assert.match(pilotBlock, new RegExp(`"${pilotId}"`), `${pilotId} must use the shared authenticated task adapter`);
for (const pilotId of expansionIds) assert.match(pilotBlock, new RegExp(`"${pilotId}"`), `${pilotId} must use the shared authenticated task adapter`);
for (const pilotId of choiceIds) assert.match(pilotBlock, new RegExp(`"${pilotId}"`), `${pilotId} must use the shared authenticated choice adapter`);
const genericCompletion = app.slice(app.indexOf("function completeTutorialQuiz"), app.indexOf("function renderTutorialQuiz"));
assert.match(genericCompletion, /if \(isAuthenticatedLessonPilot\(lesson\?\.id\)\)/);
assert.match(genericCompletion, /settlePlayerProgression\(`lesson:\$\{lesson\.id\}:completed`/);

const getTaskStart = foundationMigration.indexOf("create or replace function public.get_lesson_task");
const getTaskEnd = foundationMigration.indexOf("$$;", getTaskStart);
assert(getTaskStart >= 0 && getTaskEnd > getTaskStart, "could not isolate get_lesson_task");
const getTask = foundationMigration.slice(getTaskStart, getTaskEnd);
assert.doesNotMatch(getTask.slice(getTask.indexOf("return jsonb_build_object")), /solution_uci|next_solution_step|event_key|reward_xp/i);
assert.match(foundationMigration, /prior_completion[\s\S]*case when prior_completion is null then 'active' else 'completed' end/);

(async () => {
  const { Chess } = await import(pathToFileURL(path.join(root, "assets", "vendor", "chess.js-1.0.0.mjs")).href);
  const validated = await validateCatalog(root);
  const ready = new Map(validated.results.filter((result) => result.status === "READY").map((result) => [result.id, result]));
  for (const id of expansionIds) {
    assert.equal(ready.get(id)?.status, "READY", `${id} must remain engine-ready`);
    assert.deepEqual(loadVerifiedLessonFixtures(root).get(id).solutionUci, ready.get(id).sequence, `${id} SQL line must match the engine replay`);
  }
  const game = new Chess("8/8/8/8/8/8/4P3/4K2k w - - 0 1");
  const move = game.move({ from: "e2", to: "e4" });
  assert(move, "pawn e2-e4 must be legal");
  assert.equal(game.turn(), "b", "pawn fixture must hand the turn to Black");
  assert.equal(game.isCheck(), false, "pawn fixture must not leave an illegal check state");
  console.log("PASS 68 lesson IDs and exact capability registry agreement");
  console.log("PASS accepted pilots plus 35 Phase B fixtures are server_verified_move; 21 Phase C fixtures are server_verified_choice");
  console.log("PASS browser roles cannot modify capability registry");
  console.log("PASS pawn fixture e2-e4 is legal and server-owned solution data is not returned");
  console.log("PASS all 68 verified lessons remain outside generic settlement while practice_only compatibility is preserved");
  console.log("PASS generic settlement rejects every non-practice verified lesson before ledger/profile mutation");
  console.log("PASS server-verified capability task versions are protected by a composite task-catalog foreign key");
  console.log("PASS verified capabilities cannot be left enabled while their task is disabled, deleted, or incompatible");
  console.log("PASS Phase B contains 35 engine-validated shared task fixtures and exact capability promotion");
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
