-- Glance feed tokens: how a native home screen widget refreshes with the Nexow
-- app closed.
--
-- A widget publishes its glance (ctx.glance.set, app/native/glanceContract.ts)
-- into user_docs, collection `glance`. The mobile app hands those to the native
-- widgets while it runs. With the app closed, the iOS WidgetKit extension and
-- the Android widget fetch them themselves from GET /api/widgets/glance/feed,
-- on the schedule the system allows (WidgetKit's daily budget, WorkManager's
-- 30-minute period).
--
-- They must never hold the user's session (a refresh token in an extension's
-- container is a full account takeover the day that container leaks). So the
-- app mints this instead: a random token that can do exactly one thing — read
-- that account's glances, which are lock-screen text by contract — and nothing
-- else, anywhere. Stored as hex(sha256(token)), like widget_api_tokens (0148),
-- so the table never holds a usable token. Revoked on sign-out, replaced on each
-- sign-in, and cascaded away with the account.
--
-- No policies for authenticated or anon: only the server (service_role) reads
-- or writes it, through the routes under server/api/widgets/glance/.

create table if not exists public.glance_feed_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  token_hash   text not null unique,
  -- A short name for the device ("iPhone", "Android"), for a future devices list.
  label        text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz,

  constraint glance_feed_tokens_hash_shape check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint glance_feed_tokens_label_len check (label is null or char_length(label) <= 40)
);

create index if not exists glance_feed_tokens_user_idx
  on public.glance_feed_tokens (user_id, created_at desc)
  where revoked_at is null;

alter table public.glance_feed_tokens enable row level security;

revoke all on table public.glance_feed_tokens from public, anon, authenticated;
grant select, insert, update, delete on table public.glance_feed_tokens to service_role;

comment on table public.glance_feed_tokens is
  'Read-only tokens a native home screen widget uses to fetch its glances (user_docs collection glance) with the app closed. hex(sha256) only; service_role only.';
