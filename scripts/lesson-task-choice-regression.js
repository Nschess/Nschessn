"use strict";

// Static contract regression for Phase C's reusable server-verified choice
// capability. It compares the production lesson catalog with the migration;
// PostgreSQL locking/RLS/reward behavior remains covered by guarded E2E.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseCatalog } = require("./lesson-task-fixture-data.cjs");
const { loadVerifiedLessonFixtures } = require("./lesson-task-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const migrationPath = path.join(root, "supabase", "migrations", "20261002_interactive_lesson_choice_verifier.sql");
const source = fs.readFileSync(migrationPath, "utf8");
const lessons = parseCatalog(root);
const moveIds = new Set(loadVerifiedLessonFixtures(root).keys());
const remaining = lessons.filter((lesson) => !moveIds.has(lesson.id));

assert.equal(lessons.length, 68, "the production catalog must remain 68 lessons");
assert.equal(remaining.length, 21, "Phase C must account for exactly the remaining 21 lessons");
assert.match(source, /task_mode in \('move_sequence', 'server_verified_choice'\)/);
assert.match(source, /lesson_task_catalog_choice_contract_check/);
assert.match(source, /verification_mode in \('server_verified_move', 'server_verified_choice', 'practice_only'\)/);
assert.match(source, /task_version_check/);
assert.match(source, /create or replace function public\.submit_lesson_task_choice\(\s*p_assignment_id uuid,\s*p_choice integer,\s*p_expected_revision bigint/s);
assert.match(source, /revoke all on function public\.submit_lesson_task_choice\(uuid, integer, bigint\) from public, anon, authenticated;/);
assert.match(source, /grant execute on function public\.submit_lesson_task_choice\(uuid, integer, bigint\) to authenticated;/);
assert.match(source, /verification_mode <> 'practice_only'/);
const choiceRpc = source.slice(source.indexOf("create or replace function public.submit_lesson_task_choice"), source.indexOf("-- Future-proof the legacy endpoint"));
assert.doesNotMatch(choiceRpc, /p_xp_award|p_correct|p_event_key/, "choice RPC must not accept client reward/correctness/event inputs");
assert.match(choiceRpc, /settle_verified_lesson_task\(current_user_id, assignment\.assignment_id\)/);
assert.match(choiceRpc, /p_expected_revision is null or p_expected_revision <> assignment\.revision/);
assert.match(choiceRpc, /wrong_attempts = wrong_attempts \+ 1/);
assert.match(choiceRpc, /correct_choice/);

for (const lesson of remaining) {
  const escapedId = lesson.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const row = new RegExp(`\\('${escapedId}',1,'server_verified_choice',[\\s\\S]*?\\);`, "m").exec(source);
  assert(row, `${lesson.id} must have one server choice fixture`);
  const options = lesson.quiz.slice(1).map(String);
  for (const option of options) assert(row[0].includes(`'${option.replace(/'/g, "''")}'`), `${lesson.id} must preserve choice ${option}`);
  assert(row[0].includes(`,${Number(lesson.answer)},true)`), `${lesson.id} must preserve the authored correct choice`);
}

const capabilitySection = source.slice(source.indexOf("update private.lesson_verification_capabilities"));
for (const lesson of remaining) assert.match(capabilitySection, new RegExp(`'${lesson.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));

console.log("PASS 68-lesson catalog classified as 47 move tasks plus 21 choice tasks");
console.log("PASS choice tasks keep answer/options private and submit only assignment, choice, revision");
console.log("PASS choice completion converges on the existing exact-once 50 XP settlement");
console.log("PASS generic lesson settlement rejects every non-practice capability");
