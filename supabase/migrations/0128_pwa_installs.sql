-- PWA installs: an append-only ledger of confirmed "add to home screen" events
-- (Settings → This device → Install App).
--
-- Written from the client's $pwa.isPWAInstalled transition (see
-- app/components/settings/SettingsInstall.vue), which vite-pwa flips true only on
-- the browser's own 'appinstalled' event — so a row here means the OS actually
-- registered an install, not just that someone clicked the button and dismissed
-- the prompt. There is no running counter to maintain: the count IS
-- `select count(*) from user_pwa_installs`, same as every other ledger in this
-- schema (user_device_logins, notice).

create table if not exists public.user_pwa_installs (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users on delete cascade,
  installed_at timestamptz not null default now(),
  platform     text,
  user_agent   text
);

comment on table public.user_pwa_installs is
  'Append-only ledger of confirmed PWA installs. Written by service role, read by the owner.';

create index if not exists user_pwa_installs_user_idx
  on public.user_pwa_installs (user_id, installed_at desc);

alter table public.user_pwa_installs enable row level security;

drop policy if exists "Users read their own PWA installs" on public.user_pwa_installs;
create policy "Users read their own PWA installs"
  on public.user_pwa_installs for select
  using ((select auth.uid()) = user_id);

grant select on table public.user_pwa_installs to authenticated;
grant select, insert on table public.user_pwa_installs to service_role;
