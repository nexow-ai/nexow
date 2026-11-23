-- Archive and "delete for me" for 1:1 conversations and groups.
--
-- THE RULES.
--
--   * Anyone archives any conversation or group they are (or were) in. It is
--     personal: nobody else's inbox changes, nobody is told.
--   * An archived conversation that receives a message STAYS archived. It
--     shows its unread count inside Archives, and the Archives entry shows the
--     total; only the person moves it back.
--   * From Archives, anyone deletes any conversation or group, for themselves
--     only. The other side keeps every message. For the person deleting, the
--     history up to that moment is gone for good (messages, reactions); the
--     conversation leaves their lists, and comes back in the inbox only if a
--     new message arrives (a group they still belong to, a 1:1 peer writing
--     again). A group they already left never comes back.
--
-- HOW.
--
--   * `dm_thread_states`: one row per person per conversation or group, owner
--     only, written through `set_dm_thread_archived` / `delete_dm_thread_for_me`.
--     A separate table rather than columns on `dm_group_members`, whose rows
--     other members read: archiving must not show.
--   * `cleared_at` is the delete: the read policies skip what was sent up to
--     it, for that person only.
--   * `dm_inbox_groups()` is the group inbox as the viewer is allowed to see
--     it: active groups and the ones they left, each with the latest message
--     inside their own window, their own unread count and archive state. The
--     shared `dm_groups` preview cannot serve a former member (it names
--     messages sent after they left) nor a new one (messages from before).

create table if not exists public.dm_thread_states (
  -- A key of its own: the table is published, and Postgres refuses updates
  -- and deletes on a published table without one.
  id              uuid primary key default gen_random_uuid(),
  profile_id      uuid not null references public.profiles(id) on delete cascade,
  conversation_id uuid references public.dm_conversations(id) on delete cascade,
  group_id        uuid references public.dm_groups(id) on delete cascade,
  archived_at     timestamptz,
  cleared_at      timestamptz,
  updated_at      timestamptz not null default now(),

  constraint dm_thread_states_one_target check (num_nonnulls(conversation_id, group_id) = 1)
);

create unique index if not exists dm_thread_states_conversation_idx
  on public.dm_thread_states (profile_id, conversation_id) where conversation_id is not null;
create unique index if not exists dm_thread_states_group_idx
  on public.dm_thread_states (profile_id, group_id) where group_id is not null;

alter table public.dm_thread_states enable row level security;

drop policy if exists "People read their own thread states" on public.dm_thread_states;
create policy "People read their own thread states"
  on public.dm_thread_states for select
  using ((select auth.uid()) = profile_id);

drop policy if exists "Second factor required" on public.dm_thread_states;
create policy "Second factor required" on public.dm_thread_states
  as restrictive
  to authenticated
  using (public.session_meets_mfa())
  with check (public.session_meets_mfa());

-- Written through the functions below only; default privileges would
-- otherwise hand `authenticated` every verb.
revoke all on table public.dm_thread_states from anon, authenticated;
grant select on table public.dm_thread_states to authenticated;
grant select, insert, update, delete on table public.dm_thread_states to service_role;

-- ---------------------------------------------------------------------------
-- Reading windows, minus what the reader deleted.
-- ---------------------------------------------------------------------------
create or replace function private.dm_group_reads(p_group uuid, p_profile uuid, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.dm_group_members m
    where m.group_id = p_group
      and m.profile_id = p_profile
      and p_at >= m.joined_at
      and (m.left_at is null or p_at <= m.left_at)
  )
  and not exists (
    select 1 from public.dm_thread_states s
    where s.profile_id = p_profile
      and s.group_id = p_group
      and s.cleared_at is not null
      and p_at <= s.cleared_at
  );
$$;

create or replace function private.dm_conversation_cleared(p_conversation uuid, p_profile uuid, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.dm_thread_states s
    where s.profile_id = p_profile
      and s.conversation_id = p_conversation
      and s.cleared_at is not null
      and p_at <= s.cleared_at
  );
$$;

