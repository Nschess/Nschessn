-- Slice 2: server-authoritative Daily Puzzle move verification.
-- This migration builds on the private Slice 1 assignment/catalog boundary.
-- It deliberately does not change the accepted progression migrations or the
-- browser client contract; Slice 3 will adapt the authenticated Daily UI.

alter table private.daily_puzzle_assignments
  add column if not exists state text not null default 'assigned'
    check (state in ('assigned', 'in_progress', 'completed')),
  add column if not exists player_side text
    check (player_side in ('w', 'b')),
  add column if not exists revision bigint not null default 0
    check (revision >= 0);

-- Slice 1 assignments have not had a server verifier. Backfill safely from
-- the private post-primer FEN before requiring the authoritative player side.
update private.daily_puzzle_assignments assignment
set player_side = split_part(catalog.starting_fen, ' ', 2),
    state = case when assignment.completed_at is not null then 'completed' else 'assigned' end
from private.daily_puzzle_catalog catalog
where catalog.catalog_id = assignment.catalog_id
  and (assignment.player_side is null or assignment.state is null);

alter table private.daily_puzzle_assignments
  alter column player_side set not null;

alter table private.daily_puzzle_assignments
  add constraint daily_puzzle_assignment_completion_state_check
    check ((state = 'completed') = (completed_at is not null)),
  add constraint daily_puzzle_assignment_reward_state_check
    check ((state = 'completed') = (rewarded_at is not null));

-- This helper is intentionally not callable by browser roles. The public move
-- RPC below has already locked and authorized the assignment before calling
-- it. Event identities, activity identity, date, correctness, and reward are
-- all server-derived.
create or replace function private.settle_verified_daily_puzzle_attempt(
  p_user_id uuid,
  p_assignment_id uuid,
  p_assignment_date date,
  p_correct boolean,
  p_reward_xp integer,
  p_transition_revision bigint
)
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  event_key text := case
    when p_correct then 'daily-puzzle:' || p_assignment_id::text || ':completion'
    else 'daily-puzzle:' || p_assignment_id::text || ':wrong:' || p_transition_revision::text
  end;
  activity_id text := 'daily:' || p_assignment_id::text;
  award integer := case when p_correct then p_reward_xp else 0 end;
  inserted_event_id uuid;
begin
  if p_user_id is null
    or p_assignment_id is null
    or p_assignment_date is null
    or p_transition_revision < 0
    or award not between 0 and 44 then
    raise exception 'Daily Puzzle progression state is unavailable';
  end if;

  insert into public.player_progression_events (
    user_id, event_key, event_type, activity_id, occurred_on, correct, xp_awarded
  )
  values (
    p_user_id, event_key, 'puzzle_attempt', activity_id, p_assignment_date, p_correct, award
  )
  on conflict do nothing
  returning id into inserted_event_id;

  -- A committed duplicate cannot occur through the public RPC: the assignment
  -- row is locked and completed/stale requests return before this helper. A
  -- conflict here therefore indicates inconsistent protected state; rollback
  -- rather than attempting to manufacture a second reward or completion.
  if inserted_event_id is null then
    raise exception 'Daily Puzzle progression state is unavailable';
  end if;

  insert into public.player_progression (
    user_id, puzzle_attempts, puzzle_correct, puzzle_failed, current_streak, last_streak_day
  )
  values (
    p_user_id,
    1,
    case when p_correct then 1 else 0 end,
    case when p_correct then 0 else 1 end,
    case when p_correct then 1 else 0 end,
    case when p_correct then p_assignment_date else null end
  )
  on conflict (user_id) do update set
    puzzle_attempts = player_progression.puzzle_attempts + 1,
    puzzle_correct = player_progression.puzzle_correct + case when p_correct then 1 else 0 end,
    puzzle_failed = player_progression.puzzle_failed + case when p_correct then 0 else 1 end,
    current_streak = case
      when not p_correct then player_progression.current_streak
      when player_progression.last_streak_day = p_assignment_date then player_progression.current_streak
      when player_progression.last_streak_day = p_assignment_date - 1 then player_progression.current_streak + 1
      else 1
    end,
    last_streak_day = case when p_correct then p_assignment_date else player_progression.last_streak_day end,
    updated_at = now();

  if award > 0 then
    -- Preserve 20260919's learning-settlement suppression so this profile XP
    -- update cannot also become a competitive-XP ledger event.
    perform set_config('nschess.progression_learning_settlement', 'on', true);
    update public.profiles
    set xp = xp + award, updated_at = now()
    where id = p_user_id;
    if not found then
      raise exception 'Daily Puzzle progression state is unavailable';
    end if;
  end if;

  return public.get_player_progression()
    || jsonb_build_object('duplicate', false, 'xpAwarded', award);
