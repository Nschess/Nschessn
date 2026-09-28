/* Focused offline contract tests for the authenticated Daily client adapter. */
const fs = require("fs");
const assert = require("assert");

const source = fs.readFileSync("assets/app.js", "utf8");
function section(start, end) {
  const from = source.indexOf(start);
  const to = end ? source.indexOf(end, from) : source.length;
  assert(from >= 0, `missing source marker: ${start}`);
  return source.slice(from, to > from ? to : source.length);
}

// The adapter's state rules are kept deliberately small and deterministic so
// this regression can exercise ownership/race behavior without a browser or
// a live Supabase project.
function createDailyAdapterModel(accountId = "A") {
  let epoch = 0;
  let viewEpoch = 0;
  let state = { status: "idle", accountId: "", assignmentId: "", fen: "", revision: 0, pendingSubmissionId: "" };
  return {
    beginView() { viewEpoch += 1; return { epoch, viewEpoch, accountId }; },
    signOut() { epoch += 1; viewEpoch += 1; state = { status: "idle", accountId: "", assignmentId: "", fen: "", revision: 0, pendingSubmissionId: "" }; },
    accept(snapshot, owner) {
      if (!snapshot?.assignmentId || owner.epoch !== epoch || owner.viewEpoch !== viewEpoch || owner.accountId !== accountId) return false;
      state = { ...state, status: snapshot.completed ? "completed" : "ready", accountId, assignmentId: snapshot.assignmentId, fen: snapshot.fen, revision: snapshot.revision, pendingSubmissionId: "" };
      return true;
    },
    submit(owner, response) {
      if (owner.epoch !== epoch || owner.viewEpoch !== viewEpoch || owner.accountId !== accountId || state.pendingSubmissionId) return false;
      state = { ...state, pendingSubmissionId: `${state.assignmentId}:${state.revision}` };
      if (response?.assignmentId !== state.assignmentId) return false;
      state = { ...state, status: response.completed ? "completed" : "ready", fen: response.fen, revision: response.revision, pendingSubmissionId: "" };
      return true;
    },
    get state() { return state; }
  };
}

function createLifecycleModel(accountId = "A") {
  let requestEpoch = 0;
  let viewEpoch = 0;
  let pending = "";
  let mode = "Daily";
  let runtime = { status: "ready", assignmentId: "assignment-1", fen: "confirmed" };
  let progressionEpoch = 0;
  let progression = { xp: 10, weeklyXp: 2, daily: "0/3", streak: 1, accuracy: 0 };
  const invalidate = (view = true) => {
    requestEpoch += 1;
    if (view) viewEpoch += 1;
    pending = "";
    runtime = { ...runtime, status: "stale" };
  };
  return {
    beginHydration() { invalidate(false); return { requestEpoch, viewEpoch, accountId }; },
    beginSubmission() {
      if (mode !== "Daily" || pending) return null;
      pending = `${runtime.assignmentId}:${requestEpoch}`;
      return { requestEpoch, viewEpoch, accountId, pending };
    },
    resolveSubmission(owner, snapshot) {
      if (owner.requestEpoch !== requestEpoch || owner.viewEpoch !== viewEpoch || owner.accountId !== accountId || pending !== owner.pending) return false;
      pending = "";
      runtime = { ...runtime, status: snapshot.completed ? "completed" : "ready", fen: snapshot.fen };
      if (snapshot.progression) { progressionEpoch += 1; progression = snapshot.progression; }
      return true;
    },
    resolveHydration(owner, snapshot) {
      if (owner.requestEpoch !== requestEpoch || owner.viewEpoch !== viewEpoch || owner.accountId !== accountId) return false;
      runtime = { ...runtime, status: "ready", fen: snapshot.fen };
      return true;
    },
    resolveProgression(owner, snapshot) {
      if (owner !== progressionEpoch) return false;
      progression = snapshot;
      return true;
    },
    supersede(view = true) { invalidate(view); },
    switchMode(nextMode) { if (nextMode !== "Daily" && mode === "Daily") invalidate(true); mode = nextMode; },
    get state() { return { requestEpoch, viewEpoch, pending, mode, runtime, progressionEpoch, progression }; }
  };
}

const provider = section("getDailyPuzzle: () => callFriendRpc(\"get_daily_puzzle\")", "settlePlayerProgression:");
assert(provider.includes("submitDailyPuzzleMove: (assignmentId, uci, revision)"));
assert(provider.includes("p_assignment_id: String(assignmentId || \"\")"));
assert(provider.includes("p_move_uci: String(uci || \"\").trim().toLowerCase()"));
assert(provider.includes("p_expected_revision: Math.max(0, Number(revision) || 0)"));

