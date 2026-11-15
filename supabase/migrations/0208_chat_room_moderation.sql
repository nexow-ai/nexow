-- Moderation for community rooms: moderators, mutes, bans, kicks, deleting anyone's
-- message, pinned messages, per-room slow mode, and reports about rooms and their messages.
--
-- Who may act:
--   - Ranks: owner (3) > moderator (2) > member (1). In Main, which has no owner and no member
--     rows, official accounts (profiles.is_official, server-managed since 0178) are staff and
--     rank 3; everyone else ranks 1.
--   - An action on a person needs the actor to OUTRANK them (private.chat_room_outranks):
--     nobody acts on the owner, a moderator can't act on another moderator, and nobody acts
--     on themself.
--   - Ownership stays chat_room_members.role = 'owner', one per room (a partial unique
--     index). When the owner leaves, private.chat_room_promote_owner now hands the room to a
--     moderator before falling back to the longest-standing member.
--
-- How restrictions work:
--   - A ban DELETES the member row and records the ban; join_public_room and
--     add_private_room_member refuse a banned profile. Every existing policy built on
--     private.is_chat_room_member therefore cuts access with no change to the message
--     read policy (the hot path).
--   - A mute keeps membership; send_chat_message refuses the muted. Main can't ban (it has no
--     member rows) — staff mute there instead.
--   - Restrictions can expire; an expired row is simply ignored.
--
-- Every write goes through the SECURITY DEFINER RPCs below, each logged in
-- chat_room_mod_log, which moderators can read. Clients read restrictions (their own, or
-- all as a moderator) and the log; they write neither.
--
-- Reports: community_reports (0043) learns two targets, a room and a room message. Users file
-- them through report_chat_room_content (which checks they can see what they report);
-- moderators see counts and reasons — never who reported — through chat_room_open_reports.
--
-- Signatures of existing RPCs are unchanged (send_chat_message, delete_chat_message,
-- join_public_room, add_private_room_member, room_live_status): sibling branches on the
-- shared database keep calling them.
--
-- NOTE: no block comments in this file — Postgres nests them (see 0204).

-- ---------------------------------------------------------------------------------
-- 1. Roles: owner | moderator | member, one owner per room
-- ---------------------------------------------------------------------------------

-- 0121 declared the CHECK inline (auto-named); drop whichever role CHECK exists.
do $$
declare
  v_name text;
begin
  for v_name in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.chat_room_members'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%role%'
  loop
    execute format('alter table public.chat_room_members drop constraint %I', v_name);
  end loop;
end
$$;

alter table public.chat_room_members
  add constraint chat_room_members_role_check check (role in ('owner', 'moderator', 'member'));

-- Should a room ever have collected two owners, keep the longest-standing one.
update public.chat_room_members m
   set role = 'member'
 where m.role = 'owner'
   and exists (
     select 1 from public.chat_room_members o
      where o.room_id = m.room_id
        and o.role = 'owner'
        and (o.joined_at, o.profile_id) < (m.joined_at, m.profile_id)
   );

create unique index if not exists chat_room_members_one_owner
  on public.chat_room_members (room_id) where role = 'owner';

-- The owner left: hand the room to a moderator first, then the longest-standing member.
create or replace function private.chat_room_promote_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next uuid;
begin
  if old.role <> 'owner' then
    return null;
  end if;
  if exists (select 1 from public.chat_room_members where room_id = old.room_id and role = 'owner') then
    return null;
  end if;

  select profile_id into v_next
  from public.chat_room_members
  where room_id = old.room_id
  order by (role = 'moderator') desc, joined_at asc
  limit 1;

  if v_next is not null then
    update public.chat_room_members
    set role = 'owner'
    where room_id = old.room_id and profile_id = v_next;
  end if;

  return null;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 2. Restrictions, the mod log, and the new columns
-- ---------------------------------------------------------------------------------

