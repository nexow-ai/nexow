-- WIDGET APIs — a widget's own HTTP surface, declared by its author and served
-- under their profile.
--
--     /<username>/api/widgets/<slug>/<controller>/<endpoint>
--
-- This is the general form of 0132 (profile data APIs). 0132 published the reads
-- a widget was OBSERVED making, GET-only, one flat list of endpoints, and it
-- stays exactly as it is — an installed widget's runtime fallback depends on it,
-- and nothing here changes that contract. What is new:
--
--   * NAMED CONTROLLERS AND ENDPOINTS the author declares, rather than slugs
--     derived from recorded calls. A widget's API is now something you can read
--     and reason about before you call it.
--   * A WRITE PATH. POST endpoints can accept a validated body and store rows,
--     which is what turns a widget from something that only displays into
--     something that can receive, act, and share live data on request.
--   * THREE AUTH TIERS per endpoint — public / user / owner — so one widget can
--     expose an open read, a members-only submission and an owner-only admin
--     action from the same spec.
--
-- 0132's safety properties are kept, not re-derived:
--
--   • KEYED ON LINEAGE (app/widgets/lineage.ts) — the only widget identity that
--     survives install. Every installed copy resolves the author's API; a fork
--     mints a new lineage and therefore resolves nothing, which is correct: a
--     fork is a different widget and must not inherit reach into the original
--     author's credentials.
--   • PUBLISH IS ORIGINATOR-VERIFIED server-side through 0127's
--     private.widget_lineage_originator, never from a client lineage claim
--     (0106-0112).
--   • THE ENDPOINT ROW IS THE CONTRACT. `steps` never leaves the server: it
--     names which of the owner's connections to execute with, and
--     widget_api_info withholds it exactly as widget_data_feed_info withholds
--     connection_id.
--   • REFUSALS ARE INDISTINGUISHABLE. Unknown widget, unknown endpoint, and an
--     audience the caller is not in all 404. Whether a private endpoint exists
--     is information about the author.
--   • BOUNDED UPSTREAM RATE. A cached GET refreshes behind the same atomic lease
--     0132 uses, so the venue call rate is a function of ttl and distinct
--     params, never of visitor count.
--
-- What is genuinely new here is the write path, and it carries its own bounds:
-- rows per widget, bytes per row, and a per-(endpoint, caller) budget in the
-- shared limiter — because a public POST is the only way an anonymous stranger
-- can cause us to store something.
--
-- Handlers are DECLARATIVE (app/widgets/apiSpec.ts). There is no server-side
-- eval anywhere in this codebase and there cannot be — Workers blocks
-- new Function, which is why bots run bundled processors — so a handler is a
-- spec the executor interprets. The whitelist of steps it may contain is the TS
-- half of a dual whitelist; widget_api_endpoints_steps_shape below is the SQL
-- half, in the widget-traceability sense.

-- ---------------------------------------------------------------------------
-- Tables.
-- ---------------------------------------------------------------------------

create table if not exists public.widget_apis (
  -- Lineage id of the widget this API belongs to.
  lineage_id    text primary key,
  owner_id      uuid not null references public.profiles (id) on delete cascade,
  -- URL segment. Unique PER OWNER (the shared_screens 0092 pattern), because the
  -- namespace it lives in is already scoped by username.
  slug          text not null,
  -- The publication this API was declared by, when it came from one. Nulled
  -- rather than cascaded: `enabled` is the live control, as in 0132.
  asset_id      uuid references public.marketplace_assets (id) on delete set null,
  enabled       boolean not null default true,
  title         text,
  description   text,
  -- Widget-wide floor on every endpoint's tier. Raising it here is one control
  -- that no single endpoint can undo (app/widgets/apiSpec.ts effectiveAuth).
  minimum_auth  text not null default 'public',
  -- The whole declared spec, kept for the console and for republishing. The
  -- ENDPOINTS table is what actually serves; this is the document it came from.
  spec          jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  constraint widget_apis_slug_shape
    check (slug ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'),
  constraint widget_apis_minimum_auth_check
    check (minimum_auth in ('public', 'user', 'owner')),
  constraint widget_apis_spec_shape
    check (jsonb_typeof(spec) = 'object'),
  -- Bounds the stored document. MAX_* in app/widgets/apiSpec.ts bound its parts;
  -- this bounds the whole, so a spec that passes every per-part cap still cannot
  -- be enormous.
  constraint widget_apis_spec_size
    check (pg_column_size(spec) <= 262144),
  constraint widget_apis_title_len
    check (title is null or char_length(title) <= 120),
  constraint widget_apis_description_len
    check (description is null or char_length(description) <= 2000)
);

-- The slug namespace: one `alice/api/widgets/btc-tracker` per owner.
create unique index if not exists widget_apis_owner_slug_idx
  on public.widget_apis (owner_id, slug);

-- Postgres forbids subqueries in CHECK (SQLSTATE 0A000), so the SQL half of the
-- dual whitelist cannot live inline. An IMMUTABLE function is the documented
-- way to keep the same predicate: it is still a constraint, still evaluated on
-- every write, and still the place a new step kind has to be named.
create schema if not exists private;
revoke all on schema private from public;

create or replace function private.widget_api_steps_are_valid(p_steps jsonb)
returns boolean
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_steps) <> 'array' then false
    when jsonb_array_length(p_steps) not between 1 and 12 then false
    else not exists (
      select 1
      from jsonb_array_elements(p_steps) as s
      where jsonb_typeof(s) <> 'object'
         or coalesce(s ->> 'op', '') not in (
           'venue', 'http', 'records.query', 'records.put', 'records.delete', 'transform'
         )
    )
  end;
