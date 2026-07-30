-- Connection requests: an explicit, note-bearing handshake that turns two
-- strangers into contacts.
--
-- Until now the only way into a mutual relationship was for both sides to
-- follow each other independently, and the DM rule (0025: A may message B iff B
-- follows A) meant a stranger had no way to *ask*. Following someone is a
-- one-way signal that carries no message and grants the follower nothing; the
-- would-be contact had to hope the other person noticed and followed back.
--
-- A connection request is that missing ask. It carries:
--   * an optional note   — why you want to connect, up to 500 chars;
--   * an optional email  — a contact address the requester CHOOSES to share.
--     Nothing reads auth.users here: the address is whatever the requester
--     typed, stored on the request row, and readable only by the two
--     participants (RLS below). Leaving it blank shares nothing.
--
-- Accepting is the whole point: accept_connection_request inserts BOTH follows,
-- which makes the pair mutual, which fires the 0025 trigger that writes the
-- profile_contacts row, which makes can_dm() true in both directions. So one
-- accept yields "we follow each other and can DM" without this migration ever
-- touching profile_contacts or the DM tables directly — the existing graph does
-- all of it. Declining leaves the graph completely untouched.
--
-- Trust model: clients may SELECT their own request rows and nothing else. Every
-- state change goes through a security-definer RPC that re-checks who the caller
-- is, so a request can't be forged, self-accepted, or answered by a bystander.
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- The request rows. Directed (requester → recipient) and kept after they are
-- answered: status is the history, not a tombstone. 'cancelled' is the
-- requester withdrawing; 'declined' is the recipient saying no.
-- ---------------------------------------------------------------------------
create table if not exists public.profile_connection_requests (
  id            uuid primary key default gen_random_uuid(),
  requester_id  uuid not null references public.profiles(id) on delete cascade,
  recipient_id  uuid not null references public.profiles(id) on delete cascade,
  note          text,
  contact_email text,
  status        text not null default 'pending'
                  check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  created_at    timestamptz not null default now(),
  responded_at  timestamptz,

  constraint profile_connection_requests_no_self
    check (requester_id <> recipient_id),
  constraint profile_connection_requests_note_len
    check (note is null or char_length(note) <= 500),
  -- Shape-only validation. A real address is proven by mail arriving, not by a
  -- regex, so this rejects the obviously-broken and gets out of the way.
  constraint profile_connection_requests_email_shape
    check (
      contact_email is null
      or (
        char_length(contact_email) between 3 and 254
        and contact_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      )
    )
);

-- At most one LIVE request per direction. Answered rows fall out of the index,
-- so history accumulates freely while "already asked" stays a unique violation.
create unique index if not exists profile_connection_requests_pending_idx
  on public.profile_connection_requests (requester_id, recipient_id)
  where status = 'pending';

-- The two inbox queries: what's waiting for me, what I've sent.
create index if not exists profile_connection_requests_recipient_idx
  on public.profile_connection_requests (recipient_id, status, created_at desc);
create index if not exists profile_connection_requests_requester_idx
  on public.profile_connection_requests (requester_id, status, created_at desc);

alter table public.profile_connection_requests enable row level security;

-- Participants read their own rows — this is what exposes the note and the
-- shared email, to exactly two people. No insert/update/delete policies: the
-- RPCs below (security definer) are the only writers.
drop policy if exists "Participants read their connection requests"
  on public.profile_connection_requests;
create policy "Participants read their connection requests"
  on public.profile_connection_requests for select
  using ((select auth.uid()) in (requester_id, recipient_id));

-- ---------------------------------------------------------------------------
-- Notifications carry the request id so the inbox can open the exact row (the
-- existing post_id/comment_id columns don't fit a request). Cascade: deleting a
-- request takes its notifications with it.
-- ---------------------------------------------------------------------------
alter table public.profile_notifications
  add column if not exists request_id uuid
    references public.profile_connection_requests(id) on delete cascade;

alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in (
      'like', 'comment', 'follow', 'mention', 'reply', 'install',
      'connection_request', 'connection_accepted'
    ));