create table if not exists public.chat_room_restrictions (
  room_id    uuid not null references public.chat_rooms (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  kind       text not null check (kind in ('mute', 'ban')),
  reason     text,
  expires_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (room_id, profile_id, kind),
  constraint chat_room_restrictions_reason_len check (reason is null or char_length(reason) <= 280)
);

create index if not exists chat_room_restrictions_profile_idx
  on public.chat_room_restrictions (profile_id);

create table if not exists public.chat_room_mod_log (
  id                uuid primary key default gen_random_uuid(),
  room_id           uuid not null references public.chat_rooms (id) on delete cascade,
  actor_id          uuid references public.profiles (id) on delete set null,
  action            text not null check (action in (
                      'delete_message', 'pin', 'unpin', 'mute', 'unmute', 'ban', 'unban', 'kick',
                      'role', 'transfer', 'slow_mode', 'dismiss_reports'
                    )),
  target_profile_id uuid references public.profiles (id) on delete set null,
  target_message_id uuid references public.chat_room_messages (id) on delete set null,
  detail            jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now(),
  constraint chat_room_mod_log_detail_shape check (jsonb_typeof(detail) = 'object' and char_length(detail::text) <= 2000)
);

create index if not exists chat_room_mod_log_room_idx
  on public.chat_room_mod_log (room_id, created_at desc);

alter table public.chat_rooms
  add column if not exists slow_mode_seconds integer not null default 0;
alter table public.chat_rooms
  drop constraint if exists chat_rooms_slow_mode_range;
alter table public.chat_rooms
  add constraint chat_rooms_slow_mode_range check (slow_mode_seconds between 0 and 21600);

alter table public.chat_room_messages
  add column if not exists deleted_by uuid references public.profiles (id) on delete set null,
  add column if not exists pinned_at  timestamptz,
  add column if not exists pinned_by  uuid references public.profiles (id) on delete set null;

create index if not exists chat_room_messages_pinned_idx
  on public.chat_room_messages (room_id, pinned_at desc) where pinned_at is not null;

-- ---------------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------------

create or replace function private.is_main_room_staff(p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.is_official from public.profiles p where p.id = p_profile), false)
$$;

