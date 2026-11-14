-- Widget docs travel and get FOUND.
--
-- A widget's docs (README.md + docs/<page>.md in its file tree, plus the pictures/videos
-- they embed as assets/<name>.json pointer files) became first-class: edited by hand in
-- the Docs tab, shown on the marketplace listing and in community posts. Three pieces:
--
--   1. SEARCH. Marketplace search only matched title/description/tags with ILIKE; the
--      community's post search only matched the post body. Both now match the docs too:
--        - marketplace_assets.search_tsv: a weighted tsvector (title A, description/tags B,
--          docs C), 'simple' config (the catalogue is multilingual), GIN-indexed, ranked;
--        - profile_posts.widget_search: title + description + tags + docs of a widget
--          post, trigram-indexed like `body` (0045).
--      Both columns are maintained by BEFORE triggers that fire only when the artifact /
--      payload or the listing's text changes - NOT generated columns: a stored generated
--      column is recomputed on every row update, and these rows are updated on every
--      view, like and install, each time re-running the docs regexes over a tree of up
--      to 300k chars. The docs text itself is never returned to clients.
--
--   2. PAID LISTINGS SHOW THEIR DOCS. asset_locked_preview returned `versions: []` for an
--      unpaid widget - no docs either. The docs are the pitch (decided 2026-11-13): the
--      locked preview now carries `docs.files` - README.md, the docs pages and only the
--      pointer files those pages embed. Never code: no index.js, no lib, no API.
--
--   3. Pure helpers (widget_docs_files, widget_docs_text) in PUBLIC with execute for
--      anon/authenticated, on purpose: they are called from invoker paths
--      (asset_locked_preview is reachable from functions running as the caller), and a
--      helper the caller may not execute takes the whole read down - the 0192 /
--      community_feed incident (fixed in 0198). They read no table: jsonb in, out.
--
-- NOTE: no block comments in this file. Postgres NESTS them, and a path glob written
-- inside one (slash-star) opens a nested comment that never closes.

-- ---------------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------------

-- The docs of a widget payload/artifact's running version: README.md first, then the
-- docs pages by path, then the asset pointer files those pages reference.
-- `[{path, code}]`, or null when the version has no docs. Bounded: pages stop at 200k
-- chars in total, a pointer file is tiny by construction (4k at most).
create or replace function public.widget_docs_files(p_payload jsonb)
returns jsonb
language plpgsql
immutable
parallel safe
set search_path = ''
as $$
declare
  v_versions jsonb;
  v_version  jsonb;
  v_files    jsonb;
  v_docs     jsonb := '[]'::jsonb;
  v_text     text := '';
  v_total    int := 0;
  f          jsonb;
  v_code     text;
  v_display  text;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return null;
  end if;
  v_versions := p_payload -> 'versions';
  if v_versions is null or jsonb_typeof(v_versions) <> 'array' or jsonb_array_length(v_versions) = 0 then
    return null;
  end if;

  select x into v_version
  from jsonb_array_elements(v_versions) x
  where x ->> 'id' = p_payload ->> 'activeVersionId'
  limit 1;
  if v_version is null and jsonb_array_length(v_versions) = 1 then
    v_version := v_versions -> 0;
  end if;
  v_files := v_version -> 'files';
  if v_files is null or jsonb_typeof(v_files) <> 'array' then
    return null;
  end if;

  for f in
    select x
    from jsonb_array_elements(v_files) x
    where jsonb_typeof(x -> 'path') = 'string'
      and jsonb_typeof(x -> 'code') = 'string'
      and ((x ->> 'path') = 'README.md' or ((x ->> 'path') like 'docs/%' and (x ->> 'path') like '%.md'))
    order by (x ->> 'path') <> 'README.md', x ->> 'path'
  loop
    v_code := f ->> 'code';
    exit when v_total + length(v_code) > 200000;
    v_total := v_total + length(v_code);
    v_docs := v_docs || jsonb_build_array(jsonb_build_object('path', f ->> 'path', 'code', v_code));
    v_text := v_text || E'\n' || v_code;
  end loop;

  if jsonb_array_length(v_docs) = 0 then
    return null;
  end if;

  -- The pictures / videos the pages embed (`assets/board.png` → `assets/board.png.json`).
  for f in
    select x
    from jsonb_array_elements(v_files) x
    where jsonb_typeof(x -> 'path') = 'string'
      and jsonb_typeof(x -> 'code') = 'string'
      and (x ->> 'path') like 'assets/%.json'
      and length(x ->> 'code') <= 4000
  loop
    v_display := left(f ->> 'path', length(f ->> 'path') - 5);
    if strpos(v_text, v_display) > 0 then
      v_docs := v_docs || jsonb_build_array(jsonb_build_object('path', f ->> 'path', 'code', f ->> 'code'));
    end if;
  end loop;

  return v_docs;
