-- Saved links: a fifth board item kind for posts that live on OTHER platforms
-- (TikTok, Instagram, YouTube, …). The Web Share Target route (/share) writes
-- these, so a phone share sheet can land a video on a board in two taps.
--
-- Payload = the original URL plus a resolved preview SNAPSHOT in `meta` (title,
-- thumbnail, author, provider). Snapshot on purpose: unlike pinned posts
-- (kind='post', hydrated live from our own tables) a third-party page cannot be
-- re-read on every render, and the source may vanish. The tile always links
-- back to the original, so the snapshot is a label, never a copy of the work.
--
-- NOTE on the payload CHECK: the 0070 constraint is a CASE with no ELSE, so an
-- unmatched kind evaluates to NULL — and a CHECK that evaluates to NULL PASSES.
-- Widening the kind list alone would leave 'link' rows completely unvalidated.
-- Both constraints are rewritten here, and the CASE now ends in `else false` so
-- the next kind added cannot silently slip through unchecked.

alter table public.profile_board_items
  add column if not exists meta jsonb;

alter table public.profile_board_items
  drop constraint if exists profile_board_items_kind;
alter table public.profile_board_items
  add constraint profile_board_items_kind
  check (kind in ('image', 'video', 'widget', 'post', 'link'));

alter table public.profile_board_items
  drop constraint if exists profile_board_items_payload;
alter table public.profile_board_items
  add constraint profile_board_items_payload check (
    case kind
      when 'image' then url is not null and post_id is null and artifact is null
      when 'video' then url is not null and post_id is null and artifact is null
      when 'widget' then artifact is not null and post_id is null
      when 'post' then post_id is not null and artifact is null and url is null
      when 'link' then url is not null and post_id is null and artifact is null
      else false
    end
  );

-- Previews are labels, not archives: cap them well under the artifact budget.
alter table public.profile_board_items
  drop constraint if exists profile_board_items_meta_len;
alter table public.profile_board_items
  add constraint profile_board_items_meta_len
  check (meta is null or char_length(meta::text) <= 8000);