-- ---------------------------------------------------------------------------
-- Accepting inserts two follows in one transaction, and 0015's follow trigger
-- would turn that into two "followed you" notifications on top of the
-- "accepted your request" one — three alerts for a single handshake, two of
-- them telling each side something they just did themselves.
--
-- So notify_on_follow learns one escape hatch: a transaction-local GUC the
-- accept path sets. Anything else inserting a follow still notifies exactly as
-- before (the 0051 unread-dedupe body is preserved verbatim).
-- ---------------------------------------------------------------------------
create or replace function public.notify_on_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Set only by accept_connection_request, and only for its own transaction.
  if coalesce(current_setting('nexow.suppress_follow_notify', true), '') = 'on' then
    return null;
  end if;

  insert into public.profile_notifications (recipient_id, actor_id, type)
  select new.following_id, new.follower_id, 'follow'
  where not exists (
    select 1 from public.profile_notifications n
    where n.recipient_id = new.following_id
      and n.actor_id = new.follower_id
      and n.type = 'follow'
      and n.read = false
  );
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- A new pending request notifies the recipient. Trigger-owned like every other
-- notification source, so the RPC can't "forget" to alert anyone.
-- ---------------------------------------------------------------------------
create or replace function public.notify_on_connection_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'pending' then
    insert into public.profile_notifications (recipient_id, actor_id, type, request_id)
    values (new.recipient_id, new.requester_id, 'connection_request', new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists profile_connection_requests_notify
  on public.profile_connection_requests;
create trigger profile_connection_requests_notify
  after insert on public.profile_connection_requests
  for each row execute procedure public.notify_on_connection_request();

-- ---------------------------------------------------------------------------
-- send_connection_request: the ask.
--
-- Refuses, with a distinct message the client maps to a translated string:
--   blocked          — a block stands in either direction
--   alreadyConnected — the pair is already a mutual follow (contacts)
--   alreadyPending   — this exact request is already waiting
--   incomingPending  — THEY asked YOU first; answer that instead of duplicating
--   declinedRecently — they said no less than 7 days ago
--
-- The cooldown is deliberate: a decline that can be re-sent instantly is not a
-- decline, it's a rate limit of zero. Seven days is long enough that "no" holds
-- and short enough that a genuine second attempt is still possible.
-- ---------------------------------------------------------------------------
create or replace function public.send_connection_request(
  p_recipient uuid,
  p_note      text default null,
  p_email     text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_requester uuid := (select auth.uid());
  v_note      text := nullif(btrim(coalesce(p_note, '')), '');
  v_email     text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_id        uuid;
begin
  if v_requester is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if p_recipient is null or p_recipient = v_requester then
    raise exception 'invalidRecipient' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = p_recipient) then
    raise exception 'invalidRecipient' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'noteTooLong' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalidEmail' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.profile_blocks b
    where (b.blocker_id = v_requester and b.blocked_id = p_recipient)
       or (b.blocker_id = p_recipient and b.blocked_id = v_requester)
  ) then
    raise exception 'blocked' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.profile_contacts c
    where c.profile_a = least(v_requester, p_recipient)
      and c.profile_b = greatest(v_requester, p_recipient)
  ) then
    raise exception 'alreadyConnected' using errcode = '23505';
  end if;

  if exists (
    select 1 from public.profile_connection_requests r
    where r.requester_id = p_recipient
      and r.recipient_id = v_requester
      and r.status = 'pending'
  ) then
    raise exception 'incomingPending' using errcode = '23505';
  end if;

  if exists (
    select 1 from public.profile_connection_requests r
    where r.requester_id = v_requester
      and r.recipient_id = p_recipient
      and r.status = 'pending'
  ) then
    raise exception 'alreadyPending' using errcode = '23505';
  end if;

  if exists (
    select 1 from public.profile_connection_requests r
    where r.requester_id = v_requester
      and r.recipient_id = p_recipient
      and r.status = 'declined'
      and r.responded_at > now() - interval '7 days'
  ) then
    raise exception 'declinedRecently' using errcode = '42501';
  end if;

  insert into public.profile_connection_requests (requester_id, recipient_id, note, contact_email)
  values (v_requester, p_recipient, v_note, v_email)
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- respond_connection_request: the recipient's answer. Returns the final status.
--
-- Accept is where the whole feature pays off: two follows go in, the 0025
-- trigger sees a mutual pair and writes profile_contacts, and can_dm() flips
-- true both ways. `on conflict do nothing` keeps it correct when one side
-- already followed the other.
-- ---------------------------------------------------------------------------
create or replace function public.respond_connection_request(
  p_request uuid,
  p_accept  boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_req public.profile_connection_requests;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;

  select * into v_req
  from public.profile_connection_requests
  where id = p_request
  for update;

  if v_req.id is null then
    raise exception 'notFound' using errcode = '22023';
  end if;
  if v_req.recipient_id <> v_uid then
    raise exception 'notRecipient' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'alreadyAnswered' using errcode = '22023';
  end if;

  if not p_accept then
    update public.profile_connection_requests
    set status = 'declined', responded_at = now()
    where id = p_request;
    -- The recipient's own inbox row for this request is noise once answered.
    delete from public.profile_notifications
    where request_id = p_request and recipient_id = v_uid;
    return 'declined';
  end if;

  -- A block landing between the ask and the answer voids the request.
  if exists (
    select 1 from public.profile_blocks b
    where (b.blocker_id = v_req.requester_id and b.blocked_id = v_req.recipient_id)
       or (b.blocker_id = v_req.recipient_id and b.blocked_id = v_req.requester_id)
  ) then
    raise exception 'blocked' using errcode = '42501';
  end if;

  -- One handshake, one notification: silence the per-follow alerts for the two
  -- inserts below (transaction-local — is_local = true).
  perform set_config('nexow.suppress_follow_notify', 'on', true);

  insert into public.profile_follows (follower_id, following_id)
  values (v_req.requester_id, v_req.recipient_id)
  on conflict do nothing;

  insert into public.profile_follows (follower_id, following_id)
  values (v_req.recipient_id, v_req.requester_id)
  on conflict do nothing;

  perform set_config('nexow.suppress_follow_notify', 'off', true);

  update public.profile_connection_requests
  set status = 'accepted', responded_at = now()
  where id = p_request;

  delete from public.profile_notifications
  where request_id = p_request and recipient_id = v_uid;

  insert into public.profile_notifications (recipient_id, actor_id, type, request_id)
  values (v_req.requester_id, v_uid, 'connection_accepted', p_request);

  return 'accepted';
end;
$$;

-- ---------------------------------------------------------------------------
-- cancel_connection_request: the requester withdrawing. Takes the recipient's
-- pending inbox row with it — a withdrawn ask should not still be answerable.
-- ---------------------------------------------------------------------------
create or replace function public.cancel_connection_request(p_request uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_req public.profile_connection_requests;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;

  select * into v_req
  from public.profile_connection_requests
  where id = p_request
  for update;

  if v_req.id is null then
    raise exception 'notFound' using errcode = '22023';
  end if;
  if v_req.requester_id <> v_uid then
    raise exception 'notRequester' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'alreadyAnswered' using errcode = '22023';
  end if;

  update public.profile_connection_requests
  set status = 'cancelled', responded_at = now()
  where id = p_request;

  delete from public.profile_notifications
  where request_id = p_request and type = 'connection_request';

  return 'cancelled';
end;
$$;

-- ---------------------------------------------------------------------------
-- Blocking voids pending requests in both directions, alongside the follow
-- severing 0025 already does. Same trigger, extended — a block should leave no
-- live thread between the two accounts.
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

  update public.profile_connection_requests
  set status = 'cancelled', responded_at = now()
  where status = 'pending'
    and (
      (requester_id = new.blocker_id and recipient_id = new.blocked_id)
      or (requester_id = new.blocked_id and recipient_id = new.blocker_id)
    );

  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants. Read-only to clients; every mutation is an RPC.
-- ---------------------------------------------------------------------------
grant select on table public.profile_connection_requests to authenticated;
grant execute on function public.send_connection_request(uuid, text, text) to authenticated;
grant execute on function public.respond_connection_request(uuid, boolean) to authenticated;
grant execute on function public.cancel_connection_request(uuid) to authenticated;

-- Realtime so an incoming request lands live in the recipient's Requests tab,
-- and the requester sees the status flip the moment it is answered.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profile_connection_requests'
  ) then
    alter publication supabase_realtime add table public.profile_connection_requests;
  end if;
end $$;
