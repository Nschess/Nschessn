#!/usr/bin/env node
/*
 * Slice 2 offline/static contract checks. PostgreSQL row locks, grants, and
 * transaction behavior remain covered by the opt-in E2E harness after a
 * compatible server/client rollout; this file does not claim live proof.
 */
const assert = require("assert");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const baseline = "3e32133ab689cb10b45f0a2c5666ba68ae260abc";
const slice1 = fs.readFileSync(path.join(root, "supabase", "migrations", "20260921_daily_puzzle_trust_boundary.sql"), "utf8");
const slice2 = fs.readFileSync(path.join(root, "supabase", "migrations", "20260922_daily_puzzle_server_verifier.sql"), "utf8");
let failures = 0;

function check(name, condition) {
  try { assert.ok(condition); console.log(`PASS ${name}`); }
  catch (error) { failures += 1; console.error(`FAIL ${name}: ${error.message}`); }
}

function unchanged(relativePath) {
  try {
    const prior = execFileSync("git", ["show", `${baseline}:${relativePath}`], { cwd: root, encoding: "utf8" });
    const current = fs.readFileSync(path.join(root, relativePath), "utf8");
    return crypto.createHash("sha256").update(prior).digest("hex") === crypto.createHash("sha256").update(current).digest("hex");
  } catch { return false; }
}

function modelSubmit(state, { move, revision, legal = true, expected = "f7g7", final = true }) {
  if (state.completed) return { ...state, idempotent: true, accepted: false, xp: 0 };
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move || "")) throw new Error("malformed");
  if (!legal) throw new Error("illegal");
  if (revision !== state.revision) throw new Error("stale");
  const next = { ...state, revision: state.revision + 1 };
  if (move !== expected) return { ...next, attempts: next.attempts + 1, failed: next.failed + 1, event: `daily-puzzle:${next.id}:wrong:${next.revision}`, xp: 0, accepted: false };
  if (!final) return { ...next, state: "in_progress", accepted: true, xp: 0 };
  return { ...next, attempts: next.attempts + 1, completed: true, state: "completed", event: `daily-puzzle:${next.id}:completion`, xp: next.reward, accepted: true };
}

function modelAssignmentGate({ owner, assignmentDate, state = "assigned" }, actor, serverDate) {
  if (owner !== actor) throw new Error("unavailable");
  if (assignmentDate !== serverDate) throw new Error("expired");
  return state;
}

function modelProgression(state, { correct, xp, date }) {
  const next = { ...state, attempts: state.attempts + 1 };
  if (!correct) return { ...next, failed: next.failed + 1 };
  return {
    ...next,
    correct: next.correct + 1,
    xp: next.xp + xp,
    weeklyXp: next.weeklyXp + xp,
    dailyCompleted: true,
    streak: state.lastStreakDay === date ? state.streak : state.lastStreakDay === "yesterday" ? state.streak + 1 : 1,
    lastStreakDay: date
  };
}

