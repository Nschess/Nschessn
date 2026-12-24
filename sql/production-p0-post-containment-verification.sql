-- Read-only verification for completed NsChess production P0 containment.
-- MANUAL TARGET: Supabase project jfrvoykwowzthlvzwsmi only.
--
-- One SELECT statement; catalog metadata only. It does not read application
-- rows, credentials, tokens, password hashes, function source, or proconfig.
-- It has no transaction control, DML, DDL, RPC invocation, or side effects.
-- A FAIL is a stop condition: retain containment and investigate forward only.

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
), function_checks as (
  select
    expected.kind,
    expected.signature,
    routine.oid is not null as function_exists,
    coalesce(routine.prokind = 'f', false) as is_function,
    coalesce(routine.prosecdef, false) as security_definer,
    coalesce(routine.proowner = 'postgres'::regrole::oid, false) as postgres_owner,
    case when routine.oid is null then false else has_function_privilege('anon', routine.oid, 'EXECUTE') end as anon_execute,
    case when routine.oid is null then false else has_function_privilege('authenticated', routine.oid, 'EXECUTE') end as authenticated_execute,
    case when routine.oid is null then false else has_function_privilege('service_role', routine.oid, 'EXECUTE') end as service_role_execute,
    exists (
      select 1
      from aclexplode(routine.proacl) acl
      where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
    ) as direct_public_execute_acl
  from expected_functions expected
  left join pg_proc routine on routine.oid = to_regprocedure(expected.signature)::oid
), function_state as (
  select jsonb_build_object(
    'internal_expected_count', count(*) filter (where kind = 'internal'),
    'internal_pass_count', count(*) filter (
      where kind = 'internal'
        and function_exists
        and is_function
        and security_definer
        and postgres_owner
        and not anon_execute
        and not authenticated_execute
        and service_role_execute
        and not direct_public_execute_acl
    ),
    'client_expected_count', count(*) filter (where kind = 'client'),
    'client_pass_count', count(*) filter (
      where kind = 'client'
        and function_exists
        and is_function
        and security_definer
        and postgres_owner
        and not anon_execute
        and authenticated_execute
        and service_role_execute
        and not direct_public_execute_acl
    ),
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
      'direct_public_execute_acl', direct_public_execute_acl
    ) order by kind, signature) filter (
      where (kind = 'internal' and not (
        function_exists
        and is_function
        and security_definer
        and postgres_owner
        and not anon_execute
        and not authenticated_execute
        and service_role_execute
        and not direct_public_execute_acl
      )) or (kind = 'client' and not (
        function_exists
        and is_function
        and security_definer
        and postgres_owner
        and not anon_execute
        and authenticated_execute
        and service_role_execute
        and not direct_public_execute_acl
      ))
    ), '[]'::jsonb)
  ) as value
  from function_checks
), profile_target as (
  select to_regclass('public.profiles') as oid
), profile_state as (
  select jsonb_build_object(
    'profiles_exists', target.oid is not null,
    'rls_enabled', coalesce(relation.relrowsecurity, false),
    'force_rls_enabled', coalesce(relation.relforcerowsecurity, false),
    'anon_table_access_denied', target.oid is not null
      and not has_table_privilege('anon', target.oid, 'SELECT')
      and not has_table_privilege('anon', target.oid, 'INSERT')
      and not has_table_privilege('anon', target.oid, 'UPDATE')
      and not has_table_privilege('anon', target.oid, 'DELETE')
      and not has_table_privilege('anon', target.oid, 'TRUNCATE')
      and not has_table_privilege('anon', target.oid, 'REFERENCES')
      and not has_table_privilege('anon', target.oid, 'TRIGGER')
      and not has_table_privilege('anon', target.oid, 'MAINTAIN'),
    'authenticated_select_retained', target.oid is not null
      and has_table_privilege('authenticated', target.oid, 'SELECT'),
    'direct_public_or_anon_table_acl_present', exists (
      select 1
      from aclexplode(relation.relacl) acl
      where acl.grantee in (0, 'anon'::regrole::oid)
    ),
    'anon_accessible_column_count', coalesce((
      select count(*)
      from pg_attribute attribute
      where attribute.attrelid = target.oid
        and attribute.attnum > 0
        and not attribute.attisdropped
        and (
          has_column_privilege('anon', attribute.attrelid, attribute.attname, 'SELECT')
          or has_column_privilege('anon', attribute.attrelid, attribute.attname, 'INSERT')
          or has_column_privilege('anon', attribute.attrelid, attribute.attname, 'UPDATE')
          or has_column_privilege('anon', attribute.attrelid, attribute.attname, 'REFERENCES')
        )
    ), 0),
    'direct_public_or_anon_column_acl_present', exists (
      select 1
      from pg_attribute attribute
      cross join lateral aclexplode(attribute.attacl) acl
      where attribute.attrelid = target.oid
        and attribute.attnum > 0
        and not attribute.attisdropped
        and acl.grantee in (0, 'anon'::regrole::oid)
        and acl.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
    ),
    'expected_policy_contract',
      (select count(*) from pg_policy policy where policy.polrelid = target.oid) = 2
      and exists (
        select 1
        from pg_policy policy
        where policy.polrelid = target.oid
          and policy.polname = 'profile owner read'
          and policy.polcmd = 'r'
          and policy.polpermissive
          and policy.polroles = array['authenticated'::regrole::oid]
          and pg_get_expr(policy.polqual, policy.polrelid) = '(auth.uid() = id)'
          and policy.polwithcheck is null
      )
      and exists (
        select 1
        from pg_policy policy
        where policy.polrelid = target.oid
          and policy.polname = 'profile owner update'
          and policy.polcmd = 'w'
          and policy.polpermissive
          and policy.polroles = array[0::oid]
          and pg_get_expr(policy.polqual, policy.polrelid) = '(auth.uid() = id)'
          and pg_get_expr(policy.polwithcheck, policy.polrelid) = '(auth.uid() = id)'
      )
      and not exists (
        select 1
        from pg_policy policy
        where policy.polrelid = target.oid
          and policy.polname not in ('profile owner read', 'profile owner update')
      ),
    'public_profile_lookup_absent', not exists (
      select 1
      from pg_policy policy
      where policy.polrelid = target.oid
        and policy.polname = 'public profile lookup'
    )
  ) as value
  from profile_target target
  left join pg_class relation on relation.oid = target.oid
), reward_state as (
  select jsonb_build_object(
    'function_exists', routine.oid is not null,
    'security_definer', coalesce(routine.prosecdef, false),
    'anon_execute', case when routine.oid is null then false else has_function_privilege('anon', routine.oid, 'EXECUTE') end,
    'authenticated_execute', case when routine.oid is null then false else has_function_privilege('authenticated', routine.oid, 'EXECUTE') end,
    'service_role_execute', case when routine.oid is null then false else has_function_privilege('service_role', routine.oid, 'EXECUTE') end,
    'direct_public_execute_acl', exists (
      select 1 from aclexplode(routine.proacl) acl
      where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
    )
  ) as value
  from (select to_regprocedure('public.credit_store_reward(bigint,text,text)') as oid) expected
  left join pg_proc routine on routine.oid = expected.oid
), summary as (
  select jsonb_build_object(
    'manual_target_confirmation_required', 'Supabase dashboard project ref must be exactly jfrvoykwowzthlvzwsmi',
    'execution_mode', 'single SELECT catalog post-containment verification',
    'database', current_database(),
    'role', current_user,
    'postgresql_version', current_setting('server_version'),
    'containment_apply_sha256', '7492094B63377D8F7AE75289468BBE5AF28F80B5B102E5828D1B443915BA7AE7',
    'profile_state', profile_state.value,
    'function_state', function_state.value,
    'reward_state', reward_state.value
  ) as value
  from profile_state, function_state, reward_state
)
select jsonb_build_object(
  'overall_status', case
    when summary.value ->> 'role' = 'postgres'
      and split_part(summary.value ->> 'postgresql_version', '.', 1)::integer = 17
      and (summary.value #>> '{profile_state,profiles_exists}')::boolean
      and (summary.value #>> '{profile_state,rls_enabled}')::boolean
      and not (summary.value #>> '{profile_state,force_rls_enabled}')::boolean
      and (summary.value #>> '{profile_state,anon_table_access_denied}')::boolean
      and (summary.value #>> '{profile_state,authenticated_select_retained}')::boolean
      and not (summary.value #>> '{profile_state,direct_public_or_anon_table_acl_present}')::boolean
      and (summary.value #>> '{profile_state,anon_accessible_column_count}')::integer = 0
      and not (summary.value #>> '{profile_state,direct_public_or_anon_column_acl_present}')::boolean
      and (summary.value #>> '{profile_state,expected_policy_contract}')::boolean
      and (summary.value #>> '{profile_state,public_profile_lookup_absent}')::boolean
      and (summary.value #>> '{function_state,internal_expected_count}')::integer = 37
      and (summary.value #>> '{function_state,internal_pass_count}')::integer = 37
      and (summary.value #>> '{function_state,client_expected_count}')::integer = 37
      and (summary.value #>> '{function_state,client_pass_count}')::integer = 37
      and jsonb_array_length(summary.value #> '{function_state,mismatches}') = 0
      and (summary.value #>> '{reward_state,function_exists}')::boolean
      and not (summary.value #>> '{reward_state,anon_execute}')::boolean
      and not (summary.value #>> '{reward_state,authenticated_execute}')::boolean
      and (summary.value #>> '{reward_state,service_role_execute}')::boolean
      and not (summary.value #>> '{reward_state,direct_public_execute_acl}')::boolean
    then 'PASS'
    else 'FAIL'
  end,
  'scope', 'Profiles plus the 37 internal RPCs, 37 authenticated client RPCs, and reward RPC affected by containment only',
  'result', summary.value
) as production_p0_post_containment_verification
from summary;
