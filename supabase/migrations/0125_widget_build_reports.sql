-- Widget build reports: a user flagging a problem with one build turn.
--
-- Reached from the small "Report build" affordance under every settled assistant
-- turn in PromptChat.vue. The free-text message is always required. Opting into
-- "include debug info" additionally attaches that turn's prompt, generated code,
-- reply text/reasoning and recent runtime logs — assembled entirely client-side
-- (this table has no independent way to read a build's code or logs; widgets live
-- in user_docs, see 0039, and logs are device-local only, never replicated) and
-- shipped as one jsonb blob by /api/widgets/report.
--
-- All writes are service-role (the route validates + inserts); the reporter can
-- read back their own rows (0042 precedent), triage happens with the service role.

create table if not exists public.widget_build_reports (
  id            uuid primary key default gen_random_uuid(),
  reporter_id   uuid not null references auth.users on delete cascade,
  widget_id     text not null,
  message_id    text,
  turn_id       text,
  version_id    text,
  message       text not null,
  include_debug boolean not null default false,
  debug_payload jsonb,
  status        text not null default 'open' check (status in ('open', 'reviewed', 'dismissed', 'actioned')),
  created_at    timestamptz not null default now(),

  constraint widget_build_reports_message_len check (char_length(message) <= 4000)
);

-- The reporter's own history (not currently surfaced in the UI, but the SELECT
-- policy below needs it to be cheap if that changes).
create index if not exists widget_build_reports_reporter_created_idx
  on public.widget_build_reports (reporter_id, created_at desc);

-- Triage queue for the service role.
create index if not exists widget_build_reports_status_created_idx
  on public.widget_build_reports (status, created_at desc);

alter table public.widget_build_reports enable row level security;

-- Owner READ only; every write happens through the service-role server route
-- (0042/widget_build_jobs precedent).
drop policy if exists "Users read their own build reports" on public.widget_build_reports;
create policy "Users read their own build reports"
  on public.widget_build_reports for select
  using ((select auth.uid()) = reporter_id);

grant select on table public.widget_build_reports to authenticated;
grant select, insert, update, delete on table public.widget_build_reports to service_role;

-- Reuses the community rate-guard trigger (0043) at the same per-account cap as
-- community_reports: a build report is user-initiated and infrequent. Runs
-- regardless of which role inserts, so it backstops the route's own per-IP limit.
drop trigger if exists widget_build_reports_rate_guard on public.widget_build_reports;
create trigger widget_build_reports_rate_guard
  before insert on public.widget_build_reports
  for each row execute procedure private.community_rate_guard('reporter_id', '5', '30');
