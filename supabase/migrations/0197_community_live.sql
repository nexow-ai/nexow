-- Community live: counters every post carries, and one broadcast topic that tells
-- everyone watching what just happened to a public post.
--
-- Until now remote viewers learned about a like or a reaction only as a changed
-- number, and only for the posts their postgres_changes filter happened to cover
-- (`post_id=in.(…)`, which breaks past 100 ids). Reaction totals were computed
-- client-side by downloading every reaction row, which silently capped at 1000.
--
--   1. COUNTERS ON THE POST. `reaction_counts` / `reaction_total` are maintained by a
--      trigger like `like_count` (0013), and `counts_rev` increases every time any
--      counter moves, so a client can keep whichever copy of the numbers is newer.
--      Counters start at zero whatever an INSERT says (the INSERT grant is
--      table-wide), and none of them is in the authenticated UPDATE grant.
--   2. ONE PRIVATE TOPIC, `community:live`, event `activity`. It is PRIVATE because a
--      public broadcast topic accepts sends from anyone holding the anon key, so
--      anyone could forge "@ana reacted 🔥". Here only SELECT is granted on
--      realtime.messages for this topic; nothing may INSERT, so the only sender is
--      `private.community_live_emit`, called by triggers on committed writes.
--   3. ONLY WHAT ANON CAN ALREADY READ. Events cover `visibility = 'public'` posts
--      only, and carry ids and counts — never a username, an avatar, an artifact
--      or (except `edit`) a body. Clients resolve identities through their own
--      RLS-checked reads.
--   4. THROTTLED, NEVER BLOCKING. Realtime's message budget is project-wide (shared
--      with DMs, collab and widget apps), and a like/unlike loop is free to run. So
--      each event passes a per-actor window (`actor_per_10s`, plus "the same toggle
--      on the same post within 3 s" dropped) and a sharded global budget
--      (`global_per_sec`, through hit_rate_limit, 0100). Over budget the event is
--      dropped; so is any error inside the emitter. A dropped event costs a client
--      one animation and, until its next reconcile, a stale count. It never costs
--      the write.
--   5. CASCADES ARE SILENT. Deleting a post or an account deletes its likes,
--      reactions and comments (and a comment its replies); those rows emit nothing
--      (`private.community_live_cascaded`). The counter triggers are not gated:
--      counts stay exact.
--   6. OFF-SWITCH. `update private.community_live_settings set enabled = false;`
--      stops every send at once, and `community_live_config()` tells clients not to
--      join. Without this migration the client runs its legacy listeners.
--
-- Also: `community_feed` returns the three counters (same 7-arg signature, 0135's
-- body), and two discovery reads, `community_trending` and `community_trending_tags`.
--
-- Live triggers are named `<table>_zz_live` and, row-level ones, deferred to commit,
-- so `n` (the counters in the payload) is read after every `_count*` trigger of the
-- transaction has run — this write and anything it cascaded to included.

create schema if not exists private;

-- ---------------------------------------------------------------------------------
-- 1. Settings — the off-switch and the budgets
-- ---------------------------------------------------------------------------------

create table if not exists private.community_live_settings (
  id             boolean primary key default true check (id),
  enabled        boolean not null default true,
  global_per_sec integer not null default 2 check (global_per_sec between 0 and 200),
  actor_per_10s  integer not null default 20 check (actor_per_10s between 0 and 1000),
  updated_at     timestamptz not null default now()
);

insert into private.community_live_settings (id) values (true)
on conflict (id) do nothing;

alter table private.community_live_settings enable row level security;
revoke all on table private.community_live_settings from public, anon, authenticated;

/** What a client needs before it joins: whether the topic is live at all. */
create or replace function public.community_live_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'enabled', coalesce((select s.enabled from private.community_live_settings s limit 1), false),
    'v', 1
  );
$$;

revoke all on function public.community_live_config() from public;
grant execute on function public.community_live_config() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------
-- 2. Counters on the post
-- ---------------------------------------------------------------------------------

alter table public.profile_posts
  add column if not exists reaction_counts jsonb   not null default '{}'::jsonb,
  add column if not exists reaction_total  integer not null default 0,
  add column if not exists counts_rev      bigint  not null default 0;

comment on column public.profile_posts.reaction_counts is
  'Emoji -> number of reactors. Maintained by profile_post_reactions_count; a key is removed at 0.';
comment on column public.profile_posts.reaction_total is
  'Sum of reaction_counts. Maintained by profile_post_reactions_count.';
