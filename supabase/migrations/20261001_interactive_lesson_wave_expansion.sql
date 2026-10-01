-- Phase B: promote every remaining lesson whose authored move sequence is
-- legal and replayable by the existing server verifier. The source catalog is
-- assets/app.js; this migration contains only fixtures replayed through the
-- bundled chess.js rules engine before promotion.
--
-- This is additive and forward-only. Unsupported/checkmate-ending lessons
-- remain practice_only until their authored content is corrected.

insert into private.lesson_task_catalog (
  lesson_id, task_version, task_mode, starting_fen, solution_uci, player_side,
  reward_xp, public_title, public_prompt, public_theme, enabled
)
values
('rook',1,'move_sequence','8/8/8/8/8/8/8/R3K2k w - - 0 1',array['a1a8','h1g2','a8h8'],'w',50,'Rook = Castle Guardian','Rooks move straight across ranks and files. They love open roads.','Guided practice',true),
('knight',1,'move_sequence','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1',array['g1f3','b8c6','f3e5'],'w',50,'Knight = Trickster Jumper','Knights jump in an L shape and can leap over pieces.','Guided practice',true),
('queen',1,'move_sequence','rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR w - - 0 1',array['d1h5','b8c6','h5e2'],'w',50,'Queen = Superhero','The queen combines rook and bishop power: straight lines and diagonals.','Guided practice',true),
('capture',1,'move_sequence','rnbqkbnr/pppp1ppp/8/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w - - 0 1',array['c4f7','e8e7','f7g8'],'w',50,'Capture The Attacker','You capture by moving onto an enemy piece''s square, if your piece moves that way.','Guided practice',true),
('en-passant',1,'move_sequence','8/8/8/3pP3/8/8/8/4K2k w - d6 0 1',array['e5d6','h1g2','d6d7'],'w',50,'En Passant Surprise','If a pawn moves two squares beside your pawn, you may capture it as if it moved one square.','Guided practice',true),
('promotion',1,'move_sequence','7k/P7/8/8/8/8/8/4K3 w - - 0 1',array['a7a8q','h8h7','a8a7'],'w',50,'Promotion Power','A pawn reaching the final rank becomes a queen, rook, bishop, or knight.','Guided practice',true),
('opening',1,'move_sequence','rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1',array['g1f3','b8c6','f1c4','a8b8','e1g1'],'w',50,'Opening Principles','Control the center, develop knights and bishops, castle early, and avoid moving the queen too soon.','Guided practice',true),
('discovered',1,'move_sequence','4k3/8/8/8/2B5/3N4/8/4K3 w - - 0 1',array['d3f4','e8f8','c4e6'],'w',50,'Discovered Attack','A discovered attack happens when one piece moves away and opens an attack from another piece.','Guided practice',true),
('beginner-quest-big-center',1,'move_sequence','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1',array['e2e4','b8c6','d2d4','a8b8','b1c3'],'w',50,'Big Center Duo','Two center pawns can give your army more room.','Guided practice',true),
('beginner-quest-bishop-lane',1,'move_sequence','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1',array['d2d3','b8c6','c1g5','a8b8','g1f3'],'w',50,'Open The Bishop Lane','Clear the diagonal, then place the bishop with purpose.','Guided practice',true),
('beginner-quest-pawn-march',1,'move_sequence','8/8/8/8/8/8/4P3/4K2k w - - 0 1',array['e2e4','h1g2','e4e5'],'w',50,'Rookie March','Move a pawn forward and notice how it gains space.','Guided practice',true),
('beginner-quest-queen-pawn-march',1,'move_sequence','8/8/8/8/8/8/3P4/4K2k w - - 0 1',array['d2d4','h1g2','d4d5'],'w',50,'Queen Pawn March','A queen pawn can also take center space.','Guided practice',true),
('beginner-quest-rook-lift',1,'move_sequence','8/8/8/8/8/8/8/R3K2k w - - 0 1',array['a1a4','h1g2','a4h4'],'w',50,'Rook Elevator','Lift the rook, then slide across the rank.','Guided practice',true),
('beginner-quest-rook-patrol',1,'move_sequence','8/8/8/8/8/8/8/4K1Rk w - - 0 1',array['g1g4','h1h2','g4b4'],'w',50,'Castle Wall Patrol','Practice long rook lines without jumping.','Guided practice',true),
('beginner-quest-queen-line',1,'move_sequence','8/8/8/8/8/8/8/3QK2k w - - 0 1',array['d1d5','h1h2','d5h5'],'w',50,'Queen Road Test','Use the queen''s straight road, then diagonal power.','Guided practice',true),
('beginner-quest-queen-diagonal',1,'move_sequence','8/8/8/8/8/8/8/3QK2k w - - 0 1',array['d1h5','h1g2','h5e8'],'w',50,'Superhero Diagonal','The queen can sweep along a diagonal quickly.','Guided practice',true),
('beginner-quest-defend-knight',1,'move_sequence','8/8/8/8/8/5N2/4P3/4K2k w - - 0 1',array['e2e3','h1g2','f3g5'],'w',50,'Defend The Jumper','Support a knight before sending it forward.','Guided practice',true),
('beginner-quest-queen-escape',1,'move_sequence','8/8/8/8/8/8/8/3QK2k w - - 0 1',array['d1h5','h1g2','h5e2'],'w',50,'Queen Escape Route','When a queen is attacked, move her with purpose.','Guided practice',true),
('beginner-quest-rook-swing',1,'move_sequence','8/8/8/8/8/8/8/R3K2k w - - 0 1',array['a1a3','h1g2','a3e3'],'w',50,'Rook Swing Guard','Lift a rook and guard the middle rank.','Guided practice',true),
('beginner-quest-pawn-shield',1,'move_sequence','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1',array['g2g3','b8c6','h2h3','a8b8','f2f3'],'w',50,'Build A Shield','Small pawn moves can give the king breathing room.','Guided practice',true),
('beginner-quest-center-protect',1,'move_sequence','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1',array['e2e4','b8c6','d2d3','a8b8','g1f3'],'w',50,'Protect The Center Pawn','Support your center so it does not become free material.','Guided practice',true),
('beginner-quest-castle-shelter',1,'move_sequence','r3k2r/8/8/8/8/5N2/PPPPBPPP/RNBQK2R w KQkq - 0 1',array['e1g1','a8b8','b1c3','b8c8','d2d3'],'w',50,'Castle Shelter','Castle, then keep developing calmly.','Guided practice',true),
('beginner-quest-clear-back-rank',1,'move_sequence','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1',array['g1f3','b8c6','e2e4','a8b8','f1e2'],'w',50,'Clear The Back Rank','Move pieces out so the rooks can breathe later.','Guided practice',true),
('beginner-quest-safe-capture-scan',1,'move_sequence','8/8/8/5p2/4P3/8/8/4K2k w - - 0 1',array['e4f5','h1g2','f5f6'],'w',50,'Safe Capture Scan','Capture, then push only after the square is safe.','Guided practice',true),
('beginner-quest-knight-fork-mini',1,'move_sequence','2q3k1/8/8/5N2/8/8/8/4K3 w - - 0 1',array['f5e7','g8h8','e7c8'],'w',50,'Mini Fork Finder','A knight jump can attack two important targets.','Guided practice',true),
('beginner-quest-pin-mini',1,'move_sequence','4k3/8/2n5/8/2B5/8/8/4K3 w - - 0 1',array['c4b5','e8f8','b5c6'],'w',50,'Pin And Win','Pin a piece, then collect it when it cannot move safely.','Guided practice',true),
('beginner-quest-discovered-mini',1,'move_sequence','4k3/8/8/8/2B5/3N4/8/4K3 w - - 0 1',array['d3f4','e8f8','c4e6'],'w',50,'Wake The Bishop','Move one piece away and open another piece''s line.','Guided practice',true),
('beginner-quest-double-attack-mini',1,'move_sequence','6k1/8/8/8/8/2N5/8/3QK3 w - - 0 1',array['d1h5','g8g7','c3d5'],'w',50,'Two Threats At Once','Create one move that makes the opponent answer two problems.','Guided practice',true),
('beginner-quest-back-rank-door',1,'move_sequence','6k1/5ppp/8/8/8/8/8/4K2R w - - 0 1',array['h1h7','g8f8','h7h8'],'w',50,'Back Rank Door','Use the rook line to pressure the back rank.','Guided practice',true),
('beginner-quest-rook-box',1,'move_sequence','7k/8/8/8/8/8/8/R3K3 w - - 0 1',array['a1a7','h8g8','a7g7'],'w',50,'Rook Box','Use the rook to limit the king''s space.','Guided practice',true),
('beginner-quest-passed-pawn',1,'move_sequence','8/P7/8/8/8/8/4K3/7k w - - 0 1',array['e2d3','h1g2','a7a8q'],'w',50,'Passed Pawn Runner','A passed pawn is powerful when the king helps.','Guided practice',true),
('beginner-quest-promotion-choice',1,'move_sequence','7k/P7/8/8/8/8/4K3/8 w - - 0 1',array['e2e3','h8h7','a7a8q'],'w',50,'Promotion Choice','Push the pawn and choose a queen when it reaches the end.','Guided practice',true),
('beginner-quest-capture-attacker',1,'move_sequence','8/8/8/4p3/2B1P3/8/8/4K2k w - - 0 1',array['c4e6','h1g2','e6g8'],'w',50,'Capture The Attacker','If an enemy piece attacks you, taking it can be the cleanest answer.','Guided practice',true),
('beginner-quest-create-luft',1,'move_sequence','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1',array['h2h3','b8c6','g2g3'],'w',50,'Make Breathing Room','A small pawn move can stop back-rank trouble.','Guided practice',true),
('beginner-quest-final-beginner-flow',1,'move_sequence','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1',array['e2e4','b8c6','g1f3','a8b8','f1c4'],'w',50,'Beginner Flow Combo','Center, develop, and castle: the calm beginner formula.','Guided practice',true)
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
  'rook','knight','queen','capture','en-passant','promotion','opening','discovered',
  'beginner-quest-big-center','beginner-quest-bishop-lane','beginner-quest-pawn-march',
  'beginner-quest-queen-pawn-march','beginner-quest-rook-lift','beginner-quest-rook-patrol',
  'beginner-quest-queen-line','beginner-quest-queen-diagonal','beginner-quest-defend-knight',
  'beginner-quest-queen-escape','beginner-quest-rook-swing','beginner-quest-pawn-shield',
  'beginner-quest-center-protect','beginner-quest-castle-shelter','beginner-quest-clear-back-rank',
  'beginner-quest-safe-capture-scan','beginner-quest-knight-fork-mini','beginner-quest-pin-mini',
  'beginner-quest-discovered-mini','beginner-quest-double-attack-mini','beginner-quest-back-rank-door',
  'beginner-quest-rook-box','beginner-quest-passed-pawn','beginner-quest-promotion-choice',
  'beginner-quest-capture-attacker','beginner-quest-create-luft','beginner-quest-final-beginner-flow'
);

do $$
begin
  if (select count(*) from private.lesson_task_catalog where public_theme = 'Guided practice' and enabled and reward_xp = 50) <> 35 then
    raise exception 'Phase B lesson task wave is incomplete';
  end if;
  if (select count(*) from private.lesson_verification_capabilities where verification_mode = 'server_verified_move' and enabled) <> 47 then
    raise exception 'Phase B verified capability count is incomplete';
  end if;
end
$$;
