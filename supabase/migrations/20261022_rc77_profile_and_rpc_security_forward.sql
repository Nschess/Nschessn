-- RC7.7 profile and RPC security repair.
-- Replays the reviewed 20260914 social key-based contract under a unique
-- migration version because the live ledger has a single-row version key and
-- cannot represent both 20260914 local files. No historical migration is edited.
begin;
-- RC7.7 forward-only replay of the social/profile privacy contract with strict
-- schema preconditions. This does not edit any historical migration or ledger.
do $preflight$
declare
  missing_columns text;
  required_signature text;
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.friend_requests') is null
     or to_regclass('public.friend_presence') is null
     or to_regclass('public.user_privacy_settings') is null then
    raise exception 'RC7.7 preflight failed: required social/profile relations are missing; no security changes were applied';
  end if;

  select string_agg(format('%s.%s', expected.relation_name, expected.column_name), ', ')
    into missing_columns
  from (values
    ('public.profiles', 'id'),
    ('public.profiles', 'public_id'),
    ('public.profiles', 'username'),
    ('public.profiles', 'display_name'),
    ('public.profiles', 'avatar'),
    ('public.profiles', 'country_flag'),
    ('public.profiles', 'rating'),
    ('public.profiles', 'title'),
    ('public.profiles', 'is_bot'),
    ('public.profiles', 'coins'),
    ('public.profiles', 'xp'),
    ('public.profiles', 'wins'),
    ('public.profiles', 'losses'),
    ('public.profiles', 'draws'),
    ('public.profiles', 'friends'),
    ('public.profiles', 'created_at'),
    ('public.profiles', 'last_login_at'),
    ('public.profiles', 'updated_at'),
    ('public.friend_requests', 'id'),
    ('public.friend_requests', 'sender_id'),
    ('public.friend_requests', 'receiver_id'),
    ('public.friend_requests', 'status'),
    ('public.friend_requests', 'updated_at'),
    ('public.friend_presence', 'user_id'),
    ('public.friend_presence', 'connected'),
    ('public.friend_presence', 'last_seen'),
    ('public.friend_presence', 'presence_status'),
    ('public.user_privacy_settings', 'user_id'),
    ('public.user_privacy_settings', 'profile_visibility'),
    ('public.user_privacy_settings', 'online_status')
  ) as expected(relation_name, column_name)
  left join pg_class rel on rel.oid = to_regclass(expected.relation_name)
  left join pg_attribute attr
    on attr.attrelid = rel.oid
   and attr.attname = expected.column_name
   and attr.attnum > 0
   and not attr.attisdropped
  where attr.attname is null;

  if missing_columns is not null then
    raise exception 'RC7.7 preflight failed: expected profile/social columns are missing: %; no security changes were applied', missing_columns;
  end if;

  foreach required_signature in array array[
    'public.consume_social_rate_limit(text, integer, integer)',
    'public.social_online_status_allowed(uuid, uuid)',
    'public.is_social_friend(uuid, uuid)',
    'public.is_social_blocked(uuid, uuid)',
    'public.get_public_player_profile(uuid)',
    'public.send_friend_request(uuid)',
    'public.remove_friend(uuid)',
    'public.block_user(uuid)',
    'public.unblock_user(uuid)',
    'public.get_or_create_conversation(uuid)',
    'public.get_active_friend_game(uuid)',
    'public.submit_user_report(uuid, text, text, text)',
    'public.create_game_challenge(uuid, text, text, text, text, text)',
    'public.create_social_notification(uuid, uuid, text, uuid, text, jsonb)',
    'public.notify_game_challenge_change()',
    'public.get_friend_directory()',
    'public.get_player_progression()',
    'public.capture_competitive_xp_progression()',
    'public.ns_chess_apply_move(text, text)',
    'public.save_game_challenge_position(text, text, jsonb, text, boolean, bigint)'
  ] loop
    if to_regprocedure(required_signature) is null then
      raise exception 'RC7.7 preflight failed: required routine % is missing; no security changes were applied', required_signature;
    end if;
  end loop;

  -- Only the reviewed legacy profile policies are recognized. Unknown policies
  -- may encode application-specific access; abort rather than silently remove.
  if exists (
    select 1
    from pg_policy
    where polrelid = 'public.profiles'::regclass
      and polname not in ('public profile lookup', 'profile owner read', 'profile owner update')
  ) then
    raise exception 'RC7.7 preflight failed: profiles has an unreviewed policy; inspect catalog and prepare a compatible forward correction';
  end if;
end;
$preflight$;

-- Raw profiles contain wallet, progression, authentication, and activity data.
-- Authenticated users retain access to their own row for the account screen;
-- anonymous users receive no table access at all.
alter table public.profiles enable row level security;
revoke all on table public.profiles from public, anon;
revoke select on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;

