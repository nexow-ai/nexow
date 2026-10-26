-- @nexow replies in threads (the "ask Grok under a post" pattern).
--
-- Anyone can call @nexow in a post or a comment; the official @nexow account answers
-- with an ordinary comment a few seconds later. This migration is the database half:
--
--   1. `profiles.is_official` — readable by everyone, writable by nobody but the
--      service role (column grants + a guard trigger). The nexow handle and its
--      look-alikes are reserved for an official row.
--   2. The community rate guard (0043) no longer throttles an official author: the
--      service role writes nexow's replies and the guard applies to it too.
--   3. `nexow_replies`, the job queue. One row per mention (two partial unique
--      indexes), filled by a trigger on `profile_notifications` — the output of
--      notify_mentions (0052) and notify_on_comment (0051), which already parse the
--      body, cap mentions, skip blocked pairs and, on an edit, notify only NEW
--      mentions. Nothing parses the text a second time except the `@nexow` token
--      check for 'reply' / 'comment' notifications, where nexow is the parent author
--      or the post owner and notify_mentions stays silent.
--   4. Caps at enqueue time: 5 per requester per hour, 20 per day, 500 per day in
--      total. A refused mention still gets a row ('error' + 'rate_limited' / 'busy'),
--      so the author sees why instead of a silent drop. Non-public posts get
--      'skipped' + 'not_public'.
--   5. `post_nexow_reply` (service role only): inserts the reply AS nexow and marks
--      the job done in one transaction; at most one reply per job, however many
--      workers race to it. `retry_nexow_reply` (the requester only, twice at most).
--   6. 'nexow' joins the ai_usage_events kinds: the requester's credits pay for the
--      reply through the token credit gate.
--
-- Additive. Deploy before either client: both now select `is_official` with the rest
-- of the public profile columns, and a missing column fails the whole select.

-- ---------------------------------------------------------------------------
-- 1. Official accounts
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists is_official boolean not null default false;

-- Readable like every public column. Deliberately NO insert/update grant: since 0138
-- `authenticated` holds per-column grants only, so leaving this column out is what
-- keeps "Users can update their own profile" from flipping it.
grant select (is_official) on table public.profiles to anon, authenticated;

