-- Emergency reversal proposal only; NOT EXECUTED.
-- WARNING: this intentionally restores the confirmed raw-profile and RPC
-- exposure. Run only under explicit incident-command authorization.

begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

do $rollback$
declare
  signature text;
  internal_signatures text[] := array[
    'public.admin_upsert_store_catalog(jsonb)',
    'public.assert_social_action(uuid,uuid,text)',
    'public.assert_social_spectating(uuid,uuid)',
    'public.challenge_payload(public.game_challenges)',
    'public.capture_competitive_xp_progression()',
    'public.consume_social_rate_limit(text,integer,integer)',
    'public.create_social_notification(uuid,uuid,text,uuid,text,jsonb)',
    'public.finalize_game_challenge(uuid,text,text)',
    'public.settle_tournament_pairing(uuid,text,text)',
    'public.award_tournament_finish(uuid)',
    'public.advance_tournament(uuid)',
    'public.pair_tournament_players(uuid)',
    'public.tournament_create_pairing(uuid,integer,uuid,uuid)',
    'public.expire_game_challenges()',
    'public.expire_matchmaking_queue()',
    'public.expire_tournaments()',
    'public.is_social_blocked(uuid,uuid)',
    'public.is_social_friend(uuid,uuid)',
    'public.make_game_challenge_code()',
    'public.make_tournament_code()',
    'public.start_scheduled_tournaments()',
    'public.notify_achievement_activity()',
    'public.notify_achievement_social_notification()',
    'public.notify_challenge_message()',
    'public.notify_game_activity()',
    'public.notify_game_challenge_change()',
    'public.record_social_activity(uuid,text,text,jsonb)',
    'public.security_check_challenge_message()',
    'public.security_check_game_challenge()',
    'public.social_action_allowed(uuid,uuid,text)',
    'public.social_activity_visible(uuid,uuid)',
    'public.social_match_history_allowed(uuid,uuid)',
    'public.social_online_status_allowed(uuid,uuid)',
    'public.social_spectating_allowed(uuid,uuid)',
    'public.try_pair_matchmaking_queue(uuid)',
    'public.validate_rated_game_challenge_update()',
    'public.tournament_payload(public.tournaments,uuid)',
    'public.tournament_expanded_payload(public.tournaments,uuid)'
  ];
  anon_client_signatures text[] := array[
    'public.create_game_challenge(uuid,text,text,text,text,text)',
    'public.get_active_friend_game(uuid)',
    'public.get_game_challenge(text)',
    'public.get_game_challenge_spectator(text)',
    'public.respond_game_challenge(text,text)',
    'public.save_game_challenge_position(text,text,jsonb,text,boolean,bigint)',
    'public.send_game_challenge_message(text,text)',
    'public.list_game_challenges()',
    'public.join_matchmaking_queue(text,text,text,text)',
    'public.join_matchmaking_queue(text,text,text,text,text)',
    'public.get_matchmaking_status(uuid)',
    'public.leave_matchmaking_queue(uuid)',
    'public.heartbeat_matchmaking_queue(uuid)',
    'public.set_social_presence(text,boolean)',
    'public.get_social_activity_feed(integer,timestamp with time zone)',
    'public.get_social_notifications(integer)',
    'public.mark_social_notifications_read(uuid[])',
    'public.list_tournaments()',
    'public.get_tournament(text)',
    'public.join_tournament(text)',
    'public.leave_tournament(text)',
    'public.invite_to_tournament(text,uuid)',
    'public.send_tournament_message(text,text)',
    'public.create_tournament(text,text,text,text,integer,integer,integer)',
    'public.create_tournament(text,text,text,text,integer,integer,integer,timestamp with time zone)',
    'public.report_tournament_result(uuid,text)',
    'public.tournament_host_action(text,text)',
    'public.resolve_matchmaking_timeout(uuid)',
    'public.get_public_player_profile(uuid)',
    'public.get_player_progression()',
    'public.get_store_state()',
    'public.purchase_cosmetic(text,text)',
    'public.purchase_cosmetic_bundle(text[],numeric,text)',
    'public.equip_cosmetic(text)',
    'public.create_cosmetic_gift(text,text,text,text)',
    'public.claim_cosmetic_gift(uuid)',
    'public.decline_cosmetic_gift(uuid)',
    'public.block_user(uuid)',
    'public.cancel_friend_request(uuid)',
    'public.get_conversation_messages_since(uuid,timestamp with time zone,integer)',
    'public.get_conversation_messages(uuid,timestamp with time zone,integer)',
    'public.get_conversation_typing(uuid)',
    'public.get_friend_directory()',
    'public.get_or_create_conversation(uuid)',
    'public.get_user_privacy_settings()',
    'public.list_conversations(integer)',
    'public.list_user_blocks()',
    'public.publish_learning_activity(text,text,jsonb)',
    'public.remove_friend(uuid)',
    'public.respond_to_friend_request(uuid,boolean)',
    'public.search_registered_players(text,integer,integer)',
    'public.search_registered_players(text)',
    'public.send_direct_message(uuid,text)',
    'public.send_friend_request(uuid)',
    'public.set_conversation_muted(uuid,boolean)',
    'public.set_conversation_read(uuid)',
    'public.set_conversation_typing(uuid,boolean)',
    'public.submit_user_report(uuid,text,text,text)',
    'public.sync_leaderboard_entry()',
    'public.touch_friend_presence(boolean)',
    'public.touch_game_challenge_presence(text,boolean)',
    'public.touch_tournament_presence(text,boolean)',
    'public.unblock_user(uuid)',
    'public.update_activity_visibility(text)',
    'public.update_user_privacy_settings_v2(text,text,text,text,text,text,text)',
    'public.update_user_privacy_settings(text,text,text,text,text,text)'
  ];
  expected_public_signatures text[] := array[
    'public.capture_competitive_xp_progression()',
    'public.notify_achievement_activity()',
    'public.notify_game_activity()',
    'public.validate_rated_game_challenge_update()',
    'public.join_matchmaking_queue(text,text,text,text,text)',
    'public.submit_user_report(uuid,text,text,text)'
  ];
