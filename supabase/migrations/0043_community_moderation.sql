-- Community moderation groundwork: user-facing content reports plus database-side
-- rate limits on every social write path.
--
-- Reports: one row per (reporter, target). Targets are posts, comments, or
-- profiles. Reporters can create and read their own reports; triage happens with
-- the service role (bypasses RLS) — there is deliberately no user-facing
-- update/delete.
--
-- Rate limits: the social tables are written directly from the browser with
-- owner-only RLS, so nothing throttled a hot loop posting thousands of rows.
-- A single security-definer trigger counts the owner's recent rows (per minute
-- and per hour windows) and raises 'rate_limited' when a cap is hit. Clients
-- surface the failure through their existing error paths.

-- ---------------------------------------------------------------------------
-- Reports.
-- ---------------------------------------------------------------------------
create table if not exists public.community_reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  target_kind text not null check (target_kind in ('post', 'comment', 'profile')),
  post_id     uuid references public.profile_posts(id) on delete cascade,
  comment_id  uuid references public.profile_post_comments(id) on delete cascade,
  profile_id  uuid references public.profiles(id) on delete cascade,
  reason      text not null check (reason in ('spam', 'harassment', 'illegal', 'sexual', 'other')),
  detail      text,
  status      text not null default 'open' check (status in ('open', 'reviewed', 'dismissed', 'actioned')),
  created_at  timestamptz not null default now(),

  constraint community_reports_detail_len check (detail is null or char_length(detail) <= 1000),
  constraint community_reports_target check (
    (target_kind = 'post'    and post_id is not null and comment_id is null and profile_id is null)
    or (target_kind = 'comment' and comment_id is not null and post_id is null and profile_id is null)
    or (target_kind = 'profile' and profile_id is not null and post_id is null and comment_id is null)
  ),
  constraint community_reports_no_self check (reporter_id is distinct from profile_id)
);

-- One report per reporter per target; repeat submissions conflict instead of piling up.
create unique index if not exists community_reports_post_once_idx
  on public.community_reports (reporter_id, post_id) where post_id is not null;
create unique index if not exists community_reports_comment_once_idx
  on public.community_reports (reporter_id, comment_id) where comment_id is not null;
create unique index if not exists community_reports_profile_once_idx
  on public.community_reports (reporter_id, profile_id) where profile_id is not null;

-- Triage queue for the service role.
create index if not exists community_reports_status_created_idx
  on public.community_reports (status, created_at desc);

alter table public.community_reports enable row level security;

drop policy if exists "Users create their own reports" on public.community_reports;
create policy "Users create their own reports"
  on public.community_reports for insert
  with check ((select auth.uid()) = reporter_id);

drop policy if exists "Users read their own reports" on public.community_reports;
create policy "Users read their own reports"
  on public.community_reports for select
  using ((select auth.uid()) = reporter_id);

grant select, insert on table public.community_reports to authenticated;

-- ---------------------------------------------------------------------------
-- Rate guard. Generic BEFORE INSERT trigger:
--   args = (owner column, per-minute cap, per-hour cap)
-- security definer so the recent-rows count sees past RLS (e.g. dm_messages
-- rows are only visible to participants).
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

create or replace function private.community_rate_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_col  text    := tg_argv[0];
  v_minute_max integer := tg_argv[1]::integer;
  v_hour_max   integer := tg_argv[2]::integer;
  v_uid        uuid;
  v_count      integer;
begin
  v_uid := (to_jsonb(new) ->> v_owner_col)::uuid;
  if v_uid is null then
    return new;
  end if;

  execute format(
    'select count(*) from %I.%I where %I = $1 and created_at > now() - interval ''1 minute''',
    tg_table_schema, tg_table_name, v_owner_col
  ) into v_count using v_uid;
  if v_count >= v_minute_max then
    raise exception 'rate_limited'
      using errcode = 'P0001',
            detail = format('%s per-minute cap (%s) reached', tg_table_name, v_minute_max);
  end if;

  execute format(
    'select count(*) from %I.%I where %I = $1 and created_at > now() - interval ''1 hour''',
    tg_table_schema, tg_table_name, v_owner_col
  ) into v_count using v_uid;
  if v_count >= v_hour_max then
    raise exception 'rate_limited'
      using errcode = 'P0001',
            detail = format('%s per-hour cap (%s) reached', tg_table_name, v_hour_max);
  end if;

  return new;
end;
$$;

-- Indexes backing the owner+created_at counts where none existed.
create index if not exists profile_post_comments_profile_created_idx
  on public.profile_post_comments (profile_id, created_at desc);
create index if not exists dm_messages_sender_created_idx
  on public.dm_messages (sender_id, created_at desc);

drop trigger if exists profile_posts_rate_guard on public.profile_posts;
create trigger profile_posts_rate_guard
  before insert on public.profile_posts
  for each row execute procedure private.community_rate_guard('profile_id', '4', '40');

drop trigger if exists profile_post_comments_rate_guard on public.profile_post_comments;
create trigger profile_post_comments_rate_guard
  before insert on public.profile_post_comments
  for each row execute procedure private.community_rate_guard('profile_id', '10', '150');

drop trigger if exists profile_post_likes_rate_guard on public.profile_post_likes;
create trigger profile_post_likes_rate_guard
  before insert on public.profile_post_likes
  for each row execute procedure private.community_rate_guard('profile_id', '60', '1000');

drop trigger if exists profile_follows_rate_guard on public.profile_follows;
create trigger profile_follows_rate_guard
  before insert on public.profile_follows
  for each row execute procedure private.community_rate_guard('follower_id', '30', '400');

drop trigger if exists dm_messages_rate_guard on public.dm_messages;
create trigger dm_messages_rate_guard
  before insert on public.dm_messages
  for each row execute procedure private.community_rate_guard('sender_id', '30', '600');

drop trigger if exists community_reports_rate_guard on public.community_reports;
create trigger community_reports_rate_guard
  before insert on public.community_reports
  for each row execute procedure private.community_rate_guard('reporter_id', '5', '30');
