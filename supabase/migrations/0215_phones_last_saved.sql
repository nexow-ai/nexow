-- Phones: when the device was last saved, and a rent epoch for retries.
--
-- * `last_saved_at` — set when a stop's SAVE is confirmed (the instance is gone
--   and the phone's own image reads READY again). The handset shows it as "Last
--   saved 3 min ago" on a powered-off phone: the visible promise that apps,
--   accounts and files survive a power-off.
-- * `rent_epoch` — part of the first-rent idempotency key. A phone whose number
--   purchase failed had that rent REFUNDED; a retry must be a new charge, not a
--   replay of the settled-then-refunded hold (which would read as paid).
--
-- Both are OPTIONAL to the code (server/utils/phones/advance.ts writes them in
-- separate best-effort updates, and the client select falls back without
-- last_saved_at), so this can be applied before or after the deploy. Apply it
-- before promoting to main anyway: until then a retried refunded phone reuses
-- its old rent key.

alter table public.phones add column if not exists last_saved_at timestamptz;
alter table public.phones add column if not exists rent_epoch int not null default 0;

comment on column public.phones.last_saved_at is
  'When the device''s state was last saved into its image (a confirmed save on stop).';
comment on column public.phones.rent_epoch is
  'Bumped by a retry after a refunded first rent; part of the first-rent idempotency key.';
