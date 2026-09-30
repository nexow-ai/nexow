-- Real account deletion (POST /api/account/delete).
--
-- Until now "delete account" only forgot an account on one device (the
-- IndexedDB switcher). The route deletes the auth user for real, and everything
-- keyed to it goes by the foreign keys below. This migration is what makes that
-- one call safe: nothing blocks it, and the rows other people depend on survive
-- it without naming the person who left.
--
-- THE AUDIT. Every foreign key to auth.users and public.profiles in 0001-0156
-- was checked. None is left at NO ACTION / RESTRICT, so `auth.admin.deleteUser`
-- is never refused by the schema. (credit_ledger / ai_usage_events point at
-- credit_holds / credit_lots with NO ACTION, but those rows are the same user's
-- and go in the same cascade, which NO ACTION checks only at statement end.)
-- What each group does on deletion, and why:
--
--   DELETED (on delete cascade, unchanged) — the person's own data:
--     profiles, user_docs, user_secrets, user_sync, sync_credentials, bots and
--     their runs/versions/messages, agents, copilot runs, widget build jobs,
--     widget APIs and tokens, workspace layouts (+ history), boards, shared
--     themes, shared screens, devices / logins / push subscriptions / PWA
--     installs, security policy, MFA recovery codes, security events, and the
--     credit ledger (credit_accounts / lots / holds / ledger, ai_usage_events,
--     billing_transactions, badge_rewards).
--       * Credits have no cash value once the account is gone. The legal record
--         of every payment (invoices, charges) stays in Stripe, which keeps
--         them after the customer is deleted — so our mirror of it goes.
--       * Security events cascade too: the account's activity log is its own
--         data. The deletion itself is recorded in account_deletion_log below,
--         which names nobody.
--     Posts, comments, likes, reactions, follows, friendships, notifications,
--     views: cascade. Public posts are the person's content; the right to
--     erasure covers them.
--     Private messages (dm_conversations / dm_messages, dm_groups the person
--     created, dm_group_messages they sent, chat_room_messages they sent):
--     cascade, as 0025 / 0046 / 0121 designed. A DM is the sender's personal
--     data; keeping it under an anonymous name would still publish what they
--     wrote. The other party loses the thread — the price of erasure, and the
--     one the product already chose (0121's note on dm_groups.creator_id).
--
--   KEPT, AUTHOR NULLED (on delete set null, unchanged) — shared things other
--   people rely on:
--     marketplace_assets.author_id / origin_author_id (installs and lineage
--     keep working), marketplace_orders.seller_id and
--     marketplace_order_payouts.recipient_id (a settled payment is a fact about
--     the past), marketplace_activity.actor_id, chat_rooms.creator_id and
--     last_message_sender_id, group/room member `added_by`, widget room items
--     `updated_by`, screen collab docs `author_id`, widget API records
--     `created_by`, widget_build_jobs.payer_id.
--
--   CHANGED HERE:
--     1. marketplace_orders.buyer_id: cascade → set null. A PAID order carries
--        the on-chain signature and the seller's (and upstream royalty
--        holders') payout rows; cascading it away erased their sales history
--        because the buyer left. Paid orders now outlive the buyer, exactly as
--        they already outlive the seller. Unpaid ones are deleted by
--        prepare_account_deletion() below — an abandoned checkout is nobody's
--        record.
--     2. community_reports.reporter_id: cascade → set null. A report about
--        someone else's harassment must not vanish from the moderation queue
--        because the reporter deleted their account. Reports ABOUT the deleted
--        account (or its posts/comments) still cascade: the target is gone.
--     3. marketplace_order_payouts.recipient_username: a text snapshot of the
--        recipient's handle, which the FK cannot null. prepare_account_deletion()
--        blanks it for the leaving account.
--
--   NOT PRESENT: there are no DAO voting/treasury tables, and wallet addresses
--   live on profiles (deleted with it). Tokens already on-chain cannot be
--   touched by anyone; orders keep `seller_wallet` because it is where a
--   settled payment went.
--
-- ALSO HERE:
--   * account_storage_objects(user): every Storage object to remove, across
--     all buckets — `<uid>/…` in avatars, banners, sync and profile-posts, the
--     person's dm-media (every 1:1 thread they are in, which cascades away with
--     them; their folder in each group; every file of a group they created),
--     and anything else they own by owner_id.
--   * account_deletion_log: one row per completed deletion. No user id, no
--     email, no IP — only when, from which surface, and what the route did.
--
-- All three functions/tables are service_role only; nothing here is reachable
-- from a client session.

