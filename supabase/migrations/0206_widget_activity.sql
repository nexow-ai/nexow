-- Widget activity: one per-widget log of everything a widget costs or does on the server, read by
-- the widget's Stats tab (app/components/widgets/StatsTab.vue).
--
-- Before this, the Stats tab could only show the device-local runtime probe (CPU, memory, network).
-- Credits were settled into credit_ledger / ai_usage_events with no widget on the row, backend AI
-- (ctx.ai.chat / ctx.ai.agent) only bumped a daily token counter, successful backend calls and tool
-- calls left no trace, and a public API request left nothing at all. server/utils/widgetActivity.ts
-- now writes one row per event from each of those places:
--
--   category  ai         an AI call that spent tokens: builder turns, build slices, titles, a
--                        backend's ctx.ai.chat and its cloud agents (ctx.ai.agent)
--             backend    a backend invocation: job, event, tool, or the widget UI's ctx.backend.call
--             api        a request to one of the widget's public URLs: a declarative API endpoint, a
--                        data feed, or a backend app route
--             network    the widget's own data calls through the host (ctx.data, ctx.http, live
--                        streams), reported by the browser that ran it, in batches
--             compute    a PC widget's metered machine time and storage, filed under 'vm:' || vm_key
--             lifecycle  deploy, undeploy, pause, resume
--
-- WHO OWNS A ROW. `user_id` is the account the event belongs to: the payer of an AI call, the deployer
-- of a backend, the owner of a public endpoint. A person therefore sees all the traffic their backend
-- and API receive (installers' calls included) and their own spend, and nothing of anyone else's.
--
-- SCOPE. `scope` is the widget's lineage id when the event knows it (backend and API rows), otherwise
-- 'w:' || widget id (builder spend only knows the widget). The Stats tab asks for both.
--
-- TWO TABLES.
--   widget_activity          per-event detail for the "click a point" view. SAMPLED: at most 60 ok
--                            rows and 120 failed rows per scope, category, kind and minute are kept,
--                            so a flood of hits on a public URL cannot fill storage. 30 days.
--   widget_activity_rollups  exact counts for the charts, at two grains: minute (8 days) and hour
--                            (180 days). Every event is counted, kept or not.
--
-- Nothing here stores an IP address or a response body. The request input that rides in `details` is
-- clipped to ~2 KB and redacted by the server before it gets here (trimActivityInput).
--
-- Writes go through log_widget_activity, executable by the service role only. Reads are RLS-gated
-- selects plus widget_activity_series (security invoker). Every server path that logs treats a missing
-- table or function (PGRST205 / PGRST202) as a no-op, because deploys ship before migrations.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.widget_activity (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users on delete cascade,
  scope                text not null check (char_length(scope) between 1 and 200),
  widget_id            text check (widget_id is null or char_length(widget_id) <= 128),
  lineage_id           text check (lineage_id is null or char_length(lineage_id) <= 128),
  -- No foreign key: the apps reaper deletes removed deployments, and their history outlives them.
  deployment_id        uuid,
  -- The backend invocation this event belongs to (= widget_app_runs.id when a run row exists).
  invocation_id        uuid,
  -- The invocation that caused this one: a cloud agent's tool call points at the agent's run.
  parent_invocation_id uuid,
  category             text not null check (category in ('ai', 'backend', 'api', 'network', 'compute', 'lifecycle')),
  kind                 text not null check (kind ~ '^[a-z][a-z0-9-]{0,39}$'),
  name                 text check (name is null or char_length(name) <= 120),
  status               text not null check (status in ('ok', 'error', 'timeout', 'refused')),
  http_status          smallint,
  duration_ms          integer check (duration_ms is null or duration_ms >= 0),
  wa_calls             integer check (wa_calls is null or wa_calls >= 0),
  model                text check (model is null or char_length(model) <= 80),
  -- camelCase TokenUsage, as app/ai-codegen/usage.ts defines it.
  tokens               jsonb,
  credits              bigint not null default 0 check (credits >= 0),
  mode                 text check (mode is null or mode in ('platform', 'provider')),
  caller_id            uuid,
  caller_username      text check (caller_username is null or char_length(caller_username) <= 64),
  caller_role          text check (caller_role is null or char_length(caller_role) <= 32),
  summary              text check (summary is null or char_length(summary) <= 300),
  details              jsonb check (details is null or octet_length(details::text) <= 9000),
  created_at           timestamptz not null default now()
);

-- The Stats tab's event list: newest first within one person's scope, keyset-paged on (created_at, id).
create index if not exists widget_activity_scope_idx
  on public.widget_activity (user_id, scope, created_at desc, id desc);
-- "Related" in the detail view: the rows of one invocation.
create index if not exists widget_activity_invocation_idx
  on public.widget_activity (user_id, invocation_id) where invocation_id is not null;
create index if not exists widget_activity_parent_idx
  on public.widget_activity (user_id, parent_invocation_id) where parent_invocation_id is not null;
-- Retention walks by age.
create index if not exists widget_activity_created_idx on public.widget_activity (created_at);

create table if not exists public.widget_activity_rollups (
  user_id   uuid not null references auth.users on delete cascade,
  scope     text not null check (char_length(scope) between 1 and 200),
  grain     text not null check (grain in ('m', 'h')),
  bucket    timestamptz not null,
  category  text not null check (category in ('ai', 'backend', 'api', 'network', 'compute', 'lifecycle')),
  kind      text not null check (kind ~ '^[a-z][a-z0-9-]{0,39}$'),
  n         bigint not null default 0,
  errors    bigint not null default 0,
  -- Detail rows kept for this minute (minute grain only): the sampling caps read these.
  kept      integer not null default 0,
  kept_err  integer not null default 0,
  tokens    bigint not null default 0,
  credits   bigint not null default 0,
  ms_sum    bigint not null default 0,
  ms_max    integer not null default 0,
  primary key (user_id, scope, grain, bucket, category, kind)
);

create index if not exists widget_activity_rollups_age_idx
  on public.widget_activity_rollups (grain, bucket);

-- ---------------------------------------------------------------------------
-- RLS + grants. Owners read their own rows; nobody but the service role writes.
-- ---------------------------------------------------------------------------

alter table public.widget_activity enable row level security;
alter table public.widget_activity_rollups enable row level security;

revoke all on table public.widget_activity from public, anon, authenticated;
revoke all on table public.widget_activity_rollups from public, anon, authenticated;
grant select on table public.widget_activity to authenticated;
grant select on table public.widget_activity_rollups to authenticated;
grant select, insert, update, delete on table public.widget_activity to service_role;
grant select, insert, update, delete on table public.widget_activity_rollups to service_role;

drop policy if exists "Users read their own widget activity" on public.widget_activity;
create policy "Users read their own widget activity"
  on public.widget_activity for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users read their own widget activity rollups" on public.widget_activity_rollups;
create policy "Users read their own widget activity rollups"
  on public.widget_activity_rollups for select
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- A uuid or null, never an exception: one malformed id must not fail a whole batch.
-- ---------------------------------------------------------------------------

create or replace function private.widget_activity_uuid(p text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p::uuid
  end;
$$;

revoke all on function private.widget_activity_uuid(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- log_widget_activity: the only writer.
--
-- p_rows is a JSON array (at most 500) of objects shaped like server/utils/widgetActivity.ts
-- ActivityRow: user_id, scope, category, kind, status are required; `detail: false` counts the event
-- without keeping a detail row (the server sheds detail under a burst). `count` / `error_count`
-- let one row stand for several events (a live stream's ticks between two reports): the rollups
-- add `count` (default 1) and `error_count` (default: count when the status is not ok).
--
-- Per minute group, in sorted order so two batches lock rows in the same order:
--   1. upsert the minute rollup, reading back how many detail rows the minute already kept;
--   2. insert detail rows up to the caps (60 ok, 120 failed), oldest first;
--   3. bump the minute's kept counters.
-- Then one grouped, sorted upsert of the hour rollups. Returns the number of detail rows kept.
-- ---------------------------------------------------------------------------

create or replace function public.log_widget_activity(p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group record;
  v_kept integer;
  v_kept_err integer;
  v_ins_ok integer;
  v_ins_err integer;
  v_total integer := 0;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    return 0;
  end if;
  if jsonb_array_length(p_rows) > 500 then
    raise exception 'log_widget_activity takes at most 500 rows (got %)', jsonb_array_length(p_rows);
  end if;

  for v_group in
    with r as (
      select
        private.widget_activity_uuid(e ->> 'user_id') as user_id,
        left(e ->> 'scope', 200) as scope,
        e ->> 'category' as category,
        e ->> 'kind' as kind,
        e ->> 'status' as status,
        coalesce((e ->> 'detail')::boolean, true) as keep_detail,
        least(100000, greatest(1, coalesce((e ->> 'count')::numeric, 1)))::bigint as cnt,
        (e ->> 'error_count') as err_raw,
        coalesce(
          (coalesce((e -> 'tokens' ->> 'inputTokens')::numeric, 0)
            + coalesce((e -> 'tokens' ->> 'outputTokens')::numeric, 0)
            + coalesce((e -> 'tokens' ->> 'cacheReadTokens')::numeric, 0)
            + coalesce((e -> 'tokens' ->> 'cacheWriteTokens')::numeric, 0))::bigint,
          0
        ) as tok,
        greatest(0, coalesce((e ->> 'credits')::numeric, 0))::bigint as credits,
        greatest(0, coalesce((e ->> 'duration_ms')::numeric, 0))::bigint as ms,
        least(now(), greatest(now() - interval '1 day', coalesce((e ->> 'created_at')::timestamptz, now()))) as at,
        e as raw
      from jsonb_array_elements(p_rows) as e
    ), valid as (
      select * from r
      where user_id is not null
        and scope is not null and scope <> ''
        and category in ('ai', 'backend', 'api', 'network', 'compute', 'lifecycle')
        and kind ~ '^[a-z][a-z0-9-]{0,39}$'
        and status in ('ok', 'error', 'timeout', 'refused')
    )
    select
      user_id,
      scope,
      date_trunc('minute', at) as bucket,
      category,
      kind,
      sum(cnt)::bigint as n,
      sum(case
        when err_raw ~ '^[0-9]{1,9}$' then least(cnt, err_raw::bigint)
        when status <> 'ok' then cnt
        else 0
      end)::bigint as errors,
      sum(tok)::bigint as tok,
      sum(credits)::bigint as credits,
      sum(ms)::bigint as ms_sum,
      max(ms)::integer as ms_max,
      coalesce(
        jsonb_agg(raw || jsonb_build_object('created_at', at) order by at) filter (where keep_detail),
        '[]'::jsonb
      ) as rows
    from valid
    group by user_id, scope, date_trunc('minute', at), category, kind
    order by user_id, scope, bucket, category, kind
  loop
    insert into public.widget_activity_rollups as w
      (user_id, scope, grain, bucket, category, kind, n, errors, tokens, credits, ms_sum, ms_max)
    values
      (v_group.user_id, v_group.scope, 'm', v_group.bucket, v_group.category, v_group.kind,
       v_group.n, v_group.errors, v_group.tok, v_group.credits, v_group.ms_sum, v_group.ms_max)
    on conflict (user_id, scope, grain, bucket, category, kind) do update set
      n = w.n + excluded.n,
      errors = w.errors + excluded.errors,
      tokens = w.tokens + excluded.tokens,
      credits = w.credits + excluded.credits,
      ms_sum = w.ms_sum + excluded.ms_sum,
      ms_max = greatest(w.ms_max, excluded.ms_max)
    returning w.kept, w.kept_err into v_kept, v_kept_err;

    with src as (
      select x, ord, (x ->> 'status') <> 'ok' as failed
      from jsonb_array_elements(v_group.rows) with ordinality as t(x, ord)
    ), ranked as (
      select x, failed, row_number() over (partition by failed order by ord) as rn
      from src
    ), chosen as (
      select x from ranked
      where (not failed and rn <= greatest(0, 60 - v_kept))
         or (failed and rn <= greatest(0, 120 - v_kept_err))
    ), ins as (
      insert into public.widget_activity (
        user_id, scope, widget_id, lineage_id, deployment_id, invocation_id, parent_invocation_id,
        category, kind, name, status, http_status, duration_ms, wa_calls, model, tokens, credits,
        mode, caller_id, caller_username, caller_role, summary, details, created_at
      )
      select
        v_group.user_id,
        v_group.scope,
        left(x ->> 'widget_id', 128),
        left(x ->> 'lineage_id', 128),
        private.widget_activity_uuid(x ->> 'deployment_id'),
        private.widget_activity_uuid(x ->> 'invocation_id'),
        private.widget_activity_uuid(x ->> 'parent_invocation_id'),
        v_group.category,
        v_group.kind,
        left(x ->> 'name', 120),
        x ->> 'status',
        case when (x ->> 'http_status') ~ '^[0-9]{1,3}$' then (x ->> 'http_status')::smallint end,
        case when (x ->> 'duration_ms') ~ '^[0-9]{1,9}$' then (x ->> 'duration_ms')::integer end,
        case when (x ->> 'wa_calls') ~ '^[0-9]{1,9}$' then (x ->> 'wa_calls')::integer end,
        left(x ->> 'model', 80),
        case when jsonb_typeof(x -> 'tokens') = 'object' then x -> 'tokens' end,
        greatest(0, coalesce((x ->> 'credits')::numeric, 0))::bigint,
        case when x ->> 'mode' in ('platform', 'provider') then x ->> 'mode' end,
        private.widget_activity_uuid(x ->> 'caller_id'),
        left(x ->> 'caller_username', 64),
        left(x ->> 'caller_role', 32),
        left(x ->> 'summary', 300),
        case
          when jsonb_typeof(x -> 'details') is null or jsonb_typeof(x -> 'details') = 'null' then null
          when octet_length((x -> 'details')::text) > 8192 then jsonb_build_object('truncated', true)
          else x -> 'details'
        end,
        (x ->> 'created_at')::timestamptz
      from chosen
      returning status
    )
    select
      count(*) filter (where status = 'ok'),
      count(*) filter (where status <> 'ok')
    into v_ins_ok, v_ins_err
    from ins;

    if v_ins_ok > 0 or v_ins_err > 0 then
      update public.widget_activity_rollups
        set kept = kept + v_ins_ok, kept_err = kept_err + v_ins_err
        where user_id = v_group.user_id and scope = v_group.scope and grain = 'm'
          and bucket = v_group.bucket and category = v_group.category and kind = v_group.kind;
      v_total := v_total + v_ins_ok + v_ins_err;
    end if;
  end loop;

  -- Hour grain: grouped first, so a batch never hits the same key twice in one statement.
  insert into public.widget_activity_rollups as w
    (user_id, scope, grain, bucket, category, kind, n, errors, tokens, credits, ms_sum, ms_max)
  select user_id, scope, 'h', hour, category, kind, n, errors, tok, credits, ms_sum, ms_max
  from (
    select
      private.widget_activity_uuid(e ->> 'user_id') as user_id,
      left(e ->> 'scope', 200) as scope,
      date_trunc('hour', least(now(), greatest(now() - interval '1 day', coalesce((e ->> 'created_at')::timestamptz, now())))) as hour,
      e ->> 'category' as category,
      e ->> 'kind' as kind,
      sum(least(100000, greatest(1, coalesce((e ->> 'count')::numeric, 1))))::bigint as n,
      sum(case
        when (e ->> 'error_count') ~ '^[0-9]{1,9}$'
          then least(least(100000, greatest(1, coalesce((e ->> 'count')::numeric, 1))), (e ->> 'error_count')::numeric)
        when e ->> 'status' <> 'ok' then least(100000, greatest(1, coalesce((e ->> 'count')::numeric, 1)))
        else 0
      end)::bigint as errors,
      sum(coalesce(
        (coalesce((e -> 'tokens' ->> 'inputTokens')::numeric, 0)
          + coalesce((e -> 'tokens' ->> 'outputTokens')::numeric, 0)
          + coalesce((e -> 'tokens' ->> 'cacheReadTokens')::numeric, 0)
          + coalesce((e -> 'tokens' ->> 'cacheWriteTokens')::numeric, 0))::bigint,
        0
      ))::bigint as tok,
      sum(greatest(0, coalesce((e ->> 'credits')::numeric, 0)))::bigint as credits,
      sum(greatest(0, coalesce((e ->> 'duration_ms')::numeric, 0)))::bigint as ms_sum,
      max(greatest(0, coalesce((e ->> 'duration_ms')::numeric, 0)))::integer as ms_max
    from jsonb_array_elements(p_rows) as e
    where private.widget_activity_uuid(e ->> 'user_id') is not null
      and coalesce(e ->> 'scope', '') <> ''
      and e ->> 'category' in ('ai', 'backend', 'api', 'network', 'compute', 'lifecycle')
      and (e ->> 'kind') ~ '^[a-z][a-z0-9-]{0,39}$'
      and e ->> 'status' in ('ok', 'error', 'timeout', 'refused')
    group by 1, 2, 3, 4, 5
  ) g
  order by user_id, scope, hour, category, kind
  on conflict (user_id, scope, grain, bucket, category, kind) do update set
    n = w.n + excluded.n,
    errors = w.errors + excluded.errors,
    tokens = w.tokens + excluded.tokens,
    credits = w.credits + excluded.credits,
    ms_sum = w.ms_sum + excluded.ms_sum,
    ms_max = greatest(w.ms_max, excluded.ms_max);

  return v_total;
end;
$$;

revoke all on function public.log_widget_activity(jsonb) from public, anon, authenticated;
grant execute on function public.log_widget_activity(jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Live push: the Stats tab subscribes to its owner's new detail rows (RLS applies to Realtime)
-- and refetches the totals, instead of waiting for its 30-second poll. Detail rows are capped
-- per minute, so a busy public URL cannot flood the channel.
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'widget_activity'
    ) then
    alter publication supabase_realtime add table public.widget_activity;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- widget_activity_series: the chart totals for the caller's own scopes, re-bucketed to
-- p_bucket_secs. Reads the minute grain for a window of 8 days or less (its retention),
-- the hour grain beyond. SECURITY INVOKER: RLS is the boundary, the filter is belt and braces.
-- ---------------------------------------------------------------------------

create or replace function public.widget_activity_series(
  p_scopes text[],
  p_since timestamptz,
  p_until timestamptz,
  p_bucket_secs integer
)
returns table (
  bucket   timestamptz,
  category text,
  kind     text,
  n        bigint,
  errors   bigint,
  tokens   bigint,
  credits  bigint,
  ms_sum   bigint,
  ms_max   integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    to_timestamp(floor(extract(epoch from r.bucket) / p_bucket_secs) * p_bucket_secs) as bucket,
    r.category,
    r.kind,
    sum(r.n)::bigint,
    sum(r.errors)::bigint,
    sum(r.tokens)::bigint,
    sum(r.credits)::bigint,
    sum(r.ms_sum)::bigint,
    max(r.ms_max)::integer
  from public.widget_activity_rollups r
  where r.user_id = (select auth.uid())
    and p_bucket_secs >= 60
    and cardinality(p_scopes) between 1 and 8
    and r.scope = any(p_scopes)
    and r.grain = case when p_until - p_since <= interval '8 days' then 'm' else 'h' end
    and r.bucket >= p_since
    and r.bucket < p_until
  group by 1, 2, 3
  order by 1, 2, 3;
$$;

revoke all on function public.widget_activity_series(text[], timestamptz, timestamptz, integer) from public, anon;
grant execute on function public.widget_activity_series(text[], timestamptz, timestamptz, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Retention, called daily by the docs:purge task. Detail rows older than p_older_than (30 days by
-- default, never less than 7), minute rollups older than 8 days, hour rollups older than 180 days.
-- Bounded per call like purge_old_error_events; returns the rows deleted across all three.
-- ---------------------------------------------------------------------------

create or replace function public.purge_old_widget_activity(
  p_older_than interval default interval '30 days',
  p_limit integer default 10000
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_detail integer;
  v_minute integer;
  v_hour integer;
begin
  if p_older_than < interval '7 days' then
    raise exception 'widget activity retention must be at least 7 days (got %)', p_older_than;
  end if;
  if p_limit < 1 or p_limit > 100000 then
    raise exception 'p_limit must be between 1 and 100000 (got %)', p_limit;
  end if;

  with doomed as (
    select id from public.widget_activity
    where created_at < now() - p_older_than
    order by created_at
    limit p_limit
    for update skip locked
  )
  delete from public.widget_activity a using doomed where a.id = doomed.id;
  get diagnostics v_detail = row_count;

  with doomed as (
    select user_id, scope, grain, bucket, category, kind from public.widget_activity_rollups
    where grain = 'm' and bucket < now() - interval '8 days'
    order by bucket
    limit p_limit
    for update skip locked
  )
  delete from public.widget_activity_rollups w using doomed
    where w.user_id = doomed.user_id and w.scope = doomed.scope and w.grain = doomed.grain
      and w.bucket = doomed.bucket and w.category = doomed.category and w.kind = doomed.kind;
  get diagnostics v_minute = row_count;

  with doomed as (
    select user_id, scope, grain, bucket, category, kind from public.widget_activity_rollups
    where grain = 'h' and bucket < now() - interval '180 days'
    order by bucket
    limit p_limit
    for update skip locked
  )
  delete from public.widget_activity_rollups w using doomed
    where w.user_id = doomed.user_id and w.scope = doomed.scope and w.grain = doomed.grain
      and w.bucket = doomed.bucket and w.category = doomed.category and w.kind = doomed.kind;
  get diagnostics v_hour = row_count;

  return v_detail + v_minute + v_hour;
end;
$$;

revoke all on function public.purge_old_widget_activity(interval, integer) from public, anon, authenticated;
grant execute on function public.purge_old_widget_activity(interval, integer) to service_role;

-- ---------------------------------------------------------------------------
-- user_docs_wipe (privacy mode): the body of 0189 VERBATIM, plus the two activity tables. AI rows carry
-- prompt labels, so a person who wants nothing of theirs in the cloud loses them too.
-- ---------------------------------------------------------------------------

create or replace function public.user_docs_wipe()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if not public.session_is_not_connected_app() then
    raise exception 'connected apps cannot wipe the account' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.phones
    where user_id = v_uid
      and (twilio_number_sid is not null
        or geny_image_uuid is not null
        or geny_recipe_uuid is not null
        or geny_instance_uuid is not null)
  ) then
    raise exception 'phones_provisioned'
      using hint = 'Delete your phones before activating privacy mode';
  end if;
  delete from public.phone_messages where user_id = v_uid;
  delete from public.phones where user_id = v_uid;
  delete from public.user_docs where user_id = v_uid;
  delete from public.user_secrets where user_id = v_uid;
  delete from public.widget_build_jobs where user_id = v_uid;
  delete from public.copilot_runs where user_id = v_uid;
  delete from public.agent_deployments where user_id = v_uid;
  delete from public.agent_runs where user_id = v_uid;
  delete from public.agent_signals where user_id = v_uid;
  delete from public.widget_activity where user_id = v_uid;
  delete from public.widget_activity_rollups where user_id = v_uid;
  -- Legacy snapshot-sync leftovers (kept read-only for migration; a privacy-mode user
  -- explicitly wants nothing of theirs in the cloud).
  delete from public.sync_credentials where user_id = v_uid;
  delete from public.user_sync where user_id = v_uid;
end;
$$;

revoke execute on function public.user_docs_wipe() from public, anon;
grant execute on function public.user_docs_wipe() to authenticated;
