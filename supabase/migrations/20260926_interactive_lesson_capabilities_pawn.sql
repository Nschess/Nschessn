-- Phase 2 / Phase A: capability registry plus the first post-pilot lesson.
--
-- This migration is additive. The generic lesson_completed endpoint remains
-- available for the other 64 legacy lessons until their adapters migrate.

create table if not exists private.lesson_verification_capabilities (
  lesson_id text primary key
    references private.player_progression_lesson_catalog(lesson_id)
    on delete cascade,
  verification_mode text not null
    check (verification_mode in ('server_verified_move', 'practice_only')),
  task_version integer,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  check ((verification_mode = 'server_verified_move') = (task_version is not null))
);

alter table private.lesson_verification_capabilities enable row level security;
revoke all on table private.lesson_verification_capabilities from public, anon, authenticated;

-- The existing pawn lesson has one learner move (e2-e4). Its authored e4-e5
-- follow-up is skipped by the legacy client because it is White's move while
-- the resulting position is Black to move, so it is not promoted as a second
-- server step. The full FEN makes that existing objective explicit.
insert into private.lesson_task_catalog (
  lesson_id, task_version, task_mode, starting_fen, solution_uci, player_side,
  reward_xp, public_title, public_prompt, public_theme, enabled
)
values (
  'pawn', 1, 'move_sequence',
  '8/8/8/8/8/8/4P3/4K2k w - - 0 1',
  array['e2e4'], 'w',
  50, 'Pawn = Rookie Soldier',
  'Move the center pawn two squares to begin the lesson.',
  'Piece moves', true
)
on conflict (lesson_id, task_version) do nothing;

-- Keep the complete supported catalog explicit. A primary key makes duplicate
-- IDs impossible; the server, not the browser, owns each verification mode.
insert into private.lesson_verification_capabilities (lesson_id, verification_mode, task_version)
values
  ('setup', 'server_verified_move', 1),
  ('pawn', 'server_verified_move', 1),
  ('rook', 'practice_only', null),
  ('bishop', 'practice_only', null),
  ('knight', 'practice_only', null),
  ('queen', 'practice_only', null),
  ('king', 'practice_only', null),
  ('capture', 'practice_only', null),
  ('check', 'practice_only', null),
  ('mate', 'server_verified_move', 1),
  ('castle', 'server_verified_move', 1),
  ('en-passant', 'practice_only', null),
  ('promotion', 'practice_only', null),
  ('opening', 'practice_only', null),
  ('fork', 'practice_only', null),
  ('pin', 'practice_only', null),
  ('skewer', 'practice_only', null),
  ('discovered', 'practice_only', null),
  ('beginner-quest-center-spark', 'practice_only', null),
  ('beginner-quest-queen-pawn-path', 'practice_only', null),
  ('beginner-quest-two-knights', 'practice_only', null),
  ('beginner-quest-space-builder', 'practice_only', null),
  ('beginner-quest-quiet-castle-plan', 'practice_only', null),
  ('beginner-quest-fianchetto-door', 'practice_only', null),
  ('beginner-quest-english-step', 'practice_only', null),
  ('beginner-quest-knight-before-queen', 'practice_only', null),
  ('beginner-quest-big-center', 'practice_only', null),
  ('beginner-quest-bishop-lane', 'practice_only', null),
  ('beginner-quest-pawn-march', 'practice_only', null),
  ('beginner-quest-queen-pawn-march', 'practice_only', null),
  ('beginner-quest-rook-lift', 'practice_only', null),
  ('beginner-quest-rook-patrol', 'practice_only', null),
  ('beginner-quest-bishop-trail', 'practice_only', null),
  ('beginner-quest-bishop-switchback', 'practice_only', null),
  ('beginner-quest-knight-hop', 'practice_only', null),
  ('beginner-quest-knight-outpost', 'practice_only', null),
  ('beginner-quest-queen-line', 'practice_only', null),
  ('beginner-quest-queen-diagonal', 'practice_only', null),
  ('beginner-quest-defend-knight', 'practice_only', null),
  ('beginner-quest-save-bishop', 'practice_only', null),
  ('beginner-quest-queen-escape', 'practice_only', null),
  ('beginner-quest-rook-swing', 'practice_only', null),
  ('beginner-quest-knight-retreat', 'practice_only', null),
  ('beginner-quest-pawn-shield', 'practice_only', null),
  ('beginner-quest-center-protect', 'practice_only', null),
  ('beginner-quest-castle-shelter', 'practice_only', null),
  ('beginner-quest-clear-back-rank', 'practice_only', null),
  ('beginner-quest-safe-capture-scan', 'practice_only', null),
  ('beginner-quest-knight-fork-mini', 'practice_only', null),
  ('beginner-quest-pin-mini', 'practice_only', null),
  ('beginner-quest-skewer-mini', 'practice_only', null),
  ('beginner-quest-discovered-mini', 'practice_only', null),
  ('beginner-quest-double-attack-mini', 'practice_only', null),
  ('beginner-quest-back-rank-door', 'practice_only', null),
  ('beginner-quest-remove-defender', 'practice_only', null),
  ('beginner-quest-queen-rook-team', 'practice_only', null),
  ('beginner-quest-knight-route', 'practice_only', null),
  ('beginner-quest-pressure-pin', 'practice_only', null),
  ('beginner-quest-rook-box', 'practice_only', null),
  ('beginner-quest-king-activity', 'practice_only', null),
  ('beginner-quest-passed-pawn', 'practice_only', null),
  ('beginner-quest-opposition-intro', 'practice_only', null),
  ('beginner-quest-promotion-choice', 'practice_only', null),
  ('beginner-quest-save-the-king', 'practice_only', null),
  ('beginner-quest-block-line', 'practice_only', null),
  ('beginner-quest-capture-attacker', 'practice_only', null),
  ('beginner-quest-create-luft', 'practice_only', null),
  ('beginner-quest-final-beginner-flow', 'practice_only', null)
on conflict (lesson_id) do update
set verification_mode = excluded.verification_mode,
    task_version = excluded.task_version,
    enabled = excluded.enabled;
