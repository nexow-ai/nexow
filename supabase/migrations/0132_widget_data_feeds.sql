-- PROFILE DATA APIS — publishing a widget's KEYED reads as audience-scoped GET
-- endpoints under the author's own profile.
--
-- The problem: a widget built on a keyed connection (OANDA, ClickHouse, Qdrant…)
-- is unusable by anyone else. The bridge throws "Connect <venue> to use this
-- data", and the viewer is invited to open a brokerage account in order to look
-- at a chart. Publishing such a widget produced a listing nobody could run.
--
-- The answer here: the author publishes the SPECIFIC READS their widget performs.
-- Each becomes a GET endpoint at /<username>/api/w/<lineage>/<slug>, served from
-- cache and refreshed server-side with the author's own vaulted credential at a
-- bounded rate. An installed copy then just works — the bridge falls back to the
-- author's feed when the viewer has no connection of their own.
--
-- Three properties do the safety work, and each is enforced here rather than in
-- the client that happens to call it:
--
--   1. ONLY SAFE READS. widget_data_endpoints_method_check lists the thirteen
--      publishable ctx.data methods. `account`/`positions` are reads too, but they
--      return the author's balance and open book; `order`/`closePosition` move
--      money; `upsert`/`delete` destroy data. None can be stored, so none can be
--      served. This is the SQL half of the dual whitelist (widget-traceability
--      precedent) — app/widgets/dataSignature.ts is the client half, and a method
--      added to one without the other is either dead or a leak.
--
--   2. ONLY OBSERVED CALLS. An endpoint stores a frozen `opaque` literal (a SQL
--      string, a query vector) and a `param_enum` of the scalar values the author
--      approved. A request whose params fall outside that enum matches nothing and
--      404s — before any credential is touched. There is no path from a public URL
--      to an arbitrary venue request.
--
--   3. BOUNDED UPSTREAM RATE. widget_data_cache holds one row per (endpoint,
--      params) with a refresh lease. Upstream call rate is a function of ttl_seconds
--      and the number of distinct param combinations — never of visitor count.
--
-- Modeled throughout on 0127 (public widget rooms): keyed by LINEAGE (the only
-- widget identity that survives install and fork), audience in the feed vocabulary,
-- security-definer predicates, writes through RPCs, no raw table policies. It
-- reuses 0127's private.widget_lineage_originator so "who may publish a feed for
-- this lineage" has exactly one definition.

-- ---------------------------------------------------------------------------
-- Tables.
-- ---------------------------------------------------------------------------

create table if not exists public.widget_data_feeds (
  -- Lineage id of a published widget (marketplace_assets.lineage_id, 0103).
  lineage_id   text primary key,
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  -- The publication this feed was created by. Nulled rather than cascaded if the
  -- asset row goes, because the feed's own enabled flag is the live control.
  asset_id     uuid references public.marketplace_assets (id) on delete set null,
  enabled      boolean not null default true,
  audience     text not null default 'everyone',
  audience_tag text,
  -- Minimum age before a cached response is refreshed upstream. The floor is what
  -- keeps a shared link from becoming a load generator against the author's venue
  -- quota; the ceiling keeps "live data" honest.
  ttl_seconds  integer not null default 300,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  constraint widget_data_feeds_audience_check
    check (audience in ('everyone', 'followers', 'friends', 'friend_tag')),
  constraint widget_data_feeds_tag_shape
    check (audience_tag is null or audience_tag ~ '^[a-z][a-z0-9_]{0,23}$'),
  constraint widget_data_feeds_tag_required
    check (audience <> 'friend_tag' or audience_tag is not null),
  constraint widget_data_feeds_ttl_check
    check (ttl_seconds between 30 and 86400)
);

