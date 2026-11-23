-- Group membership windows, archives and "delete for me"
-- (20261122100000_dm_group_membership_window, 20261122100100_dm_thread_archives).
--
-- Run with psql -v ON_ERROR_STOP=1 against a DISPOSABLE database that has
-- every migration applied (Supabase roles: anon, authenticated, service_role).
-- No wrapping transaction: the reading windows compare timestamps, and now()
-- only moves between transactions. The fixture uses its own ids and removes
-- them at the end.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
-- A run that stopped half-way left its fixture behind.
delete from public.dm_groups where title = 'Rules' and creator_id = '0c000000-0000-4000-8000-00000000000a';
delete from auth.users where id::text like '0c000000-%';
delete from public.profiles where id::text like '0c000000-%';

-- a: creator, b: member, c: added later, d: added by c, e: outsider.
insert into auth.users(id) values
 ('0c000000-0000-4000-8000-00000000000a'),('0c000000-0000-4000-8000-00000000000b'),
 ('0c000000-0000-4000-8000-00000000000c'),('0c000000-0000-4000-8000-00000000000d'),
 ('0c000000-0000-4000-8000-00000000000e');
insert into public.profiles(id, username)
 select id, 'rules_' || right(id::text, 1) from auth.users where id::text like '0c000000-%'
 on conflict (id) do nothing;
insert into public.profile_follows(follower_id, following_id) values
 ('0c000000-0000-4000-8000-00000000000a','0c000000-0000-4000-8000-00000000000b'),
 ('0c000000-0000-4000-8000-00000000000b','0c000000-0000-4000-8000-00000000000a'),
 ('0c000000-0000-4000-8000-00000000000a','0c000000-0000-4000-8000-00000000000c'),
 ('0c000000-0000-4000-8000-00000000000c','0c000000-0000-4000-8000-00000000000a'),
 ('0c000000-0000-4000-8000-00000000000b','0c000000-0000-4000-8000-00000000000c'),
 ('0c000000-0000-4000-8000-00000000000c','0c000000-0000-4000-8000-00000000000b'),
 ('0c000000-0000-4000-8000-00000000000c','0c000000-0000-4000-8000-00000000000d'),
 ('0c000000-0000-4000-8000-00000000000d','0c000000-0000-4000-8000-00000000000c')
 on conflict do nothing;
insert into public.profile_friends(profile_a, profile_b) values
 ('0c000000-0000-4000-8000-00000000000a','0c000000-0000-4000-8000-00000000000b'),
 ('0c000000-0000-4000-8000-00000000000a','0c000000-0000-4000-8000-00000000000c'),
 ('0c000000-0000-4000-8000-00000000000b','0c000000-0000-4000-8000-00000000000c'),
 ('0c000000-0000-4000-8000-00000000000c','0c000000-0000-4000-8000-00000000000d')
 on conflict do nothing;

create temp table ids(name text primary key, id uuid);
grant all on ids to authenticated;

set role authenticated;

-- ── a creates the group with b; m1 is sent before c arrives ───────────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000a';
insert into ids select 'g', public.create_dm_group('Rules', array['0c000000-0000-4000-8000-00000000000b'::uuid]);
insert into ids select 'm1', public.send_dm_group_message((select id from ids where name='g'), 'before c');

-- ── rule 1: b (not the creator) adds c ─────────────────────────────────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000b';
select public.manage_dm_group((select id from ids where name='g'), 'Rules',
  array['0c000000-0000-4000-8000-00000000000c'::uuid], '{}');
insert into ids select 'm2', public.send_dm_group_message((select id from ids where name='g'), 'after c');

-- ── rule 2: c reads from their arrival only ────────────────────────────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000c';
do $$begin
 assert not exists (select 1 from public.dm_group_messages where id = (select id from ids where name='m1')),
  'an added member read the history from before their arrival';
 assert exists (select 1 from public.dm_group_messages where id = (select id from ids where name='m2')),
  'an added member cannot read what was sent after they arrived';
 assert (select last_message_preview from public.dm_inbox_groups() where id = (select id from ids where name='g')) = 'after c',
  'the inbox preview must come from the member''s own window';
 assert (select unread_count from public.dm_inbox_groups() where id = (select id from ids where name='g')) = 1,
  'unread counts only messages inside the window';
end$$;

-- ── rule 1: c removes a, the creator ───────────────────────────────────────
select public.manage_dm_group((select id from ids where name='g'), 'Rules',
  '{}', array['0c000000-0000-4000-8000-00000000000a'::uuid]);
insert into ids select 'm3', public.send_dm_group_message((select id from ids where name='g'), 'after a left');

