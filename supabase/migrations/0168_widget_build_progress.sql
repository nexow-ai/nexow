-- A live checkpoint of a running widget build's TRANSCRIPT, so a build that runs
-- detached (the tab closed, the widgets:build sweep picked it up) or on another
-- device is visible as it happens — the rows of what the agent is doing — rather
-- than as a bare spinner until the finished turn lands in user_docs.
--
-- Mirrors copilot_runs.progress (0150). Shape: { events: WidgetTurnEvent[], at: epoch ms }
-- (see app/codegen/turnEvents.ts; capped per TURN_EVENT_CAPS before every write).
-- Written throttled by the attached route and by the sweep, service-role only;
-- advisory — the settled turn in user_docs is the record. RLS is unchanged: the
-- owner-SELECT policy from 0042 already scopes realtime to the owner.

alter table public.widget_build_jobs
  add column if not exists progress jsonb;

comment on column public.widget_build_jobs.progress is
  'Live checkpoint of the running turn''s timeline: { events, at }. Written throttled by the route and the sweep; advisory, capped per TURN_EVENT_CAPS.';
