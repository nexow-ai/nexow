-- Anonymous performance samples (POST /api/rum).
--
-- One row per app session: how long the boot took and where, the Core Web Vitals, and how much
-- of the main thread long tasks used, plus coarse device BUCKETS. There is deliberately no
-- user_id, no email, no IP, no URL and no user-agent column: nothing in this table can be tied
-- back to an account or a person, and device facts are buckets (cores '5-8', memory '4'), not
-- values. server/utils/rumSample.ts is the allow-list that decides what may reach it, and
-- docs/performance-telemetry.md describes it for users.
--
-- Service role only. RLS is on with NO policies, and every privilege is revoked from the API
-- roles, so the browser can neither read nor write it directly — samples arrive through the
-- route, which validates them. The summary view below is how the operator reads it.

create table if not exists public.perf_samples (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),

  build        text not null check (build ~ '^[0-9A-Za-z.+_-]{1,40}$'),
  device       text not null check (device in ('phone', 'tablet', 'desktop')),
  cores        text not null check (cores in ('1-2', '3-4', '5-8', '9+', 'unknown')),
  mem          text not null check (mem in ('<=2', '4', '8+', 'unknown')),
  net          text not null check (net in ('slow-2g', '2g', '3g', '4g', 'unknown')),
  boot         text not null check (boot in ('cold', 'snapshot', 'offline', 'unknown')),

  boot_ms      integer check (boot_ms between 0 and 600000),
  migrate_ms   integer check (migrate_ms between 0 and 600000),
  hydrate_ms   integer check (hydrate_ms between 0 and 600000),
  layout_ms    integer check (layout_ms between 0 and 600000),
  mount_ms     integer check (mount_ms between 0 and 600000),
  widgets_ms   integer check (widgets_ms between 0 and 600000),
  posters_ms   integer check (posters_ms between 0 and 600000),

  lcp_ms       integer check (lcp_ms between 0 and 600000),
  cls          numeric(6, 3) check (cls between 0 and 100),
  inp_ms       integer check (inp_ms between 0 and 600000),

  long_tasks   integer not null default 0 check (long_tasks between 0 and 100000),
  long_task_ms integer not null default 0 check (long_task_ms between 0 and 3600000)
);

alter table public.perf_samples enable row level security;
-- No policies on purpose: with RLS on and none defined, no API role can touch a row.
revoke all on public.perf_samples from public, anon, authenticated;
grant insert, select, delete on public.perf_samples to service_role;
grant usage, select on sequence public.perf_samples_id_seq to service_role;

-- Retention scans and the summary both walk by age.
create index if not exists perf_samples_created_idx on public.perf_samples (created_at);

-- How the operator reads it: per day, build, device class and boot kind — the medians and tails
-- that show a regression (p50 is the typical visit, p95 is the slow one people complain about).
-- Query it with the service role (SQL editor); it is not exposed to the API roles.
create or replace view public.perf_summary_daily as
select
  date_trunc('day', created_at)                                              as day,
  build,
  device,
  boot,
  count(*)                                                                   as samples,
  percentile_cont(0.5)  within group (order by boot_ms)    filter (where boot_ms is not null) as boot_p50_ms,
  percentile_cont(0.75) within group (order by boot_ms)    filter (where boot_ms is not null) as boot_p75_ms,
  percentile_cont(0.95) within group (order by boot_ms)    filter (where boot_ms is not null) as boot_p95_ms,
  percentile_cont(0.75) within group (order by hydrate_ms) filter (where hydrate_ms is not null) as hydrate_p75_ms,
  percentile_cont(0.75) within group (order by mount_ms)   filter (where mount_ms is not null) as mount_p75_ms,
  percentile_cont(0.75) within group (order by widgets_ms) filter (where widgets_ms is not null) as widgets_p75_ms,
  percentile_cont(0.75) within group (order by lcp_ms)     filter (where lcp_ms is not null) as lcp_p75_ms,
  percentile_cont(0.75) within group (order by inp_ms)     filter (where inp_ms is not null) as inp_p75_ms,
  percentile_cont(0.75) within group (order by cls)        filter (where cls is not null) as cls_p75,
  round(avg(long_task_ms))                                                   as long_task_ms_avg
from public.perf_samples
group by 1, 2, 3, 4;

revoke all on public.perf_summary_daily from public, anon, authenticated;
grant select on public.perf_summary_daily to service_role;

-- Retention: a sample is only useful while it can still be compared with its neighbours. The
-- scheduled `docs:purge` task calls this daily. Bounded per call, like purge_user_doc_tombstones.
create or replace function public.purge_old_perf_samples(
  p_older_than interval default interval '90 days',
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
    raise exception 'perf sample retention must be at least 7 days (got %)', p_older_than;
  end if;
  if p_limit < 1 or p_limit > 100000 then
    raise exception 'p_limit must be between 1 and 100000 (got %)', p_limit;
  end if;

  with doomed as (
    select id from public.perf_samples
    where created_at < now() - p_older_than
    order by created_at
    limit p_limit
    for update skip locked
  )
  delete from public.perf_samples s using doomed where s.id = doomed.id;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.purge_old_perf_samples(interval, integer) from public, anon, authenticated;
grant execute on function public.purge_old_perf_samples(interval, integer) to service_role;