end;
$$;

-- Slice 1's issuance RPC now includes only additional sanitized state needed
-- by the future browser adapter. It still never exposes catalog identity or
-- solution-bearing data.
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

    insert into private.daily_puzzle_assignments (
      user_id, assignment_date, catalog_id, current_fen, player_side
    )
    values (
      current_user_id, server_today, catalog.catalog_id, catalog.starting_fen,
      split_part(catalog.starting_fen, ' ', 2)
    )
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

  return jsonb_build_object(
    'assignmentId', assignment.assignment_id,
    'serverDate', assignment.assignment_date,
    'fen', assignment.current_fen,
    'difficulty', catalog.difficulty,
    'rewardXp', catalog.reward_xp,
    'prompt', catalog.public_prompt,
    'theme', catalog.public_theme,
    'state', assignment.state,
    'revision', assignment.revision,
    'attempts', assignment.attempts,
    'failedAttempts', assignment.failed_attempts,
    'completed', assignment.completed_at is not null,
    'rewarded', assignment.rewarded_at is not null
  );
end;
$$;

create or replace function public.submit_daily_puzzle_move(
  p_assignment_id uuid,
  p_move_uci text,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  current_user_id uuid := auth.uid();
  server_today date := current_date;
  assignment private.daily_puzzle_assignments%rowtype;
  catalog private.daily_puzzle_catalog%rowtype;
  normalized_move text := lower(trim(coalesce(p_move_uci, '')));
  expected_move text;
  applied jsonb;
  resulting_fen text;
  resulting_turn text;
  resulting_step integer;
  resulting_revision bigint;
  progression jsonb := null;
  solution_length integer;
begin
  if current_user_id is null then
    raise exception 'Sign in to submit a Daily Puzzle move';
  end if;
  if p_assignment_id is null then
    raise exception 'Daily assignment is unavailable';
  end if;

  -- Do not reveal whether an unknown UUID belongs to another account. Lock the
  -- owned assignment first; the private catalog is read only after that lock.
  select * into assignment
  from private.daily_puzzle_assignments
  where assignment_id = p_assignment_id
    and user_id = current_user_id
  for update;
  if assignment.assignment_id is null then
    raise exception 'Daily assignment is unavailable';
  end if;

  select * into catalog
  from private.daily_puzzle_catalog
  where catalog_id = assignment.catalog_id;
  if catalog.catalog_id is null then
    raise exception 'Daily assignment is unavailable';
  end if;
  if assignment.assignment_date <> server_today then
    raise exception 'Daily Puzzle is no longer active';
  end if;
  if not catalog.enabled then
    raise exception 'Daily Puzzle is temporarily unavailable';
  end if;

  if assignment.state = 'completed' then
    return jsonb_build_object(
      'accepted', false,
      'idempotent', true,
      'assignmentId', assignment.assignment_id,
      'serverDate', assignment.assignment_date,
      'fen', assignment.current_fen,
      'state', assignment.state,
      'revision', assignment.revision,
      'attempts', assignment.attempts,
      'failedAttempts', assignment.failed_attempts,
      'completed', true,
      'rewarded', assignment.rewarded_at is not null,
      'progression', public.get_player_progression()
    );
  end if;

  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Daily Puzzle revision is invalid';
  end if;
  if p_expected_revision <> assignment.revision then
    raise exception 'Daily Puzzle changed on another device. Refresh and try again.' using errcode = '40001';
  end if;
  if normalized_move !~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then
    raise exception 'Move notation is invalid';
  end if;

  solution_length := cardinality(catalog.solution_uci);
  if solution_length is null
    or assignment.player_side not in ('w', 'b')
    or assignment.next_solution_step < 0
    or assignment.next_solution_step >= solution_length then
    raise exception 'Daily Puzzle is temporarily unavailable';
  end if;
  expected_move := lower(catalog.solution_uci[assignment.next_solution_step + 1]);
  if expected_move !~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then
    raise exception 'Daily Puzzle is temporarily unavailable';
  end if;

  -- First establish chess legality against the server-owned FEN. A malformed
  -- or illegal transport move is not a puzzle attempt and changes nothing.
  begin
    applied := public.ns_chess_apply_move(assignment.current_fen, normalized_move);
  exception when others then
    raise exception 'Move is illegal in the current Daily position';
  end;

  resulting_revision := assignment.revision + 1;
  if normalized_move <> expected_move then
    progression := private.settle_verified_daily_puzzle_attempt(
      current_user_id, assignment.assignment_id, assignment.assignment_date,
      false, 0, resulting_revision
    );
    update private.daily_puzzle_assignments
    set state = 'in_progress',
        attempts = attempts + 1,
        failed_attempts = failed_attempts + 1,
        revision = resulting_revision,
        updated_at = now()
    where assignment_id = assignment.assignment_id;
    return jsonb_build_object(
      'accepted', false,
      'reason', 'incorrect',
      'idempotent', false,
      'assignmentId', assignment.assignment_id,
      'serverDate', assignment.assignment_date,
      'fen', assignment.current_fen,
      'state', 'in_progress',
      'revision', resulting_revision,
      'attempts', assignment.attempts + 1,
      'failedAttempts', assignment.failed_attempts + 1,
      'completed', false,
      'rewarded', false,
      'progression', progression
    );
  end if;

  -- The accepted player move is legal and equals the private expected UCI.
  -- Apply any following private opponent move(s) before returning a board.
  resulting_fen := applied ->> 'fen';
  resulting_turn := applied ->> 'turn';
  resulting_step := assignment.next_solution_step + 1;
  while resulting_step < solution_length and resulting_turn <> assignment.player_side loop
    expected_move := lower(catalog.solution_uci[resulting_step + 1]);
    if expected_move !~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then
      raise exception 'Daily Puzzle is temporarily unavailable';
    end if;
    begin
      applied := public.ns_chess_apply_move(resulting_fen, expected_move);
    exception when others then
      raise exception 'Daily Puzzle is temporarily unavailable';
    end;
    resulting_fen := applied ->> 'fen';
    resulting_turn := applied ->> 'turn';
    resulting_step := resulting_step + 1;
  end loop;

  if resulting_step = solution_length then
    progression := private.settle_verified_daily_puzzle_attempt(
      current_user_id, assignment.assignment_id, assignment.assignment_date,
      true, catalog.reward_xp, resulting_revision
    );
    update private.daily_puzzle_assignments
    set state = 'completed',
        current_fen = resulting_fen,
        next_solution_step = resulting_step,
        attempts = attempts + 1,
        completed_at = now(),
        rewarded_at = now(),
        revision = resulting_revision,
        updated_at = now()
    where assignment_id = assignment.assignment_id;
    return jsonb_build_object(
      'accepted', true,
      'idempotent', false,
      'assignmentId', assignment.assignment_id,
      'serverDate', assignment.assignment_date,
      'fen', resulting_fen,
      'state', 'completed',
      'revision', resulting_revision,
      'attempts', assignment.attempts + 1,
      'failedAttempts', assignment.failed_attempts,
      'completed', true,
      'rewarded', true,
      'progression', progression
    );
  end if;

  update private.daily_puzzle_assignments
  set state = 'in_progress',
      current_fen = resulting_fen,
      next_solution_step = resulting_step,
      revision = resulting_revision,
      updated_at = now()
  where assignment_id = assignment.assignment_id;
  return jsonb_build_object(
    'accepted', true,
    'idempotent', false,
    'assignmentId', assignment.assignment_id,
    'serverDate', assignment.assignment_date,
    'fen', resulting_fen,
    'state', 'in_progress',
    'revision', resulting_revision,
    'attempts', assignment.attempts,
    'failedAttempts', assignment.failed_attempts,
    'completed', false,
    'rewarded', false
  );
end;
$$;

revoke all on function private.settle_verified_daily_puzzle_attempt(uuid, uuid, date, boolean, integer, bigint) from public;
revoke all on function private.settle_verified_daily_puzzle_attempt(uuid, uuid, date, boolean, integer, bigint) from anon, authenticated;
revoke all on function public.submit_daily_puzzle_move(uuid, text, bigint) from public;
grant execute on function public.submit_daily_puzzle_move(uuid, text, bigint) to authenticated;