comment on column public.profile_posts.counts_rev is
  'Increases whenever like/comment/view/install/reaction counters change (profile_posts_counts_rev). Clients keep the copy with the higher rev.';

-- security definer for the same reason as bump_post_like_count (0013): a reactor is
-- not the post owner, and profile_posts' UPDATE policy is owner-only.
create or replace function private.bump_post_reaction_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profile_posts
       set reaction_counts = jsonb_set(
             reaction_counts,
             array[new.emoji],
             to_jsonb(coalesce((reaction_counts ->> new.emoji)::integer, 0) + 1)
           ),
           reaction_total = reaction_total + 1
     where id = new.post_id;
  elsif tg_op = 'DELETE' then
    update public.profile_posts
       set reaction_counts = case
             when coalesce((reaction_counts ->> old.emoji)::integer, 0) <= 1
               then reaction_counts - old.emoji
             else jsonb_set(
               reaction_counts,
               array[old.emoji],
               to_jsonb((reaction_counts ->> old.emoji)::integer - 1)
             )
           end,
           reaction_total = greatest(reaction_total - 1, 0)
     where id = old.post_id;
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_reactions_count on public.profile_post_reactions;
create trigger profile_post_reactions_count
  after insert or delete on public.profile_post_reactions
  for each row execute function private.bump_post_reaction_count();

-- Backfill in one statement. Inside the migration's transaction the trigger above
-- already holds its lock on profile_post_reactions, so no reaction slips between
-- the two. Runs before profile_posts_counts_rev exists, so revs start at 0.
update public.profile_posts p
   set reaction_counts = agg.counts,
       reaction_total  = agg.total
  from (
    select c.post_id,
           jsonb_object_agg(c.emoji, c.n) as counts,
           sum(c.n)::integer               as total
      from (
        select r.post_id, r.emoji, count(*)::integer as n
          from public.profile_post_reactions r
         group by r.post_id, r.emoji
      ) c
     group by c.post_id
  ) agg
 where agg.post_id = p.id;

/** Every counter change moves the rev; nothing else may set it. */
create or replace function private.profile_posts_bump_counts_rev()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.like_count      is distinct from old.like_count
  or new.comment_count   is distinct from old.comment_count
  or new.view_count      is distinct from old.view_count
  or new.install_count   is distinct from old.install_count
  or new.reaction_counts is distinct from old.reaction_counts
  or new.reaction_total  is distinct from old.reaction_total then
    new.counts_rev := old.counts_rev + 1;
  else
    new.counts_rev := old.counts_rev;
  end if;
  return new;
end;
$$;

drop trigger if exists profile_posts_counts_rev on public.profile_posts;
create trigger profile_posts_counts_rev
  before update on public.profile_posts
  for each row execute function private.profile_posts_bump_counts_rev();

-- A post is born with no engagement. Every insert path (composer, profile feed,
-- MCP, DAO, the publish RPCs) leaves these to their defaults; the INSERT grant is
-- table-wide, so without this an author could insert `like_count = 99999` and
-- rank first in trending.
create or replace function private.profile_posts_zero_counters()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.like_count      := 0;
  new.comment_count   := 0;
  new.view_count      := 0;
  new.install_count   := 0;
  new.reaction_counts := '{}'::jsonb;
  new.reaction_total  := 0;
  new.counts_rev      := 0;
  return new;
end;
$$;

drop trigger if exists profile_posts_zero_counters on public.profile_posts;
create trigger profile_posts_zero_counters
  before insert on public.profile_posts
  for each row execute function private.profile_posts_zero_counters();

-- No grant: reaction_counts, reaction_total and counts_rev stay out of 0065/0099's
-- column-level UPDATE grant to authenticated.

-- ---------------------------------------------------------------------------------
-- 3. Reaction hardening
-- ---------------------------------------------------------------------------------

-- The rate guard counts rows by created_at, which the client may send. Stamp it
-- first (`_a_` sorts before `_rate_guard`; BEFORE triggers also run in name order).
create or replace function private.profile_post_reactions_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists profile_post_reactions_a_stamp on public.profile_post_reactions;
create trigger profile_post_reactions_a_stamp
  before insert on public.profile_post_reactions
  for each row execute function private.profile_post_reactions_stamp();

create index if not exists profile_post_reactions_profile_created_idx
  on public.profile_post_reactions (profile_id, created_at desc);

