-- Room live sessions, round two: scheduled lives with RSVPs and reminders, the host's
-- followers hearing about a public live, live rooms on Discover, bringing a viewer on stage
-- (co-host), and emoji reactions over the stream.
--
-- Scheduled lives:
--   - A room's owner announces "live at <time>" (5 minutes to 30 days out, at most 3 coming
--     up), and readers RSVP.
--   - chat_rooms.next_live_at / next_live_schedule_id give the cards a countdown; they ride
--     chat_rooms' realtime like the live columns.
--   - rooms_tick(), run every minute by the rooms:tick task on the Worker, sends
--     `room_live_soon` to the RSVPs ten minutes before, lapses schedules nobody went live for,
--     and closes sessions whose host went quiet (until now those closed only lazily).
--   - Going live within an hour of a schedule links the two and tells the RSVPs.
--
-- Who hears about going live (start_room_live, same signature):
--   - members, as before but respecting notify_level ('all' only — 'mentions' and 'none'
--     don't get lives) and bans;
--   - in PUBLIC rooms, the host's followers too, at most once every two hours per host and
--     500 people;
--   - one notification per person whatever the route, none across a block, none for someone
--     who already has an unread one from this host in the last two hours.
--
-- live_rooms_now: public rooms live right now (a fresh heartbeat), for Discover — SECURITY
-- DEFINER and granted to anon, because Discover is browsable signed out (chat_rooms RLS
-- isn't).
--
-- The stage (co-host):
--   - A viewer raises a hand; the host invites up to three people; an invitee accepts or
--     declines. Rows change state and are never deleted, so the table can sit in the realtime
--     publication with full rows.
--   - A co-host gets a publishing token (camera and mic only) from /live/token through
--     room_live_stage_role; the server's /live/stage route takes it back through LiveKit.
--
-- Stream reactions:
--   - send_live_reaction emits on the private topic `room-live:<roomId>`, which readers of
--     the room may subscribe to and nobody may send on (SELECT-only policy, like 0197's
--     community:live). The definer stamps the sender, checks an emoji allowlist, and spends a
--     per-person and a per-session budget — over budget the reaction is dropped silently.
--
-- NOTE: no block comments in this file — Postgres nests them (see 0204).

-- ---------------------------------------------------------------------------------
-- 1. Scheduled lives
-- ---------------------------------------------------------------------------------

create table if not exists public.chat_room_live_schedules (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references public.chat_rooms (id) on delete cascade,
  host_id     uuid not null references public.profiles (id) on delete cascade,
  title       text not null,
  starts_at   timestamptz not null,
  created_at  timestamptz not null default now(),
  canceled_at timestamptz,
  reminded_at timestamptz,
  session_id  uuid references public.chat_room_live_sessions (id) on delete set null,
  rsvp_count  integer not null default 0,
  constraint chat_room_live_schedules_title_len check (char_length(title) between 1 and 120)
);

create index if not exists chat_room_live_schedules_room_idx
  on public.chat_room_live_schedules (room_id, starts_at)
  where canceled_at is null and session_id is null;
create index if not exists chat_room_live_schedules_due_idx
  on public.chat_room_live_schedules (starts_at)
  where canceled_at is null and session_id is null;

create table if not exists public.chat_room_live_rsvps (
  schedule_id uuid not null references public.chat_room_live_schedules (id) on delete cascade,
  profile_id  uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (schedule_id, profile_id)
);

create index if not exists chat_room_live_rsvps_profile_idx
  on public.chat_room_live_rsvps (profile_id);

alter table public.chat_rooms
  add column if not exists next_live_at          timestamptz,
  add column if not exists next_live_schedule_id uuid references public.chat_room_live_schedules (id) on delete set null;

alter table public.chat_room_live_schedules enable row level security;
alter table public.chat_room_live_rsvps enable row level security;

drop policy if exists "Readers of a room see its scheduled lives" on public.chat_room_live_schedules;
create policy "Readers of a room see its scheduled lives"
  on public.chat_room_live_schedules for select
  using (private.can_read_chat_room(room_id, (select auth.uid())));

drop policy if exists "People see their own RSVPs, hosts see theirs" on public.chat_room_live_rsvps;
create policy "People see their own RSVPs, hosts see theirs"
  on public.chat_room_live_rsvps for select
  using (
    profile_id = (select auth.uid())
    or exists (
      select 1 from public.chat_room_live_schedules s
      where s.id = schedule_id and s.host_id = (select auth.uid())
    )
  );

revoke all on table public.chat_room_live_schedules, public.chat_room_live_rsvps from anon, authenticated;
grant select on table public.chat_room_live_schedules, public.chat_room_live_rsvps to authenticated;

-- The room's next announced live (or none), for its card.
create or replace function private.refresh_next_live(p_room uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_at timestamptz;
begin
  select s.id, s.starts_at into v_id, v_at
  from public.chat_room_live_schedules s
  where s.room_id = p_room and s.canceled_at is null and s.session_id is null
    and s.starts_at > now() - interval '30 minutes'
  order by s.starts_at
  limit 1;
  update public.chat_rooms
     set next_live_at = v_at, next_live_schedule_id = v_id
   where id = p_room
     and (next_live_at is distinct from v_at or next_live_schedule_id is distinct from v_id);
end;
$$;

revoke all on function private.refresh_next_live(uuid) from public;

create or replace function public.schedule_room_live(p_room uuid, p_title text, p_starts_at timestamptz)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_kind    text;
  v_title   text := nullif(btrim(coalesce(p_title, '')), '');
  v_allowed boolean;
  v_id      uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select kind into v_kind from public.chat_rooms where id = p_room;
  if v_kind is null then
    raise exception 'room_not_found';
  end if;
  if v_kind = 'main' then
    raise exception 'main_room';
  end if;
  if not private.is_chat_room_owner(p_room, v_uid) then
    raise exception 'not_owner';
  end if;
  if v_title is null or char_length(v_title) > 120 then
    raise exception 'invalid_title';
  end if;
  if p_starts_at is null or p_starts_at < now() + interval '5 minutes' or p_starts_at > now() + interval '30 days' then
    raise exception 'invalid_time';
  end if;
  if (select count(*) from public.chat_room_live_schedules s
       where s.room_id = p_room and s.canceled_at is null and s.session_id is null and s.starts_at > now()) >= 3 then
    raise exception 'too_many_scheduled';
  end if;
  select l.allowed into v_allowed from public.hit_rate_limit('room_schedule:' || v_uid::text, 10, 3600000) l;
  if not coalesce(v_allowed, true) then
    raise exception 'rate_limited';
  end if;

  insert into public.chat_room_live_schedules (room_id, host_id, title, starts_at)
  values (p_room, v_uid, v_title, p_starts_at)
  returning id into v_id;
  perform private.refresh_next_live(p_room);
  return v_id;
end;
$$;

create or replace function public.cancel_room_live_schedule(p_schedule uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_s   public.chat_room_live_schedules;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_s from public.chat_room_live_schedules where id = p_schedule;
  if not found then
    raise exception 'not_found';
  end if;
  if v_s.host_id <> v_uid and not private.is_chat_room_owner(v_s.room_id, v_uid) then
    raise exception 'not_allowed';
  end if;
  update public.chat_room_live_schedules set canceled_at = coalesce(canceled_at, now()) where id = p_schedule;
  perform private.refresh_next_live(v_s.room_id);
end;
$$;

-- Going / not going. Returns the schedule's RSVP count.
create or replace function public.set_room_live_rsvp(p_schedule uuid, p_going boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_s   public.chat_room_live_schedules;
  v_n   integer;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_s from public.chat_room_live_schedules where id = p_schedule for update;
  if not found or not private.can_read_chat_room(v_s.room_id, v_uid) then
    raise exception 'not_found';
  end if;
  if v_s.canceled_at is not null or v_s.session_id is not null or v_s.starts_at < now() - interval '30 minutes' then
    raise exception 'schedule_over';
  end if;
  if p_going then
    insert into public.chat_room_live_rsvps (schedule_id, profile_id) values (p_schedule, v_uid)
    on conflict do nothing;
  else
    delete from public.chat_room_live_rsvps where schedule_id = p_schedule and profile_id = v_uid;
  end if;
  select count(*) into v_n from public.chat_room_live_rsvps where schedule_id = p_schedule;
  update public.chat_room_live_schedules set rsvp_count = v_n where id = p_schedule;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 2. Going live: who hears about it
-- ---------------------------------------------------------------------------------

create or replace function public.start_room_live(
  p_room_id   uuid,
  p_sources   jsonb,
  p_recording boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_room     public.chat_rooms;
  v_camera   boolean;
  v_screen   boolean;
  v_mic      boolean;
  v_sources  jsonb;
  v_allowed  boolean;
  v_recent   boolean;
  v_open     uuid;
  v_session  uuid;
  v_msg      uuid;
  v_schedule uuid;
  v_fanout   boolean := false;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_room from public.chat_rooms where id = p_room_id;
  if not found then
    raise exception 'room_not_found';
  end if;
  if v_room.kind = 'main' then
    raise exception 'main_room';
  end if;
  if not private.is_chat_room_owner(p_room_id, v_uid) then
    raise exception 'not_owner';
  end if;
  if p_sources is null or jsonb_typeof(p_sources) <> 'object' then
    raise exception 'invalid_sources';
  end if;
  v_camera := coalesce(p_sources ->> 'camera', 'false') = 'true';
  v_screen := coalesce(p_sources ->> 'screen', 'false') = 'true';
  v_mic := coalesce(p_sources ->> 'mic', 'false') = 'true';
  if not (v_camera or v_screen) then
    raise exception 'invalid_sources';
  end if;
  v_sources := jsonb_build_object('camera', v_camera, 'screen', v_screen, 'mic', v_mic);

  select l.allowed into v_allowed from public.hit_rate_limit('room_live:' || v_uid::text, 5, 3600000) l;
  if not coalesce(v_allowed, true) then
    raise exception 'rate_limited';
  end if;

  -- A room that went live in the last half hour has already told its members.
  select exists (
    select 1 from public.chat_room_live_sessions s
    where s.room_id = p_room_id and s.started_at > now() - interval '30 minutes'
  ) into v_recent;

  -- Whatever is still open here (a crashed earlier session, a double click) ends now.
  for v_open in
    select s.id from public.chat_room_live_sessions s where s.room_id = p_room_id and s.ended_at is null
  loop
    perform private.close_room_live(v_open);
  end loop;

  insert into public.chat_room_live_sessions (room_id, host_id, sources, recording)
  values (p_room_id, v_uid, v_sources, coalesce(p_recording, false))
  returning id into v_session;

  insert into public.chat_room_messages (room_id, sender_id, kind, media_meta)
  values (p_room_id, v_uid, 'live', jsonb_build_object('sessionId', v_session, 'sources', v_sources))
  returning id into v_msg;

  update public.chat_room_live_sessions set message_id = v_msg where id = v_session;

  update public.chat_rooms
     set live_session_id = v_session,
         live_started_at = now(),
         last_message_at = now(),
         last_message_preview = '[live]',
         last_message_sender_id = v_uid
   where id = p_room_id;

  -- The schedule this live keeps (the closest one within the hour around now).
  select s.id into v_schedule
  from public.chat_room_live_schedules s
  where s.room_id = p_room_id and s.canceled_at is null and s.session_id is null
    and s.starts_at between now() - interval '60 minutes' and now() + interval '30 minutes'
  order by abs(extract(epoch from (s.starts_at - now())))
  limit 1;
  if v_schedule is not null then
    update public.chat_room_live_schedules set session_id = v_session where id = v_schedule;
    perform private.refresh_next_live(p_room_id);
  end if;

  if v_room.kind = 'public' then
    select l.allowed into v_fanout from public.hit_rate_limit('room_live_fanout:' || v_uid::text, 1, 7200000) l;
  end if;

  insert into public.profile_notifications (recipient_id, actor_id, type, chat_room_id)
  select r.profile_id, v_uid, 'room_live', p_room_id
  from (
    -- The schedule's RSVPs, always.
    select v.profile_id, 0 as rank
      from public.chat_room_live_rsvps v
     where v_schedule is not null and v.schedule_id = v_schedule
    union all
    -- Members who want lives, unless this room told them in the last half hour.
    (select m.profile_id, 1 as rank
      from public.chat_room_members m
     where not v_recent and m.room_id = p_room_id and m.notify_level = 'all'
     order by m.last_read_at desc nulls last
     limit 200)
    union all
    -- The host's followers, for public rooms, rate-limited per host.
    (select f.follower_id, 2 as rank
      from public.profile_follows f
     where coalesce(v_fanout, false) and f.following_id = v_uid
     order by f.created_at desc
     limit 500)
  ) r
  where r.profile_id <> v_uid
    and not private.chat_room_blocked(r.profile_id, v_uid)
    and not private.chat_room_restricted(p_room_id, r.profile_id, 'ban')
    and (v_room.kind = 'public' or private.is_chat_room_member(p_room_id, r.profile_id))
    and not exists (
      select 1 from public.profile_notifications n
      where n.recipient_id = r.profile_id and n.actor_id = v_uid and n.type = 'room_live'
        and n.read = false and n.created_at > now() - interval '2 hours'
    )
  group by r.profile_id;

  return v_session;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 3. The minute tick (service role; the rooms:tick task)
-- ---------------------------------------------------------------------------------

create or replace function public.rooms_tick()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_closed   integer := 0;
  v_reminded integer := 0;
  v_lapsed   integer := 0;
  v_id       uuid;
  v_s        public.chat_room_live_schedules;
  v_rooms    uuid[] := '{}';
begin
  -- Sessions whose host went quiet more than 90 s ago.
  for v_id in
    select s.id from public.chat_room_live_sessions s
    where s.ended_at is null and s.heartbeat_at < now() - interval '90 seconds'
    limit 200
  loop
    perform private.close_room_live(v_id);
    v_closed := v_closed + 1;
  end loop;

  -- Ten minutes before: tell the RSVPs.
  for v_s in
    select * from public.chat_room_live_schedules s
    where s.canceled_at is null and s.session_id is null and s.reminded_at is null
      and s.starts_at between now() and now() + interval '10 minutes'
    order by s.starts_at
    limit 100
    for update skip locked
  loop
    insert into public.profile_notifications (recipient_id, actor_id, type, chat_room_id)
    select v.profile_id, v_s.host_id, 'room_live_soon', v_s.room_id
    from public.chat_room_live_rsvps v
    where v.schedule_id = v_s.id
      and v.profile_id <> v_s.host_id
      and private.can_read_chat_room(v_s.room_id, v.profile_id)
      and not private.chat_room_blocked(v.profile_id, v_s.host_id);
    update public.chat_room_live_schedules set reminded_at = now() where id = v_s.id;
    v_reminded := v_reminded + 1;
  end loop;

  -- Two hours past its time and never went live: it's off.
  for v_s in
    update public.chat_room_live_schedules s
       set canceled_at = now()
     where s.canceled_at is null and s.session_id is null and s.starts_at < now() - interval '2 hours'
    returning s.*
  loop
    v_rooms := v_rooms || v_s.room_id;
    v_lapsed := v_lapsed + 1;
  end loop;

  -- Cards whose countdown moved on.
  for v_id in
    select distinct r.id from public.chat_rooms r
    where r.id = any (v_rooms)
       or (r.next_live_at is not null and r.next_live_at < now() - interval '30 minutes')
  loop
    perform private.refresh_next_live(v_id);
  end loop;

  return jsonb_build_object('closed', v_closed, 'reminded', v_reminded, 'lapsed', v_lapsed);
end;
$$;

-- ---------------------------------------------------------------------------------
-- 4. Live rooms for Discover
-- ---------------------------------------------------------------------------------

create or replace function public.live_rooms_now(p_limit integer default 12)
returns table (
  room_id         uuid,
  title           text,
  cover_url       text,
  cover_kind      text,
  category        text,
  member_count    integer,
  live_started_at timestamptz,
  host_id         uuid,
  host_username   text,
  host_name       text,
  host_avatar     text
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.title, r.cover_url, r.cover_kind, r.category, r.member_count, s.started_at,
         p.id, p.username, coalesce(p.display_name, p.username), p.avatar_url
  from public.chat_rooms r
  join public.chat_room_live_sessions s
    on s.id = r.live_session_id and s.ended_at is null and s.heartbeat_at > now() - interval '90 seconds'
  join public.profiles p on p.id = s.host_id
  where r.kind = 'public'
    and (
      (select auth.uid()) is null
      or (
        not private.chat_room_blocked(s.host_id, (select auth.uid()))
        and not private.chat_room_restricted(r.id, (select auth.uid()), 'ban')
      )
    )
  order by
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = (select auth.uid()) and f.following_id = s.host_id
    ) desc,
    s.started_at desc
  limit least(greatest(coalesce(p_limit, 12), 1), 30)
$$;

-- ---------------------------------------------------------------------------------
-- 5. The stage: raise a hand, invite, accept
-- ---------------------------------------------------------------------------------

create table if not exists public.chat_room_live_stage (
  session_id uuid not null references public.chat_room_live_sessions (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  room_id    uuid not null references public.chat_rooms (id) on delete cascade,
  state      text not null check (state in ('raised', 'invited', 'on_stage', 'left', 'removed', 'declined')),
  updated_at timestamptz not null default now(),
  primary key (session_id, profile_id)
);

create index if not exists chat_room_live_stage_session_idx
  on public.chat_room_live_stage (session_id, state);
create index if not exists chat_room_live_stage_profile_idx
  on public.chat_room_live_stage (profile_id);

alter table public.chat_room_live_stage enable row level security;

drop policy if exists "The host, the person, and the room see the stage" on public.chat_room_live_stage;
create policy "The host, the person, and the room see the stage"
  on public.chat_room_live_stage for select
  using (
    profile_id = (select auth.uid())
    or exists (
      select 1 from public.chat_room_live_sessions s
      where s.id = session_id and s.host_id = (select auth.uid())
    )
    or (state = 'on_stage' and private.can_read_chat_room(room_id, (select auth.uid())))
  );

revoke all on table public.chat_room_live_stage from anon, authenticated;
grant select on table public.chat_room_live_stage to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_room_live_stage'
     ) then
    alter publication supabase_realtime add table public.chat_room_live_stage;
  end if;
end
$$;

-- The session, if it's on air.
create or replace function private.open_live_session(p_session uuid)
returns public.chat_room_live_sessions
language sql
stable
security definer
set search_path = ''
as $$
  select s.* from public.chat_room_live_sessions s
  where s.id = p_session and s.ended_at is null and s.heartbeat_at > now() - interval '90 seconds'
$$;

create or replace function private.set_stage_state(p_session uuid, p_room uuid, p_profile uuid, p_state text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.chat_room_live_stage (session_id, profile_id, room_id, state)
  values (p_session, p_profile, p_room, p_state)
  on conflict (session_id, profile_id) do update set state = excluded.state, updated_at = now()
$$;

revoke all on function private.set_stage_state(uuid, uuid, uuid, text) from public;

-- A viewer raises (or lowers) a hand. Returns their stage state.
create or replace function public.raise_live_hand(p_session uuid, p_raised boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_s       public.chat_room_live_sessions;
  v_state   text;
  v_allowed boolean;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  v_s := private.open_live_session(p_session);
  if v_s.id is null or not private.can_read_chat_room(v_s.room_id, v_uid) then
    raise exception 'not_live';
  end if;
  if v_s.host_id = v_uid then
    raise exception 'not_allowed';
  end if;
  select state into v_state from public.chat_room_live_stage where session_id = p_session and profile_id = v_uid;
  if v_state in ('invited', 'on_stage') then
    return v_state;
  end if;
  if p_raised then
    if v_state = 'removed' then
      raise exception 'not_allowed';
    end if;
    select l.allowed into v_allowed from public.hit_rate_limit('live_hand:' || v_uid::text, 6, 600000) l;
    if not coalesce(v_allowed, true) then
      raise exception 'rate_limited';
    end if;
    perform private.set_stage_state(p_session, v_s.room_id, v_uid, 'raised');
    return 'raised';
  end if;
  if v_state = 'raised' then
    perform private.set_stage_state(p_session, v_s.room_id, v_uid, 'left');
  end if;
  return coalesce(case when v_state = 'raised' then 'left' else v_state end, 'none');
end;
$$;

-- The host invites someone on stage (at most 3 invited or on stage at once).
create or replace function public.invite_to_live_stage(p_session uuid, p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_s   public.chat_room_live_sessions;
begin
  v_s := private.open_live_session(p_session);
  if v_s.id is null then
    raise exception 'not_live';
  end if;
  if v_s.host_id is distinct from v_uid or p_profile = v_uid then
    raise exception 'not_allowed';
  end if;
  if not private.can_read_chat_room(v_s.room_id, p_profile) or private.chat_room_blocked(v_uid, p_profile) then
    raise exception 'not_found';
  end if;
  perform 1 from public.chat_room_live_sessions where id = p_session for update;
  if (select count(*) from public.chat_room_live_stage
       where session_id = p_session and state in ('invited', 'on_stage') and profile_id <> p_profile) >= 3 then
    raise exception 'stage_full';
  end if;
  perform private.set_stage_state(p_session, v_s.room_id, p_profile, 'invited');
end;
$$;

-- The invitee says yes (on stage) or no.
create or replace function public.respond_live_stage(p_session uuid, p_accept boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_s     public.chat_room_live_sessions;
  v_state text;
begin
  v_s := private.open_live_session(p_session);
  if v_s.id is null then
    raise exception 'not_live';
  end if;
  select state into v_state from public.chat_room_live_stage where session_id = p_session and profile_id = v_uid;
  if v_state is distinct from 'invited' then
    raise exception 'not_invited';
  end if;
  perform private.set_stage_state(p_session, v_s.room_id, v_uid, case when p_accept then 'on_stage' else 'declined' end);
  return case when p_accept then 'on_stage' else 'declined' end;
end;
$$;

-- Off the stage: the host takes someone off ('removed'), or a co-host steps down ('left').
create or replace function public.remove_from_live_stage(p_session uuid, p_profile uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_s     public.chat_room_live_sessions;
  v_state text;
begin
  select * into v_s from public.chat_room_live_sessions where id = p_session;
  if not found then
    raise exception 'not_live';
  end if;
  if v_uid is distinct from v_s.host_id and v_uid is distinct from p_profile then
    raise exception 'not_allowed';
  end if;
  v_state := case when v_uid = p_profile then 'left' else 'removed' end;
  update public.chat_room_live_stage set state = v_state, updated_at = now()
   where session_id = p_session and profile_id = p_profile;
  return v_state;
end;
$$;

-- What the caller is in a session: host | cohost | viewer | none. /live/token mints by it.
create or replace function public.room_live_stage_role(p_session uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_s   public.chat_room_live_sessions;
begin
  v_s := private.open_live_session(p_session);
  if v_uid is null or v_s.id is null then
    return 'none';
  end if;
  if v_s.host_id = v_uid then
    return 'host';
  end if;
  if not private.can_read_chat_room(v_s.room_id, v_uid) then
    return 'none';
  end if;
  if exists (
    select 1 from public.chat_room_live_stage
    where session_id = p_session and profile_id = v_uid and state = 'on_stage'
  ) then
    return 'cohost';
  end if;
  return 'viewer';
end;
$$;

-- ---------------------------------------------------------------------------------
-- 6. Stream reactions over a private topic
-- ---------------------------------------------------------------------------------

-- 'room-live:<uuid>' -> the room id; null for anything else. Never raises (the realtime
-- policy below runs for every topic in the project).
create or replace function private.room_live_topic_room(p_topic text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_topic is null or p_topic not like 'room-live:%' then
    return null;
  end if;
  return substr(p_topic, char_length('room-live:') + 1)::uuid;
exception when others then
  return null;
end;
$$;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'realtime')
     and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'realtime' and c.relname = 'messages') then
    execute 'drop policy if exists "Room readers receive live reactions" on realtime.messages';
    execute $p$
      create policy "Room readers receive live reactions"
        on realtime.messages for select
        to authenticated
        using (
          realtime.messages.extension = 'broadcast'
          and realtime.topic() like 'room-live:%'
          and private.can_read_chat_room(private.room_live_topic_room(realtime.topic()), (select auth.uid()))
        )
    $p$;
  end if;
end
$$;

create or replace function public.send_live_reaction(p_session uuid, p_emoji text, p_count integer default 1)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_s       public.chat_room_live_sessions;
  v_allowed boolean;
  v_count   integer := least(greatest(coalesce(p_count, 1), 1), 10);
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if p_emoji is null or p_emoji not in ('👍', '❤️', '😂', '🔥', '🎉', '😮', '👏', '💯') then
    raise exception 'invalid_emoji';
  end if;
  v_s := private.open_live_session(p_session);
  if v_s.id is null or not private.can_read_chat_room(v_s.room_id, v_uid) then
    return false;
  end if;
  -- Per person: 20 sends (each up to 10 taps) per 10 s.
  select l.allowed into v_allowed from public.hit_rate_limit('live_react:' || v_uid::text, 20, 10000) l;
  if not coalesce(v_allowed, true) then
    return false;
  end if;
  -- Per session, sharded so one hot bucket isn't every viewer's row lock: ~600 sends/s.
  select l.allowed into v_allowed
  from public.hit_rate_limit('live_react_s:' || p_session::text || ':' || (floor(random() * 4))::int::text, 150, 1000) l;
  if not coalesce(v_allowed, true) then
    return false;
  end if;
  begin
    perform realtime.send(
      jsonb_build_object('emoji', p_emoji, 'count', v_count, 'at', floor(extract(epoch from now()) * 1000)::bigint),
      'reaction',
      'room-live:' || v_s.room_id::text,
      true
    );
  exception when others then
    return false;
  end;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 7. Grants
-- ---------------------------------------------------------------------------------

revoke all on function public.schedule_room_live(uuid, text, timestamptz) from public, anon;
revoke all on function public.cancel_room_live_schedule(uuid) from public, anon;
revoke all on function public.set_room_live_rsvp(uuid, boolean) from public, anon;
revoke all on function public.rooms_tick() from public, anon, authenticated;
revoke all on function public.live_rooms_now(integer) from public;
revoke all on function public.raise_live_hand(uuid, boolean) from public, anon;
revoke all on function public.invite_to_live_stage(uuid, uuid) from public, anon;
revoke all on function public.respond_live_stage(uuid, boolean) from public, anon;
revoke all on function public.remove_from_live_stage(uuid, uuid) from public, anon;
revoke all on function public.room_live_stage_role(uuid) from public, anon;
revoke all on function public.send_live_reaction(uuid, text, integer) from public, anon;

grant execute on function public.schedule_room_live(uuid, text, timestamptz) to authenticated;
grant execute on function public.cancel_room_live_schedule(uuid) to authenticated;
grant execute on function public.set_room_live_rsvp(uuid, boolean) to authenticated;
grant execute on function public.rooms_tick() to service_role;
-- Discover is browsable signed out.
grant execute on function public.live_rooms_now(integer) to anon, authenticated;
grant execute on function public.raise_live_hand(uuid, boolean) to authenticated;
grant execute on function public.invite_to_live_stage(uuid, uuid) to authenticated;
grant execute on function public.respond_live_stage(uuid, boolean) to authenticated;
grant execute on function public.remove_from_live_stage(uuid, uuid) to authenticated;
grant execute on function public.room_live_stage_role(uuid) to authenticated;
grant execute on function public.send_live_reaction(uuid, text, integer) to authenticated;