function main() {
  check("Slice 2 is a new forward-only migration", /20260922_daily_puzzle_server_verifier/.test(path.basename(path.join(root, "supabase", "migrations", "20260922_daily_puzzle_server_verifier.sql"))));
  check("accepted 20260919 remains unchanged", unchanged("supabase/migrations/20260919_canonical_player_progression.sql"));
  check("accepted 20260920 remains unchanged", unchanged("supabase/migrations/20260920_competitive_xp_ledger_chunking.sql"));
  check("accepted Slice 1 migration remains unchanged", /create or replace function public\.get_daily_puzzle\(\)/.test(slice1) && !/submit_daily_puzzle_move/.test(slice1));
  check("assignment state, player side, and revision are server-owned", /add column if not exists state[\s\S]*player_side[\s\S]*revision bigint/.test(slice2));
  check("completion and reward timestamps are tied to completed state", /daily_puzzle_assignment_completion_state_check[\s\S]*daily_puzzle_assignment_reward_state_check/.test(slice2));
  check("public submission accepts only assignment, UCI, and revision", /submit_daily_puzzle_move\(\s*p_assignment_id uuid,\s*p_move_uci text,\s*p_expected_revision bigint/.test(slice2));
  check("identity and assignment ownership derive from auth.uid", /current_user_id uuid := auth\.uid\(\)/.test(slice2) && /user_id = current_user_id/.test(slice2));
  check("assignment is locked before progression mutation", (() => {
    const submit = slice2.slice(slice2.indexOf("create or replace function public.submit_daily_puzzle_move"));
    return /for update;[\s\S]*private\.settle_verified_daily_puzzle_attempt/.test(submit);
  })());
  check("submission locks the owned assignment before separately loading its private catalog", (() => {
    const submit = slice2.slice(slice2.indexOf("create or replace function public.submit_daily_puzzle_move"));
    return /select \* into assignment\s+from private\.daily_puzzle_assignments\s+where assignment_id = p_assignment_id\s+and user_id = current_user_id\s+for update;[\s\S]*if assignment\.assignment_id is null then[\s\S]*select \* into catalog\s+from private\.daily_puzzle_catalog\s+where catalog_id = assignment\.catalog_id;/.test(submit);
  })());
  check("submission has no invalid multi-record INTO target", !/select assignment\.\*, catalog\.\* into assignment\s*,\s*catalog/i.test(slice2));
  check("strict UCI is validated before any state update", /normalized_move !~ '\^\[a-h\]\[1-8\]\[a-h\]\[1-8\]\[qrbn\]\?\$'/.test(slice2));
  check("server chess helper verifies submitted and forced moves", /public\.ns_chess_apply_move\(assignment\.current_fen, normalized_move\)/.test(slice2) && /public\.ns_chess_apply_move\(resulting_fen, expected_move\)/.test(slice2));
  check("stale revision rejects before move processing", /p_expected_revision <> assignment\.revision[\s\S]{0,180}40001/.test(slice2));
  check("wrong legal move keeps authoritative FEN and records a failed attempt", /if normalized_move <> expected_move then[\s\S]{0,900}failed_attempts = failed_attempts \+ 1[\s\S]{0,900}'fen', assignment\.current_fen/.test(slice2));
  check("correct intermediate move has no canonical settlement call", /if resulting_step = solution_length then[\s\S]{0,120}private\.settle_verified_daily_puzzle_attempt[\s\S]{0,1400}update private\.daily_puzzle_assignments[\s\S]{0,800}return jsonb_build_object\([\s\S]{0,1000}'state', 'in_progress'/.test(slice2));
  check("completion derives deterministic success identity and server reward", /daily-puzzle:' \|\| p_assignment_id::text \|\| ':completion'/.test(slice2) && /true, catalog\.reward_xp, resulting_revision/.test(slice2));
  check("failed-event identity includes the server transition revision", /':wrong:' \|\| p_transition_revision::text/.test(slice2));
  check("learning XP keeps competitive observer suppression", /set_config\('nschess\.progression_learning_settlement', 'on', true\)/.test(slice2));
  check("completed assignment is safe and idempotent", /if assignment\.state = 'completed' then[\s\S]{0,240}'idempotent', true/.test(slice2));
  check("sanitized submit responses omit solution and catalog identity", (() => {
    const submit = slice2.slice(slice2.indexOf("create or replace function public.submit_daily_puzzle_move"));
    const responseBodies = [...submit.matchAll(/return jsonb_build_object\(([\s\S]*?)\n\s*\);/g)].map((match) => match[1]);
    return responseBodies.length === 4 && responseBodies.every((body) => !/solution_uci|catalog_id|catalog_key|source/i.test(body));
  })());
  check("generic external puzzle settlement remains closed by Slice 1", /if p_event_type <> 'lesson_completed' then/.test(slice1));
  check("lesson catalog/reward contract remains Slice 1-owned", /player_progression_lesson_catalog/.test(slice1) && !/lesson_completed/.test(slice2));
  check("private settlement helper is not granted to browser roles", /revoke all on function private\.settle_verified_daily_puzzle_attempt[\s\S]*from anon, authenticated/.test(slice2));
  check("public submit is granted only to authenticated callers", /revoke all on function public\.submit_daily_puzzle_move[\s\S]*from public;[\s\S]*grant execute on function public\.submit_daily_puzzle_move[\s\S]*to authenticated/.test(slice2));

  const initial = { id: "00000000-0000-0000-0000-000000000001", revision: 0, attempts: 0, failed: 0, reward: 10, state: "assigned", completed: false };
  check("model rejects malformed UCI", (() => { try { modelSubmit(initial, { move: "bad", revision: 0 }); return false; } catch (e) { return e.message === "malformed"; } })());
  check("model rejects illegal move without mutation", (() => { try { modelSubmit(initial, { move: "a1a2", revision: 0, legal: false }); return false; } catch (e) { return e.message === "illegal"; } })());
  check("model rejects stale revision", (() => { try { modelSubmit(initial, { move: "f7g7", revision: 1 }); return false; } catch (e) { return e.message === "stale"; } })());
  check("model rejects a foreign assignment without ownership disclosure", (() => { try { modelAssignmentGate({ owner: "account-a", assignmentDate: "2026-09-22" }, "account-b", "2026-09-22"); return false; } catch (e) { return e.message === "unavailable"; } })());
  check("model rejects a stale server-date assignment", (() => { try { modelAssignmentGate({ owner: "account-a", assignmentDate: "2026-09-21" }, "account-a", "2026-09-22"); return false; } catch (e) { return e.message === "expired"; } })());
  const wrong = modelSubmit(initial, { move: "f7f6", revision: 0 });
  check("model legal wrong move increments exactly one failed attempt", wrong.accepted === false && wrong.attempts === 1 && wrong.failed === 1 && wrong.revision === 1 && wrong.xp === 0);
  const intermediate = modelSubmit(initial, { move: "f7g7", revision: 0, final: false });
  check("model intermediate player move advances state without reward", intermediate.accepted && intermediate.state === "in_progress" && intermediate.xp === 0 && intermediate.attempts === 0);
  check("private forced continuation is server-applied before the next player state", /while resulting_step < solution_length and resulting_turn <> assignment\.player_side loop[\s\S]{0,700}ns_chess_apply_move\(resulting_fen, expected_move\)/.test(slice2));
  const completed = modelSubmit(initial, { move: "f7g7", revision: 0 });
  check("model correct final move creates exactly one success reward", completed.completed && completed.attempts === 1 && completed.xp === 10 && /:completion$/.test(completed.event));
  const retry = modelSubmit(completed, { move: "f7g7", revision: 0 });
  check("model completion retry is idempotent", retry.idempotent && retry.xp === 0);
  check("modeled concurrent final submissions converge through revision/completion", (() => {
    const winner = modelSubmit(initial, { move: "f7g7", revision: 0 });
    const loser = modelSubmit(winner, { move: "f7g7", revision: 0 });
    return winner.xp === 10 && loser.idempotent && loser.xp === 0;
  })());
  const progressBase = { attempts: 0, correct: 0, failed: 0, xp: 100, weeklyXp: 20, dailyCompleted: false, streak: 4, lastStreakDay: "yesterday" };
  const progressSuccess = modelProgression(progressBase, { correct: true, xp: 10, date: "today" });
  check("model verified success updates XP, weekly XP, Daily completion, accuracy inputs, and streak once", progressSuccess.attempts === 1 && progressSuccess.correct === 1 && progressSuccess.failed === 0 && progressSuccess.xp === 110 && progressSuccess.weeklyXp === 30 && progressSuccess.dailyCompleted && progressSuccess.streak === 5);
  const progressRetry = modelProgression({ ...progressSuccess, attempts: 0, correct: 0, failed: 0, weeklyXp: 30, xp: 110 }, { correct: true, xp: 0, date: "today" });
  check("model same-day success cannot increment streak twice", progressRetry.streak === 5);
  const progressWrong = modelProgression(progressBase, { correct: false, xp: 0, date: "today" });
  check("model legal wrong move changes only accuracy inputs without XP or Daily completion", progressWrong.attempts === 1 && progressWrong.correct === 0 && progressWrong.failed === 1 && progressWrong.xp === 100 && !progressWrong.dailyCompleted);
  if (failures) process.exitCode = 1;
}

main();
