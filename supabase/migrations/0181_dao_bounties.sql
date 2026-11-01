-- 0181 — Nexow DAO bounties: the off-chain lifecycle of a funded bounty.
--
-- A bounty is two on-chain proposals bracketing off-chain work:
--
--   1. FUNDING — a community proposal on the Treasury governance. Its on-chain
--      transaction moves the USDC from the treasury into the Bounty governance's
--      escrow (a second native treasury), and its credits leg is RESERVED in the
--      credits pool (0180). Passing it opens the bounty.
--   2. Claim → submit happen here: a member claims the bounty and submits their work
--      (a link, or a published marketplace asset).
--   3. PAYOUT — a council-only proposal on the Bounty governance (`bounty_payout`)
--      that transfers the escrowed USDC to the claimant's wallet. When it completes,
--      the reserved credits are paid to the claimant.
--
-- Server-written only, like everything DAO; the table is public to read.

create table if not exists public.dao_bounties (
  id                  uuid primary key default gen_random_uuid(),
  proposal_id         uuid not null unique references public.dao_proposals (id) on delete cascade,
  status              text not null default 'funding' check (status in (
                        'funding', 'open', 'claimed', 'submitted', 'paying', 'paid', 'cancelled')),
  usdc_cents          bigint not null default 0 check (usdc_cents >= 0),
  credits             bigint not null default 0 check (credits >= 0),
  deadline            date not null,
  claimant_id         uuid references public.profiles (id) on delete set null,
  claimant_wallet     text check (claimant_wallet is null or public.is_base58_address(claimant_wallet)),
  claimed_at          timestamptz,
  submission_url      text check (submission_url is null or (char_length(submission_url) <= 500 and submission_url ~* '^https://')),
  submission_asset_id uuid references public.marketplace_assets (id) on delete set null,
  submission_note     text check (submission_note is null or char_length(submission_note) <= 2000),
  submitted_at        timestamptz,
  payout_proposal_id  uuid unique references public.dao_proposals (id) on delete set null,
  payout_tx           text,
  paid_at             timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists dao_bounties_status_idx on public.dao_bounties (status, deadline);
create index if not exists dao_bounties_claimant_idx on public.dao_bounties (claimant_id);

alter table public.dao_bounties enable row level security;

drop policy if exists "DAO bounties are public" on public.dao_bounties;
create policy "DAO bounties are public"
  on public.dao_bounties for select
  to anon, authenticated
  using (true);

grant select on table public.dao_bounties to anon, authenticated;
grant select, insert, update, delete on table public.dao_bounties to service_role;

-- The claimant hears when the council pays them; the bounty's author hears when work
-- is submitted. Trigger-written (the 0015 property), deduped on unread.
create or replace function public.notify_on_dao_bounty()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_author uuid;
begin
  if new.status = old.status then
    return null;
  end if;
  select author_id into v_author from public.dao_proposals where id = new.proposal_id;

  if new.status = 'paid' and new.claimant_id is not null then
    insert into public.profile_notifications (recipient_id, actor_id, type, dao_proposal_id)
    select new.claimant_id, coalesce(v_author, new.claimant_id), 'dao_bounty', new.proposal_id
    where not exists (
      select 1 from public.profile_notifications n
       where n.recipient_id = new.claimant_id and n.type = 'dao_bounty'
         and n.dao_proposal_id = new.proposal_id and n.read = false
    );
  end if;

  if new.status = 'submitted' and v_author is not null and new.claimant_id is not null
     and v_author <> new.claimant_id then
    insert into public.profile_notifications (recipient_id, actor_id, type, dao_proposal_id)
    select v_author, new.claimant_id, 'dao_bounty', new.proposal_id
    where not exists (
      select 1 from public.profile_notifications n
       where n.recipient_id = v_author and n.type = 'dao_bounty'
         and n.dao_proposal_id = new.proposal_id and n.read = false
    );
  end if;
  return null;
end;
$$;

drop trigger if exists dao_bounties_notify on public.dao_bounties;
create trigger dao_bounties_notify
  after update of status on public.dao_bounties
  for each row execute procedure public.notify_on_dao_bounty();

create or replace function public.dao_bounties_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists dao_bounties_touch on public.dao_bounties;
create trigger dao_bounties_touch
  before update on public.dao_bounties
  for each row execute procedure public.dao_bounties_touch();

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dao_bounties'
  ) then
    alter publication supabase_realtime add table public.dao_bounties;
  end if;
end;
$$;

notify pgrst, 'reload schema';