create or replace function private.chat_room_rank(p_room uuid, p_profile uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_profile is null then 0
    when exists (select 1 from public.chat_rooms r where r.id = p_room and r.kind = 'main')
      then case when private.is_main_room_staff(p_profile) then 3 else 1 end
    else coalesce((
      select case m.role when 'owner' then 3 when 'moderator' then 2 else 1 end
      from public.chat_room_members m
      where m.room_id = p_room and m.profile_id = p_profile
    ), 1)
  end
$$;

create or replace function private.can_moderate_chat_room(p_room uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.chat_room_rank(p_room, p_profile) >= 2
$$;

create or replace function private.chat_room_outranks(p_room uuid, p_actor uuid, p_target uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_actor is not null
     and p_target is not null
     and p_actor <> p_target
     and private.chat_room_rank(p_room, p_actor) >= 2
     and private.chat_room_rank(p_room, p_actor) > private.chat_room_rank(p_room, p_target)
$$;

create or replace function private.chat_room_restricted(p_room uuid, p_profile uuid, p_kind text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.chat_room_restrictions x
    where x.room_id = p_room
      and x.profile_id = p_profile
      and x.kind = p_kind
      and (x.expires_at is null or x.expires_at > now())
  )
$$;

-- Who may read a room: signed in, not banned, and Main / public or a member. (Later
-- migrations authorize realtime topics and live features with it.)
create or replace function private.can_read_chat_room(p_room uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_profile is not null
     and not private.chat_room_restricted(p_room, p_profile, 'ban')
     and exists (
       select 1 from public.chat_rooms r
       where r.id = p_room
         and (r.kind in ('main', 'public') or private.is_chat_room_member(r.id, p_profile))
     )
$$;

-- What a room's card shows for a message (the client names the bracketed tokens).
create or replace function private.chat_room_preview(p_kind text, p_body text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_kind in ('text', 'sticker') then left(p_body, 140) else '[' || p_kind || ']' end
$$;

-- After a delete: the card shows the newest message still standing (or nothing).
create or replace function private.chat_room_refresh_preview(p_room uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind   text;
  v_body   text;
  v_sender uuid;
begin
  select m.kind, m.body, m.sender_id into v_kind, v_body, v_sender
  from public.chat_room_messages m
  where m.room_id = p_room and m.deleted_at is null
  order by m.created_at desc
  limit 1;

  update public.chat_rooms
     set last_message_preview = case when v_kind is null then null else private.chat_room_preview(v_kind, v_body) end,
         last_message_sender_id = v_sender
   where id = p_room;
end;
$$;

create or replace function private.chat_room_log(
  p_room    uuid,
  p_actor   uuid,
  p_action  text,
  p_target  uuid default null,
  p_message uuid default null,
  p_detail  jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.chat_room_mod_log (room_id, actor_id, action, target_profile_id, target_message_id, detail)
  values (p_room, p_actor, p_action, p_target, p_message, coalesce(p_detail, '{}'::jsonb))
$$;

revoke all on function private.chat_room_refresh_preview(uuid) from public;
revoke all on function private.chat_room_log(uuid, uuid, text, uuid, uuid, jsonb) from public;

-- ---------------------------------------------------------------------------------
-- 4. RLS for the new tables (read-only for clients)
-- ---------------------------------------------------------------------------------

alter table public.chat_room_restrictions enable row level security;
alter table public.chat_room_mod_log enable row level security;

drop policy if exists "Moderators and the restricted read restrictions" on public.chat_room_restrictions;
create policy "Moderators and the restricted read restrictions"
  on public.chat_room_restrictions for select
  using (
    profile_id = (select auth.uid())
    or private.can_moderate_chat_room(room_id, (select auth.uid()))
  );

drop policy if exists "Moderators read the mod log" on public.chat_room_mod_log;
create policy "Moderators read the mod log"
  on public.chat_room_mod_log for select
  using (private.can_moderate_chat_room(room_id, (select auth.uid())));

revoke all on table public.chat_room_restrictions, public.chat_room_mod_log from anon, authenticated;
grant select on table public.chat_room_restrictions, public.chat_room_mod_log to authenticated;

-- ---------------------------------------------------------------------------------
-- 5. Reports about rooms and room messages
-- ---------------------------------------------------------------------------------

alter table public.community_reports
  add column if not exists chat_room_id uuid references public.chat_rooms (id) on delete cascade,
  add column if not exists chat_room_message_id uuid references public.chat_room_messages (id) on delete cascade;

do $$
declare
  v_name text;
begin
  for v_name in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.community_reports'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%target_kind = ANY%'
  loop
    execute format('alter table public.community_reports drop constraint %I', v_name);
  end loop;
end
$$;

alter table public.community_reports
  add constraint community_reports_target_kind_check
  check (target_kind in ('post', 'comment', 'profile', 'room', 'room_message'));

alter table public.community_reports drop constraint if exists community_reports_target;
alter table public.community_reports
  add constraint community_reports_target check (
    (target_kind = 'post' and post_id is not null and comment_id is null and profile_id is null
      and chat_room_id is null and chat_room_message_id is null)
    or (target_kind = 'comment' and comment_id is not null and post_id is null and profile_id is null
      and chat_room_id is null and chat_room_message_id is null)
    or (target_kind = 'profile' and profile_id is not null and post_id is null and comment_id is null
      and chat_room_id is null and chat_room_message_id is null)
    or (target_kind = 'room' and chat_room_id is not null and chat_room_message_id is null
      and post_id is null and comment_id is null and profile_id is null)
    or (target_kind = 'room_message' and chat_room_message_id is not null and chat_room_id is not null
      and post_id is null and comment_id is null and profile_id is null)
  );

create unique index if not exists community_reports_room_once_idx
  on public.community_reports (reporter_id, chat_room_id) where target_kind = 'room';
create unique index if not exists community_reports_room_message_once_idx
  on public.community_reports (reporter_id, chat_room_message_id) where chat_room_message_id is not null;
create index if not exists community_reports_room_message_open_idx
  on public.community_reports (chat_room_id, status) where chat_room_id is not null;

-- Room reports only through report_chat_room_content (which checks the reporter can see
-- what they report); the direct insert keeps its three original targets.
drop policy if exists "Users create their own reports" on public.community_reports;
create policy "Users create their own reports"
  on public.community_reports for insert
  with check (
    (select auth.uid()) = reporter_id
    and target_kind in ('post', 'comment', 'profile')
  );

-- ---------------------------------------------------------------------------------
-- 6. Existing RPCs, same signatures
-- ---------------------------------------------------------------------------------

create or replace function public.send_chat_message(
  p_room       uuid,
  p_kind       text,
  p_body       text default null,
  p_media_url  text default null,
  p_media_meta jsonb default null
)
returns public.chat_room_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sender  uuid := auth.uid();
  v_body    text := nullif(btrim(coalesce(p_body, '')), '');
  v_row     public.chat_room_messages;
  v_slow    integer;
  v_allowed boolean;
  v_reset   timestamptz;
begin
  if v_sender is null then
    raise exception 'not_signed_in';
  end if;
  if not private.is_chat_room_member(p_room, v_sender) then
    raise exception 'not_a_member';
  end if;
  if p_kind not in ('text', 'image', 'video', 'gif', 'sticker') then
    raise exception 'invalid_kind';
  end if;
  if p_kind in ('text', 'sticker') and v_body is null then
    raise exception 'empty_body';
  end if;
  if p_kind in ('image', 'video', 'gif') and p_media_url is null then
    raise exception 'missing_media';
  end if;
  if private.chat_room_restricted(p_room, v_sender, 'mute') then
    raise exception 'muted';
  end if;

  -- Slow mode: one message per window per person; the room's moderators (and Main's staff)
  -- are exempt. The window is part of the bucket, so changing it starts fresh.
  select r.slow_mode_seconds into v_slow from public.chat_rooms r where r.id = p_room;
  if coalesce(v_slow, 0) > 0 and private.chat_room_rank(p_room, v_sender) < 2 then
    select l.allowed, l.reset_at into v_allowed, v_reset
    from public.hit_rate_limit('room_slow:' || p_room::text || ':' || v_slow::text || ':' || v_sender::text, 1, v_slow * 1000) l;
    if not coalesce(v_allowed, true) then
      raise exception 'slow_mode' using detail = coalesce(to_char(v_reset at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '');
    end if;
  end if;

  insert into public.chat_room_messages (room_id, sender_id, kind, body, media_url, media_meta)
  values (p_room, v_sender, p_kind, v_body, p_media_url, p_media_meta)
  returning * into v_row;

  update public.chat_rooms
  set last_message_at = now(),
      last_message_preview = private.chat_room_preview(p_kind, v_body),
      last_message_sender_id = v_sender
  where id = p_room;

  return v_row;
end;
$$;

-- The sender, or a moderator who outranks them. A moderator's delete closes the message's
-- open reports and is logged; any delete unpins and refreshes the room card.
create or replace function public.delete_chat_message(p_message uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_msg    public.chat_room_messages;
  v_by_mod boolean;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  select * into v_msg from public.chat_room_messages where id = p_message for update;
  if not found or v_msg.deleted_at is not null then
    raise exception 'not_found';
  end if;

  if v_msg.sender_id = v_uid then
    v_by_mod := false;
  elsif private.chat_room_outranks(v_msg.room_id, v_uid, v_msg.sender_id) then
    v_by_mod := true;
  else
    raise exception 'not_found';
  end if;

  -- The card of a live session that's still on air stays (it's how people find it).
  if v_msg.kind = 'live' and exists (
    select 1 from public.chat_room_live_sessions s where s.message_id = v_msg.id and s.ended_at is null
  ) then
    raise exception 'live_open';
  end if;

  update public.chat_room_messages
     set body = null, media_url = null, media_meta = null,
         deleted_at = now(), deleted_by = v_uid,
         pinned_at = null, pinned_by = null
   where id = p_message;

  perform private.chat_room_refresh_preview(v_msg.room_id);

  if v_by_mod then
    update public.community_reports
       set status = 'actioned'
     where chat_room_message_id = p_message and status = 'open';
    perform private.chat_room_log(v_msg.room_id, v_uid, 'delete_message', v_msg.sender_id, v_msg.id,
      jsonb_build_object('kind', v_msg.kind));
  end if;
end;
$$;

create or replace function public.join_public_room(p_room uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_kind text;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  select kind into v_kind from public.chat_rooms where id = p_room;
  if v_kind is null then
    raise exception 'room_not_found';
  end if;
  if v_kind <> 'public' then
    raise exception 'not_a_public_room';
  end if;
  if private.chat_room_restricted(p_room, v_uid, 'ban') then
    raise exception 'banned';
  end if;

  insert into public.chat_room_members (room_id, profile_id, added_by, last_read_at)
  values (p_room, v_uid, v_uid, now())
  on conflict (room_id, profile_id) do nothing;
end;
$$;

create or replace function public.add_private_room_member(p_room uuid, p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_adder uuid := auth.uid();
  v_kind  text;
  v_count integer;
begin
  if v_adder is null then
    raise exception 'not_signed_in';
  end if;
  if p_profile = v_adder then
    raise exception 'invalid_member';
  end if;

  select kind into v_kind from public.chat_rooms where id = p_room;
  if v_kind is null then
    raise exception 'room_not_found';
  end if;
  if v_kind <> 'private' then
    raise exception 'not_a_private_room';
  end if;
  if not private.is_chat_room_member(p_room, v_adder) then
    raise exception 'not_a_member';
  end if;
  if not public.are_friends(v_adder, p_profile) then
    raise exception 'not_a_friend';
  end if;
  if private.chat_room_restricted(p_room, p_profile, 'ban') then
    raise exception 'banned';
  end if;

  select count(*) into v_count from public.chat_room_members where room_id = p_room;
  if v_count >= 50 then
    raise exception 'too_many_members';
  end if;

  insert into public.chat_room_members (room_id, profile_id, added_by)
  values (p_room, p_profile, v_adder)
  on conflict (room_id, profile_id) do nothing;
end;
$$;

-- A banned viewer can't watch a public room's live session either.
create or replace function public.room_live_status(p_room_id uuid)
returns table (
  session_id uuid,
  host_id    uuid,
  started_at timestamptz,
  sources    jsonb,
  recording  boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_s    public.chat_room_live_sessions;
begin
  if not private.can_read_chat_room(p_room_id, v_uid) then
    return;
  end if;
  select * into v_s from public.chat_room_live_sessions s
   where s.room_id = p_room_id and s.ended_at is null
   limit 1;
  if not found then
    return;
  end if;
  if v_s.heartbeat_at < now() - interval '90 seconds' then
    perform private.close_room_live(v_s.id);
    return;
  end if;
  return query select v_s.id, v_s.host_id, v_s.started_at, v_s.sources, v_s.recording;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 7. New RPCs
-- ---------------------------------------------------------------------------------

-- Pin or unpin a message (moderators; at most 5 pinned per room).
create or replace function public.set_chat_message_pinned(p_message uuid, p_pinned boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_msg public.chat_room_messages;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_msg from public.chat_room_messages where id = p_message;
  if not found or v_msg.deleted_at is not null then
    raise exception 'not_found';
  end if;
  if not private.can_moderate_chat_room(v_msg.room_id, v_uid) then
    raise exception 'not_allowed';
  end if;

  -- Serialize pins per room so two moderators can't both take the fifth slot.
  perform 1 from public.chat_rooms where id = v_msg.room_id for update;

  if p_pinned then
    if v_msg.pinned_at is not null then
      return true;
    end if;
    if (select count(*) from public.chat_room_messages
         where room_id = v_msg.room_id and pinned_at is not null and deleted_at is null) >= 5 then
      raise exception 'pin_limit';
    end if;
    update public.chat_room_messages set pinned_at = now(), pinned_by = v_uid where id = p_message;
    perform private.chat_room_log(v_msg.room_id, v_uid, 'pin', v_msg.sender_id, v_msg.id);
  else
    if v_msg.pinned_at is null then
      return false;
    end if;
    update public.chat_room_messages set pinned_at = null, pinned_by = null where id = p_message;
    perform private.chat_room_log(v_msg.room_id, v_uid, 'unpin', v_msg.sender_id, v_msg.id);
  end if;
  return p_pinned;
end;
$$;

-- The owner names or un-names moderators (at most 10 per room).
create or replace function public.set_chat_room_member_role(p_room uuid, p_profile uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_current text;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if p_role not in ('moderator', 'member') then
    raise exception 'invalid_role';
  end if;
  if not private.is_chat_room_owner(p_room, v_uid) then
    raise exception 'not_owner';
  end if;

  perform 1 from public.chat_rooms where id = p_room for update;
  select role into v_current from public.chat_room_members where room_id = p_room and profile_id = p_profile;
  if v_current is null then
    raise exception 'not_a_member';
  end if;
  if v_current = 'owner' then
    raise exception 'not_allowed';
  end if;
  if v_current = p_role then
    return;
  end if;
  if p_role = 'moderator' and (
    select count(*) from public.chat_room_members where room_id = p_room and role = 'moderator'
  ) >= 10 then
    raise exception 'too_many_moderators';
  end if;

  update public.chat_room_members set role = p_role where room_id = p_room and profile_id = p_profile;
  perform private.chat_room_log(p_room, v_uid, 'role', p_profile, null, jsonb_build_object('role', p_role));
end;
$$;

-- Hand the room to another member; the previous owner stays on as a moderator.
create or replace function public.transfer_chat_room_ownership(p_room uuid, p_profile uuid)
returns void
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
  if not private.is_chat_room_owner(p_room, v_uid) then
    raise exception 'not_owner';
  end if;
  if p_profile = v_uid then
    return;
  end if;
  if not exists (select 1 from public.chat_room_members where room_id = p_room and profile_id = p_profile) then
    raise exception 'not_a_member';
  end if;

  perform 1 from public.chat_rooms where id = p_room for update;
  -- Demote first: one owner per room (chat_room_members_one_owner).
  update public.chat_room_members set role = 'moderator' where room_id = p_room and profile_id = v_uid;
  update public.chat_room_members set role = 'owner' where room_id = p_room and profile_id = p_profile;
  perform private.chat_room_log(p_room, v_uid, 'transfer', p_profile);
end;
$$;

-- Mute someone the moderator outranks: for p_minutes (1 to 43200, 30 days), or until lifted.
create or replace function public.mute_chat_room_member(
  p_room    uuid,
  p_profile uuid,
  p_minutes integer default null,
  p_reason  text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_until timestamptz;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not private.chat_room_outranks(p_room, v_uid, p_profile) then
    raise exception 'not_allowed';
  end if;
  if p_minutes is not null and (p_minutes < 1 or p_minutes > 43200) then
    raise exception 'invalid_duration';
  end if;
  v_until := case when p_minutes is null then null else now() + make_interval(mins => p_minutes) end;

  insert into public.chat_room_restrictions (room_id, profile_id, kind, reason, expires_at, created_by)
  values (p_room, p_profile, 'mute', nullif(left(btrim(coalesce(p_reason, '')), 280), ''), v_until, v_uid)
  on conflict (room_id, profile_id, kind) do update
    set reason = excluded.reason, expires_at = excluded.expires_at,
        created_by = excluded.created_by, created_at = now();
  perform private.chat_room_log(p_room, v_uid, 'mute', p_profile, null,
    jsonb_build_object('minutes', p_minutes));
end;
$$;

create or replace function public.unmute_chat_room_member(p_room uuid, p_profile uuid)
returns void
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
  if not private.chat_room_outranks(p_room, v_uid, p_profile) then
    raise exception 'not_allowed';
  end if;
  delete from public.chat_room_restrictions where room_id = p_room and profile_id = p_profile and kind = 'mute';
  if found then
    perform private.chat_room_log(p_room, v_uid, 'unmute', p_profile);
  end if;
end;
$$;

-- Ban: out of the room, and kept out (for p_days, 1 to 365, or until lifted). Not in Main.
create or replace function public.ban_chat_room_member(
  p_room    uuid,
  p_profile uuid,
  p_reason  text default null,
  p_days    integer default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_kind text;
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
  if not private.chat_room_outranks(p_room, v_uid, p_profile) then
    raise exception 'not_allowed';
  end if;
  if p_days is not null and (p_days < 1 or p_days > 365) then
    raise exception 'invalid_duration';
  end if;

  insert into public.chat_room_restrictions (room_id, profile_id, kind, reason, expires_at, created_by)
  values (p_room, p_profile, 'ban', nullif(left(btrim(coalesce(p_reason, '')), 280),
          ''), case when p_days is null then null else now() + make_interval(days => p_days) end, v_uid)
  on conflict (room_id, profile_id, kind) do update
    set reason = excluded.reason, expires_at = excluded.expires_at,
        created_by = excluded.created_by, created_at = now();
  delete from public.chat_room_members where room_id = p_room and profile_id = p_profile;
  perform private.chat_room_log(p_room, v_uid, 'ban', p_profile, null, jsonb_build_object('days', p_days));
end;
$$;

create or replace function public.unban_chat_room_member(p_room uuid, p_profile uuid)
returns void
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
  if not private.can_moderate_chat_room(p_room, v_uid) then
    raise exception 'not_allowed';
  end if;
  delete from public.chat_room_restrictions where room_id = p_room and profile_id = p_profile and kind = 'ban';
  if found then
    perform private.chat_room_log(p_room, v_uid, 'unban', p_profile);
  end if;
end;
$$;

-- Remove someone (they may come back: public rooms let anyone re-join; private ones need an
-- add or an invite). The owner can still remove members directly (0121's policy); this is
-- the moderator's way, and the logged one.
create or replace function public.kick_chat_room_member(p_room uuid, p_profile uuid)
returns void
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
  if exists (select 1 from public.chat_rooms where id = p_room and kind = 'main') then
    raise exception 'main_room';
  end if;
  if not private.chat_room_outranks(p_room, v_uid, p_profile) then
    raise exception 'not_allowed';
  end if;
  delete from public.chat_room_members where room_id = p_room and profile_id = p_profile;
  if found then
    perform private.chat_room_log(p_room, v_uid, 'kick', p_profile);
  end if;
end;
$$;

create or replace function public.set_chat_room_slow_mode(p_room uuid, p_seconds integer)
returns void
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
  if not private.can_moderate_chat_room(p_room, v_uid) then
    raise exception 'not_allowed';
  end if;
  if p_seconds not in (0, 5, 10, 30, 60, 300, 900, 3600) then
    raise exception 'invalid_duration';
  end if;
  update public.chat_rooms set slow_mode_seconds = p_seconds where id = p_room;
  perform private.chat_room_log(p_room, v_uid, 'slow_mode', null, null, jsonb_build_object('seconds', p_seconds));
end;
$$;

-- Report a room, or one of its messages, that the reporter can see.
create or replace function public.report_chat_room_content(
  p_room    uuid,
  p_message uuid default null,
  p_reason  text default 'other',
  p_detail  text default null
)
returns void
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
  if p_reason not in ('spam', 'harassment', 'illegal', 'sexual', 'other') then
    raise exception 'invalid_reason';
  end if;

  if p_message is null then
    if not exists (
      select 1 from public.chat_rooms r
      where r.id = p_room and r.kind <> 'main'
        and (r.kind = 'public' or private.is_chat_room_member(r.id, v_uid))
    ) then
      raise exception 'not_found';
    end if;
  else
    if not private.is_chat_room_member(p_room, v_uid) or not exists (
      select 1 from public.chat_room_messages m
      where m.id = p_message and m.room_id = p_room and m.deleted_at is null and m.sender_id <> v_uid
    ) then
      raise exception 'not_found';
    end if;
  end if;

  begin
    insert into public.community_reports (reporter_id, target_kind, chat_room_id, chat_room_message_id, reason, detail)
    values (v_uid, case when p_message is null then 'room' else 'room_message' end, p_room, p_message,
            p_reason, nullif(left(btrim(coalesce(p_detail, '')), 1000), ''));
  exception when unique_violation then
    raise exception 'duplicate';
  end;
end;
$$;

-- What's been reported in a room: per message (null = the room itself), how many open
-- reports and for what — never who filed them.
create or replace function public.chat_room_open_reports(p_room uuid)
returns table (
  message_id       uuid,
  report_count     integer,
  reasons          text[],
  last_reported_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_moderate_chat_room(p_room, auth.uid()) then
    return;
  end if;
  return query
    select r.chat_room_message_id,
           count(*)::integer,
           array_agg(distinct r.reason order by r.reason),
           max(r.created_at)
    from public.community_reports r
    where r.chat_room_id = p_room and r.status = 'open'
    group by r.chat_room_message_id
    order by max(r.created_at) desc
    limit 100;
end;
$$;

create or replace function public.dismiss_chat_room_reports(p_room uuid, p_message uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_n   integer;
begin
  if not private.can_moderate_chat_room(p_room, v_uid) then
    raise exception 'not_allowed';
  end if;
  update public.community_reports
     set status = 'dismissed'
   where chat_room_id = p_room
     and status = 'open'
     and chat_room_message_id is not distinct from p_message;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    perform private.chat_room_log(p_room, v_uid, 'dismiss_reports', null, p_message, jsonb_build_object('count', v_n));
  end if;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 8. Grants
-- ---------------------------------------------------------------------------------

revoke all on function public.set_chat_message_pinned(uuid, boolean) from public, anon;
revoke all on function public.set_chat_room_member_role(uuid, uuid, text) from public, anon;
revoke all on function public.transfer_chat_room_ownership(uuid, uuid) from public, anon;
revoke all on function public.mute_chat_room_member(uuid, uuid, integer, text) from public, anon;
revoke all on function public.unmute_chat_room_member(uuid, uuid) from public, anon;
revoke all on function public.ban_chat_room_member(uuid, uuid, text, integer) from public, anon;
revoke all on function public.unban_chat_room_member(uuid, uuid) from public, anon;
revoke all on function public.kick_chat_room_member(uuid, uuid) from public, anon;
revoke all on function public.set_chat_room_slow_mode(uuid, integer) from public, anon;
revoke all on function public.report_chat_room_content(uuid, uuid, text, text) from public, anon;
revoke all on function public.chat_room_open_reports(uuid) from public, anon;
revoke all on function public.dismiss_chat_room_reports(uuid, uuid) from public, anon;

grant execute on function public.set_chat_message_pinned(uuid, boolean) to authenticated;
grant execute on function public.set_chat_room_member_role(uuid, uuid, text) to authenticated;
grant execute on function public.transfer_chat_room_ownership(uuid, uuid) to authenticated;
grant execute on function public.mute_chat_room_member(uuid, uuid, integer, text) to authenticated;
grant execute on function public.unmute_chat_room_member(uuid, uuid) to authenticated;
grant execute on function public.ban_chat_room_member(uuid, uuid, text, integer) to authenticated;
grant execute on function public.unban_chat_room_member(uuid, uuid) to authenticated;
grant execute on function public.kick_chat_room_member(uuid, uuid) to authenticated;
grant execute on function public.set_chat_room_slow_mode(uuid, integer) to authenticated;
grant execute on function public.report_chat_room_content(uuid, uuid, text, text) to authenticated;
grant execute on function public.chat_room_open_reports(uuid) to authenticated;
grant execute on function public.dismiss_chat_room_reports(uuid, uuid) to authenticated;
