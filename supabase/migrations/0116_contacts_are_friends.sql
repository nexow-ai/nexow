-- A contact is a friend: rename the mutual-follow relation, everywhere.
--
-- Nothing about the RELATION changes. It is still the pair 0025's trigger writes
-- the moment A follows B *and* B follows A, and removes the moment either side
-- stops (or blocks). Only the word changes, because the old one was wrong in the
-- one way that matters: a "contact" is an address-book entry — something you can
-- hold about a person who has never heard of you — while this row cannot exist
-- unless both people opted in. Every rule built on it already reads that way
-- (you may DM a friend both ways; a 'contacts' post is for the people who
-- reciprocated), so the schema now says what it means.
--
-- What moves:
--   profile_contacts             -> profile_friends
--   profile_contact_tags         -> profile_friend_tags   (.contact_id -> .friend_id)
--   are_contacts()               -> are_friends()
--   sync_contact_on_follow()     -> sync_friend_on_follow()
--   purge_contact_tags()         -> purge_friend_tags()
--   community_feed(p_contact_tag …) -> community_feed(p_friend_tag …)
--   stored value 'contacts'      -> 'friends'   (profile_posts.visibility,
--                                   profiles.default_post_visibility, p_mode)
--   search_profiles' relation    'contact' -> 'friend'
--   create_dm_group's error      'not_a_contact' -> 'not_a_friend'
--
-- What deliberately does NOT move: profile_connection_requests.contact_email is
-- an address someone can be reached at — the ordinary sense of the word, nothing
-- to do with the graph.
--
-- Why the function bodies are re-emitted below. Postgres stores plpgsql/sql
-- bodies as TEXT and resolves the names at execution, so renaming a table leaves
-- every function that reads it pointing at a name that no longer exists. Each
-- one is therefore re-created here at its latest definition, with the new names
-- substituted and nothing else touched.
--
-- BREAKING for older clients: a build still calling are_contacts(), still
-- passing p_contact_tag, or still sending visibility 'contacts' fails once this
-- runs. Ship the matching app build with it.
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- 1. The tables
--
-- Renames carry the data, the grants, the realtime publication membership and
-- the foreign keys with them (all keyed by OID). Constraints, indexes, policies
-- and triggers carry their OLD NAMES, so those are renamed one by one — a
-- constraint called profile_contacts_order on a table called profile_friends is
-- exactly the kind of leftover that makes the next reader doubt the rename.
-- ---------------------------------------------------------------------------

alter table if exists public.profile_contacts rename to profile_friends;
alter index if exists public.profile_contacts_b_idx rename to profile_friends_b_idx;

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'profile_contacts_order'
      and conrelid = 'public.profile_friends'::regclass
  ) then
    alter table public.profile_friends
      rename constraint profile_contacts_order to profile_friends_order;
  end if;
end;
$$;

alter table if exists public.profile_contact_tags rename to profile_friend_tags;
alter index if exists public.profile_contact_tags_owner_tag_idx
  rename to profile_friend_tags_owner_tag_idx;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'profile_friend_tags'
      and column_name = 'contact_id'
  ) then
    alter table public.profile_friend_tags rename column contact_id to friend_id;
  end if;

  if exists (
    select 1 from pg_constraint
    where conname = 'profile_contact_tags_no_self'
      and conrelid = 'public.profile_friend_tags'::regclass
  ) then
    alter table public.profile_friend_tags
      rename constraint profile_contact_tags_no_self to profile_friend_tags_no_self;
  end if;

  if exists (
    select 1 from pg_constraint
    where conname = 'profile_contact_tags_slug'
      and conrelid = 'public.profile_friend_tags'::regclass
  ) then
    alter table public.profile_friend_tags
      rename constraint profile_contact_tags_slug to profile_friend_tags_slug;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Policies
--
-- Dropped rather than renamed: the tag policies CALL are_contacts(), which is
-- about to be dropped, and a policy is what would block that drop. Same rules,
-- new names.
-- ---------------------------------------------------------------------------

