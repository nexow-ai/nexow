-- 0179 — Nexow DAO core: members, proposals, votes, effects, parameters.
--
-- The DAO is ON CHAIN (SPL Governance / Realms v3 on Solana). These tables are an
-- INDEX of that chain state plus everything the chain does not hold:
--
--   * who a wallet is (dao_members — a Nexow account proven to own a wallet by an
--     ed25519 signature the server verified, see server/api/dao/members/link.post.ts);
--   * what a proposal SAYS (title, body, the typed payload) and the sha256 of it,
--     which is committed into the on-chain proposal's descriptionLink;
--   * the off-chain effects a passed proposal triggers (credits, parameters), each
--     applied exactly once (dao_effects).
--
-- Chain is the truth for votes, tallies and proposal state; the server mirrors it
-- here. Clients write NOTHING directly: every write goes through server routes that
-- hold the service role, so there are no insert/update/delete grants to
-- anon/authenticated on any table below.
--
-- ACCOUNT DELETION (the 0157 rules):
--   * dao_members.user_id → ON DELETE SET NULL, not cascade. The row must outlive the
--     account so the sync task can REVOKE its on-chain voting power (a null user is
--     target weight 0). A cascade would leave soulbound votes on chain with no row
--     to say whose they were or that they should be taken back.
--   * proposal author, voter → set null: shared public records other people voted on.
--   * dao_effects / dao_votes cascade with their proposal.

-- ---------------------------------------------------------------------------------
-- 1. Members
-- ---------------------------------------------------------------------------------

create table if not exists public.dao_members (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid references public.profiles (id) on delete set null,
  wallet             text not null,
  link_version       integer not null default 1,
  link_signature     text not null,
  linked_at          timestamptz not null default now(),
  unlinked_at        timestamptz,
  is_council         boolean not null default false,
  reputation_points  integer not null default 0,
  level              text not null default 'bronze',
  -- What the member SHOULD hold (server-computed) vs what the chain was last seen
  -- holding. The sync task closes the gap; chain is re-read before every mint, so a
  -- stale minted_weight can only cause a no-op, never a double mint.
  target_weight      integer not null default 0 check (target_weight >= 0 and target_weight <= 1000),
  minted_weight      integer not null default 0 check (minted_weight >= 0),
  -- After a wallet switch, the NEW wallet gets no weight until every proposal that
  -- was open at the switch has closed — otherwise the old wallet's vote and the new
  -- wallet's vote would both count on the same ballot.
  weight_eligible_at timestamptz,
  token_owner_record text,
  last_synced_at     timestamptz,
  sync_error         text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint dao_members_wallet_format check (public.is_base58_address(wallet)),
  constraint dao_members_wallet_unique unique (wallet)
);

comment on table public.dao_members is
  'Nexow accounts linked to a Solana wallet for the DAO. Weight is soulbound NXREP minted by the server from reputation. Server-written only.';

-- One ACTIVE wallet per account; unlinked rows stay as history (and until the sync
-- task has revoked their weight).
create unique index if not exists dao_members_active_user_idx
  on public.dao_members (user_id) where unlinked_at is null and user_id is not null;
create index if not exists dao_members_sync_idx
  on public.dao_members (last_synced_at nulls first);

alter table public.dao_members enable row level security;

drop policy if exists "Members read their own DAO membership" on public.dao_members;
create policy "Members read their own DAO membership"
  on public.dao_members for select
  to authenticated
  using ((select auth.uid()) = user_id);

grant select on table public.dao_members to authenticated;
grant select, insert, update, delete on table public.dao_members to service_role;

-- ---------------------------------------------------------------------------------
-- 2. Proposals
-- ---------------------------------------------------------------------------------

