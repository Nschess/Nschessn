-- MANUAL, PRODUCTION-ONLY CORRECTION — DO NOT EXECUTE WITHOUT SEPARATE OWNER AUTHORIZATION.
-- Target: Supabase project jfrvoykwowzthlvzwsmi only.
--
-- Scope is intentionally limited to EXECUTE ACLs for exactly these functions:
--   public.send_friend_request(uuid)
--   public.remove_friend(uuid)
--   public.block_user(uuid)
--   public.unblock_user(uuid)
--   public.get_or_create_conversation(uuid)
--
-- No application rows, tables, policies, triggers, function definitions,
-- ownership, search paths, schema objects, default ACLs, or migration ledger
-- entries are changed. The transaction stops before every REVOKE/GRANT unless
-- the reviewed production state is still present. On any error, stop; do not
-- issue follow-up changes or an automatic rollback.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $preflight$
declare
  expected_signatures text[] := array[
    'public.send_friend_request(uuid)',
    'public.remove_friend(uuid)',
    'public.block_user(uuid)',
    'public.unblock_user(uuid)',
    'public.get_or_create_conversation(uuid)'
  ];
  fingerprint text;
  expected_count integer;
  valid_count integer;
begin
  if current_setting('server_version_num')::integer / 10000 <> 17 then
    raise exception 'Social connection ACL correction stopped: expected PostgreSQL 17';
  end if;

  if (select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) <> 3 then
    raise exception 'Social connection ACL correction stopped: expected Supabase roles are missing';
  end if;

  with expected(signature) as (
    select unnest(expected_signatures)
  ), resolved as (
    select
      expected.signature,
      routine.oid,
      routine.prokind,
      routine.prosecdef,
      routine.proowner,
      routine.proconfig,
      routine.prosrc,
      case when routine.oid is null then false else has_function_privilege('anon', routine.oid, 'EXECUTE') end as anon_execute,
      case when routine.oid is null then false else has_function_privilege('authenticated', routine.oid, 'EXECUTE') end as authenticated_execute,
      case when routine.oid is null then false else has_function_privilege('service_role', routine.oid, 'EXECUTE') end as service_role_execute
    from expected
    left join pg_proc routine on routine.oid = to_regprocedure(expected.signature)::oid
  )
  select
    count(*),
    count(*) filter (
      where oid is not null
        and prokind = 'f'
        and prosecdef
        and proowner = 'postgres'::regrole::oid
        and exists (
          select 1 from unnest(coalesce(proconfig, array[]::text[])) setting
          where setting like 'search_path=%'
        )
        and coalesce(prosrc ilike '%auth.uid()%', false)
        -- The owner-authorized review found each of these still inherits an
        -- anonymous EXECUTE path. Require that exact starting state so this
        -- script cannot silently apply to an unknown configuration.
        and anon_execute
        and authenticated_execute
        and service_role_execute
    )
  into expected_count, valid_count
  from resolved;

  if expected_count <> 5 or valid_count <> 5 then
    raise exception 'Social connection ACL correction stopped: function identity, owner, SECURITY DEFINER, search path, auth guard, or reviewed ACL snapshot changed';
  end if;

  with expected(signature) as (
    select unnest(expected_signatures)
  )
  select string_agg(
    format(
      '%s|%s|%s|%s|%s|%s',
      expected.signature,
      routine.oid,
      routine.proowner,
      routine.prosecdef,
      md5(pg_get_functiondef(routine.oid)),
      md5(coalesce(array_to_string(routine.proconfig, chr(31)), ''))
    ),
    chr(10) order by expected.signature
  )
  into fingerprint
  from expected
  join pg_proc routine on routine.oid = to_regprocedure(expected.signature)::oid;

  if fingerprint is null then
    raise exception 'Social connection ACL correction stopped: unable to fingerprint reviewed function metadata';
  end if;

  -- Transaction-local only; no object or persistent setting is created.
  perform set_config('nschess_acl.connections_preflight_fingerprint', fingerprint, true);
end;
$preflight$;

revoke execute on function public.send_friend_request(uuid) from public, anon;
revoke execute on function public.remove_friend(uuid) from public, anon;
revoke execute on function public.block_user(uuid) from public, anon;
revoke execute on function public.unblock_user(uuid) from public, anon;
revoke execute on function public.get_or_create_conversation(uuid) from public, anon;

