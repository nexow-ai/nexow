-- Let the server read the tables its reputation check counts.
--
-- serverReputation (server/utils/reputation.ts) re-runs the client's reputation
-- queries (app/utils/reputationQueries.ts) with the service role, for the badge
-- credit rewards (/api/reputation/claim-rewards) and the DAO weight sync
-- (server/utils/dao/sync.ts). Six of those tables were granted to anon /
-- authenticated only, so every server read failed with 42501 "permission denied
-- for table …" (about 7,000 errors a day in the Postgres logs) and the stat
-- floored to 0: friends, friend tags, conversations, reactions, reports and
-- marketplace installs never counted towards a badge reward or a DAO weight.
-- The 0017 / 0164 lesson again: on this project a table the server touches needs
-- an explicit service_role grant.
--
-- select only: the reputation check counts rows and never writes. The service
-- role bypasses RLS, so the owner scoping lives in the queries (every one filters
-- on the user id explicitly). Safe to re-run.
--
-- Apply via `bun run db:push` (linked project) or paste in the Supabase SQL editor.

grant select on table
  public.profile_friends,
  public.profile_friend_tags,
  public.dm_conversations,
  public.profile_post_reactions,
  public.community_reports,
  public.marketplace_assets
to service_role;
