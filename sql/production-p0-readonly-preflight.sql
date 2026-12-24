-- Read-only production preflight for the reviewed NsChess P0 containment.
-- MANUAL TARGET: Supabase project jfrvoykwowzthlvzwsmi only.
-- This single SELECT statement reads catalog metadata only. It does not read
-- application rows, create credentials, modify ACLs/policies/functions, or
-- touch migration history. No transaction-control statements are included.
-- It must return one JSON result with overall_preflight_pass = true before the
-- separate containment transaction may be considered for authorization.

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
), function_status as (
  select
    expected.kind,
    expected.signature,
    routine.oid is not null as exists,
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
          select 1 from pg_proc delegated
          where delegated.oid = to_regprocedure('public.join_matchmaking_queue(text,text,text,text,text)')::oid
            and delegated.prosrc ilike '%auth.uid()%'
        )
      else routine.prosrc ilike '%auth.uid()%'
    end as identity_guard_present
  from expected_functions expected
  left join pg_proc routine on routine.oid = to_regprocedure(expected.signature)::oid
), function_summary as (
  select jsonb_build_object(
    'expected_count', count(*),
    'all_expected_functions_match', bool_and(exists and is_function and security_definer and postgres_owner and anon_execute and authenticated_execute and service_role_execute and identity_guard_present),
    'mismatches', coalesce(jsonb_agg(jsonb_build_object(
      'kind', kind,
      'signature', signature,
      'exists', exists,
      'is_function', is_function,
      'security_definer', security_definer,
      'postgres_owner', postgres_owner,
      'anon_execute', anon_execute,
      'authenticated_execute', authenticated_execute,
      'service_role_execute', service_role_execute,
      'identity_guard_present', identity_guard_present
    ) order by kind, signature) filter (
      where not (exists and is_function and security_definer and postgres_owner and anon_execute and authenticated_execute and service_role_execute and identity_guard_present)
    ), '[]'::jsonb)
  ) as value
  from function_status
), profile_state as (
  select jsonb_build_object(
    'profiles_exists', to_regclass('public.profiles') is not null,
    'rls_enabled', coalesce((select relrowsecurity from pg_class where oid = 'public.profiles'::regclass), false),
    'force_rls_enabled', coalesce((select relforcerowsecurity from pg_class where oid = 'public.profiles'::regclass), false),
    'anon_privileges', jsonb_build_object(
      'select', has_table_privilege('anon', 'public.profiles', 'SELECT'),
      'insert', has_table_privilege('anon', 'public.profiles', 'INSERT'),
      'update', has_table_privilege('anon', 'public.profiles', 'UPDATE'),
      'delete', has_table_privilege('anon', 'public.profiles', 'DELETE'),
      'truncate', has_table_privilege('anon', 'public.profiles', 'TRUNCATE'),
      'references', has_table_privilege('anon', 'public.profiles', 'REFERENCES'),
      'trigger', has_table_privilege('anon', 'public.profiles', 'TRIGGER'),
      'maintain', has_table_privilege('anon', 'public.profiles', 'MAINTAIN')
    ),
    'authenticated_select', has_table_privilege('authenticated', 'public.profiles', 'SELECT'),
    'direct_public_table_acl_present', exists (
      select 1 from pg_class relation cross join lateral aclexplode(relation.relacl) acl
      where relation.oid = 'public.profiles'::regclass and acl.grantee = 0
    ),
    'direct_anon_or_public_column_acl_present', exists (
      select 1 from pg_attribute attribute cross join lateral aclexplode(attribute.attacl) acl
      where attribute.attrelid = 'public.profiles'::regclass
        and attribute.attnum > 0 and not attribute.attisdropped
        and acl.privilege_type in ('SELECT','INSERT','UPDATE','REFERENCES')
        and acl.grantee in (0, 'anon'::regrole::oid)
    ),
    'policies', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', policy.polname,
        'command', policy.polcmd,
        'qualifier', pg_get_expr(policy.polqual, policy.polrelid),
        'with_check', pg_get_expr(policy.polwithcheck, policy.polrelid)
      ) order by policy.polname)
      from pg_policy policy where policy.polrelid = 'public.profiles'::regclass
    ), '[]'::jsonb),
    'expected_precontainment_policy_shape',
      (select count(*) from pg_policy where polrelid = 'public.profiles'::regclass) = 2
      and exists (
        select 1 from pg_policy policy
        where policy.polrelid = 'public.profiles'::regclass
          and policy.polname = 'public profile lookup' and policy.polcmd = 'r'
          and policy.polroles = array[0::oid]
          and pg_get_expr(policy.polqual, policy.polrelid) = 'true'
      )
      and exists (
        select 1 from pg_policy policy
        where policy.polrelid = 'public.profiles'::regclass
          and policy.polname = 'profile owner update' and policy.polcmd = 'w'
          and policy.polroles = array[0::oid]
          and pg_get_expr(policy.polqual, policy.polrelid) = '(auth.uid() = id)'
          and pg_get_expr(policy.polwithcheck, policy.polrelid) = '(auth.uid() = id)'
      )
  ) as value
), reward_state as (
  select jsonb_build_object(
    'function_exists', to_regprocedure('public.credit_store_reward(bigint,text,text)') is not null,
    'anon_execute', case when to_regprocedure('public.credit_store_reward(bigint,text,text)') is null then false else has_function_privilege('anon', to_regprocedure('public.credit_store_reward(bigint,text,text)'), 'EXECUTE') end,
    'authenticated_execute', case when to_regprocedure('public.credit_store_reward(bigint,text,text)') is null then false else has_function_privilege('authenticated', to_regprocedure('public.credit_store_reward(bigint,text,text)'), 'EXECUTE') end,
    'service_role_execute', case when to_regprocedure('public.credit_store_reward(bigint,text,text)') is null then false else has_function_privilege('service_role', to_regprocedure('public.credit_store_reward(bigint,text,text)'), 'EXECUTE') end
  ) as value
), summary as (
  select jsonb_build_object(
    'database', current_database(),
    'role', current_user,
    'execution_mode', 'single SELECT catalog preflight',
    'postgresql_version', current_setting('server_version'),
    'expected_postgresql_major', 17,
    'containment_apply_sha256', '7492094B63377D8F7AE75289468BBE5AF28F80B5B102E5828D1B443915BA7AE7',
    'profile_state', profile_state.value,
    'function_state', function_summary.value,
    'reward_state', reward_state.value
  ) as value
  from profile_state, function_summary, reward_state
)
select jsonb_build_object(
  'manual_target_confirmation_required', 'Supabase dashboard project ref must be exactly jfrvoykwowzthlvzwsmi',
  'result', summary.value,
  'overall_preflight_pass',
    summary.value ->> 'role' = 'postgres'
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
    and (summary.value #>> '{reward_state,function_exists}')::boolean
    and not (summary.value #>> '{reward_state,anon_execute}')::boolean
    and not (summary.value #>> '{reward_state,authenticated_execute}')::boolean
    and (summary.value #>> '{reward_state,service_role_execute}')::boolean
) as production_p0_readonly_preflight
from summary;
