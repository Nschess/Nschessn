-- Phase 2 / Slice 1: private, server-owned interactive lesson tasks.
--
-- This is additive and intentionally leaves public.settle_player_progression
-- unchanged for now: the existing browser lesson client still depends on its
-- bounded legacy lesson path. A later client-adapter cutover will close that
-- generic public lesson_completed route.

create table if not exists private.lesson_task_catalog (
  lesson_id text not null references private.player_progression_lesson_catalog(lesson_id),
  task_version integer not null check (task_version > 0),
  task_mode text not null check (task_mode in ('move_sequence')),
  starting_fen text not null check (length(starting_fen) between 8 and 256),
  solution_uci text[] not null check (cardinality(solution_uci) between 1 and 32),
  player_side text not null check (player_side in ('w', 'b')),
  reward_xp integer not null default 50 check (reward_xp = 50),
  public_title text not null check (length(public_title) between 1 and 160),
  public_prompt text not null check (length(public_prompt) between 1 and 320),
  public_theme text not null check (length(public_theme) between 1 and 80),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (lesson_id, task_version)
);

create unique index if not exists lesson_task_catalog_one_enabled_version_idx
  on private.lesson_task_catalog (lesson_id)
  where enabled;

create table if not exists private.lesson_task_assignments (
  assignment_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  lesson_id text not null,
  task_version integer not null,
  current_fen text not null check (length(current_fen) between 8 and 256),
  next_solution_step integer not null default 0 check (next_solution_step >= 0),
  revision bigint not null default 0 check (revision >= 0),
  attempts integer not null default 0 check (attempts >= 0),
  wrong_attempts integer not null default 0 check (wrong_attempts >= 0),
  state text not null default 'active' check (state in ('active', 'completed')),
  opened_at timestamptz not null default now(),
  completed_at timestamptz,
  rewarded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, lesson_id, task_version),
  foreign key (lesson_id, task_version)
    references private.lesson_task_catalog(lesson_id, task_version),
  check ((state = 'completed') = (completed_at is not null)),
  check ((state = 'completed') = (rewarded_at is not null)),
  check (wrong_attempts <= attempts),
  check (rewarded_at is null or completed_at is not null)
);

create index if not exists lesson_task_assignments_user_lesson_idx
  on private.lesson_task_assignments (user_id, lesson_id, task_version);

alter table private.lesson_task_catalog enable row level security;
alter table private.lesson_task_assignments enable row level security;
revoke all on table private.lesson_task_catalog from public, anon, authenticated;
revoke all on table private.lesson_task_assignments from public, anon, authenticated;

-- The pilot uses the existing lesson objectives exactly: develop a center
-- pawn and pieces, castle to safety, and deliver the demonstrated mate. The
-- private black continuations only replace the browser's non-deterministic
-- practice replies; they preserve each existing white guided move.
insert into private.lesson_task_catalog (
  lesson_id, task_version, task_mode, starting_fen, solution_uci, player_side,
  reward_xp, public_title, public_prompt, public_theme, enabled
)
values
  (
    'setup', 1, 'move_sequence',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    array['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4'], 'w',
    50, 'Set Up The Kingdom',
    'Put a pawn in the center, then develop the knight and bishop.',
    'Board setup', true
  ),
  (
    'castle', 1, 'move_sequence',
    'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1',
    array['e1g1', 'a8a7', 'f1e1', 'e8d7', 'g1g2'], 'w',
    50, 'Castle The King',
    'Castle to safety, then complete the existing guided follow-up moves.',
    'Special rule', true
  ),
  (
    'mate', 1, 'move_sequence',
    '7k/8/6K1/8/8/8/8/5R2 w - - 0 1',
    array['f1f8'], 'w',
    50, 'Finish With Checkmate',
    'Find the existing rook move that leaves the king with no legal answer.',
    'Checkmate', true
  )
on conflict (lesson_id, task_version) do nothing;

-- This helper is deliberately private. The public verifier locks and owns the
-- assignment before invoking it; event and reward identities come only from
-- protected assignment/catalog state.
create or replace function private.settle_verified_lesson_task(
  p_user_id uuid,
  p_assignment_id uuid
)
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  assignment private.lesson_task_assignments%rowtype;
  catalog private.lesson_task_catalog%rowtype;
  inserted_event_id uuid;
  event_key text;
