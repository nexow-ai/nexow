-- Keep every ai_usage_events kind after 0170 and 0171 both rewrite the check.
--
-- Each of those migrations drops and recreates ai_usage_events_kind_check, and the
-- last one to run is the list that sticks. 0171 already lists 'phone' and 'vm', but
-- 0170 does not list 'vm'. On a database where 0171 was applied before this branch
-- merged 0170, pushing 0170 afterwards would drop 'vm' and VM settles would fail
-- the check (the 0036 incident). This runs after both, so the list is whole either
-- way. Additive; deploy before the app.

alter table public.ai_usage_events
  drop constraint if exists ai_usage_events_kind_check;

alter table public.ai_usage_events
  add constraint ai_usage_events_kind_check
  -- Include 'nexow' (0176) so applying this after that migration does not
  -- drop a kind that already has rows.
  check (kind in ('widget', 'link', 'title', 'bot', 'agent', 'copilot', 'widget-app', 'phone', 'vm', 'nexow'));
