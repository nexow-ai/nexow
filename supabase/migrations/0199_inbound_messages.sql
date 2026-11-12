-- Inbound messages from the public forms: contact form, bug reports, newsletter signups.
--
-- Until now these three unauthenticated routes only wrote a log line. Each one now inserts a
-- row here through the service role (server/utils/contact.ts, bugReports.ts, newsletter.ts):
--
--   * contact_messages   — POST /api/contact (marketing site). Name, email, inquiry type,
--                          message, the inbox it was routed to, and the origin + user-agent
--                          for abuse triage. The route also mails it to that inbox.
--   * app_bug_reports        — POST /api/community/report (Settings -> General). Title,
--                          description, app version, the OPT-IN diagnostics string, user-agent.
--                          No account id: the route is anonymous.
--   * newsletter_signups — POST /api/newsletter. Email, placement tag, origin + user-agent.
--                          One row per address (unique on lower(email)); a repeat signup is
--                          ignored and the FIRST source is kept.
--
-- The `id` is the uuid the route generated and echoed back to the submitter, so a support
-- reply can be traced to its row. Length caps mirror the route validators (FIELD_CAPS in
-- server/utils/requestGuards.ts); user_agent / origin are request headers, clipped to 512 by
-- the server before the insert. Minimum lengths are 1 rather than the routes' own minimums:
-- the routes count UTF-16 units and char_length counts code points, so a check here must
-- never be stricter than the validator that already passed the row.
--
-- Deploys ship before migrations are applied, so the routes treat a missing table (PGRST205)
-- like any other storage failure and fall back to the log line.
--
-- Service role only. RLS is on with NO policies, and every privilege is revoked from the API
-- roles (and the service role's default ALL), so the browser can neither read nor write these
-- tables — rows arrive only through the routes, which validate them. The operator reads them
-- with the service role (SQL editor). The service role may insert and read, nothing more:
-- deletions (e.g. an erasure request) are done by the table owner.

-- ---------------------------------------------------------------------------------------------
-- contact_messages
-- ---------------------------------------------------------------------------------------------

create table public.contact_messages (
  id           uuid primary key default gen_random_uuid(),
  received_at  timestamptz not null default now(),

  inbox        text not null check (char_length(inbox) between 3 and 254),
  type         text not null check (type in ('support', 'sales', 'partnership', 'other')),
  name         text not null check (char_length(name) between 1 and 120),
  email        text not null check (char_length(email) between 3 and 254),
  message      text not null check (char_length(message) between 1 and 4000),

  user_agent   text check (char_length(user_agent) <= 512),
  origin       text check (char_length(origin) <= 512)
);

alter table public.contact_messages enable row level security;
-- No policies on purpose: with RLS on and none defined, no API role can touch a row.
revoke all on public.contact_messages from public, anon, authenticated, service_role;
grant insert, select on public.contact_messages to service_role;

create index if not exists contact_messages_received_idx on public.contact_messages (received_at);

-- ---------------------------------------------------------------------------------------------
-- app_bug_reports
-- ---------------------------------------------------------------------------------------------
-- Not `bug_reports`: that name is taken in production by a separate, hand-made ops table (bugs
-- reported to Claude Code and processed by it with the service key — severity / status /
-- claude_notes / commit_ref). In-app reports are untrusted public input and must never land in a
-- table an agent works through, so they get their own.

create table public.app_bug_reports (
  id           uuid primary key default gen_random_uuid(),
  received_at  timestamptz not null default now(),

  title        text not null check (char_length(title) between 1 and 200),
  description  text not null check (char_length(description) between 1 and 8000),
  version      text check (char_length(version) between 1 and 64),
  diagnostics  text check (char_length(diagnostics) between 1 and 4000),

  user_agent   text check (char_length(user_agent) <= 512)
);

alter table public.app_bug_reports enable row level security;
-- No policies on purpose: with RLS on and none defined, no API role can touch a row.
revoke all on public.app_bug_reports from public, anon, authenticated, service_role;
grant insert, select on public.app_bug_reports to service_role;

create index if not exists app_bug_reports_received_idx on public.app_bug_reports (received_at);

-- ---------------------------------------------------------------------------------------------
-- newsletter_signups
-- ---------------------------------------------------------------------------------------------

create table public.newsletter_signups (
  id           uuid primary key default gen_random_uuid(),
  received_at  timestamptz not null default now(),

  email        text not null check (char_length(email) between 3 and 254),
  -- The dedupe key. Generated, so it can never disagree with `email`; a real UNIQUE
  -- constraint (not an expression index) so the route's
  -- `upsert(row, { onConflict: 'email_norm', ignoreDuplicates: true })` compiles to
  -- `on conflict (email_norm) do nothing` — a repeat signup keeps the first row.
  email_norm   text generated always as (lower(email)) stored,
  source       text not null check (source ~ '^[a-z0-9][a-z0-9-]{0,31}$'),

  user_agent   text check (char_length(user_agent) <= 512),
  origin       text check (char_length(origin) <= 512),

  constraint newsletter_signups_email_norm_key unique (email_norm)
);

alter table public.newsletter_signups enable row level security;
-- No policies on purpose: with RLS on and none defined, no API role can touch a row.
-- `on conflict do nothing` needs INSERT only (DO UPDATE would need UPDATE).
revoke all on public.newsletter_signups from public, anon, authenticated, service_role;
grant insert, select on public.newsletter_signups to service_role;

create index if not exists newsletter_signups_received_idx on public.newsletter_signups (received_at);
