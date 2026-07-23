-- Comments are editable by their owner for one hour after creation, mirroring
-- the profile_posts edit window (0020). Deletes stay unbounded.

drop policy if exists "Users update their own comments" on public.profile_post_comments;
create policy "Users update their own comments"
  on public.profile_post_comments for update
  using (
    (select auth.uid()) = profile_id
    and created_at > now() - interval '1 hour'
  )
  with check (
    (select auth.uid()) = profile_id
    and created_at > now() - interval '1 hour'
  );
