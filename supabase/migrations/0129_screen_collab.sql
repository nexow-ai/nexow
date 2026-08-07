-- LIVE SCREEN COLLABORATION — the projection two people edit at once.
--
-- An owner turns one of their screens into a live session and invites contacts
-- (mutual follows, the `are_friends` graph 0116 maintains). Everyone in the
-- session sees the same canvas, each other's cursors, and every move / resize /
-- widget / prompt as it lands.
--
-- THE PROBLEM THIS SCHEMA SOLVES. A screen lives in the owner's
-- `workspace_layouts` row and its widgets in `user_docs`, both owner-only RLS.
-- A guest cannot read either, and must not be able to — those rows are the
-- owner's whole account, not one screen. So a live session gets its own
-- PROJECTION of exactly one screen, RLS'd to the session's members:
--
--   screen_collab_layout  one row, the screen's geometry, CAS'd on `rev`.
--                         Small and written constantly (every gesture).
--   screen_collab_docs    per-entity records, mirroring `user_docs` 1:1.
--                         Big and written rarely (a new widget version).
--
-- The split is the same one `user_docs` already made, and for the same reason
-- (see the WIDGET_CHILD_SEP note in app/sync/docTypes.ts): one blob per session
-- would mean a guest's keystroke in a build chat re-uploads every widget's code
-- to every participant, and the realtime record cap would truncate it so nobody
-- could consume the payload anyway.
--
-- While a session is live the projection is AUTHORITATIVE and the owner mirrors
-- it back into their own user_docs one-way. There is no host device: the owner
-- is a member like everyone else, so a session survives the owner closing the
-- tab, and there is no relay to be throttled by a backgrounded browser.
--
-- WHAT IS DELIBERATELY NOT PROJECTED. `connection` docs and `user_secrets`. A
-- widget on a shared screen runs with THE VIEWER'S OWN connections; one that
-- needs a venue the guest hasn't connected renders "connection required" rather
-- than borrowing the owner's credentials. After channel authorization this is
-- the most important boundary in the feature — do not add 'connection' to the
-- projected collection list to "make widgets work for guests".
--
-- WHERE THE PAID GATE LIVES. Hosting is a Supporter feature and the seat count
-- is graded by plan (app/billing/collabTiers.ts). Plan knowledge does not belong
-- in SQL — the codebase keeps exactly one price table — so the split is:
--   * this migration enforces an ABSOLUTE ceiling (COLLAB_MAX_MEMBERS below),
--     which is a resource guard, not a billing rule;
--   * `create_collab_session` and `add_collab_member` are SERVICE-ROLE ONLY, so
--     the per-tier rule enforced by server/utils/collabAccess.ts cannot be
--     bypassed by calling PostgREST directly.
-- Everything that cannot increase cost (info, list, leave, push, claim) stays
-- client-callable for latency.
--
-- Errors are raised as bare keys the client maps 1:1 onto `collab.errors.*`
-- (connection-requests style, 0091).

-- ---------------------------------------------------------------------------
-- Tables.
-- ---------------------------------------------------------------------------

create table if not exists public.screen_collab_sessions (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  -- The owner's local ids for the screen and the workspace it came from.
  -- ADVISORY: the owner's tree is private, so nothing here can be validated
  -- against it. They exist so the owner's other devices can re-bind the pointer
  -- node after a reload.
  dashboard_id text not null,
  workspace_id text not null,
  title        text not null default '',
  -- 'live'    normal.
  -- 'paused'  the owner's plan lapsed. Nothing is destroyed; resubscribing
  --           flips it back with the roster intact. A billing event must never
  --           cost someone their collaborators.
  -- 'ended'   tombstone. NOT a row delete — see the realtime section.
  status       text not null default 'live',
  -- Session-wide switch: false makes every guest a viewer without touching
  -- their per-person role, which is what "let me just show you something"
  -- needs.
  allow_edit   boolean not null default true,

  -- --- guest AI budget ---------------------------------------------------
  -- Invited contacts need no plan and no credits, so their prompts bill the
  -- OWNER. That is only safe with a cap: a friend left alone with a build loop
  -- could otherwise drain an account. The server route reads these before
  -- opening a credit gate on the owner's behalf.
  guest_ai_enabled  boolean not null default true,
  -- Half the signup grant (0018 grants 10000): enough for real work together,
  -- small enough that a surprise is survivable. Owner-tunable.
  ai_budget_credits bigint not null default 5000 check (ai_budget_credits >= 0),
  ai_spent_credits  bigint not null default 0 check (ai_spent_credits >= 0),

  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  ended_at     timestamptz,

  constraint screen_collab_sessions_status_check
    check (status in ('live', 'paused', 'ended')),
  constraint screen_collab_sessions_title_len
    check (char_length(title) <= 120)
);

-- One live session per screen. A second would give the same canvas two
-- authorities and the CAS would flap between them forever.
create unique index if not exists screen_collab_sessions_one_live_per_screen
  on public.screen_collab_sessions (owner_id, dashboard_id)
  where status <> 'ended';

-- "What am I hosting right now" — the seat/session-limit check and the owner's
-- tab badges.
create index if not exists screen_collab_sessions_owner_idx
  on public.screen_collab_sessions (owner_id, status);

create table if not exists public.screen_collab_members (
  session_id uuid not null references public.screen_collab_sessions (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  -- 'owner' is stored rather than derived so one query answers "what may this
  -- person do here", including for the owner's own writes.
  role       text not null default 'editor',
  added_by   uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),

  primary key (session_id, profile_id),
  constraint screen_collab_members_role_check
    check (role in ('owner', 'editor', 'viewer'))
);

