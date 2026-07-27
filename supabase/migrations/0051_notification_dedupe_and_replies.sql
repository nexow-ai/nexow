-- Notifications: stop like/follow toggle spam, and notify comment authors of
-- replies.
--
--  1. Dedupe: un-like → re-like (and unfollow → refollow) used to insert a
--     fresh notification every time. The like/follow triggers now skip the
--     insert when an identical UNREAD notification already exists — once the
--     recipient has read it, a genuinely new action may notify again.
--  2. 'reply' type: replying to a comment now notifies the parent comment's
--     author (who previously heard nothing unless mentioned). The post owner
--     still gets the existing 'comment' notification; when the parent author
--     IS the post owner, only 'comment' fires — never both for one row. Self-
--     replies don't notify.

alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in ('like', 'comment', 'follow', 'mention', 'reply'));

-- Like: skip when an identical unread notification is already sitting there.
create or replace function public.notify_on_like()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare owner uuid;
begin
  select profile_id into owner from public.profile_posts where id = new.post_id;
  if owner is not null and owner <> new.profile_id then
    insert into public.profile_notifications (recipient_id, actor_id, type, post_id)
    select owner, new.profile_id, 'like', new.post_id
    where not exists (
      select 1 from public.profile_notifications n
      where n.recipient_id = owner
        and n.actor_id = new.profile_id
        and n.type = 'like'
        and n.post_id = new.post_id
        and n.read = false
    );
  end if;
  return null;
end;
$$;

-- Follow: same unread-dedupe against unfollow/refollow cycling.
create or replace function public.notify_on_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profile_notifications (recipient_id, actor_id, type)
  select new.following_id, new.follower_id, 'follow'
  where not exists (
    select 1 from public.profile_notifications n
    where n.recipient_id = new.following_id
      and n.actor_id = new.follower_id
      and n.type = 'follow'
      and n.read = false
  );
  return null;
end;
$$;

-- Comment: unchanged 'comment' to the post owner, plus 'reply' to the parent
-- comment's author when that's a third person.
create or replace function public.notify_on_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  parent_author uuid;
begin
  select profile_id into owner from public.profile_posts where id = new.post_id;
  if owner is not null and owner <> new.profile_id then
    insert into public.profile_notifications (recipient_id, actor_id, type, post_id, comment_id)
    values (owner, new.profile_id, 'comment', new.post_id, new.id);
  end if;

  if new.parent_id is not null then
    select profile_id into parent_author
    from public.profile_post_comments where id = new.parent_id;
    if parent_author is not null
       and parent_author <> new.profile_id
       and (owner is null or parent_author <> owner) then
      insert into public.profile_notifications (recipient_id, actor_id, type, post_id, comment_id)
      values (parent_author, new.profile_id, 'reply', new.post_id, new.id);
    end if;
  end if;

  return null;
end;
$$;
