-- RC7.10 forward-only correction for Supabase's explicit anon/authenticated
-- default EXECUTE grants on postgres-owned public functions.
--
-- Earlier migrations often revoked PUBLIC but not the separate anon role.
-- Supabase default privileges can grant anon and authenticated directly, so
-- those revokes did not close PostgREST RPC access. This changes function
-- ACLs/default ACLs only; it does not change tables, rows, or migration history.

begin;

do $preflight$
begin
  if to_regnamespace('public') is null
     or to_regrole('postgres') is null
     or to_regrole('anon') is null
     or to_regrole('authenticated') is null then
    raise exception 'RC7.10 ACL preflight failed: expected public schema and Supabase roles are missing';
  end if;

  if to_regprocedure('public.finalize_game_challenge(uuid, text, text)') is null then
    raise exception 'RC7.10 ACL preflight failed: authoritative game finalizer is missing; inspect schema before applying';
  end if;

  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.proowner <> 'postgres'::regrole
  ) then
    raise exception 'RC7.10 ACL preflight failed: a SECURITY DEFINER routine in public has an unexpected owner';
  end if;

  if has_schema_privilege('anon', 'public', 'CREATE')
     or has_schema_privilege('authenticated', 'public', 'CREATE') then
    raise exception 'RC7.10 ACL preflight failed: an untrusted client role can create objects in public';
  end if;
end;
$preflight$;

-- PostgreSQL's built-in PUBLIC EXECUTE default is global and cannot be
-- revoked by a per-schema REVOKE. Remove it globally, then clear the explicit
-- browser-role grants from public's schema-specific defaults. Named grants
-- in storage remain intact.
alter default privileges for role postgres
  revoke execute on functions from public;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;

do $privilege_correction$
declare
  routine record;
  unsafe_routine text;
  -- Includes the RPC surface on the deployed GitHub main client as well as
  -- the newer local client. Preserve existing authenticated grants during a
  -- database-first emergency rollout; never blanket-grant a name here.
  client_rpc_names text[] := array[
    'sync_leaderboard_entry',
    'get_user_privacy_settings',
    'update_user_privacy_settings',
    'update_user_privacy_settings_v2',
    'block_user_by_key',
    'unblock_user_by_key',
    'list_user_blocks',
    'get_social_notifications',
    'mark_social_notifications_read',
    'get_social_activity_feed',
    'publish_learning_activity',
    'get_player_progression',
    'get_lesson_task',
    'submit_lesson_task_move',
    'submit_lesson_task_choice',
    'get_daily_puzzle',
    'submit_daily_puzzle_move',
    'settle_player_progression',
    'update_activity_visibility',
    'get_store_state',
    'purchase_cosmetic',
    'purchase_cosmetic_bundle',
    'equip_cosmetic',
    'list_gift_inbox',
    'create_cosmetic_gift',
    'claim_cosmetic_gift',
    'decline_cosmetic_gift',
    'get_or_create_conversation_by_key',
    'list_conversations',
    'get_conversation_messages',
    'get_conversation_messages_since',
    'send_direct_message',
    'set_conversation_read',
    'set_conversation_muted',
    'set_conversation_typing',
    'get_conversation_typing',
    'search_registered_players',
    'get_friend_directory',
    'touch_friend_presence',
    'set_social_presence',
    'get_public_player_profile_by_key',
    'get_active_friend_game_by_key',
    'send_friend_request_by_key',
    'respond_to_friend_request',
    'cancel_friend_request',
    'remove_friend_by_key',
    'submit_user_report_by_key',
    'create_game_challenge_by_key',
    'get_game_challenge',
    'get_game_challenge_spectator',
    'touch_game_challenge_presence',
    'respond_game_challenge',
    'save_game_challenge_position',
    'list_game_challenges',
    'join_matchmaking_queue',
    'get_matchmaking_status',
    'resolve_matchmaking_timeout',
    'heartbeat_matchmaking_queue',
    'leave_matchmaking_queue',
    'send_game_challenge_message',
    'create_tournament',
    'list_tournaments',
    'get_tournament',
    'join_tournament',
    'leave_tournament',
    'invite_to_tournament',
    'tournament_host_action',
    'report_tournament_result',
    'touch_tournament_presence',
    'send_tournament_message',
    -- Legacy RPCs still called by the currently deployed origin/main client.
    'block_user',
    'cancel_friend_request',
    'claim_cosmetic_gift',
    'create_cosmetic_gift',
    'create_game_challenge',
    'create_tournament',
    'decline_cosmetic_gift',
    'equip_cosmetic',
    'get_active_friend_game',
    'get_conversation_messages',
    'get_conversation_messages_since',
    'get_conversation_typing',
    'get_friend_directory',
    'get_game_challenge',
    'get_game_challenge_spectator',
    'get_matchmaking_status',
    'get_or_create_conversation',
    'get_public_player_profile',
    'get_social_activity_feed',
    'get_social_notifications',
    'get_store_state',
    'get_tournament',
    'get_user_privacy_settings',
    'heartbeat_matchmaking_queue',
    'invite_to_tournament',
    'join_matchmaking_queue',
    'join_tournament',
    'leave_matchmaking_queue',
    'leave_tournament',
    'list_conversations',
    'list_game_challenges',
    'list_gift_inbox',
    'list_tournaments',
    'list_user_blocks',
    'mark_social_notifications_read',
    'publish_learning_activity',
    'purchase_cosmetic',
    'purchase_cosmetic_bundle',
    'remove_friend',
    'report_tournament_result',
    'resolve_matchmaking_timeout',
    'respond_game_challenge',
    'respond_to_friend_request',
    'save_game_challenge_position',
    'search_registered_players',
    'send_direct_message',
    'send_friend_request',
    'send_game_challenge_message',
    'send_tournament_message',
    'set_conversation_muted',
    'set_conversation_read',
    'set_conversation_typing',
    'set_social_presence',
    'submit_user_report',
    'sync_leaderboard_entry',
    'touch_friend_presence',
    'touch_game_challenge_presence',
    'touch_tournament_presence',
    'tournament_host_action',
    'unblock_user',
    'update_activity_visibility',
    'update_user_privacy_settings',
    'update_user_privacy_settings_v2'
  ];
