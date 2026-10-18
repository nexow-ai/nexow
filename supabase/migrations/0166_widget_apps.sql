-- WIDGET APPS — a widget's own backend, deployed under its author's profile.
--
--     /<username>/apps/<slug>/<route>
--
-- A widget tree may carry an `app.json` manifest plus a `backend/` folder
-- (app/widgets/apps/manifest.ts). Deploying runs that backend as an isolated
-- Worker script (`w-<deployment id>`) that the Nitro host invokes for HTTP
-- routes, scheduled jobs, bus events and AI tool calls. This migration is the
-- deployment record and everything the backend reaches through its `ctx`:
--
--   * widget_app_deployments — one row per (lineage, deployer): status, the
--     manifest snapshot the host enforces, the plan limits frozen at deploy,
--     and the lease/health columns the jobs sweep shares with bots (0112).
--   * widget_app_jobs       — one row per declared job: its own cadence, its
--     own claim, its own failure count.
--   * widget_app_runs       — the Logs tab: every job/event/test invocation,
--     api/tool invocations when they fail.
--   * widget_app_rows       — ctx.db: a bounded per-app document store (0148's
--     widget_api_records, generalised to collections with a read audience).
--   * widget_app_members    — ctx.members and the `member`/`owner` auth tiers.
--   * widget_app_secrets    — ctx.secrets, sealed with encryptSecret
--     (server/utils/secretBox.ts). Per deployment, NOT the user vault: they
--     die with the deployment and never appear in /api/vault/list.
--   * widget_app_payments   — ctx.wallet intents (USDC, verified like 0104).
--   * widget_app_usage      — per-day metering for the plan caps.
--   * widget_app_signals    — ctx.notify / ctx.emit delivery to the deployer's
--     devices (the agent_signals shape, 0069).
--
-- SAFETY PROPERTIES, kept from 0127/0148 rather than re-derived:
--
--   • KEYED ON LINEAGE (app/widgets/lineage.ts). Installed copies resolve the
--     CANONICAL deployment of their lineage — the marketplace originator's
--     when one exists (0127's private.widget_lineage_originator), else the
--     oldest live deployment. A fork mints a new lineage and resolves nothing.
--   • NO CLIENT WRITES. Every table is RLS-enabled with SELECT-only policies;
--     the one `authenticated` RPC is widget_app_join. Data moves through the
--     Nitro host on the service role.
--   • THE MANIFEST IS THE POLICY. Who may read a collection, subscribe to a
--     channel or publish on it is read from the deployment's manifest snapshot
--     by security-definer helpers, so the frontend's ctx.db.query is a plain
--     RLS-gated PostgREST select and Realtime enforces the same audience.
--   • SECRETS ARE SERVICE-ROLE ONLY. RLS on, no policies for anon/authenticated.
--   • NOTHING IN A REALTIME POLICY RAISES. realtime.messages policies are
--     evaluated for every topic in the project (0129's lesson).
--
-- Also here, because they ship with the same code: `bots.migrated_to` /
-- `agent_deployments.migrated_to` + the 'migrated' pause reason (the converter
-- that turns a bot or agent into an app), the 'widget-app' credit usage kind,
-- and sanitize_widget_files re-bounded to app/widgets/files.ts's current caps.

create schema if not exists private;
revoke all on schema private from public;

-- ---------------------------------------------------------------------------
-- Tables.
-- ---------------------------------------------------------------------------

create table if not exists public.widget_app_deployments (
  id                   uuid primary key default gen_random_uuid(),
  -- Lineage id of the widget (app/widgets/lineage.ts) — survives install/fork
  -- the way widget_id does not.
  lineage_id           text not null,
  deployer_id          uuid not null references public.profiles (id) on delete cascade,
  -- The deployer's local widget record (informational; a reinstall changes it).
  widget_id            text,
  -- app.json `slug`: the URL segment under the deployer's profile.
  slug                 text not null,
  -- The validated manifest snapshot the host enforces for THIS deployment.
  -- Re-validated on every read (a stored row is still untrusted input).
  manifest             jsonb not null,
  -- Which widget version produced the deployed backend, and its tree hash.
  version_id           text,
  tree_hash            text,
  -- The Worker script name. Derived, never chosen.
  script_name          text not null generated always as ('w-' || id::text) stored,
  status               text not null default 'deploying',
  status_error         text,
  -- Plan snapshot at deploy (app/widgets/apps/plans.ts): the key and the limits
  -- actually applied, so a plan change does not retroactively alter a running
  -- app until it is redeployed or the sweep re-reads the tier.
  plan_key             text,
  limits               jsonb,
  enabled              boolean not null default true,
  pause_reason         text,
  consecutive_failures integer not null default 0,
  lease_until          timestamptz,
  attempts             integer not null default 0,
  last_run_at          timestamptz,
  last_ok_at           timestamptz,
  last_status          text,
  last_error           text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  -- When the backend was last PUSHED. updated_at cannot serve this — the touch
  -- trigger stamps it on every sweep write.
  deployed_at          timestamptz,

  constraint widget_app_deployments_lineage_deployer_key unique (lineage_id, deployer_id),
  -- SLUG_RE in app/widgets/apps/manifest.ts.
  constraint widget_app_deployments_slug_shape
    check (slug ~ '^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$'),
  constraint widget_app_deployments_manifest_shape
    check (jsonb_typeof(manifest) = 'object'),
  -- MAX_MANIFEST_BYTES.
  constraint widget_app_deployments_manifest_size
    check (pg_column_size(manifest) <= 32768),
  constraint widget_app_deployments_status_check
    check (status in ('deploying', 'active', 'failed', 'paused', 'removed')),
  constraint widget_app_deployments_pause_reason_check
    check (pause_reason is null or pause_reason in ('user', 'failing', 'credits', 'plan', 'privacy', 'migrated'))
);

-- A slug is one URL under one profile: unique among the deployer's LIVE
-- deployments, so a removed app frees its slug for a successor.
create unique index if not exists widget_app_deployments_deployer_slug_live_idx
  on public.widget_app_deployments (deployer_id, slug)
  where status <> 'removed';

-- Canonical resolution scans by lineage; the sweep scans by lease.
create index if not exists widget_app_deployments_lineage_idx
  on public.widget_app_deployments (lineage_id, created_at asc);

create table if not exists public.widget_app_jobs (
  deployment_id        uuid not null references public.widget_app_deployments (id) on delete cascade,
  name                 text not null,
  -- The manifest's schedule string (`5m`, `1h`, `1d`) and its plan-clamped ms.
  schedule             text not null,
  interval_ms          integer not null,
  enabled              boolean not null default true,
  next_run_at          timestamptz,
  -- Claimed-until. An enabled row past its lease is presumed dead and re-claimable.
  lease_until          timestamptz,
  attempts             integer not null default 0,
  consecutive_failures integer not null default 0,
  pause_reason         text,
  last_run_at          timestamptz,
  last_ok_at           timestamptz,
  last_status          text,
  last_error           text,

  primary key (deployment_id, name),
  -- NAME_RE in app/widgets/apps/manifest.ts.
  constraint widget_app_jobs_name_shape
    check (name ~ '^[a-z0-9]([a-z0-9_-]{0,46}[a-z0-9])?$'),
  constraint widget_app_jobs_interval_check
    check (interval_ms > 0)
);

-- The sweep's due-scan (enabled jobs ordered by next_run_at).
create index if not exists widget_app_jobs_due_idx
  on public.widget_app_jobs (next_run_at)
  where enabled;

create table if not exists public.widget_app_runs (
  id            uuid primary key default gen_random_uuid(),
  deployment_id uuid not null references public.widget_app_deployments (id) on delete cascade,
  -- Denormalised from the deployment so the Logs tab's select policy (and its
  -- Realtime delivery) is one column compare, not a join.
  deployer_id   uuid not null,
  trigger       text not null,
  -- The route / job / event / tool that ran.
  name          text not null,
  status        text not null,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  duration_ms   integer,
  -- Host calls (`_wa`) the invocation made, against the plan's subRequests.
  wa_calls      integer not null default 0,
  -- ctx.log lines: [{level, message, time}], ≤200 lines / 16 KB at the source.
  logs          jsonb not null default '[]'::jsonb,
  error         text,
  -- The signed-in caller of an api/tool invocation; null for jobs and events.
  caller_id     uuid,
  -- AI columns (ctx.ai.agent): the run's summary, tool-call events, token
  -- usage and model — the agent_runs shape so the panels can share a viewer.
  summary       text,
  events        jsonb,
  usage         jsonb,
  model         text,

  constraint widget_app_runs_trigger_check
    check (trigger in ('job', 'api', 'event', 'tool', 'test')),
  constraint widget_app_runs_status_check
    check (status in ('ok', 'error', 'timeout')),
  constraint widget_app_runs_logs_size
    check (pg_column_size(logs) <= 65536)
);

create index if not exists widget_app_runs_deployment_idx
  on public.widget_app_runs (deployment_id, started_at desc);
-- Retention sweeps (30 d) scan by age alone.
create index if not exists widget_app_runs_started_idx
  on public.widget_app_runs (started_at);
-- The Logs tab lists the deployer's runs across their apps.
create index if not exists widget_app_runs_deployer_idx
  on public.widget_app_runs (deployer_id, started_at desc);

-- ---------------------------------------------------------------------------
-- ctx.db — the app's document store.
--
-- Deliberately NOT a general database (0148's reasoning): collections of jsonb
-- documents, a bounded filter DSL, no joins, no author-defined indexes, no
-- schema to migrate. Writes are the BACKEND's only; the frontend reads through
-- RLS according to the collection's declared `read` audience.
--
-- Removals are TOMBSTONES (deleted = true, data = {}) rather than row deletes
-- so a revive keeps the key and quota accounting stays one code path; the
-- table is not in the realtime publication (live updates ride the app's
-- channel from the backend), so this is bookkeeping, not a delivery boundary.
-- ---------------------------------------------------------------------------
create table if not exists public.widget_app_rows (
  deployment_id uuid not null references public.widget_app_deployments (id) on delete cascade,
  collection    text not null,
  id            text not null,
  data          jsonb not null default '{}'::jsonb,
  -- The signed-in caller whose invocation wrote it (stamped by the host from
  -- the invocation token, never by the backend); null for jobs/events.
  created_by    uuid,
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  primary key (deployment_id, collection, id),

  -- NAME_RE plus a leading `_` for the host's reserved collections (`_state`,
  -- STATE_COLLECTION in app/widgets/apps/manifest.ts). The validator refuses
  -- the prefix in app.json; the host alone writes there.
  constraint widget_app_rows_collection_shape
    check (collection ~ '^[a-z0-9_]([a-z0-9_-]{0,46}[a-z0-9])?$'),
  constraint widget_app_rows_id_len
    check (char_length(id) between 1 and 120),
  constraint widget_app_rows_data_shape
    check (jsonb_typeof(data) = 'object'),
  constraint widget_app_rows_data_size
    check (pg_column_size(data) <= 16384)
);

-- The `where` DSL compiles to `data @>` / `data -> key` compares.
create index if not exists widget_app_rows_data_idx
  on public.widget_app_rows using gin (data jsonb_path_ops);
create index if not exists widget_app_rows_read_idx
  on public.widget_app_rows (deployment_id, collection, updated_at desc);

/** Live rows one deployment holds across all its collections — the plan's
 *  `rows` cap (app/widgets/apps/plans.ts). Reaching it fails the write rather
 *  than evicting (0148). */
create table if not exists public.widget_app_quota (
  deployment_id uuid primary key references public.widget_app_deployments (id) on delete cascade,
  rows          integer not null default 0,
  constraint widget_app_quota_rows_check check (rows >= 0)
);

create table if not exists public.widget_app_members (
  deployment_id uuid not null references public.widget_app_deployments (id) on delete cascade,
  user_id       uuid not null references public.profiles (id) on delete cascade,
  role          text not null default 'member',
  -- Status flips, never deletes: a banned member stays banned, a left member
  -- can rejoin, and the row is in the realtime publication (RLS applies to
  -- updates, not deletes — 0127).
  status        text not null default 'active',
  joined_at     timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  primary key (deployment_id, user_id),
  constraint widget_app_members_role_check
    check (role in ('owner', 'admin', 'member')),
  constraint widget_app_members_status_check
    check (status in ('active', 'pending', 'banned', 'left'))
);

-- "My apps" from the member's side.
create index if not exists widget_app_members_user_idx
  on public.widget_app_members (user_id, status);

create table if not exists public.widget_app_secrets (
  deployment_id   uuid not null references public.widget_app_deployments (id) on delete cascade,
  name            text not null,
  -- encryptSecret output (server/utils/secretBox.ts): AES-GCM under the
  -- deployment key material; key_fingerprint says which NUXT_SECRETS_KEY
  -- sealed it (0059).
  ciphertext      text not null,
  iv              text not null,
  key_fingerprint text,
  updated_at      timestamptz not null default now(),

  primary key (deployment_id, name),
  -- SECRET_RE in app/widgets/apps/manifest.ts.
  constraint widget_app_secrets_name_shape
    check (name ~ '^[A-Z][A-Z0-9_]{0,63}$')
);

create table if not exists public.widget_app_payments (
  -- The intent id IS the on-chain memo (verifyUsdcPayment, server/utils/solana.ts).
  id            uuid primary key default gen_random_uuid(),
  deployment_id uuid not null references public.widget_app_deployments (id) on delete cascade,
  payer_id      uuid references public.profiles (id) on delete set null,
  to_wallet     text not null,
  -- USDC base units (6 decimals).
  amount_base   bigint not null,
  signature     text unique,
  slot          bigint,
  status        text not null default 'pending',
  reason        text,
  created_at    timestamptz not null default now(),
  verified_at   timestamptz,

  constraint widget_app_payments_amount_check check (amount_base > 0),
  constraint widget_app_payments_status_check
    check (status in ('pending', 'verified', 'rejected'))
);

create index if not exists widget_app_payments_deployment_idx
  on public.widget_app_payments (deployment_id, created_at desc);

create table if not exists public.widget_app_usage (
  deployment_id uuid not null references public.widget_app_deployments (id) on delete cascade,
  day           date not null default current_date,
  trigger       text not null,
  invocations   integer not null default 0,
  errors        integer not null default 0,
  wall_ms       bigint not null default 0,
  wa_calls      integer not null default 0,
  ai_tokens     integer not null default 0,

  primary key (deployment_id, day, trigger)
);

create table if not exists public.widget_app_signals (
  id            uuid primary key default gen_random_uuid(),
  deployment_id uuid not null references public.widget_app_deployments (id) on delete cascade,
  -- The RECIPIENT: the deployer's devices receive it over Realtime and the
  -- client bridge rebroadcasts `topic` verbatim on the widget bus.
  user_id       uuid not null references public.profiles (id) on delete cascade,
  topic         text not null,
  payload       jsonb not null default '{}'::jsonb,
  delivery      text not null default 'bus',
  created_at    timestamptz not null default now(),

  constraint widget_app_signals_topic_len
    check (char_length(topic) between 1 and 120),
  -- ≤ 2000 chars of payload text at the source; the byte bound is the floor.
  constraint widget_app_signals_payload_size
    check (pg_column_size(payload) <= 4096),
  constraint widget_app_signals_delivery_check
    check (delivery in ('notify', 'bus'))
);

create index if not exists widget_app_signals_user_idx
  on public.widget_app_signals (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Server-clock updated_at (user_docs_touch precedent, 0039).
-- ---------------------------------------------------------------------------
create or replace function private.widget_apps_touch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists widget_app_deployments_touch on public.widget_app_deployments;
create trigger widget_app_deployments_touch
  before update on public.widget_app_deployments
  for each row execute procedure private.widget_apps_touch();

drop trigger if exists widget_app_rows_touch on public.widget_app_rows;
create trigger widget_app_rows_touch
  before insert or update on public.widget_app_rows
  for each row execute procedure private.widget_apps_touch();

drop trigger if exists widget_app_members_touch on public.widget_app_members;
create trigger widget_app_members_touch
  before insert or update on public.widget_app_members
  for each row execute procedure private.widget_apps_touch();

drop trigger if exists widget_app_secrets_touch on public.widget_app_secrets;
create trigger widget_app_secrets_touch
  before insert or update on public.widget_app_secrets
  for each row execute procedure private.widget_apps_touch();

-- ---------------------------------------------------------------------------
-- Security-definer helpers. Membership and the manifest live in RLS-restricted
-- tables, so a plain policy subquery would evaluate to false for everyone but
-- the deployer (the 0121/0127 lesson).
-- ---------------------------------------------------------------------------

/** The viewer's standing in one app: owner / admin / member / user / anon. */
create or replace function private.widget_app_role_of(p_deployment uuid, p_viewer uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_viewer is null then 'anon'
    when exists (
      select 1 from public.widget_app_deployments d
      where d.id = p_deployment and d.deployer_id = p_viewer
    ) then 'owner'
    else coalesce(
      (select m.role from public.widget_app_members m
        where m.deployment_id = p_deployment and m.user_id = p_viewer and m.status = 'active'),
      'user')
  end;
$$;

/** Deployer or ACTIVE member. */
create or replace function private.is_widget_app_member(p_deployment uuid, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_viewer is not null and (
    exists (
      select 1 from public.widget_app_deployments d
      where d.id = p_deployment and d.deployer_id = p_viewer
    )
    or exists (
      select 1 from public.widget_app_members m
      where m.deployment_id = p_deployment and m.user_id = p_viewer and m.status = 'active'
    )
  );
$$;

/**
 * The widget_app_rows read gate — and therefore the shape of the frontend's
 * ctx.db.query. Reads the collection's declared audience from the manifest
 * snapshot: 'public' → anyone; 'members' → deployer or active member; 'backend'
 * (the default), an undeclared collection, or a reserved `_` collection →
 * the deployer only. Never raises.
 */
create or replace function private.can_read_app_rows(p_deployment uuid, p_collection text, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.widget_app_deployments d
    where d.id = p_deployment
      and (
        d.deployer_id = p_viewer
        or (
          d.status <> 'removed'
          and p_collection not like '\_%'
          and case coalesce(d.manifest -> 'collections' -> p_collection ->> 'read', 'backend')
                when 'public' then true
                when 'members' then exists (
                  select 1 from public.widget_app_members m
                  where m.deployment_id = p_deployment and m.user_id = p_viewer and m.status = 'active'
                )
                else false
              end
        )
      )
  );
$$;

-- ---------------------------------------------------------------------------
-- RLS + grants. Reads are policy-gated; there are deliberately NO
-- insert/update/delete policies on any table — writes ride the Nitro host on
-- the service role, or the security-definer RPCs below.
-- ---------------------------------------------------------------------------
alter table public.widget_app_deployments enable row level security;
alter table public.widget_app_jobs        enable row level security;
alter table public.widget_app_runs        enable row level security;
alter table public.widget_app_rows        enable row level security;
alter table public.widget_app_quota       enable row level security;
alter table public.widget_app_members     enable row level security;
alter table public.widget_app_secrets     enable row level security;
alter table public.widget_app_payments    enable row level security;
alter table public.widget_app_usage       enable row level security;
alter table public.widget_app_signals     enable row level security;

drop policy if exists "Deployers read their widget apps" on public.widget_app_deployments;
create policy "Deployers read their widget apps"
  on public.widget_app_deployments for select
  using ((select auth.uid()) = deployer_id);

drop policy if exists "Deployers read their widget app jobs" on public.widget_app_jobs;
create policy "Deployers read their widget app jobs"
  on public.widget_app_jobs for select
  using (exists (
    select 1 from public.widget_app_deployments d
    where d.id = deployment_id and d.deployer_id = (select auth.uid())
  ));

drop policy if exists "Deployers read their widget app runs" on public.widget_app_runs;
create policy "Deployers read their widget app runs"
  on public.widget_app_runs for select
  using ((select auth.uid()) = deployer_id);

-- THIS POLICY IS ctx.db.query. Tombstones are never readable.
drop policy if exists "Audience reads widget app rows" on public.widget_app_rows;
create policy "Audience reads widget app rows"
  on public.widget_app_rows for select
  using (
    not deleted
    and private.can_read_app_rows(deployment_id, collection, (select auth.uid()))
  );

drop policy if exists "Members and deployers read the widget app roster" on public.widget_app_members;
create policy "Members and deployers read the widget app roster"
  on public.widget_app_members for select
  using (
    (select auth.uid()) = user_id
    or exists (
      select 1 from public.widget_app_deployments d
      where d.id = deployment_id and d.deployer_id = (select auth.uid())
    )
  );

-- widget_app_secrets: RLS on, NO policies. Service role only, by construction.

drop policy if exists "Deployers and payers read widget app payments" on public.widget_app_payments;
create policy "Deployers and payers read widget app payments"
  on public.widget_app_payments for select
  using (
    (select auth.uid()) = payer_id
    or exists (
      select 1 from public.widget_app_deployments d
      where d.id = deployment_id and d.deployer_id = (select auth.uid())
    )
  );

drop policy if exists "Deployers read their widget app usage" on public.widget_app_usage;
create policy "Deployers read their widget app usage"
  on public.widget_app_usage for select
  using (exists (
    select 1 from public.widget_app_deployments d
    where d.id = deployment_id and d.deployer_id = (select auth.uid())
  ));

drop policy if exists "Users read their own widget app signals" on public.widget_app_signals;
create policy "Users read their own widget app signals"
  on public.widget_app_signals for select
  using ((select auth.uid()) = user_id);

grant select on table public.widget_app_deployments to authenticated;
grant select on table public.widget_app_jobs        to authenticated;
grant select on table public.widget_app_runs        to authenticated;
-- anon SELECT so a 'public' collection renders for signed-out viewers of a
-- community/marketplace preview (widget_room_items precedent, 0127).
grant select on table public.widget_app_rows        to anon, authenticated;
grant select on table public.widget_app_members     to authenticated;
grant select on table public.widget_app_payments    to authenticated;
grant select on table public.widget_app_usage       to authenticated;
grant select on table public.widget_app_signals     to authenticated;

-- Supabase's default privileges hand every new public table to anon and
-- authenticated; RLS with no policy already yields nothing, but the ciphertext
-- and the quota ledger have no client reader at all, so say so.
revoke all on table public.widget_app_secrets from anon, authenticated;
revoke all on table public.widget_app_quota   from anon, authenticated;

grant select, insert, update, delete on table public.widget_app_deployments to service_role;
grant select, insert, update, delete on table public.widget_app_jobs        to service_role;
grant select, insert, update, delete on table public.widget_app_runs        to service_role;
grant select, insert, update, delete on table public.widget_app_rows        to service_role;
grant select, insert, update, delete on table public.widget_app_quota       to service_role;
grant select, insert, update, delete on table public.widget_app_members     to service_role;
grant select, insert, update, delete on table public.widget_app_secrets     to service_role;
grant select, insert, update, delete on table public.widget_app_payments    to service_role;
grant select, insert, update, delete on table public.widget_app_usage       to service_role;
grant select, insert, update, delete on table public.widget_app_signals     to service_role;

-- ---------------------------------------------------------------------------
-- Realtime (postgres_changes).
--
-- The SELECT policies above are the delivery boundary for INSERT and UPDATE —
-- not for DELETE (0127/0129): Supabase Realtime does not evaluate RLS on
-- deletes. Hence members flip status rather than being deleted, deployments
-- become 'removed' rather than disappearing while anyone is subscribed, and
-- replica identity stays DEFAULT so a residual hard delete (an account
-- deletion cascading through deployer_id, a retention purge of old runs)
-- exposes only the primary key, never a row body.
--
-- widget_app_rows is deliberately NOT published: live data updates ride the
-- app's own channel from the backend, and a collection's audience is a
-- manifest decision, not a per-row one.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'widget_app_signals'
  ) then
    alter publication supabase_realtime add table public.widget_app_signals;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'widget_app_members'
  ) then
    alter publication supabase_realtime add table public.widget_app_members;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'widget_app_deployments'
  ) then
    alter publication supabase_realtime add table public.widget_app_deployments;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'widget_app_runs'
  ) then
    alter publication supabase_realtime add table public.widget_app_runs;
  end if;
