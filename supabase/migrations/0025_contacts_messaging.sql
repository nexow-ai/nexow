-- Contacts (mutual follows), blocking, and 1:1 private direct messaging.
--
-- Builds on 0013_social (profile_follows is the source of truth for the social
-- graph). A *contact* is a mutual follow: A follows B AND B follows A. The
-- profile_contacts table is maintained automatically by triggers on
-- profile_follows so it can never drift from the graph. Blocking severs any
-- follow (and therefore any contact) between two users in both directions.
--
-- DM permission rule (enforced server-side, not just in the UI):
--   A may message B  iff  B follows A  AND  neither has blocked the other.
-- This yields: contacts (mutual) message both ways; you may message your
-- followers one-way; you cannot message someone you only follow until they
-- follow you back. See public.can_dm() below for the exact predicate.
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- Contacts: one canonical row per mutual-follow pair, ordered (profile_a <
-- profile_b) so a pair maps to exactly one row regardless of who followed first.
-- Rows are written/removed only by the trigger below — never directly by users.
-- ---------------------------------------------------------------------------
create table if not exists public.profile_contacts (
  profile_a  uuid not null references public.profiles(id) on delete cascade,
  profile_b  uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),

  primary key (profile_a, profile_b),
  constraint profile_contacts_order check (profile_a < profile_b)
);

create index if not exists profile_contacts_b_idx
  on public.profile_contacts (profile_b);

alter table public.profile_contacts enable row level security;

-- Participants read their own contacts. No write policies: the trigger (security
-- definer) is the only writer, so a client can never forge a contact.
drop policy if exists "Users read their own contacts" on public.profile_contacts;
create policy "Users read their own contacts"
  on public.profile_contacts for select
  using ((select auth.uid()) in (profile_a, profile_b));

-- ---------------------------------------------------------------------------
-- Blocks: blocker_id has blocked blocked_id. Directed, one row per pair/direction.
-- Only the blocker can see/create/remove their own blocks.
-- ---------------------------------------------------------------------------
create table if not exists public.profile_blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),

  primary key (blocker_id, blocked_id),
  constraint profile_blocks_no_self check (blocker_id <> blocked_id)
);

create index if not exists profile_blocks_blocked_idx
  on public.profile_blocks (blocked_id);

alter table public.profile_blocks enable row level security;

drop policy if exists "Users read their own blocks" on public.profile_blocks;
create policy "Users read their own blocks"
  on public.profile_blocks for select
  using ((select auth.uid()) = blocker_id);

drop policy if exists "Users create their own blocks" on public.profile_blocks;
create policy "Users create their own blocks"
  on public.profile_blocks for insert
  with check ((select auth.uid()) = blocker_id);

drop policy if exists "Users delete their own blocks" on public.profile_blocks;
create policy "Users delete their own blocks"
  on public.profile_blocks for delete
  using ((select auth.uid()) = blocker_id);

