-- The public Community feed is browsable signed-out, but community_feed and
-- search_posts are security invoker and their block-exclusion clause reads
-- profile_blocks — a table anon had no SELECT grant on, so every anonymous
-- call failed with "permission denied for table profile_blocks".
-- Granting SELECT to anon exposes nothing: RLS only shows a viewer their own
-- blocks (auth.uid() = blocker_id), which is no rows for anon.

grant select on table public.profile_blocks to anon;