-- LOAD-BEARING, not hygiene: the realtime.messages policies below run this
-- lookup ONCE PER BROADCAST MESSAGE, and cursors broadcast at 40ms. The primary
-- key covers (session_id, profile_id); the policy needs the other direction.
create index if not exists screen_collab_members_profile_idx
  on public.screen_collab_members (profile_id, session_id);

create table if not exists public.screen_collab_layout (
  session_id uuid primary key references public.screen_collab_sessions (id) on delete cascade,
  -- One `Dashboard` node (app/composables/widgets/useDashboards.ts): widgets,
  -- groups, boardElements, name, locked, mobileOrder. Deliberately the same
  -- shape the client already holds, so adoption is a splice with no translation.
  layout     jsonb not null,
  -- Monotonic. ORDERS writes; it does NOT identify the writer — that is what
  -- `origin` is for, and conflating the two is the exact bug 0062 documents.
  rev        bigint not null default 0,
  origin     text,
  updated_at timestamptz not null default now(),

  constraint screen_collab_layout_size check (pg_column_size(layout) <= 262144)
);

create table if not exists public.screen_collab_docs (
  session_id uuid not null references public.screen_collab_sessions (id) on delete cascade,
  collection text not null,
  doc_id     text not null,
  data       jsonb,
  -- TOMBSTONE, not a row delete — see the realtime section.
  deleted    boolean not null default false,
  origin     text,
  author_id  uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  primary key (session_id, collection, doc_id),
  -- The projected subset of DocCollection (app/sync/docTypes.ts). Whitelisted
  -- rather than open so a client bug — or a client — cannot smuggle an
  -- account-scoped collection (`connection`, `settings`, `library`) into a
  -- surface other people can read.
  constraint screen_collab_docs_collection_check check (collection in (
    'widget', 'widget-version', 'widget-chat', 'state', 'widget-data', 'thumbnail', 'link'
  )),
  constraint screen_collab_docs_size
    check (data is null or pg_column_size(data) <= 524288),
  constraint screen_collab_docs_docid_len
    check (char_length(doc_id) between 1 and 200)
);

-- The gap-recovery scan: "what moved while I was asleep". Realtime never
-- replays, so this is the actual catch-up path and the only hot read.
create index if not exists screen_collab_docs_updated_idx
  on public.screen_collab_docs (session_id, updated_at desc);
-- The rate-guard trigger counts this author's recent inserts.
create index if not exists screen_collab_docs_author_created_idx
  on public.screen_collab_docs (author_id, created_at desc);

-- Short-lived mutual exclusion, currently used for one thing: serializing AI
-- builds per widget. Two concurrent builds both append a version (harmless,
-- append-only) but both then set `activeVersionId` on the widget head, which is
-- last-writer-wins on a single field — so one person's build silently loses
-- after both spent credits. Its own table because it is tiny, expiring, and
-- must not ride the doc watermark or the doc rate guard.
create table if not exists public.screen_collab_claims (
  session_id uuid not null references public.screen_collab_sessions (id) on delete cascade,
  claim_key  text not null,
  holder_id  uuid not null references public.profiles (id) on delete cascade,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),

  primary key (session_id, claim_key),
  constraint screen_collab_claims_key_len check (char_length(claim_key) between 1 and 200)
);

-- ---------------------------------------------------------------------------
-- Security-definer helpers (schema `private`, created by 0043).
--
-- Membership has to read screen_collab_members, screen_collab_sessions and
-- profile_blocks — all RLS-restricted for the querying user — so a plain policy
-- subquery would evaluate false for everyone (the 0121 chat-rooms lesson).
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

/**
 * On the roster at all — regardless of the session's status.
 *
 * Split out from the live predicate below so that ENDING a session does not make
 * it invisible to the people who were in it. A guest whose owner's tab died
 * without broadcasting the goodbye has to be able to read `status = 'ended'` and
 * say so; if the row simply vanished from under them, the only symptom would be
 * writes that start failing.
 */
