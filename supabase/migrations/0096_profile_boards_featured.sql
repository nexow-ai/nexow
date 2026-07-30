-- Featured public board: one optional "hero" moodboard per profile. Public
-- profile pages default the Boards tab (and optionally the tab itself) to it.
-- Private boards cannot stay featured — visibility demotion clears the flag.

alter table public.profile_boards
  add column if not exists is_featured boolean not null default false;

comment on column public.profile_boards.is_featured is
  'At most one true per profile; public snapshot defaults the Boards tab to this board.';

-- Enforce "one featured per profile" at the index level (partial unique).
create unique index if not exists profile_boards_one_featured_per_profile_idx
  on public.profile_boards (profile_id)
  where is_featured;

-- When a board goes private, drop featured so the public page never points at
-- an invisible board. Featuring a board while private is rejected by the
-- application; this is the safety net for direct updates.
create or replace function public.tg_profile_boards_featured_visibility()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.visibility = 'private' then
    new.is_featured := false;
  end if;
  return new;
end $$;

drop trigger if exists profile_boards_featured_visibility on public.profile_boards;
create trigger profile_boards_featured_visibility
  before insert or update of visibility, is_featured on public.profile_boards
  for each row execute function public.tg_profile_boards_featured_visibility();
