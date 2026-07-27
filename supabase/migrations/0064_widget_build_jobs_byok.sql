-- Cross-device visibility for BYOK (private-mode) widget builds.
--
-- THE GAP. Durability and cross-device awareness were implemented entirely inside the
-- server proxy: /api/widgets/generate creates the job row. But in private/BYOK mode the
-- browser talks to Anthropic DIRECTLY (streamCompletion returns before ever reaching the
-- proxy), so no row was ever created. Consequences, on what is actually the DEFAULT ai mode
-- for anyone who has added their own key:
--
--   * `useWidgetBuildState()` stayed empty on every device, so a build running on device A
--     was invisible on device B.
--   * Worse than invisible: because the stored thread ends on a user message with no job to
--     explain it, decorate() synthesized an "interrupted — Retry" card. A peer showed a
--     FALSE failure while the build was healthily running, and clicking Retry started a
--     second, separately-paid turn.
--   * send()'s one-turn-at-a-time guard reads only local `generating` plus that same empty
--     map, so two devices could chat into one widget simultaneously.
--
-- A BYOK job is a PRESENCE MARKER, not a resumable unit of work: the server cannot re-run it
-- (the key is the user's and never leaves their browser). So it is explicitly excluded from
-- the sweep — `byok` is the flag that says "surface this, never claim it". Without that
-- exclusion the sweep would burn attempts trying to run a turn it has no credentials for and
-- then mark the user's healthy build failed.

alter table public.widget_build_jobs
  add column if not exists byok boolean not null default false;

comment on column public.widget_build_jobs.byok is
  'This turn runs in the browser against the user''s own Anthropic key. Present for cross-device visibility and the turn lock ONLY — the sweep must never claim it, because the server has no key to re-run it with.';

-- The sweep''s due-scan index stays useful; add byok so the exclusion is cheap.
create index if not exists widget_build_jobs_due_byok_idx
  on public.widget_build_jobs (status, lease_until)
  where byok = false;

/**
 * Register a browser-run (BYOK) build turn so the account's other devices can see it.
 *
 * security definer because every other write to this table is service-role and the owner has
 * SELECT only — but in BYOK mode there is no server participant at all, so the client itself
 * must be able to announce the turn. The `user_id => auth.uid()` insert is the authorization:
 * a caller can only ever announce a turn under their own account.
 *
 * `p_lease_seconds` bounds how long the marker can linger if the browser dies without
 * settling it: a stale BYOK row must eventually stop claiming a build is in progress.
 * on conflict do nothing makes it idempotent per turn.
 */
create or replace function public.start_byok_widget_build(
  p_widget_id     text,
  p_turn_id       text,
  p_lease_seconds int default 900
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or p_widget_id is null or p_widget_id = '' or p_turn_id is null or p_turn_id = '' then
    return false;
  end if;

  insert into public.widget_build_jobs
    (user_id, widget_id, status, byok, turn_id, payload, lease_until)
  values
    (v_uid, p_widget_id, 'running', true, p_turn_id, '{}'::jsonb,
     now() + make_interval(secs => greatest(60, least(p_lease_seconds, 3600))))
  on conflict (user_id, turn_id) where turn_id is not null do nothing;

  return true;
end $$;

revoke all on function public.start_byok_widget_build(text, text, int) from public;
grant execute on function public.start_byok_widget_build(text, text, int) to authenticated;

/**
 * Clear a BYOK marker whose browser never settled it.
 *
 * A row left 'running' forever would keep every device showing "building…" and would keep
 * send()'s turn lock engaged, locking the user out of their own widget. The sweep cannot
 * rescue a BYOK turn, but it CAN reap an expired marker — which is the honest outcome: the
 * build is genuinely gone (the browser that held the key is gone), so the thread should fall
 * back to its retryable "interrupted" card.
 */
create or replace function public.reap_expired_byok_builds()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  update public.widget_build_jobs
     set status = 'error',
         error = 'the device running this build went away',
         lease_until = null,
         updated_at = now()
   where byok = true
     and status in ('queued', 'running')
     and lease_until is not null
     and lease_until < now();
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function public.reap_expired_byok_builds() from public;
revoke all on function public.reap_expired_byok_builds() from anon;
revoke all on function public.reap_expired_byok_builds() from authenticated;
-- Service-role only: called by the widgets:build sweep, never by a client.
grant execute on function public.reap_expired_byok_builds() to service_role;
