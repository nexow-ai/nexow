-- Reactions follow the post's visibility, like 0078 did for media/likes/
-- comments: you can only see or add reactions on a post you can view.

drop policy if exists "Reactions are viewable by everyone" on public.profile_post_reactions;
create policy "Reactions follow the post's visibility"
  on public.profile_post_reactions for select
  using (exists (
    select 1 from public.profile_posts p
    where p.id = post_id
      and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
  ));

drop policy if exists "Users create their own reactions" on public.profile_post_reactions;
create policy "Users create their own reactions"
  on public.profile_post_reactions for insert
  with check (
    (select auth.uid()) = profile_id
    and exists (
      select 1 from public.profile_posts p
      where p.id = post_id
        and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    )
  );
