-- The camera widget's photos and videos, in the account that took them.
--
-- A public bucket is the wrong place: the object is a picture of the user.
-- `camera-roll` is private. The owner reads it through a signed URL, and the
-- path is `<auth.uid()>/<clip id>.<ext>` — the same owner-folder rule as
-- avatars and profile-posts, without the public read.
--
-- The row is the gallery index (kind, filter, duration). The bucket is the
-- bytes. Deleting the account drops the rows via the profile FK; the objects
-- are listed by account_storage_objects, which now names this bucket.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'camera-roll',
  'camera-roll',
  false,
  52428800,
  array['image/jpeg', 'video/mp4', 'video/webm']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Users read their camera roll files" on storage.objects;
create policy "Users read their camera roll files"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'camera-roll'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users upload their camera roll files" on storage.objects;
create policy "Users upload their camera roll files"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'camera-roll'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users delete their camera roll files" on storage.objects;
create policy "Users delete their camera roll files"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'camera-roll'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- upload(..., { upsert: true }) is an UPDATE when the object already exists
-- (a retry after a dropped connection). Insert alone refuses that write.
drop policy if exists "Users replace their camera roll files" on storage.objects;
create policy "Users replace their camera roll files"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'camera-roll'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'camera-roll'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create table if not exists public.camera_roll (
  id           uuid primary key,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  kind         text not null check (kind in ('photo', 'video')),
  source       text not null check (source in ('camera', 'canvas', 'window')),
  filter_id    text not null default 'none',
  mime         text not null,
  storage_path text not null,
  width        integer not null default 0 check (width >= 0),
  height       integer not null default 0 check (height >= 0),
  duration_ms  integer not null default 0 check (duration_ms >= 0),
  bytes        integer not null check (bytes > 0 and bytes <= 52428800),
  created_at   timestamptz not null default now()
);

create index if not exists camera_roll_user_created_idx
  on public.camera_roll (user_id, created_at desc);

alter table public.camera_roll enable row level security;

drop policy if exists "Users read their camera roll" on public.camera_roll;
create policy "Users read their camera roll"
  on public.camera_roll for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users add to their camera roll" on public.camera_roll;
create policy "Users add to their camera roll"
  on public.camera_roll for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete their camera roll" on public.camera_roll;
create policy "Users delete their camera roll"
  on public.camera_roll for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Upsert retries an insert that already landed. PostgREST turns that into UPDATE.
drop policy if exists "Users replace their camera roll" on public.camera_roll;
create policy "Users replace their camera roll"
  on public.camera_roll for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on table public.camera_roll to authenticated;

-- Account deletion already removes objects by owner_id. Name this bucket too,
-- so a row whose owner_id was not stamped still leaves with the account.
create or replace function public.account_storage_objects(p_user uuid, p_limit integer default 500)
returns table (bucket_id text, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select o.bucket_id, o.name
  from storage.objects o
  where
    (o.bucket_id in ('avatars', 'banners', 'sync', 'profile-posts', 'camera-roll')
      and split_part(o.name, '/', 1) = p_user::text)
    or (o.bucket_id = 'dm-media'
      and split_part(o.name, '/', 1) = 'dm'
      and p_user::text = any (string_to_array(split_part(o.name, '/', 2), '_')))
    or (o.bucket_id = 'dm-media'
      and split_part(o.name, '/', 1) = 'g'
      and split_part(o.name, '/', 3) = p_user::text)
    or (o.bucket_id = 'dm-media'
      and split_part(o.name, '/', 1) = 'g'
      and split_part(o.name, '/', 2) in (
        select g.id::text from public.dm_groups g where g.creator_id = p_user
      ))
    or o.owner_id = p_user::text
  order by o.bucket_id, o.name
  limit greatest(1, least(coalesce(p_limit, 500), 1000));
$$;