create table if not exists public.dao_proposals (
  id                 uuid primary key default gen_random_uuid(),
  kind               text not null check (kind in ('roadmap', 'bounty', 'grant', 'revenue_share', 'bounty_payout')),
  governance         text not null default 'treasury' check (governance in ('treasury', 'bounty')),
  author_id          uuid references public.profiles (id) on delete set null,
  author_wallet      text not null check (public.is_base58_address(author_wallet)),
  title              text not null check (char_length(title) between 4 and 120),
  body               text not null default '' check (char_length(body) <= 8000),
  payload            jsonb not null,
  payload_hash       text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  description_link   text not null check (char_length(description_link) <= 400),
  proposal_seed      text not null unique check (public.is_base58_address(proposal_seed)),
  onchain_pubkey     text not null unique check (public.is_base58_address(onchain_pubkey)),
  token_owner_record text not null check (public.is_base58_address(token_owner_record)),
  state              text not null default 'draft' check (state in (
                       'draft', 'submitting', 'voting', 'cooloff', 'succeeded', 'defeated',
                       'vetoed', 'executing', 'completed', 'cancelled', 'tampered', 'failed')),
  tampered_reason    text,
  yes_weight         bigint not null default 0,
  no_weight          bigint not null default 0,
  veto_weight        bigint not null default 0,
  voter_count        integer not null default 0,
  voting_at          timestamptz,
  voting_ends_at     timestamptz,
  cooloff_ends_at    timestamptz,
  tx_signatures      jsonb not null default '{}'::jsonb,
  post_id            uuid references public.profile_posts (id) on delete set null,
  last_synced_at     timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.dao_proposals is
  'Index of on-chain Realms proposals + their committed content (payload_hash is in the on-chain descriptionLink). Server-written only.';

create index if not exists dao_proposals_state_idx on public.dao_proposals (state, created_at desc);
create index if not exists dao_proposals_author_idx on public.dao_proposals (author_id, created_at desc);

-- THE COMMITMENT IS IMMUTABLE. Once a proposal leaves `draft` it exists on chain with
-- this content's hash in its descriptionLink; changing any of it here would make the
-- database disagree with what people voted on. Enforced in the data (a trigger binds
-- the service role too), not in the route, so no later code path can opt out.
create or replace function public.dao_proposals_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.state <> 'draft' and (
       new.kind is distinct from old.kind
    or new.governance is distinct from old.governance
    or new.title is distinct from old.title
    or new.body is distinct from old.body
    or new.payload is distinct from old.payload
    or new.payload_hash is distinct from old.payload_hash
    or new.description_link is distinct from old.description_link
    or new.proposal_seed is distinct from old.proposal_seed
    or new.onchain_pubkey is distinct from old.onchain_pubkey
    or new.token_owner_record is distinct from old.token_owner_record
    or new.author_wallet is distinct from old.author_wallet
  ) then
    raise exception 'dao proposal content is immutable once submitted' using errcode = '42501';
  end if;
  -- Final states are final: the mirror may never resurrect a closed proposal.
  if old.state in ('defeated', 'vetoed', 'completed', 'cancelled', 'tampered') and new.state <> old.state then
    raise exception 'dao proposal % is final', old.state using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists dao_proposals_guard on public.dao_proposals;
create trigger dao_proposals_guard
  before update on public.dao_proposals
  for each row execute procedure public.dao_proposals_guard();

alter table public.dao_proposals enable row level security;

-- Live proposals are public governance records. Drafts are visible to their author
-- only (an abandoned draft is nobody else's business).
drop policy if exists "DAO proposals are public once submitted" on public.dao_proposals;
create policy "DAO proposals are public once submitted"
  on public.dao_proposals for select
  to anon, authenticated
  using (state <> 'draft' or (select auth.uid()) = author_id);

grant select on table public.dao_proposals to anon, authenticated;
grant select, insert, update, delete on table public.dao_proposals to service_role;

-- ---------------------------------------------------------------------------------
-- 3. Votes (mirror of on-chain VoteRecords cast through Nexow)
-- ---------------------------------------------------------------------------------

create table if not exists public.dao_votes (
  id             uuid primary key default gen_random_uuid(),
  proposal_id    uuid not null references public.dao_proposals (id) on delete cascade,
  voter_id       uuid references public.profiles (id) on delete set null,
  wallet         text not null check (public.is_base58_address(wallet)),
  choice         text not null check (choice in ('approve', 'deny', 'veto')),
  weight         bigint not null default 0,
  -- sha256 of the exact transaction message the server built. The co-signer refuses
  -- to sign anything whose bytes differ (server/utils/dao/cosign.ts).
  message_sha256 text check (message_sha256 is null or message_sha256 ~ '^[0-9a-f]{64}$'),
  built_at       timestamptz not null default now(),
  status         text not null default 'built' check (status in ('built', 'sent', 'confirmed', 'failed')),
  tx_signature   text unique,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  -- ONE vote per wallet and per PERSON per proposal. The second key is what stops a
  -- member farming Nexow-paid VoteRecord rent by voting, relinquishing and voting
  -- again: Nexow sponsors exactly one vote per (member, proposal), ever.
  constraint dao_votes_wallet_once unique (proposal_id, wallet),
  constraint dao_votes_voter_once unique (proposal_id, voter_id)
);

create index if not exists dao_votes_proposal_idx on public.dao_votes (proposal_id, created_at desc);

alter table public.dao_votes enable row level security;

drop policy if exists "Confirmed DAO votes are public" on public.dao_votes;
create policy "Confirmed DAO votes are public"
  on public.dao_votes for select
  to anon, authenticated
  using (status = 'confirmed' or (select auth.uid()) = voter_id);

-- Column grant: the build hash is an implementation detail of the co-signer.
grant select (id, proposal_id, voter_id, wallet, choice, weight, status, tx_signature, created_at, updated_at)
  on table public.dao_votes to anon, authenticated;
grant select, insert, update, delete on table public.dao_votes to service_role;

-- ---------------------------------------------------------------------------------
-- 4. Effects (off-chain consequences of a passed proposal, applied exactly once)
-- ---------------------------------------------------------------------------------

create table if not exists public.dao_effects (
  id          uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references public.dao_proposals (id) on delete cascade,
  effect_key  text not null,
  kind        text not null check (kind in ('credits', 'param', 'bounty_open', 'bounty_paid')),
  status      text not null default 'pending' check (status in ('pending', 'applied', 'failed')),
  detail      jsonb not null default '{}'::jsonb,
  error       text,
  applied_at  timestamptz,
  created_at  timestamptz not null default now(),
  constraint dao_effects_once unique (proposal_id, effect_key)
);

alter table public.dao_effects enable row level security;
-- No client policies: effects are surfaced through the server's overview/detail API.
grant select, insert, update, delete on table public.dao_effects to service_role;

-- ---------------------------------------------------------------------------------
-- 5. Parameters set by governance
-- ---------------------------------------------------------------------------------

create table if not exists public.dao_params (
  key             text primary key check (key in ('dao_fee_bps', 'treasury_owner')),
  value           jsonb not null,
  set_by_proposal uuid references public.dao_proposals (id) on delete set null,
  updated_at      timestamptz not null default now(),
  -- The marketplace DAO fee is hard-capped in the data: a bug or a captured vote can
  -- never turn it into a 50% tax.
  constraint dao_params_fee_cap check (
    key <> 'dao_fee_bps'
    or case when jsonb_typeof(value) = 'number'
            then (value)::text::numeric between 0 and 500
                 and (value)::text::numeric = round((value)::text::numeric)
            else false end
  ),
  constraint dao_params_treasury_owner check (
    key <> 'treasury_owner'
    or value = 'null'::jsonb
    or (jsonb_typeof(value) = 'string' and public.is_base58_address(value #>> '{}'))
  )
);

insert into public.dao_params (key, value) values ('dao_fee_bps', '0'::jsonb) on conflict (key) do nothing;
insert into public.dao_params (key, value) values ('treasury_owner', 'null'::jsonb) on conflict (key) do nothing;

alter table public.dao_params enable row level security;

drop policy if exists "DAO parameters are public" on public.dao_params;
create policy "DAO parameters are public"
  on public.dao_params for select
  to anon, authenticated
  using (true);

grant select on table public.dao_params to anon, authenticated;
grant select, insert, update, delete on table public.dao_params to service_role;

create or replace function public.dao_set_param(p_key text, p_value jsonb, p_proposal uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.dao_params (key, value, set_by_proposal, updated_at)
  values (p_key, p_value, p_proposal, now())
  on conflict (key) do update
    set value = excluded.value, set_by_proposal = excluded.set_by_proposal, updated_at = now();
end;
$$;

revoke all on function public.dao_set_param(text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.dao_set_param(text, jsonb, uuid) to service_role;

-- ---------------------------------------------------------------------------------
-- 6. Leases (one sync at a time across Worker isolates)
-- ---------------------------------------------------------------------------------

create table if not exists public.dao_leases (
  name       text primary key,
  holder     text not null,
  expires_at timestamptz not null
);

alter table public.dao_leases enable row level security;
grant select, insert, update, delete on table public.dao_leases to service_role;

-- Take (or renew) a named lease. Returns true when `p_holder` now holds it.
create or replace function public.dao_take_lease(p_name text, p_holder text, p_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_holder text;
begin
  insert into public.dao_leases (name, holder, expires_at)
  values (p_name, p_holder, now() + make_interval(secs => greatest(p_seconds, 1)))
  on conflict (name) do update
    set holder = excluded.holder, expires_at = excluded.expires_at
    where public.dao_leases.expires_at < now() or public.dao_leases.holder = excluded.holder
  returning holder into v_holder;
  return v_holder = p_holder;
end;
$$;

revoke all on function public.dao_take_lease(text, text, integer) from public, anon, authenticated;
grant execute on function public.dao_take_lease(text, text, integer) to service_role;

-- ---------------------------------------------------------------------------------
-- 7. Notifications
-- ---------------------------------------------------------------------------------

-- Full list (house rule: drop/recreate the WHOLE list — 0129's set plus the DAO three).
alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in (
      'like', 'comment', 'follow', 'mention', 'reply', 'install',
      'connection_request', 'connection_accepted', 'comment_like',
      'collab_invite',
      'dao_result', 'dao_bounty', 'dao_alert'
    ));

alter table public.profile_notifications
  add column if not exists dao_proposal_id uuid
    references public.dao_proposals (id) on delete cascade;

-- Written by a trigger, never a client (the 0015 property). The author hears how
-- their proposal ended; the council hears immediately when a proposal is flagged as
-- tampered, because the veto window is the only place that can be acted on.
create or replace function public.notify_on_dao_proposal_state()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.state = old.state then
    return null;
  end if;

  if new.state in ('succeeded', 'defeated', 'vetoed', 'completed', 'failed') and new.author_id is not null then
    insert into public.profile_notifications (recipient_id, actor_id, type, dao_proposal_id)
    select new.author_id, new.author_id, 'dao_result', new.id
    where not exists (
      select 1 from public.profile_notifications n
       where n.recipient_id = new.author_id and n.type = 'dao_result'
         and n.dao_proposal_id = new.id and n.read = false
    );
  end if;

  if new.state = 'tampered' then
    insert into public.profile_notifications (recipient_id, actor_id, type, dao_proposal_id)
    select m.user_id, coalesce(new.author_id, m.user_id), 'dao_alert', new.id
      from public.dao_members m
     where m.is_council and m.unlinked_at is null and m.user_id is not null
       and not exists (
         select 1 from public.profile_notifications n
          where n.recipient_id = m.user_id and n.type = 'dao_alert' and n.dao_proposal_id = new.id
       );
  end if;
  return null;
end;
$$;

drop trigger if exists dao_proposals_notify on public.dao_proposals;
create trigger dao_proposals_notify
  after update of state on public.dao_proposals
  for each row execute procedure public.notify_on_dao_proposal_state();

-- ---------------------------------------------------------------------------------
-- 8. Realtime (advisory pings — clients re-read rows, never trust the payload)
-- ---------------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dao_proposals'
  ) then
    alter publication supabase_realtime add table public.dao_proposals;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dao_votes'
  ) then
    alter publication supabase_realtime add table public.dao_votes;
  end if;
end;
$$;

notify pgrst, 'reload schema';