drop policy if exists "Users read their own contacts" on public.profile_friends;
drop policy if exists "Users read their own contact tags" on public.profile_friend_tags;
drop policy if exists "Users tag their own contacts" on public.profile_friend_tags;
drop policy if exists "Users remove their own contact tags" on public.profile_friend_tags;
-- …and the new names too, so re-running this file is a no-op rather than an error.
drop policy if exists "Users read their own friends" on public.profile_friends;
drop policy if exists "Users read their own friend tags" on public.profile_friend_tags;
drop policy if exists "Users tag their own friends" on public.profile_friend_tags;
drop policy if exists "Users remove their own friend tags" on public.profile_friend_tags;

-- Participants read their own friends. Still no write policies: the trigger
-- (security definer) is the only writer, so a client can never forge one.
create policy "Users read their own friends"
  on public.profile_friends for select
  using ((select auth.uid()) in (profile_a, profile_b));

-- ---------------------------------------------------------------------------
-- 3. Functions that own the relation
-- ---------------------------------------------------------------------------

-- Are these two accounts friends? profile_friends stores one canonical row per
-- pair, ordered (a < b), so the lookup normalises the arguments the same way.
drop function if exists public.are_contacts(uuid, uuid);

create or replace function public.are_friends(a uuid, b uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.profile_friends f
    where f.profile_a = least(a, b)
      and f.profile_b = greatest(a, b)
  );
$$;

grant execute on function public.are_friends(uuid, uuid) to authenticated;

-- The tag policies, now that are_friends() exists to be called.
create policy "Users read their own friend tags"
  on public.profile_friend_tags for select
  using ((select auth.uid()) = owner_id);

create policy "Users tag their own friends"
  on public.profile_friend_tags for insert
  with check (
    (select auth.uid()) = owner_id
    and public.are_friends((select auth.uid()), friend_id)
  );

create policy "Users remove their own friend tags"
  on public.profile_friend_tags for delete
  using ((select auth.uid()) = owner_id);

-- Maintain profile_friends from profile_follows: an INSERT completes a mutual
-- pair only if the reverse follow already exists; either side going away breaks
-- mutuality and drops the pair.
create or replace function public.sync_friend_on_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if exists (
      select 1 from public.profile_follows f
      where f.follower_id = new.following_id and f.following_id = new.follower_id
    ) then
      insert into public.profile_friends (profile_a, profile_b)
      values (least(new.follower_id, new.following_id), greatest(new.follower_id, new.following_id))
      on conflict do nothing;
    end if;
  elsif tg_op = 'DELETE' then
    delete from public.profile_friends
    where profile_a = least(old.follower_id, old.following_id)
      and profile_b = greatest(old.follower_id, old.following_id);
  end if;
  return null;
end;
$$;

drop trigger if exists profile_follows_sync_contact on public.profile_follows;
drop trigger if exists profile_follows_sync_friend on public.profile_follows;
create trigger profile_follows_sync_friend
  after insert or delete on public.profile_follows
  for each row execute procedure public.sync_friend_on_follow();

drop function if exists public.sync_contact_on_follow();

-- A tag never outlives the friendship it labels. Hung off the pair's delete, so
-- it covers every way a relationship can end — unfollow, block, account
-- deletion — including the ones that never touch this table.
create or replace function public.purge_friend_tags()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.profile_friend_tags
  where (owner_id = old.profile_a and friend_id = old.profile_b)
     or (owner_id = old.profile_b and friend_id = old.profile_a);
  return null;
end;
$$;

drop trigger if exists profile_contacts_purge_tags on public.profile_friends;
drop trigger if exists profile_friends_purge_tags on public.profile_friends;
create trigger profile_friends_purge_tags
  after delete on public.profile_friends
  for each row execute procedure public.purge_friend_tags();

drop function if exists public.purge_contact_tags();

-- ---------------------------------------------------------------------------
-- 4. The stored visibility value
--
-- 'contacts' is a value in two columns, not just a name, so the rows move with
-- the vocabulary. Order matters: widen by dropping the check, rewrite the rows,
-- then re-add it in its new shape — the reverse would reject its own data.
-- ---------------------------------------------------------------------------

alter table public.profile_posts
  drop constraint if exists profile_posts_visibility_check;

