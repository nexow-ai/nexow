-- Web Push subscriptions: the channel that reaches a user when the app is CLOSED.
--
-- Everything alert-shaped in Nexow so far (bot signals, DMs, community activity)
-- only ever arrived while a tab was open — useOsNotifications explicitly said as
-- much: "this works exactly as long as the app is open somewhere". A bot that
-- watches a market at 3am is worth very little under that rule. This table is the
-- other half: a per-browser push endpoint the server can post to at any time.
--
-- Shape notes:
--
--   * `endpoint` is globally unique, not unique-per-user. A push subscription
--     belongs to a SERVICE WORKER REGISTRATION (one per browser profile per
--     origin), not to an account — two accounts signed in on the same browser
--     share one endpoint. So the row is re-owned on subscribe: whoever last
--     subscribed on that browser is who its notifications are for. Making it
--     unique per user instead would leave the previous account's row live and
--     send them someone else's alerts.
--
--   * `p256dh` / `auth` are the browser's own public key and shared secret from
--     PushSubscription.getKey(). They are not OUR secrets — they are useless
--     without the push service endpoint, and the payload encryption (RFC 8291)
--     is done per send. Still service-role-only for writes, like every other
--     server-derived table here.
--
--   * `topics` is the per-device opt-in. A user may want bot alerts on their
--     phone but not on the desktop that is already showing them a dashboard, so
--     the filter lives on the subscription rather than on the account.
--
--   * `failure_count` / `last_failure_at` support the reaper: a push service
--     answers 404/410 for an endpoint the browser has discarded (uninstall,
--     cleared data). Those rows are deleted on sight; anything else that fails
--     repeatedly is retired after MAX_PUSH_FAILURES so a dead endpoint can't be
--     retried forever on every bot run.

create table if not exists public.user_push_subscriptions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users on delete cascade,
  -- The push service URL (FCM / Mozilla / Apple). Globally unique — see above.
  endpoint         text not null unique,
  -- Browser-supplied keys from PushSubscription.getKey(), base64url.
  p256dh           text not null,
  auth             text not null,
  -- Ties the subscription to the row in user_devices (same localStorage device
  -- id), so Settings → Devices can say which browsers can be reached.
  device_key       text,
  user_agent       text,
  -- Per-device opt-in. Subset of ('alerts','messages','community','system').
  topics           text[] not null default array['alerts', 'messages', 'system'],
  created_at       timestamptz not null default now(),
  last_used_at     timestamptz,
  last_failure_at  timestamptz,
  failure_count    integer not null default 0
);

comment on table public.user_push_subscriptions is
  'Web Push endpoints per browser. Written by service-role /api/push/*; owners read their own. endpoint is globally unique because a subscription belongs to a browser, not an account.';

create index if not exists user_push_subscriptions_user_idx
  on public.user_push_subscriptions (user_id);

alter table public.user_push_subscriptions enable row level security;

-- Owner READ + DELETE. Read so Settings → Device can list "this browser is
-- subscribed"; delete so "turn push off here" works even if the server route is
-- unreachable. Inserts and updates stay service-role: the endpoint keys are
-- verified against the caller's session there, and failure bookkeeping is ours.
drop policy if exists "Users read their own push subscriptions" on public.user_push_subscriptions;
create policy "Users read their own push subscriptions"
  on public.user_push_subscriptions for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users delete their own push subscriptions" on public.user_push_subscriptions;
create policy "Users delete their own push subscriptions"
  on public.user_push_subscriptions for delete
  using ((select auth.uid()) = user_id);

-- Explicit grants (the 0017 lesson: a missing grant is an opaque 42501).
grant select, delete on table public.user_push_subscriptions to authenticated;
grant select, insert, update, delete on table public.user_push_subscriptions to service_role;