-- ---------------------------------------------------------------------------
-- Maintain profile_contacts from profile_follows.
--   INSERT: a new follow completes a mutual pair only if the reverse follow
--           already exists — then create the canonical contact row.
--   DELETE: either direction going away breaks mutuality, so drop the pair's
--           contact (idempotent; no-op if it wasn't a contact).
-- security definer: the follower is not the "other" user, so the contact
-- write must bypass RLS. Ordered (least, greatest) to hit the single PK row.
-- ---------------------------------------------------------------------------
create or replace function public.sync_contact_on_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if exists (
      select 1 from public.profile_follows f
      where f.follower_id = new.following_id and f.following_id = new.follower_id
    ) then
      insert into public.profile_contacts (profile_a, profile_b)
      values (least(new.follower_id, new.following_id), greatest(new.follower_id, new.following_id))
      on conflict do nothing;
    end if;
  elsif tg_op = 'DELETE' then
    delete from public.profile_contacts
    where profile_a = least(old.follower_id, old.following_id)
      and profile_b = greatest(old.follower_id, old.following_id);
  end if;
  return null;
end;
$$;

drop trigger if exists profile_follows_sync_contact on public.profile_follows;
create trigger profile_follows_sync_contact
  after insert or delete on public.profile_follows
  for each row execute procedure public.sync_contact_on_follow();

-- ---------------------------------------------------------------------------
-- Blocking side effect: when a block is created, remove any follow in either
-- direction between the two users. Each deleted follow fires the trigger above,
-- which removes the mutual contact — so a block cleanly severs the relationship.
-- security definer: deleting the *other* user's follow bypasses the owner-only
-- delete policy on profile_follows.
-- ---------------------------------------------------------------------------
create or replace function public.sever_follows_on_block()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.profile_follows
  where (follower_id = new.blocker_id and following_id = new.blocked_id)
     or (follower_id = new.blocked_id and following_id = new.blocker_id);
  return null;
end;
$$;

drop trigger if exists profile_blocks_sever_follows on public.profile_blocks;
create trigger profile_blocks_sever_follows
  after insert on public.profile_blocks
  for each row execute procedure public.sever_follows_on_block();

-- ---------------------------------------------------------------------------
-- DM permission predicate. Central definition of the asymmetric send rule so
-- both the send RPC and the messages RLS insert check share one source of truth.
--   p_sender may message p_recipient iff the recipient follows the sender and
--   neither party has blocked the other.
-- security definer so it can read the recipient's follows/blocks regardless of
-- the caller's RLS view.
-- ---------------------------------------------------------------------------
create or replace function public.can_dm(p_sender uuid, p_recipient uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    p_sender is not null
    and p_recipient is not null
    and p_sender <> p_recipient
    and exists (
      -- recipient follows sender ⇒ sender may message their follower
      select 1 from public.profile_follows f
      where f.follower_id = p_recipient and f.following_id = p_sender
    )
    and not exists (
      -- a block in either direction forbids messaging
      select 1 from public.profile_blocks b
      where (b.blocker_id = p_sender and b.blocked_id = p_recipient)
         or (b.blocker_id = p_recipient and b.blocked_id = p_sender)
    );
$$;

-- ---------------------------------------------------------------------------
-- Conversations: one canonical 1:1 row per ordered pair (profile_a < profile_b),
-- with denormalized last-message fields so the list can render without a join.
-- Created lazily by the send RPC; never inserted directly by clients.
-- ---------------------------------------------------------------------------
create table if not exists public.dm_conversations (
  id                     uuid primary key default gen_random_uuid(),
  profile_a              uuid not null references public.profiles(id) on delete cascade,
  profile_b              uuid not null references public.profiles(id) on delete cascade,
  last_message_at        timestamptz,
  last_message_body      text,
  last_message_sender_id uuid references public.profiles(id) on delete set null,
  created_at             timestamptz not null default now(),

  constraint dm_conversations_pair unique (profile_a, profile_b),
  constraint dm_conversations_order check (profile_a < profile_b)
);

create index if not exists dm_conversations_b_idx
  on public.dm_conversations (profile_b);
create index if not exists dm_conversations_recent_idx
  on public.dm_conversations (last_message_at desc);

alter table public.dm_conversations enable row level security;

-- Participants read their conversation only while no block stands between them.
drop policy if exists "Participants read their conversations" on public.dm_conversations;
create policy "Participants read their conversations"
  on public.dm_conversations for select
  using (
    (select auth.uid()) in (profile_a, profile_b)
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = profile_a and b.blocked_id = profile_b)
         or (b.blocker_id = profile_b and b.blocked_id = profile_a)
    )
  );

-- ---------------------------------------------------------------------------
-- Messages: append-only chat lines. recipient_id is denormalized off the
-- conversation so RLS, unread queries, and Realtime filters need no join.
-- ---------------------------------------------------------------------------
create table if not exists public.dm_messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.dm_conversations(id) on delete cascade,
  sender_id       uuid not null references public.profiles(id) on delete cascade,
  recipient_id    uuid not null references public.profiles(id) on delete cascade,
  body            text not null,
  read_at         timestamptz,
  created_at      timestamptz not null default now(),

  constraint dm_messages_body_len check (char_length(body) between 1 and 4000)
);

