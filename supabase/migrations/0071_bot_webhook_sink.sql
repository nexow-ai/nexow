-- Bots: 'webhook' delivery. A bot can POST each emitted signal to an HTTPS URL
-- the user names (Discord/Slack/Telegram webhooks, their own server) — the first
-- delivery target that reaches OUTSIDE Nexow.
--
--   1. `bots.delivery` may now include 'webhook'.
--   2. `bots.webhook_sink` names WHERE those POSTs go — {"url": "https://…"}.
--
-- Like the db sink (0060), delivery happens server-side in the runner
-- (server/utils/botRunner.ts): no bot_signals row is inserted for the webhook
-- target, so the Realtime bridge and the inbox query are untouched. The URL is
-- re-validated server-side (https-only, no private hosts) before every POST —
-- this constraint only forbids "delivers to a webhook, target unknown".
--
-- Additive + idempotent (guards on constraint names) so it's safe to re-run and
-- safe on a fresh database.

alter table public.bots
  add column if not exists webhook_sink jsonb;

comment on column public.bots.webhook_sink is
  'Destination for ''webhook'' delivery: {"url": "https://..."}. Null unless ''webhook'' is wired.';

-- Widen the delivery allow-list to include 'webhook'. Drop-and-recreate (rather
-- than a second constraint) so the allowed set stays in exactly one place.
do $$
begin
  if exists (select 1 from pg_constraint where conname = 'bots_delivery_multi_chk') then
    alter table public.bots drop constraint bots_delivery_multi_chk;
  end if;

  alter table public.bots
    add constraint bots_delivery_multi_chk check (
      delivery <@ array['notify', 'bus', 'webhook', 'db']::text[]
      and coalesce(array_length(delivery, 1), 0) >= 1
    );
end $$;

-- 'webhook' delivery requires a well-formed sink. Shape only — the URL itself is
-- validated (https, no private hosts) in app/bots/contract.ts on both sides.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bots_webhook_sink_chk') then
    alter table public.bots
      add constraint bots_webhook_sink_chk check (
        not ('webhook' = any(delivery))
        or (
          webhook_sink is not null
          and jsonb_typeof(webhook_sink) = 'object'
          and coalesce(webhook_sink ->> 'url', '') like 'https://%'
        )
      );
  end if;
end $$;
