-- One-time sign-in links for installed widget apps.
--
-- An installed widget runs on a sibling host (apps.nexow.ai), and an iPhone Home Screen app
-- does not share Safari's storage either, so neither can reuse the session of the Nexow tab
-- the install started from. A ticket carries it across: the signed-in app mints one, the new
-- context redeems it once, and redeeming yields an ordinary session through Supabase's own
-- magic-link verification. A second factor is still asked for afterwards, because that
-- session starts at aal1.
--
-- Only a sha256 of the ticket is stored, so a read of this table yields nothing redeemable.
-- A short lifetime and a single use (`consumed_at`) bound what a leaked link is worth, and each
-- ticket is tied to the session that made it, so signing out also ends its links.
--
-- Service role only. RLS is on with NO policies, and every privilege is revoked from the API
-- roles: a browser that could read or write this table could sign in as anyone.

create table if not exists public.widget_app_tickets (
  id          uuid primary key default gen_random_uuid(),
  token_hash  text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id     uuid not null references auth.users (id) on delete cascade,
  widget_id   text not null check (char_length(widget_id) between 6 and 128),
  kind        text not null check (kind in ('same-device', 'other-device', 'launch')),
  session_id  uuid not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  consumed_at timestamptz
);

alter table public.widget_app_tickets enable row level security;
-- No policies on purpose: with RLS on and none defined, no API role can touch a row.
revoke all on public.widget_app_tickets from public, anon, authenticated;
grant select, insert, update, delete on public.widget_app_tickets to service_role;

-- Issuing a ticket clears that account's dead ones, so this walks by owner and age.
create index if not exists widget_app_tickets_user_expiry_idx
  on public.widget_app_tickets (user_id, expires_at);

-- Whether a session still exists. "Sign out everywhere" and a password change go straight from
-- the browser to GoTrue, so no route of ours sees them to delete tickets at that moment. Redeem
-- asks here instead. `auth` isn't exposed through PostgREST, hence a function, and it answers
-- about any session, hence service role only.
create or replace function public.widget_app_session_alive(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.sessions where id = p_session);
$$;

revoke all on function public.widget_app_session_alive(uuid) from public, anon, authenticated;
grant execute on function public.widget_app_session_alive(uuid) to service_role;
