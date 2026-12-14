#!/usr/bin/env node
/*
 * Slice 1 contract checks. These are intentionally offline: the companion
 * daily-puzzle-security-e2e.cjs harness performs the PostgreSQL/RLS proof
 * only after the compatible server and browser rollout is approved.
 */
const assert = require("assert");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.resolve(__dirname, "..");
const baseline = "3e32133ab689cb10b45f0a2c5666ba68ae260abc";
const migration19Path = path.join(root, "supabase", "migrations", "20260919_canonical_player_progression.sql");
const migration20Path = path.join(root, "supabase", "migrations", "20260920_competitive_xp_ledger_chunking.sql");
const migration21Path = path.join(root, "supabase", "migrations", "20260921_daily_puzzle_trust_boundary.sql");
const migrationFixtureSafetyPath = path.join(root, "supabase", "migrations", "20261021_daily_puzzle_disable_development_seed.sql");
const migration21GrantCorrectionPath = path.join(root, "supabase", "migrations", "20260921_daily_puzzle_trust_boundary_anon_execute_correction.sql");
const migration22PublicRpcGrantCorrectionPath = path.join(root, "supabase", "migrations", "20260923_daily_puzzle_public_rpc_anon_execute_correction.sql");
const migration24ProgressionGrantCorrectionPath = path.join(root, "supabase", "migrations", "20260924_daily_puzzle_progression_settlement_anon_execute_correction.sql");
const migration19 = fs.readFileSync(migration19Path, "utf8");
const migration20 = fs.readFileSync(migration20Path, "utf8");
const migration21 = fs.readFileSync(migration21Path, "utf8");
const migrationFixtureSafety = fs.readFileSync(migrationFixtureSafetyPath, "utf8");
const migration21GrantCorrection = fs.readFileSync(migration21GrantCorrectionPath, "utf8");
const migration22PublicRpcGrantCorrection = fs.readFileSync(migration22PublicRpcGrantCorrectionPath, "utf8");
const migration24ProgressionGrantCorrection = fs.readFileSync(migration24ProgressionGrantCorrectionPath, "utf8");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
let failures = 0;

