-- Read-only metadata capture for the reviewed NsChess production P0 containment.
-- MANUAL TARGET: Supabase project jfrvoykwowzthlvzwsmi only.
--
-- This is one SELECT statement. It reads PostgreSQL catalog metadata only and
-- returns exactly one JSON result. It does not access application-table rows,
-- credentials, tokens, password hashes, or return raw function source,
-- function configuration, or unreviewed policy expressions.
-- It has no transaction control, DML, DDL, RPC invocation, or side effects.
--
-- A PASS records that the configuration still matches the reviewed
-- pre-containment baseline and that no enabled DDL event trigger requires
-- separate review. A FAIL is a stop condition; do not run containment.

with expected_functions(kind, signature) as (
  values
    ('internal', 'public.admin_upsert_store_catalog(jsonb)'),
    ('internal', 'public.assert_social_action(uuid,uuid,text)'),
    ('internal', 'public.assert_social_spectating(uuid,uuid)'),
    ('internal', 'public.challenge_payload(public.game_challenges)'),
    ('internal', 'public.consume_social_rate_limit(text,integer,integer)'),
    ('internal', 'public.create_social_notification(uuid,uuid,text,uuid,text,jsonb)'),
    ('internal', 'public.finalize_game_challenge(uuid,text,text)'),
    ('internal', 'public.settle_tournament_pairing(uuid,text,text)'),
    ('internal', 'public.award_tournament_finish(uuid)'),
    ('internal', 'public.advance_tournament(uuid)'),
    ('internal', 'public.pair_tournament_players(uuid)'),
    ('internal', 'public.tournament_create_pairing(uuid,integer,uuid,uuid)'),
    ('internal', 'public.expire_game_challenges()'),
    ('internal', 'public.expire_matchmaking_queue()'),
    ('internal', 'public.expire_tournaments()'),
    ('internal', 'public.is_social_blocked(uuid,uuid)'),
    ('internal', 'public.is_social_friend(uuid,uuid)'),
    ('internal', 'public.make_game_challenge_code()'),
    ('internal', 'public.make_tournament_code()'),
    ('internal', 'public.start_scheduled_tournaments()'),
    ('internal', 'public.notify_achievement_activity()'),
    ('internal', 'public.notify_achievement_social_notification()'),
    ('internal', 'public.notify_challenge_message()'),
    ('internal', 'public.notify_game_activity()'),
    ('internal', 'public.notify_game_challenge_change()'),
    ('internal', 'public.record_social_activity(uuid,text,text,jsonb)'),
    ('internal', 'public.security_check_challenge_message()'),
    ('internal', 'public.security_check_game_challenge()'),
    ('internal', 'public.social_action_allowed(uuid,uuid,text)'),
    ('internal', 'public.social_activity_visible(uuid,uuid)'),
    ('internal', 'public.social_match_history_allowed(uuid,uuid)'),
    ('internal', 'public.social_online_status_allowed(uuid,uuid)'),
    ('internal', 'public.social_spectating_allowed(uuid,uuid)'),
    ('internal', 'public.try_pair_matchmaking_queue(uuid)'),
    ('internal', 'public.validate_rated_game_challenge_update()'),
    ('internal', 'public.tournament_payload(public.tournaments,uuid)'),
    ('internal', 'public.tournament_expanded_payload(public.tournaments,uuid)'),
    ('client', 'public.create_game_challenge(uuid,text,text,text,text,text)'),
    ('client', 'public.get_active_friend_game(uuid)'),
    ('client', 'public.get_game_challenge(text)'),
    ('client', 'public.get_game_challenge_spectator(text)'),
    ('client', 'public.respond_game_challenge(text,text)'),
    ('client', 'public.save_game_challenge_position(text,text,jsonb,text,boolean,bigint)'),
    ('client', 'public.send_game_challenge_message(text,text)'),
    ('client', 'public.list_game_challenges()'),
    ('client', 'public.join_matchmaking_queue(text,text,text,text)'),
    ('client', 'public.join_matchmaking_queue(text,text,text,text,text)'),
    ('client', 'public.get_matchmaking_status(uuid)'),
    ('client', 'public.leave_matchmaking_queue(uuid)'),
    ('client', 'public.heartbeat_matchmaking_queue(uuid)'),
    ('client', 'public.set_social_presence(text,boolean)'),
    ('client', 'public.get_social_activity_feed(integer,timestamp with time zone)'),
    ('client', 'public.get_social_notifications(integer)'),
    ('client', 'public.mark_social_notifications_read(uuid[])'),
    ('client', 'public.list_tournaments()'),
    ('client', 'public.get_tournament(text)'),
    ('client', 'public.join_tournament(text)'),
    ('client', 'public.leave_tournament(text)'),
    ('client', 'public.invite_to_tournament(text,uuid)'),
    ('client', 'public.send_tournament_message(text,text)'),
    ('client', 'public.create_tournament(text,text,text,text,integer,integer,integer)'),
    ('client', 'public.create_tournament(text,text,text,text,integer,integer,integer,timestamp with time zone)'),
    ('client', 'public.report_tournament_result(uuid,text)'),
    ('client', 'public.tournament_host_action(text,text)'),
    ('client', 'public.resolve_matchmaking_timeout(uuid)'),
    ('client', 'public.get_public_player_profile(uuid)'),
    ('client', 'public.get_store_state()'),
    ('client', 'public.list_gift_inbox(integer)'),
    ('client', 'public.purchase_cosmetic(text,text)'),
    ('client', 'public.purchase_cosmetic_bundle(text[],numeric,text)'),
    ('client', 'public.equip_cosmetic(text)'),
    ('client', 'public.create_cosmetic_gift(text,text,text,text)'),
    ('client', 'public.claim_cosmetic_gift(uuid)'),
    ('client', 'public.decline_cosmetic_gift(uuid)')
), function_snapshot as (
  select
    expected.kind,
    expected.signature,
    routine.oid is not null as function_exists,
    coalesce(routine.prokind = 'f', false) as is_function,
    coalesce(routine.prosecdef, false) as security_definer,
    coalesce(pg_get_userbyid(routine.proowner) = 'postgres', false) as postgres_owner,
    case when routine.oid is null then false else has_function_privilege('anon', routine.oid, 'EXECUTE') end as anon_execute,
    case when routine.oid is null then false else has_function_privilege('authenticated', routine.oid, 'EXECUTE') end as authenticated_execute,
    case when routine.oid is null then false else has_function_privilege('service_role', routine.oid, 'EXECUTE') end as service_role_execute,
    case
      when expected.kind <> 'client' or routine.oid is null then true
      when expected.signature = 'public.join_matchmaking_queue(text,text,text,text)' then
        routine.prosrc ilike '%join_matchmaking_queue%'
        and exists (
          select 1
          from pg_proc delegated
          where delegated.oid = to_regprocedure('public.join_matchmaking_queue(text,text,text,text,text)')::oid
            and delegated.prosrc ilike '%auth.uid()%'
        )
      else routine.prosrc ilike '%auth.uid()%'
    end as identity_guard_present,
    case when routine.oid is null then null else pg_get_userbyid(routine.proowner) end as owner,
    case when routine.oid is null then null else language.lanname end as language,
    case when routine.oid is null then null else routine.provolatile::text end as volatility,
    case when routine.oid is null then null else routine.proparallel::text end as parallel_safety,
    case when routine.oid is null then null else routine.proleakproof end as leakproof,
    case when routine.oid is null then 0 else coalesce(cardinality(routine.proconfig), 0) end as configuration_item_count,
    case when routine.oid is null then null else routine.proacl::text end as raw_acl
  from expected_functions expected
  left join pg_proc routine on routine.oid = to_regprocedure(expected.signature)::oid
  left join pg_language language on language.oid = routine.prolang
), function_state as (
  select jsonb_build_object(
    'expected_count', count(*),
    'all_expected_functions_match', bool_and(
      function_exists
      and is_function
      and security_definer
      and postgres_owner
      and anon_execute
      and authenticated_execute
      and service_role_execute
      and identity_guard_present
    ),
    'functions', jsonb_agg(jsonb_build_object(
      'kind', kind,
      'signature', signature,
      'exists', function_exists,
      'is_function', is_function,
      'security_definer', security_definer,
      'owner', owner,
      'postgres_owner', postgres_owner,
      'language', language,
      'volatility', volatility,
      'parallel_safety', parallel_safety,
      'leakproof', leakproof,
      'configuration_item_count', configuration_item_count,
      'raw_acl', raw_acl,
      'anon_execute', anon_execute,
      'authenticated_execute', authenticated_execute,
      'service_role_execute', service_role_execute,
      'identity_guard_present', identity_guard_present
    ) order by kind, signature),
    'mismatches', coalesce(jsonb_agg(jsonb_build_object(
      'kind', kind,
      'signature', signature,
      'exists', function_exists,
      'is_function', is_function,
      'security_definer', security_definer,
      'postgres_owner', postgres_owner,
      'anon_execute', anon_execute,
      'authenticated_execute', authenticated_execute,
      'service_role_execute', service_role_execute,
      'identity_guard_present', identity_guard_present
    ) order by kind, signature) filter (
      where not (
        function_exists
        and is_function
        and security_definer
        and postgres_owner
        and anon_execute
        and authenticated_execute
        and service_role_execute
        and identity_guard_present
      )
    ), '[]'::jsonb)
  ) as value
  from function_snapshot
), profile_target as (
  select to_regclass('public.profiles') as oid
), profile_state as (
  select jsonb_build_object(
    'profiles_exists', target.oid is not null,
    'rls_enabled', coalesce(relation.relrowsecurity, false),
    'force_rls_enabled', coalesce(relation.relforcerowsecurity, false),
    'raw_table_acl', relation.relacl::text,
    'anon_privileges', jsonb_build_object(
      'select', case when target.oid is null then false else has_table_privilege('anon', target.oid, 'SELECT') end,
      'insert', case when target.oid is null then false else has_table_privilege('anon', target.oid, 'INSERT') end,
      'update', case when target.oid is null then false else has_table_privilege('anon', target.oid, 'UPDATE') end,
      'delete', case when target.oid is null then false else has_table_privilege('anon', target.oid, 'DELETE') end,
      'truncate', case when target.oid is null then false else has_table_privilege('anon', target.oid, 'TRUNCATE') end,
      'references', case when target.oid is null then false else has_table_privilege('anon', target.oid, 'REFERENCES') end,
      'trigger', case when target.oid is null then false else has_table_privilege('anon', target.oid, 'TRIGGER') end,
      'maintain', case when target.oid is null then false else has_table_privilege('anon', target.oid, 'MAINTAIN') end
    ),
    'authenticated_select', case when target.oid is null then false else has_table_privilege('authenticated', target.oid, 'SELECT') end,
    'direct_public_table_acl_present', exists (
      select 1
      from pg_class current_relation
      cross join lateral aclexplode(current_relation.relacl) acl
      where current_relation.oid = target.oid and acl.grantee = 0
    ),
    'column_acls', coalesce((
      select jsonb_agg(jsonb_build_object(
        'column', attribute.attname,
        'raw_acl', attribute.attacl::text,
        'anon_select', has_column_privilege('anon', attribute.attrelid, attribute.attname, 'SELECT'),
        'anon_insert', has_column_privilege('anon', attribute.attrelid, attribute.attname, 'INSERT'),
        'anon_update', has_column_privilege('anon', attribute.attrelid, attribute.attname, 'UPDATE'),
        'anon_references', has_column_privilege('anon', attribute.attrelid, attribute.attname, 'REFERENCES')
      ) order by attribute.attnum)
      from pg_attribute attribute
      where attribute.attrelid = target.oid
        and attribute.attnum > 0
        and not attribute.attisdropped
    ), '[]'::jsonb),
    'direct_anon_or_public_column_acl_present', exists (
      select 1
      from pg_attribute attribute
      cross join lateral aclexplode(attribute.attacl) acl
      where attribute.attrelid = target.oid
        and attribute.attnum > 0
        and not attribute.attisdropped
        and acl.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
        and acl.grantee in (0, 'anon'::regrole::oid)
    ),
    'policies', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', policy.polname,
        'command', policy.polcmd,
        'roles', coalesce((
          select jsonb_agg(
            case when role_oid = 0 then 'PUBLIC' else pg_get_userbyid(role_oid) end
            order by case when role_oid = 0 then 'PUBLIC' else pg_get_userbyid(role_oid) end
          )
          from unnest(policy.polroles) as policy_role(role_oid)
        ), '[]'::jsonb),
        'reviewed_expression_status', case
          when policy.polname = 'public profile lookup'
            and policy.polcmd = 'r'
            and policy.polroles = array[0::oid]
            and pg_get_expr(policy.polqual, policy.polrelid) = 'true'
            then 'matches reviewed public lookup condition'
          when policy.polname = 'profile owner update'
            and policy.polcmd = 'w'
            and policy.polroles = array[0::oid]
            and pg_get_expr(policy.polqual, policy.polrelid) = '(auth.uid() = id)'
            and pg_get_expr(policy.polwithcheck, policy.polrelid) = '(auth.uid() = id)'
            then 'matches reviewed owner update condition'
          else 'not exported; differs from reviewed condition or is unreviewed'
        end
      ) order by policy.polname)
      from pg_policy policy
      where policy.polrelid = target.oid
    ), '[]'::jsonb),
    'expected_precontainment_policy_shape',
      (select count(*) from pg_policy policy where policy.polrelid = target.oid) = 2
      and exists (
        select 1
        from pg_policy policy
        where policy.polrelid = target.oid
          and policy.polname = 'public profile lookup'
          and policy.polcmd = 'r'
          and policy.polroles = array[0::oid]
          and pg_get_expr(policy.polqual, policy.polrelid) = 'true'
      )
      and exists (
        select 1
        from pg_policy policy
        where policy.polrelid = target.oid
          and policy.polname = 'profile owner update'
          and policy.polcmd = 'w'
          and policy.polroles = array[0::oid]
          and pg_get_expr(policy.polqual, policy.polrelid) = '(auth.uid() = id)'
          and pg_get_expr(policy.polwithcheck, policy.polrelid) = '(auth.uid() = id)'
      )
  ) as value
  from profile_target target
  left join pg_class relation on relation.oid = target.oid
), selected_roles as (
  select role.oid, role.rolname, role.rolsuper, role.rolinherit, role.rolcreaterole,
         role.rolcreatedb, role.rolcanlogin, role.rolreplication, role.rolbypassrls
  from pg_roles role
  where role.rolname in ('anon', 'authenticated', 'service_role', 'postgres')
), role_state as (
  select jsonb_build_object(
    'expected_role_count', 4,
    'roles_found', count(*),
    'all_expected_roles_present', count(*) = 4,
    'roles', coalesce(jsonb_agg(jsonb_build_object(
      'name', rolname,
      'superuser', rolsuper,
      'inherit', rolinherit,
      'create_role', rolcreaterole,
      'create_database', rolcreatedb,
      'can_login', rolcanlogin,
      'replication', rolreplication,
      'bypass_rls', rolbypassrls
    ) order by rolname), '[]'::jsonb),
    'relationships', coalesce((
      select jsonb_agg(jsonb_build_object(
        'member', member_role.rolname,
        'member_of', parent_role.rolname,
        'admin_option', membership.admin_option,
        'inherit_option', membership.inherit_option,
        'set_option', membership.set_option
      ) order by member_role.rolname, parent_role.rolname)
      from pg_auth_members membership
      join pg_roles parent_role on parent_role.oid = membership.roleid
      join pg_roles member_role on member_role.oid = membership.member
      where membership.roleid in (select oid from selected_roles)
         or membership.member in (select oid from selected_roles)
    ), '[]'::jsonb)
  ) as value
  from selected_roles
), default_acl_state as (
  select jsonb_build_object(
    'public_schema_or_reviewed_role_default_acls', coalesce((
      select jsonb_agg(jsonb_build_object(
        'owner', pg_get_userbyid(default_acl.defaclrole),
        'schema', coalesce(namespace.nspname, 'global'),
        'object_type', default_acl.defaclobjtype,
        'raw_acl', default_acl.defaclacl::text
      ) order by pg_get_userbyid(default_acl.defaclrole), coalesce(namespace.nspname, 'global'), default_acl.defaclobjtype)
      from pg_default_acl default_acl
      left join pg_namespace namespace on namespace.oid = default_acl.defaclnamespace
      where namespace.nspname = 'public'
         or default_acl.defaclrole in (select oid from selected_roles)
    ), '[]'::jsonb)
  ) as value
), event_trigger_state as (
  select jsonb_build_object(
    'enabled_ddl_trigger_count', count(*) filter (where event_trigger.evtenabled <> 'D'),
    'unreviewed_enabled_ddl_triggers_present', count(*) filter (where event_trigger.evtenabled <> 'D') > 0,
    'triggers', coalesce(jsonb_agg(jsonb_build_object(
      'name', event_trigger.evtname,
      'event', event_trigger.evtevent,
      'enabled_state', event_trigger.evtenabled,
      'owner', pg_get_userbyid(event_trigger.evtowner),
      'handler_identity', case
        when handler.oid is null then null
        else format('%I.%I(%s)', handler_namespace.nspname, handler.proname, pg_get_function_identity_arguments(handler.oid))
      end
    ) order by event_trigger.evtname) filter (where event_trigger.oid is not null), '[]'::jsonb)
  ) as value
  from pg_event_trigger event_trigger
  left join pg_proc handler on handler.oid = event_trigger.evtfoid
  left join pg_namespace handler_namespace on handler_namespace.oid = handler.pronamespace
  where event_trigger.evtevent in ('ddl_command_start', 'ddl_command_end', 'sql_drop', 'table_rewrite')
), reward_state as (
  select jsonb_build_object(
    'function_exists', reward.oid is not null,
    'anon_execute', case when reward.oid is null then false else has_function_privilege('anon', reward.oid, 'EXECUTE') end,
    'authenticated_execute', case when reward.oid is null then false else has_function_privilege('authenticated', reward.oid, 'EXECUTE') end,
    'service_role_execute', case when reward.oid is null then false else has_function_privilege('service_role', reward.oid, 'EXECUTE') end,
    'owner', case when reward.oid is null then null else pg_get_userbyid(reward.proowner) end,
    'security_definer', coalesce(reward.prosecdef, false),
    'raw_acl', reward.proacl::text
  ) as value
  from pg_proc reward
  right join (select to_regprocedure('public.credit_store_reward(bigint,text,text)') as oid) expected_reward
    on reward.oid = expected_reward.oid
), summary as (
  select jsonb_build_object(
    'manual_target_confirmation_required', 'Supabase dashboard project ref must be exactly jfrvoykwowzthlvzwsmi',
    'execution_mode', 'single SELECT catalog metadata capture',
    'database', current_database(),
    'role', current_user,
    'postgresql_version', current_setting('server_version'),
    'containment_apply_sha256', '7492094B63377D8F7AE75289468BBE5AF28F80B5B102E5828D1B443915BA7AE7',
    'profile_state', profile_state.value,
    'function_state', function_state.value,
    'role_state', role_state.value,
    'default_acl_state', default_acl_state.value,
    'event_trigger_state', event_trigger_state.value,
    'reward_state', reward_state.value
  ) as value
  from profile_state, function_state, role_state, default_acl_state, event_trigger_state, reward_state
)
select jsonb_build_object(
  'overall_status', case
    when summary.value ->> 'role' = 'postgres'
      and split_part(summary.value ->> 'postgresql_version', '.', 1)::integer = 17
      and (summary.value #>> '{profile_state,profiles_exists}')::boolean
      and (summary.value #>> '{profile_state,rls_enabled}')::boolean
      and not (summary.value #>> '{profile_state,force_rls_enabled}')::boolean
      and (summary.value #>> '{profile_state,expected_precontainment_policy_shape}')::boolean
      and not (summary.value #>> '{profile_state,direct_public_table_acl_present}')::boolean
      and not (summary.value #>> '{profile_state,direct_anon_or_public_column_acl_present}')::boolean
      and (summary.value #>> '{profile_state,anon_privileges,select}')::boolean
      and (summary.value #>> '{profile_state,anon_privileges,insert}')::boolean
      and (summary.value #>> '{profile_state,anon_privileges,update}')::boolean
      and (summary.value #>> '{profile_state,anon_privileges,delete}')::boolean
      and (summary.value #>> '{profile_state,anon_privileges,truncate}')::boolean
      and (summary.value #>> '{profile_state,anon_privileges,references}')::boolean
      and (summary.value #>> '{profile_state,anon_privileges,trigger}')::boolean
      and (summary.value #>> '{profile_state,anon_privileges,maintain}')::boolean
      and (summary.value #>> '{profile_state,authenticated_select}')::boolean
      and (summary.value #>> '{function_state,all_expected_functions_match}')::boolean
      and (summary.value #>> '{role_state,all_expected_roles_present}')::boolean
      and not (summary.value #>> '{event_trigger_state,unreviewed_enabled_ddl_triggers_present}')::boolean
      and (summary.value #>> '{reward_state,function_exists}')::boolean
      and not (summary.value #>> '{reward_state,anon_execute}')::boolean
      and not (summary.value #>> '{reward_state,authenticated_execute}')::boolean
      and (summary.value #>> '{reward_state,service_role_execute}')::boolean
    then 'PASS'
    else 'FAIL'
  end,
  'result', summary.value
) as production_p0_metadata_recovery_preflight
from summary;