drop trigger if exists profile_post_reactions_rate_guard on public.profile_post_reactions;
create trigger profile_post_reactions_rate_guard
  before insert on public.profile_post_reactions
  for each row execute procedure private.community_rate_guard('profile_id', '30', '500');

-- An emoji is not a word. No ASCII letters, whitespace or control characters;
-- digits stay legal because keycaps (1️⃣, #️⃣) start with one. NOT VALID: rows
-- already stored are left alone, every new one is checked.
alter table public.profile_post_reactions
  drop constraint if exists profile_post_reactions_emoji_shape;
alter table public.profile_post_reactions
  add constraint profile_post_reactions_emoji_shape
  check (emoji !~ '[A-Za-z[:space:][:cntrl:]]') not valid;

-- ---------------------------------------------------------------------------------
-- 4. The emitter
-- ---------------------------------------------------------------------------------

-- One row per actor: a 10 s window counter, plus the toggles sent in the last 3 s.
-- UNLOGGED: losing it in a crash only resets budgets.
create unlogged table if not exists private.community_live_actor_budget (
  actor        uuid primary key,
  window_start timestamptz not null,
  sent         integer not null default 0,
  recent       jsonb not null default '{}'::jsonb
);

alter table private.community_live_actor_budget enable row level security;
revoke all on table private.community_live_actor_budget from public, anon, authenticated;

/**
 * Broadcast one activity event on `community:live`, or silently do nothing.
 *
 * p_extra carries the per-type field (e / c / k / b) and is whitelisted by type;
 * `media` builds its own `m`. Payload:
 *   {v:1, t, p, a, at, e?, c?, k?, m?, b?, n:{rev, like, comment, view, install, rt, rc}}
 *
 * The whole body is one exception block: an error rolls back this function's own
 * work (budget rows, the send) and returns, never failing the write that fired it.
 */
create or replace function private.community_live_emit(
  p_type    text,
  p_post_id uuid,
  p_actor   uuid,
  p_extra   jsonb default '{}'::jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_cfg        record;
  v_post       record;
  v_now        timestamptz := now();
  v_now_ms     bigint      := floor(extract(epoch from now()) * 1000)::bigint;
  v_toggle     boolean     := p_type in ('like', 'unlike', 'react', 'unreact');
  v_keep       text[];
  v_extra      jsonb;
  v_key        text;
  v_window     timestamptz;
  v_sent       integer;
  v_recent     jsonb;
  v_shard_cap  integer;
  v_shard_ms   integer;
  v_allowed    boolean;
  v_rc         jsonb;
  v_payload    jsonb;
begin
  begin
    -- The off-switch.
    select s.enabled, s.global_per_sec, s.actor_per_10s
      into v_cfg
      from private.community_live_settings s
     limit 1;
    if not found
       or not coalesce(v_cfg.enabled, false)
       or coalesce(v_cfg.global_per_sec, 0) <= 0
       or coalesce(v_cfg.actor_per_10s, 0) <= 0 then
      return;
    end if;
    if p_post_id is null or p_actor is null then
      return;
    end if;

    -- The one field each type may add. An unknown type sends nothing.
    v_keep := case p_type
      when 'like'      then array[]::text[]
      when 'unlike'    then array[]::text[]
      when 'react'     then array['e']
      when 'unreact'   then array['e']
      when 'comment'   then array['c']
      when 'uncomment' then array['c']
      when 'post'      then array['k']
      when 'media'     then array[]::text[]
      when 'edit'      then array['b']
    end;
    if v_keep is null then
      return;
    end if;
    select coalesce(jsonb_object_agg(x.key, x.value), '{}'::jsonb)
      into v_extra
      from jsonb_each(coalesce(p_extra, '{}'::jsonb)) x
     where x.key = any (v_keep);
    if not (v_extra ?& v_keep) then
      return;
    end if;

    -- Public posts only: exactly what anon can already read.
    select p.visibility, p.like_count, p.comment_count, p.view_count, p.install_count,
           p.reaction_counts, p.reaction_total, p.counts_rev
      into v_post
      from public.profile_posts p
     where p.id = p_post_id;
    if not found or v_post.visibility is distinct from 'public' then
      return;
    end if;

    -- Per-actor budget: actor_per_10s per 10 s window, and the same toggle on the
    -- same post (and emoji) at most once per 3 s.
    insert into private.community_live_actor_budget as b (actor, window_start, sent, recent)
    values (p_actor, v_now, 0, '{}'::jsonb)
    on conflict (actor) do nothing;

    select b.window_start, b.sent, b.recent
      into v_window, v_sent, v_recent
      from private.community_live_actor_budget b
     where b.actor = p_actor
       for update;

    if v_window <= v_now - interval '10 seconds' then
      v_window := v_now;
      v_sent := 0;
    end if;

    select coalesce(jsonb_object_agg(r.key, r.value), '{}'::jsonb)
      into v_recent
      from jsonb_each(coalesce(v_recent, '{}'::jsonb)) r
     where (r.value)::bigint > v_now_ms - 3000;

    if v_toggle then
      v_key := p_type || ':' || p_post_id::text || ':' || coalesce(v_extra ->> 'e', '');
      if v_recent ? v_key then
        return;
      end if;
    end if;
    if v_sent >= v_cfg.actor_per_10s then
      return;
    end if;

    -- Global budget, spread over 4 random shards so the counter row is not one hot
    -- lock for every community write in the project. Each shard admits
    -- v_shard_cap per v_shard_ms, which sums to global_per_sec across the four.
    v_shard_cap := greatest(1, ceil(v_cfg.global_per_sec / 4.0)::integer);
    v_shard_ms  := greatest(100, round(4000.0 * v_shard_cap / v_cfg.global_per_sec)::integer);
    select l.allowed
      into v_allowed
      from public.hit_rate_limit(
        'clive:g:' || floor(random() * 4)::integer::text,
        v_shard_cap,
        v_shard_ms
      ) l;
    if not coalesce(v_allowed, false) then
      return;
    end if;

    update private.community_live_actor_budget b
       set window_start = v_window,
           sent         = v_sent + 1,
           recent       = case when v_toggle
                            then v_recent || jsonb_build_object(v_key, v_now_ms)
                            else v_recent
                          end
     where b.actor = p_actor;

    -- A photo post's rows land after the post itself: ship all of them, in the
    -- same shape community_feed's `media` has.
    if p_type = 'media' then
      v_extra := jsonb_build_object('m', coalesce((
        select jsonb_agg(to_jsonb(m) order by m.position)
          from public.profile_post_media m
         where m.post_id = p_post_id
      ), '[]'::jsonb));
    end if;

    select coalesce(jsonb_object_agg(t.key, t.value), '{}'::jsonb)
      into v_rc
      from (
        select e.key, e.value
          from jsonb_each(coalesce(v_post.reaction_counts, '{}'::jsonb)) e
         order by (e.value)::integer desc, e.key
         limit 12
      ) t;

    v_payload := jsonb_build_object(
      'v',  1,
      't',  p_type,
      'p',  p_post_id,
      'a',  p_actor,
      'at', v_now_ms,
      'n',  jsonb_build_object(
              'rev',     v_post.counts_rev,
              'like',    v_post.like_count,
              'comment', v_post.comment_count,
              'view',    v_post.view_count,
              'install', v_post.install_count,
              'rt',      v_post.reaction_total,
              'rc',      v_rc
            )
    ) || v_extra;

    perform realtime.send(v_payload, 'activity', 'community:live', true);
  exception when others then
    return;
  end;
end;
$$;

revoke all on function private.community_live_emit(text, uuid, uuid, jsonb) from public;

-- --- callers ---------------------------------------------------------------------
--
-- The four row-level callers are CONSTRAINT triggers, DEFERRABLE INITIALLY DEFERRED:
-- they run at commit, after every counter trigger of the transaction, cascaded rows
-- included. So `n` is the post's final state for the write. (An immediate trigger
-- read `n` too early on a comment delete: the replies' count decrements are queued
-- behind it.)
--
-- A delete that only happened because something above it went away is a cascade,
-- not an action, and stays silent. pg_trigger_depth() cannot tell: RI cascades
-- queue the child rows' AFTER triggers to the outer statement, where they run at
-- depth 1. What is reliable is that the row the child hung off is gone by then.

/** True when a deleted like/reaction/comment went with its post, its author's
 *  account, or (a reply) its parent comment — RI cascades, not someone's action. */
create or replace function private.community_live_cascaded(
  p_post_id uuid,
  p_actor   uuid,
  p_parent  uuid default null
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select not exists (select 1 from public.profile_posts p where p.id = p_post_id)
      or not exists (select 1 from public.profiles pr where pr.id = p_actor)
      or (
        p_parent is not null
        and not exists (select 1 from public.profile_post_comments c where c.id = p_parent)
      );
$$;

revoke all on function private.community_live_cascaded(uuid, uuid, uuid) from public;

create or replace function private.community_live_on_like()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and private.community_live_cascaded(old.post_id, old.profile_id) then
    return null;
  end if;
  if tg_op = 'INSERT' then
    perform private.community_live_emit('like', new.post_id, new.profile_id, '{}'::jsonb);
  else
    perform private.community_live_emit('unlike', old.post_id, old.profile_id, '{}'::jsonb);
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_likes_zz_live on public.profile_post_likes;
create constraint trigger profile_post_likes_zz_live
  after insert or delete on public.profile_post_likes
  deferrable initially deferred
  for each row execute function private.community_live_on_like();

create or replace function private.community_live_on_reaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and private.community_live_cascaded(old.post_id, old.profile_id) then
    return null;
  end if;
  if tg_op = 'INSERT' then
    perform private.community_live_emit('react', new.post_id, new.profile_id, jsonb_build_object('e', new.emoji));
  else
    perform private.community_live_emit('unreact', old.post_id, old.profile_id, jsonb_build_object('e', old.emoji));
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_reactions_zz_live on public.profile_post_reactions;
create constraint trigger profile_post_reactions_zz_live
  after insert or delete on public.profile_post_reactions
  deferrable initially deferred
  for each row execute function private.community_live_on_reaction();

-- Deleting a comment cascades to its replies (parent_id): those are silent, and the
-- parent's `uncomment` is the client's cue to drop the whole thread. Its `n` counts
-- the replies out, because it is read at commit.
create or replace function private.community_live_on_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and private.community_live_cascaded(old.post_id, old.profile_id, old.parent_id) then
    return null;
  end if;
  if tg_op = 'INSERT' then
    perform private.community_live_emit('comment', new.post_id, new.profile_id, jsonb_build_object('c', new.id));
  else
    perform private.community_live_emit('uncomment', old.post_id, old.profile_id, jsonb_build_object('c', old.id));
  end if;
  return null;
end;
$$;

drop trigger if exists profile_post_comments_zz_live on public.profile_post_comments;
create constraint trigger profile_post_comments_zz_live
  after insert or delete on public.profile_post_comments
  deferrable initially deferred
  for each row execute function private.community_live_on_comment();

-- A new feed post announces itself (the client's "new posts" pill); an edit is the
-- only event that carries the body.
create or replace function private.community_live_on_post()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.feed_listed then
      perform private.community_live_emit('post', new.id, new.profile_id, jsonb_build_object('k', new.kind));
    end if;
  elsif tg_op = 'UPDATE' then
    if new.body is distinct from old.body then
      perform private.community_live_emit('edit', new.id, new.profile_id, jsonb_build_object('b', new.body));
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists profile_posts_zz_live on public.profile_posts;
create constraint trigger profile_posts_zz_live
  after insert or update of body on public.profile_posts
  deferrable initially deferred
  for each row execute function private.community_live_on_post();

-- Statement-level: one `media` event per post however many rows one insert adds.
-- (A constraint trigger cannot be statement-level or carry a transition table;
-- media rows do not move any counter, so reading `n` here is already final.)
create or replace function private.community_live_on_media()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select n.post_id, (array_agg(n.profile_id))[1] as actor
      from new_rows n
     group by n.post_id
  loop
    perform private.community_live_emit('media', r.post_id, r.actor, '{}'::jsonb);
  end loop;
  return null;
end;
$$;

drop trigger if exists profile_post_media_zz_live on public.profile_post_media;
create trigger profile_post_media_zz_live
  after insert on public.profile_post_media
  referencing new table as new_rows
  for each statement execute function private.community_live_on_media();

-- ---------------------------------------------------------------------------------
-- 5. Who may receive `community:live`
--
-- Anyone, signed in or not: every event is about a public post. There is no INSERT
-- policy, so no client can send on this topic. Both checks are plain comparisons —
-- these policies are evaluated for every topic in the project and MUST NOT RAISE
-- (0129, 0166).
-- ---------------------------------------------------------------------------------

drop policy if exists "Signed-in viewers receive community live activity" on realtime.messages;
create policy "Signed-in viewers receive community live activity"
  on realtime.messages for select
  to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.topic() = 'community:live'
  );

drop policy if exists "Anonymous viewers receive community live activity" on realtime.messages;
create policy "Anonymous viewers receive community live activity"
  on realtime.messages for select
  to anon
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.topic() = 'community:live'
  );

-- ---------------------------------------------------------------------------------
-- 6. community_feed — 0135's body, plus the three counters (appended last)
-- ---------------------------------------------------------------------------------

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
  view_count           integer,
  author_username      text,
  author_display_name  text,
  author_avatar_url    text,
  author_country_code  text,
  author_accent_color  text,
  author_profile_theme jsonb,
  liked_by_viewer      boolean,
  following_author     boolean,
  media                jsonb,
  reaction_counts      jsonb,
  reaction_total       integer,
  counts_rev           bigint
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
    p.view_count,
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
    ) as media,
    p.reaction_counts,
    p.reaction_total,
    p.counts_rev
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

