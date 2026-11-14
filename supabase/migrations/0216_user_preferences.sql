-- Per-account preferences that only their owner reads: for now the UI language.
--
-- Not a `profiles` column: profiles are publicly readable, and which language
-- someone reads the app in is nobody else's business.
--
-- `locale` null (or no row) means the account never chose a language. The app asks
-- those accounts once, at their next sign-in (app/components/account/LanguagePrompt.vue);
-- onboarding and Settings → General record the choice. The client also follows the
-- stored value on every device it signs in on.
--
-- The client degrades without this table (the prompt simply never resolves), so it can
-- be applied before or after the deploy.

create table if not exists public.user_preferences (
  user_id    uuid primary key references auth.users on delete cascade,
  locale     text check (locale is null or locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  updated_at timestamptz not null default now()
);

comment on table public.user_preferences is
  'Private per-account preferences (UI language). Read and written by the owner only.';
comment on column public.user_preferences.locale is
  'UI language code (en, es, fr, ...). Null = never chosen: the app asks at next sign-in.';

alter table public.user_preferences enable row level security;

drop policy if exists "Users read their own preferences" on public.user_preferences;
create policy "Users read their own preferences"
  on public.user_preferences for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their own preferences" on public.user_preferences;
create policy "Users insert their own preferences"
  on public.user_preferences for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update their own preferences" on public.user_preferences;
create policy "Users update their own preferences"
  on public.user_preferences for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update on table public.user_preferences to authenticated;
grant all on table public.user_preferences to service_role;
