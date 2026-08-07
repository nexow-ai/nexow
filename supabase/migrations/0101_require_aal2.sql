-- Make the second factor mean something to the DATABASE, not just to the browser.
--
-- Until now, turning 2FA on protected the sign-in ritual: the app showed a code
-- prompt and refused to open until it was answered. But the prompt was a decision
-- the client made about its own UI. A session that had presented only a password
-- still held a perfectly valid `authenticated` JWT, and PostgREST would have
-- answered it — so anyone who skipped the app and talked to the API directly got
-- everything. The only surface with real teeth was the vault, gated in Nitro
-- middleware (Sponsor's step-up).
--
-- This migration moves the gate to where the data is. For an account that has a
-- VERIFIED factor, a session that has not cleared it reads nothing and writes
-- nothing on the tables below. Accounts without 2FA are completely unaffected, and
-- so is anyone mid-enrolment — the check counts verified factors only, so the
-- session enrolling its first authenticator does not lock itself out halfway
-- through.
--
-- RESTRICTIVE policies, deliberately. A permissive policy is one more way IN
-- (they OR together); a restrictive policy is a condition every other policy must
-- also satisfy (they AND). Adding this as permissive would have been a no-op.
--
-- Scoped `to authenticated`, also deliberately:
--   * service_role bypasses RLS entirely, so bots, agents, the Nitro routes and
--     every server sweep keep working — they authenticate as the deployment, not
--     as a half-signed-in browser, and gating them would break automation that has
--     no authenticator to present;
--   * `anon` is left alone, because for an anonymous request `auth.jwt()->>'aal'`
--     is NULL and a NULL-vs-array comparison is not false, it is unknown — which
--     would take out public reads in a way that is very hard to see coming. None of
--     the tables here are publicly readable, but scoping the role means that stays
--     true by construction rather than by review.
--
-- WHICH TABLES: private, owner-scoped content only. Notably NOT here:
--   * `profiles` — read while the session is still aal1, to decide whether a code
--     is owed at all. Gating it would make the code prompt unable to appear.
--   * `credit_accounts` / billing — the entitlement read that paints the wall runs
--     before the prompt clears.
--   * every `profile_*`, `marketplace_*`, `shared_themes` table — these are read by
--     OTHER people, including signed-out ones. A restrictive policy there would be
--     evaluated against whoever is asking, which is not the question we want.
--
-- The companion client change is the boot gate in plugins/supabase-auth.client.ts:
-- hydration now WAITS for the code. Without it the app would boot into an account
-- that reads as empty and could hand "empty" to the replication layer as truth.

-- ── the predicate ────────────────────────────────────────────────────────────
--
-- SECURITY DEFINER because `auth.mfa_factors` is not readable by `authenticated`,
-- and STABLE so the planner evaluates it once per statement rather than per row —
-- on a table like user_docs, per-row would be the difference between a policy and
-- a performance incident. `search_path = ''` forces every name to be qualified,
-- which is what stops a definer function from being hijacked by a caller-supplied
-- schema.

create or replace function public.session_meets_mfa()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1
      from auth.mfa_factors f
      where f.user_id = (select auth.uid())
        and f.status = 'verified'
    )
    -- Has a factor: this session must have actually cleared it.
    then coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
    -- No factor: nothing to clear, nothing to enforce.
    else true
  end;
$$;

comment on function public.session_meets_mfa() is
  'True when the current session satisfies the account''s own 2FA requirement: aal2 if a verified factor exists, otherwise unconditionally true. Used by the restrictive "Second factor required" policies.';

revoke all on function public.session_meets_mfa() from public;
grant execute on function public.session_meets_mfa() to authenticated;

-- ── apply it ─────────────────────────────────────────────────────────────────

do $$
declare
  t text;
  guarded text[] := array[
    -- The workspace itself: widgets, screens, chats, connection records, agent
    -- memory — everything the app stores per account.
    'user_docs',
    'user_sync',
    'workspace_layouts',
    'user_theme_installs',
    -- Credentials at rest. Already reachable only through service-role routes, so
    -- this is defence in depth rather than the primary lock.
    'user_secrets',
    'sync_credentials',
    -- Private correspondence.
    'dm_conversations',
    'dm_messages',
    'dm_message_reactions',
    'dm_groups',
    'dm_group_members',
    'dm_group_messages',
    -- The security surface itself. An aal1 session has no business reading the
    -- device ledger, the activity log, or how many recovery codes are left.
    'user_devices',
    'user_device_logins',
    'user_mfa_recovery_codes',
    'user_security_events',
    'user_security_policy',
    'user_push_subscriptions'
  ];
begin
  foreach t in array guarded loop
    -- Skip tables a deployment hasn't created yet rather than failing the whole
    -- migration: this list spans features added across many migrations.
    if to_regclass('public.' || t) is null then
      raise notice 'skipping %, table not present', t;
      continue;
    end if;

    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Second factor required" on public.%I', t);
    execute format($f$
      create policy "Second factor required" on public.%I
        as restrictive
        to authenticated
        using (public.session_meets_mfa())
        with check (public.session_meets_mfa())
    $f$, t);
  end loop;
end
$$;
