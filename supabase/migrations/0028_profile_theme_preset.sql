-- Public profile page theme preset (appearance preset id from appearancePresets.ts).

alter table public.profiles
  add column if not exists profile_theme_preset text;

alter table public.profiles
  drop constraint if exists profile_theme_preset_valid;

alter table public.profiles
  add constraint profile_theme_preset_valid
    check (
      profile_theme_preset is null
      or profile_theme_preset in ('nexow', 'terminal', 'solarized', 'rosewater')
    );
