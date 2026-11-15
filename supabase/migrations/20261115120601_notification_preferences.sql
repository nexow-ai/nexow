-- Delivery preferences are account-scoped; disabling push does not erase inbox rows.
create table public.user_notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  preferences jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint notification_preferences_object check (
    jsonb_typeof(preferences) = 'object'
    and preferences - array['likes','comments','follows','messages','builds','mentions','invitations','alerts','system']::text[] = '{}'::jsonb
    and not jsonb_path_exists(preferences, '$.* ? (@.type() != "boolean")')
  )
);
alter table public.user_notification_preferences enable row level security;
revoke all on public.user_notification_preferences from anon, authenticated;
grant select, insert, update on public.user_notification_preferences to authenticated;
grant all on public.user_notification_preferences to service_role;
create policy notification_preferences_select on public.user_notification_preferences
  for select to authenticated using ((select auth.uid()) = user_id);
create policy notification_preferences_insert on public.user_notification_preferences
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy notification_preferences_update on public.user_notification_preferences
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
-- Keep direct table access subject to the same MFA requirement as other private data.
create policy "Second factor required" on public.user_notification_preferences
  as restrictive for all to authenticated
  using ((select public.session_meets_mfa()))
  with check ((select public.session_meets_mfa()));
