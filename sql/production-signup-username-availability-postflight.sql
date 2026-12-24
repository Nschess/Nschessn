-- READ-ONLY POSTFLIGHT — production project jfrvoykwowzthlvzwsmi only.
-- Run only after the separately authorized username_exists migration reports
-- COMMIT. This single catalog SELECT returns no profile rows, credentials,
-- tokens, or function source.

with roles as (
  select count(*) filter (where rolname in ('anon', 'authenticated', 'service_role')) = 3 as expected_roles_present
  from pg_roles
), routine as (
  select
    p.oid,
    p.prokind,
    p.prosecdef,
    p.proowner,
    p.proconfig,
    p.provolatile,
    p.prorettype,
    has_function_privilege('anon', p.oid, 'EXECUTE') as anon_effective_execute,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_effective_execute,
    exists (
      select 1
      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
      where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
    ) as direct_public_execute_acl,
    case when p.oid is null then null else md5(pg_get_functiondef(p.oid)) end as function_definition_md5,
    case when p.oid is null then null else md5(coalesce(array_to_string(p.proconfig, chr(31)), '')) end as function_configuration_md5
  from pg_proc p
  where p.oid = to_regprocedure('public.username_exists(text)')::oid
), summary as (
  select jsonb_build_object(
    'function_exists', coalesce((select oid is not null from routine), false),
    'is_function', coalesce((select prokind = 'f' from routine), false),
    'security_definer', coalesce((select prosecdef from routine), false),
    'postgres_owner', coalesce((select proowner = 'postgres'::regrole::oid from routine), false),
    'stable', coalesce((select provolatile = 's' from routine), false),
    'boolean_return', coalesce((select prorettype = 'boolean'::regtype::oid from routine), false),
    'search_path_is_pg_catalog', coalesce((select proconfig @> array['search_path=pg_catalog'] from routine), false),
    'anon_effective_execute', coalesce((select anon_effective_execute from routine), false),
    'authenticated_effective_execute', coalesce((select authenticated_effective_execute from routine), false),
    'direct_public_execute_acl', coalesce((select direct_public_execute_acl from routine), true),
    'function_definition_md5', (select function_definition_md5 from routine),
    'function_configuration_md5', (select function_configuration_md5 from routine)
  ) as value
)
select jsonb_build_object(
  'overall_status', case
    when (select expected_roles_present from roles)
      and (summary.value ->> 'function_exists')::boolean
      and (summary.value ->> 'is_function')::boolean
      and (summary.value ->> 'security_definer')::boolean
      and (summary.value ->> 'postgres_owner')::boolean
      and (summary.value ->> 'stable')::boolean
      and (summary.value ->> 'boolean_return')::boolean
      and (summary.value ->> 'search_path_is_pg_catalog')::boolean
      and (summary.value ->> 'anon_effective_execute')::boolean
      and (summary.value ->> 'authenticated_effective_execute')::boolean
      and not (summary.value ->> 'direct_public_execute_acl')::boolean
    then 'PASS — bounded username_exists is ready for registration acceptance'
    else 'FAIL — do not enable username-availability'
  end,
  'execution_mode', 'single read-only catalog SELECT',
  'roles_present', (select expected_roles_present from roles),
  'result', summary.value
) as production_signup_username_availability_postflight
from summary;