-- ---------------------------------------------------------------------------------
-- 7. Discovery
-- ---------------------------------------------------------------------------------

create index if not exists profile_posts_feed_created_idx
  on public.profile_posts (created_at desc)
  where feed_listed;

/**
 * The last 72 h of the discover feed, ranked by engagement that decays with age:
 *   (likes + 2·comments + reactions + 3·installs + 0.1·views + 1) / (age_h + 2)^1.5
 * Same visibility, listing and block rules as community_feed; one page, no cursor.
 * Rows are community_feed-shaped plus `trend_score`.
 */
create or replace function public.community_trending(p_limit integer default 12)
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
  view_count           integer,
  author_username      text,
  author_display_name  text,
  author_avatar_url    text,
  author_country_code  text,
  author_accent_color  text,
  author_profile_theme jsonb,
  liked_by_viewer      boolean,
  following_author     boolean,
  media                jsonb,
  reaction_counts      jsonb,
  reaction_total       integer,
  counts_rev           bigint,
  trend_score          double precision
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
    p.view_count,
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
    ) as media,
    p.reaction_counts,
    p.reaction_total,
    p.counts_rev,
    (
      (p.like_count + 2 * p.comment_count + p.reaction_total + 3 * p.install_count
        + 0.1 * p.view_count + 1)::double precision
      / power(greatest(extract(epoch from (now() - p.created_at))::double precision / 3600.0, 0) + 2, 1.5)
    ) as trend_score
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    and p.feed_listed
    and p.created_at > now() - interval '72 hours'
    and p.created_at <= now()
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = (select auth.uid()) and b.blocked_id = p.profile_id)
         or (b.blocker_id = p.profile_id and b.blocked_id = (select auth.uid()))
    )
  order by trend_score desc, p.created_at desc
  limit least(greatest(coalesce(p_limit, 12), 1), 50);
