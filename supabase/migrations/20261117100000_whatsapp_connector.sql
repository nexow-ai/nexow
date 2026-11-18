-- WhatsApp "Fast Connector": the user scans a QR with their phone, like WhatsApp Web
-- (unofficial multi-device protocol through Baileys, no Meta app or token). The
-- socket lives in workers/whatsapp (a Cloudflare Container, one instance); it keeps
-- the linked device's Signal keys here and stores the chats/messages it sees so the
-- Nexow server can serve them to widgets and the Copilot without holding a socket.
--
-- Everything is server-only: RLS on with NO policies, service_role granted
-- explicitly (least-privilege on hosted, see 0207). Reads reach the browser only
-- through /api/connections/whatsapp, which authenticates the owner.

-- The linked number (one per user). Present only while linked.
create table if not exists public.whatsapp_links (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  phone      text not null default '',
  name       text not null default '',
  linked_at  timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Signal keys and credentials of the linked device (type 'creds' holds the creds).
create table if not exists public.whatsapp_web_keys (
  user_id uuid not null references auth.users (id) on delete cascade,
  type    text not null,
  id      text not null,
  value   jsonb not null,
  primary key (user_id, type, id)
);

-- One process per linked device. Two sockets on the same link replace each other in
-- a loop and can corrupt its Signal keys: a rollout or two workers must never overlap.
-- The holder renews its lease; another process takes it only once it expired.
create table if not exists public.whatsapp_web_leases (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  owner      text not null,
  expires_at timestamptz not null
);

create table if not exists public.whatsapp_chats (
  user_id         uuid not null references auth.users (id) on delete cascade,
  wa_id           text not null,            -- phone number (people) or group id, no '+'
  name            text not null default '',
  is_group        boolean not null default false,
  last_message_at timestamptz,
  last_preview    text not null default '',
  primary key (user_id, wa_id)
);
create index if not exists whatsapp_chats_recent on public.whatsapp_chats (user_id, last_message_at desc);

create table if not exists public.whatsapp_messages (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  wa_id      text not null,
  wamid      text not null,
  from_me    boolean not null,
  author     text not null default '',      -- group sender's number
  author_name text not null default '',
  type       text not null default 'text',
  body       text not null default '',
  status     text,                          -- sent | delivered | read | failed (own messages)
  sent_at    timestamptz not null,
  unique (user_id, wamid)
);
create index if not exists whatsapp_messages_chat on public.whatsapp_messages (user_id, wa_id, sent_at desc);

alter table public.whatsapp_links enable row level security;
alter table public.whatsapp_web_keys enable row level security;
alter table public.whatsapp_web_leases enable row level security;
alter table public.whatsapp_chats enable row level security;
alter table public.whatsapp_messages enable row level security;

revoke all on table public.whatsapp_links, public.whatsapp_web_keys, public.whatsapp_web_leases,
  public.whatsapp_chats, public.whatsapp_messages from anon, authenticated;
grant select, insert, update, delete on table public.whatsapp_links, public.whatsapp_web_keys,
  public.whatsapp_web_leases, public.whatsapp_chats, public.whatsapp_messages to service_role;
grant usage, select on sequence public.whatsapp_messages_id_seq to service_role;

-- True when `p_owner` holds the lease for the next `p_seconds` (new, renewed, or taken over after it expired).
create or replace function public.claim_whatsapp_web_lease(p_user uuid, p_owner text, p_seconds integer)
returns boolean
language sql security definer set search_path = ''
as $$
  with claimed as (
    insert into public.whatsapp_web_leases as l (user_id, owner, expires_at)
    values (p_user, p_owner, now() + make_interval(secs => p_seconds))
    on conflict (user_id) do update set owner = excluded.owner, expires_at = excluded.expires_at
      where l.owner = excluded.owner or l.expires_at < now()
    returning 1
  )
  select exists (select 1 from claimed);
$$;

-- Gives the lease up at once (shutdown), so the next process doesn't wait for it to expire.
create or replace function public.release_whatsapp_web_lease(p_user uuid, p_owner text)
returns void
language sql security definer set search_path = ''
as $$
  delete from public.whatsapp_web_leases where user_id = p_user and owner = p_owner;
$$;

revoke execute on function public.claim_whatsapp_web_lease(uuid, text, integer) from public, anon, authenticated;
revoke execute on function public.release_whatsapp_web_lease(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_whatsapp_web_lease(uuid, text, integer) to service_role;
grant execute on function public.release_whatsapp_web_lease(uuid, text) to service_role;