-- The handle and its obvious look-alikes. Only an official row may carry one.
create or replace function private.is_reserved_official_username(p_username text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(btrim(coalesce(p_username, ''))) in (
    'nexow', 'nexowai', 'nexow_ai', 'nexow_official', 'nexowofficial', 'official_nexow',
    'nexow_bot', 'nexowbot', 'nexow_team', 'nexowteam', 'nexow_support', 'nexowsupport',
    'nexow_app', 'nexowapp', 'nexow_hq', 'nexowhq', 'nexow_help', 'nexowhelp', 'the_nexow',
    'thenexow', 'nexow_admin', 'nexowadmin'
  );
$$;

-- Belt and braces over the column grants: a later blanket re-grant (0138 loops over
-- every column) must not quietly make the badge self-service. SECURITY INVOKER on
-- purpose — `current_user` has to be the caller's role, not the function owner.
-- Inside a SECURITY DEFINER caller (handle_new_user) it reads as the owner, which is
-- fine: none of those set the flag.
create or replace function private.guard_profile_official()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_trusted boolean := current_user in ('postgres', 'service_role', 'supabase_admin');
begin
  if tg_op = 'INSERT' then
    if new.is_official and not v_trusted then
      raise exception 'is_official_is_managed' using errcode = '42501';
    end if;
  elsif new.is_official is distinct from old.is_official and not v_trusted then
    raise exception 'is_official_is_managed' using errcode = '42501';
  end if;

  if new.username is not null
     and not new.is_official
     and private.is_reserved_official_username(new.username)
     and (tg_op = 'INSERT' or new.username is distinct from old.username) then
    raise exception 'username_reserved' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_guard_official on public.profiles;
create trigger profiles_guard_official
  before insert or update on public.profiles
  for each row execute procedure private.guard_profile_official();

-- The sign-up "is this handle free?" hint answers "taken" for a reserved name too
-- (0007's function plus the reservation).
create or replace function public.username_available(p_username text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select not private.is_reserved_official_username(p_username)
     and not exists (
       select 1
       from public.profiles
       where lower(username) = lower(trim(p_username))
     );
$$;

revoke all on function public.username_available(text) from public;
revoke all on function public.username_available(text) from anon;
revoke all on function public.username_available(text) from authenticated;
grant execute on function public.username_available(text) to service_role;

-- The nexow account's id, or null while it does not exist yet (then nothing below
-- ever enqueues). Matched on the handle AND the flag: a renamed or demoted row stops
-- answering at once.
create or replace function private.nexow_profile_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.profiles p
  where lower(p.username) = 'nexow' and p.is_official
  limit 1;
$$;

-- Realtime publishes `profiles` with an explicit column list since 0138; rebuild it
-- so the new column travels too (same block, same PG15 guard).
do $$
declare
  v_cols text;
begin
  if current_setting('server_version_num')::int < 150000 then
    raise warning 'profiles: publication column lists need PG15+';
    return;
  end if;

  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into v_cols
    from information_schema.columns
   where table_schema = 'public'
     and table_name = 'profiles'
     and not (column_name = any (public.profile_private_columns()));

  if exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'profiles'
  ) then
    execute 'alter publication supabase_realtime drop table public.profiles';
  end if;

  execute format('alter publication supabase_realtime add table public.profiles (%s)', v_cols);
end $$;

-- ---------------------------------------------------------------------------
-- 2. Rate guard: official authors are exempt
-- ---------------------------------------------------------------------------
-- 0043's function verbatim, plus the exemption. Without it the 10/min, 150/h comment
-- cap counts every reply nexow writes for everyone and starts refusing them.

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

  -- Official accounts (the @nexow replier) are capped by the reply queue instead.
  if exists (select 1 from public.profiles p where p.id = v_uid and p.is_official) then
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

-- ---------------------------------------------------------------------------
-- 3. The queue
-- ---------------------------------------------------------------------------

create table if not exists public.nexow_replies (
  id                uuid primary key default gen_random_uuid(),
  post_id           uuid not null references public.profile_posts(id) on delete cascade,
  -- null = the mention is in the post body; the reply is then a top-level comment.
  source_comment_id uuid references public.profile_post_comments(id) on delete cascade,
  requester_id      uuid not null references public.profiles(id) on delete cascade,
  status            text not null default 'queued'
                    check (status in ('queued', 'running', 'done', 'error', 'skipped')),
  error_code        text
                    check (error_code is null or error_code in (
                      'rate_limited', 'busy', 'timeout', 'unavailable', 'not_public',
                      'declined', 'insufficient_credits'
                    )),
  attempts          integer not null default 0,
  manual_retries    integer not null default 0,
  lease_until       timestamptz,
  reply_comment_id  uuid references public.profile_post_comments(id) on delete set null,
  model             text,
  usage             jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Idempotence: one job per mention, whatever re-fires the notification.
create unique index if not exists nexow_replies_once_comment
  on public.nexow_replies (source_comment_id) where source_comment_id is not null;
create unique index if not exists nexow_replies_once_post
  on public.nexow_replies (post_id) where source_comment_id is null;
create index if not exists nexow_replies_due
  on public.nexow_replies (status, created_at) where status in ('queued', 'running');
create index if not exists nexow_replies_rate
  on public.nexow_replies (requester_id, created_at desc);
create index if not exists nexow_replies_created
  on public.nexow_replies (created_at desc);
create index if not exists nexow_replies_post
  on public.nexow_replies (post_id);

alter table public.nexow_replies enable row level security;

-- Readers of the post see the live states ("Nexow is writing…"); a failure is the
-- requester's alone. The client never writes: the trigger enqueues, the server runs,
-- retry goes through retry_nexow_reply.
revoke all on table public.nexow_replies from anon, authenticated;
grant select on table public.nexow_replies to anon, authenticated;

drop policy if exists "Nexow replies follow the post, failures stay with the requester" on public.nexow_replies;
create policy "Nexow replies follow the post, failures stay with the requester"
  on public.nexow_replies for select
  using (
    (
      requester_id = (select auth.uid())
      or status in ('queued', 'running', 'done')
    )
    and exists (
      select 1 from public.profile_posts p
      where p.id = post_id
        and public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    )
  );

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'nexow_replies'
  ) then
    alter publication supabase_realtime add table public.nexow_replies;
  end if;
end $$;

-- Does this body call @nexow? Same token regex as notify_mentions (0052), with a
-- trailing '.' or '-' trimmed so "thanks @nexow." still counts.
create or replace function private.mentions_nexow(p_body text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1
    from regexp_matches(coalesce(p_body, ''), '@([[:alnum:]_][[:alnum:]_.\-]*)', 'g') as m(match)
    where rtrim(lower(m.match[1]), '.-') = 'nexow'
  );
$$;

-- Rows that spent (or are about to spend) a model call. A refusal that cost nothing
-- — not public, over a cap, out of credits — does not eat into the next cap.
create or replace function private.nexow_reply_counts(p_row public.nexow_replies)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_row.status in ('queued', 'running', 'done')
      or (p_row.status = 'error' and p_row.error_code in ('timeout', 'unavailable'));
$$;

-- null = admitted; otherwise the error code the row is created with.
create or replace function private.nexow_reply_admission(p_requester uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when (
      select count(*) from public.nexow_replies r
      where r.requester_id = p_requester
        and r.created_at > now() - interval '1 hour'
        and private.nexow_reply_counts(r)
    ) >= 5 then 'rate_limited'
    when (
      select count(*) from public.nexow_replies r
      where r.requester_id = p_requester
        and r.created_at > now() - interval '1 day'
        and private.nexow_reply_counts(r)
    ) >= 20 then 'rate_limited'
    when (
      select count(*) from public.nexow_replies r
      where r.created_at > now() - interval '1 day'
        and private.nexow_reply_counts(r)
    ) >= 500 then 'busy'
    else null
  end;
$$;

create or replace function private.enqueue_nexow_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nexow  uuid;
  v_body   text;
  v_owner  uuid;
  v_vis    text;
  v_status text := 'queued';
  v_code   text;
begin
  if new.type not in ('mention', 'reply', 'comment') or new.post_id is null then
    return null;
  end if;

  v_nexow := private.nexow_profile_id();
  if v_nexow is null or new.recipient_id <> v_nexow then
    return null;
  end if;

  -- No loops: an official author (nexow itself) never triggers a reply.
  if new.actor_id = v_nexow
     or exists (select 1 from public.profiles p where p.id = new.actor_id and p.is_official) then
    return null;
  end if;

  if new.comment_id is not null then
    select c.body into v_body from public.profile_post_comments c where c.id = new.comment_id;
  else
    select p.body into v_body from public.profile_posts p where p.id = new.post_id;
  end if;

  -- A reply under nexow's comment, or a comment on nexow's own post, only counts as
  -- a question when it says @nexow (product rule: the handle is required to re-ask).
  if new.type in ('reply', 'comment') and not private.mentions_nexow(v_body) then
    return null;
  end if;

  select p.profile_id, p.visibility into v_owner, v_vis
  from public.profile_posts p where p.id = new.post_id;
  if v_owner is null then
    return null;
  end if;

  -- notify_mentions already drops a blocked pair for 'mention'; notify_on_comment
  -- does not, and a post whose owner blocked nexow is off-limits either way.
  if exists (
    select 1 from public.profile_blocks b
    where (b.blocker_id = v_nexow and b.blocked_id in (new.actor_id, v_owner))
       or (b.blocked_id = v_nexow and b.blocker_id in (new.actor_id, v_owner))
  ) then
    return null;
  end if;

  if v_vis <> 'public' then
    v_status := 'skipped';
    v_code := 'not_public';
  else
    v_code := private.nexow_reply_admission(new.actor_id);
    if v_code is not null then
      v_status := 'error';
    end if;
  end if;

  insert into public.nexow_replies (post_id, source_comment_id, requester_id, status, error_code)
  values (new.post_id, new.comment_id, new.actor_id, v_status, v_code)
  on conflict do nothing;

  return null;
end;
$$;

drop trigger if exists profile_notifications_enqueue_nexow on public.profile_notifications;
create trigger profile_notifications_enqueue_nexow
  after insert on public.profile_notifications
  for each row execute procedure private.enqueue_nexow_reply();

-- ---------------------------------------------------------------------------
-- 5. Writing the reply, retrying a failure
-- ---------------------------------------------------------------------------

-- The ONLY way a reply is written. Locks the job, so two workers that both reached
-- the end (a kick and a sweep on an expired lease) produce one comment: the second
-- finds reply_comment_id set and gets the same id back.
create or replace function public.post_nexow_reply(
  p_job        uuid,
  p_body       text,
  p_model      text default null,
  p_usage      jsonb default null,
  p_error_code text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job     public.nexow_replies;
  v_nexow   uuid;
  v_body    text;
  v_comment uuid;
begin
  select * into v_job from public.nexow_replies where id = p_job for update;
  if not found then
    return null; -- the source comment or post was deleted meanwhile
  end if;
  if v_job.reply_comment_id is not null then
    return v_job.reply_comment_id;
  end if;
  if v_job.status not in ('queued', 'running') then
    return null;
  end if;

  v_nexow := private.nexow_profile_id();
  if v_nexow is null then
    raise exception 'nexow_account_missing';
  end if;

  v_body := left(btrim(coalesce(p_body, '')), 1000);
  if v_body = '' then
    raise exception 'empty_reply';
  end if;

  insert into public.profile_post_comments (post_id, profile_id, parent_id, body)
  values (v_job.post_id, v_nexow, v_job.source_comment_id, v_body)
  returning id into v_comment;

  update public.nexow_replies
     set status = 'done',
         reply_comment_id = v_comment,
         error_code = p_error_code,
         model = coalesce(p_model, model),
         usage = coalesce(p_usage, usage),
         lease_until = null,
         updated_at = now()
   where id = p_job;

  return v_comment;
end;
$$;

revoke all on function public.post_nexow_reply(uuid, text, text, jsonb, text) from public;
revoke all on function public.post_nexow_reply(uuid, text, text, jsonb, text) from anon;
revoke all on function public.post_nexow_reply(uuid, text, text, jsonb, text) from authenticated;
grant execute on function public.post_nexow_reply(uuid, text, text, jsonb, text) to service_role;

-- "Retry" under a failed reply: the requester only, twice per job, and never for a
-- refusal that would refuse again (a cap, a private post, a declined question).
create or replace function public.retry_nexow_reply(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  update public.nexow_replies
     set status = 'queued',
         error_code = null,
         attempts = 0,
         lease_until = null,
         manual_retries = manual_retries + 1,
         updated_at = now()
   where id = p_id
     and requester_id = v_uid
     and status = 'error'
     and error_code in ('timeout', 'unavailable', 'busy', 'insufficient_credits')
     and manual_retries < 2;

  return found;
end;
$$;

revoke all on function public.retry_nexow_reply(uuid) from public;
revoke all on function public.retry_nexow_reply(uuid) from anon;
grant execute on function public.retry_nexow_reply(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Credits: the requester pays, recorded under its own kind
-- ---------------------------------------------------------------------------
-- 0172's list plus 'nexow'. settle_credits writes the hold's kind; a kind missing
-- here fails every settle (the 0036 incident).

alter table public.ai_usage_events
  drop constraint if exists ai_usage_events_kind_check;

alter table public.ai_usage_events
  add constraint ai_usage_events_kind_check
  check (kind in ('widget', 'link', 'title', 'bot', 'agent', 'copilot', 'widget-app', 'phone', 'vm', 'nexow'));

notify pgrst, 'reload schema';