create or replace function private.is_collab_roster(p_session uuid, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_session is not null and p_viewer is not null and exists (
    select 1
      from public.screen_collab_members m
     where m.session_id = p_session
       and m.profile_id = p_viewer
  );
$$;

/**
 * The one LIVE-membership predicate. Every policy and every RPC reads through
 * it, so "who is in this session right now" has exactly one definition.
 *
 * A BLOCK in either direction revokes access on the next evaluation — the next
 * read, the next RPC, the next broadcast message. Unfriending alone does not
 * (the chat-rooms precedent, 0121): `are_friends` is checked when you are
 * invited, not continuously, because silently ejecting someone mid-session
 * because a follow lapsed is worse than the alternative.
 *
 * `status = 'live'` is folded in here rather than checked separately, which is
 * what makes pausing a lapsed owner's session a one-column operation enforced
 * by every policy and every RPC at once.
 */
create or replace function private.is_collab_member(p_session uuid, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_collab_roster(p_session, p_viewer) and exists (
    select 1
      from public.screen_collab_sessions s
     where s.id = p_session and s.status = 'live'
  ) and not exists (
    select 1
      from public.screen_collab_sessions s
      join public.profile_blocks b
        on (b.blocker_id = p_viewer and b.blocked_id = s.owner_id)
        or (b.blocker_id = s.owner_id and b.blocked_id = p_viewer)
     where s.id = p_session
  );
$$;

/** May this member change the canvas? Role plus the session-wide switch — the
 *  owner keeps writing even with `allow_edit` off, since that switch is about
 *  guests, not about locking the owner out of their own screen. */
create or replace function private.collab_can_write(p_session uuid, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_collab_member(p_session, p_viewer) and exists (
    select 1
      from public.screen_collab_members m
      join public.screen_collab_sessions s on s.id = m.session_id
     where m.session_id = p_session
       and m.profile_id = p_viewer
       and m.role in ('owner', 'editor')
       and (s.allow_edit or m.role = 'owner')
  );
$$;

/**
 * `screen-collab:<uuid>` → the uuid, or null for anything else.
 *
 * MUST NOT RAISE. This runs inside an RLS policy on realtime.messages, which is
 * evaluated for EVERY topic in the project — a raise here would 500 the
 * authorization path for widget rooms and profile rooms too, not just this
 * feature. So a malformed topic returns null and the policy simply denies.
 */
create or replace function private.collab_topic_id(p_topic text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_topic is null or p_topic not like 'screen-collab:%' then
    return null;
  end if;
  begin
    v_id := substring(p_topic from 15)::uuid;
  exception when others then
    return null;
  end;
  return v_id;
end;
$$;

/** Server clock on every write. The client clock never participates in ordering
 *  — `updated_at` is the gap-recovery watermark, and a device whose clock is
 *  ten minutes fast would otherwise make everyone else skip its rows. */
create or replace function private.screen_collab_touch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists screen_collab_sessions_touch on public.screen_collab_sessions;
create trigger screen_collab_sessions_touch
  before insert or update on public.screen_collab_sessions
  for each row execute procedure private.screen_collab_touch();

drop trigger if exists screen_collab_layout_touch on public.screen_collab_layout;
create trigger screen_collab_layout_touch
  before insert or update on public.screen_collab_layout
  for each row execute procedure private.screen_collab_touch();

drop trigger if exists screen_collab_docs_touch on public.screen_collab_docs;
create trigger screen_collab_docs_touch
  before insert or update on public.screen_collab_docs
  for each row execute procedure private.screen_collab_touch();

drop trigger if exists screen_collab_claims_touch on public.screen_collab_claims;
create trigger screen_collab_claims_touch
  before insert or update on public.screen_collab_claims
  for each row execute procedure private.screen_collab_touch();

-- ---------------------------------------------------------------------------
-- RLS.
--
-- Reads are policy-gated; every write rides a security-definer RPC. There are
-- deliberately NO insert/update/delete policies, so the membership + role +
-- status gate exists in exactly one place and cannot drift between a policy and
-- a function.
-- ---------------------------------------------------------------------------
alter table public.screen_collab_sessions enable row level security;
alter table public.screen_collab_members  enable row level security;
alter table public.screen_collab_layout   enable row level security;
alter table public.screen_collab_docs     enable row level security;
alter table public.screen_collab_claims   enable row level security;

-- Roster membership, not LIVE membership: the owner reads their own row in
-- every status (that is how they see the lapsed-plan card instead of the
-- session simply vanishing), and a guest keeps reading it after it ends so the
-- client can say "this session has ended" rather than discovering it through
-- writes that start failing.
drop policy if exists "Members read their sessions" on public.screen_collab_sessions;
create policy "Members read their sessions"
  on public.screen_collab_sessions for select
  using (
    (select auth.uid()) = owner_id
    or private.is_collab_roster(id, (select auth.uid()))
  );

drop policy if exists "Members read the roster" on public.screen_collab_members;
create policy "Members read the roster"
  on public.screen_collab_members for select
  using (private.is_collab_roster(session_id, (select auth.uid())));

-- THESE TWO POLICIES ARE THE REALTIME DELIVERY BOUNDARY for postgres_changes on
-- the projection: Supabase evaluates them per subscriber per row, so who
-- receives what is decided server-side and the client-side session filter is
-- routing, not security.
drop policy if exists "Members read the shared layout" on public.screen_collab_layout;
create policy "Members read the shared layout"
  on public.screen_collab_layout for select
  using (private.is_collab_member(session_id, (select auth.uid())));

drop policy if exists "Members read the shared docs" on public.screen_collab_docs;
create policy "Members read the shared docs"
  on public.screen_collab_docs for select
  using (private.is_collab_member(session_id, (select auth.uid())));

drop policy if exists "Members read the claims" on public.screen_collab_claims;
create policy "Members read the claims"
  on public.screen_collab_claims for select
  using (private.is_collab_member(session_id, (select auth.uid())));

grant select on table public.screen_collab_sessions to authenticated;
grant select on table public.screen_collab_members  to authenticated;
grant select on table public.screen_collab_layout   to authenticated;
grant select on table public.screen_collab_docs     to authenticated;
grant select on table public.screen_collab_claims   to authenticated;

grant select, insert, update, delete on table public.screen_collab_sessions to service_role;
grant select, insert, update, delete on table public.screen_collab_members  to service_role;
grant select, insert, update, delete on table public.screen_collab_layout   to service_role;
grant select, insert, update, delete on table public.screen_collab_docs     to service_role;
grant select, insert, update, delete on table public.screen_collab_claims   to service_role;

-- New-doc spam guard, per account (0043). BEFORE INSERT, so it fires for every
-- row PROPOSED — including the update arm of an `insert … on conflict do
-- update`. screen_collab_docs_put therefore tries a plain UPDATE first, so
-- rewriting an existing doc (the hot path — every chat turn, every version)
-- stays unmetered and only genuinely new docs are counted.
drop trigger if exists screen_collab_docs_rate_guard on public.screen_collab_docs;
create trigger screen_collab_docs_rate_guard
  before insert on public.screen_collab_docs
  for each row execute procedure private.community_rate_guard('author_id', '120', '2000');

-- ---------------------------------------------------------------------------
-- Realtime.
--
-- The SELECT policies above are the delivery boundary for INSERT and UPDATE —
-- but NOT for DELETE: Supabase Realtime does not evaluate RLS on deletes and
-- ships the old row to every subscriber whose filter matches. Hence three
-- levels of tombstone:
--
--   1. doc removals are `deleted = true, data = null` UPDATEs;
--   2. ending a session sets status = 'ended' rather than deleting the row — a
--      cascade delete would fan the ENTIRE screen's doc-key namespace out to
--      every subscriber in one burst;
--   3. member removal IS a real delete, which is safe because that table is not
--      published and its rows carry only ids the remaining members can read.
--
-- replica identity stays DEFAULT so that a residual hard delete (an account
-- deletion cascading through author_id, or a purge of an old tombstone) exposes
-- only the primary key, never the jsonb.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'screen_collab_docs'
  ) then
    alter publication supabase_realtime add table public.screen_collab_docs;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'screen_collab_layout'
  ) then
    alter publication supabase_realtime add table public.screen_collab_layout;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'screen_collab_sessions'
  ) then
    alter publication supabase_realtime add table public.screen_collab_sessions;
  end if;
end $$;

alter table public.screen_collab_docs     replica identity default;
alter table public.screen_collab_layout   replica identity default;
alter table public.screen_collab_sessions replica identity default;

-- ---------------------------------------------------------------------------
-- Private-channel authorization (realtime.messages).
--
-- Cursors and presence carry real people's names, avatars and live pointer
-- positions inside a private mutual-follow graph. A public broadcast topic has
-- NO server-side access control, so anyone holding the anon key who learned a
-- session id could join and harvest the roster invisibly (presence tracking is
-- opt-in — you do not appear by listening). Receive-side validation defends the
-- receiver; it does nothing about that leak. Hence `private: true` channels.
--
-- The `like 'screen-collab:%'` guard is NOT optional. These policies are global
-- across every topic in the project; the prefix keeps them inert for the
-- existing public topics (widget-room:*, profile-room:*) explicitly rather than
-- by accident, and survives someone later loosening the helper.
--
-- RLS policies are permissive and OR together, so these can only ever GRANT —
-- they cannot break the unauthorized-by-design public topics.
-- ---------------------------------------------------------------------------
drop policy if exists "Collab members receive live screen messages" on realtime.messages;
create policy "Collab members receive live screen messages"
  on realtime.messages for select
  to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and realtime.topic() like 'screen-collab:%'
    and private.is_collab_member(
          private.collab_topic_id(realtime.topic()),
          (select auth.uid()))
  );

