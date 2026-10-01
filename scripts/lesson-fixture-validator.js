"use strict";

// Test-only validator for the production lesson catalog. The parser and chess
// replay live in lesson-task-fixture-data.cjs so migration generation and
// verification cannot silently drift from this report.
const assert = require("node:assert/strict");
const path = require("node:path");
const { validateCatalog } = require("./lesson-task-fixture-data.cjs");

const root = path.resolve(__dirname, "..");

(async () => {
  const { lessons, results } = await validateCatalog(root);
  const ids = lessons.map((lesson) => lesson.id);
  assert.equal(lessons.length, 68, "production lesson catalog must contain exactly 68 lessons");
  assert.equal(new Set(ids).size, 68, "lesson IDs must be unique");
  const counts = results.reduce((all, result) => ({ ...all, [result.status]: (all[result.status] || 0) + 1 }), {});
  for (const result of results) {
    console.log(`${result.status.padEnd(28)} ${result.id} — ${result.reason || `${result.learnerMoves} learner moves, ${result.autoReplies} auto replies; ${result.sequence.join(",")}`}`);
  }
  console.log(`SUMMARY READY=${counts.READY || 0} NEEDS_FIXTURE_REVIEW=${counts.NEEDS_FIXTURE_REVIEW || 0} UNSUITABLE=${counts.UNSUITABLE_FOR_MOVE_VERIFIER || 0}`);
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
