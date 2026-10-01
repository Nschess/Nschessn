-- Phase 2 / next verified wave: small, engine-validated opening lessons.
-- Every sequence was generated from the production lesson definitions and
-- replayed through the bundled chess.js engine before promotion.

insert into private.lesson_task_catalog (
  lesson_id, task_version, task_mode, starting_fen, solution_uci, player_side,
  reward_xp, public_title, public_prompt, public_theme, enabled
)
values
  (
    'beginner-quest-center-spark', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['e2e4', 'b8c6', 'g1f3', 'a8b8', 'f1c4'], 'w',
    50, 'Center Spark', 'Put a pawn in the center, then bring two helpers out.', 'Opening', true
  ),
  (
    'beginner-quest-queen-pawn-path', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['d2d4', 'b8c6', 'g1f3', 'a8b8', 'c1f4'], 'w',
    50, 'Queen Pawn Path', 'Open the queen-pawn road and develop calmly.', 'Opening', true
  ),
  (
    'beginner-quest-two-knights', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['e2e4', 'b8c6', 'b1c3', 'a8b8', 'g1f3'], 'w',
    50, 'Two Knights Wake Up', 'Bring both knights toward active central squares.', 'Opening', true
  ),
  (
    'beginner-quest-space-builder', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['d2d4', 'b8c6', 'c2c4', 'a8b8', 'b1c3'], 'w',
    50, 'Space Builder', 'Use two pawns to claim space without rushing an attack.', 'Opening', true
  ),
  (
    'beginner-quest-quiet-castle-plan', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['e2e3', 'b8c6', 'f1e2', 'a8b8', 'g1f3'], 'w',
    50, 'Quiet Castle Plan', 'Open a calm development path toward king safety.', 'Opening', true
  ),
  (
    'beginner-quest-fianchetto-door', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['g2g3', 'b8c6', 'f1g2', 'a8b8', 'g1f3'], 'w',
    50, 'Dragon Door Bishop', 'Open a long diagonal, then develop a knight.', 'Opening', true
  ),
  (
    'beginner-quest-english-step', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['c2c4', 'b8c6', 'b1c3', 'a8b8', 'g1f3'], 'w',
    50, 'English First Step', 'Use the c-pawn to influence the center and develop.', 'Opening', true
  ),
  (
    'beginner-quest-knight-before-queen', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['b1c3', 'b8c6', 'e2e4', 'a8b8', 'g1f3'], 'w',
    50, 'Knight Before Queen', 'Bring knights out before chasing tricks with the queen.', 'Opening', true
  )
on conflict (lesson_id, task_version) do update set
  task_mode = excluded.task_mode,
  starting_fen = excluded.starting_fen,
  solution_uci = excluded.solution_uci,
  player_side = excluded.player_side,
  reward_xp = excluded.reward_xp,
  public_title = excluded.public_title,
  public_prompt = excluded.public_prompt,
  public_theme = excluded.public_theme,
  enabled = excluded.enabled;

update private.lesson_verification_capabilities
set verification_mode = 'server_verified_move',
    task_version = 1,
    enabled = true
where lesson_id in (
  'beginner-quest-center-spark',
  'beginner-quest-queen-pawn-path',
  'beginner-quest-two-knights',
  'beginner-quest-space-builder',
  'beginner-quest-quiet-castle-plan',
  'beginner-quest-fianchetto-door',
  'beginner-quest-english-step',
  'beginner-quest-knight-before-queen'
);
