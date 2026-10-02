#!/usr/bin/env node
/* Offline Training Hub contract checks. No network, browser, or database access. */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const root = path.resolve(__dirname, "..");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const migration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260921_daily_puzzle_trust_boundary.sql"), "utf8");

function check(name, fn) {
  try { fn(); console.log(`PASS ${name}`); }
  catch (error) { console.error(`FAIL ${name}: ${error.message}`); process.exitCode = 1; }
}

function extractSupportedLessons() {
  const coreBlock = app.match(/const beginnerTutorialLessons = \[([\s\S]*?)\r?\n\s*\];\r?\n\s*function expandCoreBeginnerTutorialMoves/);
  const packBlock = app.match(/function buildBeginnerTutorialPack\(\) \{[\s\S]*?const seed = \[([\s\S]*?)\r?\n\s*\];\r?\n\s*return seed\.map/);
  assert(coreBlock && packBlock, "could not extract production lesson declarations");
  const core = [...coreBlock[1].matchAll(/\{ id: "([^"]+)", [^\n]*?title: "([^"]+)"/g)].map((match) => ({ id: match[1], title: match[2] }));
  const pack = [...packBlock[1].matchAll(/^\s*\["([^"]+)",\s*"[^"]+",\s*"([^"]+)"/gm)].map((match) => ({ id: `beginner-quest-${match[1]}`, title: match[2] }));
  return [...core, ...pack];
}

const supportedLessons = extractSupportedLessons();
const supportedIds = supportedLessons.map((lesson) => lesson.id);
const catalogBlock = migration.match(/insert into private\.player_progression_lesson_catalog \(lesson_id\)\s*values([\s\S]*?)\s*on conflict \(lesson_id\)/);
assert(catalogBlock, "could not extract server lesson catalog");
const serverCatalog = [...catalogBlock[1].matchAll(/\('([^']+)'\)/g)].map((match) => match[1]);

const modelStart = app.indexOf("function getTrainingHubModel");
const modelEnd = app.indexOf("function applyPlayerProgression", modelStart);
assert(modelStart >= 0 && modelEnd > modelStart, "could not extract production Training Hub model");
const modelSource = app.slice(modelStart, modelEnd);
const skillDefinitionsBlock = app.match(/const TRAINING_HUB_SKILL_DEFINITIONS = Object\.freeze\((\[[\s\S]*?\])\);/);
assert(skillDefinitionsBlock, "could not extract production Training Hub skill definitions");
const trainingHubSkillDefinitions = vm.runInNewContext(skillDefinitionsBlock[1]);
const levelsBlock = app.match(/const learnerLevels = \[([\s\S]*?)\r?\n\s*\];/);
assert(levelsBlock, "could not extract production XP tiers");
const learnerLevels = [...levelsBlock[1].matchAll(/\["([^"]+)",\s*(\d+)\]/g)].map((match) => [match[1], Number(match[2])]);
const context = {
  supportedTrainingLessonOrder: Object.freeze(supportedLessons.map((lesson) => ({ ...lesson }))),
  supportedTrainingLessonIds: new Set(supportedIds),
  authenticatedLessonPilotIds: new Set(supportedIds),
  TRAINING_HUB_ACCURACY_THRESHOLD: 70,
  TRAINING_HUB_WEEKLY_XP_TARGET: 120,
  TRAINING_HUB_SKILL_DEFINITIONS: trainingHubSkillDefinitions,
  learnerLevels
};
const productionModel = vm.runInNewContext(`${modelSource}\ngetTrainingHubModel`, context);

const base = (overrides = {}) => ({
  xp: 0, puzzleAttempts: 0, puzzleCorrect: 0, puzzleFailed: 0, puzzleAccuracy: null,
  streak: 0, dailyPuzzleCompleted: false, dailyGoals: { puzzles: 0, puzzleTarget: 3 },
  weekly: { xp: 0 }, completedLessons: [], ...overrides
});

check("production model is pure and no longer accepts local review state", () => {
  assert.doesNotMatch(modelSource, /hasRecentReview|matchReviews|localStorage|applyPlayerProgression|settlePlayerProgression/);
  assert.match(app, /getTrainingHubModel\(\{ progression: canonicalProgress, profileRating: applicationAuthAccount\?\.profileData\?\.rating \}\)/);
});

check("client and server contain the same 68 supported lesson IDs", () => {
  assert.strictEqual(supportedIds.length, 68);
  assert.strictEqual(serverCatalog.length, 68);
  assert.strictEqual(new Set(supportedIds).size, 68);
  assert.strictEqual(new Set(serverCatalog).size, 68);
  assert.deepStrictEqual(supportedIds, serverCatalog);
});

check("the production model maps every supported lesson to one compact skill", () => {
  const result = productionModel({ progression: base() });
  assert.strictEqual(result.mastery.length, 9);
  assert.strictEqual(result.mastery.reduce((sum, skill) => sum + skill.total, 0), 68);
  assert.ok(result.mastery.every((skill) => skill.total >= 0 && skill.label && skill.explanation));
  assert.ok(result.focus?.key && result.focus?.label && result.focus?.state);
});

check("hub markup stays inside the existing session card", () => {
  assert.match(html, /id="homeSessionCard"[\s\S]*id="homeTrainingHubMetrics"[\s\S]*<\/section>/);
  assert.strictEqual((html.match(/class="[^"]*home-command-session[^"]*training-hub/g) || []).length, 1, "Home must have exactly one Training Hub surface");
  assert.doesNotMatch(html, /class="[^"]*home-next-move[^"]*"/, "obsolete Your Next Move presentation remains on Home");
  assert.doesNotMatch(html, /id="homeNextAction"|id="homeNextReason"|id="homeRecommendations"/, "obsolete recommendation wiring remains in Home markup");
  for (const id of ["homeTrainingDaily", "homeTrainingDailyStatus", "homeTrainingLesson", "homeTrainingLessonStatus", "homeTrainingMomentum", "homeTrainingMilestone"]) {
    assert.strictEqual((html.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, `${id} is not unique`);
  }
});

check("no canonical snapshot is a safe unavailable state", () => {
  const result = productionModel({ progression: null, profileRating: null });
  assert.strictEqual(result.status, "unavailable");
  assert.strictEqual(result.elo, null);
});

check("missing authoritative Elo cannot use a local rating", () => {
  const result = productionModel({ progression: base(), profileRating: null });
  assert.strictEqual(result.elo, null);
  const ratingStart = app.indexOf("const mainRating = document.getElementById(\"homeMainRating\")");
  const ratingEnd = app.indexOf("renderHomeRecentGames();", ratingStart);
  assert(ratingStart >= 0 && ratingEnd > ratingStart, "could not locate Home rating projection");
  assert.doesNotMatch(app.slice(ratingStart, ratingEnd), /getLearnerGameRating|gameStats/);
});

check("unfinished Daily is the first recommendation", () => {
  const result = productionModel({ progression: base({ dailyGoals: { puzzles: 0, puzzleTarget: 3 } }) });
  assert.strictEqual(result.recommendation.homeAction, "daily-puzzle");
  assert.match(result.recommendation.reason, /verified puzzle/);
  assert.equal(result.recentActivity.kind, "none");
});

check("zero attempts do not become low accuracy", () => {
  const result = productionModel({ progression: base({ dailyGoals: { puzzles: 3, puzzleTarget: 3 }, puzzleAccuracy: null }) });
  assert.notStrictEqual(result.recommendation.homePlan, "Tactics");
  assert.match(result.recommendation.label, /Continue/);
});

check("69% recommends Trainer and exactly 70% does not", () => {
  const low = productionModel({ progression: base({ dailyGoals: { puzzles: 3, puzzleTarget: 3 }, puzzleAttempts: 10, puzzleAccuracy: 69 }) });
  const threshold = productionModel({ progression: base({ dailyGoals: { puzzles: 3, puzzleTarget: 3 }, puzzleAttempts: 10, puzzleAccuracy: 70 }) });
  assert.strictEqual(low.recommendation.homePlan, "Tactics");
  assert.strictEqual(low.focus.key, "tactics");
  assert.strictEqual(low.focus.state, "Needs practice");
  assert.notStrictEqual(threshold.recommendation.homePlan, "Tactics");
});

check("canonical performance yields an evidence-based, non-precise learning state", () => {
  const result = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: [supportedIds[0]], puzzleAttempts: 5, puzzleAccuracy: 80, weekly: { xp: 20 } }) });
  assert.equal(result.mastery.find((skill) => skill.completed > 0)?.state, "Improving");
  assert.match(result.recentActivity.label, /20 XP earned this week/);
  assert.ok(result.mastery.every((skill) => !/\d+\.\d+%/.test(skill.state)));
});

check("completed Daily plus 1/3 never routes back to Daily", () => {
  const result = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 1, puzzleTarget: 3 } }) });
  assert.notStrictEqual(result.recommendation.homeAction, "daily-puzzle");
  assert.doesNotMatch(result.recommendation.label, /Complete today's Daily Puzzle/);
  assert.strictEqual(result.daily.completed, true);
  assert.strictEqual(result.daily.puzzles, 1);
});

