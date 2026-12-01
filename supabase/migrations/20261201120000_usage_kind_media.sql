-- Image / video generation (/api/ai/media and the Copilot's generate_media, on
-- OpenRouter) settles under its own ai_usage_events kind. Keeps every earlier kind
-- (0172, 0176). Additive; deploy before the app.

alter table public.ai_usage_events
  drop constraint if exists ai_usage_events_kind_check;

alter table public.ai_usage_events
  add constraint ai_usage_events_kind_check
  check (kind in ('widget', 'link', 'title', 'bot', 'agent', 'copilot', 'widget-app', 'phone', 'vm', 'nexow', 'media'));
