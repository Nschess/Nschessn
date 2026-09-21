-- Canonical, private player-progression ledger.
-- Apply after auth.sql, friends.sql and tournaments.sql.  This migration is
-- additive: existing profile rating, result and wallet settlement remains the
-- authoritative competitive path.

create table if not exists public.player_progression (
  user_id uuid primary key references auth.users(id) on delete cascade,
  puzzle_attempts integer not null default 0 check (puzzle_attempts >= 0),
  puzzle_correct integer not null default 0 check (puzzle_correct >= 0),
  puzzle_failed integer not null default 0 check (puzzle_failed >= 0),
  current_streak integer not null default 0 check (current_streak >= 0),
  last_streak_day date,
  updated_at timestamptz not null default now(),
  check (puzzle_correct + puzzle_failed <= puzzle_attempts)
);

create table if not exists public.player_progression_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_key text not null check (event_key ~ '^[A-Za-z0-9:_-]{3,160}$'),
  event_type text not null check (event_type in ('puzzle_attempt', 'lesson_completed', 'competitive_xp')),
  activity_id text not null check (activity_id ~ '^[A-Za-z0-9:_-]{1,120}$'),
  occurred_on date not null default current_date,
  correct boolean,
  xp_awarded integer not null default 0 check (xp_awarded >= 0 and xp_awarded <= 250),
  created_at timestamptz not null default now(),
  unique (user_id, event_key)
);

create index if not exists player_progression_events_user_day_idx
  on public.player_progression_events (user_id, occurred_on desc);
create unique index if not exists player_progression_completed_lessons_once_idx
  on public.player_progression_events (user_id, activity_id)
  where event_type = 'lesson_completed';
create unique index if not exists player_progression_correct_puzzles_once_idx
  on public.player_progression_events (user_id, activity_id)
  where event_type = 'puzzle_attempt' and correct;

alter table public.player_progression enable row level security;
alter table public.player_progression_events enable row level security;
revoke all on public.player_progression, public.player_progression_events from anon, authenticated;

create or replace function public.get_player_progression()
returns jsonb
language plpgsql
security definer set search_path = public
stable
as $$
declare
  current_user_id uuid := auth.uid();
  state public.player_progression%rowtype;
  today date := current_date;
  week_start date := date_trunc('week', current_date)::date;
  weekly_xp integer := 0;
  daily_puzzles integer := 0;
  weekly_puzzles integer := 0;
  lessons integer := 0;
  daily_puzzle_completed boolean := false;
begin
  if current_user_id is null then raise exception 'Sign in to read progression'; end if;
  select * into state from public.player_progression where user_id = current_user_id;
  if state.user_id is null then
    state.user_id := current_user_id; state.puzzle_attempts := 0; state.puzzle_correct := 0;
    state.puzzle_failed := 0; state.current_streak := 0;
  end if;
  select coalesce(sum(xp_awarded) filter (where occurred_on >= week_start), 0),
    count(*) filter (where event_type = 'puzzle_attempt' and correct and occurred_on >= week_start),
    count(*) filter (where event_type = 'puzzle_attempt' and correct and occurred_on >= week_start),
    count(*) filter (where event_type = 'lesson_completed')
  into weekly_xp, daily_puzzles, weekly_puzzles, lessons
  from public.player_progression_events
  where user_id = current_user_id and (occurred_on >= week_start or occurred_on = today or event_type = 'lesson_completed');
  -- Re-read today's value independently so the weekly predicate cannot affect it.
  select count(*) filter (where event_type = 'puzzle_attempt' and correct),
    bool_or(event_type = 'puzzle_attempt' and correct and activity_id like 'daily:%')
  into daily_puzzles, daily_puzzle_completed
  from public.player_progression_events where user_id = current_user_id and occurred_on = today;
  return jsonb_build_object(
    'xp', (select xp from public.profiles where id = current_user_id),
    'puzzleAttempts', state.puzzle_attempts,
    'puzzleCorrect', state.puzzle_correct,
    'puzzleFailed', state.puzzle_failed,
    'puzzleAccuracy', case when state.puzzle_attempts = 0 then null else round((state.puzzle_correct::numeric / state.puzzle_attempts) * 100) end,
    'streak', state.current_streak,
    'dailyPuzzleCompleted', coalesce(daily_puzzle_completed, false),
    'dailyGoals', jsonb_build_object('puzzles', coalesce(daily_puzzles, 0), 'puzzleTarget', 3),
    'weekly', jsonb_build_object('xp', coalesce(weekly_xp, 0), 'puzzles', coalesce(weekly_puzzles, 0), 'puzzleTarget', 12),
    'lessonsCompleted', coalesce(lessons, 0),
    'completedLessons', coalesce((select jsonb_agg(activity_id order by created_at) from public.player_progression_events where user_id = current_user_id and event_type = 'lesson_completed'), '[]'::jsonb)
  );
end;
$$;

create or replace function public.settle_player_progression(
  p_event_key text,
  p_event_type text,
  p_activity_id text,
  p_correct boolean default null,
  p_xp_award integer default 0
)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  prior public.player_progression_events%rowtype;
  state public.player_progression%rowtype;
  award integer := 0;
  inserted_event boolean := false;
  today date := current_date;
