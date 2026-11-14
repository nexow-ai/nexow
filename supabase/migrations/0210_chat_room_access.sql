-- Getting into community rooms, and finding them: invite links for private rooms, a
-- category on every room, and a directory that sorts by live / active / new.
--
-- Invite links (private rooms only — anyone can already join a public one):
--   - A room's owner or a moderator creates one: it expires (1 hour to 30 days), may cap its
--     uses, and can be revoked.
--   - The token is shown once and only its sha256 is stored, so a leaked database row isn't a
--     working link.
--   - Redeeming skips the friends-only rule of add_private_room_member — that's the point of a
--     link — but not bans, not a block between the inviter and the newcomer, and not the
--     50-member cap.
--   - A link dies with its creator's moderator role.
--   - chat_room_invite_preview answers a link's status (and, when it's usable, the room's card)
--     even signed out, so the landing card can say what joining means.
--
-- Categories: one per room from a short list for conversations (not the widget list),
-- mirrored by ROOM_CATEGORIES in app/community/roomCategories.ts, which a test keeps in step
-- with the CHECK below. create_chat_room takes it as one more defaulted parameter (DROP +
-- CREATE).
--
-- chat_room_directory is SECURITY INVOKER: RLS stays the boundary (it only lists what the
-- caller could select anyway). "Live" means an open session whose host's heartbeat is under
-- 90 s old.
--
-- NOTE: no block comments in this file — Postgres nests them (see 0204).

-- ---------------------------------------------------------------------------------
-- 1. Invite links
-- ---------------------------------------------------------------------------------