check("supported-only lesson count and first incomplete selection are deterministic", () => {
  const result = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: [supportedIds[0], "legacy-fabricated-id"] }) });
  assert.strictEqual(result.lessonsCompleted, 1);
  assert.strictEqual(result.nextLesson.id, supportedIds[1]);
  assert.equal(result.focus.completed, 0);
  assert.equal(result.recommendation.homeAction, "lesson-task");
});

check("completion advances the same canonical recommendation engine", () => {
  const first = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: [] }) });
  const next = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: [supportedIds[0]] }) });
  assert.notStrictEqual(first.nextLesson.id, next.nextLesson.id);
  assert.notStrictEqual(first.recommendation.lessonId, next.recommendation.lessonId);
});

check("all supported lessons complete advances past lesson recommendation", () => {
  const result = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: supportedIds, weekly: { xp: 120 } }) });
  assert.strictEqual(result.nextLesson, null);
  assert.strictEqual(result.recommendation.siteTab, "play");
  assert.equal(result.focus.state, "Strong");
});

check("weekly XP 119 recommends practice and exactly 120 does not", () => {
  const unfinished = { dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: supportedIds, weekly: { xp: 119 } };
  const atTarget = { ...unfinished, weekly: { xp: 120 } };
  assert.strictEqual(productionModel({ progression: base(unfinished) }).recommendation.homePlan, "adaptive");
  assert.notStrictEqual(productionModel({ progression: base(atTarget) }).recommendation.homePlan, "adaptive");
});

