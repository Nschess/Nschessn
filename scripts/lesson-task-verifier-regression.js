const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const migration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260925_interactive_lesson_task_foundation.sql"), "utf8");
const phaseAMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260926_interactive_lesson_capabilities_pawn.sql"), "utf8");
const waveMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260929_interactive_lesson_wave_opening.sql"), "utf8");
const expansionMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20261001_interactive_lesson_wave_expansion.sql"), "utf8");
const choiceMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20261002_interactive_lesson_choice_verifier.sql"), "utf8");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
const { loadChoiceLessonFixtures } = require("./lesson-task-fixtures.cjs");

function taskRows(source) {
  const start = source.indexOf("insert into private.lesson_task_catalog");
  const conflict = source.indexOf("on conflict (lesson_id, task_version)", start);
  const end = source.indexOf(";", conflict);
  assert(start >= 0 && end > start, "could not locate pilot task catalog");
  const catalog = source.slice(start, end);
  return [...catalog.matchAll(/\(\s*'([^']+)',\s*(\d+),\s*'([^']+)',\s*'([^']+)',\s*array\[([^\]]+)\],\s*'([wb])'/g)]
    .map((match) => ({
      lessonId: match[1],
      version: Number(match[2]),
      mode: match[3],
      fen: match[4],
      line: [...match[5].matchAll(/'([a-h][1-8][a-h][1-8][qrbn]?)'/g)].map((move) => move[1]),
      playerSide: match[6]
    }));
}

function clientLesson(id) {
  if (id.startsWith("beginner-quest-")) {
    const seedId = id.slice("beginner-quest-".length);
    assert(app.includes(`["${seedId}"`), `could not locate client lesson seed ${seedId}`);
    return app;
  }
  const start = app.indexOf(`{ id: "${id}"`);
  const end = app.indexOf(" },", start);
  assert(start >= 0 && end > start, `could not locate client lesson ${id}`);
  return app.slice(start, end + 2);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function assertAssignmentInvariant(assignment, label) {
  assert(assignment.attempts >= 0, `${label} attempts remain non-negative`);
  assert(assignment.wrongAttempts >= 0, `${label} wrong attempts remain non-negative`);
  assert(assignment.wrongAttempts <= assignment.attempts, `${label} wrong attempts do not exceed attempts`);
  assert.equal(assignment.state === "completed", Boolean(assignment.rewardedAt), `${label} completion/reward state agrees`);
}

function modelSubmit({ task, assignment, actor, moveUci, revision, ledger }) {
  if (assignment.userId !== actor) throw new Error("unavailable");
  if (assignment.state === "completed") return { idempotent: true, assignment };
  if (!Number.isInteger(revision) || revision !== assignment.revision) throw new Error("stale");
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(moveUci)) throw new Error("malformed");
  const game = new globalThis.LessonChess(assignment.fen);
  let played = null;
  try {
    played = game.move({ from: moveUci.slice(0, 2), to: moveUci.slice(2, 4), promotion: moveUci[4] });
  } catch {
    throw new Error("illegal");
  }
  if (!played) throw new Error("illegal");
  const expected = task.line[assignment.step];
  const next = clone(assignment);
  next.revision += 1;
  next.attempts += 1;
  if (moveUci !== expected) {
    next.wrongAttempts += 1;
    return { accepted: false, assignment: next, awarded: 0 };
  }
  next.fen = game.fen();
  next.step += 1;
  while (next.step < task.line.length && game.turn() !== task.playerSide) {
    const reply = task.line[next.step];
    game.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] });
    next.fen = game.fen();
    next.step += 1;
  }
  if (next.step === task.line.length) {
    const key = `${actor}:${task.lessonId}`;
    next.state = "completed";
    next.completedAt = "server";
    next.rewardedAt = "server";
    if (ledger.has(key)) return { accepted: true, assignment: next, awarded: 0, duplicate: true };
    ledger.add(key);
    return { accepted: true, assignment: next, awarded: 50, duplicate: false };
  }
  return { accepted: true, assignment: next, awarded: 0 };
}

