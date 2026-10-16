-- Let the server read and write the workspace layout.
--
-- Background Copilot runs (server/utils/copilotUserData.ts) now take screens and
-- widget boxes from workspace_layouts, the layout's only home since 0053, instead of
-- the legacy user_docs 'workspaces'/'screen' collections nothing writes any more.
-- They run with the service role, and 0053 granted this table to `authenticated`
-- only — so every read failed with 42501 "permission denied for table
-- workspace_layouts", and the run answered "No active screen — this account has no
-- workspace yet" over a canvas full of widgets. The 0017 lesson again: on this
-- project a table the server touches needs an explicit service_role grant.
--
-- select + update only. The run edits an existing layout under compare-and-set on
-- rev (the same guard as push_workspace_layout, 0062) and never inserts or deletes
-- one: an account without a row is told to open the app, which seeds it. The
-- service role bypasses RLS, so the owner scoping lives in the server code
-- (every query is filtered by the run's user id). Safe to re-run.
--
-- Apply via `supabase db push` (linked project) or paste in the Supabase SQL editor.

grant select, update on table public.workspace_layouts to service_role;
