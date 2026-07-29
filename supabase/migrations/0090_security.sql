-- Settings → Security: two-factor recovery, the security activity log, and the
-- per-account security policy the premium controls write.
--
-- Three tables, each answering a question 0086 (Devices) left open:
--
--   * user_mfa_recovery_codes — Supabase issues TOTP factors but no recovery
--       codes. Without them "I lost my phone" is an unrecoverable account, which
--       is why so many people never turn 2FA on. Codes are stored as SHA-256
--       hashes (single-use, marked used rather than deleted so the activity log
--       can say one was spent) and a code does NOT grant a session: it authorizes
--       REMOVING the factor, taking the account back to password-only. That is the
--       only honest thing a static string can buy — anything stronger would just
--       be a second password with the security of a sticky note.
--
--   * user_security_events — the account's security activity log: sign-ins from
--       new devices and new countries, refused connections, 2FA and password
--       changes, revocations. Bounded per account by a trim trigger, exactly like
--       user_device_logins. Written by service-role server code only; the owner
--       reads it, and the realtime feed turns a new row into a live alert on every
--       screen the account has open. This is the SUPPORTER feature — the writer
--       checks entitlement before inserting, so a free account stores nothing
--       rather than accruing a log it cannot see.
--
--   * user_security_policy — one row per account holding the settings the two
--       premium controls own: `alerts_enabled` (Supporter) and
--       `allowed_countries` (Sponsor's location guard). Owner-readable so the UI
--       renders live; service-role-written so the server is the only thing that
--       can widen a guard — a client that could UPDATE its own policy row could
--       simply switch the guard off, which is precisely what an intruder would do
--       with a stolen session.
--
-- Trust model, same seam as 0086: everything a client sends is a request, never a
-- fact. Country codes are validated against ISO-3166-1 alpha-2 shape server-side;
-- the country a connection is IN comes from the CDN, never from the browser.

-- ── user_mfa_recovery_codes ──────────────────────────────────────────────────

create table if not exists public.user_mfa_recovery_codes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users on delete cascade,
  -- Lowercase hex SHA-256 of the normalized code (uppercase, no dashes). The
  -- plaintext is shown to the user exactly once, at generation, and never stored.
  code_hash   text not null,
  -- Which batch this belongs to. Generating a new set retires the old one wholesale,
  -- and the UI can say "8 of 10 unused, created on <date>" without a second table.
  batch_id    uuid not null,
  created_at  timestamptz not null default now(),
  used_at     timestamptz,
  unique (user_id, code_hash)
);

comment on table public.user_mfa_recovery_codes is
  'Hashed single-use recovery codes. Spending one authorizes REMOVING the account''s TOTP factors (via /api/auth/mfa/recover) — never a session.';

create index if not exists user_mfa_recovery_codes_user_idx
  on public.user_mfa_recovery_codes (user_id, used_at);

alter table public.user_mfa_recovery_codes enable row level security;

-- Owners may read the BOOKKEEPING (how many are left, when the batch was made) —
-- the hash column is useless to them and to an attacker alike, since a hash can't
-- be replayed against /api/auth/mfa/recover without the preimage. No client write
-- policy at all: generation and consumption are service-role only, so the codes
-- can be issued with server entropy and spent under a server-side rate limit.
drop policy if exists "Users read their own recovery codes" on public.user_mfa_recovery_codes;
create policy "Users read their own recovery codes"
  on public.user_mfa_recovery_codes for select
  using ((select auth.uid()) = user_id);

grant select on table public.user_mfa_recovery_codes to authenticated;
grant select, insert, update, delete on table public.user_mfa_recovery_codes to service_role;

-- ── user_security_events ─────────────────────────────────────────────────────

