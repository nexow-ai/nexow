-- Bots ("cloud agents") — the cloud-executed sibling of a widget.
--
-- A widget is `render(ctx)` in a sandboxed browser iframe; a bot is a
-- declarative processor spec (Tier 1: no arbitrary code — the Cloudflare Workers
-- runtime blocks eval/new Function) that runs server-side on a schedule and emits
-- signals back to the user's widgets. See app/bots/contract.ts.
--
-- Persistence model differs from widgets (which are IndexedDB-first): because the
-- scheduler has no browser tab, the code/config AND the running state live here,
-- server-authoritative. Clients CRUD their own rows through RLS (like profiles);
-- the executor writes runs/signals/state with the service role (bypasses RLS).

-- ── bots ───────────────────────────────────────────────────────
-- One row per bot. `spec` holds the Tier-1 declarative processor spec;
-- `code` is reserved for the Tier-2 Workers-for-Platforms path and stays null.
create table if not exists public.bots (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users on delete cascade,
  title          text not null default 'Untitled bot',
  kind           text not null default 'processor',
  spec           jsonb not null default '{}'::jsonb,
  code           text,
  versions       jsonb not null default '[]'::jsonb,
  active_version text,
  trigger_type   text not null default 'schedule',
  schedule       text not null default '15m',
  enabled        boolean not null default false,
  -- Server-authoritative ctx.state + last-run bookkeeping. Written by the executor
  -- (service role); clients read these but the UI never writes them.
  state          jsonb not null default '{}'::jsonb,
  last_run_at    timestamptz,
  last_status    text,
  last_error     text,
  -- Due-ness pointer the scheduler selects on. Defaults to "now" so a freshly
  -- enabled bot runs on the next sweep; the executor advances it by the
  -- bot's interval after each run.
  next_run_at    timestamptz not null default now(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint bots_title_len check (char_length(title) <= 120),
  constraint bots_kind_chk  check (kind in ('processor', 'code')),
  constraint bots_trig_chk  check (trigger_type in ('schedule', 'manual')),
  constraint bots_status_chk check (last_status is null or last_status in ('ok', 'error', 'skipped'))
);

alter table public.bots enable row level security;

-- Owner-only CRUD (a bot is private user data — not public like profiles).
drop policy if exists "Users read their own bots" on public.bots;
create policy "Users read their own bots"
  on public.bots for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their own bots" on public.bots;
create policy "Users insert their own bots"
  on public.bots for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update their own bots" on public.bots;
create policy "Users update their own bots"
  on public.bots for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete their own bots" on public.bots;
create policy "Users delete their own bots"
  on public.bots for delete
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on table public.bots to authenticated;

-- The scheduler's hot query: enabled bots that are due. Partial index keeps
-- it small (only enabled rows) and ordered for the sweep.
create index if not exists bots_due_idx
  on public.bots (next_run_at)
  where enabled;

-- ── bot_runs ──────────────────────────────────────────────────────────
-- Append-only run history: one row per execution, with buffered logs + usage.
-- Inserted only by the executor (service role); owners read for the history UI.
create table if not exists public.bot_runs (
  id           uuid primary key default gen_random_uuid(),
  bot_id uuid not null references public.bots on delete cascade,
  user_id      uuid not null references auth.users on delete cascade,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  status       text not null default 'ok',
  duration_ms  integer,
  logs         jsonb not null default '[]'::jsonb,
  usage        jsonb,
  error        text,

  constraint bot_runs_status_chk check (status in ('ok', 'error', 'skipped'))
);

alter table public.bot_runs enable row level security;

drop policy if exists "Users read their own bot runs" on public.bot_runs;
create policy "Users read their own bot runs"
  on public.bot_runs for select
  using ((select auth.uid()) = user_id);

grant select on table public.bot_runs to authenticated;

create index if not exists bot_runs_bot_idx
  on public.bot_runs (bot_id, started_at desc);

-- ── bot_signals ───────────────────────────────────────────────────────
-- Outputs of `ctx.emit`. Inserted by the executor; owners read them, and the
-- client subscribes via Realtime to bridge them into the widget event bus under
-- the `bot:<id>` topic namespace.
create table if not exists public.bot_signals (
  id           uuid primary key default gen_random_uuid(),
  bot_id uuid not null references public.bots on delete cascade,
  user_id      uuid not null references auth.users on delete cascade,
  topic        text not null,
  payload      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);

alter table public.bot_signals enable row level security;

drop policy if exists "Users read their own bot signals" on public.bot_signals;
create policy "Users read their own bot signals"
  on public.bot_signals for select
  using ((select auth.uid()) = user_id);

grant select on table public.bot_signals to authenticated;

create index if not exists bot_signals_user_idx
  on public.bot_signals (user_id, created_at desc);

-- Publish signals for Realtime so subscribed clients get postgres_changes pushes.
-- RLS still governs visibility (authenticated role only sees its own rows). Guard
-- on the publication existing so a bare (non-Supabase) Postgres doesn't error.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'bot_signals'
  ) then
    alter publication supabase_realtime add table public.bot_signals;
  end if;
end $$;
