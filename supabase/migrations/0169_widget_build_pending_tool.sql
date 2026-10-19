-- A run_js call the SERVER-side build loop needs the user's TAB to execute.
--
-- The agent's console is the widget's REPL frame in the browser (that is where ctx.data
-- and the user's connections live); the loop runs in a Worker. So the loop parks the
-- call here, the tab that has the widget open executes it and answers through
-- /api/widgets/jobs/:id/tool-result, and the loop polls the row — the copilot_runs
-- pending_confirm pattern (0150). First answer wins; a timeout is an error result.
--
-- Shape: { toolUseId, name: 'run_js', input, askedAt, result?, answeredAt? }
-- (app/codegen/replTool.ts). Service-role writes; RLS unchanged (owner SELECT from
-- 0042 scopes realtime, which is how another device sees the request).

alter table public.widget_build_jobs
  add column if not exists pending_tool jsonb;

comment on column public.widget_build_jobs.pending_tool is
  'A run_js call parked for the owner''s tab to execute: { toolUseId, name, input, askedAt, result?, answeredAt? }. Cleared when the loop reads the answer.';
