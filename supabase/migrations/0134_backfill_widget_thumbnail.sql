-- Repairing the widget posts that predate thumbnails.
--
-- A widget post whose artifact carries no `thumbnail` forces every reader's feed
-- to mount a LIVE sandbox just to have something to draw in the tile. That is
-- what made the Discover mosaic boot ten iframes at once and take the whole page
-- to "Page Unresponsive". Captures at share/publish time fixed it going forward
-- (0119); the posts already out there stayed broken, and there is no server-side
-- way to render a widget and photograph it — only a browser can do that.
--
-- So the repair happens where the picture can actually be taken: in the AUTHOR'S
-- own browser, the next time they scroll past their own post with the preview
-- running. This is the write side of that.
--
-- WHY IT IS THE AUTHOR AND NOBODY ELSE. A thumbnail is content shown under
-- someone's name. If any reader could push one, the tile of any post would be an
-- open image slot for whoever scrolled past it first — a defacement channel, not
-- a repair. Ownership is checked here rather than trusted from the client, the
-- write is one-shot (an existing thumbnail is never overwritten, so this can
-- never REPLACE the author's own choice either), and the payload is bounded to
-- the same 200 KB the sanitizer allows.

create or replace function public.community_backfill_widget_thumbnail(
  p_post_id uuid,
  p_thumbnail text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated int;
begin
  if p_thumbnail is null or p_thumbnail = '' then
    return false;
  end if;
  -- A rasterized JPEG data URL and nothing else: this string is echoed into an
  -- <img src> on every reader's feed, so a `javascript:`/`data:text/html` payload
  -- smuggled in here would execute in their page, under the author's byline.
  if p_thumbnail !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then
    return false;
  end if;
  if length(p_thumbnail) > 200000 then
    return false;
  end if;

  update public.profile_posts p
  set artifact = jsonb_set(p.artifact, '{thumbnail}', to_jsonb(p_thumbnail), true)
  where p.id = p_post_id
    -- The author, established server-side from the JWT. A client claiming to be
    -- them is not evidence.
    and p.profile_id = auth.uid()
    and p.artifact is not null
    and p.artifact->>'kind' = 'widget'
    -- One shot: never overwrite a picture the author already has (theirs is the
    -- one they chose; ours is a best-effort repair of its absence).
    and coalesce(p.artifact->>'thumbnail', '') = '';

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.community_backfill_widget_thumbnail(uuid, text) from public;
grant execute on function public.community_backfill_widget_thumbnail(uuid, text) to authenticated;