revoke all on function private.dm_conversation_cleared(uuid, uuid, timestamptz) from public, anon;
grant execute on function private.dm_conversation_cleared(uuid, uuid, timestamptz) to authenticated;

-- 0155's policy, plus the reader's own delete.
drop policy if exists "Participants read their messages" on public.dm_messages;
create policy "Participants read their messages"
  on public.dm_messages for select
  using (
    (select auth.uid()) in (sender_id, recipient_id)
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = sender_id and b.blocked_id = recipient_id)
         or (b.blocker_id = recipient_id and b.blocked_id = sender_id)
    )
    and not exists (
      select 1 from public.dm_message_hides h
      where h.message_id = dm_messages.id
        and h.profile_id = (select auth.uid())
    )
    and not private.dm_conversation_cleared(conversation_id, (select auth.uid()), created_at)
  );

-- ---------------------------------------------------------------------------
-- Writers
-- ---------------------------------------------------------------------------

-- Resolves the thread the caller names and checks they are part of it:
-- a 1:1 participant, or anyone with a membership row (current or former).
create or replace function private.dm_thread_check(p_conversation uuid, p_group uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.session_meets_mfa() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if num_nonnulls(p_conversation, p_group) <> 1 then
    raise exception 'one_thread_required' using errcode = '22023';
  end if;
  if p_conversation is not null and not exists (
    select 1 from public.dm_conversations c
    where c.id = p_conversation and v_uid in (c.profile_a, c.profile_b)
  ) then
    raise exception 'not_a_participant' using errcode = '42501';
  end if;
  if p_group is not null and not exists (
    select 1 from public.dm_group_members m
    where m.group_id = p_group and m.profile_id = v_uid
  ) then
    raise exception 'not_a_participant' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.dm_thread_check(uuid, uuid) from public, anon, authenticated;

create or replace function private.set_dm_thread_archived(
  p_conversation uuid, p_group uuid, p_archived boolean
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_at  timestamptz := case when coalesce(p_archived, true) then now() end;
begin
  perform private.dm_thread_check(p_conversation, p_group);
  if p_conversation is not null then
    insert into public.dm_thread_states (profile_id, conversation_id, archived_at)
    values (v_uid, p_conversation, v_at)
    on conflict (profile_id, conversation_id) where conversation_id is not null
    do update set archived_at = excluded.archived_at, updated_at = now();
  else
    insert into public.dm_thread_states (profile_id, group_id, archived_at)
    values (v_uid, p_group, v_at)
    on conflict (profile_id, group_id) where group_id is not null
    do update set archived_at = excluded.archived_at, updated_at = now();
  end if;
end;
$$;
revoke all on function private.set_dm_thread_archived(uuid, uuid, boolean) from public, anon;
grant execute on function private.set_dm_thread_archived(uuid, uuid, boolean) to authenticated;

create or replace function public.set_dm_thread_archived(
  p_conversation uuid default null, p_group uuid default null, p_archived boolean default true
) returns void language sql security invoker set search_path = '' as $$
  select private.set_dm_thread_archived(p_conversation, p_group, p_archived);
$$;
revoke all on function public.set_dm_thread_archived(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_dm_thread_archived(uuid, uuid, boolean) to authenticated;

-- Delete for me: hide everything sent so far, take the thread out of my lists.
-- Sends no read receipt: the other side sees nothing change.
create or replace function private.delete_dm_thread_for_me(p_conversation uuid, p_group uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  perform private.dm_thread_check(p_conversation, p_group);
  if p_conversation is not null then
    insert into public.dm_thread_states (profile_id, conversation_id, cleared_at)
    values (v_uid, p_conversation, now())
    on conflict (profile_id, conversation_id) where conversation_id is not null
    do update set cleared_at = now(), archived_at = null, updated_at = now();
  else
    insert into public.dm_thread_states (profile_id, group_id, cleared_at)
    values (v_uid, p_group, now())
    on conflict (profile_id, group_id) where group_id is not null
    do update set cleared_at = now(), archived_at = null, updated_at = now();
  end if;
end;
$$;
revoke all on function private.delete_dm_thread_for_me(uuid, uuid) from public, anon;
grant execute on function private.delete_dm_thread_for_me(uuid, uuid) to authenticated;

create or replace function public.delete_dm_thread_for_me(
  p_conversation uuid default null, p_group uuid default null
) returns void language sql security invoker set search_path = '' as $$
  select private.delete_dm_thread_for_me(p_conversation, p_group);
$$;
revoke all on function public.delete_dm_thread_for_me(uuid, uuid) from public, anon;
grant execute on function public.delete_dm_thread_for_me(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The group inbox, as the viewer may see it.
-- ---------------------------------------------------------------------------
create or replace function private.dm_inbox_groups()
returns table (
  id                     uuid,
  creator_id             uuid,
  title                  text,
  last_message_at        timestamptz,
  last_message_preview   text,
  last_message_sender_id uuid,
  joined_at              timestamptz,
  left_at                timestamptz,
  removed                boolean,
  last_read_at           timestamptz,
  unread_count           integer,
  archived_at            timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.session_meets_mfa() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  return query
  select
    g.id,
    g.creator_id,
    g.title,
    last.created_at,
    left(case
      when last.deleted_at is not null then private.dm_deleted_preview()
      else private.dm_preview(last.body, last.attachments)
    end, 140),
    last.sender_id,
    m.joined_at,
    m.left_at,
    m.removed_by is not null,
    m.last_read_at,
    coalesce(unread.n, 0)::integer,
    s.archived_at
  from public.dm_group_members m
  join public.dm_groups g on g.id = m.group_id
  left join public.dm_thread_states s
    on s.profile_id = v_uid and s.group_id = m.group_id
  left join lateral (
    select msg.created_at, msg.body, msg.attachments, msg.deleted_at, msg.sender_id
    from public.dm_group_messages msg
    where msg.group_id = m.group_id
      and msg.created_at >= m.joined_at
      and (m.left_at is null or msg.created_at <= m.left_at)
      and (s.cleared_at is null or msg.created_at > s.cleared_at)
      and not exists (
        select 1 from public.dm_message_hides h
        where h.group_message_id = msg.id and h.profile_id = v_uid
      )
    order by msg.created_at desc
    limit 1
  ) last on true
  left join lateral (
    select count(*) as n
    from public.dm_group_messages msg
    where msg.group_id = m.group_id
      and msg.sender_id <> v_uid
      and msg.deleted_at is null
      and msg.created_at >= m.joined_at
      and (m.left_at is null or msg.created_at <= m.left_at)
      and (s.cleared_at is null or msg.created_at > s.cleared_at)
      and (m.last_read_at is null or msg.created_at > m.last_read_at)
      and not exists (
        select 1 from public.dm_message_hides h
        where h.group_message_id = msg.id and h.profile_id = v_uid
      )
  ) unread on true
  where m.profile_id = v_uid
    -- Deleted for me, and nothing new since: gone from my lists.
    and (s.cleared_at is null or last.created_at is not null)
  order by coalesce(last.created_at, m.joined_at) desc
  limit 200;
end;
$$;
revoke all on function private.dm_inbox_groups() from public, anon;
grant execute on function private.dm_inbox_groups() to authenticated;

create or replace function public.dm_inbox_groups()
returns table (
  id                     uuid,
  creator_id             uuid,
  title                  text,
  last_message_at        timestamptz,
  last_message_preview   text,
  last_message_sender_id uuid,
  joined_at              timestamptz,
  left_at                timestamptz,
  removed                boolean,
  last_read_at           timestamptz,
  unread_count           integer,
  archived_at            timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.dm_inbox_groups();
$$;
revoke all on function public.dm_inbox_groups() from public, anon;
grant execute on function public.dm_inbox_groups() to authenticated;

-- Another device archiving or deleting moves the row here too.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_thread_states'
  ) then
    alter publication supabase_realtime add table public.dm_thread_states;
  end if;
end $$;
