-- Tier-2 cloud brokers: encrypted broker credentials stored server-side so a server
-- bot can watch a REAL account with no browser tab open. This is the
-- deliberate, opt-in exception to the local-first invariant. Only AES-GCM ciphertext
-- is stored (server/utils/secretBox.ts, key in an env secret) — a DB breach yields
-- nothing usable. Read-only in v1: watching accounts, never placing orders.

create table if not exists public.bot_connections (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users on delete cascade,
  provider_id       text not null,
  label             text not null default '',
  environment       text,
  account_id        text,
  -- Non-secret extras only (never credentials), e.g. a sub-account label.
  meta              jsonb not null default '{}'::jsonb,
  -- AES-GCM ciphertext + iv of the JSON credentials blob.
  secret_ciphertext text not null,
  secret_iv         text not null,
  created_at        timestamptz not null default now(),

  constraint bot_connections_label_len check (char_length(label) <= 120)
);

alter table public.bot_connections enable row level security;

-- Owner may LIST (ciphertext is encrypted, so exposure is harmless) and DELETE
-- (disconnect). INSERT/UPDATE happen ONLY via the store route with the service role,
-- which encrypts server-side — the raw credentials never round-trip through a
-- client-writable path.
drop policy if exists "Users read their own cloud connections" on public.bot_connections;
create policy "Users read their own cloud connections"
  on public.bot_connections for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users delete their own cloud connections" on public.bot_connections;
create policy "Users delete their own cloud connections"
  on public.bot_connections for delete
  using ((select auth.uid()) = user_id);

grant select, delete on table public.bot_connections to authenticated;

create index if not exists bot_connections_user_idx
  on public.bot_connections (user_id, created_at desc);