grant execute on function public.send_friend_request(uuid) to authenticated, service_role;
grant execute on function public.remove_friend(uuid) to authenticated, service_role;
grant execute on function public.block_user(uuid) to authenticated, service_role;
grant execute on function public.unblock_user(uuid) to authenticated, service_role;
grant execute on function public.get_or_create_conversation(uuid) to authenticated, service_role;

do $postflight$
declare
  expected_signatures text[] := array[
    'public.send_friend_request(uuid)',
    'public.remove_friend(uuid)',
    'public.block_user(uuid)',
    'public.unblock_user(uuid)',
    'public.get_or_create_conversation(uuid)'
  ];
  preflight_fingerprint text := current_setting('nschess_acl.connections_preflight_fingerprint', true);
  postflight_fingerprint text;
  expected_count integer;
  valid_count integer;
begin
  if preflight_fingerprint is null then
    raise exception 'Social connection ACL correction stopped: preflight fingerprint is unavailable';
  end if;

  with expected(signature) as (
    select unnest(expected_signatures)
  ), resolved as (
    select
      expected.signature,
      routine.oid,
      routine.prokind,
      routine.prosecdef,
      routine.proowner,
      routine.proconfig,
      routine.prosrc,
      case when routine.oid is null then false else has_function_privilege('anon', routine.oid, 'EXECUTE') end as anon_execute,
      case when routine.oid is null then false else has_function_privilege('authenticated', routine.oid, 'EXECUTE') end as authenticated_execute,
      case when routine.oid is null then false else has_function_privilege('service_role', routine.oid, 'EXECUTE') end as service_role_execute,
      exists (
        select 1
        from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
        where acl.privilege_type = 'EXECUTE'
          and acl.grantee in (0, 'anon'::regrole::oid)
      ) as direct_public_or_anon_execute_acl,
      exists (
        select 1
        from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
        where acl.privilege_type = 'EXECUTE'
          and acl.grantee = 'authenticated'::regrole::oid
      ) as direct_authenticated_execute_acl,
      exists (
        select 1
        from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
        where acl.privilege_type = 'EXECUTE'
          and acl.grantee = 'service_role'::regrole::oid
      ) as direct_service_role_execute_acl
    from expected
    left join pg_proc routine on routine.oid = to_regprocedure(expected.signature)::oid
  )
  select
    count(*),
    count(*) filter (
      where oid is not null
        and prokind = 'f'
        and prosecdef
        and proowner = 'postgres'::regrole::oid
        and exists (
          select 1 from unnest(coalesce(proconfig, array[]::text[])) setting
          where setting like 'search_path=%'
        )
        and coalesce(prosrc ilike '%auth.uid()%', false)
        and not anon_execute
        and authenticated_execute
        and service_role_execute
        and not direct_public_or_anon_execute_acl
        and direct_authenticated_execute_acl
        and direct_service_role_execute_acl
    )
  into expected_count, valid_count
  from resolved;

  if expected_count <> 5 or valid_count <> 5 then
    raise exception 'Social connection ACL correction stopped: effective or direct EXECUTE ACL postflight failed';
  end if;

  with expected(signature) as (
    select unnest(expected_signatures)
  )
  select string_agg(
    format(
      '%s|%s|%s|%s|%s|%s',
      expected.signature,
      routine.oid,
      routine.proowner,
      routine.prosecdef,
      md5(pg_get_functiondef(routine.oid)),
      md5(coalesce(array_to_string(routine.proconfig, chr(31)), ''))
    ),
    chr(10) order by expected.signature
  )
  into postflight_fingerprint
  from expected
  join pg_proc routine on routine.oid = to_regprocedure(expected.signature)::oid;

  if postflight_fingerprint is distinct from preflight_fingerprint then
    raise exception 'Social connection ACL correction stopped: function definition, owner, SECURITY DEFINER state, or search-path metadata changed';
  end if;
end;
$postflight$;

commit;

-- COMMIT intentionally has no success result. Run the separate, read-only
-- production-social-legacy-connections-acl-postflight.sql and require PASS
-- before enabling social-legacy-connections.
