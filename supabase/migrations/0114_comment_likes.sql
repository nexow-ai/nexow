-- Likes on comments: profile_post_likes (0013) one level down.
--
-- One row per (comment, liker), a denormalized like_count on the comment kept by
-- trigger, reads gated by the parent POST's visibility (0078/0079 — a comment is
-- only as visible as the post it hangs under, and so are its likes), the shared
-- per-hour rate guard (0043), and a notification to the comment's author carrying
-- the unread dedupe 0051 introduced against un-like/re-like spam.

create table if not exists public.profile_post_comment_likes (
  comment_id uuid not null references public.profile_post_comments(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),

  primary key (comment_id, profile_id)
);

-- Serves both the "which of these did I like" lookup the thread issues once per
-- loaded window and the rate guard's owner + last-hour count.
create index if not exists profile_post_comment_likes_profile_idx
  on public.profile_post_comment_likes (profile_id, created_at desc);

-- Denormalized, like profile_posts.like_count. Maintained by trigger so the count
-- rides the thread's EXISTING Realtime subscription on profile_post_comments —
-- no per-comment count query, no second channel.
alter table public.profile_post_comments
  add column if not exists like_count integer not null default 0;

alter table public.profile_post_comment_likes enable row level security;

drop policy if exists "Comment likes follow the post's visibility" on public.profile_post_comment_likes;
create policy "Comment likes follow the post's visibility"
  on public.profile_post_comment_likes for select
  using (exists (
    select 1
      from public.profile_post_comments c
      join public.profile_posts p on p.id = c.post_id
     where c.id = comment_id
       and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
  ));

drop policy if exists "Users create their own comment likes" on public.profile_post_comment_likes;
create policy "Users create their own comment likes"
  on public.profile_post_comment_likes for insert
  with check (
    (select auth.uid()) = profile_id
    and exists (
      select 1
        from public.profile_post_comments c
        join public.profile_posts p on p.id = c.post_id
       where c.id = comment_id
         and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    )
  );

drop policy if exists "Users delete their own comment likes" on public.profile_post_comment_likes;
create policy "Users delete their own comment likes"
  on public.profile_post_comment_likes for delete
  using ((select auth.uid()) = profile_id);

grant select on table public.profile_post_comment_likes to anon, service_role;
grant select, insert, delete on table public.profile_post_comment_likes to authenticated;

-- security definer: a liker is not the comment's author, so the counter bump must
-- bypass the owner-only UPDATE policy on profile_post_comments — which 0047 also
-- expires one hour after the comment was written. Neither bound applies to a count.
create or replace function public.bump_comment_like_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profile_post_comments
       set like_count = like_count + 1
     where id = new.comment_id;
  elsif tg_op = 'DELETE' then
    update public.profile_post_comments
       set like_count = greatest(like_count - 1, 0)
     where id = old.comment_id;
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_comment_likes_count on public.profile_post_comment_likes;
create trigger profile_post_comment_likes_count
  after insert or delete on public.profile_post_comment_likes
  for each row execute procedure public.bump_comment_like_count();

-- Same per-hour budget as post likes (0043).
drop trigger if exists profile_post_comment_likes_rate_guard on public.profile_post_comment_likes;
create trigger profile_post_comment_likes_rate_guard
  before insert on public.profile_post_comment_likes
  for each row execute procedure private.community_rate_guard('profile_id', '60', '1000');

-- --- notification ----------------------------------------------------------
alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in (
      'like', 'comment', 'follow', 'mention', 'reply', 'install',
      'connection_request', 'connection_accepted', 'comment_like'
    ));

-- Carries the POST id alongside the comment id so the inbox's existing
-- post-scoped click-through opens the thread the comment lives in. Self-likes
-- notify nobody (0015), and an identical UNREAD row suppresses the insert so
-- un-like/re-like cycling can't spam the recipient (0051).
create or replace function public.notify_on_comment_like()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_post  uuid;
begin
  select profile_id, post_id into v_owner, v_post
    from public.profile_post_comments
   where id = new.comment_id;
  if v_owner is not null and v_owner <> new.profile_id then
    insert into public.profile_notifications (recipient_id, actor_id, type, post_id, comment_id)
    select v_owner, new.profile_id, 'comment_like', v_post, new.comment_id
    where not exists (
      select 1 from public.profile_notifications n
      where n.recipient_id = v_owner
        and n.actor_id = new.profile_id
        and n.type = 'comment_like'
        and n.comment_id = new.comment_id
        and n.read = false
    );
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_comment_likes_notify on public.profile_post_comment_likes;
create trigger profile_post_comment_likes_notify
  after insert on public.profile_post_comment_likes
  for each row execute procedure public.notify_on_comment_like();
