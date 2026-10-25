-- A widget attached to a comment: answer a post with a widget.
--
-- A widget could leave an account in a post (profile_posts.artifact) or a DM
-- (0156), not in a comment. This gives a comment the same attachment a widget
-- post carries, in the same shape, behind the same boundaries:
--
--   * `artifact` is a WIDGET artifact and nothing else — the shape a widget
--     post stores (app/utils/community/widgetArtifact.ts), so every reader that
--     already draws or imports a widget post's artifact reads this one too.
--   * It is sanitized AT REST, on write, by `sanitize_widget_artifact` (the
--     0065 boundary): prompts and usage never reach the table, so the thread's
--     select-star and its Realtime channel are safe by construction.
--   * It is immutable after insert, like a post's (0065 freeze): editing a
--     comment edits its words; the widget it answered with is a record.
--   * A comment may be a widget alone: the body may be empty when a widget is
--     attached, and still has to say something when none is.
--
-- Reads follow the comment's existing RLS ("Comments follow the post's
-- visibility", 0078), so a comment's widget is exactly as visible as the
-- comment. Writes go through the existing insert policy (own row, a post you
-- can see) and its triggers (rate guard, notifications, mentions) unchanged —
-- no new RPC, no new grant.

alter table public.profile_post_comments
  add column if not exists artifact jsonb;

comment on column public.profile_post_comments.artifact is
  'A widget attached to the comment: the sanitized widget artifact a widget post carries (kind = widget). Immutable after insert.';

-- Words or a widget: an empty body is allowed only when a widget rides along.
alter table public.profile_post_comments
  drop constraint if exists profile_post_comments_body_len;
alter table public.profile_post_comments
  add constraint profile_post_comments_body_len check (
    char_length(body) <= 1000
    and (char_length(body) >= 1 or artifact is not null)
  );

-- Widgets only, and bounded. Checks run after the BEFORE trigger below, so the
-- size is measured on the sanitized artifact: one version's code and files plus
-- a downscaled thumbnail.
alter table public.profile_post_comments
  drop constraint if exists profile_post_comments_artifact_widget;
alter table public.profile_post_comments
  add constraint profile_post_comments_artifact_widget check (
    artifact is null
    or (
      jsonb_typeof(artifact) = 'object'
      and artifact ->> 'kind' = 'widget'
      and octet_length(artifact::text) <= 1500000
    )
  );

-- 1. Sanitize on WRITE (the 0065 boundary).
create or replace function public.tg_sanitize_comment_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.artifact is not null and new.artifact ->> 'kind' = 'widget' then
    new.artifact := public.sanitize_widget_artifact(new.artifact);
  end if;
  return new;
end $$;

drop trigger if exists sanitize_comment_artifact on public.profile_post_comments;
create trigger sanitize_comment_artifact
  before insert or update of artifact on public.profile_post_comments
  for each row execute function public.tg_sanitize_comment_artifact();

-- 2. Immutable after insert (the 0065 freeze). The like counter (0114) updates
--    other columns and is untouched by this.
create or replace function public.tg_freeze_comment_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.artifact is distinct from new.artifact then
    raise exception 'a comment''s widget cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists freeze_comment_artifact on public.profile_post_comments;
create trigger freeze_comment_artifact
  before update on public.profile_post_comments
  for each row execute function public.tg_freeze_comment_artifact();