end $$;

alter table public.widget_app_signals     replica identity default;
alter table public.widget_app_members     replica identity default;
alter table public.widget_app_deployments replica identity default;
alter table public.widget_app_runs        replica identity default;

-- ---------------------------------------------------------------------------
-- Private-channel authorization (realtime.messages).
--
-- Topic `widget-app:<deployment uuid>:<channel>` — one private topic PER
-- CHANNEL, because a public channel and a members-only channel must not share
-- a socket. Who may subscribe and who may publish is the manifest's
-- `channels.<name>.subscribe` / `.publish`; the backend publishes over the
-- Realtime REST endpoint on the service key, which bypasses these policies.
--
-- The `like 'widget-app:%'` guard is NOT optional (0129): these policies are
-- global across every topic in the project, and nothing here may raise.
-- ---------------------------------------------------------------------------

/**
 * `widget-app:<uuid>:<channel>` → (deployment, channel); no row for anything
 * else. MUST NOT RAISE (collab_topic_id, 0129): a raise inside a
 * realtime.messages policy breaks authorization for every topic in the project.
 */
create or replace function private.widget_app_topic(p_topic text)
returns table (deployment uuid, channel text)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_rest    text;
  v_id      uuid;
  v_channel text;
begin
  if p_topic is null or p_topic not like 'widget-app:%' then
    return;
  end if;
  begin
    v_rest := substring(p_topic from 12);
    v_id := split_part(v_rest, ':', 1)::uuid;
    v_channel := split_part(v_rest, ':', 2);
  exception when others then
    return;
  end;
  if v_channel is null or v_channel = '' or split_part(v_rest, ':', 3) <> '' then
    return;
  end if;
  return query select v_id, v_channel;
