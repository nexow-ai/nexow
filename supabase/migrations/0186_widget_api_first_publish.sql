-- First publish of a widget's API, and a way for the server to do it.
--
-- publish_widget_api (0148) gated on private.widget_lineage_originator, which reads
-- marketplace_assets. A widget that was never listed has no row there, so its originator is
-- NULL, and `NULL is distinct from <uid>` is true: the RPC refused every first publish with
-- "only the author of this widget can publish its API", even for the widget's only holder.
-- An API could only exist on a widget already on the marketplace.
--
-- The rule now: a listed widget's API belongs to its listed author, as before. An unlisted
-- one may be published by someone holding it in their own user_docs, unless another account
-- has already published under that lineage. Lineage ids are unguessable until shared, and a
-- shared-and-listed lineage takes the first branch; the listed author also takes over any
-- row an unlisted holder published first.
--
-- The body moves to private.publish_widget_api_core(p_owner, …) so a finished background
-- build, which has no user JWT and so no auth.uid(), can publish through a wrapper only the
-- service role may call. The public signature does not change.
--
-- Everything else in the body is 0148's, unchanged: quotas, slug rules, wholesale replace.

create or replace function private.publish_widget_api_core(
  p_owner       uuid,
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
  v_uid     uuid := p_owner;
  v_origin  uuid;
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_slug    text := lower(nullif(btrim(coalesce(p_slug, '')), ''));
  v_min     text := coalesce(nullif(btrim(coalesce(p_minimum_auth, '')), ''), 'public');
  v_item    jsonb;
  v_count   integer := 0;
  v_taken   uuid;
begin
  if v_lineage is null then
    raise exception 'unknown widget' using errcode = '22023';
  end if;
  -- A listed widget has one author, on record. A widget never listed has none: its
  -- originator is NULL, which `is distinct from` read as "not you", so nobody could
  -- publish an API for a widget they had not first put on the marketplace. The claim
  -- there is holding it, and only until someone else has published under that lineage.
  v_origin := private.widget_lineage_originator(v_lineage);
  if v_origin is not null then
    if v_origin is distinct from v_uid then
      raise exception 'only the author of this widget can publish its API'
        using errcode = '42501';
    end if;
  else
    if not exists (
      select 1 from public.user_docs d
       where d.user_id = v_uid
         and d.collection = 'widget'
         and not d.deleted
         and d.data -> 'lineage' ->> 'id' = v_lineage
    ) then
      raise exception 'only the author of this widget can publish its API'
        using errcode = '42501';
    end if;
    -- Before the upsert below, whose delete of the endpoint rows is not conditional:
    -- a second holder must be refused here, or it would wipe the first one's API.
    if exists (select 1 from public.widget_apis a where a.lineage_id = v_lineage and a.owner_id <> v_uid) then
      raise exception 'only the author of this widget can publish its API'
        using errcode = '42501';
    end if;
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
        spec         = excluded.spec,
        -- The listed author outranks whoever first held the lineage unlisted.
        owner_id     = excluded.owner_id
    where a.owner_id = v_uid or v_origin = v_uid;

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

revoke all on function private.publish_widget_api_core(uuid, text, uuid, text, text, text, text, jsonb, jsonb) from public;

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
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'sign in to publish an API' using errcode = '42501';
  end if;
  return private.publish_widget_api_core(v_uid, p_lineage, p_asset_id, p_slug, p_title, p_description, p_minimum_auth, p_spec, p_endpoints);
end;
$$;

grant execute on function public.publish_widget_api(text, uuid, text, text, text, text, jsonb, jsonb) to authenticated;

-- A finished background build publishes on its author's behalf. Service role only: an
-- owner id taken from a caller is exactly what the whole check above exists to refuse.
create or replace function public.publish_widget_api_as(
  p_owner       uuid,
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
begin
  if p_owner is null then
    raise exception 'publishing needs an owner' using errcode = '22023';
  end if;
  return private.publish_widget_api_core(p_owner, p_lineage, p_asset_id, p_slug, p_title, p_description, p_minimum_auth, p_spec, p_endpoints);
end;
$$;

revoke all on function public.publish_widget_api_as(uuid, text, uuid, text, text, text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.publish_widget_api_as(uuid, text, uuid, text, text, text, text, jsonb, jsonb) to service_role;
