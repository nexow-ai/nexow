-- Fix the signed-out Discover feed (found by the headless verify pass).
--
-- 0068's contacts scope made community_feed reference profile_contacts, and
-- the function is SECURITY INVOKER: every caller needs SELECT on the table
-- even when the contacts branch short-circuits for other modes. anon never
-- got one (0025 predates any anon read path through the table), so the
-- signed-out feed 42501s and the public /community page renders the empty
-- state to the world. RLS still yields zero rows for anon — auth.uid() is
-- null and matches no participant pair — exactly the 0048 profile_blocks
-- precedent.
grant select on table public.profile_contacts to anon;

-- Housekeeping surfaced by the same probe: the original 3-parameter
-- community_feed from 0013 was never dropped when 0014+ widened the
-- signature, so PostgREST sees two overloads and rejects any call that
-- doesn't pin all six named arguments (PGRST203). The app always sends all
-- six, but no caller should have to know that.
drop function if exists public.community_feed(text, timestamptz, integer);