end;
$$;

/** subscribe: 'public' → anyone (anon included); 'members' → deployer or active
 *  member; an undeclared channel, or a removed deployment → nobody. */
create or replace function private.can_join_widget_app_channel(p_deployment uuid, p_channel text, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.widget_app_deployments d
    where d.id = p_deployment
      and d.status <> 'removed'
      and case d.manifest -> 'channels' -> p_channel ->> 'subscribe'
            when 'public' then true
            when 'members' then private.is_widget_app_member(p_deployment, p_viewer)
            else false
          end
  );
$$;

/** publish: only a channel declared `publish: 'members'`, by the deployer or an
 *  active member. 'backend' channels are written by the host alone. */
create or replace function private.can_publish_widget_app_channel(p_deployment uuid, p_channel text, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.widget_app_deployments d
    where d.id = p_deployment
      and d.status <> 'removed'
      and d.manifest -> 'channels' -> p_channel ->> 'publish' = 'members'
      and private.is_widget_app_member(p_deployment, p_viewer)
  );
$$;

drop policy if exists "Widget app audience receives channel messages" on realtime.messages;
create policy "Widget app audience receives channel messages"
  on realtime.messages for select
  to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and realtime.topic() like 'widget-app:%'
    and exists (
      select 1 from private.widget_app_topic(realtime.topic()) t
      where private.can_join_widget_app_channel(t.deployment, t.channel, (select auth.uid()))
    )
  );