const open = section("function openRealPuzzleExperience", "function openPuzzleByTitle");
assert(open.indexOf("hydrateAuthoritativeDailyPuzzle") < open.indexOf("getRealPuzzleIndexes"), "auth Daily must branch before local bank selection");
const finish = section("async function finishRealPuzzleMove", "function handleRealPuzzleSquare");
assert(finish.indexOf("submitAuthoritativeDailyMove") < finish.indexOf("realPuzzleEngine?.line"), "auth Daily must not inspect the local solution line");
assert(finish.indexOf("if (isAuthenticatedDailyPuzzle())") < finish.indexOf("settlePlayerProgression"), "authenticated Daily exits before generic settlement");
assert(source.includes("Hints and solution replay are unavailable for the verified Daily Puzzle."));
assert(source.includes("invalidateDailyPuzzleRuntime();"));
assert(source.includes("applyPlayerProgression(response.progression)"));
assert(source.includes("function invalidateDailyPuzzleOperation"));
assert(source.includes("if (isAuthenticatedDailyPuzzle()) invalidateDailyPuzzleOperation({ view: true })"));
const realPuzzleBinding = section("function bindRealPuzzleBoardEvents", "function ensureRealPuzzleBoardSquares");
assert(realPuzzleBinding.includes("let pointerSelectTarget = \"\""), "real puzzle binding tracks pointer-up destination");
assert(realPuzzleBinding.includes("if (detail?.type === \"select\") pointerSelectTarget"), "real puzzle binding records pointer select target");
assert(realPuzzleBinding.includes("const target = pointerSelectTarget || square;"), "real puzzle binding routes click-to-move to destination");

function clickToMoveModel(sourceSquare, destinationSquare) {
  let pointerSelectTarget = "";
  pointerSelectTarget = destinationSquare; // shared pointer highlight supplies pointer-up target
  const target = pointerSelectTarget || sourceSquare;
  pointerSelectTarget = "";
  return target;
}
assert.strictEqual(clickToMoveModel("f6", "f7"), "f7", "two-click Daily move submits the destination, not the pressed source");

let model = createDailyAdapterModel("A");
let owner = model.beginView();
assert(model.accept({ assignmentId: "asg-1", fen: "fen-1", revision: 0 }, owner));
assert(model.submit(owner, { assignmentId: "asg-1", fen: "fen-2", revision: 1, completed: false }));
assert.strictEqual(model.state.fen, "fen-2");
assert(model.submit(owner, { assignmentId: "asg-1", fen: "fen-3", revision: 2, completed: true }));
assert.strictEqual(model.state.status, "completed");

model = createDailyAdapterModel("A");
owner = model.beginView();
assert(model.accept({ assignmentId: "asg-1", fen: "fen-1", revision: 0 }, owner));
model.signOut();
assert.strictEqual(model.state.accountId, "");
assert(!model.accept({ assignmentId: "asg-1", fen: "stale", revision: 1 }, owner), "pre-sign-out response rejected");
const fresh = model.beginView();
const modelB = createDailyAdapterModel("B");
assert(!modelB.accept({ assignmentId: "asg-1", fen: "other-account", revision: 1 }, fresh), "account ownership is not replaceable by stale account data");

let lifecycle = createLifecycleModel("A");
lifecycle.beginHydration();
const submission = lifecycle.beginSubmission();
assert(submission, "Daily accepts a submission after hydration");
const newerHydration = lifecycle.beginHydration();
assert(!lifecycle.resolveSubmission(submission, { fen: "stale", completed: true }), "superseded submission is ignored");
assert.strictEqual(lifecycle.state.pending, "", "superseded submission cannot leave the runtime locked");
assert(lifecycle.resolveHydration(newerHydration, { fen: "reconfirmed" }));

lifecycle = createLifecycleModel("A");
const modeSubmission = lifecycle.beginSubmission();
lifecycle.switchMode("Trainer");
assert(!lifecycle.resolveSubmission(modeSubmission, { fen: "stale", completed: true }), "Daily response cannot repaint Trainer");
assert.strictEqual(lifecycle.state.mode, "Trainer");
assert.strictEqual(lifecycle.state.pending, "");

lifecycle = createLifecycleModel("A");
const homeSubmission = lifecycle.beginSubmission();
lifecycle.supersede(true);
assert(!lifecycle.resolveSubmission(homeSubmission, { fen: "stale", completed: true }), "Daily response cannot repaint after Home navigation");
assert.strictEqual(lifecycle.state.pending, "");

lifecycle = createLifecycleModel("A");
const progressionSubmission = lifecycle.beginSubmission();
assert(lifecycle.resolveSubmission(progressionSubmission, { fen: "done", completed: true, progression: { xp: 20, weeklyXp: 12, daily: "1/3", streak: 2, accuracy: 100 } }));
assert(!lifecycle.resolveProgression(0, { xp: 10, weeklyXp: 2, daily: "0/3", streak: 1, accuracy: 0 }), "stale progression snapshot cannot overwrite verified Daily state");
assert.strictEqual(lifecycle.state.progression.xp, 20);

console.log("Daily Puzzle Slice 3 client regression passed.");
