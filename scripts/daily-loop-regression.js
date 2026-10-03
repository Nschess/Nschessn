#!/usr/bin/env node
/*
 * Offline, scenario-driven checks for the Phase E Daily improvement loop.
 * The model under test is extracted from assets/app.js; this file does not
 * reimplement recommendation decisions or access a database/browser.
 */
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
const productionModel = vm.runInNewContext(`${modelSource}\ngetTrainingHubModel`, {
  supportedTrainingLessonOrder: Object.freeze(supportedLessons.map((lesson) => ({ ...lesson }))),
  supportedTrainingLessonIds: new Set(supportedIds),
  authenticatedLessonPilotIds: new Set(supportedIds),
  TRAINING_HUB_ACCURACY_THRESHOLD: 70,
  TRAINING_HUB_WEEKLY_XP_TARGET: 120,
  TRAINING_HUB_SKILL_DEFINITIONS: trainingHubSkillDefinitions,
  learnerLevels
});

const base = (overrides = {}) => ({
  xp: 0, puzzleAttempts: 0, puzzleCorrect: 0, puzzleFailed: 0, puzzleAccuracy: null,
  streak: 0, dailyPuzzleCompleted: false, dailyGoals: { puzzles: 0, puzzleTarget: 3 },
  weekly: { xp: 0 }, completedLessons: [], ...overrides
});

const homeRendererStart = app.indexOf("function renderHomeDashboard");
const homeRendererEnd = app.indexOf("function ", homeRendererStart + 12);
const homeRenderer = app.slice(homeRendererStart, homeRendererEnd > homeRendererStart ? homeRendererEnd : homeRendererStart + 12000);
const sessionRendererStart = app.indexOf("function renderPremiumHomeExperience");
const sessionRendererEnd = app.indexOf("function getDailyMotivation", sessionRendererStart);
const sessionRenderer = app.slice(sessionRendererStart, sessionRendererEnd);

check("new player starts with an actionable verified Daily recommendation", () => {
  const result = productionModel({ progression: base() });
  assert.strictEqual(result.status, "ready");
  assert.strictEqual(result.recommendation.homeAction, "daily-puzzle");
  assert.strictEqual(result.daily.puzzles, 0);
  assert.strictEqual(result.daily.target, 3);
  assert.strictEqual(result.puzzleAccuracy, null);
});

check("returning player sees canonical next action after Daily completion", () => {
  const result = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 1, puzzleTarget: 3 } }) });
  assert.strictEqual(result.daily.completed, true);
  assert.strictEqual(result.daily.puzzles, 1);
  assert.notStrictEqual(result.recommendation.homeAction, "daily-puzzle");
  assert.doesNotMatch(result.recommendation.label, /Complete today's Daily Puzzle/);
});

check("low verified accuracy routes to Trainer while zero attempts remain neutral", () => {
  const low = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, puzzleAttempts: 10, puzzleAccuracy: 69 }) });
  const empty = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 } }) });
  assert.strictEqual(low.recommendation.homePlan, "Tactics");
  assert.notStrictEqual(empty.recommendation.homePlan, "Tactics");
  assert.strictEqual(empty.puzzleAccuracy, null);
});

check("lesson and game next actions advance from canonical completion", () => {
  const lesson = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 } }) });
  const afterLesson = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: [supportedIds[0]] }) });
  const allDone = productionModel({ progression: base({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 3, puzzleTarget: 3 }, completedLessons: supportedIds, weekly: { xp: 120 } }) });
  assert.strictEqual(lesson.recommendation.homeAction, "lesson-task");
  assert.notStrictEqual(lesson.recommendation.lessonId, afterLesson.recommendation.lessonId);
  assert.strictEqual(allDone.recommendation.siteTab, "play");
});

check("all canonical loop fields remain presentation-ready", () => {
  const result = productionModel({ profileRating: 1460, progression: base({ xp: 80, weekly: { xp: 119 }, streak: 4, puzzleAttempts: 5, puzzleAccuracy: 80, dailyGoals: { puzzles: 2, puzzleTarget: 3 }, dailyPuzzleCompleted: false }) });
  assert.strictEqual(result.elo, 1460);
  assert.strictEqual(result.weeklyXp, 119);
  assert.strictEqual(result.streak, 4);
  assert.strictEqual(result.puzzleAccuracy, 80);
  assert.strictEqual(result.daily.puzzles, 2);
  assert.strictEqual(result.daily.target, 3);
  assert.strictEqual(result.daily.completed, false);
  assert.strictEqual(result.daily.remaining, 1);
});

