-- Phase C: server-verified choice tasks for the remaining unambiguous lessons.
-- Choice tasks reuse the existing assignment, revision, settlement, and
-- progression lifecycle. The browser submits only an assignment, choice, and
-- revision; the answer and reward remain private server state.

alter table private.lesson_task_catalog
  add column if not exists choice_options text[],
  add column if not exists correct_choice integer;

alter table private.lesson_task_catalog
  drop constraint if exists lesson_task_catalog_task_mode_check;
alter table private.lesson_task_catalog
  add constraint lesson_task_catalog_task_mode_check
  check (task_mode in ('move_sequence', 'server_verified_choice'));
alter table private.lesson_task_catalog
  add constraint lesson_task_catalog_choice_contract_check
  check (
    (task_mode = 'server_verified_choice'
      and choice_options is not null
      and cardinality(choice_options) between 2 and 6
      and correct_choice is not null
      and correct_choice between 1 and cardinality(choice_options))
    or
    (task_mode = 'move_sequence'
      and choice_options is null
      and correct_choice is null)
  );

alter table private.lesson_verification_capabilities
  drop constraint if exists lesson_verification_capabilities_verification_mode_check;
alter table private.lesson_verification_capabilities
  drop constraint if exists lesson_verification_capabilities_check;
alter table private.lesson_verification_capabilities
  add constraint lesson_verification_capabilities_verification_mode_check
  check (verification_mode in ('server_verified_move', 'server_verified_choice', 'practice_only'));
alter table private.lesson_verification_capabilities
  add constraint lesson_verification_capabilities_task_version_check
  check ((verification_mode <> 'practice_only') = (task_version is not null));

