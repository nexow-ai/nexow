-- Widget build likes: a lightweight positive signal — "this build went well" —
-- for one build turn's version.
--
-- Reached from the small "Went well" thumbs-up next to "Report build" under every
-- settled assistant turn that actually produced a version (PromptChat.vue). Unlike
-- the report flow (0125) this carries no free text: one click, one row. A liker can
-- only record one like per version (the unique constraint below) — a second click
-- for the same version (a reload that lost the client's session-only "already
-- liked" state, or another device) is treated as an idempotent success by the
-- route, not a duplicate row.
--
-- All writes are service-role (the route validates + inserts); the liker can read
-- back their own rows (0042/0125 precedent).

create table if not exists public.widget_build_likes (
  id          uuid primary key default gen_random_uuid(),
  liker_id    uuid not null references auth.users on delete cascade,
  widget_id   text not null,
  message_id  text,
  turn_id     text,
  version_id  text not null,
  created_at  timestamptz not null default now(),

  constraint widget_build_likes_unique unique (liker_id, version_id)
);

-- Per-widget tally (not currently surfaced in the UI, but the natural read once it
-- is — how many likes has this widget's builds collected).
create index if not exists widget_build_likes_widget_created_idx
  on public.widget_build_likes (widget_id, created_at desc);

alter table public.widget_build_likes enable row level security;

-- Owner READ only; every write happens through the service-role server route
-- (0042/widget_build_jobs, 0125/widget_build_reports precedent).
drop policy if exists "Users read their own build likes" on public.widget_build_likes;
create policy "Users read their own build likes"
  on public.widget_build_likes for select
  using ((select auth.uid()) = liker_id);

grant select on table public.widget_build_likes to authenticated;
grant select, insert, update, delete on table public.widget_build_likes to service_role;

-- Reuses the community rate-guard trigger (0043) at a looser cap than
-- widget_build_reports (0125): a like is one click with no free text, so it's
-- cheaper to send and less likely to be deliberately spammed. Runs regardless of
-- which role inserts, so it backstops the route's own per-IP limit.
drop trigger if exists widget_build_likes_rate_guard on public.widget_build_likes;
create trigger widget_build_likes_rate_guard
  before insert on public.widget_build_likes
  for each row execute procedure private.community_rate_guard('liker_id', '10', '60');
