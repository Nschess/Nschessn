"use strict";

// This is intentionally a source-contract regression.  The browser adapter
// lives inside the application closure, so loading the entire app in Node
// would require fabricating a browser, auth session, and chess engine.  The
// checks below inspect the production functions and their exact server
// boundary instead of reimplementing the lesson algorithm in a second model.
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.resolve(__dirname, "..");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
const { loadVerifiedLessonFixtures, loadChoiceLessonFixtures } = require("./lesson-task-fixtures.cjs");

function section(startNeedle, endNeedle) {
  const start = app.indexOf(startNeedle);
  assert(start >= 0, `missing production section: ${startNeedle}`);
  const end = endNeedle ? app.indexOf(endNeedle, start) : app.length;
  assert(end > start, `missing production section end: ${endNeedle}`);
  return app.slice(start, end);
}

const provider = section('getPlayerProgression: () => callFriendRpc("get_player_progression")', 'getDailyPuzzle: () => callFriendRpc("get_daily_puzzle")');
assert(provider.includes('callFriendRpc("get_lesson_task"'), "lesson hydration must use get_lesson_task");
assert(provider.includes('p_lesson_id: String(lessonId || "").trim()'), "hydration must send only the lesson identity");
assert(provider.includes('callFriendRpc("submit_lesson_task_move"'), "lesson moves must use submit_lesson_task_move");
assert(provider.includes('callFriendRpc("submit_lesson_task_choice"'), "choice lessons must use submit_lesson_task_choice");
assert(provider.includes('p_assignment_id: String(assignmentId || "")'), "submission must send assignment_id");
assert(provider.includes('p_move_uci: String(moveUci || "").trim().toLowerCase()'), "submission must send move_uci");
assert(provider.includes('p_expected_revision: Math.max(0, Number(revision) || 0)'), "submission must send expected_revision");
assert(!provider.includes("p_correct"), "client must not submit correctness");
assert(!provider.includes("p_completed"), "client must not submit completion");
assert(!provider.includes("p_xp"), "client must not submit XP");
assert(!provider.includes("p_reward"), "client must not submit reward data");
assert(!provider.includes("p_event"), "client must not submit an event key");
assert(!provider.includes("p_solution"), "client must not submit the private solution");
assert(provider.includes('p_choice: Math.max(1, Math.min(6, Number(choice) || 0))'), "choice submission must send only a bounded choice");

const pilot = section('const authenticatedLessonPilotIds', 'let streak =');
for (const pilotId of [...loadVerifiedLessonFixtures(root).keys(), ...loadChoiceLessonFixtures(root).keys()]) {
  assert(pilot.includes(`"${pilotId}"`), `authenticated verifier set must include ${pilotId}`);
}
const responseNormalizer = section('function normalizeLessonTaskResponse', 'function invalidateLessonTaskRuntime');
for (const field of ["fen", "revision", "attempts", "wrongAttempts", "state", "completed", "progression", "choices"]) {
  assert(responseNormalizer.includes(`${field}:`), `server response must normalize ${field}`);
}
const hydrate = section('async function hydrateAuthenticatedLessonTask', 'function lessonMoveUci');
assert(hydrate.includes('provider.getLessonTask(normalizedLessonId)'), "pilot hydration must call the provider");
assert(hydrate.includes('requestEpoch !== lessonTaskRequestEpoch'), "stale hydration must be rejected");
assert(hydrate.includes('viewEpoch !== lessonTaskViewEpoch'), "route/view-stale hydration must be rejected");
assert(hydrate.includes('accountId !== currentAccountId'), "account-stale hydration must be rejected");
assert(hydrate.includes('tutorialGame = new CoachChess(response.fen)'), "server FEN must replace local board state");
assert(hydrate.includes('applyPlayerProgression(response.progression)'), "returned progression must be adopted canonically");
assert(hydrate.includes('void refreshPlayerProgression()'), "completed hydration without a snapshot must refresh progression");
assert(hydrate.includes('completionPresentation: response.completed ? "saved" : "pending"'), "legacy-completed hydration must be marked as already saved");
assert(hydrate.includes('else if (response.completed)'), "completed hydration must refresh canonical progression");
assert(!hydrate.includes('addPuzzleXp('), "hydration must never mint local XP");