insert into private.lesson_task_catalog (
  lesson_id, task_version, task_mode, starting_fen, solution_uci, player_side,
  reward_xp, public_title, public_prompt, public_theme, choice_options,
  correct_choice, enabled
)
values
  ('bishop',1,'server_verified_choice','4k3/8/2n5/8/2B5/8/8/4K3 w - - 0 1',array['choice'],'w',50,'Bishop = Diagonal Sniper','A bishop always stays on…', 'Piece moves',array['The same color squares','Only dark squares','Only the center'],1,true),
  ('king',1,'server_verified_choice','8/8/8/8/8/8/8/4K2k w - - 0 1',array['choice'],'w',50,'King = Nervous Boss','What happens if your king is attacked?', 'King safety',array['You can ignore it','You must answer the check','You win'],2,true),
  ('check',1,'server_verified_choice','4k3/8/8/8/8/8/4Q3/4K3 w - - 0 1',array['choice'],'w',50,'Give A Check','When in check, the player must…', 'Check',array['Make any move','Answer the attack','Skip the turn'],2,true),
  ('fork',1,'server_verified_choice','2q3k1/8/8/5N2/8/8/8/4K3 w - - 0 1',array['choice'],'w',50,'Fork Trick','A fork attacks…', 'Tactics',array['Two or more targets','Only pawns','Only your own king'],1,true),
  ('pin',1,'server_verified_choice','4k3/8/2n5/8/2B5/8/8/4K3 w - - 0 1',array['choice'],'w',50,'Pin Rescue','In a pin, the front piece…', 'Tactics',array['Cannot move safely','Always promotes','Moves like a knight'],1,true),
  ('skewer',1,'server_verified_choice','4r1k1/8/8/1B6/8/8/8/4K3 w - - 0 1',array['choice'],'w',50,'Skewer Line','A skewer attacks…', 'Tactics',array['The valuable piece first','Only empty squares','Only your pieces'],1,true),
  ('beginner-quest-bishop-trail',1,'server_verified_choice','8/8/8/8/2B5/8/8/4K2k w - - 0 1',array['choice'],'w',50,'Diagonal Trail','Bishops stay on…', 'Bishop',array['One color','Every file','Only ranks'],1,true),
  ('beginner-quest-bishop-switchback',1,'server_verified_choice','8/8/8/8/2B5/8/8/4K2k w - - 0 1',array['choice'],'w',50,'Sniper Switchback','A bishop is strongest with…', 'Bishop',array['Long diagonals','Tiny corners','Blocked pawns'],1,true),
  ('beginner-quest-knight-hop',1,'server_verified_choice','8/8/8/8/8/8/8/2N1K2k w - - 0 1',array['choice'],'w',50,'Two-Hop Knight','Knights move in…', 'Knight',array['An L shape','Straight lines','Diagonals only'],1,true),
  ('beginner-quest-knight-outpost',1,'server_verified_choice','8/8/8/8/8/8/8/4K1Nk w - - 0 1',array['choice'],'w',50,'Knight Outpost Climb','Knights are happy near…', 'Knight',array['The center','The edge only','Their king'],1,true),
  ('beginner-quest-save-bishop',1,'server_verified_choice','8/8/8/8/2B5/8/8/4K2k w - - 0 1',array['choice'],'w',50,'Save The Bishop','A hanging piece is…', 'Safety',array['Undefended','Promoted','Castled'],1,true),
  ('beginner-quest-knight-retreat',1,'server_verified_choice','8/8/8/8/8/5N2/8/4K2k w - - 0 1',array['choice'],'w',50,'Knight Retreat Trick','A retreat can be…', 'Safety',array['A smart save','Always bad','Illegal'],1,true),
  ('beginner-quest-skewer-mini',1,'server_verified_choice','4r1k1/8/8/1B6/8/8/8/4K3 w - - 0 1',array['choice'],'w',50,'Skewer Starter','A skewer attacks…', 'Tactics',array['The valuable piece first','Only pawns','Your own king'],1,true),
  ('beginner-quest-remove-defender',1,'server_verified_choice','6k1/5ppp/8/8/8/8/5B2/4K2R w - - 0 1',array['choice'],'w',50,'Remove The Guard','Removing a defender makes…', 'Tactics',array['A target weaker','Your king vanish','Pieces illegal'],1,true),
  ('beginner-quest-queen-rook-team',1,'server_verified_choice','6k1/6pp/8/8/8/8/5Q2/4K2R w - - 0 1',array['choice'],'w',50,'Queen And Rook Team','A battery means pieces…', 'Attack',array['Work on one line','Refuse to move','Trade randomly'],1,true),
  ('beginner-quest-knight-route',1,'server_verified_choice','8/8/8/3N4/8/8/8/4K2k w - - 0 1',array['choice'],'w',50,'Knight Route Map','Knights improve by finding…', 'Tactics',array['Useful squares','Only edge squares','Straight roads'],1,true),
  ('beginner-quest-pressure-pin',1,'server_verified_choice','4k3/4r3/8/8/2B5/8/8/4K3 w - - 0 1',array['choice'],'w',50,'Add Pin Pressure','Pressure means adding…', 'Tactics',array['More attackers','More mistakes','Less vision'],1,true),
  ('beginner-quest-king-activity',1,'server_verified_choice','8/8/8/8/8/8/4K3/7k w - - 0 1',array['choice'],'w',50,'Active King Walk','In endgames, the king should be…', 'Endgame',array['Active','Afraid forever','Off the board'],1,true),
  ('beginner-quest-opposition-intro',1,'server_verified_choice','8/8/8/8/3K4/8/8/7k w - - 0 1',array['choice'],'w',50,'Opposition Intro','Opposition is about…', 'Endgame',array['King squares','Queen tricks','Opening traps'],1,true),
  ('beginner-quest-save-the-king',1,'server_verified_choice','8/8/8/8/8/8/8/4K2k w - - 0 1',array['choice'],'w',50,'Save The King','In check, you must…', 'Defense',array['Answer the threat','Ignore it','Move any pawn'],1,true),
  ('beginner-quest-block-line',1,'server_verified_choice','4k3/8/8/8/8/8/3B4/4K3 w - - 0 1',array['choice'],'w',50,'Block The Line','Blocking works against…', 'Defense',array['Line attacks','Knight jumps','Promotion only'],1,true)