create table if not exists public.user_security_events (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users on delete cascade,
  occurred_at  timestamptz not null default now(),
  -- Kept as a closed set so the UI can translate every value and an unknown kind
  -- is a migration bug rather than an untranslated string in a security panel.
  kind         text not null check (kind in (
    'new_device',        -- a device_key this account had never checked in with
    'new_location',      -- a known device connecting from a new country
    'blocked_ip',        -- a connection refused by the IP deny list
    'blocked_country',   -- a connection refused by the location guard (Sponsor)
    'device_revoked',    -- a session ended from the Devices tab
    'mfa_enabled',
    'mfa_disabled',
    'mfa_recovered',     -- a recovery code was spent to remove the factors
    'recovery_generated',
    'password_changed',
    'policy_changed'     -- the security policy (alerts / trusted countries) changed
  )),
  -- Severity drives the colour and whether the client raises a toast. 'critical'
  -- is reserved for things nobody should ever see without having done them.
  severity     text not null default 'info' check (severity in ('info', 'warning', 'critical')),
  -- Server-derived context for the timeline row. Never accepted from the client.
  ip           text,
  city         text,
  country      text,
  country_code text,
  -- A short label for the subject ("Chrome on macOS", "203.0.113.0/24"). Already
  -- clamped by the writer; rendered as text, never as markup.
  subject      text,
  device_id    uuid references public.user_devices (id) on delete set null
);

comment on table public.user_security_events is
  'Bounded per-account security activity log (newest 100 kept by trigger). Written by service role for entitled (Supporter+) accounts only; owners read, and the realtime feed makes new rows live alerts.';

create index if not exists user_security_events_user_idx
  on public.user_security_events (user_id, occurred_at desc);

alter table public.user_security_events enable row level security;

drop policy if exists "Users read their own security events" on public.user_security_events;
create policy "Users read their own security events"
  on public.user_security_events for select
  using ((select auth.uid()) = user_id);

grant select on table public.user_security_events to authenticated;
grant select, insert, delete on table public.user_security_events to service_role;

-- Bounded history, the user_device_logins (0086) pattern: an account that signs in
-- from a new café every week must not accumulate an unbounded log. 100 rows is
-- roughly a year of ordinary activity and still one screen of scrolling.
create or replace function public.trim_security_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.user_security_events e
   where e.user_id = new.user_id
     and e.id not in (
       select k.id from public.user_security_events k
        where k.user_id = new.user_id
        order by k.occurred_at desc, k.id desc
        limit 100
     );
  return null;
end;
$$;

drop trigger if exists user_security_events_trim on public.user_security_events;
create trigger user_security_events_trim
  after insert on public.user_security_events
  for each row execute function public.trim_security_events();

-- ── user_security_policy ─────────────────────────────────────────────────────

create table if not exists public.user_security_policy (
  user_id           uuid primary key references auth.users on delete cascade,
  -- Supporter: record security events and raise them live. Default false — the
  -- log only starts when someone turns it on, so we never store activity for an
  -- account that never asked for it.
  alerts_enabled    boolean not null default false,
  -- Sponsor: ISO-3166-1 alpha-2 codes a session may connect from. Empty array =
  -- guard OFF (allow everywhere). Never null, so the enforcement path can read
  -- `length = 0` as "off" without a tri-state.
  allowed_countries text[] not null default '{}',
  -- Sponsor: refuse the cloud secrets vault to a session that has not cleared the
  -- account's second factor, even though the session itself is valid. A stolen
  -- password (or a stolen refresh token) then cannot read stored API keys.
  require_mfa_for_vault boolean not null default false,
  updated_at        timestamptz not null default now()
);

comment on table public.user_security_policy is
  'Per-account security policy for the premium controls: alerts_enabled (Supporter), allowed_countries + require_mfa_for_vault (Sponsor). Service-role-written so a client with a stolen session cannot widen its own guard.';

alter table public.user_security_policy enable row level security;

drop policy if exists "Users read their own security policy" on public.user_security_policy;
create policy "Users read their own security policy"
  on public.user_security_policy for select
  using ((select auth.uid()) = user_id);

grant select on table public.user_security_policy to authenticated;
grant select, insert, update, delete on table public.user_security_policy to service_role;

-- ── realtime ─────────────────────────────────────────────────────────────────

-- Events carry the alert to every open screen (that IS the feature); the policy
-- row keeps the toggles identical across devices, the same reason 0086 publishes
-- user_ip_blocks.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_security_events'
  ) then
    alter publication supabase_realtime add table public.user_security_events;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_security_policy'
  ) then
    alter publication supabase_realtime add table public.user_security_policy;
  end if;
end $$;

-- The 0084/0086 lesson: a DELETE ships only the REPLICA IDENTITY columns, and the
-- primary key alone can't satisfy either the `user_id=eq.<uid>` subscription filter
-- or the owner SELECT policy. Without FULL, "clear the log" would never disappear
-- from the account's other screens. Both tables are tiny and low-churn.
alter table public.user_security_events replica identity full;
alter table public.user_security_policy replica identity full;
