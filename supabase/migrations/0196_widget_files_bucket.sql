-- Files a widget holds: images, video, audio, PDF, Word and Excel documents.
--
-- A widget's version tree is text (index.js, lib/*.js, README.md…), capped at
-- 300k characters and copied whole into every version, so a 5 MB PDF can never
-- live in it. The tree holds a small POINTER instead — `assets/<name>.<ext>.json`
-- naming the file's sha256 — and the bytes live here, once, at
-- `<auth.uid()>/<sha256>.<ext>`. Content-addressed, so an edit is a NEW object and
-- every older version keeps pointing at the bytes it was saved with: the version
-- rail is the document's edit history.
--
-- Private, like `camera-roll`: these are the user's own documents (contracts,
-- spreadsheets, scans). The owner reads through a short-lived signed URL. A copy
-- goes to the public `profile-posts/<uid>/widget-files/` folder only when the
-- widget's code itself is made public (a marketplace release, a community share,
-- an open-source repo) — never as a side effect of storing it.
--
-- No UPDATE policy: an object is named by its own hash, so it never changes. A
-- second upload of the same bytes is a 409 the client treats as success.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'widget-files',
  'widget-files',
  false,
  52428800,
  array[
    'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/svg+xml',
    'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg',
    'audio/mpeg',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Users read their widget files" on storage.objects;
create policy "Users read their widget files"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'widget-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users upload their widget files" on storage.objects;
create policy "Users upload their widget files"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'widget-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users delete their widget files" on storage.objects;
create policy "Users delete their widget files"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'widget-files'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Account deletion removes objects by owner_id already. Name this bucket too, so
-- an object whose owner_id was not stamped still leaves with the account.
-- (Same body as 0167, plus 'widget-files'.)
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
    (o.bucket_id in ('avatars', 'banners', 'sync', 'profile-posts', 'camera-roll', 'widget-files')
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