create table if not exists public.chat_room_invites (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references public.chat_rooms (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  token_hash text not null unique,
  label      text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  max_uses   integer,
  uses       integer not null default 0,
  revoked_at timestamptz,
  constraint chat_room_invites_hash_shape check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint chat_room_invites_label_len check (label is null or char_length(label) <= 60),
  constraint chat_room_invites_max_uses check (max_uses is null or max_uses between 1 and 1000)
);

create index if not exists chat_room_invites_room_idx
  on public.chat_room_invites (room_id, created_at desc);

alter table public.chat_room_invites enable row level security;

drop policy if exists "Moderators and creators read invites" on public.chat_room_invites;
create policy "Moderators and creators read invites"
  on public.chat_room_invites for select
  using (
    created_by = (select auth.uid())
    or private.can_moderate_chat_room(room_id, (select auth.uid()))
  );

revoke all on table public.chat_room_invites from anon, authenticated;
grant select (id, room_id, created_by, label, created_at, expires_at, max_uses, uses, revoked_at)
  on table public.chat_room_invites to authenticated;

create or replace function private.chat_room_invite_hash(p_token text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
$$;

create or replace function public.create_chat_room_invite(
  p_room          uuid,
  p_expires_hours integer default 168,
  p_max_uses      integer default null,
  p_label         text default null
)
returns table (invite_id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_kind    text;
  v_token   text;
  v_id      uuid;
  v_expires timestamptz;
  v_allowed boolean;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select r.kind into v_kind from public.chat_rooms r where r.id = p_room;
  if v_kind is null then
    raise exception 'room_not_found';
  end if;
  if v_kind <> 'private' then
    raise exception 'not_a_private_room';
  end if;
  if not private.can_moderate_chat_room(p_room, v_uid) then
    raise exception 'not_allowed';
  end if;
  if p_expires_hours is null or p_expires_hours < 1 or p_expires_hours > 720 then
    raise exception 'invalid_duration';
  end if;
  if p_max_uses is not null and (p_max_uses < 1 or p_max_uses > 1000) then
    raise exception 'invalid_uses';
  end if;
  if (select count(*) from public.chat_room_invites i
       where i.room_id = p_room and i.revoked_at is null and i.expires_at > now()) >= 20 then
    raise exception 'too_many_invites';
  end if;
  select l.allowed into v_allowed from public.hit_rate_limit('room_invite:' || v_uid::text, 10, 3600000) l;
  if not coalesce(v_allowed, true) then
    raise exception 'rate_limited';
  end if;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_expires := now() + make_interval(hours => p_expires_hours);
  insert into public.chat_room_invites (room_id, created_by, token_hash, label, expires_at, max_uses)
  values (p_room, v_uid, private.chat_room_invite_hash(v_token),
          nullif(left(btrim(coalesce(p_label, '')), 60), ''), v_expires, p_max_uses)
  returning id into v_id;

  return query select v_id, v_token, v_expires;
end;
$$;

create or replace function public.revoke_chat_room_invite(p_invite uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_inv public.chat_room_invites;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_inv from public.chat_room_invites where id = p_invite;
  if not found then
    raise exception 'not_found';
  end if;
  if v_inv.created_by is distinct from v_uid and not private.can_moderate_chat_room(v_inv.room_id, v_uid) then
    raise exception 'not_allowed';
  end if;
  update public.chat_room_invites set revoked_at = coalesce(revoked_at, now()) where id = p_invite;
end;
$$;

-- The status of a link, for its landing card: ok | member | full | banned | expired |
-- revoked | used_up | invalid — with the room's card only when it's usable (ok, member, full).
create or replace function public.chat_room_invite_preview(p_token text)
returns table (
  status         text,
  room_id        uuid,
  title          text,
  description    text,
  cover_url      text,
  cover_kind     text,
  member_count   integer,
  inviter_name   text,
  inviter_avatar text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_inv    public.chat_room_invites;
  v_room   public.chat_rooms;
  v_status text;
begin
  select * into v_inv from public.chat_room_invites where token_hash = private.chat_room_invite_hash(p_token);
  if not found then
    return query select 'invalid'::text, null::uuid, null::text, null::text, null::text, null::text, null::integer, null::text, null::text;
    return;
  end if;
  select * into v_room from public.chat_rooms where id = v_inv.room_id;

  v_status := case
    when v_inv.revoked_at is not null or not private.can_moderate_chat_room(v_inv.room_id, v_inv.created_by) then 'revoked'
    when v_inv.expires_at <= now() then 'expired'
    when v_inv.max_uses is not null and v_inv.uses >= v_inv.max_uses then 'used_up'
    when v_uid is not null and private.is_chat_room_member(v_inv.room_id, v_uid) then 'member'
    when v_uid is not null and private.chat_room_restricted(v_inv.room_id, v_uid, 'ban') then 'banned'
    when v_uid is not null and private.chat_room_blocked(v_inv.created_by, v_uid) then 'revoked'
    when v_room.member_count >= 50 then 'full'
    else 'ok'
  end;

  if v_status not in ('ok', 'member', 'full') then
    return query select v_status, null::uuid, null::text, null::text, null::text, null::text, null::integer, null::text, null::text;
    return;
  end if;

  return query
    select v_status, v_room.id, v_room.title, v_room.description, v_room.cover_url, v_room.cover_kind,
           v_room.member_count, coalesce(p.display_name, p.username), p.avatar_url
    from (select 1) one
    left join public.profiles p on p.id = v_inv.created_by;
end;
$$;

-- Join through a link. Returns the room's id; idempotent for someone already in.
create or replace function public.redeem_chat_room_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_inv     public.chat_room_invites;
  v_room    public.chat_rooms;
  v_allowed boolean;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_inv from public.chat_room_invites
   where token_hash = private.chat_room_invite_hash(p_token)
   for update;
  if not found then
    raise exception 'invite_invalid';
  end if;
  if v_inv.revoked_at is not null or not private.can_moderate_chat_room(v_inv.room_id, v_inv.created_by) then
    raise exception 'invite_revoked';
  end if;
  if v_inv.expires_at <= now() then
    raise exception 'invite_expired';
  end if;

  select * into v_room from public.chat_rooms where id = v_inv.room_id for update;
  if not found or v_room.kind <> 'private' then
    raise exception 'invite_invalid';
  end if;
  if private.is_chat_room_member(v_room.id, v_uid) then
    return v_room.id;
  end if;
  if v_inv.max_uses is not null and v_inv.uses >= v_inv.max_uses then
    raise exception 'invite_used_up';
  end if;
  if private.chat_room_restricted(v_room.id, v_uid, 'ban') then
    raise exception 'banned';
  end if;
  if private.chat_room_blocked(v_inv.created_by, v_uid) then
    raise exception 'invite_revoked';
  end if;
  if (select count(*) from public.chat_room_members m where m.room_id = v_room.id) >= 50 then
    raise exception 'too_many_members';
  end if;
  select l.allowed into v_allowed from public.hit_rate_limit('room_redeem:' || v_uid::text, 10, 3600000) l;
  if not coalesce(v_allowed, true) then
    raise exception 'rate_limited';
  end if;

  insert into public.chat_room_members (room_id, profile_id, added_by, last_read_at)
  values (v_room.id, v_uid, v_inv.created_by, now())
  on conflict (room_id, profile_id) do nothing;
  update public.chat_room_invites set uses = uses + 1 where id = v_inv.id;
  return v_room.id;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 2. Categories
-- ---------------------------------------------------------------------------------

alter table public.chat_rooms add column if not exists category text;
alter table public.chat_rooms drop constraint if exists chat_rooms_category_check;
alter table public.chat_rooms
  add constraint chat_rooms_category_check check (category is null or category in (
    'trading', 'markets', 'crypto', 'news', 'tech', 'ai', 'builders', 'gaming', 'creators', 'learning', 'social', 'other'
  ));

-- The owner sets it (0121's "Owners update their room" policy); the public room snapshot
-- (server/api/public-room/[id].get.ts, service role since 0207) reads it.
grant update (category) on table public.chat_rooms to authenticated;
grant select (category) on table public.chat_rooms to service_role;

drop function if exists public.create_chat_room(text, text, text, uuid[], text, text);

create function public.create_chat_room(
  p_kind        text,
  p_title       text,
  p_description text default null,
  p_member_ids  uuid[] default '{}',
  p_cover_url   text default null,
  p_cover_kind  text default null,
  p_category    text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator uuid := auth.uid();
  v_room    uuid;
  v_member  uuid;
  v_members uuid[];
begin
  if v_creator is null then
    raise exception 'not_signed_in';
  end if;
  if p_kind not in ('public', 'private') then
    raise exception 'invalid_kind';
  end if;
  if p_cover_url is not null and p_cover_kind not in ('image', 'video') then
    raise exception 'invalid_cover';
  end if;

  select array_agg(distinct m) into v_members
  from unnest(coalesce(p_member_ids, '{}')) as m
  where m is not null and m <> v_creator;

  if p_kind = 'public' and v_members is not null and array_length(v_members, 1) > 0 then
    raise exception 'invalid_kind';
  end if;

  if p_kind = 'private' and v_members is not null then
    if array_length(v_members, 1) > 49 then
      raise exception 'too_many_members';
    end if;
    foreach v_member in array v_members loop
      if not public.are_friends(v_creator, v_member) then
        raise exception 'not_a_friend';
      end if;
    end loop;
  end if;

  -- An unknown category is the CHECK's to refuse (chat_rooms_category_check).
  insert into public.chat_rooms (kind, title, description, creator_id, cover_url, cover_kind, category)
  values (p_kind, btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), v_creator, p_cover_url, p_cover_kind,
          nullif(btrim(coalesce(p_category, '')), ''))
  returning id into v_room;

  insert into public.chat_room_members (room_id, profile_id, role, added_by, last_read_at)
  values (v_room, v_creator, 'owner', v_creator, now());

  if v_members is not null then
    foreach v_member in array v_members loop
      insert into public.chat_room_members (room_id, profile_id, added_by)
      values (v_room, v_member, v_creator);
    end loop;
  end if;

  return v_room;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 3. The directory
-- ---------------------------------------------------------------------------------

create index if not exists chat_rooms_public_created_idx
  on public.chat_rooms (created_at desc) where kind = 'public';
create index if not exists chat_rooms_public_category_idx
  on public.chat_rooms (category, last_message_at desc) where kind = 'public';

-- p_sort: 'live' (only rooms live now, newest start first), 'active' (live rooms first, then
-- the latest message), 'new' (newest rooms first).
create or replace function public.chat_room_directory(
  p_sort     text default 'active',
  p_category text default null,
  p_query    text default null,
  p_limit    integer default 20,
  p_offset   integer default 0
)
returns table (
  id              uuid,
  title           text,
  description     text,
  category        text,
  member_count    integer,
  cover_url       text,
  cover_kind      text,
  message_count   integer,
  asset_count     integer,
  created_at      timestamptz,
  last_message_at timestamptz,
  live_started_at timestamptz,
  live_now        boolean,
  is_member       boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.id, r.title, r.description, r.category, r.member_count, r.cover_url, r.cover_kind,
         r.message_count, r.asset_count, r.created_at, r.last_message_at,
         case when s.id is not null then r.live_started_at end,
         s.id is not null,
         exists (
           select 1 from public.chat_room_members m
           where m.room_id = r.id and m.profile_id = (select auth.uid())
         )
  from public.chat_rooms r
  left join public.chat_room_live_sessions s
    on s.id = r.live_session_id and s.ended_at is null and s.heartbeat_at > now() - interval '90 seconds'
  where r.kind = 'public'
    and (p_category is null or r.category = p_category)
    and (p_sort <> 'live' or s.id is not null)
    and (
      nullif(btrim(coalesce(p_query, '')), '') is null
      or r.title ilike '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    )
  order by
    case when p_sort in ('live', 'active') then s.id is not null end desc nulls last,
    case when p_sort = 'live' then r.live_started_at end desc nulls last,
    case when p_sort = 'new' then r.created_at end desc nulls last,
    r.last_message_at desc
  limit least(greatest(coalesce(p_limit, 20), 1), 50)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

-- ---------------------------------------------------------------------------------
-- 4. Grants
-- ---------------------------------------------------------------------------------

revoke all on function public.create_chat_room_invite(uuid, integer, integer, text) from public, anon;
revoke all on function public.revoke_chat_room_invite(uuid) from public, anon;
revoke all on function public.redeem_chat_room_invite(text) from public, anon;
revoke all on function public.chat_room_invite_preview(text) from public;
revoke all on function public.create_chat_room(text, text, text, uuid[], text, text, text) from public, anon;
revoke all on function public.chat_room_directory(text, text, text, integer, integer) from public, anon;

grant execute on function public.create_chat_room_invite(uuid, integer, integer, text) to authenticated;
grant execute on function public.revoke_chat_room_invite(uuid) to authenticated;
grant execute on function public.redeem_chat_room_invite(text) to authenticated;
-- The landing card works signed out ("sign in to join").
grant execute on function public.chat_room_invite_preview(text) to anon, authenticated;
grant execute on function public.create_chat_room(text, text, text, uuid[], text, text, text) to authenticated;
grant execute on function public.chat_room_directory(text, text, text, integer, integer) to authenticated;
