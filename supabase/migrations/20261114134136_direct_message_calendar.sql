-- Direct calendars use the same dates, attendance and message mark as group
-- calendars. They belong to the two people, without creating a second chat.
create table public.dm_events (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references public.profiles(id) on delete cascade,
  peer_id uuid not null references public.profiles(id) on delete cascade,
  pair_key text generated always as (least(creator_id, peer_id)::text || ':' || greatest(creator_id, peer_id)::text) stored,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  note text check (note is null or char_length(note) <= 1000),
  all_day boolean not null default true,
  starts_on date not null,
  ends_on date not null,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (creator_id <> peer_id),
  check (ends_on >= starts_on and ends_on - starts_on <= 366),
  check (all_day or (starts_at is not null and ends_at is not null and ends_at >= starts_at))
);
create index dm_events_pair_days_idx on public.dm_events(pair_key, starts_on, ends_on);
create index dm_events_peer_idx on public.dm_events(peer_id);
create index dm_events_creator_idx on public.dm_events(creator_id);

create table public.dm_event_attendees (
  event_id uuid not null references public.dm_events(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(event_id, profile_id)
);
create index dm_event_attendees_profile_idx on public.dm_event_attendees(profile_id);

create function private.can_read_dm_calendar(p_creator uuid, p_peer uuid, p_viewer uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_viewer = (select auth.uid()) and p_viewer in (p_creator, p_peer) and not exists (
    select 1 from public.profile_blocks b
    where (b.blocker_id = p_creator and b.blocked_id = p_peer)
       or (b.blocker_id = p_peer and b.blocked_id = p_creator)
  );
$$;
revoke all on function private.can_read_dm_calendar(uuid, uuid, uuid) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.can_read_dm_calendar(uuid, uuid, uuid) to authenticated;

create function private.touch_dm_event() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.creator_id := old.creator_id;
  new.peer_id := old.peer_id;
  new.created_at := old.created_at;
  new.updated_at := now();
  return new;
end;
$$;
create trigger dm_events_touch before update on public.dm_events
for each row execute function private.touch_dm_event();

alter table public.dm_events enable row level security;
alter table public.dm_event_attendees enable row level security;
create policy "Participants read direct events" on public.dm_events for select to authenticated
using (private.can_read_dm_calendar(creator_id, peer_id, (select auth.uid())));
create policy "Creators edit direct events" on public.dm_events for update to authenticated
using (creator_id = (select auth.uid()) and private.can_read_dm_calendar(creator_id, peer_id, (select auth.uid())))
with check (creator_id = (select auth.uid()) and private.can_read_dm_calendar(creator_id, peer_id, (select auth.uid())));
create policy "Creators delete direct events" on public.dm_events for delete to authenticated
using (creator_id = (select auth.uid()) and private.can_read_dm_calendar(creator_id, peer_id, (select auth.uid())));
create policy "Participants read direct attendance" on public.dm_event_attendees for select to authenticated
using (exists (select 1 from public.dm_events e where e.id = event_id));
create policy "Participants join direct events" on public.dm_event_attendees for insert to authenticated
with check (profile_id = (select auth.uid()) and exists (select 1 from public.dm_events e where e.id = event_id));
create policy "Participants leave direct events" on public.dm_event_attendees for delete to authenticated
using (profile_id = (select auth.uid()) and exists (select 1 from public.dm_events e where e.id = event_id));
create policy "Second factor required" on public.dm_events as restrictive to authenticated
using (public.session_meets_mfa()) with check (public.session_meets_mfa());
create policy "Second factor required" on public.dm_event_attendees as restrictive to authenticated
using (public.session_meets_mfa()) with check (public.session_meets_mfa());
grant select, delete on public.dm_events to authenticated;
grant update(title, note, all_day, starts_on, ends_on, starts_at, ends_at) on public.dm_events to authenticated;
grant select, insert, delete on public.dm_event_attendees to authenticated;
grant select, insert, update, delete on public.dm_events, public.dm_event_attendees to service_role;

create function private.create_dm_event(
  p_peer uuid, p_title text, p_starts_on date, p_ends_on date,
  p_all_day boolean, p_starts_at timestamptz, p_ends_at timestamptz,
  p_note text, p_announce boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_title text := btrim(coalesce(p_title, ''));
  v_ends date := coalesce(p_ends_on, p_starts_on);
begin
  if v_uid is null or not public.session_meets_mfa() or not public.can_dm(v_uid, p_peer) then
    raise exception 'not_allowed_to_create_event' using errcode = '42501';
  end if;
  insert into public.dm_events(creator_id, peer_id, title, note, all_day, starts_on, ends_on, starts_at, ends_at)
  values(v_uid, p_peer, v_title, nullif(btrim(p_note), ''), coalesce(p_all_day, true), p_starts_on, v_ends,
    case when coalesce(p_all_day, true) then null else p_starts_at end,
    case when coalesce(p_all_day, true) then null else p_ends_at end)
  returning id into v_id;
  if coalesce(p_announce, true) then
    perform public.send_direct_message_media(p_peer,
      '📅 ' || v_title || E'\n#event:' || v_id::text || ':' || to_char(p_starts_on, 'YYYY-MM-DD') || ':' || to_char(v_ends, 'YYYY-MM-DD'), '[]'::jsonb);
  end if;
  return v_id;
end;
$$;
revoke all on function private.create_dm_event(uuid,text,date,date,boolean,timestamptz,timestamptz,text,boolean) from public, anon;
grant execute on function private.create_dm_event(uuid,text,date,date,boolean,timestamptz,timestamptz,text,boolean) to authenticated;
create function public.create_dm_event(
  p_peer uuid, p_title text, p_starts_on date, p_ends_on date,
  p_all_day boolean default true, p_starts_at timestamptz default null, p_ends_at timestamptz default null,
  p_note text default null, p_announce boolean default true
) returns uuid language sql security invoker set search_path = '' as $$
  select private.create_dm_event(p_peer,p_title,p_starts_on,p_ends_on,p_all_day,p_starts_at,p_ends_at,p_note,p_announce);
$$;
revoke all on function public.create_dm_event(uuid,text,date,date,boolean,timestamptz,timestamptz,text,boolean) from public, anon;
grant execute on function public.create_dm_event(uuid,text,date,date,boolean,timestamptz,timestamptz,text,boolean) to authenticated;

-- A registration changes the event's revision, so every existing group/web
-- calendar subscription also refreshes its participant list immediately.
create function private.touch_event_attendance() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_event uuid := case when tg_op = 'DELETE' then old.event_id else new.event_id end;
begin
  if tg_table_name = 'dm_group_event_attendees' then
    update public.dm_group_events set updated_at = now() where id = v_event;
  else
    update public.dm_events set updated_at = now() where id = v_event;
  end if;
  return null;
end;
$$;
revoke all on function private.touch_event_attendance() from public, anon, authenticated;
create trigger dm_event_attendance_changed after insert or delete on public.dm_event_attendees
for each row execute function private.touch_event_attendance();
create trigger dm_group_event_attendance_changed after insert or delete on public.dm_group_event_attendees
for each row execute function private.touch_event_attendance();

alter table public.dm_events replica identity full;
alter table public.dm_event_attendees replica identity full;
do $$ begin
  if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='dm_events') then
    alter publication supabase_realtime add table public.dm_events;
  end if;
  if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='dm_event_attendees') then
    alter publication supabase_realtime add table public.dm_event_attendees;
  end if;
end $$;