-- ── rule 3: a reads up to the removal, read-only, nothing after ────────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000a';
do $$
declare r record;
begin
 assert (select count(*) from public.dm_group_messages where group_id = (select id from ids where name='g')) = 2,
  'a former member reads exactly what was sent while they were in';
 assert not exists (select 1 from public.dm_group_messages where id = (select id from ids where name='m3')),
  'a former member read a message sent after they left';
 assert not exists (select 1 from public.dm_groups where id = (select id from ids where name='g')),
  'the shared group row (and its live preview) must stay hidden from a former member';
 assert (select count(*) from public.dm_group_members where group_id = (select id from ids where name='g')) = 1,
  'a former member sees their own row only';
 assert private.dm_media_allowed('g/' || (select id from ids where name='g') || '/0c000000-0000-4000-8000-00000000000c/p.jpg', auth.uid(), false),
  'a former member opens the photos of their history';
 assert not private.dm_media_allowed('g/' || (select id from ids where name='g') || '/' || auth.uid() || '/p.jpg', auth.uid(), true),
  'a former member uploaded media';
 select * into r from public.dm_inbox_groups() where id = (select id from ids where name='g');
 assert r.left_at is not null and r.removed, 'the inbox row says the member was removed';
 assert r.last_message_preview = 'after c', 'the preview stops at the departure';
 begin
  perform public.send_dm_group_message((select id from ids where name='g'), 'still here?');
  raise exception 'a former member wrote to the group';
 exception when others then if sqlerrm <> 'not_a_member' then raise; end if; end;
 begin
  insert into public.dm_group_message_reactions(message_id, user_id, emoji, group_id)
  values ((select id from ids where name='m2'), auth.uid(), '👍', (select id from ids where name='g'));
  raise exception 'a former member reacted';
 exception when insufficient_privilege then null; end;
 begin
  perform public.manage_dm_group((select id from ids where name='g'), 'Hijack', '{}', array['0c000000-0000-4000-8000-00000000000b'::uuid]);
  raise exception 'a former member managed the group';
 exception when insufficient_privilege then null; end;
 begin
  update public.dm_group_members set left_at = null where group_id = (select id from ids where name='g') and profile_id = auth.uid();
  raise exception 'a former member reopened their window';
 exception when insufficient_privilege then null; end;
 begin
  update public.dm_group_members set joined_at = '2000-01-01' where group_id = (select id from ids where name='g') and profile_id = auth.uid();
  raise exception 'a former member widened their window';
 exception when insufficient_privilege then null; end;
 -- The read cursor is still theirs to move.
 update public.dm_group_members set last_read_at = now() where group_id = (select id from ids where name='g') and profile_id = auth.uid();
end$$;

-- ── b leaves on their own: same window rule, not flagged as removed ───────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000b';
select public.leave_dm_group((select id from ids where name='g'));
do $$begin
 assert (select not removed and left_at is not null from public.dm_inbox_groups() where id = (select id from ids where name='g')),
  'leaving is not a removal';
 assert exists (select 1 from public.dm_group_messages where id = (select id from ids where name='m3')),
  'a member who left keeps what was sent before';
 begin
  perform public.leave_dm_group((select id from ids where name='g'));
  raise exception 'left twice';
 exception when insufficient_privilege then null; end;
end$$;

-- ── c adds d; c archives the group; d writes; it stays archived ───────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000c';
select public.manage_dm_group((select id from ids where name='g'), 'Rules',
  array['0c000000-0000-4000-8000-00000000000d'::uuid], '{}');
select public.set_dm_thread_archived(p_group => (select id from ids where name='g'));
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000d';
insert into ids select 'm4', public.send_dm_group_message((select id from ids where name='g'), 'while archived');
insert into ids select 'm5', public.send_dm_group_message((select id from ids where name='g'), 'still archived');
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000c';
do $$
declare r record;
begin
 select * into r from public.dm_inbox_groups() where id = (select id from ids where name='g');
 assert r.archived_at is not null, 'a new message must not unarchive the group';
 assert r.unread_count = 3, format('archived group shows its unread count (got %s)', r.unread_count);
 assert r.last_message_preview = 'still archived';
end$$;
-- Archiving is personal: d's inbox is unchanged.
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000d';
do $$begin
 assert (select archived_at is null from public.dm_inbox_groups() where id = (select id from ids where name='g')),
  'archiving changed another member''s inbox';
end$$;

-- ── c deletes the group for themselves ─────────────────────────────────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000c';
select public.delete_dm_thread_for_me(p_group => (select id from ids where name='g'));
do $$begin
 assert not exists (select 1 from public.dm_inbox_groups() where id = (select id from ids where name='g')),
  'a deleted group stays in the list';
 assert not exists (select 1 from public.dm_group_messages where group_id = (select id from ids where name='g')),
  'deleted history is still readable';
 assert private.is_dm_group_member((select id from ids where name='g'), auth.uid()),
  'deleting for me must not leave the group';
