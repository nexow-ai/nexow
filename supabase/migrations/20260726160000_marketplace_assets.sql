-- Marketplace assets: a git-style publication history for every shareable Nexow
-- artifact — widgets, SCREENS (a complete dashboard configuration: widgets,
-- groups, links and layout) and WORKSPACES (several screens under one name).
--
-- Why a table instead of more post kinds: a published asset must outlive the post
-- that announced it. Anyone can install a screen, edit it, and REPUBLISH it — and
-- the chain of who made what from what has to survive that, plus post deletions,
-- username changes and account deletions. So each publication is one APPEND-ONLY
-- row here:
--
--   root_id    the original ancestor (self on an original)  -- the "repository"
--   parent_id  the exact version this one was remade from   -- the "commit parent"
--   version    parent.version + 1                           -- depth in the chain
--
-- Two people remaking the same parent both get version N+1: the lineage is a DAG,
-- like git branches, not a single line. Rows are immutable (trigger below) apart
-- from the install counter, the unlisted flag and the announcement-post pointer,
-- so history can never be rewritten — an author can unlist their own version, and
-- everything descending from it keeps working and keeps crediting them.
--
-- What travels: the runnable CODE, plus the author and the original creator as
-- DENORMALIZED stamps (author_username / origin_author_username) so credit renders
-- even after a profile is renamed or deleted. Never the prompts, never the private
-- codegen history — sanitize_asset_payload below is the boundary, mirroring what
-- sanitize_widget_artifact (0034) already does for widgets.

-- ---------------------------------------------------------------------------------
-- 1. Posts can announce the two new artifact kinds.
-- ---------------------------------------------------------------------------------

alter table public.profile_posts drop constraint if exists profile_posts_kind_check;
alter table public.profile_posts
  add constraint profile_posts_kind_check check (kind in ('text', 'widget', 'screen', 'workspace'));

-- ---------------------------------------------------------------------------------
-- 2. The lineage table.
-- ---------------------------------------------------------------------------------

create table if not exists public.marketplace_assets (
  id                     uuid primary key default gen_random_uuid(),
  kind                   text not null check (kind in ('widget', 'screen', 'workspace')),
  -- Lineage. root_id is self on an original; parent_id is null there.
  root_id                uuid not null,
  parent_id              uuid references public.marketplace_assets (id) on delete set null,
  version                integer not null default 1,
  -- The publisher of THIS version (the remaker). Nulled — never cascaded away — if
  -- the account is deleted, because the stamped username has to outlive the row it
  -- came from for downstream versions to keep their credit.
  author_id              uuid references public.profiles (id) on delete set null,
  author_username        text not null default '',
  -- The root's author, carried down every branch so "originally by …" is one read.
  origin_author_id       uuid references public.profiles (id) on delete set null,
  origin_author_username text not null default '',
  title                  text not null default '',
  description            text not null default '',
  category               text not null default 'other',
  tags                   jsonb not null default '[]'::jsonb,
  connectors             jsonb not null default '[]'::jsonb,
  -- The sanitized, runnable asset (code only).
  payload                jsonb not null,
  install_count          integer not null default 0,
  -- The author hid this version from the catalogue. Descendants are unaffected.
  unlisted               boolean not null default false,
  -- The community post that announced it, when the author shared it to the feed.
  -- Deleting the post must not delete the history, hence `set null`.
  post_id                uuid references public.profile_posts (id) on delete set null,
  published_at           timestamptz not null default now()
);

-- Catalogue scans: newest / most-installed per kind.
create index if not exists marketplace_assets_kind_installs_idx
  on public.marketplace_assets (kind, install_count desc, published_at desc);
create index if not exists marketplace_assets_kind_recent_idx
  on public.marketplace_assets (kind, published_at desc);
-- Lineage walks (history modal, "latest version per creator" rollup).
create index if not exists marketplace_assets_root_idx
  on public.marketplace_assets (root_id, version desc);
create index if not exists marketplace_assets_parent_idx
  on public.marketplace_assets (parent_id);
