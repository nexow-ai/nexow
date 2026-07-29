-- Devices: the account's own session ledger (Settings → Devices).
--
-- Until now an account could be signed in on any number of browsers and there was
-- no way to SEE that, let alone end one. Supabase issues a session per sign-in and
-- GoTrue exposes no per-session admin API (only /logout with scope
-- local|others|global — see internal/api/logout.go), so a per-device revoke has to
-- be modelled by the application. That is what these three tables are:
--
--   * user_devices      — one row per (account, device), keyed by the SAME stable
--                         browser id the sync outbox already mints
--                         (localStorage 'nexow-sync-device'). Holds what the device
--                         is (platform / browser), where it last connected from
--                         (IP + coarse geo) and whether it has been revoked.
--   * user_device_logins— append-only, bounded login history per device: when a
--                         session started or resumed, from which IP and where.
--   * user_ip_blocks    — per-account IP / CIDR deny list, enforced server-side on
--                         every device heartbeat.
--
-- Trust model. Every column here is derived SERVER-side from the request (IP from
-- the edge headers, geo from the CDN) except the user-agent hints, which are
-- self-reported and only ever rendered as a label. Rows are written exclusively by
-- service-role server code (/api/devices/*); clients get owner-scoped SELECT, which
-- is also what scopes the realtime feed. That feed is the revoke channel: a device
-- whose row flips to revoked sees its OWN update land and signs itself out, and the
-- Devices tab on every other device updates live without polling.
--
-- Revocation is deliberately two-layered, because one layer alone would lie:
--   1. `revoked_at` here — instant (realtime), survives the device being offline
--      (the heartbeat refuses at next boot), and is what the UI reflects.
--   2. The real token kill — supabase.auth.signOut(), run BY the revoked device
--      when it sees (1), or by the current device with scope:'others' for the
--      "sign out everywhere else" button.
-- (1) without (2) would leave a refresh token alive on a device that never comes
-- back; (2) without (1) is all-or-nothing. Together they cover both.

-- ── user_devices ─────────────────────────────────────────────────────────────

create table if not exists public.user_devices (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users on delete cascade,
  -- The browser's stable local id. Shared with the sync outbox's origin id so one
  -- physical browser profile is ONE device across both features.
  device_key       text not null,
  -- Self-reported client hints, normalized client-side (app/devices/userAgent.ts).
  platform         text,   -- 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'chromeos' | 'unknown'
  device_type      text,   -- 'desktop' | 'mobile' | 'tablet' | 'unknown'
  os_version       text,
  browser          text,
  browser_version  text,
  user_agent       text,
  -- Where it last connected FROM (server-derived).
  last_ip          text,
  last_city        text,
  last_region      text,
  last_country     text,
  last_country_code text,
  last_latitude    double precision,
  last_longitude   double precision,
  last_timezone    text,
  last_org         text,
  first_seen_at    timestamptz not null default now(),
  -- Advanced by every heartbeat: "connected N minutes ago" when the device is not
  -- currently present on the realtime channel.
  last_seen_at     timestamptz not null default now(),
  -- Advanced only when a NEW session is observed (or a long gap) — the number the
  -- UI shows as "last login".
  last_login_at    timestamptz not null default now(),
  login_count      integer not null default 1,
  -- Ended from the Devices tab (or automatically, when its IP was blocked).
  revoked_at       timestamptz,
  revoked_reason   text
    check (revoked_reason is null or revoked_reason in ('user', 'ip_blocked', 'others')),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (user_id, device_key)
);

comment on table public.user_devices is
  'One row per (account, browser) for Settings → Devices. Written by service-role /api/devices/* only; owners read. revoked_at is the app-level session kill the realtime feed delivers.';

create index if not exists user_devices_user_idx
  on public.user_devices (user_id, last_seen_at desc);

alter table public.user_devices enable row level security;

-- Owner READ only. Every mutation goes through /api/devices/* (service role) so the
-- server-derived columns stay server-derived — a client that could UPDATE its own
-- row could rewrite the IP and location history the security surface is built on,
-- or clear its own revocation. The SELECT policy also scopes the realtime feed.
drop policy if exists "Users read their own devices" on public.user_devices;
create policy "Users read their own devices"
  on public.user_devices for select
  using ((select auth.uid()) = user_id);

-- Explicit grants (the 0017 lesson: a missing grant is an opaque 42501).
grant select on table public.user_devices to authenticated;
grant select, insert, update, delete on table public.user_devices to service_role;

drop trigger if exists user_devices_touch on public.user_devices;
create trigger user_devices_touch
  before insert or update on public.user_devices
  for each row execute function public.user_docs_touch();

-- ── user_device_logins ───────────────────────────────────────────────────────

create table if not exists public.user_device_logins (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users on delete cascade,
  device_id     uuid not null references public.user_devices (id) on delete cascade,
  occurred_at   timestamptz not null default now(),
  -- 'login'   — a session id we had not seen on this device before
  -- 'resume'  — same session, but the device had been away long enough to be worth
  --             a history entry (a laptop reopened the next morning)
  -- 'blocked' — a connection attempt REFUSED because its IP is on the deny list.
  --             Recorded on purpose: "nothing happened" is the wrong answer when
  --             someone is being kept out.
  kind          text not null default 'login'
    check (kind in ('login', 'resume', 'blocked')),
  ip            text,
  city          text,
  region        text,
  country       text,
  country_code  text,
  latitude      double precision,
  longitude     double precision,
  timezone      text,
  org           text,
  user_agent    text,
  -- The GoTrue session id from the caller's JWT (`session_id` claim), when present.
  -- What makes "a new sign-in" distinguishable from "the same session, still alive".
  session_id    text
);

comment on table public.user_device_logins is
  'Bounded per-device login history (newest 25 kept by trigger). Append-only from the owner''s perspective — written by service role, read by the owner.';

create index if not exists user_device_logins_device_idx
  on public.user_device_logins (device_id, occurred_at desc);

create index if not exists user_device_logins_user_idx
  on public.user_device_logins (user_id, occurred_at desc);

alter table public.user_device_logins enable row level security;

drop policy if exists "Users read their own device logins" on public.user_device_logins;
create policy "Users read their own device logins"
  on public.user_device_logins for select
  using ((select auth.uid()) = user_id);

grant select on table public.user_device_logins to authenticated;
grant select, insert, delete on table public.user_device_logins to service_role;

-- Bounded history, like workspace_layout_history (0083): a device that reconnects
-- daily for a year must not accumulate 365 rows nobody will ever scroll to. Keep
-- the newest 25 per device — enough to answer "was that me last Tuesday?".
--
-- security definer: the trimming runs on the server's insert, and the function's
-- owner owns the table, so it works regardless of the caller's RLS.
create or replace function public.trim_device_logins()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.user_device_logins l
   where l.device_id = new.device_id
     and l.id not in (
       select k.id from public.user_device_logins k
        where k.device_id = new.device_id
        order by k.occurred_at desc, k.id desc
        limit 25
     );
  return null;
end;
$$;

drop trigger if exists user_device_logins_trim on public.user_device_logins;
create trigger user_device_logins_trim
  after insert on public.user_device_logins
  for each row execute function public.trim_device_logins();

-- ── user_ip_blocks ───────────────────────────────────────────────────────────

create table if not exists public.user_ip_blocks (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users on delete cascade,
  -- An exact address ('203.0.113.9', '2001:db8::1') or a CIDR range
  -- ('203.0.113.0/24'). Stored as text, not inet: the matcher (server/utils/ipBlocks.ts)
  -- is pure TypeScript so it can be unit-tested and run in the request path without
  -- a round trip, and text keeps a malformed legacy value from erroring the whole read.
  ip         text not null,
  note       text,
  created_at timestamptz not null default now(),
  unique (user_id, ip)
);

comment on table public.user_ip_blocks is
  'Per-account IP/CIDR deny list. Enforced server-side by /api/devices/heartbeat: a matching device is refused and revoked.';

create index if not exists user_ip_blocks_user_idx
  on public.user_ip_blocks (user_id);

alter table public.user_ip_blocks enable row level security;

drop policy if exists "Users read their own ip blocks" on public.user_ip_blocks;
create policy "Users read their own ip blocks"
  on public.user_ip_blocks for select
  using ((select auth.uid()) = user_id);

grant select on table public.user_ip_blocks to authenticated;
grant select, insert, delete on table public.user_ip_blocks to service_role;

-- ── realtime ─────────────────────────────────────────────────────────────────

-- Both tables the UI renders live. user_devices carries the revoke signal to the
-- device being revoked; user_ip_blocks keeps the deny list identical on every
-- surface the account has open.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_devices'
  ) then
    alter publication supabase_realtime add table public.user_devices;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_ip_blocks'
  ) then
    alter publication supabase_realtime add table public.user_ip_blocks;
  end if;
end $$;

-- A DELETE ships only the REPLICA IDENTITY columns — the primary key by default,
-- which is not enough to evaluate either the subscription's `user_id=eq.<uid>`
-- filter or the owner SELECT policy. Without FULL, "remove this device" and
-- "unblock this IP" would simply never disappear from the account's other screens
-- (the 0084 lesson, same shape). Both tables are tiny and low-churn — a heartbeat
-- every few minutes, a block added by hand — so the extra WAL is immaterial.
alter table public.user_devices replica identity full;
alter table public.user_ip_blocks replica identity full;