-- Signed-out viewers pass only for `subscribe: 'public'` channels — the helper
-- resolves 'members' to false for a null viewer.
drop policy if exists "Anonymous viewers receive public widget app channel messages" on realtime.messages;
create policy "Anonymous viewers receive public widget app channel messages"
  on realtime.messages for select
  to anon
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and realtime.topic() like 'widget-app:%'
    and exists (
      select 1 from private.widget_app_topic(realtime.topic()) t
      where private.can_join_widget_app_channel(t.deployment, t.channel, null)
    )
  );

drop policy if exists "Widget app members send channel messages" on realtime.messages;
create policy "Widget app members send channel messages"
  on realtime.messages for insert
  to authenticated
  with check (
    realtime.messages.extension in ('broadcast', 'presence')
    and realtime.topic() like 'widget-app:%'
    and exists (
      select 1 from private.widget_app_topic(realtime.topic()) t
      where private.can_publish_widget_app_channel(t.deployment, t.channel, (select auth.uid()))
    )
  );

-- ---------------------------------------------------------------------------
-- RPCs — resolution and membership.
-- ---------------------------------------------------------------------------

-- 0127's file defines this helper, but that migration was already recorded on
-- remote before the function was added, so those databases do not have it.
-- SQL bodies are checked at CREATE time, and widget_app_canonical calls it.
-- CREATE OR REPLACE keeps databases that did get it from 0127 on the same body.
create or replace function private.widget_lineage_originator(p_lineage text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.author_id
    from public.marketplace_assets a
   where a.lineage_id = p_lineage and a.kind = 'widget'
   order by a.published_at asc, a.id asc
   limit 1;
$$;

/**
 * The CANONICAL deployment of a lineage: the marketplace originator's (0127's
 * private.widget_lineage_originator — the author of the earliest published
 * version, the one definition a squatter cannot satisfy) when they have a live
 * deployment, else the OLDEST live deployment. The deployments table is the
 * pre-publish ownership record: the originator only knows published lineages.
 * Null when nobody has deployed it.
 */
create or replace function public.widget_app_canonical(p_lineage text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select d.id
    from public.widget_app_deployments d
   where d.lineage_id = p_lineage
     and d.status <> 'removed'
   order by (d.deployer_id = private.widget_lineage_originator(p_lineage)) desc nulls last,
            d.created_at asc,
            d.id asc
   limit 1;
$$;

revoke all on function public.widget_app_canonical(text) from public, anon, authenticated;
grant execute on function public.widget_app_canonical(text) to service_role;

/** The viewer's role for the host's auth tiers: owner / admin / member / user / anon. */
create or replace function public.widget_app_role(p_deployment uuid, p_viewer uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select private.widget_app_role_of(p_deployment, p_viewer);
$$;

revoke all on function public.widget_app_role(uuid, uuid) from public, anon, authenticated;
grant execute on function public.widget_app_role(uuid, uuid) to service_role;

/** The ACTIVE deployment under /<username>/apps/<slug>, or null. */
create or replace function public.resolve_widget_app(p_username text, p_slug text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select d.id
    from public.widget_app_deployments d
    join public.profiles p on p.id = d.deployer_id
   where p.username = p_username
     and d.slug = p_slug
     and d.status = 'active'
   limit 1;
$$;

revoke all on function public.resolve_widget_app(text, text) from public, anon, authenticated;
grant execute on function public.resolve_widget_app(text, text) to service_role;

/**
 * ctx.app.join — the one `authenticated` write. Honours the manifest's
 * `membership.join` (default 'open'): open → active member at once; approval →
 * pending (an already-active member stays active); invite/closed → 'joinClosed'.
 * Errors are exact strings the client maps to i18n (0091/0127).
 */
create or replace function public.widget_app_join(p_deployment uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_dep    public.widget_app_deployments;
  v_member public.widget_app_members;
  v_mode   text;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;

  select d.* into v_dep from public.widget_app_deployments d where d.id = p_deployment;
  if not found or v_dep.status <> 'active' then
    raise exception 'notDeployed' using errcode = 'P0001';
  end if;

  -- The deployer is the owner whether or not deploy wrote the row yet.
  if v_dep.deployer_id = v_uid then
    insert into public.widget_app_members (deployment_id, user_id, role, status)
      values (p_deployment, v_uid, 'owner', 'active')
      on conflict (deployment_id, user_id)
      do update set role = 'owner', status = 'active';
    return jsonb_build_object('role', 'owner', 'status', 'active');
  end if;

  select m.* into v_member
    from public.widget_app_members m
   where m.deployment_id = p_deployment and m.user_id = v_uid;
  if found then
    if v_member.status = 'banned' then
      raise exception 'banned' using errcode = '42501';
    end if;
    if v_member.status = 'active' then
      return jsonb_build_object('role', v_member.role, 'status', v_member.status);
    end if;
  end if;

  v_mode := coalesce(v_dep.manifest -> 'membership' ->> 'join', 'open');
  if v_mode = 'open' then
    insert into public.widget_app_members (deployment_id, user_id, role, status)
      values (p_deployment, v_uid, 'member', 'active')
      on conflict (deployment_id, user_id)
      do update set status = 'active'
      where public.widget_app_members.status <> 'banned';
  elsif v_mode = 'approval' then
    insert into public.widget_app_members (deployment_id, user_id, role, status)
      values (p_deployment, v_uid, 'member', 'pending')
      on conflict (deployment_id, user_id)
      do update set status = 'pending'
      where public.widget_app_members.status not in ('banned', 'active');
  else
    raise exception 'joinClosed' using errcode = '42501';
  end if;

  select m.* into v_member
    from public.widget_app_members m
   where m.deployment_id = p_deployment and m.user_id = v_uid;
  return jsonb_build_object('role', v_member.role, 'status', v_member.status);
end;
$$;

grant execute on function public.widget_app_join(uuid) to authenticated;

/**
 * Discovery: what a viewer may know about /<username>/apps/<slug> before
 * joining. Name and join mode only — never the manifest's routes, collections,
 * secrets names or egress list (those are the deployer's, through their own
 * Backend tab). `jsonb_build_object('found', false)` when nothing is live.
 */
create or replace function public.widget_app_info(p_username text, p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_dep    public.widget_app_deployments;
  v_mode   text;
  v_role   text;
  v_status text;
begin
  select d.* into v_dep
    from public.widget_app_deployments d
    join public.profiles p on p.id = d.deployer_id
   where p.username = p_username
     and d.slug = p_slug
     and d.status = 'active'
   limit 1;
  if not found then
    return jsonb_build_object('found', false);
  end if;

  v_mode := coalesce(v_dep.manifest -> 'membership' ->> 'join', 'open');
  v_role := private.widget_app_role_of(v_dep.id, v_uid);
  select m.status into v_status
    from public.widget_app_members m
   where m.deployment_id = v_dep.id and m.user_id = v_uid;

  return jsonb_build_object(
    'found', true,
    'id', v_dep.id,
    'name', coalesce(v_dep.manifest ->> 'name', v_dep.slug),
    'slug', v_dep.slug,
    'join', v_mode,
    'ownerUsername', p_username,
    'canonical', public.widget_app_canonical(v_dep.lineage_id) = v_dep.id,
    -- Actionable: signed in, the door is open, and not already in, waiting or banned.
    'canJoin', v_uid is not null
      and v_mode in ('open', 'approval')
      and v_role = 'user'
      and coalesce(v_status, '') not in ('pending', 'banned'),
    'myRole', v_role,
    'myStatus', v_status
  );
end;
$$;

grant execute on function public.widget_app_info(text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- RPCs — ctx.db (service role; the host validates the invocation token and
-- passes the deployment it resolved, never one the backend named).
-- ---------------------------------------------------------------------------

/**
 * The `where` DSL → one SQL predicate over `r.data`, built with format()/%L so
 * values travel as literals and keys are regex-bounded identifiers:
 *
 *   { field: <scalar|object> }                 → data @> {"field": value}
 *   { field: { op: 'eq'|'ne'|'gt'|'gte'|'lt'|'lte'|'in'|'contains', value } }
 *                                              → (data -> 'field') <op> value
 *
 * jsonb ordering applies to gt/gte/lt/lte (numeric for numbers, textual for
 * strings); `in` takes an array; `contains` is `@>` on the field. Raises
 * 'badWhere' / 'badField' / 'badOp' (22023) for a malformed filter — a program
 * error the backend author should see, not an empty result.
 */
create or replace function private.widget_app_rows_where(p_where jsonb)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_parts text[] := array[]::text[];
  v_key   text;
  v_val   jsonb;
  v_op    text;
  v_arg   jsonb;
begin
  if p_where is null or jsonb_typeof(p_where) = 'null' then
    return 'true';
  end if;
  if jsonb_typeof(p_where) <> 'object' then
    raise exception 'badWhere' using errcode = '22023';
  end if;

  for v_key, v_val in select key, value from jsonb_each(p_where) loop
    if v_key !~ '^[A-Za-z_][A-Za-z0-9_]{0,63}$' then
      raise exception 'badField' using errcode = '22023';
    end if;

    if jsonb_typeof(v_val) = 'object' and jsonb_typeof(v_val -> 'op') = 'string' then
      v_op := v_val ->> 'op';
      if not (v_val ? 'value') then
        raise exception 'badWhere' using errcode = '22023';
      end if;
      v_arg := v_val -> 'value';
      case v_op
        when 'eq' then
          v_parts := v_parts || format('(r.data -> %L) = %L::jsonb', v_key, v_arg::text);
        when 'ne' then
          v_parts := v_parts || format('(r.data -> %L) is distinct from %L::jsonb', v_key, v_arg::text);
        when 'gt' then
          v_parts := v_parts || format('(r.data -> %L) > %L::jsonb', v_key, v_arg::text);
        when 'gte' then
          v_parts := v_parts || format('(r.data -> %L) >= %L::jsonb', v_key, v_arg::text);
        when 'lt' then
          v_parts := v_parts || format('(r.data -> %L) < %L::jsonb', v_key, v_arg::text);
        when 'lte' then
          v_parts := v_parts || format('(r.data -> %L) <= %L::jsonb', v_key, v_arg::text);
        when 'in' then
          if jsonb_typeof(v_arg) <> 'array' then
            raise exception 'badWhere' using errcode = '22023';
          end if;
          v_parts := v_parts || format('(r.data -> %L) = any (select jsonb_array_elements(%L::jsonb))', v_key, v_arg::text);
        when 'contains' then
          v_parts := v_parts || format('(r.data -> %L) @> %L::jsonb', v_key, v_arg::text);
        else
          raise exception 'badOp' using errcode = '22023';
      end case;
    else
      v_parts := v_parts || format('r.data @> %L::jsonb', jsonb_build_object(v_key, v_val)::text);
    end if;
  end loop;

  if coalesce(array_length(v_parts, 1), 0) = 0 then
    return 'true';
  end if;
  return array_to_string(v_parts, ' and ');
end;
$$;

/** `sort` → an ORDER BY list. Null → created_at asc; `-` prefix → desc;
 *  created_at / updated_at / id are the columns, anything else a data field. */
create or replace function private.widget_app_rows_order(p_sort text)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_sort text := nullif(btrim(coalesce(p_sort, '')), '');
  v_dir  text := 'asc';
  v_name text;
begin
  if v_sort is null then
    return 'r.created_at asc, r.id asc';
  end if;
  if left(v_sort, 1) = '-' then
    v_dir := 'desc';
    v_name := substring(v_sort from 2);
  else
    v_name := v_sort;
  end if;
  if v_name in ('created_at', 'updated_at', 'id') then
    return format('r.%I %s, r.id asc', v_name, v_dir);
  end if;
  if v_name !~ '^[A-Za-z_][A-Za-z0-9_]{0,63}$' then
    raise exception 'badSort' using errcode = '22023';
  end if;
  return format('(r.data -> %L) %s nulls last, r.id asc', v_name, v_dir);
end;
$$;

/**
 * Write one document, enforcing the plan's row ceiling atomically (0148's
 * widget_api_record_put). An UPDATE of a live id costs nothing; only a
 * genuinely new live row — a fresh id or a revived tombstone — is counted, and
 * at the cap the write returns NULL rather than evicting. Returns the row as
 * {id, data, createdBy, createdAt, updatedAt}.
 */
create or replace function public.widget_app_rows_put(
  p_deployment uuid,
  p_collection text,
  p_id         text,
  p_data       jsonb,
  p_created_by uuid,
  p_row_cap    integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_live  boolean;
  v_count integer;
  v_row   public.widget_app_rows;
begin
  if p_deployment is null then
    raise exception 'notDeployed' using errcode = '22023';
  end if;
  if p_collection is null or p_collection !~ '^[a-z0-9_]([a-z0-9_-]{0,46}[a-z0-9])?$' then
    raise exception 'badCollection' using errcode = '22023';
  end if;
  if p_id is null or char_length(p_id) < 1 or char_length(p_id) > 120 then
    raise exception 'badId' using errcode = '22023';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'badData' using errcode = '22023';
  end if;
  if pg_column_size(p_data) > 16384 then
    raise exception 'tooLarge' using errcode = '22023';
  end if;

  select (not r.deleted) into v_live
    from public.widget_app_rows r
   where r.deployment_id = p_deployment and r.collection = p_collection and r.id = p_id;
  v_live := coalesce(v_live, false);

  if not v_live then
    -- Lock the quota row so the count we read is the count we write against.
    select q.rows into v_count
      from public.widget_app_quota q
     where q.deployment_id = p_deployment
       for update;
    if not found then
      insert into public.widget_app_quota (deployment_id, rows)
        values (p_deployment, 0)
        on conflict (deployment_id) do nothing;
      select q.rows into v_count
        from public.widget_app_quota q
       where q.deployment_id = p_deployment
         for update;
      v_count := coalesce(v_count, 0);
    end if;
    if v_count >= greatest(coalesce(p_row_cap, 0), 0) then
      return null;
    end if;
  end if;

  insert into public.widget_app_rows as r
    (deployment_id, collection, id, data, created_by)
  values (p_deployment, p_collection, p_id, p_data, p_created_by)
  on conflict (deployment_id, collection, id) do update
    set data       = excluded.data,
        deleted    = false,
        -- A revived tombstone is a new document: new author, new birth. A live
        -- row keeps its provenance even when the owner edits it (0148).
        created_by = case when r.deleted then excluded.created_by else r.created_by end,
        created_at = case when r.deleted then now() else r.created_at end
  returning r.* into v_row;

  if not v_live then
    update public.widget_app_quota
       set rows = rows + 1
     where deployment_id = p_deployment;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'data', v_row.data,
    'createdBy', v_row.created_by,
    'createdAt', v_row.created_at,
    'updatedAt', v_row.updated_at
  );
end;
$$;

revoke all on function public.widget_app_rows_put(uuid, text, text, jsonb, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.widget_app_rows_put(uuid, text, text, jsonb, uuid, integer)
  to service_role;

/** Tombstone one document and release its quota. False when there was no live
 *  row to remove. Old tombstones are purged opportunistically. */
create or replace function public.widget_app_rows_delete(
  p_deployment uuid,
  p_collection text,
  p_id         text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  update public.widget_app_rows r
     set deleted = true, data = '{}'::jsonb
   where r.deployment_id = p_deployment
     and r.collection = p_collection
     and r.id = p_id
     and not r.deleted;
  get diagnostics v_deleted = row_count;

  if v_deleted > 0 then
    update public.widget_app_quota
       set rows = greatest(0, rows - v_deleted)
     where deployment_id = p_deployment;
  end if;

  -- The table is not published, so a hard delete of a week-old tombstone
  -- discloses nothing; this keeps the key space from filling with ghosts.
  delete from public.widget_app_rows r
   where r.deployment_id = p_deployment
     and r.collection = p_collection
     and r.deleted
     and r.updated_at < now() - interval '7 days';

  return v_deleted > 0;
end;
$$;

revoke all on function public.widget_app_rows_delete(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.widget_app_rows_delete(uuid, text, text) to service_role;

/** ctx.db.find — live documents matching the `where` DSL, sorted, paged.
 *  Limit clamped to 1..1000, offset to 0..100000. */
create or replace function public.widget_app_rows_find(
  p_deployment uuid,
  p_collection text,
  p_where      jsonb,
  p_sort       text,
  p_limit      integer,
  p_offset     integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_pred   text := private.widget_app_rows_where(p_where);
  v_order  text := private.widget_app_rows_order(p_sort);
  v_limit  integer := least(greatest(coalesce(p_limit, 100), 1), 1000);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 100000);
  v_out    jsonb;
begin
  execute format(
    $q$
      select coalesce(jsonb_agg(page.doc order by page.ord), '[]'::jsonb)
        from (
          select jsonb_build_object(
                   'id', r.id,
                   'data', r.data,
                   'createdBy', r.created_by,
                   'createdAt', r.created_at,
                   'updatedAt', r.updated_at
                 ) as doc,
                 row_number() over (order by %s) as ord
            from public.widget_app_rows r
           where r.deployment_id = $1
             and r.collection = $2
             and not r.deleted
             and (%s)
           order by ord
           limit %s offset %s
        ) page
    $q$,
    v_order, v_pred, v_limit, v_offset
  )
  into v_out
  using p_deployment, p_collection;

  return coalesce(v_out, '[]'::jsonb);
end;
$$;

revoke all on function public.widget_app_rows_find(uuid, text, jsonb, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.widget_app_rows_find(uuid, text, jsonb, text, integer, integer)
  to service_role;

/** ctx.db.count — live documents matching the same `where` DSL. */
create or replace function public.widget_app_rows_count(
  p_deployment uuid,
  p_collection text,
  p_where      jsonb
)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_pred  text := private.widget_app_rows_where(p_where);
  v_count bigint;
begin
  execute format(
    $q$
      select count(*)
        from public.widget_app_rows r
       where r.deployment_id = $1
         and r.collection = $2
         and not r.deleted
         and (%s)
    $q$,
    v_pred
  )
  into v_count
  using p_deployment, p_collection;

  return least(coalesce(v_count, 0), 2147483647)::integer;
end;
$$;

revoke all on function public.widget_app_rows_count(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.widget_app_rows_count(uuid, text, jsonb) to service_role;

/** Per-day metering, upsert-add on (deployment, today, trigger). Best-effort:
 *  never on the invocation's critical path. */
create or replace function public.widget_app_usage_bump(
  p_deployment  uuid,
  p_trigger     text,
  p_invocations integer,
  p_errors      integer,
  p_wall_ms     bigint,
  p_wa_calls    integer,
  p_ai_tokens   integer
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.widget_app_usage as u
    (deployment_id, day, trigger, invocations, errors, wall_ms, wa_calls, ai_tokens)
  values (
    p_deployment, current_date, p_trigger,
    coalesce(p_invocations, 0), coalesce(p_errors, 0), coalesce(p_wall_ms, 0),
    coalesce(p_wa_calls, 0), coalesce(p_ai_tokens, 0)
  )
  on conflict (deployment_id, day, trigger) do update
    set invocations = u.invocations + excluded.invocations,
        errors      = u.errors + excluded.errors,
        wall_ms     = u.wall_ms + excluded.wall_ms,
        wa_calls    = u.wa_calls + excluded.wa_calls,
        ai_tokens   = u.ai_tokens + excluded.ai_tokens;
$$;

revoke all on function public.widget_app_usage_bump(uuid, text, integer, integer, bigint, integer, integer)
  from public, anon, authenticated;
grant execute on function public.widget_app_usage_bump(uuid, text, integer, integer, bigint, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- Converter provenance (Part M): a bot or agent deployment turned into an app
-- records where it went and pauses with reason 'migrated'. Both CHECKs are
-- re-stated whole with the new value (0112's bots_pause_reason_chk, 0069's
-- inline agent_deployments_pause_reason_check).
-- ---------------------------------------------------------------------------
alter table public.bots
  add column if not exists migrated_to uuid;
alter table public.bots
  drop constraint if exists bots_pause_reason_chk;
alter table public.bots
  add constraint bots_pause_reason_chk
  check (pause_reason is null or pause_reason in ('user', 'failing', 'privacy', 'migrated'));

alter table public.agent_deployments
  add column if not exists migrated_to uuid;
alter table public.agent_deployments
  drop constraint if exists agent_deployments_pause_reason_check;
alter table public.agent_deployments
  add constraint agent_deployments_pause_reason_check
  check (pause_reason is null or pause_reason in ('user', 'credits', 'privacy', 'migrated'));

-- A backend's ctx.ai spend settles as its own usage kind (0036 list, kept whole).
alter table public.ai_usage_events
  drop constraint if exists ai_usage_events_kind_check;
alter table public.ai_usage_events
  add constraint ai_usage_events_kind_check
  check (kind in ('widget', 'link', 'title', 'bot', 'agent', 'copilot', 'widget-app'));

-- ---------------------------------------------------------------------------
-- sanitize_widget_files, re-bounded. Body verbatim from 0149 with two caps
-- moved to app/widgets/files.ts's current values: MAX_FILES 32 → 48 (an app
-- widget carries app.json and backend/** beside its frontend), and the
-- per-file cap 100000 → 300000 (MAX_FILE_CHARS = MAX_TREE_CHARS there; the
-- 100000 was pre-existing drift). CREATE OR REPLACE keeps the function's OID,
-- so sanitize_widget_artifact (LANGUAGE sql, bound at its own CREATE) keeps
-- calling it without being restated.
-- ---------------------------------------------------------------------------
create or replace function public.sanitize_widget_files(p_files jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_files is null or jsonb_typeof(p_files) <> 'array' then null
    else (
      select case
        when count(*) < 2 then null
        when count(*) > 48 then null
        when max(length(f.code)) > 300000 then null
        when coalesce(sum(length(f.code)), 0) > 300000 then null
        when not bool_or(f.path = 'index.js') then null
        else jsonb_agg(jsonb_build_object('path', f.path, 'code', f.code) order by f.ord)
      end
      from (
        select distinct on (c.path) c.path, c.code, c.ord
        from (
          select
            e.value ->> 'path' as path,
            e.value ->> 'code' as code,
            e.ord as ord
          from jsonb_array_elements(p_files) with ordinality as e(value, ord)
          where jsonb_typeof(e.value) = 'object'
            and jsonb_typeof(e.value -> 'path') = 'string'
            and jsonb_typeof(e.value -> 'code') = 'string'
            and length(e.value ->> 'path') between 1 and 120
            and (e.value ->> 'path') ~ '^[A-Za-z0-9._/-]+$'
            and (e.value ->> 'path') !~ '^/'
            and (e.value ->> 'path') !~ '/$'
            and (e.value ->> 'path') !~ '//'
            and (e.value ->> 'path') !~ '(^|/)\.\.?(/|$)'
            and array_length(string_to_array(e.value ->> 'path', '/'), 1) <= 5
            and (e.value ->> 'path') ~ '\.(js|json|css|md)$'
          order by e.ord
          limit 200
        ) c
        order by c.path, c.ord desc
      ) f
    )
  end;
$$;

comment on function public.sanitize_widget_files(jsonb) is
  'A published widget version''s file tree, rebuilt field-by-field under the same path/size rules as app/widgets/files.ts (48 files, 300k chars). Null for anything that is not a real (2+ file) tree.';