on conflict (lesson_id, task_version) do update set
  task_mode = excluded.task_mode,
  starting_fen = excluded.starting_fen,
  solution_uci = excluded.solution_uci,
  player_side = excluded.player_side,
  reward_xp = excluded.reward_xp,
  public_title = excluded.public_title,
  public_prompt = excluded.public_prompt,
  public_theme = excluded.public_theme,
  choice_options = excluded.choice_options,
  correct_choice = excluded.correct_choice,
  enabled = excluded.enabled;

update private.lesson_verification_capabilities
set verification_mode = 'server_verified_choice', task_version = 1, enabled = true
where lesson_id in (
  'bishop','king','check','fork','pin','skewer','beginner-quest-bishop-trail',
  'beginner-quest-bishop-switchback','beginner-quest-knight-hop','beginner-quest-knight-outpost',
  'beginner-quest-save-bishop','beginner-quest-knight-retreat','beginner-quest-skewer-mini',
  'beginner-quest-remove-defender','beginner-quest-queen-rook-team','beginner-quest-knight-route',
  'beginner-quest-pressure-pin','beginner-quest-king-activity','beginner-quest-opposition-intro',
  'beginner-quest-save-the-king','beginner-quest-block-line'
);

create or replace function public.get_lesson_task(p_lesson_id text)
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  current_user_id uuid := auth.uid();
  requested_lesson_id text := trim(coalesce(p_lesson_id, ''));
  catalog private.lesson_task_catalog%rowtype;
  assignment private.lesson_task_assignments%rowtype;
  prior_completion timestamptz;
begin
  if current_user_id is null then raise exception 'Sign in to open this lesson task'; end if;
  if requested_lesson_id !~ '^[A-Za-z0-9:_-]{1,120}$' then raise exception 'Lesson task is unavailable'; end if;
  select * into catalog from private.lesson_task_catalog
    where lesson_id = requested_lesson_id and enabled order by task_version desc limit 1;
  if catalog.lesson_id is null then raise exception 'Lesson task is unavailable'; end if;
  select * into assignment from private.lesson_task_assignments
    where user_id = current_user_id and lesson_id = catalog.lesson_id and task_version = catalog.task_version for update;
  if assignment.assignment_id is null then
    select created_at into prior_completion from public.player_progression_events
      where user_id = current_user_id and event_type = 'lesson_completed' and activity_id = catalog.lesson_id
      order by created_at asc limit 1;
    insert into private.lesson_task_assignments (user_id, lesson_id, task_version, current_fen, state, completed_at, rewarded_at)
    values (current_user_id, catalog.lesson_id, catalog.task_version, catalog.starting_fen,
      case when prior_completion is null then 'active' else 'completed' end, prior_completion, prior_completion)
    on conflict (user_id, lesson_id, task_version) do nothing;
    select * into assignment from private.lesson_task_assignments
      where user_id = current_user_id and lesson_id = catalog.lesson_id and task_version = catalog.task_version for update;
  end if;
  return jsonb_build_object(
    'assignmentId', assignment.assignment_id, 'lessonId', assignment.lesson_id,
    'taskVersion', assignment.task_version, 'taskMode', catalog.task_mode,
    'fen', assignment.current_fen, 'title', catalog.public_title,
    'prompt', catalog.public_prompt, 'theme', catalog.public_theme,
    'choices', case when catalog.task_mode = 'server_verified_choice' then to_jsonb(catalog.choice_options) else '[]'::jsonb end,
    'state', assignment.state, 'revision', assignment.revision,
    'attempts', assignment.attempts, 'wrongAttempts', assignment.wrong_attempts,
    'completed', assignment.completed_at is not null, 'rewarded', assignment.rewarded_at is not null
  );
end;
$$;

