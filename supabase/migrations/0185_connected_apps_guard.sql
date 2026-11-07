-- Keep CONNECTED APPS (Claude and other MCP clients) away from credentials and the
-- account's security controls.
--
-- Nexow's MCP connector authenticates through Supabase Auth's OAuth 2.1 server.
-- The access token a connected app receives is an ordinary `authenticated` JWT
-- with one extra claim, `client_id`, and — by Supabase's design — the same reach
-- into the database as the browser session that approved it. The MCP endpoint
-- (server/routes/mcp.ts) only exposes a handful of bounded tools, and the Nitro
-- routes refuse such tokens everywhere else (assertNotConnectedAppToken), but the
-- token also works against PostgREST directly. This migration is the database's
-- half of that boundary: on the tables below, a token carrying `client_id` reads
-- nothing and writes nothing.
--
-- RESTRICTIVE and `to authenticated`, for the reasons spelled out in 0101: a
-- restrictive policy ANDs with every other policy (a permissive one would only add
-- a way in), service_role bypasses RLS so every server route and sweep keeps
-- working, and `anon` is left alone.
--
-- `(select auth.jwt())` so the planner evaluates the claim once per statement, not
-- per row.

create or replace function public.session_is_not_connected_app()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select auth.jwt()) ->> 'client_id', '') = ''
$$;

comment on function public.session_is_not_connected_app() is
  'True unless the current JWT was issued to an OAuth client (a connected app such as Claude): Supabase''s OAuth server adds client_id to those tokens only. Used by the restrictive "No connected apps" policies.';

revoke all on function public.session_is_not_connected_app() from public;
grant execute on function public.session_is_not_connected_app() to authenticated;

do $$
declare
  t text;
  guarded text[] := array[
    -- Credentials at rest: the vault, sync keys, API and app secrets.
    'user_secrets',
    'sync_credentials',
    'widget_api_tokens',
    'widget_app_secrets',
    -- The account's security controls: a connected app must not be able to read
    -- recovery codes, change the location guard or IP blocks, or list devices.
    'user_mfa_recovery_codes',
    'user_security_policy',
    'user_security_events',
    'user_ip_blocks',
    'user_devices',
    'user_device_logins',
    'user_push_subscriptions'
  ];
begin
  foreach t in array guarded loop
    if to_regclass('public.' || t) is null then
      raise notice 'skipping %, table not present', t;
      continue;
    end if;

    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "No connected apps" on public.%I', t);
    execute format($f$
      create policy "No connected apps" on public.%I
        as restrictive
        to authenticated
        using (public.session_is_not_connected_app())
        with check (public.session_is_not_connected_app())
    $f$, t);
  end loop;
end
$$;