$$;

grant execute on function public.community_trending(integer) to anon, authenticated;

/**
 * Hashtags on public feed posts in the last p_hours (1..336), by how many distinct
 * posts used them. Same charset as the client tokenizer and hashtag_pattern (0044):
 * `#` after a non-word char, then [alnum_] and [alnum_.-]*, trailing `.`/`-` dropped
 * (sentence punctuation), lowercased, 2..50 chars.
 */
create or replace function public.community_trending_tags(
  p_hours integer default 72,
  p_limit integer default 12
)
returns table (
  tag          text,
  post_count   integer,
  last_used_at timestamptz
)
language sql
stable
as $$
  with recent as (
    select p.id, p.body, p.created_at
      from public.profile_posts p
     where p.visibility = 'public'
       and p.feed_listed
       and p.body like '%#%'
       and p.created_at > now() - make_interval(hours => least(greatest(coalesce(p_hours, 72), 1), 336))
       and not exists (
         select 1 from public.profile_blocks b
         where (b.blocker_id = (select auth.uid()) and b.blocked_id = p.profile_id)
            or (b.blocker_id = p.profile_id and b.blocked_id = (select auth.uid()))
       )
  ),
  tags as (
    select r.id,
           r.created_at,
           lower(regexp_replace(m[2], '[.\-]+$', '')) as tag
      from recent r
     cross join lateral regexp_matches(
       r.body, '(^|[^[:alnum:]_])#([[:alnum:]_][[:alnum:]_.\-]*)', 'g'
     ) as m
  )
  select t.tag,
         count(distinct t.id)::integer as post_count,
         max(t.created_at)             as last_used_at
    from tags t
   where char_length(t.tag) between 2 and 50
   group by t.tag
   order by post_count desc, last_used_at desc, t.tag
   limit least(greatest(coalesce(p_limit, 12), 1), 30);
$$;

grant execute on function public.community_trending_tags(integer, integer) to anon, authenticated;
