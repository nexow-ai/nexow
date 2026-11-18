-- Google account link for the Gmail / Google Calendar "Fast Connectors".
--
-- One row per Nexow user. The OAuth code exchange happens server-side with a
-- Nexow-owned Google client, so the refresh/access tokens live ONLY here, as
-- AES-GCM ciphertext (server/utils/secretBox, key = NUXT_SECRETS_KEY) — never in
-- the browser and never in plaintext. RLS is on with NO policies: nothing but
-- the service role reaches the table (service_role is least-privilege on hosted,
-- see 0207, so it is granted explicitly below).

create table if not exists public.google_accounts (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  -- Granted OAuth scopes (full URLs), as returned by Google's tokeninfo.
  scopes      text[] not null default '{}',
  refresh_ct  text not null,
  refresh_iv  text not null,
  access_ct   text,
  access_iv   text,
  expires_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.google_accounts enable row level security;

revoke all on table public.google_accounts from anon, authenticated;
grant select, insert, update, delete on table public.google_accounts to service_role;
