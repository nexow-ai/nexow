-- Marketplace catalogue v2:
--   1. browse_widget_posts gains a connector filter (p_connector) and the text
--      query now also matches the creator's username / display name. The
--      parameter list changes, so the old signature is dropped first (adding a
--      default arg would otherwise create an overload, not replace).
--   2. search_widget_posts (search-before-create) matches creators too.
--   3. browse_widget_connectors lists the distinct connector ids used by
--      published widgets, with counts — feeds the catalogue's connector filter.

drop function if exists public.browse_widget_posts(text, text, text, int, int);

create function public.browse_widget_posts(
  p_query text default null,
  p_category text default null,
  p_connector text default null,
  p_sort text default 'installs',
  p_limit int default 24,
  p_offset int default 0
)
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
    pr.avatar_url,
    p.artifact
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where p.kind = 'widget'
    and p.artifact is not null
    and (
      p_category is null or trim(p_category) = ''
      or p.artifact->>'category' = trim(p_category)
    )
    and (
      p_connector is null or trim(p_connector) = ''
      or coalesce(p.artifact->'connectors', '[]'::jsonb) ? trim(p_connector)
    )
    and (
      p_query is null or length(trim(p_query)) < 2
      or p.artifact->>'title' ilike '%' || trim(p_query) || '%'
      or p.artifact->>'description' ilike '%' || trim(p_query) || '%'
      or exists (
        select 1 from jsonb_array_elements_text(coalesce(p.artifact->'tags', '[]'::jsonb)) t
        where t ilike '%' || trim(p_query) || '%'
      )
      or p.body ilike '%' || trim(p_query) || '%'
      or pr.username ilike '%' || trim(p_query) || '%'
      or pr.display_name ilike '%' || trim(p_query) || '%'
    )
  order by
    case when p_sort = 'recent' then extract(epoch from p.created_at) else coalesce(p.install_count, 0)::double precision end desc,
    p.created_at desc
  limit least(greatest(coalesce(p_limit, 24), 1), 48)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

grant execute on function public.browse_widget_posts(text, text, text, text, int, int) to anon, authenticated;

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
    pr.avatar_url,
    p.artifact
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
      or pr.username ilike '%' || trim(p_query) || '%'
      or pr.display_name ilike '%' || trim(p_query) || '%'
    )
  order by coalesce(p.install_count, 0) desc, p.created_at desc
  limit least(greatest(coalesce(p_limit, 12), 1), 24)
$$;

create or replace function public.browse_widget_connectors()
returns table (connector text, n bigint)
language sql
stable
security invoker
as $$
  select c, count(*)
  from public.profile_posts p,
       jsonb_array_elements_text(coalesce(p.artifact->'connectors', '[]'::jsonb)) c
  where p.kind = 'widget' and p.artifact is not null
  group by c
  order by count(*) desc, c
$$;

grant execute on function public.browse_widget_connectors() to anon, authenticated;
