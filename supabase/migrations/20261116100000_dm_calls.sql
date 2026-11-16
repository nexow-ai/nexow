-- DM calls: voice and video between two people (1:1) or inside a DM group, on LiveKit.
--
-- The media never touches this database: it rides LiveKit Cloud (an SFU), and our server
-- only mints short-lived join tokens (server/utils/livekit.ts, server/api/calls/).
-- What lives here is the REGISTRY: who called whom, when it rang, who joined, how long it
-- lasted, whether Kwami (the AI) sat in, and what was said (transcript + summary).
--
-- Rules:
--   - 1:1: the caller must pass public.can_dm(caller, callee), the same gate as a message
--     (callee follows caller, no block either way).
--   - group: the caller must be a member of the dm_group; every member is invited.
--   - One open call per DM pair / per group. Calling again returns the open one.
--   - Every write goes through the SECURITY DEFINER RPCs below; tables grant SELECT only.
--   - A ringing call nobody answers within 45 s is `missed`; an active call whose
--     heartbeat is older than 90 s is over (close_stale_calls, run by the calls:tick task).
--
-- NOTE: no block comments in this file — Postgres nests them (see 0204).

create schema if not exists private;

-- ---------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------

create table if not exists public.calls (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null check (kind in ('dm', 'group')),
  peer_id          uuid references public.profiles (id) on delete cascade,
  group_id         uuid references public.dm_groups (id) on delete cascade,
  initiator_id     uuid not null references public.profiles (id) on delete cascade,
  media            text not null default 'audio' check (media in ('audio', 'video')),
  status           text not null default 'ringing'
                     check (status in ('ringing', 'active', 'ended', 'missed', 'declined', 'cancelled')),
  started_at       timestamptz not null default now(),
  answered_at      timestamptz,
  ended_at         timestamptz,
  ended_reason     text check (ended_reason is null or char_length(ended_reason) <= 40),
  heartbeat_at     timestamptz not null default now(),
  kwami_mode       text not null default 'off' check (kwami_mode in ('off', 'talk', 'notes', 'silent')),
  kwami_invited_by uuid references public.profiles (id) on delete set null,
  constraint calls_target_shape check (
    (kind = 'dm' and peer_id is not null and group_id is null and peer_id <> initiator_id)
    or (kind = 'group' and group_id is not null and peer_id is null)
  )
);

create index if not exists calls_initiator_idx on public.calls (initiator_id, started_at desc);
create index if not exists calls_group_idx on public.calls (group_id, started_at desc) where group_id is not null;
create index if not exists calls_open_idx on public.calls (heartbeat_at) where ended_at is null;
-- One open call per pair / per group, whatever happens.
create unique index if not exists calls_one_open_dm
  on public.calls (least(initiator_id, peer_id), greatest(initiator_id, peer_id))
  where ended_at is null and kind = 'dm';
create unique index if not exists calls_one_open_group
  on public.calls (group_id) where ended_at is null and kind = 'group';