create index if not exists dm_messages_conversation_created_idx
  on public.dm_messages (conversation_id, created_at);
create index if not exists dm_messages_unread_idx
  on public.dm_messages (recipient_id) where read_at is null;

alter table public.dm_messages enable row level security;

-- Read: participants only, and only while unblocked (mirrors the conversation).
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
  );

-- Insert: defense-in-depth alongside the send RPC. The sender must be the
-- caller, the send rule must hold, and the target conversation must be the
-- canonical row for this sender/recipient pair.
drop policy if exists "Senders insert allowed messages" on public.dm_messages;
create policy "Senders insert allowed messages"
  on public.dm_messages for insert
  with check (
    (select auth.uid()) = sender_id
    and public.can_dm(sender_id, recipient_id)
    and exists (
      select 1 from public.dm_conversations c
      where c.id = conversation_id
        and c.profile_a = least(sender_id, recipient_id)
        and c.profile_b = greatest(sender_id, recipient_id)
    )
  );

-- Update: recipients mark their received messages read (read_at). Restricted to
-- the recipient's own rows on both sides so senders can't tamper with read state.
drop policy if exists "Recipients update their messages" on public.dm_messages;
create policy "Recipients update their messages"
  on public.dm_messages for update
  using ((select auth.uid()) = recipient_id)
  with check ((select auth.uid()) = recipient_id);

-- ---------------------------------------------------------------------------
-- send_direct_message: validate permission, lazily create/find the canonical
-- conversation, insert the message, bump the conversation's last-message fields,
-- and return the inserted row. security definer so conversation creation +
-- last-message update run regardless of the caller's RLS view; permission is
-- checked explicitly via can_dm() first.
-- ---------------------------------------------------------------------------
create or replace function public.send_direct_message(p_recipient uuid, p_body text)
returns public.dm_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sender uuid := (select auth.uid());
  v_body   text := btrim(coalesce(p_body, ''));
  v_a      uuid;
  v_b      uuid;
  v_conv   uuid;
  v_msg    public.dm_messages;
begin
  if v_sender is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if v_body = '' or char_length(v_body) > 4000 then
    raise exception 'message body must be 1-4000 characters' using errcode = '22023';
  end if;
  if not public.can_dm(v_sender, p_recipient) then
    raise exception 'not allowed to message this user' using errcode = '42501';
  end if;

  v_a := least(v_sender, p_recipient);
  v_b := greatest(v_sender, p_recipient);

  insert into public.dm_conversations (profile_a, profile_b)
  values (v_a, v_b)
  on conflict (profile_a, profile_b) do nothing;

  select id into v_conv
  from public.dm_conversations
  where profile_a = v_a and profile_b = v_b;

  insert into public.dm_messages (conversation_id, sender_id, recipient_id, body)
  values (v_conv, v_sender, p_recipient, v_body)
  returning * into v_msg;

  update public.dm_conversations
  set last_message_at        = v_msg.created_at,
      last_message_body      = v_msg.body,
      last_message_sender_id = v_sender
  where id = v_conv;

  return v_msg;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants. Contacts/conversations are read-only to clients (trigger/RPC owned).
-- Blocks are user-managed. Messages allow direct insert (guarded by the RLS
-- check above) and update (read receipts); the send RPC is the primary path.
-- ---------------------------------------------------------------------------
grant select on table public.profile_contacts to authenticated;
grant select, insert, delete on table public.profile_blocks to authenticated;
grant select on table public.dm_conversations to authenticated;
grant select, insert, update on table public.dm_messages to authenticated;
grant execute on function public.can_dm(uuid, uuid) to authenticated;
grant execute on function public.send_direct_message(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime (idempotent add), following the 0013/0015 pattern, so the relation
-- lists and the chat update live.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profile_contacts'
  ) then
    alter publication supabase_realtime add table public.profile_contacts;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profile_blocks'
  ) then
    alter publication supabase_realtime add table public.profile_blocks;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_conversations'
  ) then
    alter publication supabase_realtime add table public.dm_conversations;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_messages'
  ) then
    alter publication supabase_realtime add table public.dm_messages;
  end if;
end $$;
