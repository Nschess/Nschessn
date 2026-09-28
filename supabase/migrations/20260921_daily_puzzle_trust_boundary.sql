-- Slice 1: establish a private, server-owned Daily Puzzle trust boundary.
-- This is deliberately forward-only. It neither edits the accepted canonical
-- progression migrations nor enables Daily rewards until the server move
-- verifier lands in a later slice.

create schema if not exists private;
revoke all on schema private from public;
revoke all on schema private from anon, authenticated;

create table if not exists private.daily_puzzle_catalog (
  catalog_id uuid primary key default gen_random_uuid(),
  -- Opaque internal value; never return it to the browser. It is intentionally
  -- unrelated to a source-pack/Lichess puzzle identifier.
  catalog_key text not null unique check (catalog_key ~ '^[A-Za-z0-9_-]{12,80}$'),
  -- This is the position after any primer move. The later verifier will start
  -- from this exact server-owned position.
  starting_fen text not null check (length(starting_fen) between 8 and 256),
  solution_uci text[] not null check (cardinality(solution_uci) between 1 and 32),
  difficulty text not null check (difficulty in ('Beginner', 'Intermediate', 'Advanced', 'Expert', 'Master')),
  reward_xp integer not null check (reward_xp between 4 and 44),
  public_prompt text not null check (length(public_prompt) between 1 and 240),
  public_theme text not null check (length(public_theme) between 1 and 80),
  enabled boolean not null default true,
  available_from date,
  available_through date,
  created_at timestamptz not null default now(),
  check (available_through is null or available_from is null or available_through >= available_from)
);

create table if not exists private.daily_puzzle_assignments (
  assignment_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  assignment_date date not null,
  catalog_id uuid not null references private.daily_puzzle_catalog(catalog_id),
  current_fen text not null check (length(current_fen) between 8 and 256),
  next_solution_step integer not null default 0 check (next_solution_step >= 0),
  attempts integer not null default 0 check (attempts >= 0),
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  opened_at timestamptz not null default now(),
  completed_at timestamptz,
  rewarded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, assignment_date),
  check (rewarded_at is null or completed_at is not null)
);