begin
  if p_user_id is null or p_assignment_id is null then
    raise exception 'Lesson task progression state is unavailable';
  end if;

  select * into assignment
  from private.lesson_task_assignments
  where assignment_id = p_assignment_id
    and user_id = p_user_id
  for update;
  if assignment.assignment_id is null then
    raise exception 'Lesson task progression state is unavailable';
  end if;

  select * into catalog
  from private.lesson_task_catalog
  where lesson_id = assignment.lesson_id
    and task_version = assignment.task_version
    and enabled;
  if catalog.lesson_id is null or catalog.reward_xp <> 50 then
    raise exception 'Lesson task progression state is unavailable';
  end if;

  event_key := 'lesson-task:' || assignment.assignment_id::text;
  insert into public.player_progression_events (
    user_id, event_key, event_type, activity_id, correct, xp_awarded
  )
  values (
    p_user_id, event_key, 'lesson_completed', assignment.lesson_id, true, 50
  )
  on conflict do nothing
  returning id into inserted_event_id;

  if inserted_event_id is not null then
    insert into public.player_progression (user_id)
    values (p_user_id)
    on conflict (user_id) do update set updated_at = now();

    perform set_config('nschess.progression_learning_settlement', 'on', true);
    update public.profiles
    set xp = xp + 50, updated_at = now()
    where id = p_user_id;
    if not found then
      raise exception 'Lesson task progression state is unavailable';
    end if;
  end if;

  return public.get_player_progression()
    || jsonb_build_object('duplicate', inserted_event_id is null, 'xpAwarded', case when inserted_event_id is null then 0 else 50 end);
end;
$$;

create or replace function public.get_lesson_task(p_lesson_id text)
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  current_user_id uuid := auth.uid();
  requested_lesson_id text := trim(coalesce(p_lesson_id, ''));
  catalog private.lesson_task_catalog%rowtype;
  assignment private.lesson_task_assignments%rowtype;
  prior_completion timestamptz;
begin
  if current_user_id is null then
    raise exception 'Sign in to open this lesson task';
  end if;
  if requested_lesson_id !~ '^[A-Za-z0-9:_-]{1,120}$' then
    raise exception 'Lesson task is unavailable';
  end if;

  select * into catalog
  from private.lesson_task_catalog
  where lesson_id = requested_lesson_id and enabled
  order by task_version desc
  limit 1;
  if catalog.lesson_id is null then
    raise exception 'Lesson task is unavailable';
  end if;

  select * into assignment
  from private.lesson_task_assignments
  where user_id = current_user_id
    and lesson_id = catalog.lesson_id
    and task_version = catalog.task_version
  for update;

  if assignment.assignment_id is null then
    -- Honor a pre-pilot canonical completion without granting a second reward.
    select created_at into prior_completion
    from public.player_progression_events
    where user_id = current_user_id
      and event_type = 'lesson_completed'
      and activity_id = catalog.lesson_id
    order by created_at asc
    limit 1;

    insert into private.lesson_task_assignments (
      user_id, lesson_id, task_version, current_fen, state, completed_at, rewarded_at
    )
    values (
      current_user_id, catalog.lesson_id, catalog.task_version, catalog.starting_fen,
      case when prior_completion is null then 'active' else 'completed' end,
      prior_completion,
      prior_completion
    )
    on conflict (user_id, lesson_id, task_version) do nothing;

    select * into assignment
    from private.lesson_task_assignments
    where user_id = current_user_id
      and lesson_id = catalog.lesson_id
      and task_version = catalog.task_version
    for update;
  end if;

  -- Never return catalog identity, private solution data, reward event keys,
  -- or next_solution_step. The caller already knows the requested lesson ID.
  return jsonb_build_object(
    'assignmentId', assignment.assignment_id,
    'lessonId', assignment.lesson_id,
    'taskVersion', assignment.task_version,
    'taskMode', catalog.task_mode,
    'fen', assignment.current_fen,
    'title', catalog.public_title,
    'prompt', catalog.public_prompt,
    'theme', catalog.public_theme,
    'state', assignment.state,
    'revision', assignment.revision,
    'attempts', assignment.attempts,
    'wrongAttempts', assignment.wrong_attempts,
    'completed', assignment.completed_at is not null,
    'rewarded', assignment.rewarded_at is not null
  );
end;
$$;