create or replace function public.submit_lesson_task_choice(
  p_assignment_id uuid,
  p_choice integer,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  current_user_id uuid := auth.uid();
  assignment private.lesson_task_assignments%rowtype;
  catalog private.lesson_task_catalog%rowtype;
  progression jsonb;
  next_revision bigint;
begin
  if current_user_id is null then raise exception 'Sign in to submit this lesson task'; end if;
  select * into assignment from private.lesson_task_assignments
    where assignment_id = p_assignment_id and user_id = current_user_id for update;
  if assignment.assignment_id is null then raise exception 'Lesson task is unavailable'; end if;
  select * into catalog from private.lesson_task_catalog
    where lesson_id = assignment.lesson_id and task_version = assignment.task_version and enabled;
  if catalog.lesson_id is null or catalog.task_mode <> 'server_verified_choice' then raise exception 'Lesson task is unavailable'; end if;
  if assignment.state = 'completed' then
    return jsonb_build_object('accepted', false, 'idempotent', true, 'assignmentId', assignment.assignment_id,
      'lessonId', assignment.lesson_id, 'fen', assignment.current_fen, 'state', assignment.state,
      'revision', assignment.revision, 'attempts', assignment.attempts, 'wrongAttempts', assignment.wrong_attempts,
      'completed', true, 'rewarded', assignment.rewarded_at is not null, 'progression', public.get_player_progression());
  end if;
  if p_expected_revision is null or p_expected_revision <> assignment.revision then raise exception 'Lesson task changed on another device. Refresh and try again.' using errcode = '40001'; end if;
  if p_choice is null or p_choice < 1 or p_choice > cardinality(catalog.choice_options) then raise exception 'Choice is invalid'; end if;
  next_revision := assignment.revision + 1;
  if p_choice <> catalog.correct_choice then
    update private.lesson_task_assignments set attempts = attempts + 1, wrong_attempts = wrong_attempts + 1,
      revision = next_revision, updated_at = now() where assignment_id = assignment.assignment_id;
    return jsonb_build_object('accepted', false, 'reason', 'incorrect', 'idempotent', false,
      'assignmentId', assignment.assignment_id, 'lessonId', assignment.lesson_id, 'fen', assignment.current_fen,
      'state', 'active', 'revision', next_revision, 'attempts', assignment.attempts + 1,
      'wrongAttempts', assignment.wrong_attempts + 1, 'completed', false, 'rewarded', false);
  end if;
  progression := private.settle_verified_lesson_task(current_user_id, assignment.assignment_id);
  update private.lesson_task_assignments set state = 'completed', attempts = attempts + 1,
    completed_at = now(), rewarded_at = now(), revision = next_revision, updated_at = now()
    where assignment_id = assignment.assignment_id;
  return jsonb_build_object('accepted', true, 'idempotent', false, 'assignmentId', assignment.assignment_id,
    'lessonId', assignment.lesson_id, 'fen', assignment.current_fen, 'state', 'completed',
    'revision', next_revision, 'attempts', assignment.attempts + 1, 'wrongAttempts', assignment.wrong_attempts,
    'completed', true, 'rewarded', true, 'progression', progression);
end;
$$;

-- Future-proof the legacy endpoint: every server-verified capability, not just
-- move tasks, must settle through its assignment verifier.
create or replace function public.settle_player_progression(
  p_event_key text, p_event_type text, p_activity_id text,
  p_correct boolean default null, p_xp_award integer default 0
)
returns jsonb
language plpgsql
security definer set search_path = public, private, pg_catalog
as $$
declare
  current_user_id uuid := auth.uid();
  prior public.player_progression_events%rowtype;
  eligible_lesson private.player_progression_lesson_catalog%rowtype;
  inserted_event_id uuid;
  award integer := 0;
begin
  if current_user_id is null then raise exception 'Sign in to settle progression'; end if;
  if p_event_type <> 'lesson_completed' then raise exception 'Puzzle progression must be verified by the Daily Puzzle server flow'; end if;
  if coalesce(p_event_key, '') !~ '^[A-Za-z0-9:_-]{3,160}$' then raise exception 'Invalid progression event'; end if;
  if coalesce(p_activity_id, '') !~ '^[A-Za-z0-9:_-]{1,120}$' then raise exception 'Invalid progression activity'; end if;
  if coalesce(p_correct, true) is not true then raise exception 'Lesson completion is required'; end if;
  if coalesce(p_xp_award, 0) not between 0 and 250 then raise exception 'Invalid progression reward'; end if;
  select * into eligible_lesson from private.player_progression_lesson_catalog where lesson_id = p_activity_id and enabled;
  if eligible_lesson.lesson_id is null then raise exception 'Unsupported lesson activity'; end if;
  if exists (select 1 from private.lesson_verification_capabilities
    where lesson_id = eligible_lesson.lesson_id and verification_mode <> 'practice_only') then
    raise exception 'Lesson completion must be verified by its interactive task';
  end if;
  select * into prior from public.player_progression_events where user_id = current_user_id and event_key = p_event_key;
  if prior.id is not null then return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0); end if;
  if exists (select 1 from public.player_progression_events where user_id = current_user_id and event_type = 'lesson_completed' and activity_id = p_activity_id) then
    return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0);
  end if;
  award := eligible_lesson.reward_xp;
  insert into public.player_progression_events (user_id, event_key, event_type, activity_id, correct, xp_awarded)
    values (current_user_id, p_event_key, 'lesson_completed', p_activity_id, true, award)
    on conflict do nothing returning id into inserted_event_id;
  if inserted_event_id is null then return public.get_player_progression() || jsonb_build_object('duplicate', true, 'xpAwarded', 0); end if;
  insert into public.player_progression (user_id) values (current_user_id) on conflict (user_id) do update set updated_at = now();
  perform set_config('nschess.progression_learning_settlement', 'on', true);
  update public.profiles set xp = xp + award, updated_at = now() where id = current_user_id;
  return public.get_player_progression() || jsonb_build_object('duplicate', false, 'xpAwarded', award);
