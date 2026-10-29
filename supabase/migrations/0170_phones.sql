-- Phones: a real phone number (Twilio) plus a persistent cloud Android device
-- (Genymotion SaaS), owned by an account and shown inside a widget box.
--
-- The row is the ONE source of truth for a phone's life: what has been bought or
-- created at each provider (the ids are written the moment the provider answers,
-- so a retried step adopts instead of buying twice), what the user asked for
-- (`power` is intent, `status` is where the device actually is), and the metering
-- cursor the per-minute charge advances from. Every write is service-role — the
-- step function in server/utils/phones/advance.ts, driven by the phones:tick sweep
-- and by the owner's own sync/heartbeat calls. The owner only READS; the SELECT
-- policy also scopes realtime delivery (0042 precedent).
--
-- Nothing secret lives here. Provider uuids/SIDs are identifiers that are useless
-- without the platform's API token, and the short-lived WebRTC token the player
-- needs is fetched live by /api/phones/:id/session, never stored.

create table if not exists public.phones (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references auth.users on delete cascade,
  -- Where the phone IS. 'stopping' covers the save-then-stop that persists the
  -- device image; 'suspended' is unpaid rent; 'deleting' tears both providers down.
  status             text not null default 'provisioning'
    check (status in ('provisioning', 'ready', 'starting', 'online', 'stopping', 'suspended', 'error', 'deleting')),
  -- Sub-step inside provisioning/deleting, for the progress UI only.
  phase              text,
  -- What the user ASKED for. The step function drives `status` toward it.
  power              text not null default 'off' check (power in ('off', 'on')),
  label              text check (char_length(label) <= 80),
  country_code       text not null check (country_code ~ '^[A-Z]{2}$'),
  number_type        text not null check (number_type in ('local', 'mobile')),
  -- E.164, set the moment Twilio answers the purchase.
  phone_number       text unique,
  twilio_number_sid  text unique,
  -- The phone's own OS image (a duplicate of the golden image), its recipe, and
  -- the instance currently running from it (null while off).
  geny_image_uuid    uuid,
  geny_recipe_uuid   uuid,
  geny_instance_uuid uuid,
  -- Last Genymotion instance state observed (CREATING … ONLINE … OFFLINE).
  instance_state     text,
  online_since       timestamptz,
  -- Last viewer heartbeat; idle auto-save keys off it.
  last_seen_at       timestamptz,
  -- Metering cursor: device time before this instant has been charged.
  billed_until       timestamptz,
  rent_paid_until    timestamptz,
  rent_grace_until   timestamptz,
  pause_reason       text check (pause_reason in ('idle', 'credits', 'rent', 'provider', 'session_cap')),
  error              text,
  attempts           int not null default 0,
  -- Claimed-until. The step function is single-writer per row.
  lease_until        timestamptz,
  next_run_at        timestamptz not null default now(),
  terms_version      text not null,
  terms_accepted_at  timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- The sweep's scan: rows whose next step is due.
create index if not exists phones_due_idx on public.phones (next_run_at);
-- The owner's view (boot load, caps).
create index if not exists phones_user_idx on public.phones (user_id, created_at);

-- Inbound SMS to a phone's number. Inserted by the Twilio webhook; the streaming
-- client injects undelivered rows into the running device and acks them.
create table if not exists public.phone_messages (
  id                     uuid primary key default gen_random_uuid(),
  phone_id               uuid not null references public.phones(id) on delete cascade,
  -- Denormalised: realtime filters are single-column equality.
  user_id                uuid not null references auth.users on delete cascade,
  direction              text not null check (direction in ('inbound', 'outbound')),
  from_number            text not null,
  to_number              text not null,
  body                   text not null check (char_length(body) <= 4000),
  num_media              int  not null default 0,
  -- Twilio MessageSid: the dedupe key for redelivered webhooks.
  provider_sid           text not null unique,
  delivered_to_device_at timestamptz,
  delivery_attempts      int  not null default 0,
  delivery_error         text,
  created_at             timestamptz not null default now()
);

create index if not exists phone_messages_phone_idx
  on public.phone_messages (phone_id, created_at desc);
create index if not exists phone_messages_undelivered_idx
  on public.phone_messages (phone_id)
  where delivered_to_device_at is null;

alter table public.phones enable row level security;
alter table public.phone_messages enable row level security;

drop policy if exists "Users read their own phones" on public.phones;
create policy "Users read their own phones"
  on public.phones for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users read their own phone messages" on public.phone_messages;
create policy "Users read their own phone messages"
  on public.phone_messages for select
  using ((select auth.uid()) = user_id);

-- Explicit grants (the 0017 lesson: a missing grant is an opaque 42501).
grant select on table public.phones to authenticated;
grant select on table public.phone_messages to authenticated;
grant select, insert, update, delete on table public.phones to service_role;
grant select, insert, update, delete on table public.phone_messages to service_role;

-- Server-clock updated_at on every write.
drop trigger if exists phones_touch on public.phones;
create trigger phones_touch
  before insert or update on public.phones
  for each row execute function public.user_docs_touch();

-- Realtime: status/power transitions and new messages stream to the owner's
-- devices. Guarded add (0019/0035/0042 precedent).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'phones'
  ) then
    alter publication supabase_realtime add table public.phones;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'phone_messages'
  ) then
    alter publication supabase_realtime add table public.phone_messages;
  end if;
