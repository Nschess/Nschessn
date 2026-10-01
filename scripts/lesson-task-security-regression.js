const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const migration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260925_interactive_lesson_task_foundation.sql"), "utf8");
const progression = fs.readFileSync(path.join(root, "supabase", "migrations", "20260919_canonical_player_progression.sql"), "utf8");
const slice1 = fs.readFileSync(path.join(root, "supabase", "migrations", "20260921_daily_puzzle_trust_boundary.sql"), "utf8");
const dailyVerifier = fs.readFileSync(path.join(root, "supabase", "migrations", "20260922_daily_puzzle_server_verifier.sql"), "utf8");
const expansion = fs.readFileSync(path.join(root, "supabase", "migrations", "20261001_interactive_lesson_wave_expansion.sql"), "utf8");
const choiceMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20261002_interactive_lesson_choice_verifier.sql"), "utf8");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
const liveHarness = fs.readFileSync(path.join(root, "scripts", "lesson-task-security-e2e.cjs"), "utf8");
const { loadVerifiedLessonFixtures, loadChoiceLessonFixtures } = require(path.join(root, "scripts", "lesson-task-fixtures.cjs"));
const { progressionProjection } = require(path.join(root, "scripts", "lesson-task-security-e2e.cjs"));

const checks = [];
function check(label, assertion) {
  try {
    assertion();
    checks.push({ label, ok: true });
  } catch (error) {
    checks.push({ label, ok: false, error: error.message });
  }
}

function bodyAfter(signature) {
  const start = migration.indexOf(signature);
  assert.notEqual(start, -1, `missing ${signature}`);
  const end = migration.indexOf("$$;", start);
  assert.notEqual(end, -1, `unterminated ${signature}`);
  return migration.slice(start, end);
}