create table if not exists public.widget_data_endpoints (
  id            uuid primary key default gen_random_uuid(),
  lineage_id    text not null references public.widget_data_feeds (lineage_id) on delete cascade,
  -- URL segment: /<username>/api/w/<lineage>/<slug>.
  slug          text not null,
  method        text not null,
  venue_id      text not null,
  -- Which of the OWNER'S connections to execute with; names the vault row
  -- 'connection:<id>'. Never leaves the server — widget_data_feed_info withholds
  -- it, and it is not a URL parameter.
  connection_id text not null,
  -- Allowed values per scalar param, e.g. {"symbol":["EUR_USD","GBP_USD"],"interval":["H1"]}.
  -- A param absent from this object may not be supplied at all.
  param_enum    jsonb not null default '{}'::jsonb,
  -- Params replayed verbatim and never addressable from the URL: a SQL string, a
  -- query vector, a nested params object. Frozen at publish; part of the
  -- endpoint's identity, which is why a second SQL query gets its own slug.
  opaque        jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),

  unique (lineage_id, slug),
  constraint widget_data_endpoints_slug_shape
    check (slug ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'),
  -- The publishable set. Mirrors PUBLISHABLE_DATA_METHODS in
  -- app/widgets/dataSignature.ts — keep the two in sync.
  constraint widget_data_endpoints_method_check
    check (method in (
      'history', 'query', 'collections', 'collection', 'search', 'retrieve',
      'scroll', 'count', 'feed', 'optionsChain', 'economy', 'venueGet', 'customApi'
    )),
  constraint widget_data_endpoints_param_enum_shape
    check (jsonb_typeof(param_enum) = 'object'),
  constraint widget_data_endpoints_opaque_shape
    check (jsonb_typeof(opaque) = 'object'),
  -- Bounds the frozen surface: a published endpoint cannot grow into a general
  -- proxy through a thousand-value enum.
  constraint widget_data_endpoints_param_enum_size
    check (pg_column_size(param_enum) <= 8192),
  constraint widget_data_endpoints_opaque_size
    check (pg_column_size(opaque) <= 16384)
);

create index if not exists widget_data_endpoints_lineage_idx
  on public.widget_data_endpoints (lineage_id);

-- One row per (endpoint, exact params). Written by the service role only.
create table if not exists public.widget_data_cache (
  endpoint_id   uuid not null references public.widget_data_endpoints (id) on delete cascade,
  -- Canonical 'k=v&k=v' of the validated scalars (paramKey in dataSignature.ts).
  param_key     text not null,
  payload       jsonb,
  -- Set instead of payload when the last refresh failed. Cached BRIEFLY on
  -- purpose: a broken upstream must not become an amplifier, but a stale error
  -- must not outlive the outage either.
  error         text,
  fetched_at    timestamptz,
  -- The refresh lease. Held while one request calls upstream so concurrent
  -- readers serve stale data instead of piling onto the venue.
  refreshing_at timestamptz,
  hit_count     bigint not null default 0,

  primary key (endpoint_id, param_key),
  constraint widget_data_cache_param_key_len check (char_length(param_key) <= 512),
  constraint widget_data_cache_payload_size check (payload is null or pg_column_size(payload) <= 1048576)
);

-- ---------------------------------------------------------------------------
-- Predicates. Copied from 0127 rather than shared with it: the room and the feed
-- are separate grants over the same vocabulary, and one changing must not
-- silently move the other.
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

create or replace function private.can_read_widget_feed_audience(
  p_viewer uuid, p_owner uuid, p_audience text, p_tag text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    case
      when p_audience = 'everyone' then true
      when p_viewer is null then false
      when p_viewer = p_owner then true
      when p_audience = 'followers' then exists (
        select 1 from public.profile_follows f
        where f.follower_id = p_viewer and f.following_id = p_owner
      )
      when p_audience = 'friends' then exists (
        select 1 from public.profile_friends fr
        where fr.profile_a = least(p_viewer, p_owner)
          and fr.profile_b = greatest(p_viewer, p_owner)
      )
      when p_audience = 'friend_tag' then p_tag is not null and exists (
        select 1 from public.profile_friend_tags ft
        where ft.owner_id = p_owner and ft.friend_id = p_viewer and ft.tag = p_tag
      )
      else false
    end
  ) and (
    p_viewer is null or p_viewer = p_owner or not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = p_viewer and b.blocked_id = p_owner)
         or (b.blocker_id = p_owner and b.blocked_id = p_viewer)
    )
  );
$$;

