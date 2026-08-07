-- ---------------------------------------------------------------------------------
-- Publishing a bot, an agent or a theme has been failing outright. This fixes it.
--
-- 0103 made EVERY marketplace asset get a backing profile_posts row, so that likes,
-- comments, reactions, realtime and RLS would have exactly one implementation instead
-- of a second set of tables per asset kind. That post is inserted with `kind = p_kind`.
--
-- But profile_posts.kind is constrained, and its most recent definition (0095) still
-- lists only the kinds that existed when posts were about the feed:
--
--     check (kind in ('text', 'widget', 'screen', 'workspace', 'link'))
--
-- 'bot', 'agent' and 'theme' are absent — so publish_marketplace_asset raises
-- profile_posts_kind_check for those three kinds and the whole publish rolls back.
-- Nothing caught it because every publish fixture, in the tests and in the migration
-- exercises, published a widget.
--
-- The kinds are added rather than the post being skipped for them: an asset without a
-- post is exactly the split 0103 set out to remove, and it is what left priced listings
-- with no social layer. Whether an asset is ADVERTISED is already a separate decision,
-- carried by profile_posts.feed_listed, which 0104 leaves false for these three.
-- ---------------------------------------------------------------------------------

alter table public.profile_posts drop constraint if exists profile_posts_kind_check;
alter table public.profile_posts
  add constraint profile_posts_kind_check
  check (kind in ('text', 'widget', 'screen', 'workspace', 'link', 'bot', 'agent', 'theme'));
