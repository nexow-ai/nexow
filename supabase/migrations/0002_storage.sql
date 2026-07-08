-- Storage buckets for profile images (public) and cloud-sync bundles (private).
--
-- `avatars` / `banners`: public read (profile pics are shown across the app), but
-- a user may only write inside their own <uid>/ folder.
-- `sync`: fully private — the encrypted-at-rest state bundle. Only the owner can
-- read or write inside their own <uid>/ folder; nothing is world-readable.
--
-- Path convention everywhere: `<auth.uid()>/<filename>` so the first path segment
-- identifies the owner. storage.foldername(name)[1] returns that segment.

insert into storage.buckets (id, name, public)
values
  ('avatars', 'avatars', true),
  ('banners', 'banners', true),
  ('sync',    'sync',    false)
on conflict (id) do nothing;

-- ---- avatars + banners: public read, owner-scoped writes -------------------

drop policy if exists "Profile images are publicly readable" on storage.objects;
create policy "Profile images are publicly readable"
  on storage.objects for select
  using (bucket_id in ('avatars', 'banners'));

drop policy if exists "Users manage their own profile images (insert)" on storage.objects;
create policy "Users manage their own profile images (insert)"
  on storage.objects for insert
  with check (
    bucket_id in ('avatars', 'banners')
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users manage their own profile images (update)" on storage.objects;
create policy "Users manage their own profile images (update)"
  on storage.objects for update
  using (
    bucket_id in ('avatars', 'banners')
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id in ('avatars', 'banners')
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users manage their own profile images (delete)" on storage.objects;
create policy "Users manage their own profile images (delete)"
  on storage.objects for delete
  using (
    bucket_id in ('avatars', 'banners')
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- ---- sync: fully owner-scoped (no public read) -----------------------------

drop policy if exists "Users read their own sync bundles" on storage.objects;
create policy "Users read their own sync bundles"
  on storage.objects for select
  using (
    bucket_id = 'sync'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users write their own sync bundles (insert)" on storage.objects;
create policy "Users write their own sync bundles (insert)"
  on storage.objects for insert
  with check (
    bucket_id = 'sync'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users write their own sync bundles (update)" on storage.objects;
create policy "Users write their own sync bundles (update)"
  on storage.objects for update
  using (
    bucket_id = 'sync'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'sync'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users write their own sync bundles (delete)" on storage.objects;
create policy "Users write their own sync bundles (delete)"
  on storage.objects for delete
  using (
    bucket_id = 'sync'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- API roles need table privileges on storage.*; RLS policies above restrict rows.
grant select on storage.buckets to anon, authenticated;
grant select on storage.objects to anon;
grant select, insert, update, delete on storage.objects to authenticated;
