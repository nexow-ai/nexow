-- Video posters: a still for every video a post carries.
--
-- A feed video had nothing to show until the player had fetched enough of the file
-- to decode a frame: a black tile on the web (the `#t=0.1` first-frame trick still
-- waits on the network) and a spinner on black in the phone's full-screen feed. A
-- poster is a small JPEG of the video's first frame, painted the moment the slide
-- appears and replaced by the video once it plays.
--
--   * profile_post_media.poster_url — the still's public URL in the same
--     `profile-posts` bucket, under the owner's folder next to the video
--     (`<uid>/<post>/<n>-<ts>-poster.jpg`), so the existing owner-folder storage
--     policies already cover the upload and the row cascade/cleanup paths are
--     unchanged. Null for images, and for a video whose still is not made yet.
--   * Written by the uploader at publish time (web composer, profile composer,
--     mobile composer), and repaired for older videos either by the author's own
--     client (owner-only UPDATE policy from 0012) or in bulk with
--     `bun run media:posters` (scripts/backfill-video-posters.ts, service role).
--
-- Readers need nothing new: every feed/profile RPC serialises media rows with
-- to_jsonb(m), so the column rides along. Additive and nullable — clients that
-- predate it ignore it, and clients built against it treat it as optional, so this
-- is not deploy-order sensitive.

alter table public.profile_post_media
  add column if not exists poster_url text;

alter table public.profile_post_media
  drop constraint if exists profile_post_media_poster_url_check;

alter table public.profile_post_media
  add constraint profile_post_media_poster_url_check check (
    poster_url is null
    or (
      media_type = 'video'
      and char_length(poster_url) <= 2048
      and poster_url ~ '^https://'
    )
  );

comment on column public.profile_post_media.poster_url is
  'Public URL of a still (first frame, JPEG) shown before a video plays. Videos only; null until generated.';

-- The bulk repair (scripts/backfill-video-posters.ts) runs as the service role, which
-- this project grants table by table (0017 gave it SELECT here, nothing else).
grant update (poster_url) on table public.profile_post_media to service_role;
