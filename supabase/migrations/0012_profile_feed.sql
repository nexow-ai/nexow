-- Public profile feed: owner-authored posts with optional image/video media.
--
-- Public pages read profiles + posts without signing in. Owners can create,
-- update and delete their own posts; media files live in the public
-- `profile-posts` bucket under `<auth.uid()>/...`.

create table if not exists public.profile_posts (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references public.profiles(id) on delete cascade,
  body        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint profile_posts_body_len check (body is null or char_length(body) <= 2000)
);

create index if not exists profile_posts_profile_created_idx
  on public.profile_posts (profile_id, created_at desc);

create table if not exists public.profile_post_media (
  id            uuid primary key default gen_random_uuid(),
  post_id       uuid not null references public.profile_posts(id) on delete cascade,
  profile_id    uuid not null references public.profiles(id) on delete cascade,
  url           text not null,
  storage_path  text not null,
  media_type    text not null,
  position      integer not null default 0,
  created_at    timestamptz not null default now(),

  constraint profile_post_media_type check (media_type in ('image', 'video')),
  constraint profile_post_media_position check (position >= 0)
);

create index if not exists profile_post_media_post_position_idx
  on public.profile_post_media (post_id, position);

alter table public.profile_posts enable row level security;
alter table public.profile_post_media enable row level security;

-- Public read; owner-only writes.
drop policy if exists "Profile posts are viewable by everyone" on public.profile_posts;
create policy "Profile posts are viewable by everyone"
  on public.profile_posts for select
  using (true);

drop policy if exists "Users create their own profile posts" on public.profile_posts;
create policy "Users create their own profile posts"
  on public.profile_posts for insert
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users update their own profile posts" on public.profile_posts;
create policy "Users update their own profile posts"
  on public.profile_posts for update
  using ((select auth.uid()) = profile_id)
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users delete their own profile posts" on public.profile_posts;
create policy "Users delete their own profile posts"
  on public.profile_posts for delete
  using ((select auth.uid()) = profile_id);

drop policy if exists "Profile post media is viewable by everyone" on public.profile_post_media;
create policy "Profile post media is viewable by everyone"
  on public.profile_post_media for select
  using (true);

drop policy if exists "Users create their own profile post media" on public.profile_post_media;
create policy "Users create their own profile post media"
  on public.profile_post_media for insert
  with check (
    (select auth.uid()) = profile_id
    and exists (
      select 1
      from public.profile_posts p
      where p.id = post_id
        and p.profile_id = (select auth.uid())
    )
  );

drop policy if exists "Users update their own profile post media" on public.profile_post_media;
create policy "Users update their own profile post media"
  on public.profile_post_media for update
  using ((select auth.uid()) = profile_id)
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users delete their own profile post media" on public.profile_post_media;
create policy "Users delete their own profile post media"
  on public.profile_post_media for delete
  using ((select auth.uid()) = profile_id);

grant select on table public.profile_posts, public.profile_post_media to anon, authenticated;
grant insert, update, delete on table public.profile_posts, public.profile_post_media to authenticated;

-- Public media bucket. Objects stay owner-foldered for writes.
insert into storage.buckets (id, name, public)
values ('profile-posts', 'profile-posts', true)
on conflict (id) do nothing;

drop policy if exists "Profile post media files are publicly readable" on storage.objects;
create policy "Profile post media files are publicly readable"
  on storage.objects for select
  using (bucket_id = 'profile-posts');

drop policy if exists "Users manage their own profile post media files (insert)" on storage.objects;
create policy "Users manage their own profile post media files (insert)"
  on storage.objects for insert
  with check (
    bucket_id = 'profile-posts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users manage their own profile post media files (update)" on storage.objects;
create policy "Users manage their own profile post media files (update)"
  on storage.objects for update
  using (
    bucket_id = 'profile-posts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'profile-posts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users manage their own profile post media files (delete)" on storage.objects;
create policy "Users manage their own profile post media files (delete)"
  on storage.objects for delete
  using (
    bucket_id = 'profile-posts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

grant select on storage.objects to anon;
grant select, insert, update, delete on storage.objects to authenticated;

-- Enable Realtime for the feed tables without failing on re-runs.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profile_posts'
  ) then
    alter publication supabase_realtime add table public.profile_posts;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profile_post_media'
  ) then
    alter publication supabase_realtime add table public.profile_post_media;
  end if;
end $$;