end;
$$;

comment on function public.widget_docs_files(jsonb) is
  'The docs (README.md, the docs pages and the asset pointers they embed) of a widget payload''s running version, or null. Pure; no table access.';

-- The docs as plain words for search: markdown syntax, links and HTML stripped; 20k chars at most.
create or replace function public.widget_docs_text(p_payload jsonb)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select nullif(left(btrim(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              string_agg(d ->> 'code', E'\n'),
              '!\[([^\]]*)\]\([^)]*\)', '\1', 'g'),   -- pictures → their alt text
            '\[([^\]]*)\]\([^)]*\)', '\1', 'g'),      -- links → their text
          '<[^>]*>', ' ', 'g'),                       -- raw HTML
        '[#>*_`|~=\[\]()-]+', ' ', 'g'),              -- markdown punctuation
      '\s+', ' ', 'g')), 20000), '')
  from jsonb_array_elements(coalesce(public.widget_docs_files(p_payload), '[]'::jsonb)) d
  where (d ->> 'path') like '%.md'
$$;

comment on function public.widget_docs_text(jsonb) is
  'A widget payload''s docs as plain searchable words (≤ 20k chars), or null. Pure; no table access.';

grant execute on function public.widget_docs_files(jsonb) to anon, authenticated;
grant execute on function public.widget_docs_text(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 2. Marketplace: weighted full-text vector
-- ---------------------------------------------------------------------------------

alter table public.marketplace_assets
  add column if not exists search_tsv tsvector;

create or replace function public.marketplace_assets_search_doc()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.search_tsv :=
    setweight(to_tsvector('simple'::regconfig, coalesce(new.title, '')), 'A')
    || setweight(to_tsvector('simple'::regconfig,
         coalesce(new.description, '') || ' ' || coalesce(new.subcategory, '') || ' ' || coalesce(new.tags::text, '')), 'B')
    || setweight(to_tsvector('simple'::regconfig,
         case when new.kind = 'widget' then coalesce(public.widget_docs_text(new.payload), '') else '' end), 'C');
  return new;
end;
$$;

-- `zz`: after every other BEFORE trigger (they fire by name), so it reads the payload the
-- sanitizer (marketplace_assets_00_sanitize) left. Fires on the text it indexes — and on its
-- own column, so nothing can write the vector except this function.
drop trigger if exists marketplace_assets_zz_search on public.marketplace_assets;
create trigger marketplace_assets_zz_search
  before insert or update of payload, title, description, tags, subcategory, search_tsv
  on public.marketplace_assets
  for each row execute function public.marketplace_assets_search_doc();

-- Backfill through the trigger (search_tsv is in its column list; the freeze trigger only
-- guards provenance and payload columns).
update public.marketplace_assets set search_tsv = null;

create index if not exists marketplace_assets_search_tsv_idx
  on public.marketplace_assets using gin (search_tsv);

-- ---------------------------------------------------------------------------------
-- 3. Community: a widget post's searchable text
-- ---------------------------------------------------------------------------------

alter table public.profile_posts
  add column if not exists widget_search text;

create or replace function public.profile_posts_widget_search()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.widget_search := case
    when new.kind = 'widget' and new.artifact is not null and jsonb_typeof(new.artifact) = 'object' then
      nullif(btrim(left(concat_ws(' ',
        new.artifact ->> 'title',
        new.artifact ->> 'description',
        case when jsonb_typeof(new.artifact -> 'tags') = 'array' then (new.artifact -> 'tags')::text end,
        public.widget_docs_text(new.artifact)
      ), 24000)), '')
  end;
  return new;
end;
$$;

-- `zz`: after sanitize_post_artifact, which rewrites the artifact before it is stored.
drop trigger if exists zz_profile_posts_widget_search on public.profile_posts;
create trigger zz_profile_posts_widget_search
  before insert or update of artifact, kind, widget_search
  on public.profile_posts
  for each row execute function public.profile_posts_widget_search();

update public.profile_posts set widget_search = null where kind = 'widget' and artifact is not null;

create index if not exists profile_posts_widget_search_trgm_idx
  on public.profile_posts using gin (widget_search extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------------
-- 4. Paid listings carry their docs (0119's body + `docs`)
-- ---------------------------------------------------------------------------------

create or replace function public.asset_locked_preview(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then jsonb_build_object(
      'kind', 'widget',
      'locked', true,
      'title', coalesce(p_payload ->> 'title', ''),
      'thumbnail', left(coalesce(p_payload ->> 'thumbnail', ''), 200000),
      'activeVersionId', '',
      'versionCount', coalesce((p_payload ->> 'versionCount')::int, 0),
      'versions', '[]'::jsonb,
      -- The docs are the pitch: README, docs pages, and the pointers of what they embed.
      'docs', jsonb_build_object('files', coalesce(public.widget_docs_files(p_payload), '[]'::jsonb))
    )
    when p_kind = 'agent' then jsonb_strip_nulls(jsonb_build_object(
      'kind', 'agent',
      'locked', true,
      'title', coalesce(p_payload ->> 'title', ''),
      'icon', p_payload ->> 'icon',
      'accent', p_payload ->> 'accent',
      'model', p_payload ->> 'model',
      'cadence', coalesce(p_payload ->> 'cadence', 'manual'),
      'skills', coalesce(p_payload -> 'skills', '[]'::jsonb),
      'grants', coalesce(p_payload -> 'grants', '[]'::jsonb),
      'harnesses', coalesce(p_payload -> 'harnesses', '[]'::jsonb),
      'instructions', ''
    ))
    when p_kind = 'bot' then jsonb_strip_nulls(jsonb_build_object(
      'kind', 'bot',
      'locked', true,
      'title', coalesce(p_payload ->> 'title', ''),
      'processor', coalesce(p_payload ->> 'processor', ''),
      'source', coalesce(p_payload -> 'source', '{}'::jsonb),
      'params', '{}'::jsonb,
      'signal', jsonb_build_object('topic', coalesce(p_payload #>> '{signal,topic}', 'alert')),
      'schedule', coalesce(p_payload ->> 'schedule', '15m'),
      'delivery', coalesce(p_payload -> 'delivery', '[]'::jsonb)
    ))
    when p_kind = 'theme' then jsonb_build_object(
      'kind', 'theme',
      'locked', true,
      'title', coalesce(p_payload ->> 'title', ''),
      'swatch', coalesce(p_payload -> 'swatch', '[]'::jsonb)
    )
    else public.asset_preview(p_kind, p_payload) || jsonb_build_object('locked', true)
  end;
$$;

-- ---------------------------------------------------------------------------------
-- 5. Search reads the docs
-- ---------------------------------------------------------------------------------

-- browse_marketplace_assets: 0104's body (attributes from 0137: security definer,
-- search_path = public), plus the full-text match and — when there is a query — rank first.
create or replace function public.browse_marketplace_assets(
  p_kind      text default null,
  p_query     text default null,
  p_category  text default null,
  p_connector text default null,
  p_sort      text default 'installs',
  p_limit     int default 24,
  p_offset    int default 0,
  p_price     text default null
)
returns table (
  asset_id               uuid,
  kind                   text,
  root_id                uuid,
  parent_id              uuid,
  version                integer,
  title                  text,
  description            text,
  category               text,
  subcategory            text,
  tags                   jsonb,
  connectors             jsonb,
  install_count          integer,
  view_count             integer,
  fork_count             integer,
  like_count             integer,
  comment_count          integer,
  published_at           timestamptz,
  author_id              uuid,
  author_username        text,
  author_display_name    text,
  author_avatar_url      text,
  origin_author_username text,
  is_remake              boolean,
  lineage_size           integer,
  lineage_id             text,
  preview                jsonb,
  post_id                uuid,
  price_usdc             numeric,
  seller_wallet          text,
  owned                  boolean,
  cover                  jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  with q as (
    select
      case when p_query is null or length(trim(p_query)) < 2 then null else trim(p_query) end as text,
      case when p_query is null or length(trim(p_query)) < 2 then null
           else websearch_to_tsquery('simple', trim(p_query)) end as ts
  ),
  latest as (
    select distinct on (a.root_id, a.author_id) a.*
    from public.marketplace_assets a
    where not a.unlisted
      and (p_kind is null or trim(p_kind) = '' or a.kind = trim(p_kind))
    order by a.root_id, a.author_id, a.version desc, a.published_at desc
  ),
  -- The facet filters stay INSIDE this CTE, ahead of the per-row entitlement check:
  -- marketplace_has_asset_access runs an exists() per row (see 0104).
  scoped as (
    select l.*, public.marketplace_has_asset_access(l.id) as has_access
    from latest l
    where (
        p_category is null or trim(p_category) = ''
        or l.category = trim(p_category)
      )
      and (
        p_connector is null or trim(p_connector) = ''
        or l.connectors ? trim(p_connector)
      )
      and (
        p_price is null or trim(p_price) = ''
        or (trim(p_price) = 'free' and l.price_usdc <= 0)
        or (trim(p_price) = 'paid' and l.price_usdc > 0)
      )
  )
  select
    s.id,
    s.kind,
    s.root_id,
    s.parent_id,
    s.version,
    s.title,
    s.description,
    s.category,
    s.subcategory,
    s.tags,
    s.connectors,
    s.install_count,
    s.view_count,
    case
      when s.lineage_id is null then 0
      else (
        select count(*)::int
        from public.marketplace_assets f
        where f.forked_from_lineage_id = s.lineage_id and not f.unlisted
      )
    end,
    coalesce(pp.like_count, 0),
    coalesce(pp.comment_count, 0),
    s.published_at,
    s.author_id,
    coalesce(pr.username, s.author_username),
    pr.display_name,
    pr.avatar_url,
    s.origin_author_username,
    s.author_id is distinct from s.origin_author_id,
    (select count(*)::int from public.marketplace_assets x where x.root_id = s.root_id),
    s.lineage_id,
    case
      when s.price_usdc > 0 and not s.has_access then public.asset_locked_preview(s.kind, s.payload)
      else public.asset_preview(s.kind, s.payload)
    end,
    s.post_id,
    s.price_usdc,
    s.seller_wallet,
    s.has_access,
    s.media -> 0
  from scoped s
  cross join q
  left join public.profiles pr on pr.id = s.author_id
  left join public.profile_posts pp on pp.id = s.post_id
  where (
      q.text is null
      or s.search_tsv @@ q.ts
      or s.title ilike '%' || q.text || '%'
      or s.description ilike '%' || q.text || '%'
      or s.subcategory ilike '%' || q.text || '%'
      or s.author_username ilike '%' || q.text || '%'
      or s.origin_author_username ilike '%' || q.text || '%'
      or pr.display_name ilike '%' || q.text || '%'
      or exists (
        select 1 from jsonb_array_elements_text(s.tags) t where t ilike '%' || q.text || '%'
      )
    )
  order by
    -- A search ranks by match first (title > description/tags > docs); browsing keeps its sort.
    case when q.ts is null then 0 else ts_rank(coalesce(s.search_tsv, ''::tsvector), q.ts) end desc,
    case when p_sort = 'recent' then extract(epoch from s.published_at)
         else s.install_count::double precision end desc,
    s.published_at desc
  limit least(greatest(coalesce(p_limit, 24), 1), 48)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

grant execute on function public.browse_marketplace_assets(text, text, text, text, text, int, int, text)
  to anon, authenticated;

-- search_posts: 0135's body; a widget post also matches on its title, description, tags and docs.
create or replace function public.search_posts(
  p_query text,
  p_limit integer default 20
)
returns table (
  id                   uuid,
  profile_id           uuid,
  body                 text,
  kind                 text,
  artifact             jsonb,
  visibility           text,
  created_at           timestamptz,
  updated_at           timestamptz,
  like_count           integer,
  comment_count        integer,
  install_count        integer,
  view_count           integer,
  author_username      text,
  author_display_name  text,
  author_avatar_url    text,
  author_country_code  text,
  author_accent_color  text,
  author_profile_theme jsonb,
  liked_by_viewer      boolean,
  following_author     boolean,
  media                jsonb
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with params as (
    select
      btrim(regexp_replace(coalesce(p_query, ''), '[,()%_*\\]', ' ', 'g')) as q,
      auth.uid() as viewer_id,
      least(greatest(coalesce(p_limit, 20), 1), 50) as lim
  ),
  match as (
    select p.q, p.viewer_id, p.lim
    from params p
    where char_length(p.q) >= 2
  )
  select
    p.id,
    p.profile_id,
    p.body,
    p.kind,
    case
      when p.kind = 'widget' then public.sanitize_widget_artifact(p.artifact)
      else p.artifact
    end as artifact,
    p.visibility,
    p.created_at,
    p.updated_at,
    p.like_count,
    p.comment_count,
    p.install_count,
    p.view_count,
    pr.username,
    pr.display_name,
    pr.avatar_url,
    case when pr.show_country_on_posts then pr.country_code else null end,
    case when pr.show_accent_on_posts then pr.accent_color else null end,
    pr.profile_theme,
    exists (
      select 1 from public.profile_post_likes l
      where l.post_id = p.id and l.profile_id = m.viewer_id
    ) as liked_by_viewer,
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = m.viewer_id and f.following_id = p.profile_id
    ) as following_author,
    coalesce(
      (
        select jsonb_agg(to_jsonb(pm) order by pm.position)
        from public.profile_post_media pm
        where pm.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from match m
  join public.profile_posts p
    on p.body ilike '%' || m.q || '%'
    or p.widget_search ilike '%' || m.q || '%'
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post(m.viewer_id, p.profile_id, p.visibility)
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = m.viewer_id and b.blocked_id = p.profile_id)
         or (b.blocker_id = p.profile_id and b.blocked_id = m.viewer_id)
    )
  order by
    greatest(similarity(coalesce(p.body, ''), m.q), similarity(coalesce(p.widget_search, ''), m.q)) desc,
    p.created_at desc
  limit (select lim from match);
$$;

grant execute on function public.search_posts(text, integer) to anon, authenticated;

-- search_widget_posts: 0057's body; the docs match too.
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
      or p.widget_search ilike '%' || trim(p_query) || '%'
      or p.body ilike '%' || trim(p_query) || '%'
      or pr.username ilike '%' || trim(p_query) || '%'
      or pr.display_name ilike '%' || trim(p_query) || '%'
    )
  order by coalesce(p.install_count, 0) desc, p.created_at desc
  limit least(greatest(coalesce(p_limit, 12), 1), 24)
$$;
