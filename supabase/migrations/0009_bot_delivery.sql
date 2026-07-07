-- Bots: delivery mode. A bot either NOTIFIES the user (its
-- signals land in the in-app alert inbox — the "where do I receive it" surface) or
-- feeds WIDGETS (signals broadcast to the widget bus). Condition processors default
-- to notify, digests to bus (the client sets the default; the user can override).
--
-- `delivery` is denormalized onto bot_signals at emit time so the Realtime
-- bridge can route each signal (inbox vs bus) without joining back to the bot.
-- Additive + idempotent so it's safe to re-run.

alter table public.bots
  add column if not exists delivery text not null default 'notify';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bots_delivery_chk') then
    alter table public.bots
      add constraint bots_delivery_chk check (delivery in ('notify', 'bus'));
  end if;
end $$;

alter table public.bot_signals
  add column if not exists delivery text not null default 'notify';
