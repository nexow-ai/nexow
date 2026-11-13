-- Community rate guards a client can't step around.
--
-- private.community_rate_guard (0043, official exemption 0176) caps inserts per author
-- per minute and per hour by COUNTING THE AUTHOR'S ROWS whose created_at falls inside
-- the window. Two ways around that:
--
--  1. created_at is whatever the client sends. A row stamped 2001 is never "in the last
--     minute", so it is never counted. A row stamped 2099 also pins a post to the top of
--     every newest-first list, and keeps a comment inside its one-hour edit window (0047)
--     forever. The comment UPDATE policy pins no columns, so an edit can push created_at
--     forward too; chat_rooms is open the same way, and its creation cap counts created_at.
--  2. Only rows that still EXIST are counted. like → unlike → like … deletes as it goes,
--     so the count never grows: the loop is unlimited, and every pass fires the notify
--     and live-broadcast triggers.
--
-- Fix, in the one shared function so every guarded table gets it:
--  - Client callers (JWT role authenticated / anon) get created_at := now(). Server
--    paths (service role, migrations, the SQL editor) keep whatever they write.
--  - Every insert also counts as an ATTEMPT in public.hit_rate_limit buckets (0100), per
--    table and author, per minute and per hour, under the same caps. Deleting a row
--    doesn't give the attempt back. The row counts stay, as the sliding window.
-- And on UPDATE, a client can no longer move created_at on the tables that allow edits.
--
-- No data repair: hosted had no future-dated posts, comments, chat rooms or DMs when
-- this was written (2026-11-12).

-- ---------------------------------------------------------------------------
-- 1. The guard: server clock for clients, attempts as well as rows
-- ---------------------------------------------------------------------------
-- 0176's function plus the two additions; the official exemption is kept verbatim.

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
  v_row        jsonb   := to_jsonb(new);
  v_uid        uuid;
  v_count      integer;
  v_allowed    boolean;
  v_bucket     text;
begin
  -- The clock is the server's for client writes: the counts below, every newest-first
  -- list and the edit windows all trust created_at. Before the exemption, so even an
  -- official account's rows sort honestly when written through the client API.
  if coalesce(auth.role(), '') in ('authenticated', 'anon') and v_row ? 'created_at' then
    new := jsonb_populate_record(new, jsonb_build_object('created_at', now()));
  end if;

  v_uid := (v_row ->> v_owner_col)::uuid;
  if v_uid is null then
    return new;
  end if;

  -- Official accounts (the @nexow replier) are capped by the reply queue instead.
  if exists (select 1 from public.profiles p where p.id = v_uid and p.is_official) then
    return new;
  end if;

  -- Attempts: every insert spends one, whether or not the row survives. A rejected
  -- insert rolls its own increment back with the statement.
  v_bucket := format('guard:%s.%s:%s', tg_table_schema, tg_table_name, v_uid);
  select l.allowed into v_allowed from public.hit_rate_limit(v_bucket || ':m', v_minute_max, 60000) l;
  if not v_allowed then
    raise exception 'rate_limited'
      using errcode = 'P0001',
            detail = format('%s per-minute cap (%s) reached', tg_table_name, v_minute_max);
  end if;
  select l.allowed into v_allowed from public.hit_rate_limit(v_bucket || ':h', v_hour_max, 3600000) l;
  if not v_allowed then
    raise exception 'rate_limited'
      using errcode = 'P0001',
            detail = format('%s per-hour cap (%s) reached', tg_table_name, v_hour_max);
  end if;

  -- Rows (0043): the sliding window, so a burst across a fixed window's edge is still
  -- held to the cap.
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

-- ---------------------------------------------------------------------------
-- 2. created_at doesn't move on UPDATE
-- ---------------------------------------------------------------------------
-- Comments and chat rooms have UPDATE policies with no column list; posts are already
-- pinned by column grants (0065, 0099) and get the trigger so a future grant can't
-- reopen it. Only fires when the statement names created_at.

create or replace function private.keep_created_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.created_at is distinct from old.created_at
     and coalesce(auth.role(), '') in ('authenticated', 'anon') then
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

revoke all on function private.keep_created_at() from public;

drop trigger if exists profile_post_comments_keep_created_at on public.profile_post_comments;
create trigger profile_post_comments_keep_created_at
  before update of created_at on public.profile_post_comments
  for each row execute function private.keep_created_at();

drop trigger if exists chat_rooms_keep_created_at on public.chat_rooms;
create trigger chat_rooms_keep_created_at
  before update of created_at on public.chat_rooms
  for each row execute function private.keep_created_at();

drop trigger if exists profile_posts_keep_created_at on public.profile_posts;
create trigger profile_posts_keep_created_at
  before update of created_at on public.profile_posts
  for each row execute function private.keep_created_at();
