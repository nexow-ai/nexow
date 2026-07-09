-- Marketplace hardening: shared widgets now expose only their active version's
-- code — prompts and version history never leave the author. The feed already
-- shipped a sanitized artifact for preview; this makes that the TRUE boundary by
-- routing the "Add to library / canvas" import through the same sanitizer instead
-- of handing out the raw artifact. Also adds an install counter (a lightweight
-- trust signal on marketplace cards).

-- Downloads/installs counter. A plain running total: duplicate imports by the same
-- device are counted (there is no auth requirement to import), so treat it as a
-- popularity signal, not a unique-user metric.
alter table public.profile_posts
  add column if not exists install_count integer not null default 0;

-- Shared sanitizer: reduce a stored widget artifact to the active version's code
-- only. Prompts are blanked and non-active versions are dropped, so nothing but
-- the runnable published code is ever exposed to feed consumers or importers.
create or replace function public.sanitize_widget_artifact(p_artifact jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_artifact is null then null
    else jsonb_build_object(
      'kind', 'widget',
      'title', p_artifact->>'title',
      'activeVersionId', p_artifact->>'activeVersionId',
      'versionCount', jsonb_array_length(coalesce(p_artifact->'versions', '[]'::jsonb)),
      'versions', coalesce(
        (
          select jsonb_build_array(
            jsonb_build_object(
              'id', av->>'id',
              'code', av->>'code',
              'createdAt', (av->>'createdAt')::bigint,
              'prompt', ''
            )
          )
          from jsonb_array_elements(p_artifact->'versions') av
          where av->>'id' = p_artifact->>'activeVersionId'
          limit 1
        ),
        '[]'::jsonb
      )
    )
  end;
$$;

-- Rebuild community_feed on the shared sanitizer + surface install_count.
drop function if exists public.community_feed(text, timestamptz, integer, text, text);

create function public.community_feed(
  p_mode       text default 'discover',
  p_before     timestamptz default null,
  p_limit      integer default 20,
  p_kind       text default null,
  p_media_type text default null
)
returns table (
  id                  uuid,
  profile_id          uuid,
  body                text,
  kind                text,
  artifact            jsonb,
  created_at          timestamptz,
  updated_at          timestamptz,
  like_count          integer,
  comment_count       integer,
  install_count       integer,
  author_username     text,
  author_display_name text,
  author_avatar_url   text,
  author_country_code text,
  author_accent_color text,
  liked_by_viewer     boolean,
  following_author    boolean,
  media               jsonb
)
language sql
stable
as $$
  select
    p.id,
    p.profile_id,
    p.body,
    p.kind,
    case
      when p.kind = 'widget' then public.sanitize_widget_artifact(p.artifact)
      else p.artifact
    end as artifact,
    p.created_at,
    p.updated_at,
    p.like_count,
    p.comment_count,
    p.install_count,
    pr.username,
    pr.display_name,
    pr.avatar_url,
    case when pr.show_country_on_posts then pr.country_code else null end,
    case when pr.show_accent_on_posts then pr.accent_color else null end,
    exists (
      select 1 from public.profile_post_likes l
      where l.post_id = p.id and l.profile_id = (select auth.uid())
    ) as liked_by_viewer,
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = (select auth.uid()) and f.following_id = p.profile_id
    ) as following_author,
    coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.position)
        from public.profile_post_media m
        where m.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where (p_before is null or p.created_at < p_before)
    and (p_kind is null or p.kind = p_kind)
    and (
      p_media_type is null
      or exists (
        select 1 from public.profile_post_media m
        where m.post_id = p.id and m.media_type = p_media_type
      )
    )
    and (
      p_mode is distinct from 'following'
      or exists (
        select 1 from public.profile_follows f2
        where f2.follower_id = (select auth.uid()) and f2.following_id = p.profile_id
      )
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.community_feed(text, timestamptz, integer, text, text) to anon, authenticated;

-- "Add to library / canvas": bump the install counter and hand back the SANITIZED
-- artifact (active code only — no prompts, no history). security definer so an
-- anonymous importer can increment the counter without write access to the post.
drop function if exists public.community_widget_import(uuid);

create function public.community_widget_import(p_post_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_artifact jsonb;
begin
  update public.profile_posts
    set install_count = install_count + 1
    where id = p_post_id and kind = 'widget' and artifact is not null
    returning public.sanitize_widget_artifact(artifact) into v_artifact;
  return v_artifact;
end;
$$;

grant execute on function public.community_widget_import(uuid) to anon, authenticated;
