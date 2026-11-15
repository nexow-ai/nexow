-- What the web-embed routes remember: the shared list of sites that refuse to be
-- framed, and each widget's cloud-browser session.
--
-- web_embed_sites is SHARED across accounts: one row per host, written by
-- /api/embeds/web/check from this server's own reading of the site's frame-policy
-- headers, and by /api/embeds/web/remote-browser when a site turned a plain cloud
-- browser away and the residential proxy got through. A widget pointed at a host on
-- record as `blocked` starts in the cloud browser at once (and on the proxy when
-- `needs_proxy`), instead of mounting an iframe that can only fail. It holds hosts
-- and verdicts only, never who asked.
--
-- web_browser_sessions is PRIVATE: one row per (account, widget, key scope) naming
-- the Browserbase context that keeps that widget's cookies, logins and storage
-- between sessions, and the page it was last on. A context id opens someone's
-- signed-in sessions, so it lives here, server-side, and never in the widget itself
-- (not in its code or ctx.state, nothing a publish, install or collaboration copies).
-- `scope` separates contexts made with the platform key from ones made with the
-- caller's own Browserbase key, which live in their own Browserbase project.
--
-- Service role only. The routes read and write both through it after their own
-- checks (sign-in and plan for the session table); `anon` and `authenticated` get no
-- access at all. The code is fail-soft until this is applied: no table reads as "no
-- memory", and the browser still opens.

create table if not exists public.web_embed_sites (
  host         text primary key check (char_length(host) between 1 and 253),
  verdict      text check (verdict in ('blocked', 'framable', 'mixed')),
  block        jsonb,
  needs_proxy  boolean not null default false,
  checked_at   timestamptz,
  updated_at   timestamptz not null default now()
);

alter table public.web_embed_sites enable row level security;

revoke all on table public.web_embed_sites from anon, authenticated;
grant select, insert, update on table public.web_embed_sites to service_role;

create table if not exists public.web_browser_sessions (
  user_id     uuid not null references auth.users on delete cascade,
  widget_id   text not null check (char_length(widget_id) between 1 and 128),
  scope       text not null check (scope in ('platform', 'own')),
  context_id  text not null check (char_length(context_id) between 1 and 200),
  start_url   text check (start_url is null or char_length(start_url) <= 4096),
  last_url    text check (last_url is null or char_length(last_url) <= 4096),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, widget_id, scope)
);

alter table public.web_browser_sessions enable row level security;

revoke all on table public.web_browser_sessions from anon, authenticated;
grant select, insert, update, delete on table public.web_browser_sessions to service_role;
