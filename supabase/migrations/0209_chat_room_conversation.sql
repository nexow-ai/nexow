-- Conversation in community rooms: reactions, replies, editing your own messages, and
-- @mentions and replies that notify — with a per-member say in how much a room may notify.
--
-- Reactions:
--   - One row per (message, user, emoji) in chat_room_message_reactions. Clients insert and
--     delete their own rows directly; RLS checks the room and the mute.
--   - The table is deliberately NOT in the realtime publication: with RLS on, a DELETE event
--     carries only the primary key and can't be filtered or authorized per subscriber.
--     Instead a trigger keeps chat_room_messages.reaction_counts ({emoji: n}), which rides the
--     message UPDATE stream every open thread already listens to. Who reacted is fetched on
--     demand.
--   - Caps: 3 emoji per person per message, 20 distinct emoji per message, plus the usual
--     community rate guard.
--
-- Replies and mentions:
--   - A reply names its parent (reply_to_id), which must be in the same room, still standing,
--     and not across a block.
--   - send_chat_message gains p_reply_to. It's DROP + CREATE: the new parameter is defaulted,
--     so every existing named call (sibling branches, older clients) resolves to the new
--     function.
--   - The parent's author gets `room_reply`; @username in a text message gets `room_mention`,
--     only for people who can read the room (in Main, only people who posted there in the
--     last 30 days — Main is everyone, and an @ shouldn't reach strangers), never across a
--     block, at most 10 names a message, and at most 30 mention notifications an hour per
--     sender.
--   - Editing (edit_chat_message, the sender's own text, within 15 minutes) notifies only
--     names that weren't in the message before.
--
-- notify_level (all | mentions | none) on chat_room_members: 'none' silences a room for that
-- member — no mention, reply or live notifications from it ('mentions' keeps the first two).
--
-- The notification type list is rewritten whole (house rule): 0205's list plus room_mention,
-- room_reply and room_live_soon (the last is used by 0211's scheduled lives).
--
-- NOTE: no block comments in this file — Postgres nests them (see 0204).

-- ---------------------------------------------------------------------------------
-- 1. Message columns
-- ---------------------------------------------------------------------------------

alter table public.chat_room_messages
  add column if not exists reply_to_id     uuid references public.chat_room_messages (id) on delete set null,
  add column if not exists edited_at       timestamptz,
  add column if not exists reaction_counts jsonb not null default '{}'::jsonb;

alter table public.chat_room_messages drop constraint if exists chat_room_messages_reaction_counts_shape;
alter table public.chat_room_messages
  add constraint chat_room_messages_reaction_counts_shape
  check (jsonb_typeof(reaction_counts) = 'object' and char_length(reaction_counts::text) <= 2000);

-- Without it, deleting a room (cascading its messages) scans the table once per message to
-- null the replies that point at it.
create index if not exists chat_room_messages_reply_to_idx
  on public.chat_room_messages (reply_to_id) where reply_to_id is not null;

-- Either of two people blocks the other.
create or replace function private.chat_room_blocked(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profile_blocks b
    where (b.blocker_id = p_a and b.blocked_id = p_b) or (b.blocker_id = p_b and b.blocked_id = p_a)
  )
$$;

-- ---------------------------------------------------------------------------------
-- 2. Reactions
-- ---------------------------------------------------------------------------------

create table if not exists public.chat_room_message_reactions (
  message_id uuid not null references public.chat_room_messages (id) on delete cascade,
  room_id    uuid not null references public.chat_rooms (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  emoji      text not null,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji),
  constraint chat_room_message_reactions_emoji_len check (char_length(emoji) between 1 and 16)
);

create index if not exists chat_room_message_reactions_room_idx
  on public.chat_room_message_reactions (room_id);
create index if not exists chat_room_message_reactions_user_idx
  on public.chat_room_message_reactions (user_id);

-- room_id is the message's, whatever the client sent; and the caps.
create or replace function private.chat_room_reaction_before()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room uuid;
begin
  select m.room_id into v_room from public.chat_room_messages m where m.id = new.message_id;
  if v_room is null then
    raise exception 'not_found';
  end if;
  new.room_id := v_room;

  if (select count(*) from public.chat_room_message_reactions r
       where r.message_id = new.message_id and r.user_id = new.user_id) >= 3 then
    raise exception 'reaction_limit';
  end if;
  if not exists (
    select 1 from public.chat_room_message_reactions r where r.message_id = new.message_id and r.emoji = new.emoji
  ) and (
    select count(distinct r.emoji) from public.chat_room_message_reactions r where r.message_id = new.message_id
  ) >= 20 then
    raise exception 'reaction_limit';
  end if;
  return new;
end;
$$;

drop trigger if exists chat_room_message_reactions_before on public.chat_room_message_reactions;
create trigger chat_room_message_reactions_before
  before insert on public.chat_room_message_reactions
  for each row execute procedure private.chat_room_reaction_before();

-- Keep the message's {emoji: count} in step.
create or replace function private.chat_room_reaction_counts_sync()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_message uuid := coalesce(new.message_id, old.message_id);
  v_emoji   text := coalesce(new.emoji, old.emoji);
  v_delta   integer := case when tg_op = 'INSERT' then 1 else -1 end;
begin
  update public.chat_room_messages m
     set reaction_counts = case
           when coalesce((m.reaction_counts ->> v_emoji)::integer, 0) + v_delta <= 0
             then m.reaction_counts - v_emoji
           else jsonb_set(m.reaction_counts, array[v_emoji],
                          to_jsonb(coalesce((m.reaction_counts ->> v_emoji)::integer, 0) + v_delta))
         end
   where m.id = v_message;
  return null;
end;
$$;

drop trigger if exists chat_room_message_reactions_counts on public.chat_room_message_reactions;
create trigger chat_room_message_reactions_counts
  after insert or delete on public.chat_room_message_reactions
  for each row execute procedure private.chat_room_reaction_counts_sync();

drop trigger if exists chat_room_message_reactions_rate_guard on public.chat_room_message_reactions;
create trigger chat_room_message_reactions_rate_guard
  before insert on public.chat_room_message_reactions
  for each row execute procedure private.community_rate_guard('user_id', '60', '600');

alter table public.chat_room_message_reactions enable row level security;

drop policy if exists "Room members see reactions" on public.chat_room_message_reactions;
create policy "Room members see reactions"
  on public.chat_room_message_reactions for select
  using (private.is_chat_room_member(room_id, (select auth.uid())));

-- WITH CHECK runs after the BEFORE trigger has set room_id from the message.
drop policy if exists "Members react as themselves" on public.chat_room_message_reactions;
create policy "Members react as themselves"
  on public.chat_room_message_reactions for insert
  with check (
    user_id = (select auth.uid())
    and private.is_chat_room_member(room_id, (select auth.uid()))
    and not private.chat_room_restricted(room_id, (select auth.uid()), 'mute')
    and exists (
      select 1 from public.chat_room_messages m
      where m.id = message_id and m.room_id = room_id and m.deleted_at is null
        -- A definer check: both directions of a block, whatever profile_blocks lets the
        -- caller see.
        and not private.chat_room_blocked(m.sender_id, (select auth.uid()))
    )
  );

drop policy if exists "Members take back their reactions" on public.chat_room_message_reactions;
create policy "Members take back their reactions"
  on public.chat_room_message_reactions for delete
  using (user_id = (select auth.uid()));

revoke all on table public.chat_room_message_reactions from anon, authenticated;
grant select, insert, delete on table public.chat_room_message_reactions to authenticated;

-- ---------------------------------------------------------------------------------
-- 3. How much a room may notify each member
-- ---------------------------------------------------------------------------------

alter table public.chat_room_members
  add column if not exists notify_level text not null default 'all';
alter table public.chat_room_members drop constraint if exists chat_room_members_notify_level_check;
alter table public.chat_room_members
  add constraint chat_room_members_notify_level_check check (notify_level in ('all', 'mentions', 'none'));

-- Members set their own (0121's "Members update their own membership" policy).
grant update (notify_level) on table public.chat_room_members to authenticated;

-- ---------------------------------------------------------------------------------
-- 4. Notifications: room_mention, room_reply, room_live_soon (the WHOLE list)
-- ---------------------------------------------------------------------------------

alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in (
      'like', 'comment', 'follow', 'mention', 'reply', 'install',
      'connection_request', 'connection_accepted', 'comment_like',
      'collab_invite',
      'dao_result', 'dao_bounty', 'dao_alert',
      'room_live', 'room_mention', 'room_reply', 'room_live_soon'
    ));

alter table public.profile_notifications
  add column if not exists chat_room_message_id uuid references public.chat_room_messages (id) on delete cascade;

create index if not exists profile_notifications_chat_room_message_idx
  on public.profile_notifications (chat_room_message_id) where chat_room_message_id is not null;
create index if not exists profile_notifications_chat_room_idx
  on public.profile_notifications (chat_room_id) where chat_room_id is not null;

-- May `p_profile` be notified about room `p_room`? They can read it, it isn't silenced for
-- them, and (Main) they've taken part recently.
create or replace function private.chat_room_notifiable(p_room uuid, p_profile uuid, p_kind text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not private.can_read_chat_room(p_room, p_profile) then false
    when exists (select 1 from public.chat_rooms r where r.id = p_room and r.kind = 'main') then exists (
      select 1 from public.chat_room_messages m
      where m.room_id = p_room and m.sender_id = p_profile and m.created_at > now() - interval '30 days'
    )
    else coalesce((
      select case m.notify_level
        when 'none' then false
        when 'mentions' then p_kind in ('mention', 'reply')
        else true
      end
      from public.chat_room_members m
      where m.room_id = p_room and m.profile_id = p_profile
    ), false)
  end
$$;



-- @username in a room message. On edit (p_prior_body), only names that weren't there before.
-- p_skip: someone already notified for this message (the replied-to author).
create or replace function private.notify_room_mentions(
  p_actor      uuid,
  p_room       uuid,
  p_message    uuid,
  p_body       text,
  p_prior_body text default null,
  p_skip       uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowed boolean;
begin
  if p_body is null or position('@' in p_body) = 0 then
    return;
  end if;
  -- A sender who mentions too much this hour just stops notifying (the message still goes).
  select l.allowed into v_allowed from public.hit_rate_limit('room_mentions:' || p_actor::text, 30, 3600000) l;
  if not coalesce(v_allowed, true) then
    return;
  end if;

  insert into public.profile_notifications (recipient_id, actor_id, type, chat_room_id, chat_room_message_id)
  select distinct pr.id, p_actor, 'room_mention', p_room, p_message
  from (
    select distinct lower(m.match[1]) as uname
    from regexp_matches(p_body, '@([[:alnum:]_][[:alnum:]_.\-]*)', 'g') as m(match)
    limit 10
  ) u
  join public.profiles pr on lower(pr.username) = u.uname
  where pr.id <> p_actor
    and pr.id is distinct from p_skip
    and (
      p_prior_body is null
      or not exists (
        select 1
        from regexp_matches(p_prior_body, '@([[:alnum:]_][[:alnum:]_.\-]*)', 'g') as o(match)
        where lower(o.match[1]) = u.uname
      )
    )
    and not private.chat_room_blocked(pr.id, p_actor)
    and private.chat_room_notifiable(p_room, pr.id, 'mention');
end;
$$;

revoke all on function private.notify_room_mentions(uuid, uuid, uuid, text, text, uuid) from public;

create or replace function private.chat_room_edit_window()
returns interval
language sql
immutable
set search_path = ''
as $$
  select interval '15 minutes'
$$;

-- ---------------------------------------------------------------------------------
-- 5. send_chat_message: replies (DROP + CREATE: one more, defaulted, parameter)
-- ---------------------------------------------------------------------------------

drop function if exists public.send_chat_message(uuid, text, text, text, jsonb);

create function public.send_chat_message(
  p_room       uuid,
  p_kind       text,
  p_body       text default null,
  p_media_url  text default null,
  p_media_meta jsonb default null,
  p_reply_to   uuid default null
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
  v_parent  public.chat_room_messages;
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

  if p_reply_to is not null then
    select * into v_parent from public.chat_room_messages where id = p_reply_to;
    if not found or v_parent.room_id <> p_room or v_parent.deleted_at is not null
       or private.chat_room_blocked(v_parent.sender_id, v_sender) then
      raise exception 'reply_unavailable';
    end if;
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

  insert into public.chat_room_messages (room_id, sender_id, kind, body, media_url, media_meta, reply_to_id)
  values (p_room, v_sender, p_kind, v_body, p_media_url, p_media_meta, p_reply_to)
  returning * into v_row;

  update public.chat_rooms
  set last_message_at = now(),
      last_message_preview = private.chat_room_preview(p_kind, v_body),
      last_message_sender_id = v_sender
  where id = p_room;

  if p_reply_to is not null and v_parent.sender_id <> v_sender
     and private.chat_room_notifiable(p_room, v_parent.sender_id, 'reply') then
    insert into public.profile_notifications (recipient_id, actor_id, type, chat_room_id, chat_room_message_id)
    values (v_parent.sender_id, v_sender, 'room_reply', p_room, v_row.id);
  end if;

  if p_kind = 'text' then
    perform private.notify_room_mentions(v_sender, p_room, v_row.id, v_body, null,
      case when p_reply_to is not null then v_parent.sender_id end);
  end if;

  return v_row;
end;
$$;

revoke all on function public.send_chat_message(uuid, text, text, text, jsonb, uuid) from public, anon;
grant execute on function public.send_chat_message(uuid, text, text, text, jsonb, uuid) to authenticated;

-- ---------------------------------------------------------------------------------
-- 6. edit_chat_message: your own text, within the window
-- ---------------------------------------------------------------------------------

create or replace function public.edit_chat_message(p_message uuid, p_body text)
returns public.chat_room_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_body    text := nullif(btrim(coalesce(p_body, '')), '');
  v_msg     public.chat_room_messages;
  v_row     public.chat_room_messages;
  v_allowed boolean;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_msg from public.chat_room_messages where id = p_message for update;
  if not found or v_msg.sender_id <> v_uid or v_msg.deleted_at is not null then
    raise exception 'not_found';
  end if;
  if v_msg.kind <> 'text' then
    raise exception 'not_editable';
  end if;
  if v_msg.created_at < now() - private.chat_room_edit_window() then
    raise exception 'edit_window_passed';
  end if;
  if v_body is null or char_length(v_body) > 4000 then
    raise exception 'empty_body';
  end if;
  if private.chat_room_restricted(v_msg.room_id, v_uid, 'mute') then
    raise exception 'muted';
  end if;
  if v_body = v_msg.body then
    return v_msg;
  end if;
  select l.allowed into v_allowed from public.hit_rate_limit('room_edit:' || v_uid::text, 30, 600000) l;
  if not coalesce(v_allowed, true) then
    raise exception 'rate_limited';
  end if;

  update public.chat_room_messages
     set body = v_body, edited_at = now()
   where id = p_message
  returning * into v_row;

  -- The card shows the newest message: refresh it when that's the one edited.
  if not exists (
    select 1 from public.chat_room_messages m
    where m.room_id = v_msg.room_id and m.deleted_at is null and m.created_at > v_msg.created_at
  ) then
    perform private.chat_room_refresh_preview(v_msg.room_id);
  end if;

  perform private.notify_room_mentions(v_uid, v_msg.room_id, v_msg.id, v_body, v_msg.body);
  return v_row;
end;
$$;

revoke all on function public.edit_chat_message(uuid, text) from public, anon;
grant execute on function public.edit_chat_message(uuid, text) to authenticated;
