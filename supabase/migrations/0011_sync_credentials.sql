-- Encrypted credential vault for cloud sync.
--
-- Before this, "Sync credentials" put the user's API keys + connector credentials
-- into the sync snapshot as PLAINTEXT inside the `sync` Storage bucket blob. This
-- moves them out: the snapshot now carries only an opaque UUID reference, and the
-- actual credentials live here as AES-GCM ciphertext (server/utils/secretBox.ts, key
-- in the NUXT_SECRETS_KEY env secret — never in the DB). A DB/bucket breach yields
-- only ciphertext. Mirrors the bot_connections vault (0010); reuses the same secretBox.
--
-- Trust model: this is the same server-decryptable model bots already use — the
-- operator CAN technically decrypt (needed so another device can restore via the
-- open route). It is a deliberate, opt-in exception to the local-first invariant,
-- surfaced to the user by the "Sync credentials" confirmation. It is a strict at-rest
-- improvement over the previous plaintext-in-a-blob storage.

create table if not exists public.sync_credentials (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users on delete cascade,
  -- AES-GCM ciphertext + iv of the JSON credential payload ({connections, secrets}).
  ciphertext  text not null,
  iv          text not null,
  created_at  timestamptz not null default now()
);

alter table public.sync_credentials enable row level security;

-- Owner may LIST (ids only in practice; ciphertext is encrypted, so exposure is
-- harmless) so the client can prune superseded rows, and DELETE (prune / disconnect).
-- INSERT happens ONLY via the seal route with the service role, which encrypts
-- server-side — raw credentials never round-trip through a client-writable path. No
-- UPDATE: a changed credential is a fresh insert + a prune of the old row.
drop policy if exists "Users read their own sync credentials" on public.sync_credentials;
create policy "Users read their own sync credentials"
  on public.sync_credentials for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users delete their own sync credentials" on public.sync_credentials;
create policy "Users delete their own sync credentials"
  on public.sync_credentials for delete
  using ((select auth.uid()) = user_id);

grant select, delete on table public.sync_credentials to authenticated;

create index if not exists sync_credentials_user_idx
  on public.sync_credentials (user_id, created_at desc);
