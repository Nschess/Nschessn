-- Forward-only repair for the competitive XP observer introduced in
-- 20260919_canonical_player_progression.sql. Keep the ledger's existing
-- 250-XP bound: an authoritative competitive delta is represented by a
-- deterministic sequence of bounded rows instead of weakening that guard.

create or replace function public.capture_competitive_xp_progression()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  gained bigint := new.xp - old.xp;
  base_event_key text;
  chunk_index bigint;
begin
  -- XP decreases, null values, and learning settlements never mint a
  -- competitive ledger event. The underlying profile/rating settlement is
  -- deliberately left unchanged.
  if gained is null
    or gained <= 0
    or current_setting('nschess.progression_learning_settlement', true) = 'on' then
    return new;
  end if;

  -- The resulting authoritative XP total is monotonic for competitive
  -- settlement. Together with user_id and a chunk suffix, it is stable across
  -- retries/re-observation of the same update while still distinguishing each
  -- legitimate future increase.
  base_event_key := 'competitive-xp:' || new.xp::text;

  for chunk_index in
    select generate_series(0::bigint, (gained - 1) / 250)
  loop
    insert into public.player_progression_events (
      user_id,
      event_key,
      event_type,
      activity_id,
      xp_awarded
    )
    values (
      new.id,
      base_event_key || ':chunk:' || chunk_index::text,
      'competitive_xp',
      base_event_key,
      least(250::bigint, gained - (chunk_index * 250))::integer
    )
    on conflict (user_id, event_key) do nothing;
  end loop;

  return new;
end;
$$;