check("canonical streak and accuracy are rendered, with zero-attempt accuracy as —", () => {
  assert.match(app, /Streak \$\{trainingHub\.streak/);
  assert.match(app, /const accuracyLabel = trainingHub\.puzzleAccuracy === null \? "Accuracy —"/);
  assert.match(html, /Elo — · XP — · Accuracy —/);
});

check("post-lesson focus and recent activity remain canonical", () => {
  const result = productionModel({ progression: base({ dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: [supportedIds[0]], weekly: { xp: 50 }, streak: 2, puzzleAttempts: 0, puzzleAccuracy: null }) });
  assert.equal(result.streak, 2);
  assert.equal(result.puzzleAccuracy, null);
  assert.match(result.recentActivity.label, /50 XP earned this week/);
  assert.match(result.recommendation.reason, /supported lessons/);
});

check("account switch/loading cannot expose a prior canonical snapshot", () => {
  assert.match(app, /playerProgressionState = \{ status: "idle", data: null \}/);
  assert.match(app, /playerProgressionRefreshEpoch = 0/);
  assert.match(app, /authenticated\s*\?\s*\["Progression is loading\./);
});

check("legacy/local values cannot replace canonical values", () => {
  const result = productionModel({ progression: base({ xp: 12, streak: 4, puzzleAttempts: 10, puzzleAccuracy: 90, dailyGoals: { puzzles: 2, puzzleTarget: 3 }, weekly: { xp: 119 } }), profileRating: 1460 });
  assert.strictEqual(result.elo, 1460);
  assert.strictEqual(result.weeklyXp, 119);
  assert.strictEqual(result.streak, 4);
  assert.strictEqual(result.daily.puzzles, 2);
});
