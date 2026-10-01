-- Phase A security correction: generic lesson claims cannot bypass a
-- server-verified lesson task. Legacy practice-only lessons remain on the
-- bounded generic path until their adapters migrate.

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

  -- Capability is private server-owned policy. The browser cannot select or
  -- mutate it, and verified lessons must settle through their task verifier.
  if exists (
    select 1
    from private.lesson_verification_capabilities
    where lesson_id = eligible_lesson.lesson_id
      and verification_mode = 'server_verified_move'
  ) then
    raise exception 'Lesson completion must be verified by its interactive task';
  end if;

  select * into prior
  from public.player_progression_events
  where user_id = current_user_id and event_key = p_event_key;
  if prior.id is not null then
    return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0);
  end if;

  -- The partial unique index from 20260919 remains the authoritative
  -- per-account/per-lesson boundary. ON CONFLICT keeps concurrent legacy
  -- completions harmless instead of exposing a unique-violation retry.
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

-- CREATE OR REPLACE retains existing ACLs; reassert the reviewed boundary so
-- stale direct grants cannot widen this correction.
revoke all on function public.settle_player_progression(text, text, text, boolean, integer) from public;
revoke all on function public.settle_player_progression(text, text, text, boolean, integer) from anon;
grant execute on function public.settle_player_progression(text, text, text, boolean, integer) to authenticated;
