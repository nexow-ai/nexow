-- Contact tags: the private labels a viewer puts on their own contacts —
-- Friend, Family, Partner, Work, … — and the feed filter they unlock.
--
-- The social graph already has three rungs and they are all *derived*:
--   follower  — they follow you            (public.profile_follows)
--   following — you follow them            (public.profile_follows)
--   contact   — both, a mutual follow      (public.profile_contacts, trigger-kept)
-- A tag is the fourth rung and the first *chosen* one. "Friend" is not something
-- the graph can infer from who followed whom; it is a judgement only the owner
-- can make, so it lives in its own table, written by hand, on top of a contact.
--
-- Two rules give the feature its shape:
--
--   1. Tags are PRIVATE to the owner. Nobody is told they were filed under
--      "Work" — there is no policy that lets the tagged person read the row, and
--      no RPC returns another account's tags. This is an address-book label, not
--      a relationship announcement, and the difference is the whole reason the
--      feature is safe to use honestly.
--
--   2. Tags only exist ON CONTACTS. You cannot label someone you merely follow:
--      the insert policy requires a live profile_contacts row, and the purge
--      trigger below deletes the labels the moment the mutual follow breaks
--      (unfollow, remove contact, or block). So a tag can never outlive the
--      relationship it describes, and re-connecting starts from a clean slate.
--
-- The slug set itself is deliberately NOT a check constraint against a fixed
-- list: the client owns the registry (app/utils/community/contactTags.ts, which
-- carries each tag's icon, colour and translations) and the column only enforces
-- the shape of a slug. Adding "Neighbour" is then a client release, not a
-- migration — and an unknown slug from an older/newer client still renders, in
-- neutral styling, instead of vanishing.
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------

create table if not exists public.profile_contact_tags (
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  contact_id uuid not null references public.profiles(id) on delete cascade,
  tag        text not null,
  created_at timestamptz not null default now(),

  primary key (owner_id, contact_id, tag),
  constraint profile_contact_tags_no_self check (owner_id <> contact_id),
  -- Lowercase slug, so the DB value is the i18n key and never a display string.
  constraint profile_contact_tags_slug check (tag ~ '^[a-z][a-z0-9_]{0,23}$')
);

-- "Whose posts are tagged 'friend'?" — the feed filter's hot path.
create index if not exists profile_contact_tags_owner_tag_idx
  on public.profile_contact_tags (owner_id, tag);

alter table public.profile_contact_tags enable row level security;

-- ---------------------------------------------------------------------------
-- 2. Are these two accounts contacts?
--
-- profile_contacts stores one canonical row per pair, ordered (a < b), so the
-- lookup has to normalise the argument order. security invoker on purpose: the
-- caller is always one of the two profiles (the policies below only ever pass
-- auth.uid() as `a`), so the existing "participants read their own contacts"
-- policy is enough — no need to widen visibility with a definer function.
-- ---------------------------------------------------------------------------

create or replace function public.are_contacts(a uuid, b uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.profile_contacts c
    where c.profile_a = least(a, b)
      and c.profile_b = greatest(a, b)
  );
$$;

grant execute on function public.are_contacts(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Policies — owner-only, contacts-only
--
-- No update policy: every column is part of the primary key, so "changing" a tag
-- is a delete plus an insert, and both are already covered.
-- ---------------------------------------------------------------------------

drop policy if exists "Users read their own contact tags" on public.profile_contact_tags;
create policy "Users read their own contact tags"
  on public.profile_contact_tags for select
  using ((select auth.uid()) = owner_id);

drop policy if exists "Users tag their own contacts" on public.profile_contact_tags;
create policy "Users tag their own contacts"
  on public.profile_contact_tags for insert
  with check (
    (select auth.uid()) = owner_id
    and public.are_contacts((select auth.uid()), contact_id)
  );

drop policy if exists "Users remove their own contact tags" on public.profile_contact_tags;
create policy "Users remove their own contact tags"
  on public.profile_contact_tags for delete
  using ((select auth.uid()) = owner_id);

-- ---------------------------------------------------------------------------
-- 4. A tag never outlives its contact
--
-- profile_contacts rows are deleted by the 0025 trigger the instant either side
-- unfollows (and blocking severs both follows), so hanging the purge off that
-- delete covers every way a relationship can end — including the ones that never
-- touch this table. Both directions go: A's label for B and B's label for A.
-- security definer because the purge runs in whichever session broke the pair,
-- which is generally not the owner of the other side's labels.
-- ---------------------------------------------------------------------------

create or replace function public.purge_contact_tags()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.profile_contact_tags
  where (owner_id = old.profile_a and contact_id = old.profile_b)
     or (owner_id = old.profile_b and contact_id = old.profile_a);
  return null;
end;
$$;

drop trigger if exists profile_contacts_purge_tags on public.profile_contacts;
create trigger profile_contacts_purge_tags
  after delete on public.profile_contacts
  for each row execute procedure public.purge_contact_tags();

-- Tagging on one device should show up on the others; the owner is the only
-- subscriber a row can ever reach (RLS applies to Realtime too).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profile_contact_tags'
  ) then
    alter publication supabase_realtime add table public.profile_contact_tags;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The feed learns the fourth rung
--
-- p_contact_tag narrows the feed to the authors the viewer filed under that tag.
-- It does not need p_mode = 'contacts' to be correct — a tag can only exist on a
-- contact — but the client sends both, and the two predicates compose.
--
-- Anonymous callers get an empty result for any tag (auth.uid() is null → no
-- rows match), exactly like p_mode = 'contacts' already behaves.
--
-- Recreated from the 0104 definition (the highest-numbered one) with one new
-- trailing argument. The old 6-argument signature is dropped rather than left
-- in place: keeping it would leave two overloads and PostgREST would keep
-- resolving calls to whichever one matched the sent arguments, so the filter
-- would silently do nothing for any client that omits the new parameter.
-- ---------------------------------------------------------------------------

drop function if exists public.community_feed(text, timestamptz, integer, text, text, text);

create function public.community_feed(
  p_mode        text default 'discover',
  p_before      timestamptz default null,
  p_limit       integer default 20,
  p_kind        text default null,
  p_media_type  text default null,
  p_tag         text default null,
  p_contact_tag text default null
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
      p_mode is distinct from 'contacts'
      or exists (
        select 1 from public.profile_contacts c
        where (select auth.uid()) in (c.profile_a, c.profile_b)
          and p.profile_id in (c.profile_a, c.profile_b)
          and p.profile_id <> (select auth.uid())
      )
    )
    and (
      p_contact_tag is null
      or exists (
        select 1 from public.profile_contact_tags ct
        where ct.owner_id = (select auth.uid())
          and ct.contact_id = p.profile_id
          and ct.tag = p_contact_tag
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

grant execute on function public.community_feed(text, timestamptz, integer, text, text, text, text) to anon, authenticated;