const submit = section('async function submitAuthenticatedLessonTaskMove', 'let streak =');
assert(submit.includes('provider.submitLessonTaskMove(runtime.assignmentId, uci, runtime.revision)'), "pilot submission must use assignment/revision ownership");
assert(submit.includes('lessonTaskPendingSubmissionId'), "duplicate pending submissions must be blocked and owned");
assert(submit.includes('lessonTaskPendingSubmissionId !== submissionId'), "old responses must not clear a newer pending submission");
assert(submit.includes('requestEpoch !== lessonTaskRequestEpoch'), "stale submission responses must be rejected");
assert(submit.includes('viewEpoch !== lessonTaskViewEpoch'), "route-stale submission responses must be rejected");
assert(submit.includes('accountId !== currentAccountId'), "account-stale submission responses must be rejected");
assert(submit.includes('lessonTaskRuntime = {'), "server response must replace runtime state");
assert(submit.includes('tutorialGame = new CoachChess(response.fen)'), "submission response FEN must replace the board");
assert(submit.includes('applyPlayerProgression(response.progression)'), "completion response progression must be canonical");
assert(submit.includes('hydrateAuthenticatedLessonTask(runtime.lessonId, { reason: "retry" })'), "unknown/error results must rehydrate authoritatively");
assert(submit.includes('completionPresentation: response.completed ? "earned" : "pending"'), "new completion must be marked as newly earned");
assert(submit.includes('renderBeginnerTutorial(false)'), "server response must rerender the lesson surface");
assert(submit.includes('setTutorialCoach(response.completed'), "completion response must present the canonical reward outcome");
assert(!submit.includes('addPuzzleXp('), "submission response must never mint local XP");
assert(!submit.includes('settlePlayerProgression('), "pilot submission must never use generic lesson settlement");
assert(!submit.includes('correct:'), "pilot submission must not manufacture correctness");
assert(!submit.includes('xpAward'), "pilot submission must not manufacture rewards");

const choiceSubmit = section('async function submitAuthenticatedLessonTaskChoice', 'let streak =');
assert(choiceSubmit.includes('provider.submitLessonTaskChoice(runtime.assignmentId, choice, runtime.revision)'), "choice submission must use assignment/revision ownership");
assert(choiceSubmit.includes('lessonTaskPendingSubmissionId'), "choice submissions must share duplicate-pending protection");
assert(choiceSubmit.includes('requestEpoch !== lessonTaskRequestEpoch'), "stale choice responses must be rejected");
assert(choiceSubmit.includes('viewEpoch !== lessonTaskViewEpoch'), "route-stale choice responses must be rejected");
assert(choiceSubmit.includes('accountId !== currentAccountId'), "account-stale choice responses must be rejected");
assert(choiceSubmit.includes('applyPlayerProgression(response.progression)'), "choice completion must adopt canonical progression");
assert(choiceSubmit.includes('hydrateAuthenticatedLessonTask(runtime.lessonId, { reason: "retry" })'), "choice failures must rehydrate authoritatively");
assert(choiceSubmit.includes('completionPresentation: response.completed ? "earned" : "pending"'), "choice completion must distinguish newly earned reward");
assert(!choiceSubmit.includes('settlePlayerProgression('), "choice submission must never use generic lesson settlement");
assert(!choiceSubmit.includes('correct:'), "choice submission must not manufacture correctness");
assert(!choiceSubmit.includes('xpAward'), "choice submission must not manufacture rewards");

