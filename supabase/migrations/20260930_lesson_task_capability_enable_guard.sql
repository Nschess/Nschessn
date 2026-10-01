-- Forward-only integrity guard for the verified lesson capability/task pair.
-- 20260928 protected capability writes, but a later private task update could
-- otherwise disable or change a task while its capability stayed enabled.

do $$
begin
  if exists (
    select 1
    from private.lesson_verification_capabilities capability
    where capability.verification_mode = 'server_verified_move'
      and capability.enabled
      and not exists (
        select 1
        from private.lesson_task_catalog task
        where task.lesson_id = capability.lesson_id
          and task.task_version = capability.task_version
          and task.task_mode = 'move_sequence'
          and task.enabled
      )
  ) then
    raise exception 'Cannot install lesson task guard while an enabled verified capability lacks an enabled move-sequence task';
  end if;
end
$$;

create or replace function private.validate_lesson_task_catalog_capability()
returns trigger
language plpgsql
security definer set search_path = private, pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    if exists (
      select 1
      from private.lesson_verification_capabilities
      where lesson_id = old.lesson_id
        and task_version = old.task_version
        and verification_mode = 'server_verified_move'
        and enabled
    ) then
      raise exception 'Enabled verified lesson capability requires its task catalog row';
    end if;
    return old;
  end if;

  if (not new.enabled or new.task_mode <> 'move_sequence')
    and exists (
      select 1
      from private.lesson_verification_capabilities
      where lesson_id = old.lesson_id
        and task_version = old.task_version
        and verification_mode = 'server_verified_move'
        and enabled
    ) then
    raise exception 'Enabled verified lesson capability requires an enabled move-sequence task';
  end if;
  return new;
end
$$;

revoke all on function private.validate_lesson_task_catalog_capability() from public, anon, authenticated;

drop trigger if exists lesson_task_catalog_capability_guard
  on private.lesson_task_catalog;
create trigger lesson_task_catalog_capability_guard
before update or delete on private.lesson_task_catalog
for each row execute function private.validate_lesson_task_catalog_capability();
