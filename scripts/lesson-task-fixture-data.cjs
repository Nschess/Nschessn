"use strict";

// Shared production-catalog extractor and chess validator used by the Phase B
// migration generator/validator. The lesson definitions remain owned by
// assets/app.js; this module deliberately does not maintain a second catalog.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

function sourceFor(root) {
  return fs.readFileSync(path.join(root, "assets", "app.js"), "utf8").replace(/\r\n/g, "\n");
}

function extractBetween(source, startNeedle, endNeedle) {
  const start = source.indexOf(startNeedle);
  const end = source.indexOf(endNeedle, start);
  if (start < 0 || end <= start) throw new Error(`missing source range: ${startNeedle}`);
  return source.slice(start + startNeedle.length, end);
}

function evaluate(sourceText, label) {
  try {
    return vm.runInNewContext(`(${sourceText})`, { start: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR" }, { timeout: 1000 });
  } catch (error) {
    throw new Error(`could not evaluate ${label}: ${error.message}`);
  }
}

function boardPieceColor(fen, square) {
  const board = String(fen).split(/\s+/)[0].split("/");
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]);
  if (!Number.isInteger(file) || file < 0 || file > 7 || !Number.isInteger(rank) || rank < 1 || rank > 8) return null;
  let cursor = 0;
  for (const token of board[8 - rank] || "") {
    if (/\d/.test(token)) cursor += Number(token);
    else {
      if (cursor === file) return /[a-z]/.test(token) ? "b" : "w";
      cursor += 1;
    }
  }
  return null;
}

function fullFen(lesson, moves) {
  const raw = String(lesson.fen || "").trim();
  if (raw.split(/\s+/).length > 1) return raw;
  const first = moves[0] || lesson;
  const side = lesson.side || boardPieceColor(raw, first.from) || "w";
  const hasCastle = lesson.special === "castle" || moves.some((move) => move.special === "castle");
  const hasEnPassant = lesson.special === "enpassant" || moves.some((move) => move.special === "enpassant");
  const ep = hasEnPassant ? (first.correct || first.to || "-") : "-";
  return `${raw} ${side} ${hasCastle ? "KQkq" : "-"} ${ep} 0 1`;
}

function parseCatalog(root) {
  const source = sourceFor(root);
  const coreText = extractBetween(source, "const beginnerTutorialLessons = [", "];\n    function expandCoreBeginnerTutorialMoves");
  const core = evaluate(`[${coreText}]`, "core lesson catalog");
  const followUpText = extractBetween(source, "const followUps = {", "};\n      beginnerTutorialLessons.forEach");
  const followUps = evaluate(`{${followUpText}}`, "core follow-up catalog");
  const seedText = extractBetween(source, "const seed = [", "];\n      return seed.map");
  const seed = evaluate(`[${seedText}]`, "beginner quest catalog");
  const pack = seed.map(([id, badge, title, text, fen, moves, question, right, wrongA, wrongB]) => ({
    id: `beginner-quest-${id}`, badge, title, text,
    coach: "Play the highlighted steps in order. One tiny plan at a time.", fen,
    moves: moves.map(([from, to, targets, coach, special]) => ({ from, to, targets: targets || [to], coach, special })),
    quiz: [question, right, wrongA, wrongB], answer: 1
  }));
  const lessons = core.map((lesson) => ({
    ...lesson,
    moves: lesson.moves || [
      { from: lesson.from, to: lesson.correct, targets: lesson.targets, coach: lesson.coach, special: lesson.special },
      ...(followUps[lesson.id] || []).map(([from, to, targets, coach, special]) => ({
        from, to, targets: targets || [to], coach: coach || lesson.coach, special
      }))
    ]
  }));
  return [...lessons, ...pack].map((lesson) => ({
    ...lesson,
    fen: fullFen(lesson, lesson.moves || []),
    playerSide: lesson.side || boardPieceColor(lesson.fen, (lesson.moves || [])[0]?.from) || "w"
  }));
}

function chooseAutoReply(game, nextMove) {
  const avoid = new Set([nextMove?.from, nextMove?.to].filter(Boolean));
  const legal = game.moves({ verbose: true });
  return legal.find((move) => !avoid.has(move.to) && !avoid.has(move.from) && !move.captured && !move.promotion)
    || legal.find((move) => !avoid.has(move.to)) || legal[0] || null;
}

function legalMove(game, move) {
  return game.moves({ square: move.from, verbose: true }).find((candidate) => (
    candidate.to === move.to && (!candidate.promotion || candidate.promotion === (move.promotion || "q"))
  ));
}

async function validateLesson(Chess, lesson) {
  const moves = Array.isArray(lesson.moves) ? lesson.moves : [];
  const details = {
    id: lesson.id,
    title: lesson.title,
    text: lesson.text || lesson.coach || "",
    fen: lesson.fen,
    playerSide: lesson.playerSide,
    learnerMoves: moves.length,
    autoReplies: 0,
    sequence: []
  };
  let game;
  try { game = new Chess(lesson.fen); }
  catch (error) { return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `invalid FEN: ${error.message}` }; }
  if (!moves.length) return { ...details, status: "NEEDS_FIXTURE_REVIEW", reason: "no learner move sequence" };
  for (let index = 0; index < moves.length; index += 1) {
    const move = moves[index];
    let safety = 0;
    while (safety < 8) {
      const piece = game.get(move.from);
      if (piece && piece.color === game.turn()) break;
      if (!piece) return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `step ${index + 1}: source square ${move.from} is empty` };
      const reply = chooseAutoReply(game, move);
      if (!reply) return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `step ${index + 1}: no automatic reply for ${game.turn()} turn` };
      try { game.move(reply); } catch (error) { return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `step ${index + 1}: automatic reply failed: ${error.message}` }; }
      details.sequence.push(`${reply.from}${reply.to}${reply.promotion || ""}`);
      details.autoReplies += 1;
      if (game.isGameOver() && index < moves.length - 1) return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `game ended before learner step ${index + 1}` };
      safety += 1;
    }
    if (safety >= 8) return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `step ${index + 1}: turn synchronization did not converge` };
    const candidate = legalMove(game, move);
    if (!candidate) return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `step ${index + 1}: illegal learner move ${move.from}${move.to}` };
    try { game.move(candidate); } catch (error) { return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `step ${index + 1}: learner move failed: ${error.message}` }; }
    details.sequence.push(`${candidate.from}${candidate.to}${candidate.promotion || ""}`);
    if (game.isGameOver() && index < moves.length - 1) return { ...details, status: "UNSUITABLE_FOR_MOVE_VERIFIER", reason: `game ended after learner step ${index + 1}` };
  }
  return { ...details, status: "READY" };
}

async function validateCatalog(root) {
  const { Chess } = await import(pathToFileURL(path.join(root, "assets", "vendor", "chess.js-1.0.0.mjs")).href);
  const lessons = parseCatalog(root);
  const results = [];
  for (const lesson of lessons) results.push(await validateLesson(Chess, lesson));
  return { lessons, results };
}

module.exports = { parseCatalog, validateLesson, validateCatalog, fullFen };