function check(name, condition) {
  try {
    assert.ok(condition);
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

function unchangedFromBaseline(relativePath) {
  try {
    const baselineContents = execFileSync("git", ["show", `${baseline}:${relativePath}`], { cwd: root, encoding: "utf8" });
    return crypto.createHash("sha256").update(baselineContents).digest("hex")
      === crypto.createHash("sha256").update(fs.readFileSync(path.join(root, relativePath), "utf8")).digest("hex");
  } catch {
    return false;
  }
}

function guidedLessonIds(source) {
  const coreStart = source.indexOf("const beginnerTutorialLessons = [");
  const coreEnd = source.indexOf("function expandCoreBeginnerTutorialMoves", coreStart);
  const packStart = source.indexOf("const seed = [", source.indexOf("function buildBeginnerTutorialPack"));
  const packEnd = source.indexOf("return seed.map", packStart);
  const core = [...source.slice(coreStart, coreEnd).matchAll(/id: "([^"]+)"/g)].map((match) => match[1]);
  const pack = [...source.slice(packStart, packEnd).matchAll(/^\s*\["([^"]+)", "[^"]+", "[^"]+", "/gm)]
    .map((match) => `beginner-quest-${match[1]}`);
  return [...core, ...pack].sort();
}

function catalogLessonIds(sql) {
  const start = sql.indexOf("insert into private.player_progression_lesson_catalog (lesson_id)");
  const end = sql.indexOf("on conflict (lesson_id) do nothing;", start);
  if (start < 0 || end < start) return [];
  return [...sql.slice(start, end).matchAll(/\('([^']+)'\)/g)].map((match) => match[1]).sort();
}

function settleLessonModel({ allowed, events, eventKey, activityId, clientXp }) {
  if (!allowed.has(activityId)) throw new Error("Unsupported lesson activity");
  if (events.some((event) => event.eventKey === eventKey || event.activityId === activityId)) {
    return { duplicate: true, xpAwarded: 0 };
  }
  const event = { eventKey, activityId, xpAwarded: 50, clientXp };
  events.push(event);
  return { duplicate: false, xpAwarded: event.xpAwarded };
}

function issueAssignment(store, userId, serverDate) {
  const key = `${userId}:${serverDate}`;
  if (!store.has(key)) store.set(key, { assignmentId: `${userId}-${serverDate}`, serverDate });
  return store.get(key);
}

async function validateSeedFixtures() {
  const { Chess } = await import(pathToFileURL(path.join(root, "assets", "vendor", "chess.js-1.0.0.mjs")).href);
  const fixtures = JSON.parse(fs.readFileSync(path.join(root, "scripts", "fixtures", "daily-puzzle-development.json"), "utf8"));
  const fixtureKeys = ["dailydevA4k9Q2mX7pL", "dailydevB8rT1vN6cWq", "dailydevC3yH7sP5dKe"];
  const updateStart = migrationFixtureSafety.toLowerCase().indexOf("update private.daily_puzzle_catalog");
  const updateBlock = updateStart >= 0 ? migrationFixtureSafety.slice(updateStart) : "";
  check("three deterministic Daily test fixtures are source-controlled separately", fixtures.length === 3
    && fixtureKeys.every((key) => fixtures.some((fixture) => fixture.key === key))
    && fixtures.every((fixture) => migration21.includes(fixture.key)
      && migration21.includes(fixture.fen)
      && fixture.solution.every((move) => migration21.includes(`'${move}'`))));
  check("forward migration disables only exact legacy fixture records and keeps them stored", /set\s+enabled\s*=\s*false/i.test(migrationFixtureSafety)
    && /raise exception[\s\S]*manual review required/i.test(migrationFixtureSafety)
    && fixtures.every((fixture) => migrationFixtureSafety.includes(fixture.key)
      && migrationFixtureSafety.includes(fixture.fen)
      && fixture.solution.every((move) => migrationFixtureSafety.includes(`'${move}'`))
      && migrationFixtureSafety.includes(fixture.prompt)
      && migrationFixtureSafety.includes(fixture.theme))
    && !/\bdelete\s+from\b|\bdrop\s+table\b|\bdrop\s+schema\b|\btruncate\b/i.test(migrationFixtureSafety)
    && !/set\s+(?!enabled\s*=)[a-z_]+\s*=/i.test(migrationFixtureSafety));
  check("fixture update WHERE clause matches each complete reserved puzzle identity", /where\s+catalog\.enabled\s+and\s*\(/i.test(updateBlock)
    && fixtures.every((fixture) => updateBlock.includes(fixture.key)
      && updateBlock.includes(fixture.fen)
      && fixture.solution.every((move) => updateBlock.includes(`'${move}'`))
      && updateBlock.includes(fixture.prompt)
      && updateBlock.includes(fixture.theme)));
  for (const fixture of fixtures) {
    try {
      const game = new Chess(fixture.fen);
      const mover = game.turn();
      const opponent = mover === "w" ? "b" : "w";
      const opponentKing = game.board().flat().find((piece) => piece?.type === "k" && piece.color === opponent)?.square;
      check(`${fixture.key} has a legal FEN and side to move`, Boolean(game.fen()) && (mover === "w" || mover === "b"));
      check(`${fixture.key} does not start with the non-moving king already in check`, Boolean(opponentKing) && !game.isAttacked(opponentKing, mover));
      for (const uci of fixture.solution) {
        const move = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        check(`${fixture.key} accepts stored UCI ${uci} through the project chess engine`, Boolean(move));
        check(`${fixture.key} remains a legal engine position after ${uci}`, Boolean(game.fen()));
      }
      check(`${fixture.key} solution line reaches its expected terminal position`, game.isCheckmate());
    } catch (error) {
      check(`${fixture.key} validates through the project chess engine`, false);
    }
  }
}

async function main() {
  const settlementStart = migration21.indexOf("create or replace function public.settle_player_progression");
  const settlement = migration21.slice(settlementStart);
  const expectedLessons = guidedLessonIds(app);
  const allowedLessons = catalogLessonIds(migration21);

  check("new migration remains forward-only after 20260920", path.basename(migration21Path) === "20260921_daily_puzzle_trust_boundary.sql");
  check("Daily execute correction is a distinct manual Slice 1 follow-up before Slice 2", (() => {
    const correction = path.basename(migration21GrantCorrectionPath);
    return correction > path.basename(migration21Path)
      && correction < "20260922_daily_puzzle_server_verifier.sql";
  })());
  check("Daily public-RPC execute correction is a forward-only follow-up after Slice 2", (() => {
    const correction = path.basename(migration22PublicRpcGrantCorrectionPath);
    return correction > "20260922_daily_puzzle_server_verifier.sql";
  })());
  check("Daily progression settlement execute correction follows public-RPC ACL normalization", (() => {
    const correction = path.basename(migration24ProgressionGrantCorrectionPath);
    return correction > path.basename(migration22PublicRpcGrantCorrectionPath);
  })());
  check("accepted 20260919 migration remains unchanged", unchangedFromBaseline("supabase/migrations/20260919_canonical_player_progression.sql"));
  check("accepted 20260920 migration remains unchanged", unchangedFromBaseline("supabase/migrations/20260920_competitive_xp_ledger_chunking.sql"));
  check("20260919 still owns the original progression ledger contract", /create table if not exists public\.player_progression_events/.test(migration19));
  check("20260920 remains limited to competitive XP chunking", /create or replace function public\.capture_competitive_xp_progression/.test(migration20) && !/settle_player_progression/.test(migration20));

  check("private Daily catalog and assignments remain inaccessible to browser roles", /revoke all on table private\.daily_puzzle_catalog from public, anon, authenticated/.test(migration21)
    && /revoke all on table private\.daily_puzzle_assignments from public, anon, authenticated/.test(migration21));
  check("Daily issuance explicitly removes retained PUBLIC and direct anon EXECUTE before restoring authenticated access", /revoke all on function public\.get_daily_puzzle\(\) from public;/.test(migration21GrantCorrection)
    && /revoke all on function public\.get_daily_puzzle\(\) from anon;/.test(migration21GrantCorrection)
    && /grant execute on function public\.get_daily_puzzle\(\) to authenticated;/.test(migration21GrantCorrection)
    && !/create or replace function|alter table|insert into|update |delete |settle_player_progression/i.test(migration21GrantCorrection));
  check("both public Daily RPCs remove retained PUBLIC and direct anon EXECUTE before restoring authenticated access", (() => {
    const correction = migration22PublicRpcGrantCorrection;
    const getDaily = /revoke all on function public\.get_daily_puzzle\(\) from public;[\s\S]*revoke all on function public\.get_daily_puzzle\(\) from anon;[\s\S]*grant execute on function public\.get_daily_puzzle\(\) to authenticated;/.test(correction);
    const submit = /revoke all on function public\.submit_daily_puzzle_move\(uuid, text, bigint\) from public;[\s\S]*revoke all on function public\.submit_daily_puzzle_move\(uuid, text, bigint\) from anon;[\s\S]*grant execute on function public\.submit_daily_puzzle_move\(uuid, text, bigint\) to authenticated;/.test(correction);
    return getDaily && submit && !/create or replace function|alter table|insert into|update |delete |settle_player_progression/i.test(correction);
  })());
  check("generic progression settlement removes retained PUBLIC and direct anon EXECUTE before restoring authenticated lesson access", /revoke all on function public\.settle_player_progression\(text, text, text, boolean, integer\) from public;/.test(migration24ProgressionGrantCorrection)
    && /revoke all on function public\.settle_player_progression\(text, text, text, boolean, integer\) from anon;/.test(migration24ProgressionGrantCorrection)
    && /grant execute on function public\.settle_player_progression\(text, text, text, boolean, integer\) to authenticated;/.test(migration24ProgressionGrantCorrection)
    && !/create or replace function|alter table|insert into|update |delete /i.test(migration24ProgressionGrantCorrection));
  check("private lesson catalog is inaccessible to browser roles", /revoke all on table private\.player_progression_lesson_catalog from public, anon, authenticated/.test(migration21));
  check("Daily assignment is scoped to auth.uid and PostgreSQL current_date", /current_user_id uuid := auth\.uid\(\)/.test(migration21)
    && /server_today date := current_date/.test(migration21) && /unique \(user_id, assignment_date\)/.test(migration21));
  check("Daily RPC sanitizes solution and internal catalog identity", (() => {
    const start = migration21.indexOf("return jsonb_build_object(");
    const end = migration21.indexOf("  );", start);
    const response = migration21.slice(start, end);
    return start >= 0 && end > start && !/solution_uci|catalog_id|catalog_key|source/i.test(response);
  })());
  check("external puzzle_attempt settlement is rejected by the effective post-20260921 contract", /if p_event_type <> 'lesson_completed' then[\s\S]{0,220}raise exception 'Puzzle progression must be verified by the Daily Puzzle server flow'/.test(settlement));
  check("no alternate generic puzzle settlement branch remains", !/p_event_type\s*=\s*'puzzle_attempt'/.test(settlement));
  check("lesson identities are checked against a private authoritative catalog", /from private\.player_progression_lesson_catalog[\s\S]{0,150}where lesson_id = p_activity_id and enabled[\s\S]{0,180}Unsupported lesson activity/.test(settlement));
  check("the lesson catalog exactly covers the actual guided lesson IDs", JSON.stringify(allowedLessons) === JSON.stringify(expectedLessons));
  check("canonical lesson reward is server-fixed at 50 and does not trust client XP", /reward_xp integer not null default 50 check \(reward_xp = 50\)/.test(migration21)
    && /award := eligible_lesson\.reward_xp;/.test(settlement) && !/award := .*p_xp_award/.test(settlement));
  check("same lesson is duplicate-safe even with a new event key", /on conflict do nothing[\s\S]{0,90}returning id into inserted_event_id[\s\S]{0,180}if inserted_event_id is null/.test(settlement));
  check("assignment issuance uses database uniqueness plus a post-conflict reselect", /on conflict \(user_id, assignment_date\) do nothing;[\s\S]{0,220}where user_id = current_user_id and assignment_date = server_today[\s\S]{0,80}for update/.test(migration21));

  const modelAllowed = new Set(allowedLessons);
  const events = [];
  check("fabricated lesson ID is rejected", (() => {
    try { settleLessonModel({ allowed: modelAllowed, events, eventKey: "lesson:invented:1", activityId: "invented-lesson", clientXp: 50 }); return false; } catch { return true; }
  })());
  const first = settleLessonModel({ allowed: modelAllowed, events, eventKey: "lesson:setup:one", activityId: "setup", clientXp: 1 });
  check("eligible lesson receives the fixed 50 XP reward", first.duplicate === false && first.xpAwarded === 50);
  const duplicate = settleLessonModel({ allowed: modelAllowed, events, eventKey: "lesson:setup:two", activityId: "setup", clientXp: 250 });
  check("same eligible lesson cannot reward twice with a different event ID", duplicate.duplicate === true && duplicate.xpAwarded === 0 && events.length === 1);
  const second = settleLessonModel({ allowed: modelAllowed, events, eventKey: "lesson:pawn:one", activityId: "pawn", clientXp: 0 });
  check("a second eligible lesson receives its own fixed reward", second.duplicate === false && second.xpAwarded === 50 && events.length === 2);
  check("client-supplied XP cannot alter the fixed lesson reward", events.every((event) => event.xpAwarded === 50));
  check("model assignment remains account and server-date isolated", (() => {
    const assignments = new Map();
    return issueAssignment(assignments, "account-a", "2026-09-21") === issueAssignment(assignments, "account-a", "2026-09-21")
      && issueAssignment(assignments, "account-a", "2026-09-21").assignmentId !== issueAssignment(assignments, "account-b", "2026-09-21").assignmentId;
  })());

  await validateSeedFixtures();
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
