-- A widget post fits the widget it shares.
--
-- profile_posts_artifact_len (0014) caps a post's artifact at 200,000 characters. It
-- was set when a widget was one file. A shared widget now carries its active version's
-- `code` and every module in `files` (the entry file appears in both) plus a thumbnail,
-- so a real multi-file widget (18 files, ~280,000 characters) fails the check and the
-- share dialog only says "Could not publish your post".
--
-- The widget a comment carries already allows 1,500,000 bytes (0175) for the same shape:
-- one version's code and files plus a downscaled thumbnail. Posts, and the board items
-- that pin a widget (0070), get the same cap, measured the same way (octet_length).
--
-- Constraints only; the check still runs after tg_sanitize_post_artifact, so it measures
-- the sanitized artifact. Screen and workspace listings keep their own 195,000-character
-- preview guard (0213): it only gets more headroom. Additive; deploy before the app.

alter table public.profile_posts
  drop constraint if exists profile_posts_artifact_len;
alter table public.profile_posts
  add constraint profile_posts_artifact_len
  check (artifact is null or octet_length(artifact::text) <= 1500000);

alter table public.profile_board_items
  drop constraint if exists profile_board_items_artifact_len;
alter table public.profile_board_items
  add constraint profile_board_items_artifact_len
  check (artifact is null or octet_length(artifact::text) <= 1500000);