create index if not exists marketplace_assets_author_idx
  on public.marketplace_assets (author_id, published_at desc);
create index if not exists marketplace_assets_post_idx
  on public.marketplace_assets (post_id);

alter table public.marketplace_assets enable row level security;

-- Published means public: the catalogue, previews and history are readable by
-- anyone, signed in or not (same visibility as the discover feed). Unlisted rows
-- stay readable on purpose — they may be an ancestor somebody's history depends on;
-- the browse RPC is what hides them from the catalogue.
drop policy if exists "Marketplace assets are public" on public.marketplace_assets;
create policy "Marketplace assets are public"
  on public.marketplace_assets for select
  using (true);

-- Publishing rides the RPC below (which stamps identity server-side); this policy
-- keeps a direct insert honest about who it claims to be.
drop policy if exists "Users publish as themselves" on public.marketplace_assets;
create policy "Users publish as themselves"
  on public.marketplace_assets for insert to authenticated
  with check ((select auth.uid()) = author_id);

-- Authors may only ever touch their own rows, and the trigger below narrows that
-- to the mutable columns. There is deliberately NO delete policy: history is
-- append-only, and unlisting is the retraction path.
drop policy if exists "Authors update their own assets" on public.marketplace_assets;
create policy "Authors update their own assets"
  on public.marketplace_assets for update to authenticated
  using ((select auth.uid()) = author_id)
  with check ((select auth.uid()) = author_id);

grant select on table public.marketplace_assets to anon, authenticated;
grant insert, update on table public.marketplace_assets to authenticated;

-- History is immutable: everything except the install counter, the unlisted flag
-- and the post pointer (which the post's `on delete set null` rewrites) is frozen
-- at publication.
create or replace function public.marketplace_assets_freeze()
returns trigger
language plpgsql
as $$
begin
  if new.id is distinct from old.id
     or new.kind is distinct from old.kind
     or new.root_id is distinct from old.root_id
     or new.parent_id is distinct from old.parent_id
     or new.version is distinct from old.version
     or new.author_id is distinct from old.author_id
     or new.author_username is distinct from old.author_username
     or new.origin_author_id is distinct from old.origin_author_id
     or new.origin_author_username is distinct from old.origin_author_username
     or new.payload is distinct from old.payload
     or new.published_at is distinct from old.published_at
  then
    raise exception 'marketplace assets are immutable — publish a new version instead'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists marketplace_assets_freeze on public.marketplace_assets;
create trigger marketplace_assets_freeze
  before update on public.marketplace_assets
  for each row execute function public.marketplace_assets_freeze();

-- ---------------------------------------------------------------------------------
-- 3. Sanitizers — the publish-time boundary.
-- ---------------------------------------------------------------------------------

-- Tolerant numeric read: a non-numeric field falls back instead of aborting the
-- publish with a cast error.
create or replace function public.asset_num(p_obj jsonb, p_key text, p_default double precision)
returns double precision
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_obj -> p_key) = 'number' then (p_obj ->> p_key)::double precision
    else p_default
  end;
$$;

-- Tolerant boolean read: same contract as asset_num — an unexpected type falls
-- back instead of failing the whole publish on a cast.
create or replace function public.asset_bool(p_obj jsonb, p_key text, p_default boolean)
returns boolean
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_obj -> p_key) = 'boolean' then (p_obj ->> p_key)::boolean
    else p_default
  end;
$$;