end $$;

-- Device minutes and number rent settle through the same ledger as AI spend
-- (settle_credits writes an ai_usage_events row with the hold's kind — 0036 is the
-- incident a missing kind causes). Apply BEFORE the code that charges 'phone'.
-- The list is kept whole, and it includes 'widget-app' (0166_widget_apps on
-- feat/super-widget): this check REPLACES the constraint, so whichever migration
-- runs last must carry every kind, or the other feature's settles start failing.
alter table public.ai_usage_events
  drop constraint if exists ai_usage_events_kind_check;

alter table public.ai_usage_events
  add constraint ai_usage_events_kind_check
  -- Carry every kind this check has ever listed. The statement REPLACES the
  -- constraint, and on projects where 0171/0176 already landed, omitting 'vm'
  -- or 'nexow' fails against existing rows. 0172 / 0176 re-assert the full list.
  check (kind in ('widget', 'link', 'title', 'bot', 'agent', 'copilot', 'widget-app', 'phone', 'vm', 'nexow'));

-- Privacy-mode activation wipes the cloud, but a phone is a PAID resource at two
-- providers that SQL cannot release. The client refuses to activate privacy mode
-- while phones exist; this is the backstop: a phone that still holds a provider
-- id makes the wipe fail loudly rather than orphan a number that keeps billing.
-- Extends 0150's wipe in place.
create or replace function public.user_docs_wipe()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if exists (
    select 1 from public.phones
    where user_id = v_uid
      and (twilio_number_sid is not null
        or geny_image_uuid is not null
        or geny_recipe_uuid is not null
        or geny_instance_uuid is not null)
  ) then
    raise exception 'phones_provisioned'
      using hint = 'Delete your phones before activating privacy mode';
  end if;
  delete from public.phone_messages where user_id = v_uid;
  delete from public.phones where user_id = v_uid;
  delete from public.user_docs where user_id = v_uid;
  delete from public.user_secrets where user_id = v_uid;
  delete from public.widget_build_jobs where user_id = v_uid;
  delete from public.copilot_runs where user_id = v_uid;
  delete from public.agent_deployments where user_id = v_uid;
  delete from public.agent_runs where user_id = v_uid;
  delete from public.agent_signals where user_id = v_uid;
  -- Legacy snapshot-sync leftovers (kept read-only for migration; a privacy-mode user
  -- explicitly wants nothing of theirs in the cloud).
  delete from public.sync_credentials where user_id = v_uid;
  delete from public.user_sync where user_id = v_uid;
end;
$$;

revoke execute on function public.user_docs_wipe() from public, anon;
grant execute on function public.user_docs_wipe() to authenticated;
