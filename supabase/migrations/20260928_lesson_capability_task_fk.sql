-- Forward-only hardening for the capability registry.
-- A server-verified capability must always point at a defined task version
-- that the authenticated task RPC can verify. Practice-only rows keep
-- task_version NULL and therefore remain outside this composite reference;
-- the promotion migrations keep their referenced task enabled.

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'private.lesson_verification_capabilities'::regclass
      and conname = 'lesson_verification_capabilities_task_version_fk'
  ) then
    alter table private.lesson_verification_capabilities
      add constraint lesson_verification_capabilities_task_version_fk
      foreign key (lesson_id, task_version)
      references private.lesson_task_catalog (lesson_id, task_version);
  end if;
end
$$;

create or replace function private.validate_lesson_verification_capability()
returns trigger
language plpgsql
security definer set search_path = private, pg_catalog
as $$
begin
  if new.verification_mode = 'server_verified_move'
    and new.enabled
    and not exists (
      select 1
      from private.lesson_task_catalog
      where lesson_id = new.lesson_id
        and task_version = new.task_version
        and task_mode = 'move_sequence'
        and enabled
    ) then
    raise exception 'Enabled verified lesson capability requires an enabled move-sequence task';
  end if;
  return new;
end
$$;

revoke all on function private.validate_lesson_verification_capability() from public, anon, authenticated;

drop trigger if exists lesson_verification_capability_task_guard
  on private.lesson_verification_capabilities;
create trigger lesson_verification_capability_task_guard
before insert or update on private.lesson_verification_capabilities
for each row execute function private.validate_lesson_verification_capability();