async function main() {
  const { Chess } = await import(pathToFileURL(path.join(root, "assets", "vendor", "chess.js-1.0.0.mjs")).href);
  globalThis.LessonChess = Chess;
const tasks = taskRows(migration);
assert.deepEqual(tasks.map((task) => task.lessonId), ["setup", "castle", "mate"]);
assert.equal(tasks.length, 3);
const pawnTasks = taskRows(phaseAMigration);
assert.deepEqual(pawnTasks.map((task) => task.lessonId), ["pawn"]);
assert.equal(pawnTasks.length, 1);
const waveTasks = taskRows(waveMigration);
assert.equal(waveTasks.length, 8, "next opening wave must contain eight task fixtures");
  const expansionTasks = taskRows(expansionMigration);
  assert.equal(expansionTasks.length, 35, "Phase B wave must contain 35 task fixtures");
  tasks.push(...pawnTasks, ...waveTasks, ...expansionTasks);
  const choiceTasks = loadChoiceLessonFixtures(root);
  assert.equal(choiceTasks.size, 21, "Phase C must contain 21 choice fixtures");
  assert.match(choiceMigration, /lesson_task_catalog_choice_contract_check/);
  assert.match(choiceMigration, /choice_options text\[\]/);
  assert.match(choiceMigration, /correct_choice integer/);
  assert.match(choiceMigration, /p_choice <> catalog\.correct_choice/);
  assert.match(choiceMigration, /state = 'completed'/);
  assert.match(choiceMigration, /private\.settle_verified_lesson_task/);
  assert.match(choiceMigration, /verification_mode <> 'practice_only'/);
  for (const fixture of choiceTasks.values()) {
    assert(fixture.choices.length >= 2 && fixture.choices.length <= 6, `${fixture.id} has bounded choice options`);
    assert(fixture.correctChoice >= 1 && fixture.correctChoice <= fixture.choices.length, `${fixture.id} has a valid correct choice`);
    assert.match(choiceMigration, new RegExp(`'${fixture.id}',1,'server_verified_choice'`));
  }

  const expectedLegacyObjectives = {
    setup: { fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR", moves: ["e2e4", "g1f3", "f1c4"] },
    castle: { fen: "r3k2r/8/8/8/8/8/8/R3K2R", moves: ["e1g1", "f1e1", "g1g2"] },
    mate: { fen: "7k/8/6K1/8/8/8/8/5R2", moves: ["f1f8"] },
    pawn: { fen: "8/8/8/8/8/8/4P3/4K2k", moves: ["e2e4"] }
  };

  for (const task of tasks) {
    const lesson = clientLesson(task.lessonId);
    const expected = expectedLegacyObjectives[task.lessonId];
    assert.equal(task.mode, "move_sequence", `${task.lessonId} uses the pilot move mode`);
    if (expected) {
      assert.match(lesson, new RegExp(`fen: "${expected.fen}"`), `${task.lessonId} preserves its existing FEN`);
      for (const move of expected.moves) {
        assert(task.line.includes(move), `${task.lessonId} preserves existing guided move ${move}`);
      }
    }

    const game = new Chess(task.fen);
    for (const uci of task.line) {
      const move = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      assert(move, `${task.lessonId} accepts ${uci}`);
    }
    assert.equal(game.turn(), task.playerSide === "w" ? "b" : "w", `${task.lessonId} completes after a learner move`);
    if (task.lessonId === "mate") assert.equal(game.isCheckmate(), true, "mate finishes in checkmate");
  }

  // Existing browser tutorial responses are deliberately non-deterministic.
  // The private catalog's black moves are server continuations only; its white
  // sequence must stay identical to the existing teaching objective.
  const setup = tasks.find((task) => task.lessonId === "setup");
  assert.deepEqual(setup.line.filter((_, index) => index % 2 === 0), ["e2e4", "g1f3", "f1c4"]);
  const castle = tasks.find((task) => task.lessonId === "castle");
  assert.deepEqual(castle.line.filter((_, index) => index % 2 === 0), ["e1g1", "f1e1", "g1g2"]);
  const pawn = tasks.find((task) => task.lessonId === "pawn");
  assert.deepEqual(pawn.line, ["e2e4"]);
  assert.equal(pawn.playerSide, "w");

  const expectedWave = {
    "beginner-quest-center-spark": ["e2e4", "b8c6", "g1f3", "a8b8", "f1c4"],
    "beginner-quest-queen-pawn-path": ["d2d4", "b8c6", "g1f3", "a8b8", "c1f4"],
    "beginner-quest-two-knights": ["e2e4", "b8c6", "b1c3", "a8b8", "g1f3"],
    "beginner-quest-space-builder": ["d2d4", "b8c6", "c2c4", "a8b8", "b1c3"],
    "beginner-quest-quiet-castle-plan": ["e2e3", "b8c6", "f1e2", "a8b8", "g1f3"],
    "beginner-quest-fianchetto-door": ["g2g3", "b8c6", "f1g2", "a8b8", "g1f3"],
    "beginner-quest-english-step": ["c2c4", "b8c6", "b1c3", "a8b8", "g1f3"],
    "beginner-quest-knight-before-queen": ["b1c3", "b8c6", "e2e4", "a8b8", "g1f3"]
  };
  for (const task of [...waveTasks, ...expansionTasks]) {
    if (waveTasks.includes(task)) {
      assert.deepEqual(task.line, expectedWave[task.lessonId], `${task.lessonId} uses the engine-validated shared line`);
      assert.equal(task.fen, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    }
    assert.equal(task.playerSide, "w");
    assert.equal(task.mode, "move_sequence");
    const game = new Chess(task.fen);
    for (const [index, uci] of task.line.entries()) {
      const move = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      assert(move, `${task.lessonId} accepts ${uci}`);
      assert(!game.isGameOver() || index === task.line.length - 1, `${task.lessonId} does not terminate before its final learner move`);
    }
  }

  // The legacy mate lesson declares a visual follow-up (f8-a8), but its own
  // client skips illegal steps after f1-f8 has already checkmated. The pilot
  // preserves the actual teaching task and intentionally stops at mate.
  const mateLegacyFollowUp = app.match(/mate:\s*\[\["f8",\s*"a8"\]\]/);
  assert(mateLegacyFollowUp, "could not locate the legacy mate follow-up");
  const mateGame = new Chess(expectedLegacyObjectives.mate.fen + " w - - 0 1");
  mateGame.move({ from: "f1", to: "f8" });
  assert.equal(mateGame.isCheckmate(), true, "legacy mate first move checkmates");
  assert.throws(() => mateGame.move({ from: "f8", to: "a8" }), /Invalid move/, "legacy post-mate follow-up is unreachable");
  assert.match(app, /function skipIllegalTutorialSteps\(lesson\)/, "legacy tutorial explicitly skips unreachable follow-ups");

  const ledger = new Set();
  const initial = { userId: "account-a", fen: setup.fen, step: 0, revision: 0, attempts: 0, wrongAttempts: 0, state: "active", completedAt: null, rewardedAt: null };
  assertAssignmentInvariant(initial, "fresh");
  assert.throws(() => modelSubmit({ task: setup, assignment: initial, actor: "account-a", moveUci: "bad", revision: 0, ledger }), /malformed/);
  assert.throws(() => modelSubmit({ task: setup, assignment: initial, actor: "account-a", moveUci: "e2e5", revision: 0, ledger }), /illegal/);
  assert.throws(() => modelSubmit({ task: setup, assignment: initial, actor: "account-b", moveUci: "e2e4", revision: 0, ledger }), /unavailable/);
  const wrong = modelSubmit({ task: setup, assignment: initial, actor: "account-a", moveUci: "e2e3", revision: 0, ledger });
  assert.equal(wrong.accepted, false);
  assert.equal(wrong.awarded, 0);
  assert.equal(wrong.assignment.fen, initial.fen);
  assert.equal(wrong.assignment.wrongAttempts, 1);
  assertAssignmentInvariant(wrong.assignment, "wrong");
  assert.throws(() => modelSubmit({ task: setup, assignment: wrong.assignment, actor: "account-a", moveUci: "e2e4", revision: 0, ledger }), /stale/);
  let completed = wrong.assignment;
  for (const move of ["e2e4", "g1f3", "f1c4"]) {
    const result = modelSubmit({ task: setup, assignment: completed, actor: "account-a", moveUci: move, revision: completed.revision, ledger });
    completed = result.assignment;
    assertAssignmentInvariant(completed, `accepted ${move}`);
    if (move === "f1c4") assert.equal(result.awarded, 50);
  }
  assert.equal(completed.state, "completed");
  assert.equal(completed.rewardedAt, "server");
  assert.equal(completed.completedAt, "server");
  const duplicate = modelSubmit({ task: setup, assignment: completed, actor: "account-a", moveUci: "f1c4", revision: completed.revision, ledger });
  assert.equal(duplicate.idempotent, true);
  assertAssignmentInvariant(duplicate.assignment, "completed replay");
  assert.equal(ledger.size, 1);

  const legacyCompleted = { userId: "account-a", fen: setup.fen, step: setup.line.length, revision: 0, attempts: 0, wrongAttempts: 0, state: "completed", completedAt: "legacy", rewardedAt: "legacy" };
  assertAssignmentInvariant(legacyCompleted, "legacy canonical completion");

  const pawnInitial = { userId: "account-pawn", fen: pawn.fen, step: 0, revision: 0, attempts: 0, wrongAttempts: 0, state: "active", completedAt: null, rewardedAt: null };
  const pawnWrong = modelSubmit({ task: pawn, assignment: pawnInitial, actor: "account-pawn", moveUci: "e2e3", revision: 0, ledger });
  assert.equal(pawnWrong.awarded, 0, "wrong pawn move cannot reward");
  const pawnCompleted = modelSubmit({ task: pawn, assignment: pawnWrong.assignment, actor: "account-pawn", moveUci: "e2e4", revision: pawnWrong.assignment.revision, ledger });
  assert.equal(pawnCompleted.awarded, 50, "fresh pawn completion awards exactly 50");
  assertAssignmentInvariant(pawnCompleted.assignment, "pawn completion");
  const pawnReplay = modelSubmit({ task: pawn, assignment: pawnCompleted.assignment, actor: "account-pawn", moveUci: "e2e4", revision: pawnCompleted.assignment.revision, ledger });
  assert.equal(pawnReplay.idempotent, true, "pawn replay is idempotent");
  assert.equal(pawnReplay.awarded || 0, 0, "pawn replay cannot award twice");

  console.log("PASS setup, castle, mate, and pawn use existing lesson objectives with legal private continuation lines");
  console.log("PASS all promoted FEN/UCI fixture lines are accepted by the project chess.js engine");
  console.log("PASS mate fixture ends in checkmate after its existing guided move");
  console.log("PASS the legacy post-mate follow-up is explicitly recognized as unreachable and is not promoted");
  console.log("PASS modeled malformed, illegal, wrong, stale, foreign, completed, and exact-once transitions match the verifier contract");
  console.log("PASS opening and Phase B SQL fixtures are legal, engine-replayable, and server-verifier compatible");
  console.log("PASS all 21 Phase C choice fixtures expose bounded options while the correct answer remains server-only");
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