-- The raw friend graph is exposed only to authenticated participants under
-- its existing RLS contract. Anonymous table ACLs are not needed by clients.
revoke all on table public.friend_requests from public, anon;

drop policy if exists "public profile lookup" on public.profiles;
drop policy if exists "profile owner read" on public.profiles;
create policy "profile owner read" on public.profiles
  for select to authenticated
  using (auth.uid() = id);

-- Search and other public surfaces use usernames as stable player keys. UUID
-- resolution stays server-side, and the helper is not executable by clients.
create or replace function public.resolve_public_player_key(p_player_key text)
returns uuid
language sql
security definer
 set search_path = pg_catalog
stable
as $$
  select profile.id
  from public.profiles profile
  where lower(profile.username) = lower(trim(coalesce(p_player_key, '')))
     or profile.public_id = trim(coalesce(p_player_key, ''))
     or case
       when trim(coalesce(p_player_key, '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         then profile.id = trim(p_player_key)::uuid
       else false
     end
  order by case when lower(profile.username) = lower(trim(coalesce(p_player_key, ''))) then 0 else 1 end
  limit 1;
$$;

revoke all on function public.resolve_public_player_key(text) from public, anon, authenticated;

-- Replace the broken overload. Its result is an explicit public allowlist: no
-- auth UUID, wallet/progression fields, legacy friends, or login timestamps.
drop function if exists public.search_registered_players(text, integer, integer);
create function public.search_registered_players(
  p_query text,
  p_min_rating integer,
  p_max_rating integer
)
returns table (
  player_key text,
  username text,
  display_name text,
  avatar text,
  country_flag text,
  rating integer,
  title text,
  online boolean,
  presence_status text,
  last_seen_at timestamptz,
  mutual_friends_count integer
)
language plpgsql
security definer
 set search_path = pg_catalog
as $$
declare
  current_user_id uuid := auth.uid();
  query_text text := left(trim(coalesce(p_query, '')), 40);
  min_rating integer := greatest(400, least(3000, coalesce(p_min_rating, 400)));
  max_rating integer := greatest(400, least(3000, coalesce(p_max_rating, 3000)));
begin
  if current_user_id is null then raise exception 'Sign in to search players'; end if;
  if max_rating < min_rating then max_rating := min_rating; end if;
  perform public.consume_social_rate_limit('player_search', 60, 60);

  return query
  select
    profile.username as player_key,
    profile.username,
    profile.display_name,
    profile.avatar,
    coalesce(profile.country_flag, ''),
    profile.rating,
    profile.title,
    case
      when not public.social_online_status_allowed(current_user_id, profile.id) then false
      else coalesce(presence.connected and presence.last_seen > now() - interval '75 seconds', false)
    end,
    case
      when not public.is_social_friend(current_user_id, profile.id)
        or coalesce(settings.online_status, 'show') = 'hide' then 'offline'
      else coalesce(presence.presence_status, case when presence.connected then 'online' else 'offline' end)
    end,
    case
      when not public.is_social_friend(current_user_id, profile.id)
        or coalesce(settings.online_status, 'show') = 'hide' then null
      else presence.last_seen
    end,
    (
      select count(*)::integer
      from (
        select case when relation.sender_id = current_user_id then relation.receiver_id else relation.sender_id end as friend_id
        from public.friend_requests relation
        where relation.status = 'accepted'
          and (relation.sender_id = current_user_id or relation.receiver_id = current_user_id)
      ) viewer_friends
      join (
        select case when relation.sender_id = profile.id then relation.receiver_id else relation.sender_id end as friend_id
        from public.friend_requests relation
        where relation.status = 'accepted'
          and (relation.sender_id = profile.id or relation.receiver_id = profile.id)
      ) target_friends using (friend_id)
    )
  from public.profiles profile
  left join public.friend_presence presence on presence.user_id = profile.id
  left join public.user_privacy_settings settings on settings.user_id = profile.id
  where profile.id <> current_user_id
    and not coalesce(profile.is_bot, false)
    and profile.rating between min_rating and max_rating
    and (
      query_text = ''
      or profile.username ilike '%' || query_text || '%'
      or profile.display_name ilike '%' || query_text || '%'
    )
    and coalesce(settings.profile_visibility, 'friends') <> 'private'
    and not public.is_social_blocked(current_user_id, profile.id)
  order by
    case when lower(profile.username) = lower(query_text) then 0 else 1 end,
    lower(profile.username)
  limit 40;
end;
$$;

revoke all on function public.search_registered_players(text, integer, integer) from public, anon;
grant execute on function public.search_registered_players(text, integer, integer) to authenticated;

-- Keep the legacy overload safe for rolling clients by delegating to the fixed
-- implementation and returning the same allowlisted shape.
drop function if exists public.search_registered_players(text);
create function public.search_registered_players(p_query text)
returns table (
  player_key text,
  username text,
  display_name text,
  avatar text,
  country_flag text,
  rating integer,
  title text,
  online boolean,
  presence_status text,
  last_seen_at timestamptz,
  mutual_friends_count integer
)
language sql
security definer
 set search_path = pg_catalog
as $$
  select * from public.search_registered_players(p_query, 400, 3000);
$$;

revoke all on function public.search_registered_players(text) from public, anon;
grant execute on function public.search_registered_players(text) to authenticated;

-- The UUID-based profile function remains an internal implementation detail.
-- This wrapper reconstructs the response from an explicit allowlist.
create or replace function public.get_public_player_profile_by_key(p_player_key text)
returns jsonb
language plpgsql
security definer
 set search_path = pg_catalog
stable
as $$
declare
  target_user uuid := public.resolve_public_player_key(p_player_key);
  source_profile jsonb;
begin
  if auth.uid() is null or target_user is null then return null; end if;
  source_profile := public.get_public_player_profile(target_user);
  if source_profile is null then return null; end if;

  return jsonb_build_object(
    'playerKey', source_profile -> 'username',
    'username', source_profile -> 'username',
    'displayName', source_profile -> 'displayName',
    'avatar', source_profile -> 'avatar',
    'country', source_profile -> 'country',
    'title', source_profile -> 'title',
    'rating', source_profile -> 'rating',
    'presenceStatus', source_profile -> 'presenceStatus',
    'online', source_profile -> 'online',
    'lastSeen', source_profile -> 'lastSeen',
    'private', source_profile -> 'private',
    'stats', source_profile -> 'stats',
    'recentActivity', source_profile -> 'recentActivity',
    'achievements', source_profile -> 'achievements',
    'joinedAt', source_profile -> 'joinedAt'
  );
end;
$$;

revoke all on function public.get_public_player_profile(uuid) from public, anon, authenticated;
revoke all on function public.get_public_player_profile_by_key(text) from public, anon;
grant execute on function public.get_public_player_profile_by_key(text) to authenticated;

-- Public player keys are resolved only inside compatibility wrappers. The
-- underlying social functions keep their existing behavior unchanged.
create or replace function public.send_friend_request_by_key(p_player_key text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare target_user uuid := public.resolve_public_player_key(p_player_key);
begin
  if target_user is null then raise exception 'That player is unavailable'; end if;
  return public.send_friend_request(target_user);
end;
$$;

create or replace function public.remove_friend_by_key(p_player_key text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare target_user uuid := public.resolve_public_player_key(p_player_key);
begin
  if target_user is null then raise exception 'That player is unavailable'; end if;
  perform public.remove_friend(target_user);
end;
$$;

create or replace function public.block_user_by_key(p_player_key text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare target_user uuid := public.resolve_public_player_key(p_player_key);
begin
  if target_user is null then raise exception 'That player is unavailable'; end if;
  perform public.block_user(target_user);
end;
$$;

create or replace function public.unblock_user_by_key(p_player_key text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare target_user uuid := public.resolve_public_player_key(p_player_key);
begin
  if target_user is null then raise exception 'That player is unavailable'; end if;
  perform public.unblock_user(target_user);
end;
$$;

create or replace function public.get_or_create_conversation_by_key(p_player_key text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare target_user uuid := public.resolve_public_player_key(p_player_key);
begin
  if target_user is null then raise exception 'That player is unavailable'; end if;
  return public.get_or_create_conversation(target_user);
end;
$$;

create or replace function public.get_active_friend_game_by_key(p_player_key text)
returns text language plpgsql security definer set search_path = pg_catalog stable as $$
declare target_user uuid := public.resolve_public_player_key(p_player_key);
begin
  if target_user is null then return null; end if;
  return public.get_active_friend_game(target_user);
end;
$$;

create or replace function public.submit_user_report_by_key(
  p_player_key text,
  p_context_type text,
  p_context_id text default '',
  p_reason text default ''
)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare target_user uuid := public.resolve_public_player_key(p_player_key);
begin
  if target_user is null then raise exception 'That player is unavailable'; end if;
  return public.submit_user_report(target_user, p_context_type, p_context_id, p_reason);
end;
$$;

create or replace function public.create_game_challenge_by_key(
  p_player_key text,
  p_code text,
  p_invite_type text,
  p_game_type text,
  p_color text,
  p_clock text
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare target_user uuid;
begin
  if nullif(trim(coalesce(p_player_key, '')), '') is not null then
    target_user := public.resolve_public_player_key(p_player_key);
    if target_user is null then raise exception 'That player is unavailable'; end if;
  end if;
  return public.create_game_challenge(target_user, p_code, p_invite_type, p_game_type, p_color, p_clock);
end;
$$;

revoke all on function public.send_friend_request_by_key(text) from public, anon;
revoke all on function public.remove_friend_by_key(text) from public, anon;
revoke all on function public.block_user_by_key(text) from public, anon;
revoke all on function public.unblock_user_by_key(text) from public, anon;
revoke all on function public.get_or_create_conversation_by_key(text) from public, anon;
revoke all on function public.get_active_friend_game_by_key(text) from public, anon;
revoke all on function public.submit_user_report_by_key(text, text, text, text) from public, anon;
revoke all on function public.create_game_challenge_by_key(text, text, text, text, text, text) from public, anon;

grant execute on function public.send_friend_request_by_key(text) to authenticated;
grant execute on function public.remove_friend_by_key(text) to authenticated;
grant execute on function public.block_user_by_key(text) to authenticated;
grant execute on function public.unblock_user_by_key(text) to authenticated;
grant execute on function public.get_or_create_conversation_by_key(text) to authenticated;
grant execute on function public.get_active_friend_game_by_key(text) to authenticated;
grant execute on function public.submit_user_report_by_key(text, text, text, text) to authenticated;
grant execute on function public.create_game_challenge_by_key(text, text, text, text, text, text) to authenticated;

-- These pre-existing SECURITY DEFINER routines received direct anon grants in
-- production. They are authenticated entry points or internal helpers; the
-- latter remain callable by their postgres-owned RPC/trigger callers.
revoke all on function public.create_game_challenge(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.create_game_challenge(uuid, text, text, text, text, text) to authenticated;
revoke all on function public.create_social_notification(uuid, uuid, text, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.notify_game_challenge_change() from public, anon, authenticated;

-- Signup can still perform its existing username check without selecting a raw
-- profile row. Only a boolean is disclosed.
create or replace function public.username_exists(p_username text)
returns boolean
language sql
security definer
 set search_path = pg_catalog
stable
as $$
  select exists (
    select 1 from public.profiles profile
    where lower(profile.username) = lower(trim(coalesce(p_username, '')))
  );
$$;

revoke all on function public.username_exists(text) from public, anon, authenticated;
grant execute on function public.username_exists(text) to anon, authenticated;
-- Remove every table- and column-level API privilege from browser roles. The
-- owner can still read its own profile, and only existing user-editable fields
-- remain writable. The server-side leaderboard read model remains public.
revoke all privileges on table public.profiles from public, anon, authenticated;

do $column_acl$
declare
  profile_column text;
begin
  for profile_column in
    select att.attname
    from pg_attribute att
    where att.attrelid = 'public.profiles'::regclass
      and att.attnum > 0
      and not att.attisdropped
  loop
    execute format(
      'revoke all privileges (%I) on table public.profiles from public, anon, authenticated',
      profile_column
    );
  end loop;
end;
$column_acl$;

grant select on table public.profiles to authenticated;
grant update (avatar, country_flag, title, friends, last_login_at, updated_at, display_name)
  on table public.profiles to authenticated;

-- Public and anonymous reads are removed; authenticated raw access is owner
-- scoped. Unknown profile policies were rejected by the preflight above.
drop policy if exists "public profile lookup" on public.profiles;
drop policy if exists "profile owner read" on public.profiles;
create policy "profile owner read" on public.profiles
  for select to authenticated
  using (auth.uid() = id);

drop policy if exists "profile owner update" on public.profiles;
create policy "profile owner update" on public.profiles
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Friend graph rows are only available through authenticated, policy-checked
-- flows and key-based RPCs, never anonymous table access.
revoke all privileges on table public.friend_requests from public, anon;

-- RPC privilege corrections are also mirrored as forward-only steps. The
-- authenticated entry points remain available; internal/trigger helpers do not.
revoke all on function public.get_friend_directory() from public, anon;
grant execute on function public.get_friend_directory() to authenticated;

revoke all on function public.get_player_progression() from public, anon;
grant execute on function public.get_player_progression() to authenticated;

revoke all on function public.capture_competitive_xp_progression() from public, anon, authenticated;
revoke all on function public.ns_chess_apply_move(text, text) from public, anon, authenticated;

revoke all on function public.save_game_challenge_position(text, text, jsonb, text, boolean, bigint) from public, anon;
grant execute on function public.save_game_challenge_position(text, text, jsonb, text, boolean, bigint) to authenticated;
commit;