begin
  for routine in
    select p.oid::regprocedure as signature,
           p.proname,
           p.prosecdef
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proowner = 'postgres'::regrole
      and p.prokind = 'f'
  loop
    -- Scope this to project functions; Supabase-managed extension routines
    -- in public have a different owner and remain untouched.
    execute format(
      'revoke execute on function %s from public, anon',
      routine.signature
    );

    if routine.proname = any(client_rpc_names) then
      -- Keep the pre-existing authenticated ACL for an app RPC. Do not grant
      -- new access as part of the global privilege cleanup.
      null;
    elsif routine.prosecdef then
      -- Internal SECURITY DEFINER helpers are callable only through reviewed
      -- authenticated RPCs, triggers, or the service role.
      execute format(
        'revoke execute on function %s from authenticated',
        routine.signature
      );
    end if;
  end loop;

  -- This is the only intentional anonymous RPC. It returns a bounded boolean
  -- for signup and does not return profile or account data.
  if to_regprocedure('public.username_exists(text)') is not null then
    execute 'grant execute on function public.username_exists(text) to anon, authenticated';
  end if;

  select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
    into unsafe_routine
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proowner = 'postgres'::regrole
    and p.prokind = 'f'
    and has_function_privilege('anon', p.oid, 'EXECUTE')
    and p.proname <> 'username_exists';

  if unsafe_routine is not null then
    raise exception 'RC7.10 ACL postflight failed: anonymous EXECUTE remains on %', unsafe_routine;
  end if;

  if to_regprocedure('public.username_exists(text)') is not null
     and not has_function_privilege('anon', 'public.username_exists(text)', 'EXECUTE') then
    raise exception 'RC7.10 ACL postflight failed: signup username check lost anonymous EXECUTE';
  end if;

  -- Verify both global defaults (including PostgreSQL's built-in PUBLIC
  -- default after it is materialized) and public-specific defaults. A
  -- schema-scoped REVOKE cannot cancel a global grant.
  if exists (
    select 1
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) acl
    where d.defaclrole = 'postgres'::regrole
      and d.defaclobjtype = 'f'
      and d.defaclnamespace in (0::oid, 'public'::regnamespace::oid)
      and acl.privilege_type = 'EXECUTE'
      and acl.grantee in (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
  ) then
    raise exception 'RC7.10 ACL postflight failed: global/public default EXECUTE remains for browser roles';
  end if;

  if not exists (
    select 1
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) acl
    where d.defaclrole = 'postgres'::regrole
      and d.defaclobjtype = 'f'
      and d.defaclnamespace = 'public'::regnamespace
      and acl.grantee = 'service_role'::regrole::oid
      and acl.privilege_type = 'EXECUTE'
  ) then
    raise exception 'RC7.10 ACL postflight failed: existing public service_role function default was not preserved';
  end if;

  if not exists (
    select 1 from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) acl
    where d.defaclrole = 'postgres'::regrole and d.defaclobjtype = 'f'
      and d.defaclnamespace = 'storage'::regnamespace
      and acl.grantee = 'anon'::regrole::oid and acl.privilege_type = 'EXECUTE'
  ) or not exists (
    select 1 from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) acl
    where d.defaclrole = 'postgres'::regrole and d.defaclobjtype = 'f'
      and d.defaclnamespace = 'storage'::regnamespace
      and acl.grantee = 'authenticated'::regrole::oid and acl.privilege_type = 'EXECUTE'
  ) or not exists (
    select 1 from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) acl
    where d.defaclrole = 'postgres'::regrole and d.defaclobjtype = 'f'
      and d.defaclnamespace = 'storage'::regnamespace
      and acl.grantee = 'service_role'::regrole::oid and acl.privilege_type = 'EXECUTE'
  ) then
    raise exception 'RC7.10 ACL postflight failed: existing storage function defaults were not preserved';
  end if;

  select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
    into unsafe_routine
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proowner = 'postgres'::regrole
    and p.prokind = 'f'
    and p.prosecdef
    and p.proname <> 'username_exists'
    and not (p.proname = any(client_rpc_names))
    and has_function_privilege('authenticated', p.oid, 'EXECUTE');

  if unsafe_routine is not null then
    raise exception 'RC7.10 ACL postflight failed: direct authenticated EXECUTE remains on internal SECURITY DEFINER routine %', unsafe_routine;
  end if;
end;
$privilege_correction$;

commit;
