-- Fix: the ai_usage_events.kind CHECK from 0018_credits.sql only allowed
-- ('widget','link','title','bot','agent') — it predates the Copilot's platform path.
-- settle_credits() writes an ai_usage_events row with kind = the hold's meta 'kind', so a
-- platform-mode Copilot turn (kind 'copilot') violated the CHECK, aborting the whole
-- settle transaction. The hold then stayed active (never charged, never released) and the
-- reconcile sweep kept re-failing on it: the operator ate the Anthropic spend and the user
-- was never billed. Widen the allow-list to include 'copilot' (and keep 'agent', now that
-- the Agents run path is credit-gated) so every metered surface settles cleanly.

alter table public.ai_usage_events
  drop constraint if exists ai_usage_events_kind_check;

alter table public.ai_usage_events
  add constraint ai_usage_events_kind_check
  check (kind in ('widget', 'link', 'title', 'bot', 'agent', 'copilot'));