$$;

create table if not exists public.widget_api_endpoints (
  id            uuid primary key default gen_random_uuid(),
  lineage_id    text not null references public.widget_apis (lineage_id) on delete cascade,
  -- URL: /<username>/api/widgets/<slug>/<controller>/<name>.
  controller    text not null,
  name          text not null,
  method        text not null,
  auth          text not null,
  -- Only meaningful when auth = 'user'. Narrows to the owner's graph, in the
  -- same vocabulary 0127/0132 use.
  audience      text not null default 'everyone',
  audience_tag  text,
  summary       text,
  -- Declared inputs: [{ name, type, required, enum, default, maxLength }, …].
  params        jsonb not null default '[]'::jsonb,
  -- THE HANDLER. Never leaves the server: it names the owner's connection ids,
  -- and widget_api_info returns a redacted view without it. Validated against
  -- app/widgets/apiSpec.ts before it is written here.
  steps         jsonb not null default '[]'::jsonb,
  -- Which step's output is the response. Null = the last one.
  respond       text,
  -- GET only, 0 = never cached.
  ttl_seconds   integer not null default 0,
  created_at    timestamptz not null default now(),

  unique (lineage_id, controller, name),

  constraint widget_api_endpoints_controller_shape
    check (controller ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'),
  constraint widget_api_endpoints_name_shape
    check (name ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'),
  -- GET reads, POST writes. Nothing else is served, so nothing else is stored:
  -- an endpoint row that could name PUT or DELETE would be a row the route has
  -- no handler for, which is a 500 waiting for someone to find it.
  constraint widget_api_endpoints_method_check
    check (method in ('GET', 'POST')),
  constraint widget_api_endpoints_auth_check
    check (auth in ('public', 'user', 'owner')),
  constraint widget_api_endpoints_audience_check
    check (audience in ('everyone', 'followers', 'friends', 'friend_tag')),
  constraint widget_api_endpoints_tag_shape
    check (audience_tag is null or audience_tag ~ '^[a-z][a-z0-9_]{0,23}$'),
  constraint widget_api_endpoints_tag_required
    check (audience <> 'friend_tag' or audience_tag is not null),
  -- An audience only means something on the tier that has a viewer to place in
  -- a graph. Enforced here as well as in TS so a row written by any future
  -- caller cannot claim a restriction it does not have.
  constraint widget_api_endpoints_audience_tier
    check (auth = 'user' or audience = 'everyone'),
  -- A cached POST would serve one caller's write to the next caller.
  constraint widget_api_endpoints_ttl_check
    check (ttl_seconds between 0 and 86400
           and (method = 'GET' or ttl_seconds = 0)),
  constraint widget_api_endpoints_params_shape
    check (jsonb_typeof(params) = 'array'),
  -- The SQL half of the dual whitelist. The TS half is STEP_OPS in
  -- app/widgets/apiSpec.ts; a step kind added to one without the other is
  -- either dead or a hole. `steps` must be a non-empty array of objects whose
  -- `op` is one of the six. The predicate lives in
  -- private.widget_api_steps_are_valid because CHECK cannot contain a subquery.
  constraint widget_api_endpoints_steps_shape
    check (private.widget_api_steps_are_valid(steps)),
  constraint widget_api_endpoints_params_size
    check (pg_column_size(params) <= 8192),
  constraint widget_api_endpoints_steps_size
    check (pg_column_size(steps) <= 32768),
  constraint widget_api_endpoints_summary_len
    check (summary is null or char_length(summary) <= 500)
);

create index if not exists widget_api_endpoints_lineage_idx
  on public.widget_api_endpoints (lineage_id);

-- ---------------------------------------------------------------------------
-- The widget's own records — what its POST endpoints store and its GET
-- endpoints read back. This is the write path, and it is the part of this
-- migration with no precedent to inherit safety from, so the bounds are
-- explicit and enforced in the RPC rather than trusted to callers.
--
-- Deliberately NOT a general database. One flat namespace per widget
-- (collection + key), a jsonb blob per row, no joins, no indexes the author can
-- define, no schema they can migrate. A widget that needs more than this needs
-- a real database, and ctx.data.query() already reaches one.
-- ---------------------------------------------------------------------------
create table if not exists public.widget_api_records (
  lineage_id  text not null references public.widget_apis (lineage_id) on delete cascade,
  collection  text not null,
  -- Author-chosen key for an upsert, or a generated id for an append.
  key         text not null,
  data        jsonb not null default '{}'::jsonb,
  -- WHO wrote it. Stamped by the executor from the authenticated session, never
  -- from the spec — so `mine` filters and any later moderation have something
  -- that cannot be forged by a handler that computes its own author field.
  -- Null for a write through a public endpoint, which is anonymous by design.
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  primary key (lineage_id, collection, key),

  constraint widget_api_records_collection_shape
    check (collection ~ '^[a-z0-9]([a-z0-9_-]{0,46}[a-z0-9])?$'),
  constraint widget_api_records_key_len
    check (char_length(key) between 1 and 128),
  constraint widget_api_records_data_shape
    check (jsonb_typeof(data) = 'object'),
  -- MAX_RECORD_BYTES in app/widgets/apiSpec.ts.
  constraint widget_api_records_data_size
    check (pg_column_size(data) <= 16384)
);

create index if not exists widget_api_records_read_idx
  on public.widget_api_records (lineage_id, collection, updated_at desc);
-- Supports `mine`: a caller reading back their own submissions.
create index if not exists widget_api_records_author_idx
  on public.widget_api_records (lineage_id, collection, created_by)
  where created_by is not null;

/** Rows one widget may hold across all its collections. The storage ceiling: a
 *  public POST endpoint is an open invitation, and without this the invitation
 *  is unbounded. Reaching it fails the write rather than evicting, because
 *  silently dropping the oldest row is a data-loss policy nobody chose. */
create table if not exists public.widget_api_quota (
  lineage_id  text primary key references public.widget_apis (lineage_id) on delete cascade,
  record_count integer not null default 0,
  constraint widget_api_quota_count_check check (record_count >= 0)
);

-- ---------------------------------------------------------------------------
-- Response cache + refresh lease. Same shape and the same reasoning as
-- widget_data_cache (0132): concurrent readers serve stale rather than piling
-- onto the author's venue quota.
-- ---------------------------------------------------------------------------
create table if not exists public.widget_api_cache (
  endpoint_id   uuid not null references public.widget_api_endpoints (id) on delete cascade,
  -- Canonical 'k=v&k=v' of the validated inputs.
  param_key     text not null,
  payload       jsonb,
  error         text,
  fetched_at    timestamptz,
  refreshing_at timestamptz,
  hit_count     bigint not null default 0,

  primary key (endpoint_id, param_key),
  constraint widget_api_cache_param_key_len check (char_length(param_key) <= 512),
  constraint widget_api_cache_payload_size
    check (payload is null or pg_column_size(payload) <= 1048576)
);

-- ---------------------------------------------------------------------------
-- API tokens — how something that is not a browser authenticates.
--
-- The `user` tier has to be reachable from curl, another app, or a widget on a
-- different Nexow account, and a Supabase access token is not the instrument for
-- that: it is short-lived, it is the whole session, and it carries every
-- privilege the account has. A token here is narrow by construction — it can
-- only ever call widget API endpoints, it can be scoped to ONE widget, it is
-- revocable, and it can expire.
--
-- Stored as a SHA-256 hash, never the token. `prefix` is the first 12
-- characters, kept so the owner can recognise a token in a list and revoke the
-- right one; it is not enough to authenticate with.
-- ---------------------------------------------------------------------------
create table if not exists public.widget_api_tokens (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  name         text not null,
  -- hex(sha256(token)). Unique so a lookup is one index probe and a collision
  -- is impossible rather than merely unlikely.
  token_hash   text not null unique,
  prefix       text not null,
  -- Null = every widget this account can call. Set = this one lineage only.
  lineage_id   text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at   timestamptz,
  revoked_at   timestamptz,

  constraint widget_api_tokens_name_len check (char_length(name) between 1 and 80),
  constraint widget_api_tokens_hash_shape check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint widget_api_tokens_prefix_len check (char_length(prefix) between 4 and 24)
);

create index if not exists widget_api_tokens_owner_idx
  on public.widget_api_tokens (owner_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Predicates. Copied from 0132 rather than shared with it, for the reason 0132
-- gives for copying 0127: these are separate grants over the same vocabulary,
-- and one changing must not silently move the other.
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

create or replace function private.can_call_widget_api_audience(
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

create or replace function private.widget_apis_touch()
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

drop trigger if exists widget_apis_touch on public.widget_apis;
create trigger widget_apis_touch
  before update on public.widget_apis
  for each row execute procedure private.widget_apis_touch();

-- ---------------------------------------------------------------------------
-- RLS. The 0132 shape: no table is generally readable, config comes from
-- widget_api_info (which withholds `steps`), data moves through the Nitro route
-- on the service role, and every write is an RPC.
-- ---------------------------------------------------------------------------
alter table public.widget_apis          enable row level security;
alter table public.widget_api_endpoints enable row level security;
alter table public.widget_api_records   enable row level security;
alter table public.widget_api_quota     enable row level security;
alter table public.widget_api_cache     enable row level security;
alter table public.widget_api_tokens    enable row level security;

drop policy if exists "Owners read their widget apis" on public.widget_apis;
create policy "Owners read their widget apis"
  on public.widget_apis for select
  using ((select auth.uid()) = owner_id);

-- Deliberately no owner SELECT policy on widget_api_endpoints: `steps` names the
-- owner's connection ids, and while the owner may of course see their own
-- configuration, they should see it through widget_api_info like everyone else
-- so there is exactly one shape of that answer. The service role reads the row
-- to execute it.

drop policy if exists "Owners read their api tokens" on public.widget_api_tokens;
create policy "Owners read their api tokens"
  on public.widget_api_tokens for select
  using ((select auth.uid()) = owner_id);

grant select on table public.widget_apis to authenticated;
grant select on table public.widget_api_tokens to authenticated;
grant select, insert, update, delete on table public.widget_apis          to service_role;
grant select, insert, update, delete on table public.widget_api_endpoints to service_role;
grant select, insert, update, delete on table public.widget_api_records   to service_role;
grant select, insert, update, delete on table public.widget_api_quota     to service_role;
grant select, insert, update, delete on table public.widget_api_cache     to service_role;
grant select, insert, update, delete on table public.widget_api_tokens    to service_role;

-- ---------------------------------------------------------------------------
-- Auto-revoke on unlist. Unlisting is the retraction path for a listing (there
-- is deliberately no delete policy on marketplace_assets), so it retracts the
-- API the listing was serving too. Mirrors widget_data_feed_follow_unlist (0132).
-- ---------------------------------------------------------------------------
create or replace function private.widget_api_follow_unlist()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.unlisted is distinct from old.unlisted and new.lineage_id is not null then
    update public.widget_apis
       set enabled = not new.unlisted
     where lineage_id = new.lineage_id
       and asset_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists widget_api_follow_unlist on public.marketplace_assets;
create trigger widget_api_follow_unlist
  after update of unlisted on public.marketplace_assets
  for each row execute procedure private.widget_api_follow_unlist();

-- ---------------------------------------------------------------------------
-- RPCs.
-- ---------------------------------------------------------------------------

/**
 * Publish (or replace) a widget's API.
 *
 * Only the ORIGINATOR of the lineage may call it, verified server-side against
 * marketplace_assets via 0127's private.widget_lineage_originator — never from a
 * client's claim about which lineage it holds (0106-0112). The endpoint set is
 * replaced WHOLESALE so an endpoint dropped from a republish stops serving;
 * records survive, because they are the widget's data and not part of its
 * contract.
 *
 * p_endpoints: [{ controller, name, method, auth, audience, audienceTag,
 *                 summary, params, steps, respond, ttlSeconds }, …]
 *
 * The shape of `steps` is NOT re-derived here — validateApiSpec() in
 * app/widgets/apiSpec.ts owns that, and the CHECK constraints above are the
 * backstop. What this function owns is the part a client must not be trusted
 * with: who may publish, how many endpoints, and that the slug is free.
 */
create or replace function public.publish_widget_api(
  p_lineage     text,
  p_asset_id    uuid default null,
  p_slug        text default null,
  p_title       text default null,
  p_description text default null,
  p_minimum_auth text default 'public',
  p_spec        jsonb default '{}'::jsonb,
  p_endpoints   jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_slug    text := lower(nullif(btrim(coalesce(p_slug, '')), ''));
  v_min     text := coalesce(nullif(btrim(coalesce(p_minimum_auth, '')), ''), 'public');
  v_item    jsonb;
  v_count   integer := 0;
  v_taken   uuid;
begin
  if v_uid is null then
    raise exception 'sign in to publish an API' using errcode = '42501';
  end if;
  if v_lineage is null then
    raise exception 'unknown widget' using errcode = '22023';
  end if;
  if private.widget_lineage_originator(v_lineage) is distinct from v_uid then
    raise exception 'only the author of this widget can publish its API'
      using errcode = '42501';
  end if;
  if v_min not in ('public', 'user', 'owner') then
    raise exception 'unknown access level %', v_min using errcode = '22023';
  end if;
  if jsonb_typeof(p_endpoints) <> 'array' then
    raise exception 'endpoints must be a list' using errcode = '22023';
  end if;
  -- MAX_ENDPOINTS in app/widgets/apiSpec.ts.
  if jsonb_array_length(p_endpoints) > 32 then
    raise exception 'a widget can publish at most 32 endpoints' using errcode = '22023';
  end if;

  -- Default the slug to the widget's short lineage id — the same 7-character
  -- spelling shortLineageId() uses, so the URL a widget gets for free is the
  -- serial number its version chips already show.
  if v_slug is null then
    v_slug := substr(replace(v_lineage, '-', ''), 1, 7);
  end if;
  if v_slug !~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$' then
    raise exception 'that API name cannot appear in a URL' using errcode = '22023';
  end if;

  -- The slug namespace is per-owner. Report the collision rather than silently
  -- serving someone else's widget from the URL the author just chose.
  select a.lineage_id into v_taken
    from public.widget_apis a
   where a.owner_id = v_uid and a.slug = v_slug and a.lineage_id <> v_lineage;
  if v_taken is not null then
    raise exception 'you already have an API called %', v_slug using errcode = '23505';
  end if;

  insert into public.widget_apis as a
    (lineage_id, owner_id, asset_id, slug, enabled, title, description, minimum_auth, spec)
  values
    (v_lineage, v_uid, p_asset_id, v_slug, true, p_title, p_description, v_min,
     case when jsonb_typeof(p_spec) = 'object' then p_spec else '{}'::jsonb end)
  on conflict (lineage_id) do update
    set asset_id     = excluded.asset_id,
        slug         = excluded.slug,
        enabled      = true,
        title        = excluded.title,
        description  = excluded.description,
        minimum_auth = excluded.minimum_auth,
        spec         = excluded.spec
    where a.owner_id = v_uid;

  -- Wholesale replace. The cache cascades with the endpoint rows; records do
  -- not, because they belong to the widget rather than to this publication.
  delete from public.widget_api_endpoints where lineage_id = v_lineage;

  for v_item in select * from jsonb_array_elements(p_endpoints) loop
    insert into public.widget_api_endpoints
      (lineage_id, controller, name, method, auth, audience, audience_tag,
       summary, params, steps, respond, ttl_seconds)
    values (
      v_lineage,
      lower(btrim(coalesce(v_item ->> 'controller', ''))),
      lower(btrim(coalesce(v_item ->> 'name', ''))),
      upper(btrim(coalesce(v_item ->> 'method', 'GET'))),
      coalesce(nullif(btrim(coalesce(v_item ->> 'auth', '')), ''), 'owner'),
      coalesce(nullif(btrim(coalesce(v_item ->> 'audience', '')), ''), 'everyone'),
      nullif(btrim(coalesce(v_item ->> 'audienceTag', '')), ''),
      nullif(btrim(coalesce(v_item ->> 'summary', '')), ''),
      case when jsonb_typeof(v_item -> 'params') = 'array'
           then v_item -> 'params' else '[]'::jsonb end,
      case when jsonb_typeof(v_item -> 'steps') = 'array'
           then v_item -> 'steps' else '[]'::jsonb end,
      nullif(btrim(coalesce(v_item ->> 'respond', '')), ''),
      -- An absent tier defaults to `owner`, and an absent ttl to 0: every
      -- default in this function is the CLOSED one, so a malformed endpoint
      -- fails shut rather than publishing itself to the world.
      coalesce((v_item ->> 'ttlSeconds')::integer, 0)
    );
    v_count := v_count + 1;
  end loop;

  insert into public.widget_api_quota (lineage_id) values (v_lineage)
    on conflict (lineage_id) do nothing;

  return jsonb_build_object(
    'lineageId', v_lineage,
    'slug', v_slug,
    'endpoints', v_count
  );
end;
$$;

grant execute on function public.publish_widget_api(text, uuid, text, text, text, text, jsonb, jsonb)
  to authenticated;

/**
 * The API's public face: what it is, and what the caller may call.
 *
 * jsonb rather than a row set (the 0081 lesson) so the owner-private parts can
 * be withheld from the same function that serves everyone: `steps` never
 * travels at all — it names the owner's connection ids — and `audienceTag` only
 * travels to the owner. This is what the API tab renders, what the docs page
 * renders, and what ctx.api uses to know which endpoints exist.
 */
create or replace function public.widget_api_info(p_lineage text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_api     public.widget_apis;
  v_owner   boolean := false;
begin
  if v_lineage is null then
    return jsonb_build_object('enabled', false, 'endpoints', '[]'::jsonb);
  end if;

  select a.* into v_api from public.widget_apis a where a.lineage_id = v_lineage;
  if not found or not v_api.enabled then
    return jsonb_build_object('enabled', false, 'endpoints', '[]'::jsonb);
  end if;
  v_owner := v_uid is not null and v_uid = v_api.owner_id;

  return jsonb_build_object(
    'enabled', true,
    'lineageId', v_api.lineage_id,
    'slug', v_api.slug,
    'title', v_api.title,
    'description', v_api.description,
    'minimumAuth', v_api.minimum_auth,
    'isOwner', v_owner,
    'ownerId', v_api.owner_id,
    'ownerUsername', (select p.username from public.profiles p where p.id = v_api.owner_id),
    'endpoints', coalesce((
      select jsonb_agg(jsonb_build_object(
        'controller', e.controller,
        'name', e.name,
        'method', e.method,
        'auth', e.auth,
        'audience', e.audience,
        -- An owner-private label (0105): it must not leak to a non-owner, who
        -- would learn the names of the author's private friend groups.
        'audienceTag', case when v_owner then e.audience_tag else null end,
        'summary', e.summary,
        'params', e.params,
        'ttlSeconds', e.ttl_seconds,
        -- Enough for the console to say what an endpoint DOES without handing
        -- anyone the handler: which venues it reads, and whether it writes.
        'usesVenues', coalesce((
          select jsonb_agg(distinct s ->> 'venue')
          from jsonb_array_elements(e.steps) as s
          where s ->> 'op' = 'venue'
        ), '[]'::jsonb),
        'writes', exists (
          select 1 from jsonb_array_elements(e.steps) as s
          where s ->> 'op' in ('records.put', 'records.delete')
        )
      ) order by e.controller, e.name)
      from public.widget_api_endpoints e where e.lineage_id = v_lineage
    ), '[]'::jsonb)
  );
end;
$$;

grant execute on function public.widget_api_info(text) to anon, authenticated;

/**
 * Everything the Nitro route needs to serve one request, in one round trip.
 *
 * Resolving username -> owner -> api -> endpoint as four separate selects is
 * four chances to write the filter wrong, and the service role bypasses RLS, so
 * an explicit filter IS the privacy boundary here (0132's note). Doing it once,
 * in SQL, means the join is stated once.
 *
 * Returns null when anything in the chain is missing or disabled — the route
 * turns that into a 404 without distinguishing which link broke.
 *
 * service_role only: it returns `steps`, which names the owner's connections.
 */
create or replace function public.resolve_widget_api_endpoint(
  p_username   text,
  p_slug       text,
  p_controller text,
  p_endpoint   text
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'endpointId', e.id,
    'lineageId', a.lineage_id,
    'ownerId', a.owner_id,
    'slug', a.slug,
    'minimumAuth', a.minimum_auth,
    'controller', e.controller,
    'name', e.name,
    'method', e.method,
    'auth', e.auth,
    'audience', e.audience,
    'audienceTag', e.audience_tag,
    'params', e.params,
    'steps', e.steps,
    'respond', e.respond,
    'ttlSeconds', e.ttl_seconds
  )
  from public.profiles p
  join public.widget_apis a on a.owner_id = p.id and a.slug = p_slug and a.enabled
  join public.widget_api_endpoints e
    on e.lineage_id = a.lineage_id
   and e.controller = p_controller
   and e.name = p_endpoint
  where lower(p.username) = lower(p_username)
  limit 1;
$$;

revoke all on function public.resolve_widget_api_endpoint(text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.resolve_widget_api_endpoint(text, text, text, text)
  to service_role;

/**
 * The audience gate, evaluated for an ARBITRARY viewer.
 *
 * The route authenticates the caller itself (a session cookie, a bearer JWT, or
 * an API token) and then asks this — so, exactly as in 0132, it cannot use
 * auth.uid() and needs a service-role wrapper that takes the viewer explicitly.
 * p_viewer null means anonymous, which only an 'everyone' audience admits.
 */
create or replace function public.can_call_widget_api(
  p_lineage  text,
  p_viewer   uuid,
  p_auth     text,
  p_audience text,
  p_tag      text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_owner uuid;
begin
  select a.owner_id into v_owner
    from public.widget_apis a
   where a.lineage_id = p_lineage and a.enabled;
  if not found then
    return false;
  end if;

  -- The tier decides first, and the tiers are ordered: an owner passes every
  -- gate below their own, and nobody else reaches the owner tier.
  if p_auth = 'owner' then
    return p_viewer is not null and p_viewer = v_owner;
  end if;
  if p_auth = 'user' then
    if p_viewer is null then
      return false;
    end if;
    return private.can_call_widget_api_audience(p_viewer, v_owner, p_audience, p_tag);
  end if;
  if p_auth = 'public' then
    -- Even a public endpoint honours a block: someone the author blocked is not
    -- entitled to keep reading their data through a URL.
    return p_viewer is null or p_viewer = v_owner or not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = p_viewer and b.blocked_id = v_owner)
         or (b.blocker_id = v_owner and b.blocked_id = p_viewer)
    );
  end if;
  return false;
end;
$$;

revoke all on function public.can_call_widget_api(text, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.can_call_widget_api(text, uuid, text, text, text) to service_role;

/**
 * Take the refresh lease for one (endpoint, params). Verbatim in shape from
 * take_widget_data_lease (0132), and for the same reason: the decision and the
 * claim must be ONE statement, or two concurrent misses both call the venue.
 */
create or replace function public.take_widget_api_lease(
  p_endpoint_id   uuid,
  p_param_key     text,
  p_ttl_seconds   integer,
  p_lease_seconds integer default 60,
  p_max_rows      integer default 500
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claimed boolean := false;
  v_rows    integer;
begin
  -- BOUND THE CACHE. One row per (endpoint, distinct inputs), and an endpoint
  -- with an un-enumerated string parameter has unboundedly many distinct
  -- inputs: a single caller at the route's own per-IP ceiling can mint ~170k
  -- rows a day, each holding up to 1 MB of whatever the upstream returned.
  -- Nothing else in this schema evicts them.
  --
  -- Evicting the LEAST RECENTLY FETCHED rather than the least hit: hit_count
  -- rewards whatever was popular once and would pin a stale row forever, while
  -- an endpoint's live traffic is exactly the set that keeps being refreshed.
  -- Trimmed only when a row is about to be ADDED, which is the only moment the
  -- table can grow, and in one bounded statement so this stays cheap on the
  -- request path (the prune_rate_limits precedent, migration 0100).
  if not exists (
    select 1 from public.widget_api_cache c
     where c.endpoint_id = p_endpoint_id and c.param_key = p_param_key
  ) then
    select count(*) into v_rows
      from public.widget_api_cache c where c.endpoint_id = p_endpoint_id;
    if v_rows >= greatest(p_max_rows, 1) then
      delete from public.widget_api_cache c
       where c.ctid in (
         select c2.ctid from public.widget_api_cache c2
          where c2.endpoint_id = p_endpoint_id
          order by coalesce(c2.fetched_at, 'epoch'::timestamptz) asc
          limit greatest(1, (v_rows - p_max_rows) + 1)
       );
    end if;
  end if;

  insert into public.widget_api_cache as c (endpoint_id, param_key, refreshing_at)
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

revoke all on function public.take_widget_api_lease(uuid, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.take_widget_api_lease(uuid, text, integer, integer, integer) to service_role;

/**
 * Write one record, enforcing the storage ceiling atomically.
 *
 * The quota check and the insert are one statement chain inside one function so
 * two concurrent writes cannot both read "999 rows" and both insert. An UPDATE
 * of an existing key does not consume quota — only a genuinely new row does,
 * which is what makes an upsert-keyed widget (a poll, a scoreboard) bounded by
 * its key space rather than by its traffic.
 *
 * `p_by` is passed by the executor from the authenticated session; a handler
 * cannot supply it. Null is an anonymous write through a public endpoint.
 */
create or replace function public.widget_api_record_put(
  p_lineage    text,
  p_collection text,
  p_key        text,
  p_data       jsonb,
  p_by         uuid,
  p_max_rows   integer default 10000
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing boolean;
  v_owner_of uuid;
  v_count    integer;
  v_widget_owner uuid;
begin
  if jsonb_typeof(p_data) <> 'object' then
    raise exception 'record data must be an object' using errcode = '22023';
  end if;

  select true, r.created_by into v_existing, v_owner_of
    from public.widget_api_records r
   where r.lineage_id = p_lineage and r.collection = p_collection and r.key = p_key;
  v_existing := coalesce(v_existing, false);

  -- WHO MAY OVERWRITE AN EXISTING ROW. Only the account that wrote it, or the
  -- widget's owner. Without this the upsert arm updates unconditionally, and a
  -- public POST endpoint whose key comes from the request lets anyone rewrite
  -- anyone else's entry — a leaderboard or a waitlist edited one key at a time,
  -- with created_by still naming the original writer.
  --
  -- This is deliberately UNLIKE widget_room_items (0127), where any audience
  -- member may write any key: that is a shared board two people play on
  -- together, and its writers are always authenticated members of a known
  -- audience. Here a writer can be an anonymous stranger.
  --
  -- An anonymous row (created_by null) is unreachable by anyone but the widget
  -- owner, because the executor refuses to let an anonymous caller name a key at
  -- all — so such rows only ever have server-minted uuid keys.
  if v_existing then
    select a.owner_id into v_widget_owner
      from public.widget_apis a where a.lineage_id = p_lineage;
    if not (v_owner_of is not distinct from p_by and p_by is not null)
       and (p_by is null or p_by is distinct from v_widget_owner) then
      raise exception 'that record belongs to someone else' using errcode = '42501';
    end if;
  end if;

  if not v_existing then
    -- Lock the quota row so the count we read is the count we write against.
    select q.record_count into v_count
      from public.widget_api_quota q
     where q.lineage_id = p_lineage
       for update;
    if not found then
      insert into public.widget_api_quota (lineage_id, record_count)
      values (p_lineage, 0)
      on conflict (lineage_id) do nothing;
      v_count := 0;
    end if;
    if v_count >= greatest(p_max_rows, 1) then
      raise exception 'this widget has stored as much as it may'
        using errcode = '53100';
    end if;
  end if;

  insert into public.widget_api_records as r
    (lineage_id, collection, key, data, created_by)
  values (p_lineage, p_collection, p_key, p_data, p_by)
  on conflict (lineage_id, collection, key) do update
    set data = excluded.data,
        updated_at = now()
    -- created_by is NOT updated: the row keeps its original author even when the
    -- widget's owner edits it, so provenance records who wrote the data rather
    -- than who last touched it.
    where r.lineage_id = p_lineage;

  if not v_existing then
    update public.widget_api_quota
       set record_count = record_count + 1
     where lineage_id = p_lineage;
  end if;

  return jsonb_build_object('key', p_key, 'created', not v_existing);
end;
$$;

revoke all on function public.widget_api_record_put(text, text, text, jsonb, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.widget_api_record_put(text, text, text, jsonb, uuid, integer)
  to service_role;

/** Delete one record and release its quota. Owner-tier endpoints only — that is
 *  enforced in app/widgets/apiSpec.ts at publish, and the executor only reaches
 *  this from a step that passed it. */
create or replace function public.widget_api_record_delete(
  p_lineage    text,
  p_collection text,
  p_key        text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  delete from public.widget_api_records
   where lineage_id = p_lineage and collection = p_collection and key = p_key;
  get diagnostics v_deleted = row_count;
  if v_deleted > 0 then
    update public.widget_api_quota
       set record_count = greatest(0, record_count - v_deleted)
     where lineage_id = p_lineage;
  end if;
  return v_deleted > 0;
end;
$$;

revoke all on function public.widget_api_record_delete(text, text, text)
  from public, anon, authenticated;
grant execute on function public.widget_api_record_delete(text, text, text) to service_role;

/** Best-effort hit counter for the author's own reporting. Never on the critical
 *  path — a failure here must not cost the caller their response. */
create or replace function public.bump_widget_api_hit(p_endpoint_id uuid, p_param_key text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.widget_api_cache
     set hit_count = hit_count + 1
   where endpoint_id = p_endpoint_id and param_key = p_param_key;
$$;

revoke all on function public.bump_widget_api_hit(uuid, text) from public, anon, authenticated;
grant execute on function public.bump_widget_api_hit(uuid, text) to service_role;

/**
 * Resolve an API token to the account it authenticates, or null.
 *
 * Takes the HASH, never the token: the plaintext stays in the request handler
 * and is never sent to the database, so it cannot appear in a query log. A
 * revoked or expired token resolves to null exactly like an unknown one — a
 * caller learns only that it did not work.
 */
create or replace function public.resolve_widget_api_token(p_hash text, p_lineage text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.widget_api_tokens;
begin
  select t.* into v_row
    from public.widget_api_tokens t
   where t.token_hash = p_hash
     and t.revoked_at is null
     and (t.expires_at is null or t.expires_at > now())
     -- A token scoped to one widget authenticates for that widget only.
     and (t.lineage_id is null or t.lineage_id = p_lineage);
  if not found then
    return null;
  end if;

  -- Last-used is a convenience for the owner's token list, not an audit log:
  -- written on the same statement path, and a failure to write it must never
  -- fail the call, so it is deliberately not in a sub-transaction.
  update public.widget_api_tokens
     set last_used_at = now()
   where id = v_row.id;

  return jsonb_build_object(
    'tokenId', v_row.id,
    'ownerId', v_row.owner_id,
    'username', (select p.username from public.profiles p where p.id = v_row.owner_id)
  );
end;
$$;

revoke all on function public.resolve_widget_api_token(text, text) from public, anon, authenticated;
grant execute on function public.resolve_widget_api_token(text, text) to service_role;

/**
 * Mint an API token. Returns only the ROW — the caller (the Nitro route) holds
 * the plaintext and shows it once. The database never sees it.
 */
create or replace function public.create_widget_api_token(
  p_name    text,
  p_hash    text,
  p_prefix  text,
  p_lineage text default null,
  p_expires timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id  uuid;
  v_n   integer;
begin
  if v_uid is null then
    raise exception 'sign in' using errcode = '42501';
  end if;
  select count(*) into v_n from public.widget_api_tokens t
    where t.owner_id = v_uid and t.revoked_at is null;
  if v_n >= 20 then
    raise exception 'you already have 20 active tokens' using errcode = '22023';
  end if;
  -- A token scoped to a lineage must be scoped to one the caller owns, or it
  -- would be a token that names someone else's widget.
  if p_lineage is not null
     and private.widget_lineage_originator(p_lineage) is distinct from v_uid then
    raise exception 'that is not your widget' using errcode = '42501';
  end if;

  insert into public.widget_api_tokens (owner_id, name, token_hash, prefix, lineage_id, expires_at)
  values (v_uid, p_name, p_hash, p_prefix, p_lineage, p_expires)
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'prefix', p_prefix);
end;
$$;

grant execute on function public.create_widget_api_token(text, text, text, text, timestamptz)
  to authenticated;

/** Revoke a token. Kept (not deleted) so the owner's list can still show that it
 *  existed and when it was last used. */
create or replace function public.revoke_widget_api_token(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    return false;
  end if;
  update public.widget_api_tokens
     set revoked_at = now()
   where id = p_id and owner_id = v_uid and revoked_at is null;
  return found;
end;
$$;

grant execute on function public.revoke_widget_api_token(uuid) to authenticated;

/** Retract a whole API without republishing the widget. Owner only. Endpoints
 *  and records are kept, so re-enabling restores the service rather than
 *  resurrecting an empty one. */
create or replace function public.disable_widget_api(p_lineage text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'sign in' using errcode = '42501';
  end if;
  update public.widget_apis
     set enabled = false
   where lineage_id = p_lineage and owner_id = v_uid;
  if not found then
    return jsonb_build_object('disabled', false);
  end if;
  return jsonb_build_object('disabled', true);
end;
$$;

grant execute on function public.disable_widget_api(text) to authenticated;
