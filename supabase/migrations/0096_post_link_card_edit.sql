-- 0096 · Let a post's LINK CARD follow its edited body — without reopening 0065.
--
-- 0065 froze post artifacts (immutable after insert) and narrowed the UPDATE grant
-- to (body, pinned_at, updated_at). Both were about PUBLISHED CODE: a widget post
-- with installs/likes must not have its artifact rewritten under it, and
-- install_count must not be self-declared.
--
-- A LINK post's artifact is a different thing: a preview snapshot of a URL in the
-- body. The body is editable for an hour (0056's owner policy, still enforced) —
-- so the card must be allowed to follow it (new first URL → new snapshot, URL
-- removed → back to a plain text post), or an edited post shows a card for a link
-- it no longer contains.
--
-- What this migration deliberately does NOT allow:
--   * widget / screen / workspace artifacts stay immutable (and their kind is now
--     EXPLICITLY frozen too, closing the two-step bypass: flip kind to 'text'
--     first, swap the artifact second);
--   * a text/link post can never gain a non-link artifact;
--   * install_count stays out of the grant (0065's actual point).
--
-- Also granted: `visibility` — the per-post audience menu (0078) updates this
-- column from the client, which 0065's column narrowing had silently broken.

create or replace function public.tg_freeze_post_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Kind is immutable except between the two card-less/link shapes.
  if old.kind is distinct from new.kind
     and (old.kind not in ('text', 'link') or new.kind not in ('text', 'link')) then
    raise exception 'a post''s kind cannot be changed';
  end if;
  if old.artifact is distinct from new.artifact then
    -- Only the text↔link pair may swap its artifact, and only for a link
    -- snapshot (or dropping the card entirely).
    if not (old.kind in ('text', 'link') and new.kind in ('text', 'link')
            and (new.artifact is null or new.artifact ->> 'kind' = 'link')) then
      raise exception 'a published artifact cannot be changed';
    end if;
  end if;
  return new;
end $$;

grant update (kind, artifact, visibility) on table public.profile_posts to authenticated;
