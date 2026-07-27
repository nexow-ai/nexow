-- 0070 granted profile_boards / profile_board_items to anon + authenticated
-- only. Public profile SSR uses the service_role client (see 0017), so boards
-- lookups 42501 and the whole /api/public-profile/:username handler 500s —
-- which the page renders as "This profile doesn't exist."

grant select on table public.profile_boards, public.profile_board_items to service_role;