/** The whole read gate in one call — used by the Nitro route and by feed_info. */
create or replace function private.can_read_widget_feed(p_lineage text, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.widget_data_feeds f
    where f.lineage_id = p_lineage
      and f.enabled
      and private.can_read_widget_feed_audience(p_viewer, f.owner_id, f.audience, f.audience_tag)
  );
$$;

create or replace function private.widget_data_feeds_touch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists widget_data_feeds_touch on public.widget_data_feeds;
create trigger widget_data_feeds_touch
  before update on public.widget_data_feeds
  for each row execute procedure private.widget_data_feeds_touch();

-- ---------------------------------------------------------------------------
-- RLS. No table is directly readable: config comes from widget_data_feed_info
-- (which withholds connection_id and audience_tag), data comes from the Nitro
-- route on the service role, and every write is an RPC. The 0118 widget_usage
-- shape — the "must be a published lineage" rule lives in one place.
-- ---------------------------------------------------------------------------
alter table public.widget_data_feeds enable row level security;
alter table public.widget_data_endpoints enable row level security;
alter table public.widget_data_cache enable row level security;

drop policy if exists "Owners read their data feeds" on public.widget_data_feeds;
create policy "Owners read their data feeds"
  on public.widget_data_feeds for select
  using ((select auth.uid()) = owner_id);

drop policy if exists "Owners read their data endpoints" on public.widget_data_endpoints;
create policy "Owners read their data endpoints"
  on public.widget_data_endpoints for select
  using (exists (
    select 1 from public.widget_data_feeds f
    where f.lineage_id = widget_data_endpoints.lineage_id
      and f.owner_id = (select auth.uid())
  ));

grant select on table public.widget_data_feeds to authenticated;
grant select on table public.widget_data_endpoints to authenticated;
grant select, insert, update, delete on table public.widget_data_feeds to service_role;
grant select, insert, update, delete on table public.widget_data_endpoints to service_role;
grant select, insert, update, delete on table public.widget_data_cache to service_role;

-- ---------------------------------------------------------------------------
-- Auto-revoke. Unlisting is the retraction path for a listing (there is
-- deliberately no delete policy on marketplace_assets), so it must also retract
-- the data the listing was serving. Mirrors marketplace_assets_post_relist (0104).
-- ---------------------------------------------------------------------------
create or replace function private.widget_data_feed_follow_unlist()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.unlisted is distinct from old.unlisted and new.lineage_id is not null then
    update public.widget_data_feeds
       set enabled = not new.unlisted
     where lineage_id = new.lineage_id
       and asset_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists widget_data_feed_follow_unlist on public.marketplace_assets;
create trigger widget_data_feed_follow_unlist
  after update of unlisted on public.marketplace_assets
  for each row execute procedure private.widget_data_feed_follow_unlist();

-- ---------------------------------------------------------------------------
-- RPCs.
-- ---------------------------------------------------------------------------

/**
 * Publish (or replace) the feed for a lineage.
 *
 * Only the ORIGINATOR of the published lineage may call it — server-verified
 * against marketplace_assets via 0127's private.widget_lineage_originator, never
 * from a client lineage claim (0106-0112). Replaces the endpoint set wholesale so
 * republishing cannot leave a retired endpoint serving.
 *
 * p_endpoints: [{ slug, method, venueId, connectionId, paramEnum, opaque }, …]
 */
