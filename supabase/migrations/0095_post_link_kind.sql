-- 0095 · Link posts: a post whose artifact is a link-preview snapshot
-- (WhatsApp-style card — title/description/thumbnail of a shared URL).
--
-- The snapshot is resolved server-side at compose time by /api/boards/resolve-link
-- (SSRF-gated, see server/utils/linkPreview.ts) and stored on the row like every
-- other artifact kind; the feed read functions already pass non-widget artifacts
-- through untouched (0078's `else p.artifact` branch), so no reader changes.

alter table public.profile_posts drop constraint if exists profile_posts_kind_check;
alter table public.profile_posts
  add constraint profile_posts_kind_check check (kind in ('text', 'widget', 'screen', 'workspace', 'link'));
