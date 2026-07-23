-- Mentions: close two gaps.
--
--  1. Reply/mention double-notify: since 'reply' notifications (20260723090000),
--     replying to X's comment while @mentioning X produced BOTH a 'reply' and a
--     'mention'. Same rule 0044 applied to the post owner: the structural
--     notification wins — mentions now also skip the parent comment's author.
--  2. Edits never mentioned: the mention triggers were AFTER INSERT only, so
--     @mentioning someone while editing a post/comment (1h window) notified
--     nobody. New AFTER UPDATE OF body triggers notify — but only usernames
--     that were NOT already mentioned in the previous body, so unrelated edits
--     never re-notify.

-- New signature (adds p_prior_body) → drop the old overload so the 4-arg calls
-- from the insert triggers resolve to this one via the default.
drop function if exists private.notify_mentions(uuid, uuid, uuid, text);

create function private.notify_mentions(
  p_actor      uuid,
  p_post       uuid,
  p_comment    uuid,
  p_body       text,
  p_prior_body text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  post_owner uuid;
  parent_author uuid;
begin
  if p_body is null or position('@' in p_body) = 0 then
    return;
  end if;
  select profile_id into post_owner from public.profile_posts where id = p_post;

  -- The parent comment's author now gets a 'reply' notification for this same
  -- row — don't stack a 'mention' on top.
  if p_comment is not null then
    select parent_comment.profile_id into parent_author
    from public.profile_post_comments c
    join public.profile_post_comments parent_comment on parent_comment.id = c.parent_id
    where c.id = p_comment;
  end if;

  insert into public.profile_notifications (recipient_id, actor_id, type, post_id, comment_id)
  select distinct pr.id, p_actor, 'mention', p_post, p_comment
  from (
    select distinct lower(m.match[1]) as uname
    from regexp_matches(p_body, '@([[:alnum:]_][[:alnum:]_.\-]*)', 'g') as m(match)
    limit 10
  ) u
  join public.profiles pr on lower(pr.username) = u.uname
  where pr.id <> p_actor
    and not (p_comment is not null and pr.id = post_owner)
    and (parent_author is null or pr.id <> parent_author)
    and (
      p_prior_body is null
      or not exists (
        select 1
        from regexp_matches(p_prior_body, '@([[:alnum:]_][[:alnum:]_.\-]*)', 'g') as o(match)
        where lower(o.match[1]) = u.uname
      )
    )
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = pr.id and b.blocked_id = p_actor)
         or (b.blocker_id = p_actor and b.blocked_id = pr.id)
    );
end;
$$;

-- Edit triggers: fire only when the body actually changed; prior body passed so
-- only newly-added mentions notify.
create or replace function private.notify_mentions_on_post_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.body is distinct from old.body then
    perform private.notify_mentions(new.profile_id, new.id, null, new.body, old.body);
  end if;
  return null;
end;
$$;

drop trigger if exists profile_posts_notify_mentions_update on public.profile_posts;
create trigger profile_posts_notify_mentions_update
  after update of body on public.profile_posts
  for each row execute procedure private.notify_mentions_on_post_update();

create or replace function private.notify_mentions_on_comment_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.body is distinct from old.body then
    perform private.notify_mentions(new.profile_id, new.post_id, new.id, new.body, old.body);
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_comments_notify_mentions_update on public.profile_post_comments;
create trigger profile_post_comments_notify_mentions_update
  after update of body on public.profile_post_comments
  for each row execute procedure private.notify_mentions_on_comment_update();
