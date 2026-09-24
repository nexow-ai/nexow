-- Let a native app subscribe to push at all.
--
-- 0089 modelled one transport: Web Push. The row REQUIRES `p256dh` and `auth`,
-- the two keys a browser's PushSubscription hands over, because every
-- subscription came from a service-worker registration and the payload is
-- encrypted to those keys end to end.
--
-- An APNs or FCM registration token has neither. It is not a URL to POST to and
-- it carries no key material: the platform encrypts in its own way, and the
-- server authenticates to the platform rather than to the device. So the mobile
-- app could not insert a row at all — not "push was off for it", but the schema
-- refused the shape.
--
-- WHAT CHANGES, AND WHAT DOES NOT.
--
--   * `platform` names the transport. Existing rows are 'web', which is what
--     they are, so nothing has to be backfilled by hand.
--   * `p256dh` and `auth` become nullable, and a CHECK keeps them required for
--     'web'. Relaxing a NOT NULL without putting the rule back somewhere is how
--     a table quietly starts accepting rows that no sender can use.
--   * `endpoint` keeps its meaning AND its global uniqueness: for a native row
--     it holds the registration token, which identifies exactly one app install
--     on one device — the same "belongs to an installation, not an account"
--     property the comment on 0089 explains at length. Whoever subscribes last
--     owns it, for the same reason.
--
-- Everything else — topics, failure counting, reaping, the owner-read/delete
-- policies — is transport-agnostic and is left alone.

alter table public.user_push_subscriptions
  add column if not exists platform text not null default 'web';

alter table public.user_push_subscriptions
  alter column p256dh drop not null,
  alter column auth drop not null;

alter table public.user_push_subscriptions
  drop constraint if exists user_push_subscriptions_platform_check;

alter table public.user_push_subscriptions
  add constraint user_push_subscriptions_platform_check
  check (platform in ('web', 'ios', 'android'));

-- The rule the dropped NOT NULLs used to enforce, now stated where it is true:
-- a web row without its keys cannot be encrypted to, so it is not a
-- subscription — it is a row that will fail on every send until it is retired.
alter table public.user_push_subscriptions
  drop constraint if exists user_push_subscriptions_web_keys_check;

alter table public.user_push_subscriptions
  add constraint user_push_subscriptions_web_keys_check
  check (
    platform <> 'web'
    or (p256dh is not null and auth is not null)
  );

comment on column public.user_push_subscriptions.platform is
  'Transport for this row: web (VAPID + encrypted payload, keys required) or ios/android (a registration token in `endpoint`, delivered through FCM).';

comment on column public.user_push_subscriptions.endpoint is
  'Web: the push service URL. Native: the FCM registration token. Globally unique either way — a subscription belongs to one browser or one app install, never to an account.';

comment on table public.user_push_subscriptions is
  'Push endpoints per browser or app install. Written by service-role /api/push/*; owners read their own. endpoint is globally unique because a subscription belongs to an installation, not an account.';

-- Sends fan out per user and topic; platform only picks the transport once the
-- rows are in hand, so it needs no index of its own. This one exists because
-- the sweep that retires dead rows scans by failure count.
create index if not exists user_push_subscriptions_platform_idx
  on public.user_push_subscriptions (user_id, platform);