create table if not exists public.call_participants (
  call_id    uuid not null references public.calls (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  state      text not null default 'invited' check (state in ('invited', 'joined', 'left', 'declined')),
  with_video boolean not null default false,
  invited_at timestamptz not null default now(),
  joined_at  timestamptz,
  left_at    timestamptz,
  primary key (call_id, user_id)
);

create index if not exists call_participants_user_idx on public.call_participants (user_id, invited_at desc);

-- Written only by the Kwami agent (service role), read by participants.
create table if not exists public.call_transcript_segments (
  id          bigint generated always as identity primary key,
  call_id     uuid not null references public.calls (id) on delete cascade,
  speaker_id  uuid references public.profiles (id) on delete set null,
  is_kwami    boolean not null default false,
  text        text not null check (char_length(text) between 1 and 4000),
  t_offset_ms integer not null default 0 check (t_offset_ms >= 0),
  created_at  timestamptz not null default now()
);

create index if not exists call_transcript_call_idx on public.call_transcript_segments (call_id, id);

create table if not exists public.call_summaries (
  call_id      uuid primary key references public.calls (id) on delete cascade,
  summary      text not null check (char_length(summary) <= 8000),
  action_items jsonb not null default '[]'::jsonb check (jsonb_typeof(action_items) = 'array'),
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------
-- 2. Row level security (select-only for participants)
-- ---------------------------------------------------------------------------------

create or replace function private.is_call_participant(p_call uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.call_participants p
    where p.call_id = p_call and p.user_id = p_profile
  );
$$;

alter table public.calls enable row level security;
alter table public.call_participants enable row level security;
alter table public.call_transcript_segments enable row level security;
alter table public.call_summaries enable row level security;

drop policy if exists "Participants see their calls" on public.calls;
create policy "Participants see their calls"
  on public.calls for select
  using ((select auth.uid()) is not null and private.is_call_participant(id, (select auth.uid())));

drop policy if exists "Participants see who is on a call" on public.call_participants;
create policy "Participants see who is on a call"
  on public.call_participants for select
  using ((select auth.uid()) is not null and private.is_call_participant(call_id, (select auth.uid())));

drop policy if exists "Participants read the transcript" on public.call_transcript_segments;
create policy "Participants read the transcript"
  on public.call_transcript_segments for select
  using ((select auth.uid()) is not null and private.is_call_participant(call_id, (select auth.uid())));

drop policy if exists "Participants read the summary" on public.call_summaries;
create policy "Participants read the summary"
  on public.call_summaries for select
  using ((select auth.uid()) is not null and private.is_call_participant(call_id, (select auth.uid())));

revoke all on table public.calls, public.call_participants,
  public.call_transcript_segments, public.call_summaries from anon, authenticated;
grant select on table public.calls, public.call_participants,
  public.call_transcript_segments, public.call_summaries to authenticated;

-- service_role is least-privilege on hosted (no default grants, see 0207): the Kwami
-- agent routes and the tick task need exactly these.
grant select on table public.calls, public.call_participants to service_role;
grant select, insert on table public.call_transcript_segments to service_role;
grant select, insert, update on table public.call_summaries to service_role;
grant usage on sequence public.call_transcript_segments_id_seq to service_role;

-- ---------------------------------------------------------------------------------
-- 3. Internals
-- ---------------------------------------------------------------------------------

-- Close one call. Idempotent: an already-closed call is left alone.
create or replace function private.close_call(p_call uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.calls
     set status = p_status,
         ended_at = now(),
         ended_reason = left(p_reason, 40)
   where id = p_call and ended_at is null;

  update public.call_participants
     set state = case when state = 'joined' then 'left' when state = 'invited' then 'declined' else state end,
         left_at = case when state = 'joined' then now() else left_at end
   where call_id = p_call and state in ('joined', 'invited');
end;
$$;

revoke all on function private.close_call(uuid, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 4. RPCs
-- ---------------------------------------------------------------------------------

-- Start (or rejoin the open one of) a call. Exactly one of p_peer / p_group is given.
create or replace function public.start_call(
  p_peer  uuid default null,
  p_group uuid default null,
  p_media text default 'audio'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := auth.uid();
  v_call public.calls;
  v_media text := case when p_media = 'video' then 'video' else 'audio' end;
begin
  if v_me is null then raise exception 'not_signed_in'; end if;
  if (p_peer is null) = (p_group is null) then raise exception 'invalid_target'; end if;

  -- Sweep what is stale before looking for the open call.
  perform public.close_stale_calls();

  if (select count(*) from public.calls
       where initiator_id = v_me and started_at > now() - interval '1 minute') >= 8 then
    raise exception 'rate_limited';
  end if;

  if p_peer is not null then
    if not public.can_dm(v_me, p_peer) then raise exception 'cannot_call'; end if;
    select * into v_call from public.calls
     where kind = 'dm' and ended_at is null
       and least(initiator_id, peer_id) = least(v_me, p_peer)
       and greatest(initiator_id, peer_id) = greatest(v_me, p_peer);
    if found then
      return jsonb_build_object('id', v_call.id, 'status', v_call.status, 'media', v_call.media, 'existing', true);
    end if;

    insert into public.calls (kind, peer_id, initiator_id, media)
    values ('dm', p_peer, v_me, v_media)
    returning * into v_call;

    insert into public.call_participants (call_id, user_id, state, with_video, joined_at)
    values (v_call.id, v_me, 'joined', v_media = 'video', now());
    insert into public.call_participants (call_id, user_id)
    values (v_call.id, p_peer);
  else
    if not private.is_dm_group_member(p_group, v_me) then raise exception 'not_member'; end if;
    select * into v_call from public.calls
     where kind = 'group' and group_id = p_group and ended_at is null;
    if found then
      -- A member rings into the open group call: join it.
      insert into public.call_participants (call_id, user_id, state, with_video, joined_at)
      values (v_call.id, v_me, 'joined', v_media = 'video', now())
      on conflict (call_id, user_id) do update
        set state = 'joined', with_video = excluded.with_video, joined_at = now(), left_at = null;
      return jsonb_build_object('id', v_call.id, 'status', v_call.status, 'media', v_call.media, 'existing', true);
    end if;

    insert into public.calls (kind, group_id, initiator_id, media)
    values ('group', p_group, v_me, v_media)
    returning * into v_call;

    insert into public.call_participants (call_id, user_id, state, with_video, joined_at)
    values (v_call.id, v_me, 'joined', v_media = 'video', now());
    insert into public.call_participants (call_id, user_id)
    select v_call.id, m.profile_id
      from public.dm_group_members m
     where m.group_id = p_group and m.profile_id <> v_me
       and not exists (
         select 1 from public.profile_blocks b
          where (b.blocker_id = v_me and b.blocked_id = m.profile_id)
             or (b.blocker_id = m.profile_id and b.blocked_id = v_me));
  end if;

  return jsonb_build_object('id', v_call.id, 'status', v_call.status, 'media', v_call.media, 'existing', false);
end;
$$;

-- Answer (join) a call you were invited to. Works on a ringing or an active call.
create or replace function public.answer_call(p_call uuid, p_video boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := auth.uid();
  v_call public.calls;
begin
  if v_me is null then raise exception 'not_signed_in'; end if;
  select * into v_call from public.calls where id = p_call;
  if not found then raise exception 'call_not_found'; end if;
  if not private.is_call_participant(p_call, v_me) then raise exception 'not_participant'; end if;
  if v_call.ended_at is not null then raise exception 'call_ended'; end if;

  update public.call_participants
     set state = 'joined', with_video = coalesce(p_video, false), joined_at = now(), left_at = null
   where call_id = p_call and user_id = v_me;

  update public.calls
     set status = 'active',
         answered_at = coalesce(answered_at, now()),
         heartbeat_at = now()
   where id = p_call and status = 'ringing';

  return jsonb_build_object('id', p_call, 'status', 'active', 'media', v_call.media);
end;
$$;

-- Decline a ring. A 1:1 call ends; a group call just drops you from the invitees.
create or replace function public.decline_call(p_call uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := auth.uid();
  v_call public.calls;
begin
  if v_me is null then raise exception 'not_signed_in'; end if;
  select * into v_call from public.calls where id = p_call;
  if not found or v_call.ended_at is not null then return false; end if;
  if not private.is_call_participant(p_call, v_me) then raise exception 'not_participant'; end if;

  update public.call_participants set state = 'declined'
   where call_id = p_call and user_id = v_me and state = 'invited';

  if v_call.kind = 'dm' and v_call.status = 'ringing' then
    perform private.close_call(p_call, 'declined', 'declined');
  end if;
  return true;
end;
$$;

-- Leave a call. A 1:1 call ends with either side; a group call ends when the last
-- joined person leaves.
create or replace function public.leave_call(p_call uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := auth.uid();
  v_call public.calls;
begin
  if v_me is null then raise exception 'not_signed_in'; end if;
  select * into v_call from public.calls where id = p_call;
  if not found or v_call.ended_at is not null then return false; end if;
  if not private.is_call_participant(p_call, v_me) then raise exception 'not_participant'; end if;

  update public.call_participants set state = 'left', left_at = now()
   where call_id = p_call and user_id = v_me and state = 'joined';

  if v_call.kind = 'dm' then
    perform private.close_call(
      p_call,
      case when v_call.status = 'ringing' and v_call.initiator_id = v_me then 'cancelled'
           when v_call.status = 'ringing' then 'declined'
           else 'ended' end,
      'left');
  elsif not exists (select 1 from public.call_participants where call_id = p_call and state = 'joined') then
    perform private.close_call(
      p_call, case when v_call.status = 'ringing' then 'cancelled' else 'ended' end, 'empty');
  end if;
  return true;
end;
$$;

-- End a call for everyone. 1:1: either side. Group: the initiator only.
create or replace function public.end_call(p_call uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := auth.uid();
  v_call public.calls;
begin
  if v_me is null then raise exception 'not_signed_in'; end if;
  select * into v_call from public.calls where id = p_call;
  if not found then raise exception 'call_not_found'; end if;
  if not private.is_call_participant(p_call, v_me) then raise exception 'not_participant'; end if;
  if v_call.kind = 'group' and v_call.initiator_id <> v_me then raise exception 'not_initiator'; end if;
  if v_call.ended_at is not null then return false; end if;

  perform private.close_call(
    p_call, case when v_call.status = 'ringing' then 'cancelled' else 'ended' end, 'ended');
  return true;
end;
$$;

-- Joined participants ping every 30 s.
create or replace function public.heartbeat_call(p_call uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_ok boolean;
begin
  if v_me is null then raise exception 'not_signed_in'; end if;
  update public.calls c set heartbeat_at = now()
   where c.id = p_call and c.ended_at is null
     and exists (select 1 from public.call_participants p
                  where p.call_id = c.id and p.user_id = v_me and p.state = 'joined')
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$$;

-- Bring Kwami in (talk / notes / silent) or send it away (off). Joined participants only.
-- The server route dispatches / removes the agent after this returns.
create or replace function public.set_call_kwami(p_call uuid, p_mode text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := auth.uid();
  v_call public.calls;
begin
  if v_me is null then raise exception 'not_signed_in'; end if;
  if p_mode not in ('off', 'talk', 'notes', 'silent') then raise exception 'invalid_mode'; end if;
  select * into v_call from public.calls where id = p_call;
  if not found then raise exception 'call_not_found'; end if;
  if v_call.ended_at is not null then raise exception 'call_ended'; end if;
  if not exists (select 1 from public.call_participants
                  where call_id = p_call and user_id = v_me and state = 'joined') then
    raise exception 'not_participant';
  end if;

  update public.calls
     set kwami_mode = p_mode,
         kwami_invited_by = case when p_mode = 'off' then null else v_me end
   where id = p_call;

  return jsonb_build_object('id', p_call, 'mode', p_mode, 'invitedBy', case when p_mode = 'off' then null else v_me end);
end;
$$;

-- What the token route needs: the call and the caller's membership, or nothing.
create or replace function public.call_status(p_call uuid)
returns table (
  id uuid, kind text, media text, status text, initiator_id uuid, kwami_mode text,
  kwami_invited_by uuid, started_at timestamptz, answered_at timestamptz, my_state text
)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, c.kind, c.media, c.status, c.initiator_id, c.kwami_mode, c.kwami_invited_by,
         c.started_at, c.answered_at, p.state
    from public.calls c
    join public.call_participants p on p.call_id = c.id and p.user_id = (select auth.uid())
   where c.id = p_call and (select auth.uid()) is not null;
$$;

-- Tick: unanswered rings become missed, silent calls end. Safe to call from anywhere.
create or replace function public.close_stale_calls()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_n  integer := 0;
begin
  for v_id in
    select c.id from public.calls c
     where c.ended_at is null and c.status = 'ringing' and c.started_at < now() - interval '45 seconds'
  loop
    perform private.close_call(v_id, 'missed', 'no_answer');
    v_n := v_n + 1;
  end loop;

  for v_id in
    select c.id from public.calls c
     where c.ended_at is null and c.status = 'active' and c.heartbeat_at < now() - interval '90 seconds'
  loop
    perform private.close_call(v_id, 'ended', 'timeout');
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

revoke all on function public.start_call(uuid, uuid, text), public.answer_call(uuid, boolean),
  public.decline_call(uuid), public.leave_call(uuid), public.end_call(uuid),
  public.heartbeat_call(uuid), public.set_call_kwami(uuid, text), public.call_status(uuid),
  public.close_stale_calls() from public, anon, authenticated;
grant execute on function public.start_call(uuid, uuid, text), public.answer_call(uuid, boolean),
  public.decline_call(uuid), public.leave_call(uuid), public.end_call(uuid),
  public.heartbeat_call(uuid), public.set_call_kwami(uuid, text), public.call_status(uuid)
  to authenticated;
-- The tick task closes stale calls as the service role.
grant execute on function public.close_stale_calls() to authenticated, service_role;

-- ---------------------------------------------------------------------------------
-- 5. Realtime: the ring and the live roster ride postgres_changes (RLS applies)
-- ---------------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'calls'
  ) then
    alter publication supabase_realtime add table public.calls;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'call_participants'
  ) then
    alter publication supabase_realtime add table public.call_participants;
  end if;
end $$;
