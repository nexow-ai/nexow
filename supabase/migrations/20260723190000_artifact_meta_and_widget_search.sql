-- Widget discovery metadata + marketplace search.
--
--  1. sanitize_widget_artifact learns three public metadata fields —
--     description, category, tags — written by the client at publication
--     (AI-completed, human-reviewed) and hard-capped here so no oversized or
--     non-string payload reaches public rows. Same signature, so every feed /
--     search / import RPC picks it up unchanged.
--  2. search_widget_posts: the "search before you create" RPC — matches
--     widget posts on artifact title/description/tags (and the post body),
--     most-installed first. Public read, same visibility as the discover feed.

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
      ),
      'connectors', case
        when jsonb_typeof(p_artifact->'connectors') = 'array' then
          coalesce(
            (
              select jsonb_agg(s.c)
              from (
                select av as c
                from jsonb_array_elements(p_artifact->'connectors') av
                where jsonb_typeof(av) = 'string'
                limit 20
              ) s
            ),
            '[]'::jsonb
          )
        else null
      end,
      'description', left(coalesce(p_artifact->>'description', ''), 280),
      'category', left(coalesce(p_artifact->>'category', ''), 24),
      'tags', case
        when jsonb_typeof(p_artifact->'tags') = 'array' then
          coalesce(
            (
              select jsonb_agg(left(s.t #>> '{}', 24))
              from (
                select av as t
                from jsonb_array_elements(p_artifact->'tags') av
                where jsonb_typeof(av) = 'string'
                limit 8
              ) s
            ),
            '[]'::jsonb
          )
        else '[]'::jsonb
      end
    )
  end;
$$;

-- "Search before you create": widget posts matching a text query on artifact
-- title / description / tags / post body. Reads ride the same public policies
-- as the discover feed (security invoker); artifacts are already sanitized at
-- write time.
create or replace function public.search_widget_posts(p_query text, p_limit int default 12)
returns table (
  post_id uuid,
  title text,
  description text,
  category text,
  tags jsonb,
  connectors jsonb,
  install_count int,
  created_at timestamptz,
  author_username text,
  author_display_name text,
  author_avatar_url text,
  artifact jsonb
)
language sql
stable
security invoker
as $$
  select
    p.id,
    p.artifact->>'title',
    p.artifact->>'description',
    p.artifact->>'category',
    coalesce(p.artifact->'tags', '[]'::jsonb),
    coalesce(p.artifact->'connectors', '[]'::jsonb),
    coalesce(p.install_count, 0),
    p.created_at,
    pr.username,
    pr.display_name,
    pr.avatar_url
    , p.artifact
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where p.kind = 'widget'
    and p.artifact is not null
    and length(trim(coalesce(p_query, ''))) >= 2
    and (
      p.artifact->>'title' ilike '%' || trim(p_query) || '%'
      or p.artifact->>'description' ilike '%' || trim(p_query) || '%'
      or exists (
        select 1 from jsonb_array_elements_text(coalesce(p.artifact->'tags', '[]'::jsonb)) t
        where t ilike '%' || trim(p_query) || '%'
      )
      or p.body ilike '%' || trim(p_query) || '%'
    )
  order by coalesce(p.install_count, 0) desc, p.created_at desc
  limit least(greatest(coalesce(p_limit, 12), 1), 24)
$$;

grant execute on function public.search_widget_posts(text, int) to anon, authenticated;
