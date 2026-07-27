-- Marketplace bots: BOT becomes the fourth shareable asset kind, riding the same
-- append-only lineage table as widgets / screens / workspaces (0061).
--
-- A bot asset is the DECLARATIVE spec only — processor, public source fields,
-- params, signal, schedule and the notify/bus delivery targets. What is private
-- about a bot NEVER travels, and the sanitizer here is the boundary:
--
--   source.connectionId / source.account   a stored broker credential reference
--   source.address / source.chain owner    a wallet the author watches
--   db_sink / webhook_sink                 the author's own database / endpoint
--   delivery 'webhook' / 'db'              meaningless without those sinks
--
-- Installing recreates the bot PAUSED under the installer's account; account and
-- wallet bots come out needing the installer's own connection / address, which the
-- guided form asks for on first edit. Browse / history / install RPCs are already
-- kind-agnostic, so only the kind check, the sanitizer dispatch, the preview
-- projection and the publish guard change.
--
-- Bots deliberately do NOT announce to the community feed yet (the feed has no bot
-- card): profile_posts keeps its kind check, and publish skips the post for bots
-- regardless of p_share_to_feed.

-- ---------------------------------------------------------------------------------
-- 1. The lineage table accepts the new kind.
-- ---------------------------------------------------------------------------------

alter table public.marketplace_assets drop constraint if exists marketplace_assets_kind_check;
alter table public.marketplace_assets
  add constraint marketplace_assets_kind_check
  check (kind in ('widget', 'screen', 'workspace', 'bot'));

-- ---------------------------------------------------------------------------------
-- 2. Sanitizer — what a published bot is allowed to carry.
-- ---------------------------------------------------------------------------------

-- Null when there is no processor to run — publish then rejects with "nothing to
-- publish" instead of listing an empty shell. `source` keeps only the KEYLESS
-- fields (venue, symbol, interval, limit, chain); the private ones above are
-- dropped by never being read. Delivery keeps only the targets that make sense
-- without the author's sinks.
create or replace function public.sanitize_bot_payload(p_bot jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_bot is null or coalesce(p_bot ->> 'processor', '') = '' then null
    else jsonb_strip_nulls(jsonb_build_object(
      'kind', 'bot',
      'title', left(coalesce(p_bot ->> 'title', ''), 120),
      'processor', left(p_bot ->> 'processor', 24),
      'source', jsonb_strip_nulls(jsonb_build_object(
        'provider', left(coalesce(p_bot #>> '{source,provider}', ''), 40),
        'symbol', nullif(left(coalesce(p_bot #>> '{source,symbol}', ''), 40), ''),
        'interval', nullif(left(coalesce(p_bot #>> '{source,interval}', ''), 12), ''),
        'limit', case
          when jsonb_typeof(p_bot #> '{source,limit}') = 'number'
            then (p_bot #>> '{source,limit}')::double precision
          else null
        end,
        'chain', nullif(left(coalesce(p_bot #>> '{source,chain}', ''), 24), '')
      )),
      'params', case
        when jsonb_typeof(p_bot -> 'params') = 'object' then p_bot -> 'params'
        else '{}'::jsonb
      end,
      'signal', jsonb_strip_nulls(jsonb_build_object(
        'topic', left(coalesce(nullif(btrim(coalesce(p_bot #>> '{signal,topic}', '')), ''), 'alert'), 64),
        'payload', case
          when jsonb_typeof(p_bot #> '{signal,payload}') = 'object' then p_bot #> '{signal,payload}'
          else null
        end
      )),
      'schedule', left(coalesce(nullif(btrim(coalesce(p_bot ->> 'schedule', '')), ''), '15m'), 12),
      'delivery', coalesce(
        (
          select jsonb_agg(s.v)
          from (
            select distinct value #>> '{}' as v
            from jsonb_array_elements(
              case when jsonb_typeof(p_bot -> 'delivery') = 'array' then p_bot -> 'delivery' else '[]'::jsonb end
            )
            where value #>> '{}' in ('notify', 'bus')
          ) s
        ),
        '[]'::jsonb
      )
    ))
  end;
$$;

create or replace function public.sanitize_asset_payload(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then public.sanitize_widget_artifact(p_payload)
    when p_kind = 'screen' then jsonb_build_object('kind', 'screen') || public.sanitize_screen_payload(p_payload)
    when p_kind = 'bot' then public.sanitize_bot_payload(p_payload)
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
-- 3. Preview — a bot's sanitized payload IS its card (tiny and code-free).
-- ---------------------------------------------------------------------------------

create or replace function public.asset_preview(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then p_payload
    when p_kind = 'bot' then p_payload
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
-- 4. Publish — accept the new kind; never post a bot to the feed.
-- ---------------------------------------------------------------------------------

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
  if p_kind not in ('widget', 'screen', 'workspace', 'bot') then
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

  -- Feed announcement (optional). Bots skip it unconditionally: profile_posts has
  -- no 'bot' kind and the feed no bot card — the asset is still fully listed in
  -- the marketplace catalogue.
  if coalesce(p_share_to_feed, true) and p_kind <> 'bot' then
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