begin
  if current_user_id is null then raise exception 'Sign in to settle progression'; end if;
  if coalesce(p_event_key, '') !~ '^[A-Za-z0-9:_-]{3,160}$' then raise exception 'Invalid progression event'; end if;
  if coalesce(p_activity_id, '') !~ '^[A-Za-z0-9:_-]{1,120}$' then raise exception 'Invalid progression activity'; end if;
  if p_event_type not in ('puzzle_attempt', 'lesson_completed') then raise exception 'Invalid progression event type'; end if;
  if p_event_type = 'puzzle_attempt' and p_correct is null then raise exception 'Puzzle result is required'; end if;
  if p_event_type = 'lesson_completed' and coalesce(p_correct, true) is not true then raise exception 'Lesson completion is required'; end if;
  if coalesce(p_xp_award, 0) not between 0 and 250 then raise exception 'Invalid progression reward'; end if;
  if p_event_type = 'puzzle_attempt' and p_activity_id !~ '^(puzzle|daily):' then raise exception 'Invalid puzzle activity'; end if;

  select * into prior from public.player_progression_events where user_id = current_user_id and event_key = p_event_key;
  if prior.id is not null then return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0); end if;

  -- A completed lesson can only receive a reward once, even if the UI retries
  -- with a different network event key.
  if p_event_type = 'lesson_completed' and exists (
    select 1 from public.player_progression_events where user_id = current_user_id
      and event_type = 'lesson_completed' and activity_id = p_activity_id
  ) then return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0); end if;
  if p_event_type = 'puzzle_attempt' and p_correct and exists (
    select 1 from public.player_progression_events where user_id = current_user_id
      and event_type = 'puzzle_attempt' and correct and activity_id = p_activity_id
  ) then return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0); end if;

  award := case when p_event_type = 'puzzle_attempt' and p_correct then greatest(4, least(44, p_xp_award))
                when p_event_type = 'lesson_completed' then 50 else 0 end;
  insert into public.player_progression_events (user_id, event_key, event_type, activity_id, correct, xp_awarded)
  values (current_user_id, p_event_key, p_event_type, p_activity_id, p_correct, award);
  inserted_event := true;

  insert into public.player_progression (user_id, puzzle_attempts, puzzle_correct, puzzle_failed, current_streak, last_streak_day)
  values (current_user_id,
    case when p_event_type = 'puzzle_attempt' then 1 else 0 end,
    case when p_event_type = 'puzzle_attempt' and p_correct then 1 else 0 end,
    case when p_event_type = 'puzzle_attempt' and not p_correct then 1 else 0 end,
    case when p_event_type = 'puzzle_attempt' and p_correct then 1 else 0 end,
    case when p_event_type = 'puzzle_attempt' and p_correct then today else null end)
  on conflict (user_id) do update set
    puzzle_attempts = player_progression.puzzle_attempts + case when p_event_type = 'puzzle_attempt' then 1 else 0 end,
    puzzle_correct = player_progression.puzzle_correct + case when p_event_type = 'puzzle_attempt' and p_correct then 1 else 0 end,
    puzzle_failed = player_progression.puzzle_failed + case when p_event_type = 'puzzle_attempt' and not p_correct then 1 else 0 end,
    current_streak = case
      when p_event_type <> 'puzzle_attempt' or not p_correct then player_progression.current_streak
      when player_progression.last_streak_day = today then player_progression.current_streak
      when player_progression.last_streak_day = today - 1 then player_progression.current_streak + 1
      else 1 end,
    last_streak_day = case when p_event_type = 'puzzle_attempt' and p_correct then today else player_progression.last_streak_day end,
    updated_at = now();

  if award > 0 then
    -- Competitive XP is already settled by its existing server functions.
    -- Suppress the observer below only for this learning-settlement update so
    -- one reward is represented by one ledger event.
    perform set_config('nschess.progression_learning_settlement', 'on', true);
    update public.profiles set xp = xp + award, updated_at = now() where id = current_user_id;
  end if;
  return public.get_player_progression() || jsonb_build_object('duplicate', not inserted_event, 'xpAwarded', award);
end;
$$;

create or replace function public.capture_competitive_xp_progression()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  gained integer := greatest(0, new.xp - old.xp);
begin
  if gained = 0 or current_setting('nschess.progression_learning_settlement', true) = 'on' then return new; end if;
  insert into public.player_progression_events (user_id, event_key, event_type, activity_id, xp_awarded)
  values (new.id, 'competitive-xp:' || txid_current()::text || ':' || new.xp::text, 'competitive_xp', 'competitive-xp', gained)
  on conflict (user_id, event_key) do nothing;
  return new;
end;
$$;

drop trigger if exists capture_competitive_xp_progression on public.profiles;
create trigger capture_competitive_xp_progression
  after update of xp on public.profiles
  for each row execute function public.capture_competitive_xp_progression();

revoke all on function public.get_player_progression() from public;
revoke all on function public.settle_player_progression(text, text, text, boolean, integer) from public;
grant execute on function public.get_player_progression() to authenticated;
grant execute on function public.settle_player_progression(text, text, text, boolean, integer) to authenticated;
