-- Community social graph: follows, post likes, and flat post comments, plus the
-- denormalized counters + aggregated feed the in-app Community panel reads.
--
-- Builds on 0012_profile_feed (profile_posts / profile_post_media). Everything is
-- public-read (the feed is browsable signed-out) with owner-only writes, mirroring
-- the profile-feed policies. Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- Follows: follower_id follows following_id. One row per directed pair.
-- ---------------------------------------------------------------------------
create table if not exists public.profile_follows (
  follower_id  uuid not null references public.profiles(id) on delete cascade,
  following_id uuid not null references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),

  primary key (follower_id, following_id),
  constraint profile_follows_no_self check (follower_id <> following_id)
);

create index if not exists profile_follows_following_idx
  on public.profile_follows (following_id);

alter table public.profile_follows enable row level security;

drop policy if exists "Follows are viewable by everyone" on public.profile_follows;
create policy "Follows are viewable by everyone"
  on public.profile_follows for select
  using (true);

drop policy if exists "Users create their own follows" on public.profile_follows;
create policy "Users create their own follows"
  on public.profile_follows for insert
  with check ((select auth.uid()) = follower_id);

drop policy if exists "Users delete their own follows" on public.profile_follows;
create policy "Users delete their own follows"
  on public.profile_follows for delete
  using ((select auth.uid()) = follower_id);

-- ---------------------------------------------------------------------------
-- Likes: one row per (post, liker).
-- ---------------------------------------------------------------------------
create table if not exists public.profile_post_likes (
  post_id    uuid not null references public.profile_posts(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),

  primary key (post_id, profile_id)
);

create index if not exists profile_post_likes_profile_idx
  on public.profile_post_likes (profile_id);

alter table public.profile_post_likes enable row level security;

drop policy if exists "Likes are viewable by everyone" on public.profile_post_likes;
create policy "Likes are viewable by everyone"
  on public.profile_post_likes for select
  using (true);

drop policy if exists "Users create their own likes" on public.profile_post_likes;
create policy "Users create their own likes"
  on public.profile_post_likes for insert
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users delete their own likes" on public.profile_post_likes;
create policy "Users delete their own likes"
  on public.profile_post_likes for delete
  using ((select auth.uid()) = profile_id);

-- ---------------------------------------------------------------------------
-- Comments: flat (single level) for v1; parent_id reserved for future threading.
-- ---------------------------------------------------------------------------
create table if not exists public.profile_post_comments (
  id         uuid primary key default gen_random_uuid(),
  post_id    uuid not null references public.profile_posts(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  parent_id  uuid references public.profile_post_comments(id) on delete cascade,
  body       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint profile_post_comments_body_len check (char_length(body) between 1 and 1000)
);

create index if not exists profile_post_comments_post_created_idx
  on public.profile_post_comments (post_id, created_at desc);

alter table public.profile_post_comments enable row level security;

drop policy if exists "Comments are viewable by everyone" on public.profile_post_comments;
create policy "Comments are viewable by everyone"
  on public.profile_post_comments for select
  using (true);

drop policy if exists "Users create their own comments" on public.profile_post_comments;
create policy "Users create their own comments"
  on public.profile_post_comments for insert
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users update their own comments" on public.profile_post_comments;
create policy "Users update their own comments"
  on public.profile_post_comments for update
  using ((select auth.uid()) = profile_id)
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users delete their own comments" on public.profile_post_comments;
create policy "Users delete their own comments"
  on public.profile_post_comments for delete
  using ((select auth.uid()) = profile_id);

-- ---------------------------------------------------------------------------
-- Denormalized counters on profile_posts. Maintained by triggers so the counts
-- ride the existing Realtime `profile_posts` UPDATE — no per-post count queries.
-- ---------------------------------------------------------------------------
alter table public.profile_posts
  add column if not exists like_count    integer not null default 0,
  add column if not exists comment_count integer not null default 0;

-- security definer: a liker/commenter is not the post owner, so the counter
-- update must bypass the owner-only UPDATE policy on profile_posts.
create or replace function public.bump_post_like_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profile_posts set like_count = like_count + 1 where id = new.post_id;
  elsif tg_op = 'DELETE' then
    update public.profile_posts set like_count = greatest(like_count - 1, 0) where id = old.post_id;
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_likes_count on public.profile_post_likes;
create trigger profile_post_likes_count
  after insert or delete on public.profile_post_likes
  for each row execute procedure public.bump_post_like_count();

create or replace function public.bump_post_comment_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profile_posts set comment_count = comment_count + 1 where id = new.post_id;
  elsif tg_op = 'DELETE' then
    update public.profile_posts set comment_count = greatest(comment_count - 1, 0) where id = old.post_id;
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_comments_count on public.profile_post_comments;
create trigger profile_post_comments_count
  after insert or delete on public.profile_post_comments
  for each row execute procedure public.bump_post_comment_count();

-- ---------------------------------------------------------------------------
-- Aggregated feed. Returns posts joined to their author + counts + per-viewer
-- flags (liked_by_viewer / following_author) + media as jsonb, in one round trip.
--  - p_mode 'following' restricts to authors the caller follows (empty for anon).
--  - p_before is a keyset cursor: pass the created_at of the last row for the
--    next page. Ordered newest-first.
-- security invoker (default) so auth.uid() resolves to the caller and RLS applies;
-- every table read here is public-select, so anon callers work too.
-- ---------------------------------------------------------------------------
create or replace function public.community_feed(
  p_mode   text default 'discover',
  p_before timestamptz default null,
  p_limit  integer default 20
)
returns table (
  id                  uuid,
  profile_id          uuid,
  body                text,
  created_at          timestamptz,
  updated_at          timestamptz,
  like_count          integer,
  comment_count       integer,
  author_username     text,
  author_display_name text,
  author_avatar_url   text,
  liked_by_viewer     boolean,
  following_author    boolean,
  media               jsonb
)
language sql
stable
as $$
  select
    p.id,
    p.profile_id,
    p.body,
    p.created_at,
    p.updated_at,
    p.like_count,
    p.comment_count,
    pr.username,
    pr.display_name,
    pr.avatar_url,
    exists (
      select 1 from public.profile_post_likes l
      where l.post_id = p.id and l.profile_id = (select auth.uid())
    ) as liked_by_viewer,
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = (select auth.uid()) and f.following_id = p.profile_id
    ) as following_author,
    coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.position)
        from public.profile_post_media m
        where m.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where (p_before is null or p.created_at < p_before)
    and (
      p_mode is distinct from 'following'
      or exists (
        select 1 from public.profile_follows f2
        where f2.follower_id = (select auth.uid()) and f2.following_id = p.profile_id
      )
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

-- ---------------------------------------------------------------------------
-- Grants.
-- ---------------------------------------------------------------------------
grant select on table public.profile_follows, public.profile_post_likes, public.profile_post_comments to anon, authenticated;
grant insert, delete on table public.profile_follows, public.profile_post_likes to authenticated;
grant insert, update, delete on table public.profile_post_comments to authenticated;
grant execute on function public.community_feed(text, timestamptz, integer) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Realtime for likes/comments/follows (idempotent add). profile_posts is already
-- in the publication from 0012; its counter UPDATEs flow through that.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profile_post_likes'
  ) then
    alter publication supabase_realtime add table public.profile_post_likes;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profile_post_comments'
  ) then
    alter publication supabase_realtime add table public.profile_post_comments;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profile_follows'
  ) then
    alter publication supabase_realtime add table public.profile_follows;
  end if;
end $$;