-- ---------------------------------------------------------------------------
-- 1. marketplace_orders.buyer_id: keep paid orders when the buyer leaves
-- ---------------------------------------------------------------------------
alter table public.marketplace_orders alter column buyer_id drop not null;
alter table public.marketplace_orders
  drop constraint if exists marketplace_orders_buyer_id_fkey;
alter table public.marketplace_orders
  add constraint marketplace_orders_buyer_id_fkey
  foreign key (buyer_id) references public.profiles (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 2. community_reports.reporter_id: keep reports when the reporter leaves
-- ---------------------------------------------------------------------------
alter table public.community_reports alter column reporter_id drop not null;
alter table public.community_reports
  drop constraint if exists community_reports_reporter_id_fkey;
alter table public.community_reports
  add constraint community_reports_reporter_id_fkey
  foreign key (reporter_id) references public.profiles (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 3. What the FKs cannot do: drop unpaid orders, blank handle snapshots
-- ---------------------------------------------------------------------------
create or replace function public.prepare_account_deletion(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_orders   integer;
  v_payouts  integer;
begin
  if p_user is null then
    raise exception 'prepare_account_deletion: user required';
  end if;

  delete from public.marketplace_orders
  where buyer_id = p_user and status <> 'paid';
  get diagnostics v_orders = row_count;

  update public.marketplace_order_payouts
  set recipient_username = ''
  where recipient_id = p_user and recipient_username <> '';
  get diagnostics v_payouts = row_count;

  return jsonb_build_object('unpaidOrders', v_orders, 'payoutHandles', v_payouts);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Every Storage object the account leaves behind
-- ---------------------------------------------------------------------------
-- Paged by the caller: it removes a page through the Storage API (a direct
-- DELETE on storage.objects would orphan the underlying files) and asks again
-- until the answer is empty.
create or replace function public.account_storage_objects(p_user uuid, p_limit integer default 500)
returns table (bucket_id text, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select o.bucket_id, o.name
  from storage.objects o
  where
    -- Owner-foldered buckets (0002, 0012): `<uid>/…`.
    (o.bucket_id in ('avatars', 'banners', 'sync', 'profile-posts')
      and split_part(o.name, '/', 1) = p_user::text)
    -- dm-media (0154): `dm/<a>_<b>/<sender>/<file>` — the whole thread, since
    -- the conversation cascades away with either party …
    or (o.bucket_id = 'dm-media'
      and split_part(o.name, '/', 1) = 'dm'
      and p_user::text = any (string_to_array(split_part(o.name, '/', 2), '_')))
    -- … `g/<group>/<sender>/<file>` — their own files in any group …
    or (o.bucket_id = 'dm-media'
      and split_part(o.name, '/', 1) = 'g'
      and split_part(o.name, '/', 3) = p_user::text)
    -- … and every file of a group they created, which cascades too.
    or (o.bucket_id = 'dm-media'
      and split_part(o.name, '/', 1) = 'g'
      and split_part(o.name, '/', 2) in (
        select g.id::text from public.dm_groups g where g.creator_id = p_user
      ))
    -- Anything else they uploaded, in any bucket.
    or o.owner_id = p_user::text
  order by o.bucket_id, o.name
  limit greatest(1, least(coalesce(p_limit, 500), 1000));
$$;

-- ---------------------------------------------------------------------------
-- 5. The deletion record — no personal data
-- ---------------------------------------------------------------------------
create table if not exists public.account_deletion_log (
  id                      uuid primary key default gen_random_uuid(),
  deleted_at              timestamptz not null default now(),
  surface                 text not null check (surface in ('web', 'mobile')),
  second_factor           boolean not null default false,
  subscriptions_cancelled integer not null default 0 check (subscriptions_cancelled >= 0),
  stripe_customer_removed boolean not null default false,
  storage_objects_removed integer not null default 0 check (storage_objects_removed >= 0)
);

alter table public.account_deletion_log enable row level security;
-- No policies: no client session reads or writes it.

create index if not exists account_deletion_log_at_idx
  on public.account_deletion_log (deleted_at desc);

-- ---------------------------------------------------------------------------
-- Grants (the 0017 lesson: a missing grant is an opaque 42501)
-- ---------------------------------------------------------------------------
revoke all on table public.account_deletion_log from public, anon, authenticated;
grant select, insert on table public.account_deletion_log to service_role;

revoke all on function public.prepare_account_deletion(uuid) from public, anon, authenticated;
revoke all on function public.account_storage_objects(uuid, integer) from public, anon, authenticated;
grant execute on function public.prepare_account_deletion(uuid) to service_role;
grant execute on function public.account_storage_objects(uuid, integer) to service_role;