-- This is deliberately a bounded identity registry, not a lesson CMS.  The
-- authenticated browser currently offers these guided beginner lessons, but a
-- browser-supplied string is not itself authority to mint canonical XP.
create table if not exists private.player_progression_lesson_catalog (
  lesson_id text primary key check (lesson_id ~ '^[A-Za-z0-9:_-]{1,120}$'),
  reward_xp integer not null default 50 check (reward_xp = 50),
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists daily_puzzle_assignments_catalog_idx
  on private.daily_puzzle_assignments (catalog_id, assignment_date desc);

alter table private.daily_puzzle_catalog enable row level security;
alter table private.daily_puzzle_assignments enable row level security;
alter table private.player_progression_lesson_catalog enable row level security;
revoke all on table private.daily_puzzle_catalog from public, anon, authenticated;
revoke all on table private.daily_puzzle_assignments from public, anon, authenticated;
revoke all on table private.player_progression_lesson_catalog from public, anon, authenticated;

-- A deliberately tiny, standalone development/E2E catalog. These are not
-- copied from data/puzzles.json and have opaque catalog keys. Production
-- catalog curation belongs to a controlled future content workflow.
insert into private.daily_puzzle_catalog (
  catalog_key, starting_fen, solution_uci, difficulty, reward_xp, public_prompt, public_theme, enabled
)
values
  ('dailydevA4k9Q2mX7pL', '7k/5Q2/7K/8/8/8/8/8 w - - 0 1', array['f7g7'], 'Beginner', 10, 'Find the forcing finish.', 'Mate pattern', true),
  ('dailydevB8rT1vN6cWq', '6k1/8/5QK1/8/8/8/8/8 w - - 0 1', array['f6g7'], 'Intermediate', 16, 'Calculate the final move.', 'King safety', true),
  ('dailydevC3yH7sP5dKe', '8/8/8/8/8/7k/5q2/7K b - - 0 1', array['f2h2'], 'Advanced', 22, 'Find the decisive check.', 'Back-rank net', true)
on conflict (catalog_key) do nothing;

-- Keep the server-owned set in lockstep with the actual beginner tutorial
-- identifiers.  Future lesson families must be deliberately added here
-- before they can receive canonical rewards.
insert into private.player_progression_lesson_catalog (lesson_id)
values
  ('setup'), ('pawn'), ('rook'), ('bishop'), ('knight'), ('queen'), ('king'),
  ('capture'), ('check'), ('mate'), ('castle'), ('en-passant'), ('promotion'),
  ('opening'), ('fork'), ('pin'), ('skewer'), ('discovered'),
  ('beginner-quest-center-spark'), ('beginner-quest-queen-pawn-path'),
  ('beginner-quest-two-knights'), ('beginner-quest-space-builder'),
  ('beginner-quest-quiet-castle-plan'), ('beginner-quest-fianchetto-door'),
  ('beginner-quest-english-step'), ('beginner-quest-knight-before-queen'),
  ('beginner-quest-big-center'), ('beginner-quest-bishop-lane'),
  ('beginner-quest-pawn-march'), ('beginner-quest-queen-pawn-march'),
  ('beginner-quest-rook-lift'), ('beginner-quest-rook-patrol'),
  ('beginner-quest-bishop-trail'), ('beginner-quest-bishop-switchback'),
  ('beginner-quest-knight-hop'), ('beginner-quest-knight-outpost'),
  ('beginner-quest-queen-line'), ('beginner-quest-queen-diagonal'),
  ('beginner-quest-defend-knight'), ('beginner-quest-save-bishop'),
  ('beginner-quest-queen-escape'), ('beginner-quest-rook-swing'),
  ('beginner-quest-knight-retreat'), ('beginner-quest-pawn-shield'),
  ('beginner-quest-center-protect'), ('beginner-quest-castle-shelter'),
  ('beginner-quest-clear-back-rank'), ('beginner-quest-safe-capture-scan'),
  ('beginner-quest-knight-fork-mini'), ('beginner-quest-pin-mini'),
  ('beginner-quest-skewer-mini'), ('beginner-quest-discovered-mini'),
  ('beginner-quest-double-attack-mini'), ('beginner-quest-back-rank-door'),
  ('beginner-quest-remove-defender'), ('beginner-quest-queen-rook-team'),
  ('beginner-quest-knight-route'), ('beginner-quest-pressure-pin'),
  ('beginner-quest-rook-box'), ('beginner-quest-king-activity'),
  ('beginner-quest-passed-pawn'), ('beginner-quest-opposition-intro'),
  ('beginner-quest-promotion-choice'), ('beginner-quest-save-the-king'),
  ('beginner-quest-block-line'), ('beginner-quest-capture-attacker'),
  ('beginner-quest-create-luft'), ('beginner-quest-final-beginner-flow')
on conflict (lesson_id) do nothing;

create or replace function public.get_daily_puzzle()
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  current_user_id uuid := auth.uid();
  server_today date := current_date;
  assignment private.daily_puzzle_assignments%rowtype;
  catalog private.daily_puzzle_catalog%rowtype;
  enabled_catalog_count integer := 0;
  catalog_offset integer := 0;
begin
  if current_user_id is null then
    raise exception 'Sign in to open the Daily Puzzle';
  end if;

  select * into assignment
  from private.daily_puzzle_assignments
  where user_id = current_user_id and assignment_date = server_today
  for update;

  if assignment.assignment_id is null then
    select count(*) into enabled_catalog_count
    from private.daily_puzzle_catalog
    where enabled
      and (available_from is null or available_from <= server_today)
      and (available_through is null or available_through >= server_today);
    if enabled_catalog_count = 0 then
      raise exception 'Daily Puzzle is temporarily unavailable';
    end if;

    catalog_offset := mod(greatest(0, server_today - date '2026-01-01'), enabled_catalog_count);
    select * into catalog
    from private.daily_puzzle_catalog
    where enabled
      and (available_from is null or available_from <= server_today)
      and (available_through is null or available_through >= server_today)
    order by catalog_id
    offset catalog_offset
    limit 1;

    insert into private.daily_puzzle_assignments (user_id, assignment_date, catalog_id, current_fen)
    values (current_user_id, server_today, catalog.catalog_id, catalog.starting_fen)
    on conflict (user_id, assignment_date) do nothing;

    select * into assignment
    from private.daily_puzzle_assignments
    where user_id = current_user_id and assignment_date = server_today
    for update;
  end if;

  select * into catalog
  from private.daily_puzzle_catalog
  where catalog_id = assignment.catalog_id and enabled;
  if catalog.catalog_id is null then
    raise exception 'Daily Puzzle is temporarily unavailable';
  end if;

  -- Deliberately sanitize the RPC response. In particular, do not include
  -- catalog_id, catalog_key, solution_uci, source identifiers, or hints that
  -- reveal the winning line.
  return jsonb_build_object(
    'assignmentId', assignment.assignment_id,
    'serverDate', assignment.assignment_date,
    'fen', assignment.current_fen,
    'difficulty', catalog.difficulty,
    'rewardXp', catalog.reward_xp,
    'prompt', catalog.public_prompt,
    'theme', catalog.public_theme,
    'attempts', assignment.attempts,
    'failedAttempts', assignment.failed_attempts,
    'completed', assignment.completed_at is not null,
    'rewarded', assignment.rewarded_at is not null
  );
end;
$$;

-- The accepted generic endpoint trusted a client-provided puzzle result. Keep
-- its supported lesson contract, but make all puzzle attempts fail closed.
-- A later private Daily verifier will own the corresponding reward write.
create or replace function public.settle_player_progression(
  p_event_key text,
  p_event_type text,
  p_activity_id text,
  p_correct boolean default null,
  p_xp_award integer default 0
)
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  current_user_id uuid := auth.uid();
  prior public.player_progression_events%rowtype;
  eligible_lesson private.player_progression_lesson_catalog%rowtype;
  inserted_event_id uuid;
  award integer := 0;
begin
  if current_user_id is null then raise exception 'Sign in to settle progression'; end if;
  if p_event_type <> 'lesson_completed' then
    raise exception 'Puzzle progression must be verified by the Daily Puzzle server flow';
  end if;
  if coalesce(p_event_key, '') !~ '^[A-Za-z0-9:_-]{3,160}$' then raise exception 'Invalid progression event'; end if;
  if coalesce(p_activity_id, '') !~ '^[A-Za-z0-9:_-]{1,120}$' then raise exception 'Invalid progression activity'; end if;
  if coalesce(p_correct, true) is not true then raise exception 'Lesson completion is required'; end if;
  if coalesce(p_xp_award, 0) not between 0 and 250 then raise exception 'Invalid progression reward'; end if;

  select * into eligible_lesson
  from private.player_progression_lesson_catalog
  where lesson_id = p_activity_id and enabled;
  if eligible_lesson.lesson_id is null then
    raise exception 'Unsupported lesson activity';
  end if;

  select * into prior
  from public.player_progression_events
  where user_id = current_user_id and event_key = p_event_key;
  if prior.id is not null then
    return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0);
  end if;

  -- The partial unique index from 20260919 remains the authoritative
  -- per-account/per-lesson boundary.  ON CONFLICT also makes a concurrent
  -- second completion harmless instead of exposing a unique-violation retry.
  award := eligible_lesson.reward_xp;
  insert into public.player_progression_events (user_id, event_key, event_type, activity_id, correct, xp_awarded)
  values (current_user_id, p_event_key, 'lesson_completed', p_activity_id, true, award)
  on conflict do nothing
  returning id into inserted_event_id;
  if inserted_event_id is null then
    return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0);
  end if;

  insert into public.player_progression (user_id)
  values (current_user_id)
  on conflict (user_id) do update set updated_at = now();

  perform set_config('nschess.progression_learning_settlement', 'on', true);
  update public.profiles set xp = xp + award, updated_at = now() where id = current_user_id;
  return public.get_player_progression() || jsonb_build_object('duplicate', false, 'xpAwarded', award);
end;
$$;

revoke all on function public.get_daily_puzzle() from public;
revoke all on function public.settle_player_progression(text, text, text, boolean, integer) from public;
grant execute on function public.get_daily_puzzle() to authenticated;
grant execute on function public.settle_player_progression(text, text, text, boolean, integer) to authenticated;