alter table public.profiles
  drop constraint if exists profiles_default_post_visibility_check;

update public.profile_posts set visibility = 'friends' where visibility = 'contacts';
update public.profiles set default_post_visibility = 'friends' where default_post_visibility = 'contacts';

alter table public.profile_posts
  add constraint profile_posts_visibility_check
    check (visibility in ('public', 'followers', 'friends', 'private'));

alter table public.profiles
  add constraint profiles_default_post_visibility_check
    check (default_post_visibility in ('public', 'followers', 'friends', 'private'));

-- ---------------------------------------------------------------------------
-- 5. Functions that merely READ the relation
--
-- Re-emitted at their latest definitions (0046, 0050, 0078, 0091, 0105) with the
-- new names substituted. Nothing else about them changes.
-- ---------------------------------------------------------------------------

-- The single post-visibility predicate (0078).
create or replace function public.can_view_post(
  p_viewer     uuid,
  p_owner      uuid,
  p_visibility text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_visibility = 'public' then true
    when p_viewer is null then false
    when p_viewer = p_owner then true
    when p_visibility = 'followers' then exists (
      select 1 from public.profile_follows f
      where f.follower_id = p_viewer and f.following_id = p_owner
    )
    when p_visibility = 'friends' then exists (
      select 1 from public.profile_friends fr
      where fr.profile_a = least(p_viewer, p_owner)
        and fr.profile_b = greatest(p_viewer, p_owner)
    )
    else false
  end;
$$;

grant execute on function public.can_view_post(uuid, uuid, text) to anon, authenticated;

-- Group DMs are friends-only (0046).
create or replace function public.create_dm_group(p_title text, p_members uuid[])
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator uuid := auth.uid();
  v_group   uuid;
  v_member  uuid;
  v_members uuid[];
begin
  if v_creator is null then
    raise exception 'not_signed_in';
  end if;

  select array_agg(distinct m) into v_members
  from unnest(coalesce(p_members, '{}')) as m
  where m is not null and m <> v_creator;

  if v_members is null or array_length(v_members, 1) < 1 then
    raise exception 'members_required';
  end if;
  if array_length(v_members, 1) > 11 then
    raise exception 'too_many_members';
  end if;

  foreach v_member in array v_members loop
    if not exists (
      select 1 from public.profile_friends fr
      where v_creator in (fr.profile_a, fr.profile_b)
        and v_member in (fr.profile_a, fr.profile_b)
    ) then
      raise exception 'not_a_friend';
    end if;
  end loop;

  insert into public.dm_groups (creator_id, title)
  values (v_creator, btrim(p_title))
  returning id into v_group;

  insert into public.dm_group_members (group_id, profile_id, added_by, last_read_at)
  values (v_group, v_creator, v_creator, now());

  foreach v_member in array v_members loop
    insert into public.dm_group_members (group_id, profile_id, added_by)
    values (v_group, v_member, v_creator);
  end loop;

  return v_group;
end;
$$;

-- People search, whose `relation` column ranks a friend above a follower (0050).
create or replace function public.search_profiles(
  p_query text,
  p_limit integer default 20
)
returns table (
  id           uuid,
  username     text,
  display_name text,
  avatar_url   text,
  following    boolean,
  relation     text
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with params as (
    select
      btrim(regexp_replace(coalesce(p_query, ''), '[,()%_*\\]', ' ', 'g')) as q,
      auth.uid() as viewer_id,
      least(greatest(coalesce(p_limit, 20), 1), 50) as lim
  ),
  match as (
    select p.q, p.viewer_id, p.lim
    from params p
    where char_length(p.q) >= 2
  ),
  candidates as (
    select
      pr.id,
      pr.username,
      pr.display_name,
      pr.avatar_url,
      m.q,
      m.viewer_id,
      m.lim,
      greatest(
        similarity(coalesce(pr.username, ''), m.q),
        similarity(coalesce(pr.display_name, ''), m.q)
      ) as sim
    from public.profiles pr
    cross join match m
    where pr.username is not null
      and (
        pr.username ilike '%' || m.q || '%'
        or pr.display_name ilike '%' || m.q || '%'
      )
      and (
        pr.id = m.viewer_id
        or not exists (
          select 1 from public.profile_blocks b
          where (b.blocker_id = m.viewer_id and b.blocked_id = pr.id)
             or (b.blocker_id = pr.id and b.blocked_id = m.viewer_id)
        )
      )
    order by sim desc
    limit 80
  ),
  ranked as (
    select
      c.id,
      c.username,
      c.display_name,
      c.avatar_url,
      c.q,
      c.viewer_id,
      c.lim,
      c.sim,
      exists (
        select 1
        from public.profile_follows f
        where f.follower_id = c.viewer_id
          and f.following_id = c.id
      ) as is_following,
      case
        when c.viewer_id is null then null::text
        when c.id = c.viewer_id then 'self'
        when exists (
          select 1
          from public.profile_friends fr
          where c.viewer_id in (fr.profile_a, fr.profile_b)
            and c.id in (fr.profile_a, fr.profile_b)
            and c.id <> c.viewer_id
        ) then 'friend'
        when exists (
          select 1
          from public.profile_follows f
          where f.following_id = c.viewer_id
            and f.follower_id = c.id
        ) then 'follower'
        when exists (
          select 1
          from public.profile_follows f
          where f.follower_id = c.viewer_id
            and f.following_id = c.id
        ) then 'following'
        else null::text
      end as rel,
      case
        when lower(c.username) = lower(c.q)
          or lower(coalesce(c.display_name, '')) = lower(c.q) then 0
        when lower(c.username) like lower(c.q) || '%'
          or lower(coalesce(c.display_name, '')) like lower(c.q) || '%' then 1
        else 2
      end as match_score
    from candidates c
  )
  select
    r.id,
    r.username,
    r.display_name,
    r.avatar_url,
    coalesce(r.is_following, false) as following,
    r.rel as relation
  from ranked r
  order by
    case r.rel
      when 'self' then 0
      when 'friend' then 1
      when 'follower' then 2
      when 'following' then 3
      else 4
    end,
    r.match_score,
    r.sim desc,
    coalesce(r.display_name, r.username)
  limit (select lim from match);
$$;

-- A connection request is the one-step way to become friends, so it refuses
-- early when the two already are (0091).
create or replace function public.send_connection_request(
  p_recipient uuid,
  p_note      text default null,
  p_email     text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_requester uuid := (select auth.uid());
  v_note      text := nullif(btrim(coalesce(p_note, '')), '');
  v_email     text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_id        uuid;
begin
  if v_requester is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if p_recipient is null or p_recipient = v_requester then
    raise exception 'invalidRecipient' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = p_recipient) then
    raise exception 'invalidRecipient' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'noteTooLong' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalidEmail' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.profile_blocks b
    where (b.blocker_id = v_requester and b.blocked_id = p_recipient)
       or (b.blocker_id = p_recipient and b.blocked_id = v_requester)
  ) then
    raise exception 'blocked' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.profile_friends fr
    where fr.profile_a = least(v_requester, p_recipient)
      and fr.profile_b = greatest(v_requester, p_recipient)
  ) then
    raise exception 'alreadyConnected' using errcode = '23505';
  end if;

  if exists (
    select 1 from public.profile_connection_requests r
    where r.requester_id = p_recipient
      and r.recipient_id = v_requester
      and r.status = 'pending'
  ) then
    raise exception 'incomingPending' using errcode = '23505';
  end if;

  if exists (
    select 1 from public.profile_connection_requests r
    where r.requester_id = v_requester
      and r.recipient_id = p_recipient
      and r.status = 'pending'
  ) then
    raise exception 'alreadyPending' using errcode = '23505';
  end if;

  if exists (
    select 1 from public.profile_connection_requests r
    where r.requester_id = v_requester
      and r.recipient_id = p_recipient
      and r.status = 'declined'
      and r.responded_at > now() - interval '7 days'
  ) then
    raise exception 'declinedRecently' using errcode = '42501';
  end if;

  insert into public.profile_connection_requests (requester_id, recipient_id, note, contact_email)
  values (v_requester, p_recipient, v_note, v_email)
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The feed
--
-- Dropped and recreated rather than replaced: an argument RENAME (p_contact_tag
-- -> p_friend_tag) changes the signature clients call by name, and `create or
-- replace` cannot change parameter names.
-- ---------------------------------------------------------------------------

