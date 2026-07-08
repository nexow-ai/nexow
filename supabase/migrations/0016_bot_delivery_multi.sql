-- Bots: MULTI-output delivery. A bot used to have a single delivery target
-- (notify OR bus). It can now fan each emitted signal to a SET of targets at once
-- (e.g. the alert inbox AND the widget bus), so `bots.delivery` becomes a text[]
-- holding one or more of ('notify','bus').
--
-- `bot_signals.delivery` stays a single text value: the executor FANS OUT at emit
-- time, inserting one signal row per target. That keeps the Realtime bridge and
-- the inbox query (delivery = 'notify') unchanged — each row is still "this signal,
-- delivered this one way".
--
-- Additive + idempotent (guards on the current column type / constraint names) so
-- it's safe to re-run and safe on a fresh DB where 0009 already ran.

-- Widen bots.delivery: text 'notify' -> text[] {'notify'}. Only when it hasn't
-- already been converted (data_type 'ARRAY' means it's a text[] from a prior run).
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'bots'
      and column_name = 'delivery'
      and data_type <> 'ARRAY'
  ) then
    alter table public.bots drop constraint if exists bots_delivery_chk;
    alter table public.bots alter column delivery drop default;
    alter table public.bots
      alter column delivery type text[]
      using case
        when delivery is null or delivery = '' then array['notify']::text[]
        else array[delivery]
      end;
    alter table public.bots alter column delivery set default array['notify']::text[];
  end if;
end $$;

-- Every element must be an allowed target, and the set must be non-empty (a bot
-- with no output would emit into the void).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bots_delivery_multi_chk') then
    alter table public.bots
      add constraint bots_delivery_multi_chk check (
        delivery <@ array['notify', 'bus']::text[]
        and coalesce(array_length(delivery, 1), 0) >= 1
      );
  end if;
end $$;
