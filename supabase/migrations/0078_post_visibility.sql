-- Per-post privacy: every post carries a visibility tier, enforced by RLS so a
-- restricted post is invisible everywhere (Discover, profile pages, permalinks,
-- search) — not just hidden in the UI.
--
--   public    everyone, signed out included (previous behaviour, the default)
--   followers anyone who follows the author
--   contacts  mutual follows only (profile_contacts, maintained by 0025's trigger)
--   private   the author alone
--
-- profiles.default_post_visibility is the account-level default the composer
-- pre-selects; each post can still be published with — or later changed to —
-- any tier (owner UPDATE policy already covers the visibility column).
--
-- Media/likes/comments hang off the post, so their read policies (and the
-- like/comment insert policies) now require the post to be visible to the
-- caller. The feed RPCs are security invoker, so posts RLS applies inside them
-- automatically; they also return the visibility so owner surfaces can show
-- and edit it. Media *files* in the profile-posts storage bucket stay
-- world-readable by URL (documented limitation, as before).

alter table public.profile_posts
  add column if not exists visibility text not null default 'public';

alter table public.profile_posts
  drop constraint if exists profile_posts_visibility_check;

alter table public.profile_posts
  add constraint profile_posts_visibility_check
    check (visibility in ('public', 'followers', 'contacts', 'private'));

create index if not exists profile_posts_visibility_idx
  on public.profile_posts (visibility)
  where visibility <> 'public';

alter table public.profiles
  add column if not exists default_post_visibility text not null default 'public';

alter table public.profiles
  drop constraint if exists profiles_default_post_visibility_check;

alter table public.profiles
  add constraint profiles_default_post_visibility_check
    check (default_post_visibility in ('public', 'followers', 'contacts', 'private'));

-- ---------------------------------------------------------------------------
-- The single visibility predicate. SECURITY DEFINER so policies can consult the
-- graph tables regardless of their own RLS; STABLE so the planner caches it per
-- row set. Blocking needs no special case: severing a follow (0025's trigger)
-- already removes the follower/contact edges this reads.
-- ---------------------------------------------------------------------------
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
    when p_visibility = 'contacts' then exists (
      select 1 from public.profile_contacts c
      where c.profile_a = least(p_viewer, p_owner)
        and c.profile_b = greatest(p_viewer, p_owner)
    )
    else false
  end;
$$;

grant execute on function public.can_view_post(uuid, uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Read policies: posts by tier; media/likes/comments only through a visible post.
-- ---------------------------------------------------------------------------
drop policy if exists "Profile posts are viewable by everyone" on public.profile_posts;
create policy "Profile posts are viewable per their visibility"
  on public.profile_posts for select
  using (public.can_view_post((select auth.uid()), profile_id, visibility));

drop policy if exists "Profile post media is viewable by everyone" on public.profile_post_media;
create policy "Profile post media follows the post's visibility"
  on public.profile_post_media for select
  using (exists (
    select 1 from public.profile_posts p
    where p.id = post_id
      and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
  ));

drop policy if exists "Likes are viewable by everyone" on public.profile_post_likes;
create policy "Likes follow the post's visibility"
  on public.profile_post_likes for select
  using (exists (
    select 1 from public.profile_posts p
    where p.id = post_id
      and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
  ));

drop policy if exists "Comments are viewable by everyone" on public.profile_post_comments;
create policy "Comments follow the post's visibility"
  on public.profile_post_comments for select
  using (exists (
    select 1 from public.profile_posts p
    where p.id = post_id
      and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
  ));

-- You can only like/comment what you can see.
drop policy if exists "Users create their own likes" on public.profile_post_likes;
create policy "Users create their own likes"
  on public.profile_post_likes for insert
  with check (
    (select auth.uid()) = profile_id
    and exists (
      select 1 from public.profile_posts p
      where p.id = post_id
        and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    )
  );

drop policy if exists "Users create their own comments" on public.profile_post_comments;
create policy "Users create their own comments"
  on public.profile_post_comments for insert
  with check (
    (select auth.uid()) = profile_id
    and exists (
      select 1 from public.profile_posts p
      where p.id = post_id
        and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    )
  );

-- ---------------------------------------------------------------------------
-- community_feed: 0040 body + visibility column. Security invoker, so the posts
-- policy already filters rows; the explicit predicate keeps the intent visible
-- and the plan tight. Signature changes → drop + recreate.
-- ---------------------------------------------------------------------------
drop function if exists public.community_feed(text, timestamptz, integer, text, text);

create function public.community_feed(
  p_mode       text default 'discover',
  p_before     timestamptz default null,
  p_limit      integer default 20,
  p_kind       text default null,
  p_media_type text default null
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
      p_mode is distinct from 'following'
      or exists (
        select 1 from public.profile_follows f2
        where f2.follower_id = (select auth.uid()) and f2.following_id = p.profile_id
      )
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.community_feed(text, timestamptz, integer, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- profile_activity: 0077 body + post_visibility column and the visibility
-- filter (comment/like activity referencing a post the caller can't see must
-- vanish too). Same drop + recreate.
-- ---------------------------------------------------------------------------
drop function if exists public.profile_activity(uuid, timestamptz, integer, text);

create function public.profile_activity(
  p_profile_id uuid,
  p_before     timestamptz default null,
  p_limit      integer default 24,
  p_type       text default null
)
returns table (
  activity_type        text,
  activity_at          timestamptz,
  activity_id          text,
  comment_body         text,
  post_id              uuid,
  post_body            text,
  post_kind            text,
  post_artifact        jsonb,
  post_visibility      text,
  post_created_at      timestamptz,
  like_count           integer,
  comment_count        integer,
  is_own_post          boolean,
  author_id            uuid,
  author_username      text,
  author_display_name  text,
  author_avatar_url    text,
  author_country_code  text,
  author_accent_color  text,
  author_profile_theme jsonb,
  media                jsonb
)
language sql
stable
as $$
  with activity as (
    select
      'post'::text            as activity_type,
      p.created_at            as activity_at,
      'post:' || p.id::text   as activity_id,
      null::text              as comment_body,
      p.id                    as post_id
    from public.profile_posts p
    where p.profile_id = p_profile_id
      and (p_type is null or p_type = 'post')

    union all
    select
      'comment'::text,
      c.created_at,
      'comment:' || c.id::text,
      c.body,
      c.post_id
    from public.profile_post_comments c
    where c.profile_id = p_profile_id
      and (p_type is null or p_type = 'comment')

    union all
    select
      'like'::text,
      l.created_at,
      'like:' || l.post_id::text,
      null::text,
      l.post_id
    from public.profile_post_likes l
    where l.profile_id = p_profile_id
      and (p_type is null or p_type = 'like')
  )
  select
    a.activity_type,
    a.activity_at,
    a.activity_id,
    a.comment_body,
    p.id,
    p.body,
    p.kind,
    p.artifact,
    p.visibility,
    p.created_at,
    p.like_count,
    p.comment_count,
    (p.profile_id = p_profile_id) as is_own_post,
    pr.id,
    pr.username,
    pr.display_name,
    pr.avatar_url,
    case when pr.show_country_on_posts then pr.country_code else null end,
    case when pr.show_accent_on_posts then pr.accent_color else null end,
    pr.profile_theme,
    coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.position)
        from public.profile_post_media m
        where m.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from activity a
  join public.profile_posts p on p.id = a.post_id
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    and (p_before is null or a.activity_at < p_before)
  order by a.activity_at desc
  limit least(coalesce(p_limit, 24), 60);
$$;

grant execute on function public.profile_activity(uuid, timestamptz, integer, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- search_posts: 0045 body + visibility column and filter (results are
-- community_feed-shaped). Same drop + recreate.
-- ---------------------------------------------------------------------------
drop function if exists public.search_posts(text, integer);

create function public.search_posts(
  p_query text,
  p_limit integer default 20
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
  )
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
      where l.post_id = p.id and l.profile_id = m.viewer_id
    ) as liked_by_viewer,
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = m.viewer_id and f.following_id = p.profile_id
    ) as following_author,
    coalesce(
      (
        select jsonb_agg(to_jsonb(pm) order by pm.position)
        from public.profile_post_media pm
        where pm.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from match m
  join public.profile_posts p on p.body ilike '%' || m.q || '%'
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post(m.viewer_id, p.profile_id, p.visibility)
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = m.viewer_id and b.blocked_id = p.profile_id)
         or (b.blocker_id = p.profile_id and b.blocked_id = m.viewer_id)
    )
  order by similarity(coalesce(p.body, ''), m.q) desc, p.created_at desc
  limit (select lim from match);
$$;

grant execute on function public.search_posts(text, integer) to anon, authenticated;
