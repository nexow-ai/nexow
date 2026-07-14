-- Cloud-default per-entity storage (the replacement for snapshot sync).
--
-- One generic replicated-document table instead of a table per entity: every durable
-- client entity (workspace tree, screens, widgets, library entries, groups, links,
-- widget state, thumbnails, usage events, settings keys, themes, agents, copilot
-- threads, connection metadata) is one row keyed (user_id, collection, doc_id) with a
-- jsonb payload. One table means one RLS story, one realtime subscription per user,
-- and — because PostgREST upserts an array in a single statement — multi-doc client
-- mutations (a widget delete cascading into links/state/thumbnail tombstones) commit
-- atomically.
--
-- Deletions are TOMBSTONES (deleted = true, data = null), not row deletes:
--  * postgres_changes cannot filter DELETE events by user_id, and delete payloads
--    carry only replica-identity columns — tombstoned UPDATEs keep one uniform event
--    shape the client already handles.
--  * offline devices catching up via the updated_at watermark see deletions as
--    ordinary rows instead of needing a separate "what vanished?" reconciliation.
-- Tombstones are compacted by user_docs_wipe (full wipe) and can be GC'd later by a
-- server sweep; they carry no payload so the cost is one slim row.
--
-- updated_at is SERVER clock via trigger (never client-supplied): it is the LWW
-- authority and the catch-up watermark, so client clock skew must not be able to
-- push a stale write "into the future" or hide a fresh one from the watermark.

create table if not exists public.user_docs (
  user_id     uuid not null references auth.users on delete cascade,
  collection  text not null,
  doc_id      text not null,
  -- The entity payload; null when deleted (tombstone).
  data        jsonb,
  deleted     boolean not null default false,
  -- Writer's device:tab id — echo suppression for the writer's own realtime events.
  origin      text,
  updated_at  timestamptz not null default now(),
  primary key (user_id, collection, doc_id),
  -- A live row must carry a payload; a tombstone must not.
  constraint user_docs_payload_matches_deleted
    check ((deleted and data is null) or (not deleted and data is not null))
);

-- Watermark catch-up after a realtime gap: fetch rows where updated_at > watermark.
create index if not exists user_docs_user_updated_idx
  on public.user_docs (user_id, updated_at);

alter table public.user_docs enable row level security;

-- Owner-only on every verb. The owner-only SELECT policy is also what scopes
-- realtime delivery (0035 precedent): the publication only pushes a user their
-- own rows.
drop policy if exists "Users read their own docs" on public.user_docs;
create policy "Users read their own docs"
  on public.user_docs for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their own docs" on public.user_docs;
create policy "Users insert their own docs"
  on public.user_docs for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update their own docs" on public.user_docs;
create policy "Users update their own docs"
  on public.user_docs for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete their own docs" on public.user_docs;
create policy "Users delete their own docs"
  on public.user_docs for delete
  using ((select auth.uid()) = user_id);

-- Explicit grants: newer Supabase projects do not auto-grant to authenticated, and a
-- missing grant surfaces as an opaque 42501 despite correct RLS (the 0017 lesson).
grant select, insert, update, delete on table public.user_docs to authenticated;
grant select, insert, update, delete on table public.user_docs to service_role;

-- Server-clock updated_at on every write, regardless of what the client sent.
create or replace function public.user_docs_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists user_docs_touch on public.user_docs;
create trigger user_docs_touch
  before insert or update on public.user_docs
  for each row execute function public.user_docs_touch();

-- Realtime: notify-then-fetch (payloads are advisory — widget records can exceed the
-- ~1MB postgres_changes record cap, so the client refetches rows over HTTPS on every
-- event). Guarded add, mirroring 0035/0019 — 0037's bare `alter publication` is the
-- anti-pattern (errors on re-run / bare Postgres).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_docs'
  ) then
    alter publication supabase_realtime add table public.user_docs;
  end if;
end $$;

-- ---------------------------------------------------------------------------------
-- Encrypted secrets vault (cloud mode): connector API keys + the BYOK Anthropic key,
-- one row per secret. Generalizes the snapshot-blob vault (0011 sync_credentials)
-- to per-entity rows, modeled on bot_connections (0010): ciphertext is AES-GCM under
-- the NUXT_SECRETS_KEY-derived key (server/utils/secretBox.ts); INSERT/UPDATE happen
-- ONLY via auth-gated Nitro routes running the service role, which encrypt server-side
-- — plaintext never round-trips through a client-writable path. The owner may LIST
-- (ciphertext is opaque) and DELETE (disconnect / privacy-mode activation).
--
-- key_version is baked in from day one: NUXT_SECRETS_KEY is a single symmetric root
-- shared with bot_connections and rotating it without a version column would brick
-- every existing row (the 0011 design has no rotation path — don't repeat that).
-- ---------------------------------------------------------------------------------

create table if not exists public.user_secrets (
  user_id     uuid not null references auth.users on delete cascade,
  -- 'connection:<connectionId>' for venue credentials, 'anthropic' for the BYOK key.
  name        text not null,
  ciphertext  text not null,
  iv          text not null,
  key_version int  not null default 1,
  updated_at  timestamptz not null default now(),
  primary key (user_id, name)
);

alter table public.user_secrets enable row level security;

drop policy if exists "Users read their own secrets" on public.user_secrets;
create policy "Users read their own secrets"
  on public.user_secrets for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users delete their own secrets" on public.user_secrets;
create policy "Users delete their own secrets"
  on public.user_secrets for delete
  using ((select auth.uid()) = user_id);

grant select, delete on table public.user_secrets to authenticated;
grant select, insert, update, delete on table public.user_secrets to service_role;

-- ---------------------------------------------------------------------------------
-- Storage mode: 'cloud' (default — everything above) or 'local' (privacy mode: data
-- lives only on the user's device; the cloud holds nothing). Lives on profiles so any
-- signed-in device learns the mode before deciding which storage driver to boot.
-- ---------------------------------------------------------------------------------

alter table public.profiles
  add column if not exists storage_mode text not null default 'cloud'
  check (storage_mode in ('cloud', 'local'));

-- ---------------------------------------------------------------------------------
-- Privacy-mode activation: wipe the caller's cloud copy in one call. SECURITY DEFINER
-- because it also clears LEGACY snapshot-sync rows (user_sync is SELECT-only to
-- authenticated with no delete policy — a client-side delete silently affects 0 rows).
-- Storage bucket objects are removed client-side (owner delete policy exists there).
-- ---------------------------------------------------------------------------------

create or replace function public.user_docs_wipe()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  delete from public.user_docs where user_id = v_uid;
  delete from public.user_secrets where user_id = v_uid;
  -- Legacy snapshot-sync leftovers (kept read-only for migration; a privacy-mode user
  -- explicitly wants nothing of theirs in the cloud).
  delete from public.sync_credentials where user_id = v_uid;
  delete from public.user_sync where user_id = v_uid;
end;
$$;

revoke execute on function public.user_docs_wipe() from public, anon;
grant execute on function public.user_docs_wipe() to authenticated;
