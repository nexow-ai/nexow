-- Bots: the DATABASE delivery target. A bot could already fan its signals to the
-- alert inbox ('notify') and the widget bus ('bus'); it can now also append them as
-- rows to one of the user's own connected databases ('db').
--
-- Two additive pieces:
--   1. 'db' joins the allowed delivery set (widening the 0016 check constraint).
--   2. `bots.db_sink` names WHERE those rows go — {connectionId, table} — where
--      connectionId points at a bot_connections row (the same encrypted-credential
--      table Tier-2 brokers use, now also holding database credentials).
--
-- The sink is REQUIRED whenever 'db' is wired: a bot that delivers to a database it
-- can't name would drop every signal silently, so the constraint makes that state
-- unrepresentable rather than leaving it to the runner to notice.
--
-- Note that bot_signals rows are NOT written for 'db' delivery — the row in the
-- user's own table IS the delivery. The fan-out in botRunner skips it, so the
-- Realtime bridge and the inbox query (delivery = 'notify') are untouched.
--
-- Additive + idempotent (guards on constraint/column existence) so it's safe to
-- re-run and safe on a fresh database.

alter table public.bots
  add column if not exists db_sink jsonb;

comment on column public.bots.db_sink is
  'Destination for ''db'' delivery: {"connectionId": <bot_connections.id>, "table": "schema.table"}. Null unless ''db'' is wired.';

-- Widen the delivery allow-list to include 'db'. Drop-and-recreate (rather than a
-- second constraint) so the allowed set stays in exactly one place.
do $$
begin
  if exists (select 1 from pg_constraint where conname = 'bots_delivery_multi_chk') then
    alter table public.bots drop constraint bots_delivery_multi_chk;
  end if;

  alter table public.bots
    add constraint bots_delivery_multi_chk check (
      delivery <@ array['notify', 'bus', 'db']::text[]
      and coalesce(array_length(delivery, 1), 0) >= 1
    );
end $$;

-- 'db' delivery requires a well-formed sink. Shape only — the table identifier is
-- validated (and quoted) server-side in server/utils/botSink.ts before it reaches
-- any SQL; this just forbids "delivers to a database, target unknown".
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bots_db_sink_chk') then
    alter table public.bots
      add constraint bots_db_sink_chk check (
        not ('db' = any(delivery))
        or (
          db_sink is not null
          and jsonb_typeof(db_sink) = 'object'
          and coalesce(db_sink ->> 'connectionId', '') <> ''
          and coalesce(db_sink ->> 'table', '') <> ''
        )
      );
  end if;
end $$;
