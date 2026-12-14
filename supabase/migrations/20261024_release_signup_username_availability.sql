-- Release-essential signup compatibility repair.
-- Apply only after the project-specific P0 profile containment has passed its
-- postflight checks. This is intentionally independent of the wider social,
-- Daily Puzzle, lesson, and progression migration chains.
--
-- It adds a bounded boolean availability check without reopening raw profile
-- access. It does not return, modify, or delete profile records.

begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

do $preflight$
declare
  required_column text;
begin
  if current_user <> 'postgres' then
    raise exception 'Signup compatibility migration stopped: run as the reviewed postgres database role';
  end if;
  if current_setting('server_version_num')::integer / 10000 <> 17 then
    raise exception 'Signup compatibility migration stopped: expected PostgreSQL 17';
  end if;
  if to_regclass('public.profiles') is null then
    raise exception 'Signup compatibility migration stopped: public.profiles is missing';
  end if;
  foreach required_column in array array['id', 'username'] loop
    if not exists (
      select 1
      from pg_attribute attribute
      where attribute.attrelid = 'public.profiles'::regclass
        and attribute.attname = required_column
        and attribute.attnum > 0
        and not attribute.attisdropped
    ) then
      raise exception 'Signup compatibility migration stopped: public.profiles.% is missing', required_column;
    end if;
  end loop;
  if not coalesce((select relation.relrowsecurity from pg_class relation where relation.oid = 'public.profiles'::regclass), false)
     or exists (
       select 1 from pg_policy policy
       where policy.polrelid = 'public.profiles'::regclass
         and policy.polname = 'public profile lookup'
     )
     or not exists (
       select 1 from pg_policy policy
       where policy.polrelid = 'public.profiles'::regclass
         and policy.polname = 'profile owner read'
         and policy.polcmd = 'r'
         and pg_get_expr(policy.polqual, policy.polrelid) = '(auth.uid() = id)'
     ) then
    raise exception 'Signup compatibility migration stopped: P0 profile containment is not in the reviewed owner-only state';
  end if;
  if has_table_privilege('anon', 'public.profiles', 'SELECT')
     or has_table_privilege('anon', 'public.profiles', 'INSERT')
     or has_table_privilege('anon', 'public.profiles', 'UPDATE')
     or has_table_privilege('anon', 'public.profiles', 'DELETE') then
    raise exception 'Signup compatibility migration stopped: anonymous profile table access remains';
  end if;
  if to_regprocedure('public.username_exists(text)') is not null then
    raise exception 'Signup compatibility migration stopped: username_exists(text) already exists; review the deployed definition and ACL instead of replacing it';
  end if;
end;
$preflight$;

create function public.username_exists(p_username text)
returns boolean
language sql
security definer
set search_path = pg_catalog
stable
as $$
  select exists (
    select 1
    from public.profiles profile
    where lower(profile.username) = lower(trim(coalesce(p_username, '')))
  );
$$;

revoke all on function public.username_exists(text) from public, anon, authenticated;
grant execute on function public.username_exists(text) to anon, authenticated;

do $postflight$
begin
  if to_regprocedure('public.username_exists(text)') is null
     or not has_function_privilege('anon', 'public.username_exists(text)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.username_exists(text)', 'EXECUTE')
     or exists (
       select 1
       from pg_proc routine
       cross join lateral aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) as acl
       where routine.oid = 'public.username_exists(text)'::regprocedure
         and acl.grantee = 0
         and acl.privilege_type = 'EXECUTE'
     ) then
    raise exception 'Signup compatibility migration postflight failed: username_exists ACL is not anonymous/authenticated-only';
  end if;
end;
$postflight$;

commit;
