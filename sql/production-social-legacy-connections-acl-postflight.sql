-- READ-ONLY POSTFLIGHT — Supabase production project jfrvoykwowzthlvzwsmi only.
--
-- One catalog SELECT. It does not invoke application RPCs or return user data,
-- credentials, tokens, raw function definitions, or raw function settings.
-- It checks effective privileges (including inherited PUBLIC privileges) and
-- direct ACL entries for exactly the five reviewed legacy connection RPCs.

with expected(signature) as (
  values
    ('public.send_friend_request(uuid)'),
    ('public.remove_friend(uuid)'),
    ('public.block_user(uuid)'),
    ('public.unblock_user(uuid)'),
    ('public.get_or_create_conversation(uuid)')
), roles as (
  select
    count(*) filter (where rolname in ('anon', 'authenticated', 'service_role')) = 3 as expected_roles_present
  from pg_roles
), checks as (
  select
    expected.signature,
    routine.oid is not null as function_exists,
    coalesce(routine.prokind = 'f', false) as is_function,
    coalesce(routine.prosecdef, false) as security_definer,
    coalesce(routine.proowner = 'postgres'::regrole::oid, false) as postgres_owner,
    exists (
      select 1 from unnest(coalesce(routine.proconfig, array[]::text[])) setting
      where setting like 'search_path=%'
    ) as search_path_is_pinned,
    coalesce(routine.prosrc ilike '%auth.uid()%', false) as auth_identity_guard_present,
    case when routine.oid is null then false else has_function_privilege('anon', routine.oid, 'EXECUTE') end as anon_effective_execute,
    case when routine.oid is null then false else has_function_privilege('authenticated', routine.oid, 'EXECUTE') end as authenticated_effective_execute,
    case when routine.oid is null then false else has_function_privilege('service_role', routine.oid, 'EXECUTE') end as service_role_effective_execute,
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
    ) as direct_service_role_execute_acl,
    case when routine.oid is null then null else md5(pg_get_functiondef(routine.oid)) end as function_definition_md5,
    case when routine.oid is null then null else md5(coalesce(array_to_string(routine.proconfig, chr(31)), '')) end as function_configuration_md5
  from expected
  left join pg_proc routine on routine.oid = to_regprocedure(expected.signature)::oid
), summary as (
  select jsonb_build_object(
    'expected_count', count(*),
    'pass_count', count(*) filter (
      where function_exists
        and is_function
        and security_definer
        and postgres_owner
        and search_path_is_pinned
        and auth_identity_guard_present
        and not anon_effective_execute
        and authenticated_effective_execute
        and service_role_effective_execute
        and not direct_public_or_anon_execute_acl
        and direct_authenticated_execute_acl
        and direct_service_role_execute_acl
    ),
    'mismatches', coalesce(jsonb_agg(jsonb_build_object(
      'signature', signature,
      'function_exists', function_exists,
      'is_function', is_function,
      'security_definer', security_definer,
      'postgres_owner', postgres_owner,
      'search_path_is_pinned', search_path_is_pinned,
      'auth_identity_guard_present', auth_identity_guard_present,
      'anon_effective_execute', anon_effective_execute,
      'authenticated_effective_execute', authenticated_effective_execute,
      'service_role_effective_execute', service_role_effective_execute,
      'direct_public_or_anon_execute_acl', direct_public_or_anon_execute_acl,
      'direct_authenticated_execute_acl', direct_authenticated_execute_acl,
      'direct_service_role_execute_acl', direct_service_role_execute_acl,
      'function_definition_md5', function_definition_md5,
      'function_configuration_md5', function_configuration_md5
    ) order by signature) filter (
      where not (
        function_exists
        and is_function
        and security_definer
        and postgres_owner
        and search_path_is_pinned
        and auth_identity_guard_present
        and not anon_effective_execute
        and authenticated_effective_execute
        and service_role_effective_execute
        and not direct_public_or_anon_execute_acl
        and direct_authenticated_execute_acl
        and direct_service_role_execute_acl
      )
    ), '[]'::jsonb)
  ) as value
  from checks
)
select jsonb_build_object(
  'overall_status', case
    when (select expected_roles_present from roles)
      and (summary.value ->> 'expected_count')::integer = 5
      and (summary.value ->> 'pass_count')::integer = 5
      and jsonb_array_length(summary.value -> 'mismatches') = 0
    then 'PASS — five reviewed legacy connection RPCs are authenticated/service-role-only'
    else 'FAIL — do not enable social-legacy-connections'
  end,
  'execution_mode', 'single read-only catalog SELECT',
  'roles_present', (select expected_roles_present from roles),
  'result', summary.value
) as production_social_legacy_connections_acl_postflight
from summary;
