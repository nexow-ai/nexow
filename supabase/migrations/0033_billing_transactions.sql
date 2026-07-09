-- Billing history — one row per money event (subscription invoice, one-time credit
-- purchase, refund). The Account → Plans → Billing tab reads this; the Stripe webhook
-- writes it (service_role). Mirrors the RLS + grant style of 0018_credits.sql.
--
-- The primary key is the Stripe object id (invoice id for subscriptions, Checkout
-- session id for one-time purchases), so a webhook re-delivery is an idempotent no-op
-- (insert … on conflict do nothing). Amounts are integer cents; never float money.

create table if not exists public.billing_transactions (
  id           text primary key,                       -- stripe invoice / checkout session id
  user_id      uuid not null references auth.users(id) on delete cascade,
  kind         text not null check (kind in ('subscription','purchase','refund','adjustment')),
  status       text not null default 'paid',           -- paid | refunded | failed
  amount_cents bigint not null default 0 check (amount_cents >= 0),
  currency     text not null default 'usd',
  credits      bigint not null default 0,              -- credits this payment granted (0 = none)
  description  text,
  plan_key     text,
  invoice_url  text,                                   -- Stripe hosted invoice / receipt link
  stripe_ref   text,                                   -- secondary ref (subscription id, payment intent…)
  created_at   timestamptz not null default now()
);

create index if not exists billing_transactions_user_idx
  on public.billing_transactions (user_id, created_at desc);

alter table public.billing_transactions enable row level security;

-- Owner-read only. No client write policy — all writes are server-side via service_role.
drop policy if exists "own billing transactions" on public.billing_transactions;
create policy "own billing transactions" on public.billing_transactions
  for select to authenticated using ((select auth.uid()) = user_id);

grant select on table public.billing_transactions to authenticated;
grant select, insert, update, delete on table public.billing_transactions to service_role;
