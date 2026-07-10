-- Posts are editable by their owner for one hour after creation. Counter bumps
-- from like/comment triggers use security definer and are unaffected.

drop policy if exists "Users update their own profile posts" on public.profile_posts;
create policy "Users update their own profile posts"
  on public.profile_posts for update
  using (
    (select auth.uid()) = profile_id
    and created_at > now() - interval '1 hour'
  )
  with check (
    (select auth.uid()) = profile_id
    and created_at > now() - interval '1 hour'
  );
