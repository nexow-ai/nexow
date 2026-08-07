-- Copilot turn feedback: "Went well" likes + "Report a problem" flags from the
-- Copilot chat timeline (CopilotChatTab.vue), mirroring widget-chat build
-- feedback (0125/0126) for the assistant's own turns.
--
-- Reached from the small thumbs-up / Report buttons under every settled
-- assistant turn. Likes are one click with no free text; reports always carry
-- a required message, and optionally a client-assembled debug blob (the
-- preceding user prompt, the reply text/reasoning, and a compact event
-- timeline) shipped by /api/copilot/report — conversations live in IndexedDB
-- (see app/copilot/copilotDb), so the server has no independent way to read them.
--
-- All writes are service-role (the routes validate + insert); the liker /
-- reporter can read back their own rows (0042/0125 precedent).

create table if not exists public.copilot_turn_reports (
  id               uuid primary key default gen_random_uuid(),
  reporter_id      uuid not null references auth.users on delete cascade,
  conversation_id  text not null,
  message_id       text not null,
  message          text not null,
  include_debug    boolean not null default false,
  debug_payload    jsonb,
  status           text not null default 'open' check (status in ('open', 'reviewed', 'dismissed', 'actioned')),
  created_at       timestamptz not null default now(),

  constraint copilot_turn_reports_message_len check (char_length(message) <= 4000)
);

create index if not exists copilot_turn_reports_reporter_created_idx
  on public.copilot_turn_reports (reporter_id, created_at desc);

create index if not exists copilot_turn_reports_status_created_idx
  on public.copilot_turn_reports (status, created_at desc);

alter table public.copilot_turn_reports enable row level security;

drop policy if exists "Users read their own copilot turn reports" on public.copilot_turn_reports;
create policy "Users read their own copilot turn reports"
  on public.copilot_turn_reports for select
  using ((select auth.uid()) = reporter_id);

grant select on table public.copilot_turn_reports to authenticated;
grant select, insert, update, delete on table public.copilot_turn_reports to service_role;

-- Same per-account cap as widget_build_reports (0125) / community_reports (0043).
drop trigger if exists copilot_turn_reports_rate_guard on public.copilot_turn_reports;
create trigger copilot_turn_reports_rate_guard
  before insert on public.copilot_turn_reports
  for each row execute procedure private.community_rate_guard('reporter_id', '5', '30');


create table if not exists public.copilot_turn_likes (
  id               uuid primary key default gen_random_uuid(),
  liker_id         uuid not null references auth.users on delete cascade,
  conversation_id  text not null,
  message_id       text not null,
  created_at       timestamptz not null default now(),

  -- One like per turn per account. Message ids are UUIDs, so scoping the
  -- unique key to the message alone is enough; conversation_id is kept for
  -- triage (which thread was this in?).
  constraint copilot_turn_likes_unique unique (liker_id, message_id)
);

create index if not exists copilot_turn_likes_conversation_created_idx
  on public.copilot_turn_likes (conversation_id, created_at desc);

alter table public.copilot_turn_likes enable row level security;

drop policy if exists "Users read their own copilot turn likes" on public.copilot_turn_likes;
create policy "Users read their own copilot turn likes"
  on public.copilot_turn_likes for select
  using ((select auth.uid()) = liker_id);

grant select on table public.copilot_turn_likes to authenticated;
grant select, insert, update, delete on table public.copilot_turn_likes to service_role;

-- Same looser per-account cap as widget_build_likes (0126).
drop trigger if exists copilot_turn_likes_rate_guard on public.copilot_turn_likes;
create trigger copilot_turn_likes_rate_guard
  before insert on public.copilot_turn_likes
  for each row execute procedure private.community_rate_guard('liker_id', '10', '60');