-- Sending covers both broadcast and presence — a viewer may still point at
-- things and be seen doing it. What a viewer may not do is WRITE THE CANVAS,
-- and that is enforced at the RPCs, which is where roles belong. Putting a role
-- check here would add a second per-message lookup for no security gain.
drop policy if exists "Collab members send live screen messages" on realtime.messages;
create policy "Collab members send live screen messages"
  on realtime.messages for insert
  to authenticated
  with check (
    realtime.messages.extension in ('broadcast', 'presence')
    and realtime.topic() like 'screen-collab:%'
    and private.is_collab_member(
          private.collab_topic_id(realtime.topic()),
          (select auth.uid()))
  );

-- ---------------------------------------------------------------------------
-- RPCs.
-- ---------------------------------------------------------------------------

/**
 * Start a live session on one of the caller's screens.
 *
 * SERVICE-ROLE ONLY. Hosting is the paid gate, and a client-side gate on
 * something we bill for is a suggestion — server/utils/collabAccess.ts checks
 * the tier and the concurrent-session limit before calling this. `p_owner` is
 * therefore passed in rather than read from auth.uid(): there is no user session
 * on a service-role call.
 *
 * COLLAB_MAX_SESSIONS here is an absolute resource ceiling, not the plan's
 * limit — see the header.
 */