end;
$$;

revoke all on function public.get_lesson_task(text) from public, anon;
grant execute on function public.get_lesson_task(text) to authenticated;
revoke all on function public.submit_lesson_task_choice(uuid, integer, bigint) from public, anon, authenticated;
grant execute on function public.submit_lesson_task_choice(uuid, integer, bigint) to authenticated;
revoke all on function public.submit_lesson_task_move(uuid, text, bigint) from public, anon;
grant execute on function public.submit_lesson_task_move(uuid, text, bigint) to authenticated;
revoke all on function public.settle_player_progression(text, text, text, boolean, integer) from public, anon;
grant execute on function public.settle_player_progression(text, text, text, boolean, integer) to authenticated;

-- Keep the reciprocal task/capability guards aligned with the new capability.
create or replace function private.validate_lesson_verification_capability()
returns trigger language plpgsql security definer set search_path = private, pg_catalog as $$
declare
  expected_task_mode text;
begin
  expected_task_mode := case new.verification_mode
    when 'server_verified_move' then 'move_sequence'
    when 'server_verified_choice' then 'server_verified_choice'
    else null
  end;
  if expected_task_mode is not null and new.enabled and not exists (
    select 1 from private.lesson_task_catalog where lesson_id = new.lesson_id and task_version = new.task_version
      and task_mode = expected_task_mode and enabled
  ) then raise exception 'Enabled verified lesson capability requires a compatible enabled task'; end if;
  return new;
end
$$;

create or replace function private.validate_lesson_task_catalog_capability()
returns trigger language plpgsql security definer set search_path = private, pg_catalog as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from private.lesson_verification_capabilities where lesson_id = old.lesson_id and task_version = old.task_version and verification_mode <> 'practice_only' and enabled) then
      raise exception 'Enabled verified lesson capability requires its task catalog row';
    end if;
    return old;
  end if;
  if exists (
    select 1 from private.lesson_verification_capabilities capability
    where capability.lesson_id = old.lesson_id and capability.task_version = old.task_version
      and capability.verification_mode <> 'practice_only' and capability.enabled
      and (
        not new.enabled
        or (capability.verification_mode = 'server_verified_move' and new.task_mode <> 'move_sequence')
        or (capability.verification_mode = 'server_verified_choice' and new.task_mode <> 'server_verified_choice')
      )
  ) then
    raise exception 'Enabled verified lesson capability requires a compatible enabled task';
  end if;
  return new;
end
$$;

revoke all on function private.validate_lesson_verification_capability() from public, anon, authenticated;
revoke all on function private.validate_lesson_task_catalog_capability() from public, anon, authenticated;
revoke all on function public.get_lesson_task(text) from anon;
revoke all on function public.submit_lesson_task_choice(uuid, integer, bigint) from anon;
