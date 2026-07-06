-- Fix profile image uploads on existing projects: table grants for profiles +
-- storage.objects privileges and upsert-safe UPDATE policies. Safe to re-run.

grant select, insert, update on table public.profiles to authenticated;

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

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

grant select on storage.buckets to anon, authenticated;
grant select on storage.objects to anon;
grant select, insert, update, delete on storage.objects to authenticated;
