-- Shared themes: user-created appearance themes (full experience: colors, fonts, radius, density, etc.)
-- that can be published to the community marketplace and installed by other users.
-- Themes are stored with full AppearancePrefs so they deliver complete curated experiences.

-- Public shared theme registry (community marketplace).
create table if not exists public.shared_themes (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  description text,
  prefs jsonb not null, -- full AppearancePrefs (colors, fonts, radius, density, logo, etc.)
  install_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint shared_themes_name_not_empty check (length(trim(name)) > 0),
  constraint shared_themes_prefs_valid check (prefs is not null)
);

create index if not exists shared_themes_profile_id_idx on public.shared_themes(profile_id);
create index if not exists shared_themes_created_at_idx on public.shared_themes(created_at desc);

-- Per-user theme installations (tracks which shared themes a user has in their library).
create table if not exists public.user_theme_installs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  theme_id uuid not null references public.shared_themes(id) on delete cascade,
  installed_at timestamptz not null default now(),

  constraint user_theme_installs_unique unique(user_id, theme_id)
);

create index if not exists user_theme_installs_user_id_idx on public.user_theme_installs(user_id);

-- Shared theme browsing: returns themes with author info and install status for current user.
create function public.shared_themes_feed(
  p_before timestamptz default null,
  p_limit integer default 20
)
returns table (
  id uuid,
  profile_id uuid,
  name text,
  description text,
  prefs jsonb,
  install_count integer,
  created_at timestamptz,
  author_username text,
  author_display_name text,
  author_avatar_url text,
  is_installed boolean
)
language sql
stable
as $$
  select
    t.id,
    t.profile_id,
    t.name,
    t.description,
    t.prefs,
    t.install_count,
    t.created_at,
    p.username,
    p.display_name,
    p.avatar_url,
    exists (
      select 1 from public.user_theme_installs i
      where i.theme_id = t.id and i.user_id = (select auth.uid())
    ) as is_installed
  from public.shared_themes t
  join public.profiles p on p.id = t.profile_id
  where (p_before is null or t.created_at < p_before)
  order by t.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.shared_themes_feed(timestamptz, integer) to anon, authenticated;

-- Install a shared theme: increment install counter and create user install record.
-- Returns the theme prefs and author info for immediate preview.
create function public.install_shared_theme(p_theme_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_user_id uuid;
begin
  v_user_id := (select auth.uid());
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  -- Increment install counter
  update public.shared_themes
    set install_count = install_count + 1
    where id = p_theme_id
    returning jsonb_build_object('prefs', prefs, 'success', true) into v_result;

  if v_result is null then
    raise exception 'Theme not found';
  end if;

  -- Record this user's installation
  insert into public.user_theme_installs (user_id, theme_id)
    values (v_user_id, p_theme_id)
    on conflict (user_id, theme_id) do nothing;

  return v_result;
end;
$$;

grant execute on function public.install_shared_theme(uuid) to authenticated;

-- Uninstall a theme (delete from user's library).
create function public.uninstall_shared_theme(p_theme_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.user_theme_installs
    where user_id = (select auth.uid()) and theme_id = p_theme_id;
  return true;
end;
$$;

grant execute on function public.uninstall_shared_theme(uuid) to authenticated;

-- Get current user's installed themes (for the library).
create function public.get_user_installed_themes()
returns table (
  id uuid,
  profile_id uuid,
  name text,
  description text,
  prefs jsonb,
  install_count integer,
  created_at timestamptz,
  author_username text,
  author_display_name text,
  author_avatar_url text
)
language sql
stable
as $$
  select
    t.id,
    t.profile_id,
    t.name,
    t.description,
    t.prefs,
    t.install_count,
    t.created_at,
    p.username,
    p.display_name,
    p.avatar_url
  from public.shared_themes t
  join public.profiles p on p.id = t.profile_id
  join public.user_theme_installs i on i.theme_id = t.id
  where i.user_id = (select auth.uid())
  order by i.installed_at desc;
$$;

grant execute on function public.get_user_installed_themes() to authenticated;

-- Enable realtime for shared_themes and user_theme_installs.
alter publication supabase_realtime add table public.shared_themes;
alter publication supabase_realtime add table public.user_theme_installs;
