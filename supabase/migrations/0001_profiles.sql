-- Public user profiles (name, description, avatar, banner).
--
-- One row per auth user, seeded automatically on sign-up. Profiles are readable
-- by everyone (they back the Community surface) but only the owner may write.
-- Apply in the Supabase SQL editor or via `supabase db push`.

create table if not exists public.profiles (
  id           uuid primary key references auth.users on delete cascade,
  display_name text,
  description  text,
  avatar_url   text,
  banner_url   text,
  username     text unique,
  updated_at   timestamptz not null default now(),

  constraint display_name_len check (display_name is null or char_length(display_name) <= 80),
  constraint description_len  check (description  is null or char_length(description)  <= 500),
  constraint username_len     check (username     is null or char_length(username) between 3 and 32)
);

alter table public.profiles enable row level security;

-- Profiles are public (community). Writes are owner-only.
drop policy if exists "Profiles are viewable by everyone" on public.profiles;
create policy "Profiles are viewable by everyone"
  on public.profiles for select
  using (true);

drop policy if exists "Users can insert their own profile" on public.profiles;
create policy "Users can insert their own profile"
  on public.profiles for insert
  with check ((select auth.uid()) = id);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

grant select, insert, update on table public.profiles to authenticated;

-- Seed a profile row when a new auth user is created, carrying over any name /
-- avatar that an OAuth provider (Google) supplied in the user metadata.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(
      new.raw_user_meta_data ->> 'full_name',
      new.raw_user_meta_data ->> 'name'
    ),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();