-- Capped array of short strings (tags, connectors, member refs).
create or replace function public.asset_strings(p_value jsonb, p_max int, p_len int)
returns jsonb
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_value) <> 'array' then '[]'::jsonb
    else coalesce(
      (
        select jsonb_agg(left(s.v #>> '{}', p_len))
        from (
          select value as v
          from jsonb_array_elements(p_value)
          where jsonb_typeof(value) = 'string'
          limit p_max
        ) s
      ),
      '[]'::jsonb
    )
  end;
$$;

-- One widget inside a published screen: geometry + the runnable code, nothing else.
-- `ref` is a payload-local handle (never a real widget id) that groups and links
-- point at; the installer remaps it to fresh ids.
create or replace function public.sanitize_asset_widget(p_widget jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'ref', left(coalesce(p_widget ->> 'ref', ''), 64),
    'title', left(coalesce(p_widget ->> 'title', ''), 120),
    'fx', public.asset_num(p_widget, 'fx', 0),
    'fy', public.asset_num(p_widget, 'fy', 0),
    'fw', public.asset_num(p_widget, 'fw', 0.25),
    'fh', public.asset_num(p_widget, 'fh', 0.25),
    'code', left(coalesce(p_widget ->> 'code', ''), 300000),
    'groupRef', nullif(left(coalesce(p_widget ->> 'groupRef', ''), 64), ''),
    'locked', case when public.asset_bool(p_widget, 'locked', false) then true else null end,
    'headerHidden', case when public.asset_bool(p_widget, 'headerHidden', false) then true else null end,
    'hidden', case when public.asset_bool(p_widget, 'hidden', false) then true else null end,
    'contentZoom', case
      when jsonb_typeof(p_widget -> 'contentZoom') = 'number' then (p_widget ->> 'contentZoom')::double precision
      else null
    end
  ));
$$;

create or replace function public.sanitize_asset_group(p_group jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'ref', left(coalesce(p_group ->> 'ref', ''), 64),
    'title', left(coalesce(p_group ->> 'title', ''), 120),
    'fx', public.asset_num(p_group, 'fx', 0),
    'fy', public.asset_num(p_group, 'fy', 0),
    'fw', public.asset_num(p_group, 'fw', 0.5),
    'fh', public.asset_num(p_group, 'fh', 0.5),
    'layout', case
      when p_group ->> 'layout' in ('tabs', 'mosaic', 'group') then p_group ->> 'layout'
      else 'group'
    end,
    'memberRefs', public.asset_strings(p_group -> 'memberRefs', 60, 64),
    'activeMemberRef', nullif(left(coalesce(p_group ->> 'activeMemberRef', ''), 64), ''),
    'locked', case when public.asset_bool(p_group, 'locked', false) then true else null end,
    'headerHidden', case when public.asset_bool(p_group, 'headerHidden', false) then true else null end
  ));
$$;

-- A link between two widgets of the same screen. Its glue code ships like widget
-- code does; prompts never do.
create or replace function public.sanitize_asset_link(p_link jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'sourceRef', left(coalesce(p_link ->> 'sourceRef', ''), 64),
    'targetRef', left(coalesce(p_link ->> 'targetRef', ''), 64),
    'title', left(coalesce(p_link ->> 'title', ''), 120),
    'code', left(coalesce(p_link ->> 'code', ''), 60000),
    'enabled', public.asset_bool(p_link, 'enabled', true),
    'bidirectional', case when public.asset_bool(p_link, 'bidirectional', false) then true else null end
  ));
$$;

-- A whole screen: title, layout flags, and the capped widget / group / link lists.
create or replace function public.sanitize_screen_payload(p_screen jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'title', left(coalesce(p_screen ->> 'title', ''), 120),
    'allowXScroll', case when public.asset_bool(p_screen, 'allowXScroll', false) then true else null end,
    'allowYScroll', case when public.asset_bool(p_screen, 'allowYScroll', false) then true else null end,
    'widgets', coalesce(
      (
        select jsonb_agg(public.sanitize_asset_widget(s.w))
        from (
          select value as w
          from jsonb_array_elements(
            case when jsonb_typeof(p_screen -> 'widgets') = 'array' then p_screen -> 'widgets' else '[]'::jsonb end
          )
          limit 60
        ) s
      ),
      '[]'::jsonb
    ),
    'groups', coalesce(
      (
        select jsonb_agg(public.sanitize_asset_group(s.g))
        from (
          select value as g
          from jsonb_array_elements(
            case when jsonb_typeof(p_screen -> 'groups') = 'array' then p_screen -> 'groups' else '[]'::jsonb end
          )
          limit 30
        ) s
      ),
      '[]'::jsonb
    ),
    'links', coalesce(
      (
        select jsonb_agg(public.sanitize_asset_link(s.l))
        from (
          select value as l
          from jsonb_array_elements(
            case when jsonb_typeof(p_screen -> 'links') = 'array' then p_screen -> 'links' else '[]'::jsonb end
          )
          limit 80
        ) s
      ),
      '[]'::jsonb
    )
  ));
