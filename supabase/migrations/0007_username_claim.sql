-- Username claim at sign-up (the community identity handle).
--
-- The `profiles.username` column already existed (unique, 3–32) but nothing wrote
-- to it. This migration makes the sign-up flow able to claim one:
--   1. A stricter format check (lowercase a–z, 0–9, underscore; 3–24 chars).
--   2. A case-insensitive unique index so `Alice` and `alice` can't both exist.
--   3. `handle_new_user` now seeds `username` (and defaults display_name to it)
--      from the sign-up metadata, so the handle is reserved the moment the auth
--      user is created — even before the email is confirmed.
--   4. `username_available()` — a service-role-only availability check, mirroring
--      `email_lookup()`, called from server/api/auth/username.post.ts for the live
--      "@handle is taken / available" hint in the sign-up form.
--
-- Apply after 0001–0006 (in the Supabase SQL editor or via `supabase db push`).

-- 1. Format: lowercase letters, digits, underscore; 3–24 chars. (The looser
--    `username_len` 3–32 check from 0001 stays; this is the stricter superset-guard.)
alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles
  add constraint profiles_username_format
  check (username is null or username ~ '^[a-z0-9_]{3,24}$');

-- 2. Case-insensitive uniqueness. We always store lowercased, but this guards
--    against a direct API write sneaking in a mixed-case duplicate.
create unique index if not exists profiles_username_lower_idx
  on public.profiles (lower(username));

-- 3. Seed username (and a sensible default display_name) from the sign-up metadata.
--    An OAuth name still wins for display_name; otherwise we fall back to the handle.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_username text := nullif(lower(trim(new.raw_user_meta_data ->> 'username')), '');
begin
  insert into public.profiles (id, display_name, avatar_url, username)
  values (
    new.id,
    coalesce(
      new.raw_user_meta_data ->> 'full_name',
      new.raw_user_meta_data ->> 'name',
      v_username
    ),
    new.raw_user_meta_data ->> 'avatar_url',
    v_username
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- (Trigger on_auth_user_created already points at handle_new_user from 0001.)

-- 4. Availability check. SECURITY DEFINER so it can read profiles regardless of
--    the caller; returns only a boolean (never any row). Service-role only —
--    the browser reaches it through server/api/auth/username.post.ts, which is
--    rate-limited by the shared 'auth' guard.
create or replace function public.username_available(p_username text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select not exists (
    select 1
    from public.profiles
    where lower(username) = lower(trim(p_username))
  );
$$;

revoke all on function public.username_available(text) from public;
revoke all on function public.username_available(text) from anon;
revoke all on function public.username_available(text) from authenticated;
grant execute on function public.username_available(text) to service_role;
