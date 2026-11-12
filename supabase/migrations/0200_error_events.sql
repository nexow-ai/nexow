-- Anonymous error reports (POST /api/errors, and the server's own 5xx errors).
--
-- One row per fault per session: what kind of error it was, its message AFTER scrubbing, the app's
-- own stack frames as `file:line:col`, how many times it happened before the report left, plus the
-- build and a device class. Like perf_samples (0163) there is deliberately no user_id, no email, no
-- IP, no URL or path, no user-agent and no session id: nothing in this table can be tied back to an
-- account or a person. server/utils/errorSample.ts is the allow-list that decides what may reach it
-- (it re-scrubs every message with app/perf/errorScrub.ts and recomputes the fingerprint), and
-- docs/performance-telemetry.md ("Error reports") describes it for users.
--
-- The `id` is a row counter for bounded purging, not an identifier of anyone.
--
-- Service role only. RLS is on with NO policies, and every privilege is revoked from the API roles,
-- so the browser can neither read nor write it directly — reports arrive through the route, which
-- validates them. The summary view below is how the operator reads it.

create table if not exists public.error_events (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),

  build       text not null check (build ~ '^[0-9A-Za-z.+_-]{1,40}$'),
  -- A browser report's device class; null for the server's own errors.
  device      text check (device in ('phone', 'tablet', 'desktop')),
  kind        text not null check (kind in ('vue', 'window', 'rejection', 'server')),
  -- Scrubbed: no URLs, query strings, emails, tokens, keys, addresses, long numbers or long quotes.
  message     text not null check (char_length(message) between 1 and 300 and message !~ '[[:cntrl:]]'),
  -- 16 hex chars over kind + message (numbers flattened) + the top three frames.
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{16}$'),
  -- Newline-separated `basename:line:col`, app-origin frames only: no host, directory or query.
  frames      text not null default '' check (
    octet_length(frames) <= 2048
    and frames ~ '^([A-Za-z0-9_.@+-]{1,80}:[0-9]{1,7}:[0-9]{1,7}(\n|$))*$'
  ),
  -- Occurrences within one session before the report was sent.
  count       integer not null default 1 check (count between 1 and 100),

  constraint error_events_device_matches_kind check ((kind = 'server') = (device is null))
);

alter table public.error_events enable row level security;
-- No policies on purpose: with RLS on and none defined, no API role can touch a row.
revoke all on public.error_events from public, anon, authenticated;
grant insert, select, delete on public.error_events to service_role;
grant usage, select on sequence public.error_events_id_seq to service_role;

-- Retention scans and the summary both walk by age.
create index if not exists error_events_created_idx on public.error_events (created_at);

-- How the operator reads it: per day, build, kind and fingerprint — how many sessions reported the
-- fault, how often it happened in all, on which device classes, and the latest wording and frames.
-- A fingerprint that appears on a new build and not the one before is a regression. Query it with
-- the service role (SQL editor); it is not exposed to the API roles.
create or replace view public.error_summary_daily
with (security_invoker = on) as
select
  date_trunc('day', created_at)                                   as day,
  build,
  kind,
  fingerprint,
  count(*)                                                        as reports,
  sum(count)                                                      as occurrences,
  count(*) filter (where device = 'phone')                        as phone_reports,
  count(*) filter (where device = 'tablet')                       as tablet_reports,
  count(*) filter (where device = 'desktop')                      as desktop_reports,
  min(created_at)                                                 as first_seen,
  max(created_at)                                                 as last_seen,
  (array_agg(message order by created_at desc))[1]                as message,
  (array_agg(frames order by created_at desc))[1]                 as frames
from public.error_events
group by 1, 2, 3, 4;

revoke all on public.error_summary_daily from public, anon, authenticated;
grant select on public.error_summary_daily to service_role;

-- Retention: an error report is for fixing the build it came from, and builds move weekly. The
-- scheduled `docs:purge` task calls this daily. Bounded per call, like purge_old_perf_samples.
create or replace function public.purge_old_error_events(
  p_older_than interval default interval '30 days',
  p_limit integer default 10000
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if p_older_than < interval '7 days' then
    raise exception 'error report retention must be at least 7 days (got %)', p_older_than;
  end if;
  if p_limit < 1 or p_limit > 100000 then
    raise exception 'p_limit must be between 1 and 100000 (got %)', p_limit;
  end if;

  with doomed as (
    select id from public.error_events
    where created_at < now() - p_older_than
    order by created_at
    limit p_limit
    for update skip locked
  )
  delete from public.error_events e using doomed where e.id = doomed.id;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.purge_old_error_events(interval, integer) from public, anon, authenticated;
grant execute on function public.purge_old_error_events(interval, integer) to service_role;
