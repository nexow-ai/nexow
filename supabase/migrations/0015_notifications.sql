-- Community notifications: a per-user inbox fed by likes, comments, and follows.
--
-- Rows are written only by triggers (security definer) so a user can never forge a
-- notification to someone else; recipients read/update/delete their own. Self-
-- actions (liking/commenting on your own post) don't notify.

create table if not exists public.profile_notifications (
  id           uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  actor_id     uuid not null references public.profiles(id) on delete cascade,
  type         text not null check (type in ('like', 'comment', 'follow')),
  post_id      uuid references public.profile_posts(id) on delete cascade,
  comment_id   uuid references public.profile_post_comments(id) on delete cascade,
  read         boolean not null default false,
  created_at   timestamptz not null default now()
);

create index if not exists profile_notifications_recipient_created_idx
  on public.profile_notifications (recipient_id, created_at desc);

-- Partial index for the unread badge count.
create index if not exists profile_notifications_unread_idx
  on public.profile_notifications (recipient_id) where read = false;

alter table public.profile_notifications enable row level security;

-- Recipient-only reads/writes. No INSERT policy: only the triggers below insert.
drop policy if exists "Users read their own notifications" on public.profile_notifications;
create policy "Users read their own notifications"
  on public.profile_notifications for select
  using ((select auth.uid()) = recipient_id);

drop policy if exists "Users update their own notifications" on public.profile_notifications;
create policy "Users update their own notifications"
  on public.profile_notifications for update
  using ((select auth.uid()) = recipient_id)
  with check ((select auth.uid()) = recipient_id);

drop policy if exists "Users delete their own notifications" on public.profile_notifications;
create policy "Users delete their own notifications"
  on public.profile_notifications for delete
  using ((select auth.uid()) = recipient_id);

grant select, update, delete on table public.profile_notifications to authenticated;

-- --- trigger sources -------------------------------------------------------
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
    values (owner, new.profile_id, 'like', new.post_id);
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_likes_notify on public.profile_post_likes;
create trigger profile_post_likes_notify
  after insert on public.profile_post_likes
  for each row execute procedure public.notify_on_like();

create or replace function public.notify_on_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare owner uuid;
begin
  select profile_id into owner from public.profile_posts where id = new.post_id;
  if owner is not null and owner <> new.profile_id then
    insert into public.profile_notifications (recipient_id, actor_id, type, post_id, comment_id)
    values (owner, new.profile_id, 'comment', new.post_id, new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_comments_notify on public.profile_post_comments;
create trigger profile_post_comments_notify
  after insert on public.profile_post_comments
  for each row execute procedure public.notify_on_comment();

create or replace function public.notify_on_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profile_notifications (recipient_id, actor_id, type)
  values (new.following_id, new.follower_id, 'follow');
  return null;
end;
$$;

drop trigger if exists profile_follows_notify on public.profile_follows;
create trigger profile_follows_notify
  after insert on public.profile_follows
  for each row execute procedure public.notify_on_follow();

-- Realtime for the inbox (idempotent add).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profile_notifications'
  ) then
    alter publication supabase_realtime add table public.profile_notifications;
  end if;
end $$;
