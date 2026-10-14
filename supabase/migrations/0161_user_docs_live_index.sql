-- A partial index for the cold boot's LIVE-ONLY scan.
--
-- The client's full pull (app/sync/replicator.ts, pullAllRows) reads an account's live rows
-- only — `deleted = false`, keyset-paginated on updated_at — because on a long-lived account
-- most of user_docs is TOMBSTONES (one row per deleted doc, kept so offline devices learn of
-- the delete): on the account that prompted this, 62,826 of 75,469 rows, nearly all pruned
-- ctx.store samples. Over the existing (user_id, updated_at) index that scan has to step past
-- every tombstone to find the next live row; this index holds live rows only, so it doesn't.
--
-- Purely an optimisation: the query is identical and correct without it, and the delta
-- pulls (which need tombstones) keep using user_docs_user_updated_idx.
--
-- Plain `create index` (not CONCURRENTLY, which cannot run inside a migration transaction):
-- it takes a brief write lock on user_docs while it builds, so apply it in a quiet moment.
create index if not exists user_docs_user_live_updated_idx
  on public.user_docs (user_id, updated_at)
  where not deleted;
