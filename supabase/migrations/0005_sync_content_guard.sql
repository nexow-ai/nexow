-- Server-side content guard for cloud sync.
--
-- Companion to the client guards in app/composables/account/useSync.ts. The bug it
-- backstops: last-write-wins was decided purely by the monotonic `revision`, never
-- by content, so an EMPTY snapshot pushed by a device whose local state was
-- transiently empty (cleared storage, a fresh profile, an error state) would bump
-- the revision and then every other device auto-pulled the wipe.
--
-- We add a `has_content` flag to the metadata row and refuse, inside the CAS, to
-- let an empty push overwrite a non-empty snapshot. A rejected push returns NULL —
-- the same signal as a stale-revision conflict — so the client pulls the good
-- snapshot instead of clobbering it.

-- Existing rows default to `true`: assume any snapshot that already exists holds
-- real data, so it's protected until the next push reports otherwise.
alter table public.user_sync
  add column if not exists has_content boolean not null default true;

-- Replace sync_push with a version that takes p_has_content and enforces the guard.
-- p_has_content defaults to true so a not-yet-updated client (6-arg call) still
-- works and is simply treated as "has content" (the updated client always passes it).
drop function if exists public.sync_push(bigint, text, text, text, boolean, int);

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

  -- Content guard: never let an EMPTY snapshot overwrite a non-empty one. Treated
  -- as a conflict (return NULL) so the client pulls the good snapshot rather than
  -- wiping every device. A genuine "wipe everything" is intentionally not supported
  -- through auto-sync; it would need an explicit, separate path.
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

  -- No row returned means the ON CONFLICT WHERE failed (server revision moved past
  -- p_expected). The fresh-insert path only fires when no row existed yet.
  return v_new;
end;
$$;

revoke all on function public.sync_push(bigint, text, text, text, boolean, int, boolean) from public;
grant execute on function public.sync_push(bigint, text, text, text, boolean, int, boolean) to authenticated;
