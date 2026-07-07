-- Cloud-sync metadata: one row per user tracking the latest snapshot revision.
--
-- The actual state bundle (localStorage + IndexedDB, serialized by the app's
-- exportBundle) lives in the private `sync` Storage bucket at
-- `<uid>/<revision>.json`. This table holds only the small metadata needed for
-- last-write-wins convergence: a monotonic `revision` used as a compare-and-swap
-- token, plus a checksum and a pointer to the current object.
--
-- Push is done through sync_push() which does an atomic CAS so two devices can't
-- silently clobber each other — a stale push returns null and the client pulls.

create table if not exists public.user_sync (
  user_id          uuid primary key references auth.users on delete cascade,
  revision         bigint not null default 0,
  updated_at       timestamptz not null default now(),
  device_id        text,
  includes_secrets boolean not null default false,
  storage_path     text,
  checksum         text,
  bundle_version   int
);

alter table public.user_sync enable row level security;

drop policy if exists "Users read their own sync row" on public.user_sync;
create policy "Users read their own sync row"
  on public.user_sync for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their own sync row" on public.user_sync;
create policy "Users insert their own sync row"
  on public.user_sync for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update their own sync row" on public.user_sync;
create policy "Users update their own sync row"
  on public.user_sync for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Clients read metadata directly (pullMeta); writes go only through sync_push().
grant select on table public.user_sync to authenticated;

-- Compare-and-swap push. SECURITY DEFINER so callers don't need direct INSERT/UPDATE
-- grants (which would also let them bypass CAS via a raw upsert). Authorization is
-- enforced inside the function via auth.uid(). Returns the new revision, or NULL
-- when p_expected doesn't match the current server revision (conflict — another
-- device pushed first; the client should pull and retry).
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

  -- No row returned means the ON CONFLICT WHERE failed (server revision moved past
  -- p_expected). The fresh-insert path only fires when no row existed yet.
  return v_new;
end;
$$;

revoke all on function public.sync_push(bigint, text, text, text, boolean, int) from public;
grant execute on function public.sync_push(bigint, text, text, text, boolean, int) to authenticated;
