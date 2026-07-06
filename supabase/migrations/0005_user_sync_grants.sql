-- Fix "permission denied for table user_sync" on existing projects that already
-- applied 0004 without table grants. Safe to re-run.

grant select on table public.user_sync to authenticated;

create or replace function public.sync_push(
  p_expected         bigint,
  p_path             text,
  p_checksum         text,
  p_device           text,
  p_includes_secrets boolean,
  p_bundle_version   int
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_new bigint;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  insert into public.user_sync as s
    (user_id, revision, updated_at, device_id, includes_secrets, storage_path, checksum, bundle_version)
  values
    (v_uid, 1, now(), p_device, p_includes_secrets, p_path, p_checksum, p_bundle_version)
  on conflict (user_id) do update
    set revision         = s.revision + 1,
        updated_at       = now(),
        device_id        = excluded.device_id,
        includes_secrets = excluded.includes_secrets,
        storage_path     = excluded.storage_path,
        checksum         = excluded.checksum,
        bundle_version   = excluded.bundle_version
    where s.revision = p_expected
  returning revision into v_new;

  return v_new;
end;
$$;

revoke all on function public.sync_push(bigint, text, text, text, boolean, int) from public;
grant execute on function public.sync_push(bigint, text, text, text, boolean, int) to authenticated;

drop policy if exists "Users update their own sync row" on public.user_sync;
create policy "Users update their own sync row"
  on public.user_sync for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