const render = section('function renderBeginnerTutorial', 'function setupBeginnerTutorial');
const quizRender = section('function renderTutorialQuiz', 'function renderTutorialAchievements');
assert(render.includes('Loading the server-verified lesson position'), "authenticated pilots must not paint a local canonical board before hydration");
assert(render.includes('void hydrateAuthenticatedLessonTask(lesson.id)'), "pilot view must trigger authoritative hydration");
assert(render.includes('if (pilotRuntime) resetBoard = false'), "hydrated pilot state must not be reset by legacy rendering");
assert(render.includes('pilotRuntime.completed ? 100 : 0'), "pilot progress must reflect server completion");
assert(render.includes('if (!pilotRuntime) saveBeginnerTutorialState()'), "pilot state must not be persisted as a local completion claim");
assert(render.includes('Already complete · reward saved'), "legacy-completed pilots must not look newly rewarded");
assert(render.includes('Reward earned: +50 XP'), "newly completed pilots must show the canonical +50 XP outcome");
assert(render.includes('Reward: +${lesson.reward.xp} XP, +${lesson.reward.coins} coins'), "non-pilot lesson presentation must remain compatible");
assert(quizRender.includes('runtime.taskMode === "server_verified_choice"'), "choice pilots must render server-supplied choices");
assert(quizRender.includes('submitAuthenticatedLessonTaskChoice(index + 1)'), "choice clicks must use the authenticated choice adapter");

const moveHandler = section('function handleTutorialSquare', 'function completeTutorialQuiz');
assert(moveHandler.includes('submitAuthenticatedLessonTaskMove(lessonMoveUci(attemptedLegalMove))'), "legal pilot moves must be submitted to the server");
assert(moveHandler.includes('The server will verify the lesson step'), "client must present legality as UX, not correctness");

const legacyGuards = section('function completeTutorialMove', 'function renderTutorialQuiz');
assert(legacyGuards.includes('if (isAuthenticatedLessonPilot(lesson?.id))'), "legacy move completion must be blocked for pilots");
assert(legacyGuards.includes('function completeTutorialQuiz'), "legacy quiz completion must remain available outside pilots");
assert(legacyGuards.includes('This pilot lesson completes only after the server verifies its task.'), "legacy quiz path must not reward pilots");

const lifecycle = section('function invalidateLessonTaskRuntime', 'let streak =');
assert(lifecycle.includes('lessonTaskRequestEpoch += 1'), "account/route invalidation must advance request ownership");
assert(lifecycle.includes('lessonTaskViewEpoch += 1'), "account/route invalidation must advance view ownership");
assert(lifecycle.includes('lessonTaskPendingSubmissionId = ""'), "account/route invalidation must release pending ownership");
assert(app.includes('invalidateLessonTaskRuntime({ clearRuntime: true, view: true });'), "account reset must clear pilot runtime");
assert(app.includes('if (lessonTaskRuntime && config.tab !== "tutorial") invalidateLessonTaskRuntime'), "leaving tutorial must invalidate pilot responses");
assert(app.includes('if (config.tab === "tutorial" && isApplicationAuthenticated())'), "returning to tutorial must rehydrate an authenticated pilot");
assert(app.includes('hydrateAuthenticatedLessonTask(activeLesson.id, { reason: "route" })'), "tutorial route return must use authoritative hydration");
assert(render.includes('lessonTaskRuntime.lessonId !== String(lesson.id || "")'), "switching lessons must invalidate the previous lesson response");

const home = section('function getTrainingHubModel', 'function applyPlayerProgression');
assert(home.includes('homeAction: "lesson-task"'), "Training Hub must expose a real pilot lesson action");
assert(home.includes('lessonId: nextLesson.id'), "lesson action must carry the canonical lesson identity");
assert(app.includes('if (action === "lesson-task")'), "home action dispatcher must support pilot lessons");
assert(app.includes('openAuthenticatedLessonById'), "pilot lesson action must open the interactive tutorial");
assert(submit.includes('renderHomeDashboard()'), "completion response must refresh the Training Hub");
assert(hydrate.includes('renderHomeDashboard()'), "completed hydration must refresh the Training Hub");
assert(app.includes('settlePlayerProgression(`lesson:${lesson.id}:completed`'), "non-pilot lessons must retain their existing settlement path");

console.log("Lesson task client regression passed.");