begin
  if current_user <> 'postgres' then
    raise exception 'E2E containment rollback stopped: run as the reviewed postgres database role';
  end if;

  if to_regclass('public.profiles') is null
     or not coalesce((select c.relrowsecurity from pg_class c where c.oid='public.profiles'::regclass), false)
     or coalesce((select c.relforcerowsecurity from pg_class c where c.oid='public.profiles'::regclass), true)
     or not exists (select 1 from pg_policy where polrelid='public.profiles'::regclass and polname='profile owner read')
     or exists (select 1 from pg_policy where polrelid='public.profiles'::regclass and polname='public profile lookup')
     or (select count(*) from pg_policy where polrelid='public.profiles'::regclass) <> 2
     or not exists (
       select 1 from pg_policy p where p.polrelid='public.profiles'::regclass
         and p.polname='profile owner read' and p.polcmd='r'
         and p.polroles=array['authenticated'::regrole::oid]
         and pg_get_expr(p.polqual,p.polrelid)='(auth.uid() = id)'
     )
     or not exists (
       select 1 from pg_policy p where p.polrelid='public.profiles'::regclass
         and p.polname='profile owner update' and p.polcmd='w'
         and p.polroles=array[0::oid]
         and pg_get_expr(p.polqual,p.polrelid)='(auth.uid() = id)'
         and pg_get_expr(p.polwithcheck,p.polrelid)='(auth.uid() = id)'
     )
     or has_table_privilege('anon','public.profiles','SELECT')
     or has_table_privilege('anon','public.profiles','INSERT')
     or has_table_privilege('anon','public.profiles','UPDATE')
     or has_table_privilege('anon','public.profiles','DELETE')
     or has_table_privilege('anon','public.profiles','TRUNCATE')
     or has_table_privilege('anon','public.profiles','REFERENCES')
     or has_table_privilege('anon','public.profiles','TRIGGER')
     or has_table_privilege('anon','public.profiles','MAINTAIN') then
    raise exception 'E2E containment rollback stopped: hardened profile state is not present';
  end if;
  if exists (
    select 1 from pg_class c cross join lateral aclexplode(c.relacl) acl
    where c.oid = 'public.profiles'::regclass and acl.grantee = 0
  ) or exists (
    select 1 from pg_attribute a
    cross join lateral aclexplode(a.attacl) acl
    where a.attrelid = 'public.profiles'::regclass
      and a.attnum > 0 and not a.attisdropped
      and acl.privilege_type in ('SELECT','INSERT','UPDATE','REFERENCES')
      and acl.grantee in (0, 'anon'::regrole::oid)
  ) then
    raise exception 'E2E containment rollback stopped: unexpected PUBLIC or anonymous profile ACL appeared';
  end if;
  foreach signature in array internal_signatures loop
    if to_regprocedure(signature) is null
       or has_function_privilege('anon',to_regprocedure(signature),'EXECUTE')
       or has_function_privilege('authenticated',to_regprocedure(signature),'EXECUTE')
       or not has_function_privilege('service_role',to_regprocedure(signature),'EXECUTE') then
      raise exception 'E2E containment rollback stopped: internal RPC is not in expected hardened state: %', signature;
    end if;
  end loop;
  foreach signature in array anon_client_signatures loop
    if to_regprocedure(signature) is null
       or has_function_privilege('anon',to_regprocedure(signature),'EXECUTE')
        or not has_function_privilege('authenticated',to_regprocedure(signature),'EXECUTE')
        or not has_function_privilege('service_role',to_regprocedure(signature),'EXECUTE') then
      raise exception 'E2E containment rollback stopped: client RPC is not in expected hardened state: %', signature;
    end if;
  end loop;
  foreach signature in array internal_signatures || anon_client_signatures loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(signature)::oid
        and p.prokind = 'f'
        and p.prosecdef
        and p.proowner = 'postgres'::regrole
        and p.proconfig = ARRAY['search_path=public']::text[]
    ) then
      raise exception 'E2E containment rollback stopped: target routine identity/owner/security configuration changed for %', signature;
    end if;
  end loop;
  foreach signature in array anon_client_signatures loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(signature)::oid
        and (
          (signature = 'public.join_matchmaking_queue(text,text,text,text)'
           and p.prosrc ilike '%join_matchmaking_queue%'
           and exists (
             select 1 from pg_proc target
             where target.oid = to_regprocedure('public.join_matchmaking_queue(text,text,text,text,text)')::oid
               and target.prosrc ilike '%auth.uid()%'
           ))
          or (signature = 'public.touch_friend_presence(boolean)'
            and p.prosrc ilike '%set_social_presence%'
            and exists (
              select 1 from pg_proc target
              where target.oid = to_regprocedure('public.set_social_presence(text,boolean)')::oid
                and target.prosrc ilike '%auth.uid()%'
            ))
          or (signature not in ('public.join_matchmaking_queue(text,text,text,text)', 'public.touch_friend_presence(boolean)')
              and p.prosrc ilike '%auth.uid()%')
        )
    ) then
      raise exception 'E2E containment rollback stopped: authenticated RPC identity guard/delegation changed for %', signature;
    end if;
  end loop;
  if exists (
    select 1
    from unnest(internal_signatures || anon_client_signatures) as listed(signature)
    where exists (
      select 1 from pg_proc p cross join lateral aclexplode(p.proacl) acl
      where p.oid = to_regprocedure(listed.signature)::oid and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
    )
  ) then
    raise exception 'E2E containment rollback stopped: targeted RPC still has direct PUBLIC EXECUTE';
  end if;

  execute 'DROP POLICY "profile owner read" ON public.profiles';
  execute 'CREATE POLICY "public profile lookup" ON public.profiles FOR SELECT TO PUBLIC USING (true)';
  execute 'GRANT ALL PRIVILEGES ON TABLE public.profiles TO anon';

  foreach signature in array internal_signatures loop
    execute format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', signature);
  end loop;
  foreach signature in array anon_client_signatures loop
    execute format('GRANT EXECUTE ON FUNCTION %s TO anon', signature);
  end loop;

  -- Restore the six direct PUBLIC grants recorded in the latest E2E ACL
  -- snapshot. They are deliberately called out because PUBLIC includes anon.
  execute 'GRANT EXECUTE ON FUNCTION public.capture_competitive_xp_progression() TO PUBLIC';
  execute 'GRANT EXECUTE ON FUNCTION public.notify_achievement_activity() TO PUBLIC';
  execute 'GRANT EXECUTE ON FUNCTION public.join_matchmaking_queue(text,text,text,text,text) TO PUBLIC';
  execute 'GRANT EXECUTE ON FUNCTION public.notify_game_activity() TO PUBLIC';
  execute 'GRANT EXECUTE ON FUNCTION public.validate_rated_game_challenge_update() TO PUBLIC';
  execute 'GRANT EXECUTE ON FUNCTION public.submit_user_report(uuid,text,text,text) TO PUBLIC';

  if not has_table_privilege('anon','public.profiles','SELECT')
     or not has_table_privilege('anon','public.profiles','INSERT')
     or not has_table_privilege('anon','public.profiles','UPDATE')
     or not has_table_privilege('anon','public.profiles','DELETE')
     or not has_table_privilege('anon','public.profiles','TRUNCATE')
     or not has_table_privilege('anon','public.profiles','REFERENCES')
     or not has_table_privilege('anon','public.profiles','TRIGGER')
     or not has_table_privilege('anon','public.profiles','MAINTAIN')
     or not has_table_privilege('authenticated','public.profiles','SELECT')
     or (select count(*) from pg_policy where polrelid='public.profiles'::regclass) <> 2
     or not exists (
       select 1 from pg_policy p where p.polrelid='public.profiles'::regclass
         and p.polname='public profile lookup' and p.polcmd='r'
         and p.polroles=array[0::oid] and pg_get_expr(p.polqual,p.polrelid)='true'
     )
     or not exists (
       select 1 from pg_policy p where p.polrelid='public.profiles'::regclass
         and p.polname='profile owner update' and p.polcmd='w'
         and p.polroles=array[0::oid]
         and pg_get_expr(p.polqual,p.polrelid)='(auth.uid() = id)'
         and pg_get_expr(p.polwithcheck,p.polrelid)='(auth.uid() = id)'
     ) then
    raise exception 'E2E containment rollback postflight failed: prior profile ACL/policy state was not restored';
  end if;
  foreach signature in array internal_signatures loop
    if not has_function_privilege('anon',to_regprocedure(signature),'EXECUTE')
       or not has_function_privilege('authenticated',to_regprocedure(signature),'EXECUTE')
       or not has_function_privilege('service_role',to_regprocedure(signature),'EXECUTE') then
      raise exception 'E2E containment rollback postflight failed: previous RPC access not restored for %', signature;
    end if;
  end loop;
  foreach signature in array anon_client_signatures loop
    if not has_function_privilege('anon',to_regprocedure(signature),'EXECUTE')
       or not has_function_privilege('authenticated',to_regprocedure(signature),'EXECUTE')
       or not has_function_privilege('service_role',to_regprocedure(signature),'EXECUTE') then
      raise exception 'E2E containment rollback postflight failed: previous client RPC access not restored for %', signature;
    end if;
  end loop;
  if exists (
    select 1
    from unnest(internal_signatures || anon_client_signatures) as listed(signature)
    where exists (
      select 1 from pg_proc p cross join lateral aclexplode(p.proacl) acl
      where p.oid = to_regprocedure(listed.signature)::oid and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
    ) is distinct from (listed.signature = any(expected_public_signatures))
  ) then
    raise exception 'E2E containment rollback postflight failed: original direct PUBLIC EXECUTE set differs';
  end if;
end;
$rollback$;

commit;