end$$;
-- Nothing changed for the other members.
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000d';
do $$begin
 assert (select count(*) from public.dm_group_messages where group_id = (select id from ids where name='g')) = 2,
  'deleting for me removed messages for another member';
 assert (select unread_count from public.dm_inbox_groups() where id = (select id from ids where name='g')) = 0;
end$$;
insert into ids select 'm6', public.send_dm_group_message((select id from ids where name='g'), 'hello again');
-- A new message brings it back for c, in the inbox, with only what is new.
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000c';
do $$
declare r record;
begin
 select * into r from public.dm_inbox_groups() where id = (select id from ids where name='g');
 assert r.id is not null and r.archived_at is null and r.unread_count = 1, 'the group comes back with the new message';
 assert (select count(*) from public.dm_group_messages where group_id = (select id from ids where name='g')) = 1;
end$$;

-- ── a former member can delete too, and the group never comes back ────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000a';
select public.delete_dm_thread_for_me(p_group => (select id from ids where name='g'));
do $$begin
 assert not exists (select 1 from public.dm_inbox_groups() where id = (select id from ids where name='g'));
end$$;

-- ── outsiders and direct writes ────────────────────────────────────────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000e';
do $$begin
 begin
  perform public.set_dm_thread_archived(p_group => (select id from ids where name='g'));
  raise exception 'an outsider archived a group';
 exception when insufficient_privilege then null; end;
 begin
  insert into public.dm_thread_states(profile_id, group_id, archived_at) values (auth.uid(), (select id from ids where name='g'), now());
  raise exception 'direct state write';
 exception when insufficient_privilege then null; end;
 assert not exists (select 1 from public.dm_thread_states), 'an outsider read thread states';
end$$;

-- ── 1:1: archive survives a new message; delete is for me only ────────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000a';
insert into ids select 'dm1', (public.send_direct_message('0c000000-0000-4000-8000-00000000000b', 'hi b')).id;
insert into ids select 'conv', conversation_id from public.dm_messages where id = (select id from ids where name='dm1');
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000b';
select public.set_dm_thread_archived(p_conversation => (select id from ids where name='conv'));
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000a';
insert into ids select 'dm2', (public.send_direct_message('0c000000-0000-4000-8000-00000000000b', 'are you there')).id;
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000b';
do $$begin
 assert (select archived_at is not null from public.dm_thread_states where conversation_id = (select id from ids where name='conv')),
  'a new message unarchived the conversation';
 assert (select count(*) from public.dm_messages where recipient_id = auth.uid() and read_at is null) = 2,
  'the archived conversation keeps its unread messages';
end$$;
select public.delete_dm_thread_for_me(p_conversation => (select id from ids where name='conv'));
do $$begin
 assert not exists (select 1 from public.dm_messages where conversation_id = (select id from ids where name='conv')),
  'deleted 1:1 history is still readable';
 assert (select archived_at is null and cleared_at is not null from public.dm_thread_states where conversation_id = (select id from ids where name='conv'));
end$$;
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000a';
do $$begin
 assert (select count(*) from public.dm_messages where conversation_id = (select id from ids where name='conv')) = 2,
  'deleting for me removed messages for the other side';
 assert not exists (select 1 from public.dm_thread_states where conversation_id = (select id from ids where name='conv')), 'the other side sees someone else''s state';
end$$;
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000e';
do $$begin
 begin
  perform public.delete_dm_thread_for_me(p_conversation => (select id from ids where name='conv'));
  raise exception 'an outsider deleted a conversation';
 exception when insufficient_privilege then null; end;
end$$;

-- ── calls ring active members only ─────────────────────────────────────────
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000d';
select public.start_call(null, (select id from ids where name='g'), 'audio');
reset role;
do $$begin
 assert (select array_agg(user_id order by user_id)::text from public.call_participants p join public.calls c on c.id = p.call_id
         where c.group_id = (select id from ids where name='g'))
   = '{0c000000-0000-4000-8000-00000000000c,0c000000-0000-4000-8000-00000000000d}',
  'a group call rang a former member';
end$$;

-- ── re-adding a former member opens a new window ───────────────────────────
set role authenticated;
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000c';
select public.manage_dm_group((select id from ids where name='g'), 'Rules',
  array['0c000000-0000-4000-8000-00000000000b'::uuid], '{}');
set request.jwt.claim.sub = '0c000000-0000-4000-8000-00000000000b';
do $$begin
 assert private.is_dm_group_member((select id from ids where name='g'), auth.uid());
 assert not exists (select 1 from public.dm_group_messages where id = (select id from ids where name='m6')),
  're-added member read what was sent while they were away';
end$$;

reset role;
delete from public.calls where group_id = (select id from ids where name='g');
delete from public.dm_groups where id = (select id from ids where name='g');
delete from public.dm_conversations where id = (select id from ids where name='conv');
delete from auth.users where id::text like '0c000000-%';
delete from public.profiles where id::text like '0c000000-%';
\echo dmGroupRules ok
