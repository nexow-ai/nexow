-- Declared agents (app.json `agents`) run by the platform.
--
-- A scheduled agent is a widget_app_jobs row named `agent:<key>` (the prefix keeps it
-- apart from declared job names, which NAME_RE limits to [a-z0-9_-]), and each of its
-- runs is a widget_app_runs row with trigger 'agent' that fills the AI columns 0166
-- already reserved (summary, events, usage, model).

alter table public.widget_app_jobs
  drop constraint if exists widget_app_jobs_name_shape;
alter table public.widget_app_jobs
  add constraint widget_app_jobs_name_shape
    check (name ~ '^(agent:)?[a-z0-9]([a-z0-9_-]{0,46}[a-z0-9])?$');

alter table public.widget_app_runs
  drop constraint if exists widget_app_runs_trigger_check;
alter table public.widget_app_runs
  add constraint widget_app_runs_trigger_check
    check (trigger in ('job', 'api', 'event', 'tool', 'test', 'agent'));

-- events is a bounded timeline (server/utils/agentRunner.ts caps it at 64 KB); hold the
-- column to that so a run row can never grow past what the Agents tab will read.
alter table public.widget_app_runs
  drop constraint if exists widget_app_runs_events_size;
alter table public.widget_app_runs
  add constraint widget_app_runs_events_size
    check (events is null or pg_column_size(events) <= 131072);