create or replace function public.submit_lesson_task_move(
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
  assignment private.lesson_task_assignments%rowtype;
  catalog private.lesson_task_catalog%rowtype;
  normalized_move text := lower(trim(coalesce(p_move_uci, '')));
  expected_move text;
  applied jsonb;
  resulting_fen text;
  resulting_turn text;
  resulting_step integer;
  resulting_revision bigint;
  solution_length integer;
  progression jsonb := null;
begin
  if current_user_id is null then
    raise exception 'Sign in to submit this lesson task';
  end if;
  if p_assignment_id is null then
    raise exception 'Lesson task is unavailable';
  end if;

  -- Lock the caller-owned assignment first. Do not disclose whether a foreign
  -- assignment exists before establishing its account ownership.
  select * into assignment
  from private.lesson_task_assignments
  where assignment_id = p_assignment_id
    and user_id = current_user_id
  for update;
  if assignment.assignment_id is null then
    raise exception 'Lesson task is unavailable';
  end if;

  select * into catalog
  from private.lesson_task_catalog
  where lesson_id = assignment.lesson_id
    and task_version = assignment.task_version
    and enabled;
  if catalog.lesson_id is null or catalog.task_mode <> 'move_sequence' then
    raise exception 'Lesson task is unavailable';
  end if;

  if assignment.state = 'completed' then
    return jsonb_build_object(
      'accepted', false,
      'idempotent', true,
      'assignmentId', assignment.assignment_id,
      'lessonId', assignment.lesson_id,
      'fen', assignment.current_fen,
      'state', assignment.state,
      'revision', assignment.revision,
      'attempts', assignment.attempts,
      'wrongAttempts', assignment.wrong_attempts,
      'completed', true,
      'rewarded', assignment.rewarded_at is not null,
      'progression', public.get_player_progression()
    );
  end if;

  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Lesson task revision is invalid';
  end if;
  if p_expected_revision <> assignment.revision then
    raise exception 'Lesson task changed on another device. Refresh and try again.' using errcode = '40001';
  end if;
  if normalized_move !~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then
    raise exception 'Move notation is invalid';
  end if;

  solution_length := cardinality(catalog.solution_uci);
  if solution_length is null
    or assignment.next_solution_step < 0
    or assignment.next_solution_step >= solution_length then
    raise exception 'Lesson task is unavailable';
  end if;
  expected_move := lower(catalog.solution_uci[assignment.next_solution_step + 1]);
  if expected_move !~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then
    raise exception 'Lesson task is unavailable';
  end if;

  begin
    applied := public.ns_chess_apply_move(assignment.current_fen, normalized_move);
  exception when others then
    raise exception 'Move is illegal in the current lesson position';
  end;

  resulting_revision := assignment.revision + 1;
  if normalized_move <> expected_move then
    update private.lesson_task_assignments
    set attempts = attempts + 1,
        wrong_attempts = wrong_attempts + 1,
        revision = resulting_revision,
        updated_at = now()
    where assignment_id = assignment.assignment_id;
    return jsonb_build_object(
      'accepted', false,
      'reason', 'incorrect',
      'idempotent', false,
      'assignmentId', assignment.assignment_id,
      'lessonId', assignment.lesson_id,
      'fen', assignment.current_fen,
      'state', 'active',
      'revision', resulting_revision,
      'attempts', assignment.attempts + 1,
      'wrongAttempts', assignment.wrong_attempts + 1,
      'completed', false,
      'rewarded', false
    );
  end if;

  -- The player move matched the private solution. Apply all private opponent
  -- continuations until the learner is again to move or the line is complete.
  resulting_fen := applied ->> 'fen';
  resulting_turn := applied ->> 'turn';
  resulting_step := assignment.next_solution_step + 1;
  while resulting_step < solution_length and resulting_turn <> catalog.player_side loop
    expected_move := lower(catalog.solution_uci[resulting_step + 1]);
    if expected_move !~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then
      raise exception 'Lesson task is unavailable';
    end if;
    begin
      applied := public.ns_chess_apply_move(resulting_fen, expected_move);
    exception when others then
      raise exception 'Lesson task is unavailable';
    end;
    resulting_fen := applied ->> 'fen';
    resulting_turn := applied ->> 'turn';
    resulting_step := resulting_step + 1;
  end loop;

  if resulting_step = solution_length then
    progression := private.settle_verified_lesson_task(current_user_id, assignment.assignment_id);
    update private.lesson_task_assignments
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
      'lessonId', assignment.lesson_id,
      'fen', resulting_fen,
      'state', 'completed',
      'revision', resulting_revision,
      'attempts', assignment.attempts + 1,
      'wrongAttempts', assignment.wrong_attempts,
      'completed', true,
      'rewarded', true,
      'progression', progression
    );
  end if;

  update private.lesson_task_assignments
  set current_fen = resulting_fen,
      next_solution_step = resulting_step,
      attempts = attempts + 1,
      revision = resulting_revision,
      updated_at = now()
  where assignment_id = assignment.assignment_id;
  return jsonb_build_object(
    'accepted', true,
    'idempotent', false,
    'assignmentId', assignment.assignment_id,
    'lessonId', assignment.lesson_id,
    'fen', resulting_fen,
    'state', 'active',
    'revision', resulting_revision,
    'attempts', assignment.attempts + 1,
    'wrongAttempts', assignment.wrong_attempts,
    'completed', false,
    'rewarded', false
  );
end;
$$;

-- Explicit role revokes are intentional: CREATE OR REPLACE retains direct
-- ACLs, and Daily rollout verified that revoking from PUBLIC alone is not
-- sufficient when a stale anon grant exists.
revoke all on function private.settle_verified_lesson_task(uuid, uuid) from public;
revoke all on function private.settle_verified_lesson_task(uuid, uuid) from anon, authenticated;
revoke all on function public.get_lesson_task(text) from public;
revoke all on function public.get_lesson_task(text) from anon;
grant execute on function public.get_lesson_task(text) to authenticated;
revoke all on function public.submit_lesson_task_move(uuid, text, bigint) from public;
revoke all on function public.submit_lesson_task_move(uuid, text, bigint) from anon;
grant execute on function public.submit_lesson_task_move(uuid, text, bigint) to authenticated;
