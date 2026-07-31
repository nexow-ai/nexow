-- Shared dashboards: a screen the owner EXPLICITLY published to their public
-- profile. Visitors (including anon) see a read-only copy at
-- /<username>/d/<slug>; nothing is shared until the owner inserts a row, so
-- "default: none" falls out of the table's existence semantics.
--
-- Follows the 0070_profile_boards template: a public table (NOT user_docs /
-- workspace_layouts — their owner-only RLS makes sharing impossible),
-- owner-only writes, explicit grants (the 0017/0048 lesson: a missing grant is
-- an opaque 42501), and sanitize-at-rest triggers (0065 boundary) so every read
-- path is safe by construction.
--
-- Columns:
--   screen_id    the owner's local dashboard id — the republish anchor (one
--                shared row per screen, updated in place so the URL is stable).
--   payload      a marketplace ScreenPayload (geometry + code), run through
--                sanitize_asset_payload('screen', …) at rest exactly like a
--                published screen asset.
--   widget_meta  per-widget viewer hints keyed by the payload widget ref:
--                { mode: 'live' | 'snapshot' | 'static',
--                  thumb?: data:image/… snapshot for keyed widgets,
--                  capturedAt?: iso timestamp, venues?: [venue ids] }.
--                'live' widgets run in the visitor's sandbox (keyless venues /
--                ctx.data.http); 'snapshot' widgets need the owner's keys, so
--                the visitor gets the frozen thumbnail instead.

create table if not exists public.shared_screens (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references public.profiles(id) on delete cascade,
  screen_id   text not null,
  slug        text not null,
  title       text not null,
  payload     jsonb not null,
  widget_meta jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint shared_screens_title_len check (char_length(title) between 1 and 80),
  constraint shared_screens_screen_id_len check (char_length(screen_id) between 1 and 80),
  constraint shared_screens_slug_format check (slug ~ '^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$'),
  constraint shared_screens_payload_len check (char_length(payload::text) <= 2000000),
  constraint shared_screens_widget_meta_len check (char_length(widget_meta::text) <= 6000000),
  constraint shared_screens_screen_unique unique (profile_id, screen_id),
  constraint shared_screens_slug_unique unique (profile_id, slug)
);

create index if not exists shared_screens_profile_idx
  on public.shared_screens (profile_id, created_at);

alter table public.shared_screens enable row level security;

-- Reads: a row's existence IS the share — readable by everyone including anon.
drop policy if exists "Shared screens are viewable by everyone" on public.shared_screens;
create policy "Shared screens are viewable by everyone"
  on public.shared_screens for select
  using (true);

-- Writes: owner only.
drop policy if exists "Users share their own screens" on public.shared_screens;
create policy "Users share their own screens"
  on public.shared_screens for insert
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users update their own shared screens" on public.shared_screens;
create policy "Users update their own shared screens"
  on public.shared_screens for update
  using ((select auth.uid()) = profile_id)
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users unshare their own screens" on public.shared_screens;
create policy "Users unshare their own screens"
  on public.shared_screens for delete
  using ((select auth.uid()) = profile_id);

grant select on table public.shared_screens to anon, authenticated;
grant insert, update, delete on table public.shared_screens to authenticated;

-- Server-clock updated_at (reuses the user_docs touch function) — this is the
-- "snapshot as of" date the visitor page shows.
drop trigger if exists shared_screens_touch on public.shared_screens;
create trigger shared_screens_touch
  before insert or update on public.shared_screens
  for each row execute function public.user_docs_touch();

-- Sanitize AT REST: the payload rides the marketplace screen sanitizer (code
-- only — prompts/history can never reach the table), and widget_meta is rebuilt
-- keeping only the fields a viewer needs, with thumbs constrained to data:image
-- URLs so a poisoned row can never smuggle a javascript: or remote URL into an
-- <img src>.
create or replace function public.tg_sanitize_shared_screen()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  k text;
  v jsonb;
  entry jsonb;
  cleaned jsonb := '{}'::jsonb;
  mode text;
  thumb text;
  kept integer := 0;
begin
  new.payload := public.sanitize_asset_payload('screen', new.payload);
  if new.payload is null then
    raise exception 'shared screen payload is empty';
  end if;

  for k, v in select key, value from jsonb_each(coalesce(new.widget_meta, '{}'::jsonb)) loop
    exit when kept >= 80;
    if jsonb_typeof(v) <> 'object' then continue; end if;
    mode := v ->> 'mode';
    if mode not in ('live', 'snapshot', 'static') then continue; end if;
    entry := jsonb_build_object('mode', mode);
    thumb := v ->> 'thumb';
    if thumb like 'data:image/%' and char_length(thumb) <= 400000 then
      entry := entry || jsonb_build_object('thumb', thumb);
    end if;
    if (v ->> 'capturedAt') is not null then
      entry := entry || jsonb_build_object('capturedAt', left(v ->> 'capturedAt', 40));
    end if;
    if jsonb_typeof(v -> 'venues') = 'array' then
      entry := entry || jsonb_build_object(
        'venues',
        coalesce(
          (select jsonb_agg(left(t.x, 40)) from (
            select jsonb_array_elements_text(v -> 'venues') as x limit 12
          ) t),
          '[]'::jsonb
        )
      );
    end if;
    cleaned := cleaned || jsonb_build_object(left(k, 80), entry);
    kept := kept + 1;
  end loop;
  new.widget_meta := cleaned;

  return new;
end $$;

drop trigger if exists sanitize_shared_screen on public.shared_screens;
create trigger sanitize_shared_screen
  before insert or update on public.shared_screens
  for each row execute function public.tg_sanitize_shared_screen();

-- Realtime membership now (guarded add, 0012 precedent) so live-updating shared
-- dashboards are a migration-free follow-up; the client does not subscribe yet.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'shared_screens'
  ) then
    alter publication supabase_realtime add table public.shared_screens;
  end if;
end $$;
