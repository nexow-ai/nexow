-- Marketplace catalogue: browse widget posts with optional text query,
-- category filter and sort — the generalisation of search_widget_posts
-- (which stays for the tight search-before-create path). An empty query
-- browses everything; sort is 'installs' (default) or 'recent'. Public read,
-- same visibility as the discover feed.

create or replace function public.browse_widget_posts(
  p_query text default null,
  p_category text default null,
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
      p_query is null or length(trim(p_query)) < 2
      or p.artifact->>'title' ilike '%' || trim(p_query) || '%'
      or p.artifact->>'description' ilike '%' || trim(p_query) || '%'
      or exists (
        select 1 from jsonb_array_elements_text(coalesce(p.artifact->'tags', '[]'::jsonb)) t
        where t ilike '%' || trim(p_query) || '%'
      )
      or p.body ilike '%' || trim(p_query) || '%'
    )
  order by
    case when p_sort = 'recent' then extract(epoch from p.created_at) else coalesce(p.install_count, 0)::double precision end desc,
    p.created_at desc
  limit least(greatest(coalesce(p_limit, 24), 1), 48)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

grant execute on function public.browse_widget_posts(text, text, text, int, int) to anon, authenticated;
