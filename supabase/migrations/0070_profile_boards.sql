-- Moodboards: per-profile boards mixing live widgets, uploaded images/videos,
-- and pinned community posts. Boards render as tabs on the profile (the
-- Community panel's You tab, and the public /<username> page for public
-- boards).
--
-- Follows the 0012_profile_feed template: public tables (NOT user_docs — its
-- owner-only RLS makes sharing impossible), owner-only writes, explicit grants
-- (the 0017/0048 lesson: a missing grant is an opaque 42501). Visibility is
-- per board: 'public' rows are readable by everyone including anon, 'private'
-- rows only by their owner — enforced in RLS, so PostgREST reads need no
-- dedicated RPC.
--
-- Item kinds:
--   image / video  — file uploaded to the existing public `profile-posts`
--                    bucket at <uid>/boards/<boardId>/... (the 0012 storage
--                    policies are owner-foldered on the first path segment, so
--                    no new bucket or policy is needed); url + storage_path.
--   widget         — a code snapshot in `artifact`, sanitized at rest by
--                    trigger (0065 precedent) and rendered in the sandbox.
--   post           — a reference to a community post (`post_id`); hydrated
--                    live client-side so pins never go stale, and deleted
--                    posts vanish via FK cascade.

create table if not exists public.profile_boards (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references public.profiles(id) on delete cascade,
  title       text not null,
  description text,
  visibility  text not null default 'public',
  position    integer not null default 0,
  cover_url   text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint profile_boards_title_len check (char_length(title) between 1 and 80),
  constraint profile_boards_description_len check (description is null or char_length(description) <= 500),
  constraint profile_boards_visibility check (visibility in ('public', 'private')),
  constraint profile_boards_position check (position >= 0)
);

create index if not exists profile_boards_profile_position_idx
  on public.profile_boards (profile_id, position);

create table if not exists public.profile_board_items (
  id            uuid primary key default gen_random_uuid(),
  board_id      uuid not null references public.profile_boards(id) on delete cascade,
  profile_id    uuid not null references public.profiles(id) on delete cascade,
  kind          text not null,
  url           text,
  storage_path  text,
  artifact      jsonb,
  post_id       uuid references public.profile_posts(id) on delete cascade,
  position      integer not null default 0,
  span_x        smallint not null default 1,
  span_y        smallint not null default 1,
  created_at    timestamptz not null default now(),

  constraint profile_board_items_kind check (kind in ('image', 'video', 'widget', 'post')),
  constraint profile_board_items_position check (position >= 0),
  constraint profile_board_items_span_x check (span_x in (1, 2)),
  constraint profile_board_items_span_y check (span_y in (1, 2)),
  constraint profile_board_items_artifact_len
    check (artifact is null or char_length(artifact::text) <= 200000),
  -- Each kind carries exactly the payload it needs.
  constraint profile_board_items_payload check (
    case kind
      when 'image' then url is not null and post_id is null and artifact is null
      when 'video' then url is not null and post_id is null and artifact is null
      when 'widget' then artifact is not null and post_id is null
      when 'post' then post_id is not null and artifact is null and url is null
    end
  )
);

create index if not exists profile_board_items_board_position_idx
  on public.profile_board_items (board_id, position);
create index if not exists profile_board_items_post_idx
  on public.profile_board_items (post_id);

alter table public.profile_boards enable row level security;
alter table public.profile_board_items enable row level security;

-- Reads: public boards for everyone, private boards for their owner only.
drop policy if exists "Public boards are viewable by everyone" on public.profile_boards;
create policy "Public boards are viewable by everyone"
  on public.profile_boards for select
  using (visibility = 'public' or (select auth.uid()) = profile_id);

drop policy if exists "Board items follow their board's visibility" on public.profile_board_items;
create policy "Board items follow their board's visibility"
  on public.profile_board_items for select
  using (
    exists (
      select 1 from public.profile_boards b
      where b.id = board_id
        and (b.visibility = 'public' or b.profile_id = (select auth.uid()))
    )
  );

-- Writes: owner only; items must belong to a board the writer owns.
drop policy if exists "Users create their own boards" on public.profile_boards;
create policy "Users create their own boards"
  on public.profile_boards for insert
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users update their own boards" on public.profile_boards;
create policy "Users update their own boards"
  on public.profile_boards for update
  using ((select auth.uid()) = profile_id)
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users delete their own boards" on public.profile_boards;
create policy "Users delete their own boards"
  on public.profile_boards for delete
  using ((select auth.uid()) = profile_id);

drop policy if exists "Users create their own board items" on public.profile_board_items;
create policy "Users create their own board items"
  on public.profile_board_items for insert
  with check (
    (select auth.uid()) = profile_id
    and exists (
      select 1 from public.profile_boards b
      where b.id = board_id
        and b.profile_id = (select auth.uid())
    )
  );

drop policy if exists "Users update their own board items" on public.profile_board_items;
create policy "Users update their own board items"
  on public.profile_board_items for update
  using ((select auth.uid()) = profile_id)
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users delete their own board items" on public.profile_board_items;
create policy "Users delete their own board items"
  on public.profile_board_items for delete
  using ((select auth.uid()) = profile_id);

grant select on table public.profile_boards, public.profile_board_items to anon, authenticated;
grant insert, update, delete on table public.profile_boards, public.profile_board_items to authenticated;

-- Server-clock updated_at (reuses the user_docs touch function).
drop trigger if exists profile_boards_touch on public.profile_boards;
create trigger profile_boards_touch
  before insert or update on public.profile_boards
  for each row execute function public.user_docs_touch();

-- Widget snapshots sanitize AT REST (the 0065 boundary): prompts/usage never
-- reach the table, so every read path is safe by construction.
create or replace function public.tg_sanitize_board_item_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.artifact is not null and new.kind = 'widget' then
    new.artifact := public.sanitize_widget_artifact(new.artifact);
  end if;
  return new;
end $$;

drop trigger if exists sanitize_board_item_artifact on public.profile_board_items;
create trigger sanitize_board_item_artifact
  before insert or update of artifact on public.profile_board_items
  for each row execute function public.tg_sanitize_board_item_artifact();

-- Realtime membership now (guarded add, 0012 precedent) so live boards are a
-- migration-free follow-up; the client does not subscribe yet.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profile_boards'
  ) then
    alter publication supabase_realtime add table public.profile_boards;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profile_board_items'
  ) then
    alter publication supabase_realtime add table public.profile_board_items;
  end if;
end $$;
