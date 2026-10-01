"use strict";

// The private task catalog is the single fixture source for live harnesses.
// Parsing the reviewed migrations keeps security/browser probes aligned with
// the exact server-owned solution lines instead of maintaining a second pilot
// list in each harness.
const fs = require("node:fs");
const path = require("node:path");

const migrationNames = [
  "20260925_interactive_lesson_task_foundation.sql",
  "20260926_interactive_lesson_capabilities_pawn.sql",
  "20260929_interactive_lesson_wave_opening.sql",
  "20261001_interactive_lesson_wave_expansion.sql"
];

function sqlString(value) {
  return String(value || "").replace(/''/g, "'");
}

function loadVerifiedLessonFixtures(root) {
  const rows = new Map();
  for (const name of migrationNames) {
    const file = path.join(root, "supabase", "migrations", name);
    if (!fs.existsSync(file)) continue;
    const source = fs.readFileSync(file, "utf8");
    const rowPattern = /\(\s*'([^']+)'\s*,\s*1\s*,\s*'move_sequence'\s*,\s*'([^']+)'\s*,\s*array\[([^\]]+)\]\s*,\s*'([wb])'\s*,\s*50\s*,\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*(?:true|false)\s*\)/g;
    for (const match of source.matchAll(rowPattern)) {
      const solutionUci = [...match[3].matchAll(/'([^']+)'/g)].map((value) => value[1]);
      const playerSide = match[4];
      const learnerParity = playerSide === "w" ? 0 : 1;
      rows.set(match[1], {
        id: match[1],
        startingFen: match[2],
        solutionUci,
        playerSide,
        title: sqlString(match[5]),
        prompt: sqlString(match[6]),
        theme: sqlString(match[7]),
        moves: solutionUci.filter((_, index) => index % 2 === learnerParity)
      });
    }
  }
  return rows;
}

function fixturePilots(root) {
  const fixtures = loadVerifiedLessonFixtures(root);
  const safeWrongMoves = {
    e2e4: "e2e3", g1f3: "g1h3", d2d4: "d2d3", c2c4: "c2c3", b1c3: "b1a3",
    a1a8: "a1a2", a1a4: "a1a2", a1a3: "a1a2", a1a7: "a1a2", g1g4: "g1f3",
    d1h5: "d1d2", d1d5: "d1d2", c4f7: "c4d5", c4e6: "c4d5", e5d6: "e5e6",
    a7a8q: "a7a6", h1h7: "h1h2", e2d3: "e2e3", f5e7: "f5g7", d3f4: "d3e5",
    h2h3: "h2h4", g2g3: "g2g4", e2e3: "e2e4"
  };
  return Object.fromEntries([...fixtures.entries()].map(([id, fixture]) => [id, {
    moves: fixture.moves,
    title: fixture.title,
    malformed: "bad",
    illegal: "a1a1",
    wrong: safeWrongMoves[fixture.moves[0]] || "a1a2"
  }]));
}

module.exports = { migrationNames, loadVerifiedLessonFixtures, fixturePilots };