check("Home keeps unavailable accuracy truthful when attempts exist without a canonical percentage", () => {
  assert.match(homeRenderer, /const puzzleAttempts = Number\(canonicalProgress\?\.puzzleAttempts\);/);
  assert.match(homeRenderer, /const puzzleAccuracy = Number\(canonicalProgress\?\.puzzleAccuracy\);/);
  assert.match(homeRenderer, /hasPuzzleAccuracy = Number\.isFinite\(puzzleAttempts\)[\s\S]*?puzzleAccuracy >= 0[\s\S]*?puzzleAccuracy <= 100/);
  assert.match(homeRenderer, /homePuzzleAccuracy\.textContent = hasPuzzleAccuracy \? `\$\{Math\.round\(puzzleAccuracy\)\}%` : "—"/);
  assert.match(homeRenderer, /Puzzle accuracy is unavailable in the canonical snapshot/);
});

check("server catalog and client lesson path remain exactly aligned", () => {
  assert.strictEqual(supportedIds.length, 68);
  assert.strictEqual(new Set(supportedIds).size, 68);
  assert.deepStrictEqual(supportedIds, serverCatalog);
});

check("signed-out and loading Home states do not claim local progress", () => {
  assert.match(sessionRenderer, /Sign in to track canonical progress and get a focused next step/);
  assert.match(sessionRenderer, /Signed out · canonical progress unavailable/);
  assert.match(sessionRenderer, /Sign in to track/);
  assert.match(sessionRenderer, /Today’s ritual: sign in to personalize/);
  assert.match(sessionRenderer, /Today’s ritual: canonical progress is loading/);
  assert.match(sessionRenderer, /authenticated \? "Canonical progress is loading" : "Sign in to load progress"/);
  assert.doesNotMatch(sessionRenderer, /: getDailyGoalsProgress\(\)/);
  assert.match(homeRenderer, /dailyGoal\.textContent = "Daily: —"/);
  assert.match(homeRenderer, /Sign in to track Daily progress/);
  assert.match(homeRenderer, /Sign in to track verified progress/);
  assert.match(homeRenderer, /Sign in to track XP/);
  assert.match(homeRenderer, /const currentStreak = canonicalProgress \? canonicalProgress\.streak : null/);
  assert.match(homeRenderer, /currentStreak === null \? "—"/);
  assert.match(homeRenderer, /Sign in to track your streak/);
});

check("Home keeps canonical progress metrics balanced on desktop and mobile", () => {
  const css = fs.readFileSync(path.join(root, "assets", "app.css"), "utf8");
  assert.match(css, /home-progress-stats\s*\{\s*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?home-progress-stats\s*\{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
});

check("Home Elo uses the authoritative profile rating only", () => {
  assert.match(homeRenderer, /const authoritativeRating = authenticated \? Number\(applicationAuthAccount\?\.profileData\?\.rating\) : NaN/);
  assert.match(homeRenderer, /hasAuthoritativeRating \? String\(Math\.max\(400, Math\.round\(authoritativeRating\)\)\) : "—"/);
  assert.match(homeRenderer, /authenticated \? "Awaiting authoritative profile rating\." : "Sign in to see your rating\."/);
  assert.doesNotMatch(homeRenderer, /mainRating\)[\s\S]{0,160}getLearnerGameRating/);
});

check("Daily completion and canonical progression remain server-owned", () => {
  assert.match(sessionRenderer, /trainingHub\.daily\.completed/);
  assert.match(sessionRenderer, /Daily Puzzle complete · canonical result saved · goal progress/);
  assert.match(sessionRenderer, /Today’s verified Daily Puzzle is complete · Daily goal progress/);
  assert.match(sessionRenderer, /complete · Daily goal \$\{goal\.progress\}/);
  assert.match(sessionRenderer, /document\.createElement\(goal\.done \? "div" : "a"\)/);
  assert.match(sessionRenderer, /if \(!goal\.done\) \{[\s\S]*?link\.href = goal\.href/);
  assert.match(app, /submit_daily_puzzle_move/);
  assert.match(app, /refreshPlayerProgression/);
  assert.match(app, /playerProgressionEpoch/);
});

check("Saved Review copy is explicitly local and cannot masquerade as canonical history", () => {
  assert.match(homeRenderer, /continueTitle\.textContent = "Open saved review"/);
  assert.match(homeRenderer, /continueNote\.textContent = "Saved on this device · review only"/);
  assert.match(homeRenderer, /const latestReadyReview = authenticated \? matchReviews\.find/);
});

check("Home exposes one compact Training Hub surface", () => {
  assert.strictEqual((html.match(/class="[^\"]*home-command-session[^\"]*training-hub/g) || []).length, 1);
  assert.strictEqual((html.match(/id="homeSessionCard"/g) || []).length, 1);
  assert.strictEqual((html.match(/id="homeTrainingHubMetrics"/g) || []).length, 1);
});

console.log("Daily loop regression complete.");