drop function if exists public.community_feed(text, timestamptz, integer, text, text, text, text);

create function public.community_feed(
  p_mode       text default 'discover',
  p_before     timestamptz default null,
  p_limit      integer default 20,
  p_kind       text default null,
  p_media_type text default null,
  p_tag        text default null,
  p_friend_tag text default null
)
returns table (
  id                   uuid,
  profile_id           uuid,
  body                 text,
  kind                 text,
  artifact             jsonb,
  visibility           text,
  created_at           timestamptz,
  updated_at           timestamptz,
  like_count           integer,
  comment_count        integer,
  install_count        integer,
  author_username      text,
  author_display_name  text,
  author_avatar_url    text,
  author_country_code  text,
  author_accent_color  text,
  author_profile_theme jsonb,
  liked_by_viewer      boolean,
  following_author     boolean,
  media                jsonb
)
language sql
stable
as $$
  select
    p.id,
    p.profile_id,
    p.body,
    p.kind,
    case
      when p.kind = 'widget' then public.sanitize_widget_artifact(p.artifact)
      else p.artifact
    end as artifact,
    p.visibility,
    p.created_at,
    p.updated_at,
    p.like_count,
    p.comment_count,
    p.install_count,
    pr.username,
    pr.display_name,
    pr.avatar_url,
    case when pr.show_country_on_posts then pr.country_code else null end,
    case when pr.show_accent_on_posts then pr.accent_color else null end,
    pr.profile_theme,
    exists (
      select 1 from public.profile_post_likes l
      where l.post_id = p.id and l.profile_id = (select auth.uid())
    ) as liked_by_viewer,
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = (select auth.uid()) and f.following_id = p.profile_id
    ) as following_author,
    coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.position)
        from public.profile_post_media m
        where m.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    -- Listing-backing posts that exist only to carry likes/comments/reactions stay
    -- out of the shelf. They remain readable, likeable and commentable in place.
    and p.feed_listed
    and (p_before is null or p.created_at < p_before)
    and (p_kind is null or p.kind = p_kind)
    and (
      p_media_type is null
      or exists (
        select 1 from public.profile_post_media m
        where m.post_id = p.id and m.media_type = p_media_type
      )
    )
    and (
      public.hashtag_pattern(p_tag) is null
      or p.body ~* public.hashtag_pattern(p_tag)
    )
    and (
      p_mode is distinct from 'following'
      or exists (
        select 1 from public.profile_follows f2
        where f2.follower_id = (select auth.uid()) and f2.following_id = p.profile_id
      )
    )
    and (
      p_mode is distinct from 'friends'
      or exists (
        select 1 from public.profile_friends fr
        where (select auth.uid()) in (fr.profile_a, fr.profile_b)
          and p.profile_id in (fr.profile_a, fr.profile_b)
          and p.profile_id <> (select auth.uid())
      )
    )
    and (
      p_friend_tag is null
      or exists (
        select 1 from public.profile_friend_tags ft
        where ft.owner_id = (select auth.uid())
          and ft.friend_id = p.profile_id
          and ft.tag = p_friend_tag
      )
    )
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = (select auth.uid()) and b.blocked_id = p.profile_id)
         or (b.blocker_id = p.profile_id and b.blocked_id = (select auth.uid()))
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.community_feed(text, timestamptz, integer, text, text, text, text)
  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Grants
--
-- Table grants survive the rename (they hang off the OID); these restate them so
-- a reader of this file alone can see who may read what. anon keeps SELECT on
-- the pair table for the same reason 0073 gave it: community_feed is security
-- invoker and Postgres checks table privileges before it ever learns the friends
-- branch short-circuits for a signed-out caller.
-- ---------------------------------------------------------------------------

grant select on table public.profile_friends to authenticated;
grant select on table public.profile_friends to anon;
grant select, insert, delete on table public.profile_friend_tags to authenticated;