check("contains exactly the three pilot lesson IDs", () => {
  const catalog = bodyAfter("insert into private.lesson_task_catalog");
  const ids = [...catalog.matchAll(/\n\s*\(\n\s*'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(ids, ["setup", "castle", "mate"]);
});

check("Phase B promotes every engine-validated remaining fixture", () => {
  const fixtureIds = [...loadVerifiedLessonFixtures(root).keys()];
  assert.equal(fixtureIds.length, 47);
  const phaseBIds = fixtureIds.filter((id) => !["setup", "castle", "mate", "pawn", "beginner-quest-center-spark", "beginner-quest-queen-pawn-path", "beginner-quest-two-knights", "beginner-quest-space-builder", "beginner-quest-quiet-castle-plan", "beginner-quest-fianchetto-door", "beginner-quest-english-step", "beginner-quest-knight-before-queen"].includes(id));
  assert.equal(phaseBIds.length, 35);
  assert.match(expansion, /Phase B lesson task wave is incomplete/);
  for (const id of phaseBIds) assert.match(expansion, new RegExp(`'${id}',1,'move_sequence'`));
  assert.match(liveHarness, /const pilots = fixturePilots/);
});

check("Phase C promotes every remaining lesson through the restricted choice verifier", () => {
  const choiceIds = [...loadChoiceLessonFixtures(root).keys()];
  assert.equal(choiceIds.length, 21);
  assert.match(choiceMigration, /create or replace function public\.submit_lesson_task_choice\(/);
  assert.match(choiceMigration, /revoke all on function public\.submit_lesson_task_choice\(uuid, integer, bigint\) from public, anon, authenticated;/);
  assert.match(choiceMigration, /grant execute on function public\.submit_lesson_task_choice\(uuid, integer, bigint\) to authenticated;/);
  assert.match(choiceMigration, /verification_mode <> 'practice_only'/);
  for (const id of choiceIds) {
    assert.match(choiceMigration, new RegExp(`'${id}',1,'server_verified_choice'`));
    assert.match(app, new RegExp(`"${id}"`));
  }
  assert.match(liveHarness, /const verifiedLessonIds = \[\.\.\.Object\.keys\(pilots\), \.\.\.Object\.keys\(choices\)\]/);
  assert.match(liveHarness, /submitChoice/);
});

check("pilot catalog is private, RLS-protected, and inaccessible to browser roles", () => {
  assert.match(slice1, /revoke all on schema private from public;/);
  assert.match(slice1, /revoke all on schema private from anon, authenticated;/);
  assert.match(migration, /alter table private\.lesson_task_catalog enable row level security;/);
  assert.match(migration, /revoke all on table private\.lesson_task_catalog from public, anon, authenticated;/);
  assert.match(migration, /alter table private\.lesson_task_assignments enable row level security;/);
  assert.match(migration, /revoke all on table private\.lesson_task_assignments from public, anon, authenticated;/);
});

check("private settlement helper has a safe search path and no browser execution grant", () => {
  const helper = bodyAfter("create or replace function private.settle_verified_lesson_task");
  assert.match(helper, /security definer set search_path = public, private, pg_catalog/);
  assert.match(migration, /revoke all on function private\.settle_verified_lesson_task\(uuid, uuid\) from public;/);
  assert.match(migration, /revoke all on function private\.settle_verified_lesson_task\(uuid, uuid\) from anon, authenticated;/);
});

check("public lesson RPCs revoke PUBLIC and anon before granting authenticated", () => {
  for (const signature of ["public.get_lesson_task(text)", "public.submit_lesson_task_move(uuid, text, bigint)"]) {
    const escaped = signature.replace(/[().]/g, "\\$&");
    assert.match(migration, new RegExp(`revoke all on function ${escaped} from public;[\\s\\S]*revoke all on function ${escaped} from anon;[\\s\\S]*grant execute on function ${escaped} to authenticated;`));
  }
});

check("anonymous RPC denial accepts the observed PostgREST 404 without allowing execution", () => {
  assert.match(liveHarness, /function isDeniedRpcResponse\(result\)/);
  assert.match(liveHarness, /\[401, 403, 404\]\.includes\(Number\(result\.status\)\)/);
  assert.match(liveHarness, /if \(!isDeniedRpcResponse\(anonymousGet\)\)/);
  assert.match(liveHarness, /if \(!isDeniedRpcResponse\(anonymousSubmit\)\)/);
  assert.doesNotMatch(liveHarness, /anonymousGet\.ok \|\| !\[401, 403\]/);
  assert.doesNotMatch(liveHarness, /anonymousSubmit\.ok \|\| !\[401, 403\]/);
  assert.match(liveHarness, /const authenticatedGet = await getTask\([\s\S]*?rpcMissing\(authenticatedGet, "get_lesson_task"\)/);
  assert.match(liveHarness, /const authenticatedSubmit = await submitMove\([\s\S]*?rpcMissing\(authenticatedSubmit, "submit_lesson_task_move"\)/);
});

check("reward failures emit bounded, secret-free observations without weakening exact-once assertions", () => {
  assert.match(liveHarness, /reward_observation=/);
  for (const field of ["expectedXpDelta", "actualXpDelta", "expectedLedgerRows", "actualLedgerRows", "completionState", "rewardState", "assignmentRevision", "finalRpcStatus", "replayIdempotent"]) {
    assert.match(liveHarness, new RegExp(field));
  }
  assert.match(liveHarness, /afterProjection\.xp === beforeProjection\.xp \+ 50/);
  assert.match(liveHarness, /afterProjection\.weeklyXp === beforeProjection\.weeklyXp \+ 50/);
  assert.match(liveHarness, /replay\.data\?\.idempotent === true/);
  const observationBlock = liveHarness.slice(liveHarness.indexOf("function rewardObservation"), liveHarness.indexOf("function rewardObservationDetail"));
  assert.doesNotMatch(observationBlock, /password|access_token|serviceKey|Bearer\s+/i);
  assert.match(liveHarness, /private ledger; browser role cannot inspect rows/);
});

check("verified lesson settlement is measured against the canonical weekly projection", () => {
  assert.equal(progressionProjection({ xp: 50, weekly: { xp: 50 }, weeklyXp: 0 }).weeklyXp, 50);
  assert.match(liveHarness, /weeklyXp: Number\(progression\.weekly\?\.xp \|\| 0\)/);
  assert.doesNotMatch(liveHarness, /weeklyXp: Number\(progression\.weeklyXp \|\| 0\)/);
  assert.match(progression, /occurred_on date not null default current_date/);
  assert.match(progression, /sum\(xp_awarded\) filter \(where occurred_on >= week_start\)/);
  assert.match(progression, /when p_event_type = 'lesson_completed' then 50/);
  assert.match(migration, /insert into public\.player_progression_events[\s\S]*'lesson_completed'[\s\S]*assignment\.lesson_id[\s\S]*true, 50/);
  assert.match(migration, /update public\.profiles[\s\S]*set xp = xp \+ 50/);
});

check("child ACL deferral points to the parent guarded SQL verifier", () => {
  assert.match(liveHarness, /parent guarded SQL verifier checks effective ACL\/RLS before browser/);
  assert.doesNotMatch(liveHarness, /exact database-role grants require the guarded SQL-editor verification/);
});

check("assignment rows are persistent and exact-once per account, lesson, and version", () => {
  assert.match(migration, /unique \(user_id, lesson_id, task_version\)/);
  assert.match(migration, /on conflict \(user_id, lesson_id, task_version\) do nothing/);
  assert.match(migration, /where user_id = current_user_id[\s\S]*and lesson_id = catalog\.lesson_id[\s\S]*and task_version = catalog\.task_version[\s\S]*for update/);
});

check("assignment table enforces completion, reward, and attempt invariants", () => {
  assert.match(migration, /check \(\(state = 'completed'\) = \(completed_at is not null\)\)/);
  assert.match(migration, /check \(\(state = 'completed'\) = \(rewarded_at is not null\)\)/);
  assert.match(migration, /wrong_attempts integer not null default 0 check \(wrong_attempts >= 0\)/);
  assert.match(migration, /check \(wrong_attempts <= attempts\)/);
});

check("get RPC exposes only sanitized assignment data", () => {
  const getTask = bodyAfter("create or replace function public.get_lesson_task");
  assert.match(getTask, /if current_user_id is null then/);
  assert.match(getTask, /where lesson_id = requested_lesson_id and enabled/);
  const response = getTask.slice(getTask.indexOf("return jsonb_build_object"));
  assert.doesNotMatch(response, /solution_uci|next_solution_step|reward_xp|event_key|catalog_id/i);
  assert.match(getTask, /on conflict \(user_id, lesson_id, task_version\) do nothing/);
});

check("submit locks the owned assignment before loading the private catalog", () => {
  const submit = bodyAfter("create or replace function public.submit_lesson_task_move");
  const assignmentLookup = submit.indexOf("from private.lesson_task_assignments");
  const catalogLookup = submit.indexOf("from private.lesson_task_catalog");
  assert(assignmentLookup >= 0 && catalogLookup > assignmentLookup);
  assert.match(submit.slice(assignmentLookup, catalogLookup), /and user_id = current_user_id[\s\S]*for update/);
});

check("submit rejects malformed and stale moves before mutation", () => {
  const submit = bodyAfter("create or replace function public.submit_lesson_task_move");
  assert.match(submit, /p_expected_revision <> assignment\.revision[\s\S]*errcode = '40001'/);
  assert.match(submit, /normalized_move !~ '\^\[a-h\]\[1-8\]\[a-h\]\[1-8\]\[qrbn\]\?\$'/);
  assert.match(submit, /public\.ns_chess_apply_move\(assignment\.current_fen, normalized_move\)/);
  const preMutation = submit.slice(0, submit.indexOf("if normalized_move <> expected_move"));
  assert.doesNotMatch(preMutation, /update private\.lesson_task_assignments[\s\S]*attempts\s*=/);
  assert.doesNotMatch(preMutation, /update private\.lesson_task_assignments[\s\S]*wrong_attempts\s*=/);
});

check("legal wrong moves advance only revision and wrong-attempt state", () => {
  const submit = bodyAfter("create or replace function public.submit_lesson_task_move");
  const wrongBranch = submit.slice(submit.indexOf("if normalized_move <> expected_move"), submit.indexOf("-- The player move matched"));
  assert.match(wrongBranch, /wrong_attempts = wrong_attempts \+ 1/);
  assert.match(wrongBranch, /revision = resulting_revision/);
  assert.doesNotMatch(wrongBranch, /current_fen\s*=/);
});

check("every reachable assignment write satisfies the database invariants", () => {
  const getTask = bodyAfter("create or replace function public.get_lesson_task");
  const submit = bodyAfter("create or replace function public.submit_lesson_task_move");
  const freshInsert = getTask.slice(getTask.indexOf("insert into private.lesson_task_assignments"), getTask.indexOf("on conflict (user_id, lesson_id, task_version) do nothing;"));
  assert.match(freshInsert, /case when prior_completion is null then 'active' else 'completed' end/);
  assert.match(freshInsert, /prior_completion,\s*prior_completion/);

  const finalBranch = submit.slice(submit.indexOf("if resulting_step = solution_length"), submit.indexOf("return jsonb_build_object", submit.indexOf("if resulting_step = solution_length")));
  assert.match(finalBranch, /set state = 'completed'[\s\S]*completed_at = now\(\),[\s\S]*rewarded_at = now\(\)/);
  assert.match(finalBranch, /attempts = attempts \+ 1/);
  assert.doesNotMatch(finalBranch, /wrong_attempts\s*=/);

  const intermediateStart = submit.indexOf("update private.lesson_task_assignments\n  set current_fen = resulting_fen");
  const intermediateEnd = submit.indexOf("return jsonb_build_object", intermediateStart);
  const intermediateBranch = submit.slice(intermediateStart, intermediateEnd);
  assert.match(intermediateBranch, /attempts = attempts \+ 1/);
  assert.doesNotMatch(intermediateBranch, /state\s*=|completed_at\s*=|rewarded_at\s*=|wrong_attempts\s*=/);

  const completedReplay = submit.slice(submit.indexOf("if assignment.state = 'completed'"), submit.indexOf("if p_expected_revision", submit.indexOf("if assignment.state = 'completed'")));
  assert.doesNotMatch(completedReplay, /update private\.lesson_task_assignments|insert into private\.lesson_task_assignments/);
});

check("completion is server-derived, fixed at 50 XP, and preserves the ledger uniqueness boundary", () => {
  const helper = bodyAfter("create or replace function private.settle_verified_lesson_task");
  assert.match(helper, /event_key := 'lesson-task:' \|\| assignment\.assignment_id::text/);
  assert.match(helper, /'lesson_completed', assignment\.lesson_id, true, 50/);
  assert.match(helper, /set xp = xp \+ 50/);
  assert.match(helper, /on conflict do nothing/);
  assert.match(progression, /player_progression_completed_lessons_once_idx/);
});

check("generic lesson settlement intentionally remains available during Slice 1", () => {
  assert.match(slice1, /create or replace function public\.settle_player_progression/);
  assert.match(slice1, /if p_event_type <> 'lesson_completed' then/);
  assert.doesNotMatch(migration, /create or replace function public\.settle_player_progression/);
});

check("accepted Daily migrations and RPC contracts are untouched", () => {
  assert.match(dailyVerifier, /create or replace function public\.submit_daily_puzzle_move/);
  assert.doesNotMatch(migration, /daily_puzzle_|get_daily_puzzle|submit_daily_puzzle_move|settle_verified_daily_puzzle_attempt/);
});

const failures = checks.filter((check) => !check.ok);
for (const result of checks) console.log(`${result.ok ? "PASS" : "FAIL"} ${result.label}${result.ok ? "" : ` — ${result.error}`}`);
if (failures.length) process.exitCode = 1;