$$;

-- The one entry point every publish goes through. Widgets keep riding the 0034
-- sanitizer (active version's code only, prompts blanked), so all three kinds
-- share the same "code only" guarantee.
create or replace function public.sanitize_asset_payload(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then public.sanitize_widget_artifact(p_payload)
    when p_kind = 'screen' then jsonb_build_object('kind', 'screen') || public.sanitize_screen_payload(p_payload)
    when p_kind = 'workspace' then jsonb_strip_nulls(jsonb_build_object(
      'kind', 'workspace',
      'title', left(coalesce(p_payload ->> 'title', ''), 120),
      'icon', nullif(left(coalesce(p_payload ->> 'icon', ''), 4), ''),
      'screens', coalesce(
        (
          select jsonb_agg(public.sanitize_screen_payload(s.d))
          from (
            select value as d
            from jsonb_array_elements(
              case when jsonb_typeof(p_payload -> 'screens') = 'array' then p_payload -> 'screens' else '[]'::jsonb end
            )
            limit 24
          ) s
        ),
        '[]'::jsonb
      )
    ))
    else null
  end;
$$;

-- ---------------------------------------------------------------------------------
-- 4. Preview projection — catalogue cards and feed posts, WITHOUT the code.
-- ---------------------------------------------------------------------------------

-- Screens and workspaces can carry hundreds of KB of widget code; a catalogue page
-- must not ship that. This reduces a sanitized payload to what a card renders: the
-- box geometry (the layout wireframe) and counts. Widgets are the exception — their
-- card runs a LIVE sandbox preview, so they keep their (already minimal) artifact.
create or replace function public.asset_screen_preview(p_screen jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'title', coalesce(p_screen ->> 'title', ''),
    'widgetCount', jsonb_array_length(coalesce(p_screen -> 'widgets', '[]'::jsonb)),
    'groupCount', jsonb_array_length(coalesce(p_screen -> 'groups', '[]'::jsonb)),
    'linkCount', jsonb_array_length(coalesce(p_screen -> 'links', '[]'::jsonb)),
    'boxes', coalesce(
      (
        select jsonb_agg(jsonb_build_object(
          'title', s.b ->> 'title',
          'fx', public.asset_num(s.b, 'fx', 0),
          'fy', public.asset_num(s.b, 'fy', 0),
          'fw', public.asset_num(s.b, 'fw', 0.25),
          'fh', public.asset_num(s.b, 'fh', 0.25),
          'group', s.is_group
        ))
        from (
          select value as b, false as is_group
          from jsonb_array_elements(coalesce(p_screen -> 'widgets', '[]'::jsonb))
          where value ->> 'groupRef' is null
          union all
          select value as b, true as is_group
          from jsonb_array_elements(coalesce(p_screen -> 'groups', '[]'::jsonb))
        ) s
      ),
      '[]'::jsonb
    )
  );
$$;

create or replace function public.asset_preview(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then p_payload
    when p_kind = 'screen' then jsonb_build_object('kind', 'screen') || public.asset_screen_preview(p_payload)
    when p_kind = 'workspace' then jsonb_build_object(
      'kind', 'workspace',
      'title', coalesce(p_payload ->> 'title', ''),
      'icon', p_payload ->> 'icon',
      'screenCount', jsonb_array_length(coalesce(p_payload -> 'screens', '[]'::jsonb)),
      'screens', coalesce(
        (
          select jsonb_agg(public.asset_screen_preview(s.d))
          from (
            select value as d
            from jsonb_array_elements(coalesce(p_payload -> 'screens', '[]'::jsonb))
            limit 24
          ) s
        ),
        '[]'::jsonb
      )
    )
    else null
  end;
$$;

-- ---------------------------------------------------------------------------------
-- 5. Publish — the only writer. Stamps identity + lineage server-side.
-- ---------------------------------------------------------------------------------

-- The client never gets to say who published something or what version it is: the
-- author comes from auth.uid(), the timestamp from the server clock, and the
-- version/root from the parent row. Passing p_parent_id (the asset a remake was
-- installed from) is what threads the git-style chain; passing null starts a new one.
create or replace function public.publish_marketplace_asset(
  p_kind          text,
  p_payload       jsonb,
  p_description   text default '',
  p_category      text default 'other',
  p_tags          jsonb default '[]'::jsonb,
  p_connectors    jsonb default '[]'::jsonb,
  p_parent_id     uuid default null,
  p_body          text default null,
  p_share_to_feed boolean default true
)
returns table (
  asset_id     uuid,
  post_id      uuid,
  version      integer,
  root_id      uuid,
  published_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid             uuid := (select auth.uid());
  v_username        text;
  v_payload         jsonb;
  v_preview         jsonb;
  v_id              uuid := gen_random_uuid();
  v_root            uuid;
  v_version         integer := 1;
  v_parent_kind     text;
  v_origin_id       uuid;
  v_origin_username text;
  v_post_id         uuid;
  v_published_at    timestamptz := now();
begin
  if v_uid is null then
    raise exception 'sign in to publish' using errcode = '42501';
  end if;
  if p_kind not in ('widget', 'screen', 'workspace') then
    raise exception 'unsupported asset kind %', p_kind using errcode = '22023';
  end if;

  v_payload := public.sanitize_asset_payload(p_kind, p_payload);
  if v_payload is null then
    raise exception 'nothing to publish' using errcode = '22023';
  end if;

  select p.username into v_username from public.profiles p where p.id = v_uid;

  if p_parent_id is not null then
    select a.root_id, a.version, a.kind, a.origin_author_id, a.origin_author_username
      into v_root, v_version, v_parent_kind, v_origin_id, v_origin_username
      from public.marketplace_assets a
      where a.id = p_parent_id;
    if not found then
      raise exception 'unknown parent asset' using errcode = '23503';
    end if;
    if v_parent_kind is distinct from p_kind then
      raise exception 'a % cannot descend from a %', p_kind, v_parent_kind using errcode = '22023';
    end if;
    v_version := v_version + 1;
  end if;

  -- An original is its own root and its own origin author.
  v_root := coalesce(v_root, v_id);
  v_origin_id := coalesce(v_origin_id, v_uid);
  v_origin_username := coalesce(nullif(v_origin_username, ''), coalesce(v_username, ''));

  -- Feed announcement (optional). Screens and workspaces post their PREVIEW — the
  -- feed card only draws the layout; installing pulls the code from the asset row.
  if coalesce(p_share_to_feed, true) then
    v_preview := public.asset_preview(p_kind, v_payload) || jsonb_build_object('assetId', v_id);
    insert into public.profile_posts (profile_id, body, kind, artifact)
      values (v_uid, nullif(btrim(coalesce(p_body, '')), ''), p_kind, v_preview)
      returning id into v_post_id;
  end if;

  insert into public.marketplace_assets (
    id, kind, root_id, parent_id, version,
    author_id, author_username, origin_author_id, origin_author_username,
    title, description, category, tags, connectors,
    payload, post_id, published_at
  ) values (
    v_id, p_kind, v_root, p_parent_id, v_version,
    v_uid, coalesce(v_username, ''), v_origin_id, v_origin_username,
    left(coalesce(v_payload ->> 'title', ''), 120),
    left(coalesce(p_description, ''), 280),
    left(coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'other'), 24),
    public.asset_strings(p_tags, 8, 24),
    public.asset_strings(p_connectors, 20, 40),
    v_payload, v_post_id, v_published_at
  );

  return query select v_id, v_post_id, v_version, v_root, v_published_at;
end;
$$;

grant execute on function public.publish_marketplace_asset(text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------------
-- 6. Browse — one card per creator per lineage (their latest version).
-- ---------------------------------------------------------------------------------

-- Rollup rule: an author republishing their own asset REPLACES their card (v3
-- supersedes their v2), while somebody else's remake is a card of its own. That is
-- `distinct on (root_id, author_id)` taking the highest version.
create or replace function public.browse_marketplace_assets(
  p_kind      text default null,
  p_query     text default null,
  p_category  text default null,
  p_connector text default null,
  p_sort      text default 'installs',
  p_limit     int default 24,
  p_offset    int default 0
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
  tags                   jsonb,
  connectors             jsonb,
  install_count          integer,
  published_at           timestamptz,
  author_id              uuid,
  author_username        text,
  author_display_name    text,
  author_avatar_url      text,
  origin_author_username text,
  is_remake              boolean,
  lineage_size           integer,
  preview                jsonb,
  post_id                uuid
)
language sql
stable
security invoker
as $$
  with latest as (
    select distinct on (a.root_id, a.author_id) a.*
    from public.marketplace_assets a
    where not a.unlisted
      and (p_kind is null or trim(p_kind) = '' or a.kind = trim(p_kind))
    order by a.root_id, a.author_id, a.version desc, a.published_at desc
  )
  select
    l.id,
    l.kind,
    l.root_id,
    l.parent_id,
    l.version,
    l.title,
    l.description,
    l.category,
    l.tags,
    l.connectors,
    l.install_count,
    l.published_at,
    l.author_id,
    coalesce(pr.username, l.author_username),
    pr.display_name,
    pr.avatar_url,
    l.origin_author_username,
    -- "Remake" means built on ANOTHER creator's asset — not merely "has a parent",
    -- which is also true of an author's own second version of their own work.
    l.author_id is distinct from l.origin_author_id,
    (select count(*)::int from public.marketplace_assets x where x.root_id = l.root_id),
    public.asset_preview(l.kind, l.payload),
    l.post_id
  from latest l
  left join public.profiles pr on pr.id = l.author_id
  where (
      p_category is null or trim(p_category) = ''
      or l.category = trim(p_category)
    )
    and (
      p_connector is null or trim(p_connector) = ''
      or l.connectors ? trim(p_connector)
    )
    and (
      p_query is null or length(trim(p_query)) < 2
      or l.title ilike '%' || trim(p_query) || '%'
      or l.description ilike '%' || trim(p_query) || '%'
      or l.author_username ilike '%' || trim(p_query) || '%'
      or l.origin_author_username ilike '%' || trim(p_query) || '%'
      or pr.display_name ilike '%' || trim(p_query) || '%'
      or exists (
        select 1 from jsonb_array_elements_text(l.tags) t where t ilike '%' || trim(p_query) || '%'
      )
    )
  order by
    case when p_sort = 'recent' then extract(epoch from l.published_at)
         else l.install_count::double precision end desc,
    l.published_at desc
  limit least(greatest(coalesce(p_limit, 24), 1), 48)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

grant execute on function public.browse_marketplace_assets(text, text, text, text, text, int, int) to anon, authenticated;

-- Distinct venues used by published assets, for the catalogue's connector filter.
create or replace function public.browse_marketplace_connectors(p_kind text default null)
returns table (connector text, n bigint)
language sql
stable
security invoker
as $$
  select c, count(*)
  from public.marketplace_assets a,
       jsonb_array_elements_text(a.connectors) c
  where not a.unlisted
    and (p_kind is null or trim(p_kind) = '' or a.kind = trim(p_kind))
  group by c
  order by count(*) desc, c
$$;

grant execute on function public.browse_marketplace_connectors(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 7. History — the whole lineage of one asset.
-- ---------------------------------------------------------------------------------

-- Every version sharing the asset's root, oldest first, each with its parent so the
-- client can draw the branch graph. Unlisted rows are included: a retracted version
-- is still a real ancestor, and hiding it would break the chain.
create or replace function public.marketplace_asset_history(p_asset_id uuid)
returns table (
  asset_id            uuid,
  parent_id           uuid,
  root_id             uuid,
  kind                text,
  version             integer,
  title               text,
  author_id           uuid,
  author_username     text,
  author_display_name text,
  author_avatar_url   text,
  install_count       integer,
  unlisted            boolean,
  published_at        timestamptz
)
language sql
stable
security invoker
as $$
  select
    a.id,
    a.parent_id,
    a.root_id,
    a.kind,
    a.version,
    a.title,
    a.author_id,
    coalesce(pr.username, a.author_username),
    pr.display_name,
    pr.avatar_url,
    a.install_count,
    a.unlisted,
    a.published_at
  from public.marketplace_assets a
  left join public.profiles pr on pr.id = a.author_id
  where a.root_id = (select r.root_id from public.marketplace_assets r where r.id = p_asset_id)
  order by a.version, a.published_at
  limit 200
$$;

grant execute on function public.marketplace_asset_history(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 8. Install — hand out the runnable payload and count the download.
-- ---------------------------------------------------------------------------------

-- Returns the FULL sanitized payload (the catalogue only ever saw the preview) plus
-- the stamps the installer records locally, so a later edit-and-republish knows its
-- parent. security definer so an anonymous browser can still bump the counter.
create or replace function public.marketplace_asset_install(p_asset_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.marketplace_assets;
begin
  update public.marketplace_assets
    set install_count = install_count + 1
    where id = p_asset_id and not unlisted
    returning * into v_row;
  if not found then
    return null;
  end if;

  -- Keep the announcement post's counter in step, so a feed card and a catalogue
  -- card for the same asset never disagree.
  if v_row.post_id is not null then
    update public.profile_posts set install_count = install_count + 1 where id = v_row.post_id;
  end if;

  return jsonb_build_object(
    'assetId', v_row.id,
    'kind', v_row.kind,
    'rootId', v_row.root_id,
    'parentId', v_row.parent_id,
    'version', v_row.version,
    'authorId', v_row.author_id,
    'authorUsername', v_row.author_username,
    'originAuthorUsername', v_row.origin_author_username,
    'title', v_row.title,
    'description', v_row.description,
    'category', v_row.category,
    'tags', v_row.tags,
    'connectors', v_row.connectors,
    'publishedAt', v_row.published_at,
    'payload', v_row.payload
  );
end;
$$;

grant execute on function public.marketplace_asset_install(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 9. Backfill — every widget already published becomes v1 of its own lineage.
-- ---------------------------------------------------------------------------------

-- Widgets shared before this migration keep their install counts and their author,
-- and become roots that future remakes can descend from. Without this, the unified
-- catalogue would look empty on day one.
insert into public.marketplace_assets (
  id, kind, root_id, parent_id, version,
  author_id, author_username, origin_author_id, origin_author_username,
  title, description, category, tags, connectors,
  payload, install_count, post_id, published_at
)
select
  g.new_id, 'widget', g.new_id, null, 1,
  p.profile_id, coalesce(pr.username, ''), p.profile_id, coalesce(pr.username, ''),
  left(coalesce(p.artifact ->> 'title', ''), 120),
  left(coalesce(p.artifact ->> 'description', ''), 280),
  left(coalesce(nullif(btrim(coalesce(p.artifact ->> 'category', '')), ''), 'other'), 24),
  public.asset_strings(p.artifact -> 'tags', 8, 24),
  public.asset_strings(p.artifact -> 'connectors', 20, 40),
  public.sanitize_widget_artifact(p.artifact),
  coalesce(p.install_count, 0),
  p.id,
  p.created_at
from public.profile_posts p
join public.profiles pr on pr.id = p.profile_id
cross join lateral (select gen_random_uuid() as new_id) g
where p.kind = 'widget'
  and p.artifact is not null
  and not exists (select 1 from public.marketplace_assets a where a.post_id = p.id);
