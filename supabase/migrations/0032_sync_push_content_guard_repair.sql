-- Repair: 0005_user_sync_grants (removed — duplicate version key) could overwrite
-- sync_push with the old 6-arg signature after 0005_sync_content_guard ran. This
-- idempotently restores the 7-arg content-guard version. Safe on fresh DBs too.

create or replace function public.sync_push(
  p_expected         bigint,
  p_path             text,
  p_checksum         text,
  p_device           text,
  p_includes_secrets boolean,
  p_bundle_version   int,
  p_has_content      boolean default true
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_new bigint;
  v_existing public.user_sync%rowtype;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select * into v_existing from public.user_sync where user_id = v_uid;

  if p_has_content = false
     and v_existing.user_id is not null
     and coalesce(v_existing.has_content, true) = true
     and v_existing.revision > 0 then
    return null;
  end if;

  insert into public.user_sync as s
    (user_id, revision, updated_at, device_id, includes_secrets, storage_path, checksum, bundle_version, has_content)
  values
    (v_uid, 1, now(), p_device, p_includes_secrets, p_path, p_checksum, p_bundle_version, p_has_content)
  on conflict (user_id) do update
    set revision         = s.revision + 1,
        updated_at       = now(),
        device_id        = excluded.device_id,
        includes_secrets = excluded.includes_secrets,
        storage_path     = excluded.storage_path,
        checksum         = excluded.checksum,
        bundle_version   = excluded.bundle_version,
        has_content      = excluded.has_content
    where s.revision = p_expected
  returning revision into v_new;

  return v_new;
end;
$$;

revoke all on function public.sync_push(bigint, text, text, text, boolean, int, boolean) from public;
grant execute on function public.sync_push(bigint, text, text, text, boolean, int, boolean) to authenticated;
