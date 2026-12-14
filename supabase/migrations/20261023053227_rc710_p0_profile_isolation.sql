-- RC7.10 P0 profile containment.
-- Removes anonymous/raw cross-account profile reads while preserving the
-- existing authenticated, privacy-filtered get_public_player_profile(uuid)
-- endpoint used by the currently deployed client.
-- This transaction does not modify profile rows or remove public leaderboard
-- data. It is intentionally independent of the broader RC7.7 social replay,
-- whose unrelated progression prerequisites are absent in production.

begin;

do $preflight$
declare
  missing_columns text;
begin
  if to_regclass('public.profiles') is null
     or to_regrole('anon') is null
     or to_regrole('authenticated') is null
     or to_regprocedure('public.get_public_player_profile(uuid)') is null then
    raise exception 'RC7.10 profile preflight failed: required profile relation, client roles, or legacy sanitized profile RPC is missing';
  end if;

  if not exists (
    select 1 from pg_proc p
    where p.oid = 'public.get_public_player_profile(uuid)'::regprocedure
      and p.prosecdef
      and p.proowner = 'postgres'::regrole
      and p.prosrc ilike '%auth.uid()%'
  ) then
    raise exception 'RC7.10 profile preflight failed: legacy profile RPC is not the reviewed owner-run, identity-aware implementation';
  end if;

  select string_agg(required.column_name, ', ' order by required.column_name)
    into missing_columns
  from (values
    ('id'), ('public_id'), ('username'), ('display_name'), ('avatar'),
    ('country_flag'), ('rating'), ('rapid_rating'), ('blitz_rating'),
    ('bullet_rating'), ('title'), ('is_bot'), ('coins'), ('xp'),
    ('wins'), ('losses'), ('draws'), ('friends'), ('created_at'),
    ('last_login_at'), ('updated_at'), ('favorite_opening')
  ) as required(column_name)
  where not exists (
    select 1 from pg_attribute a
    where a.attrelid = 'public.profiles'::regclass
      and a.attname = required.column_name
      and a.attnum > 0 and not a.attisdropped
  );

  if missing_columns is not null then
    raise exception 'RC7.10 profile preflight failed: expected profile columns are missing: %', missing_columns;
  end if;

  if exists (
    select 1 from pg_policy
    where polrelid = 'public.profiles'::regclass
      and polname not in ('public profile lookup', 'profile owner read', 'profile owner update')
  ) then
    raise exception 'RC7.10 profile preflight failed: profiles has an unreviewed RLS policy';
  end if;

  if not exists (
    select 1 from pg_policy p
    where p.polrelid = 'public.profiles'::regclass
      and p.polname = 'public profile lookup'
      and p.polcmd = 'r'
      and pg_get_expr(p.polqual, p.polrelid) = 'true'
  ) and not exists (
    select 1 from pg_policy p
    where p.polrelid = 'public.profiles'::regclass
      and p.polname = 'profile owner read'
      and p.polcmd = 'r'
      and p.polroles = array['authenticated'::regrole::oid]
      and pg_get_expr(p.polqual, p.polrelid) = '(auth.uid() = id)'
  ) then
    raise exception 'RC7.10 profile preflight failed: expected public exposure or already-hardened owner policy not found';
  end if;

  if has_schema_privilege('anon', 'public', 'CREATE')
     or has_schema_privilege('authenticated', 'public', 'CREATE') then
    raise exception 'RC7.10 profile preflight failed: a client role can create objects in public';
  end if;
end;
$preflight$;

alter table public.profiles enable row level security;

-- Clear table and column ACLs first; regrant only owner-scoped account access.
revoke all privileges on table public.profiles from public, anon, authenticated;
do $column_acl$
declare
  profile_column text;
begin
  for profile_column in
    select a.attname
    from pg_attribute a
    where a.attrelid = 'public.profiles'::regclass
      and a.attnum > 0 and not a.attisdropped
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

-- This legacy function returns a privacy-filtered JSON object for signed-in
-- clients. Keep authenticated access for rolling compatibility; remove anon.
revoke all on function public.get_public_player_profile(uuid) from public, anon;
grant execute on function public.get_public_player_profile(uuid) to authenticated;

do $postflight$
declare
  profile_column text;
begin
  if has_table_privilege('anon', 'public.profiles', 'SELECT')
     or has_table_privilege('anon', 'public.profiles', 'INSERT')
     or has_table_privilege('anon', 'public.profiles', 'UPDATE')
     or has_table_privilege('anon', 'public.profiles', 'DELETE') then
    raise exception 'RC7.10 profile postflight failed: anon table privileges remain';
  end if;

  -- Table-level revokes do not clear pre-existing column ACLs, so verify
  -- effective per-column permissions for both browser roles as well.
  for profile_column in
    select a.attname
    from pg_attribute a
    where a.attrelid = 'public.profiles'::regclass
      and a.attnum > 0 and not a.attisdropped
  loop
    if has_column_privilege('anon', 'public.profiles', profile_column, 'SELECT')
       or has_column_privilege('anon', 'public.profiles', profile_column, 'INSERT')
       or has_column_privilege('anon', 'public.profiles', profile_column, 'UPDATE') then
      raise exception 'RC7.10 profile postflight failed: anon column privilege remains on %', profile_column;
    end if;

    if has_column_privilege('authenticated', 'public.profiles', profile_column, 'INSERT') then
      raise exception 'RC7.10 profile postflight failed: authenticated INSERT column privilege remains on %', profile_column;
    end if;

    if profile_column = any (array[
      'avatar', 'country_flag', 'title', 'friends',
      'last_login_at', 'updated_at', 'display_name'
    ]) then
      if not has_column_privilege('authenticated', 'public.profiles', profile_column, 'UPDATE') then
        raise exception 'RC7.10 profile postflight failed: expected authenticated UPDATE grant is missing on %', profile_column;
      end if;
    elsif has_column_privilege('authenticated', 'public.profiles', profile_column, 'UPDATE') then
      raise exception 'RC7.10 profile postflight failed: unexpected authenticated UPDATE grant remains on %', profile_column;
    end if;
  end loop;

  if not has_table_privilege('authenticated', 'public.profiles', 'SELECT')
     or not has_column_privilege('authenticated', 'public.profiles', 'avatar', 'UPDATE')
     or not has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE') then
    raise exception 'RC7.10 profile postflight failed: authenticated owner profile access was not preserved';
  end if;

  if has_table_privilege('authenticated', 'public.profiles', 'INSERT')
     or has_table_privilege('authenticated', 'public.profiles', 'UPDATE')
     or has_table_privilege('authenticated', 'public.profiles', 'DELETE')
     or has_column_privilege('authenticated', 'public.profiles', 'coins', 'UPDATE')
     or has_column_privilege('authenticated', 'public.profiles', 'xp', 'UPDATE') then
    raise exception 'RC7.10 profile postflight failed: authenticated write privileges exceed the owner profile contract';
  end if;

  if exists (
    select 1 from pg_policy
    where polrelid = 'public.profiles'::regclass and polname = 'public profile lookup'
  ) then
    raise exception 'RC7.10 profile postflight failed: public profile lookup policy remains';
  end if;

  if not has_function_privilege('authenticated', 'public.get_public_player_profile(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public.get_public_player_profile(uuid)', 'EXECUTE') then
    raise exception 'RC7.10 profile postflight failed: legacy profile RPC grants are incompatible';
  end if;
end;
$postflight$;

commit;