create or replace function public.publish_widget_data_feed(
  p_lineage     text,
  p_asset_id    uuid,
  p_audience    text default 'everyone',
  p_tag         text default null,
  p_ttl_seconds integer default 300,
  p_endpoints   jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_lineage   text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_audience  text := coalesce(nullif(btrim(coalesce(p_audience, '')), ''), 'everyone');
  v_tag       text := nullif(btrim(coalesce(p_tag, '')), '');
  v_ttl       integer := least(greatest(coalesce(p_ttl_seconds, 300), 30), 86400);
  v_item      jsonb;
  v_count     integer := 0;
  v_slug      text;
begin
  if v_uid is null then
    raise exception 'sign in to publish' using errcode = '42501';
  end if;
  if v_lineage is null then
    raise exception 'unknown widget' using errcode = '22023';
  end if;
  if private.widget_lineage_originator(v_lineage) is distinct from v_uid then
    raise exception 'only the author of this widget can publish its data'
      using errcode = '42501';
  end if;
  if v_audience not in ('everyone', 'followers', 'friends', 'friend_tag') then
    raise exception 'unknown audience %', v_audience using errcode = '22023';
  end if;
  if v_audience = 'friend_tag' and v_tag is null then
    raise exception 'pick a group' using errcode = '22023';
  end if;
  if jsonb_typeof(p_endpoints) <> 'array' then
    raise exception 'endpoints must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(p_endpoints) > 12 then
    raise exception 'a widget can publish at most 12 endpoints' using errcode = '22023';
  end if;

  insert into public.widget_data_feeds as f
    (lineage_id, owner_id, asset_id, enabled, audience, audience_tag, ttl_seconds)
  values
    (v_lineage, v_uid, p_asset_id, true, v_audience,
     case when v_audience = 'friend_tag' then v_tag else null end, v_ttl)
  on conflict (lineage_id) do update
    set asset_id     = excluded.asset_id,
        enabled      = true,
        audience     = excluded.audience,
        audience_tag = excluded.audience_tag,
        ttl_seconds  = excluded.ttl_seconds
    where f.owner_id = v_uid;

  -- Wholesale replace: an endpoint dropped from this publish must stop serving.
  -- The cache cascades with it.
  delete from public.widget_data_endpoints where lineage_id = v_lineage;

  for v_item in select * from jsonb_array_elements(p_endpoints) loop
    v_slug := lower(btrim(coalesce(v_item ->> 'slug', '')));
    if v_slug = '' then
      raise exception 'an endpoint needs a name' using errcode = '22023';
    end if;
    if coalesce(v_item ->> 'connectionId', '') = '' then
      raise exception 'endpoint % names no connection', v_slug using errcode = '22023';
    end if;

    insert into public.widget_data_endpoints
      (lineage_id, slug, method, venue_id, connection_id, param_enum, opaque)
    values (
      v_lineage,
      v_slug,
      coalesce(v_item ->> 'method', ''),
      coalesce(v_item ->> 'venueId', ''),
      v_item ->> 'connectionId',
      case when jsonb_typeof(v_item -> 'paramEnum') = 'object'
           then v_item -> 'paramEnum' else '{}'::jsonb end,
      case when jsonb_typeof(v_item -> 'opaque') = 'object'
           then v_item -> 'opaque' else '{}'::jsonb end
    );
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('lineageId', v_lineage, 'endpoints', v_count, 'audience', v_audience);
end;
$$;

grant execute on function public.publish_widget_data_feed(text, uuid, text, text, integer, jsonb)
  to authenticated;

/**
 * Feed config + the caller's own standing, for the runtime bridge.
 *
 * jsonb rather than a row set (the 0081 lesson) so the owner-private bits can be
 * withheld: audience_tag never travels to non-owners, and connection_id never
 * travels at all. `canRead` is what the bridge branches on; `endpoints` tells it
 * which calls it may route to the feed rather than throwing "Connect <venue>".
 */
create or replace function public.widget_data_feed_info(p_lineage text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_feed    public.widget_data_feeds;
  v_can     boolean := false;
begin
  if v_lineage is null then
    return jsonb_build_object('enabled', false, 'canRead', false, 'endpoints', '[]'::jsonb);
  end if;

  select f.* into v_feed from public.widget_data_feeds f where f.lineage_id = v_lineage;
  if not found or not v_feed.enabled then
    return jsonb_build_object('enabled', false, 'canRead', false, 'endpoints', '[]'::jsonb);
  end if;

  v_can := private.can_read_widget_feed_audience(
    v_uid, v_feed.owner_id, v_feed.audience, v_feed.audience_tag
  );

  return jsonb_build_object(
    'enabled', true,
    'canRead', v_can,
    'audience', v_feed.audience,
    'audienceTag', case when v_uid = v_feed.owner_id then v_feed.audience_tag else null end,
    'ttlSeconds', v_feed.ttl_seconds,
    'ownerId', v_feed.owner_id,
    'ownerUsername', (select p.username from public.profiles p where p.id = v_feed.owner_id),
    'ownerName', (
      select coalesce(nullif(p.display_name, ''), p.username)
      from public.profiles p where p.id = v_feed.owner_id
    ),
    -- Endpoint shape only, and only to someone who may read it. connection_id is
    -- withheld unconditionally.
    'endpoints', case when v_can then coalesce((
      select jsonb_agg(jsonb_build_object(
        'slug', e.slug, 'method', e.method, 'venueId', e.venue_id, 'paramEnum', e.param_enum
      ) order by e.slug)
      from public.widget_data_endpoints e where e.lineage_id = v_lineage
    ), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$$;

grant execute on function public.widget_data_feed_info(text) to anon, authenticated;

/**
 * The audience gate, callable by the endpoint route.
 *
 * private.can_read_widget_feed is not reachable over PostgREST (the `private`
 * schema is not exposed), and the route evaluates the gate for an ARBITRARY
 * viewer — the session it authenticated itself — not for auth.uid(). Hence a
 * service-role wrapper that takes the viewer explicitly. p_viewer null means an
 * anonymous caller, which only an 'everyone' feed admits.
 */
create or replace function public.can_read_widget_feed_public(p_lineage text, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select private.can_read_widget_feed(p_lineage, p_viewer);
$$;

revoke all on function public.can_read_widget_feed_public(text, uuid) from public, anon, authenticated;
grant execute on function public.can_read_widget_feed_public(text, uuid) to service_role;

/** Usage counter for the author's own reporting. Best-effort and never on the
 *  critical path — a failure here must not cost the caller their response. */
create or replace function public.bump_widget_data_hit(p_endpoint_id uuid, p_param_key text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.widget_data_cache
     set hit_count = hit_count + 1
   where endpoint_id = p_endpoint_id and param_key = p_param_key;
$$;

revoke all on function public.bump_widget_data_hit(uuid, text) from public, anon, authenticated;
grant execute on function public.bump_widget_data_hit(uuid, text) to service_role;

/**
 * Take the refresh lease for one (endpoint, params), atomically.
 *
 * THE bound on upstream traffic. Returns true to exactly one caller per ttl
 * window; everyone else serves the stale row. Written as a single INSERT … ON
 * CONFLICT DO UPDATE … WHERE so the decision and the claim are one statement —
 * a read-then-write would let two concurrent misses both see "stale" and both
 * call the venue, which is precisely the amplification this exists to prevent.
 *
 * The WHERE on the update arm is what makes it exclusive: it matches only when
 * the row is genuinely due (older than ttl, or never fetched) AND no live lease
 * is held. A crashed holder is reclaimed after p_lease_seconds.
 *
 * service_role only — it is called by the public endpoint route on behalf of an
 * anonymous visitor, and must never be reachable as a client RPC.
 */
create or replace function public.take_widget_data_lease(
  p_endpoint_id   uuid,
  p_param_key     text,
  p_ttl_seconds   integer,
  p_lease_seconds integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claimed boolean := false;
begin
  insert into public.widget_data_cache as c (endpoint_id, param_key, refreshing_at)
  values (p_endpoint_id, p_param_key, now())
  on conflict (endpoint_id, param_key) do update
    set refreshing_at = now()
    where (c.fetched_at is null
           or c.fetched_at < now() - make_interval(secs => greatest(p_ttl_seconds, 1)))
      and (c.refreshing_at is null
           or c.refreshing_at < now() - make_interval(secs => greatest(p_lease_seconds, 1)))
  returning true into v_claimed;

  return coalesce(v_claimed, false);
end;
$$;

revoke all on function public.take_widget_data_lease(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.take_widget_data_lease(uuid, text, integer, integer) to service_role;

/** Retract a feed without republishing the widget. Owner only. */
create or replace function public.disable_widget_data_feed(p_lineage text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
begin
  if v_uid is null then
    raise exception 'sign in' using errcode = '42501';
  end if;
  update public.widget_data_feeds
     set enabled = false
   where lineage_id = v_lineage and owner_id = v_uid;
  if not found then
    return jsonb_build_object('disabled', false);
  end if;
  return jsonb_build_object('disabled', true);
end;
$$;

grant execute on function public.disable_widget_data_feed(text) to authenticated;