create or replace function public.create_collab_session(
  p_owner     uuid,
  p_dashboard text,
  p_workspace text,
  p_title     text default '',
  p_allow_edit boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dashboard text := nullif(btrim(coalesce(p_dashboard, '')), '');
  v_workspace text := nullif(btrim(coalesce(p_workspace, '')), '');
  v_live int;
  v_id uuid;
begin
  if p_owner is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if v_dashboard is null or v_workspace is null then
    raise exception 'generic' using errcode = '22023';
  end if;

  select count(*) into v_live
    from public.screen_collab_sessions
   where owner_id = p_owner and status <> 'ended';
  if v_live >= 5 then
    raise exception 'tooManySessions' using errcode = '22023';
  end if;

  insert into public.screen_collab_sessions (owner_id, dashboard_id, workspace_id, title, allow_edit)
  values (p_owner, v_dashboard, v_workspace, left(coalesce(p_title, ''), 120), coalesce(p_allow_edit, true))
  returning id into v_id;

  -- The owner is a MEMBER, not an implicit exception. One roster row means one
  -- code path decides what anyone (including them) may do here.
  insert into public.screen_collab_members (session_id, profile_id, role, added_by)
  values (v_id, p_owner, 'owner', p_owner)
  on conflict do nothing;

  return v_id;
exception
  when unique_violation then
    raise exception 'alreadyLive' using errcode = '22023';
end;
$$;

revoke all on function public.create_collab_session(uuid, text, text, text, boolean) from public;
grant execute on function public.create_collab_session(uuid, text, text, text, boolean) to service_role;

/**
 * Invite a contact.
 *
 * SERVICE-ROLE ONLY, for the same reason as session creation: the seat count is
 * graded by plan. `p_actor` is the owner as validated by the route.
 *
 * The 15 below is the Sponsor ceiling — an absolute resource guard. The plan's
 * actual seat count is enforced by server/utils/collabAccess.ts, which knows
 * about tiers; this only guarantees the number is bounded whatever happens
 * upstream.
 */
create or replace function public.add_collab_member(
  p_actor   uuid,
  p_session uuid,
  p_profile uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.screen_collab_sessions;
  v_count int;
begin
  if p_actor is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;

  select * into v_session from public.screen_collab_sessions where id = p_session;
  if not found then
    raise exception 'sessionEnded' using errcode = '22023';
  end if;
  if v_session.owner_id <> p_actor then
    raise exception 'notOwner' using errcode = '42501';
  end if;
  if v_session.status = 'ended' then
    raise exception 'sessionEnded' using errcode = '22023';
  end if;
  if v_session.status = 'paused' then
    raise exception 'sessionPaused' using errcode = '22023';
  end if;

  -- Mutual follows only. Checked at invite time, never continuously: see the
  -- note on is_collab_member.
  if not public.are_friends(p_actor, p_profile) then
    raise exception 'notAFriend' using errcode = '42501';
  end if;

  select count(*) into v_count
    from public.screen_collab_members
   where session_id = p_session and role <> 'owner';
  if v_count >= 15 then
    raise exception 'tooManyMembers' using errcode = '22023';
  end if;

  insert into public.screen_collab_members (session_id, profile_id, role, added_by)
  values (p_session, p_profile, 'editor', p_actor)
  on conflict (session_id, profile_id) do nothing;
end;
$$;

revoke all on function public.add_collab_member(uuid, uuid, uuid) from public;
grant execute on function public.add_collab_member(uuid, uuid, uuid) to service_role;

/**
 * The owner's own knobs: the session-wide edit switch and the guest AI budget.
 *
 * Client-callable, unlike creating and inviting, because none of these can
 * increase what the session costs — the budget only ever bounds the owner's OWN
 * spending, and lowering it is something they should be able to do instantly
 * when they see a number they don't like.
 *
 * Every argument is optional-by-null so the modal can send one changed field
 * without having to know the current value of the others.
 */
create or replace function public.set_collab_settings(
  p_session    uuid,
  p_allow_edit boolean default null,
  p_guest_ai   boolean default null,
  p_ai_budget  bigint  default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if p_ai_budget is not null and p_ai_budget < 0 then
    raise exception 'generic' using errcode = '22023';
  end if;

  update public.screen_collab_sessions
     set allow_edit        = coalesce(p_allow_edit, allow_edit),
         guest_ai_enabled  = coalesce(p_guest_ai, guest_ai_enabled),
         -- Capped well under any plausible balance: this is a session budget,
         -- not a way to pre-authorise an entire account by accident.
         ai_budget_credits = least(coalesce(p_ai_budget, ai_budget_credits), 1000000)
   where id = p_session and owner_id = v_uid and status <> 'ended';

  if not found then
    raise exception 'notOwner' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.set_collab_settings(uuid, boolean, boolean, bigint) from public;
grant execute on function public.set_collab_settings(uuid, boolean, boolean, bigint) to authenticated;

/** Downgrade to viewer, or restore to editor. Cannot touch the owner's own row —
 *  an owner who demoted themselves would lock everyone out of a screen only they
 *  can end. */
create or replace function public.set_collab_role(
  p_session uuid,
  p_profile uuid,
  p_role    text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_owner uuid;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if p_role not in ('editor', 'viewer') then
    raise exception 'generic' using errcode = '22023';
  end if;

  select owner_id into v_owner from public.screen_collab_sessions where id = p_session;
  if v_owner is null then
    raise exception 'sessionEnded' using errcode = '22023';
  end if;
  if v_owner <> v_uid then
    raise exception 'notOwner' using errcode = '42501';
  end if;
  if p_profile = v_owner then
    raise exception 'notOwner' using errcode = '42501';
  end if;

  update public.screen_collab_members
     set role = p_role
   where session_id = p_session and profile_id = p_profile;
end;
$$;

revoke all on function public.set_collab_role(uuid, uuid, text) from public;
grant execute on function public.set_collab_role(uuid, uuid, text) to authenticated;

/** Uninvite someone. Takes effect on their next policy evaluation — the next
 *  read, RPC or broadcast message — because membership is what
 *  is_collab_member reads. */
create or replace function public.remove_collab_member(p_session uuid, p_profile uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_owner uuid;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  select owner_id into v_owner from public.screen_collab_sessions where id = p_session;
  if v_owner is null then
    raise exception 'sessionEnded' using errcode = '22023';
  end if;
  if v_owner <> v_uid then
    raise exception 'notOwner' using errcode = '42501';
  end if;
  if p_profile = v_owner then
    raise exception 'ownerCannotLeave' using errcode = '22023';
  end if;

  delete from public.screen_collab_members
   where session_id = p_session and profile_id = p_profile;
end;
$$;

revoke all on function public.remove_collab_member(uuid, uuid) from public;
grant execute on function public.remove_collab_member(uuid, uuid) to authenticated;

/** A guest showing themselves out. */
create or replace function public.leave_collab_session(p_session uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_owner uuid;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  select owner_id into v_owner from public.screen_collab_sessions where id = p_session;
  if v_owner = v_uid then
    -- Leaving your own session would strand it: nobody left could end it, and
    -- the projection would keep accepting writes forever.
    raise exception 'ownerCannotLeave' using errcode = '22023';
  end if;
  delete from public.screen_collab_members
   where session_id = p_session and profile_id = v_uid;
end;
$$;

revoke all on function public.leave_collab_session(uuid) from public;
grant execute on function public.leave_collab_session(uuid) to authenticated;

/**
 * End a session.
 *
 * A tombstone, never a delete — see the realtime section. The owner keeps
 * everything: their client has been mirroring the projection into their own
 * user_docs throughout and does a final sweep on stop.
 */
create or replace function public.end_collab_session(p_session uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  update public.screen_collab_sessions
     set status = 'ended', ended_at = now()
   where id = p_session and owner_id = v_uid and status <> 'ended';
  if not found then
    -- Either not theirs, or already ended. Both are "nothing to do" from the
    -- caller's side, but only one is a mistake worth naming.
    if not exists (select 1 from public.screen_collab_sessions where id = p_session and owner_id = v_uid) then
      raise exception 'notOwner' using errcode = '42501';
    end if;
  end if;
end;
$$;

revoke all on function public.end_collab_session(uuid) from public;
grant execute on function public.end_collab_session(uuid) to authenticated;

/**
 * Pause / resume, driven by billing.
 *
 * SERVICE-ROLE ONLY: this is the lapsed-plan hook, called by the Stripe webhook
 * path and the heartbeat route. It never deletes anything, so resubscribing
 * restores the session with its roster intact.
 */
create or replace function public.set_collab_status(p_session uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('live', 'paused', 'ended') then
    raise exception 'generic' using errcode = '22023';
  end if;
  update public.screen_collab_sessions
     set status = p_status,
         ended_at = case when p_status = 'ended' then now() else ended_at end
   where id = p_session and status <> 'ended';
end;
$$;

revoke all on function public.set_collab_status(uuid, text) from public;
grant execute on function public.set_collab_status(uuid, text) to service_role;

/**
 * Everything a client needs to decide whether and how to join, in one read.
 *
 * jsonb rather than a row (the 0081 lesson) so a non-member gets a clean
 * `canJoin: false` instead of an empty result they have to interpret, and so
 * the shape can carry the caller's own standing alongside the session's.
 *
 * Never raises: "you're not invited" is an answer, not an error.
 */
create or replace function public.collab_session_info(p_session uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_session public.screen_collab_sessions;
  v_role text;
  v_member boolean;
begin
  if v_uid is null or p_session is null then
    return jsonb_build_object('canJoin', false);
  end if;

  select * into v_session from public.screen_collab_sessions where id = p_session;
  if not found then
    return jsonb_build_object('canJoin', false);
  end if;

  select role into v_role
    from public.screen_collab_members
   where session_id = p_session and profile_id = v_uid;

  v_member := private.is_collab_member(p_session, v_uid);

  return jsonb_build_object(
    'id', v_session.id,
    'status', v_session.status,
    'ownerId', v_session.owner_id,
    'ownerName', (
      select coalesce(nullif(p.display_name, ''), p.username)
        from public.profiles p where p.id = v_session.owner_id
    ),
    'ownerUsername', (select p.username from public.profiles p where p.id = v_session.owner_id),
    'title', v_session.title,
    'dashboardId', v_session.dashboard_id,
    'allowEdit', v_session.allow_edit,
    'role', coalesce(v_role, null),
    'canJoin', v_member,
    'canWrite', private.collab_can_write(p_session, v_uid),
    'guestAiEnabled', v_session.guest_ai_enabled,
    -- The remaining budget travels to guests so hitting the cap is never a
    -- surprise; the absolute numbers are the owner's business but the headroom
    -- is everyone's.
    'aiRemaining', greatest(0, v_session.ai_budget_credits - v_session.ai_spent_credits),
    'aiBudget', case when v_uid = v_session.owner_id then v_session.ai_budget_credits else null end,
    'aiSpent', case when v_uid = v_session.owner_id then v_session.ai_spent_credits else null end,
    'layoutRev', coalesce((select l.rev from public.screen_collab_layout l where l.session_id = p_session), 0),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.profile_id,
        'role', m.role,
        'username', p.username,
        'name', coalesce(nullif(p.display_name, ''), p.username),
        'avatarUrl', p.avatar_url
      ) order by case when m.role = 'owner' then 0 else 1 end, m.created_at)
        from public.screen_collab_members m
        join public.profiles p on p.id = m.profile_id
       where m.session_id = p_session
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.collab_session_info(uuid) from public;
grant execute on function public.collab_session_info(uuid) to authenticated;

/**
 * Every session the caller hosts or has been invited to.
 *
 * This is the guest's RELOAD PATH. A joined screen is deliberately absent from
 * the guest's own persisted workspace tree (so leaving can never leave a phantom
 * screen behind), which means the only way back after a refresh is to ask the
 * server.
 */
create or replace function public.list_collab_sessions()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    return jsonb_build_object('owned', '[]'::jsonb, 'joined', '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'owned', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'status', s.status, 'title', s.title,
        'dashboardId', s.dashboard_id, 'workspaceId', s.workspace_id,
        'allowEdit', s.allow_edit,
        'guestAiEnabled', s.guest_ai_enabled,
        'aiBudget', s.ai_budget_credits, 'aiSpent', s.ai_spent_credits,
        'memberCount', (
          select count(*) from public.screen_collab_members m
           where m.session_id = s.id and m.role <> 'owner'
        )
      ) order by s.created_at)
        from public.screen_collab_sessions s
       where s.owner_id = v_uid and s.status <> 'ended'
    ), '[]'::jsonb),
    'joined', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'status', s.status, 'title', s.title,
        'ownerId', s.owner_id,
        'ownerName', coalesce(nullif(p.display_name, ''), p.username),
        'ownerUsername', p.username,
        'ownerAvatarUrl', p.avatar_url,
        'role', m.role,
        'allowEdit', s.allow_edit
      ) order by m.created_at)
        from public.screen_collab_members m
        join public.screen_collab_sessions s on s.id = m.session_id
        join public.profiles p on p.id = s.owner_id
       where m.profile_id = v_uid
         and m.role <> 'owner'
         and s.status <> 'ended'
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.list_collab_sessions() from public;
grant execute on function public.list_collab_sessions() to authenticated;

/**
 * Conditionally replace the shared screen's geometry.
 *
 * A structural copy of push_workspace_layout (0062) with session_id in place of
 * user_id and a membership gate in front. The reasoning there applies unchanged
 * and is worth re-reading before touching this: `p_expected_rev` is the rev the
 * caller believes is current, the update applies only if that still holds, and
 * `origin` — not `rev` — is what lets a client recognise its own echo. A caller
 * that did not win must re-read (the returned layout IS current) and re-apply
 * its change on top rather than pushing again blindly.
 */
create or replace function public.push_collab_layout(
  p_session      uuid,
  p_layout       jsonb,
  p_expected_rev bigint,
  p_origin       text default null
)
returns table (layout jsonb, rev bigint, origin text, won boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_rev bigint;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if not private.is_collab_member(p_session, v_uid) then
    raise exception 'notAMember' using errcode = '42501';
  end if;
  if not private.collab_can_write(p_session, v_uid) then
    raise exception 'readOnlyShare' using errcode = '42501';
  end if;
  if p_layout is null or jsonb_typeof(p_layout) <> 'object' then
    raise exception 'generic' using errcode = '22023';
  end if;
  if pg_column_size(p_layout) > 262144 then
    raise exception 'layoutTooLarge' using errcode = '22023';
  end if;

  if p_expected_rev <= 0 then
    insert into public.screen_collab_layout (session_id, layout, rev, origin)
    values (p_session, p_layout, 1, p_origin)
    on conflict (session_id) do nothing;

    if found then
      return query select p_layout, 1::bigint, p_origin, true;
      return;
    end if;
    return query
      select l.layout, l.rev, l.origin, false
        from public.screen_collab_layout l
       where l.session_id = p_session;
    return;
  end if;

  -- The compare-and-set. One statement, so two concurrent callers serialize on
  -- the row lock and the second sees the first's rev instead of overwriting it.
  update public.screen_collab_layout l
     set layout = p_layout,
         rev = l.rev + 1,
         origin = p_origin
   where l.session_id = p_session
     and l.rev = p_expected_rev
  returning l.rev into v_rev;

  if v_rev is not null then
    return query select p_layout, v_rev, p_origin, true;
    return;
  end if;

  return query
    select l.layout, l.rev, l.origin, false
      from public.screen_collab_layout l
     where l.session_id = p_session;
end;
$$;

revoke all on function public.push_collab_layout(uuid, jsonb, bigint, text) from public;
grant execute on function public.push_collab_layout(uuid, jsonb, bigint, text) to authenticated;

/**
 * Write a batch of projection docs.
 *
 * Batched like the outbox that feeds it, so one flush is one statement and a
 * widget's head + version + chat land together or not at all.
 *
 * `p_rows` is a jsonb array of
 *   { collection, docId, data, deleted }
 * Removals pass `deleted: true` and are stored as tombstones, never deleted.
 */
create or replace function public.collab_docs_put(
  p_session uuid,
  p_rows    jsonb,
  p_origin  text default null
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row jsonb;
  v_collection text;
  v_doc_id text;
  v_data jsonb;
  v_deleted boolean;
  v_written int := 0;
  v_updated int;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if not private.is_collab_member(p_session, v_uid) then
    raise exception 'notAMember' using errcode = '42501';
  end if;
  if not private.collab_can_write(p_session, v_uid) then
    raise exception 'readOnlyShare' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'generic' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 50 then
    raise exception 'tooManyDocs' using errcode = '22023';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_collection := v_row ->> 'collection';
    v_doc_id     := v_row ->> 'docId';
    v_deleted    := coalesce((v_row ->> 'deleted')::boolean, false);
    v_data       := case when v_deleted then null else v_row -> 'data' end;

    if v_collection is null or v_doc_id is null or char_length(v_doc_id) > 200 then
      raise exception 'generic' using errcode = '22023';
    end if;
    -- The CHECK constraint would catch this too, but a named key is what the
    -- client can turn into a sentence.
    if v_collection not in ('widget','widget-version','widget-chat','state','widget-data','thumbnail','link') then
      raise exception 'invalidCollection' using errcode = '22023';
    end if;
    if v_data is not null and pg_column_size(v_data) > 524288 then
      raise exception 'docTooLarge' using errcode = '22023';
    end if;

    -- UPDATE first: the rate guard is a BEFORE INSERT trigger, so going
    -- straight to `on conflict do update` would meter every rewrite of an
    -- existing doc — which is the hot path (every chat turn, every version).
    update public.screen_collab_docs d
       set data = v_data, deleted = v_deleted, origin = p_origin, author_id = v_uid
     where d.session_id = p_session and d.collection = v_collection and d.doc_id = v_doc_id;
    get diagnostics v_updated = row_count;

    if v_updated = 0 then
      insert into public.screen_collab_docs (session_id, collection, doc_id, data, deleted, origin, author_id)
      values (p_session, v_collection, v_doc_id, v_data, v_deleted, p_origin, v_uid)
      on conflict (session_id, collection, doc_id) do update
        set data = excluded.data, deleted = excluded.deleted,
            origin = excluded.origin, author_id = excluded.author_id;
    end if;

    v_written := v_written + 1;
  end loop;

  return v_written;
end;
$$;

revoke all on function public.collab_docs_put(uuid, jsonb, text) from public;
grant execute on function public.collab_docs_put(uuid, jsonb, text) to authenticated;

/**
 * Take (or renew) a short-lived exclusive claim.
 *
 * Advisory and expiring: a client that dies must not wedge a widget forever, so
 * the TTL is short and the compare-and-set on the underlying data remains the
 * correctness backstop. `won: false` comes back with the current holder so the
 * UI can say who, not just no.
 */
create or replace function public.collab_claim(
  p_session uuid,
  p_key     text,
  p_ttl_s   int default 120
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_ttl int := least(greatest(coalesce(p_ttl_s, 120), 5), 600);
  v_holder uuid;
  v_expires timestamptz;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if not private.is_collab_member(p_session, v_uid) then
    raise exception 'notAMember' using errcode = '42501';
  end if;

  insert into public.screen_collab_claims (session_id, claim_key, holder_id, expires_at)
  values (p_session, p_key, v_uid, now() + make_interval(secs => v_ttl))
  on conflict (session_id, claim_key) do update
    set holder_id = excluded.holder_id, expires_at = excluded.expires_at
    -- Take it if it lapsed, or renew it if it is already ours. Never steal a
    -- live claim from someone else. (The conflicting row is referenced by the
    -- bare table name here — schema-qualifying it is not valid in ON CONFLICT.)
    where screen_collab_claims.expires_at < now()
       or screen_collab_claims.holder_id = v_uid;

  select holder_id, expires_at into v_holder, v_expires
    from public.screen_collab_claims
   where session_id = p_session and claim_key = p_key;

  return jsonb_build_object(
    'won', v_holder = v_uid,
    'holderId', v_holder,
    'expiresAt', v_expires
  );
end;
$$;

revoke all on function public.collab_claim(uuid, text, int) from public;
grant execute on function public.collab_claim(uuid, text, int) to authenticated;

/** Hand a claim back early. Only the holder may. */
create or replace function public.collab_release(p_session uuid, p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    return;
  end if;
  delete from public.screen_collab_claims
   where session_id = p_session and claim_key = p_key and holder_id = v_uid;
end;
$$;

revoke all on function public.collab_release(uuid, text) from public;
grant execute on function public.collab_release(uuid, text) to authenticated;

/**
 * Record what a guest's prompt actually cost the owner.
 *
 * SERVICE-ROLE ONLY, called after a credit gate settles. Additive and
 * unconditional: the cap is checked BEFORE the gate opens, so an in-flight turn
 * that pushes the total slightly past the budget is recorded honestly rather
 * than silently dropped — the next request is the one that gets refused.
 */
create or replace function public.collab_note_ai_spend(p_session uuid, p_credits bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_session is null or coalesce(p_credits, 0) <= 0 then
    return;
  end if;
  update public.screen_collab_sessions
     set ai_spent_credits = ai_spent_credits + p_credits
   where id = p_session;
end;
$$;

revoke all on function public.collab_note_ai_spend(uuid, bigint) from public;
grant execute on function public.collab_note_ai_spend(uuid, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- Build jobs: who pays.
--
-- A guest's prompt creates a widget_build_jobs row owned by the GUEST (it is
-- their widget record, their turn, their chat thread) but billed to the session
-- owner. The sweep re-runs detached jobs from this row alone, so without the
-- payer stamped here a rescued build would bill the guest — who may have no
-- credits at all — and the job would die at the credit gate instead of finishing.
-- ---------------------------------------------------------------------------
alter table public.widget_build_jobs
  add column if not exists payer_id uuid references auth.users on delete set null;
alter table public.widget_build_jobs
  add column if not exists collab_session_id uuid references public.screen_collab_sessions (id) on delete set null;

comment on column public.widget_build_jobs.payer_id is
  'Account billed for this build. NULL means the job owner pays (the ordinary case). Set for a collaborator''s turn on someone else''s live screen.';

-- ---------------------------------------------------------------------------
-- Notifications.
--
-- The type CHECK is re-created wholesale, per house rule (0044/0051/0075/0091/
-- 0114): the list here must stay the complete set.
--
-- Only ONE type is added. There is deliberately no `collab_started`: an invite
-- you already accepted re-notifying every time the owner reopens the screen is
-- exactly the notification people learn to ignore, and it would take the real
-- ones down with it.
-- ---------------------------------------------------------------------------
alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in (
      'like', 'comment', 'follow', 'mention', 'reply', 'install',
      'connection_request', 'connection_accepted', 'comment_like',
      'collab_invite'
    ));

-- A typed nullable FK, matching the existing post_id / comment_id convention
-- rather than a generic entity_id. `on delete cascade` means purging an ended
-- session cleans up its stale invites for free.
alter table public.profile_notifications
  add column if not exists collab_session_id uuid
    references public.screen_collab_sessions (id) on delete cascade;

/** Invites are written by a trigger, never by a client — the property 0015
 *  established: nobody can forge a notification from someone else. */
create or replace function public.notify_on_collab_invite()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  if new.role = 'owner' then
    return null;
  end if;
  select owner_id into v_owner from public.screen_collab_sessions where id = new.session_id;
  if v_owner is null or v_owner = new.profile_id then
    return null;
  end if;

  insert into public.profile_notifications (recipient_id, actor_id, type, collab_session_id)
  select new.profile_id, v_owner, 'collab_invite', new.session_id
  -- An unread invite to the same session suppresses a duplicate, so
  -- remove-then-re-add cannot be used to ping someone repeatedly (the 0051
  -- pattern).
  where not exists (
    select 1 from public.profile_notifications n
     where n.recipient_id = new.profile_id
       and n.type = 'collab_invite'
       and n.collab_session_id = new.session_id
       and n.read = false
  );
  return null;
end;
$$;

drop trigger if exists screen_collab_members_notify on public.screen_collab_members;
create trigger screen_collab_members_notify
  after insert on public.screen_collab_members
  for each row execute procedure public.notify_on_collab_invite();
