-- Ordered badges the owner chose to pin on their public profile.
-- Shape: [{"id":"storyteller","tier":2,"kind":"achievement"}, ...]
-- Tiers are snapshotted at save so visitors can render without private reputation.

alter table public.profiles
  add column if not exists showcase_badges jsonb not null default '[]'::jsonb;

alter table public.profiles
  drop constraint if exists profiles_showcase_badges_is_array;

alter table public.profiles
  add constraint profiles_showcase_badges_is_array
  check (jsonb_typeof(showcase_badges) = 'array');

comment on column public.profiles.showcase_badges is
  'Public badge showcase: ordered jsonb array of {id, tier, kind}, max 6 enforced client-side.';
