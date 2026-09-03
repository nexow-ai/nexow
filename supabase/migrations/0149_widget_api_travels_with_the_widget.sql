-- ---------------------------------------------------------------------------------
-- The widget's declared API travels with the widget.
--
-- 0148 gave a widget an API: controllers and endpoints, published as rows the Nitro
-- executor replays under the author's own vaulted credentials. That made the API a
-- property of an ACCOUNT. This migration makes the SPEC a property of the WIDGET —
-- the part that can be handed to someone else.
--
-- The distinction is the whole design, so it is worth stating plainly:
--
--   * the SPEC is a document. It says "there is a `quotes` controller with a `latest`
--     endpoint, GET, public, that reads OANDA and reshapes the result". It is inert.
--   * the API is a set of rows in widget_api_endpoints, written by planApiPublish
--     from the publishing account's own connections, and served at that account's
--     username. It is live.
--
-- Publishing a widget hands over the first and not the second. An installed copy
-- shows the spec in its API tab as a DRAFT it may edit and publish under its own
-- holder's name; until they do, nothing they hold serves anything. Their copy's
-- lineage still resolves the AUTHOR's live endpoints, exactly as before — which is
-- what makes a hybrid widget work at all for someone who holds no key at the venue.
--
-- WHY THE SPEC NEEDS A SANITIZER OF ITS OWN
--
-- `sanitize_widget_artifact` is a whitelist built with jsonb_build_object, so an
-- `api` key on an incoming payload was simply not copied — the client-side half of
-- this feature was inert end to end. Adding the key is not enough, because 0137's
-- fourth point is that the sanitizer is the boundary a direct INSERT cannot walk
-- around: whatever this function copies is what a hostile client gets to store on a
-- public row and hand to every installer.
--
-- So `sanitize_widget_api` enforces the three things that actually matter for a
-- document that is stored and echoed:
--
--   1. `connection` NEVER TRAVELS. A venue step's connection id names a row in the
--      author's vault. app/widgets/apiPublish.ts strips it on the way out, but a
--      claim the client makes about the author's privacy must not depend on the
--      client, so every step is stripped again here. This is the same refusal
--      dataSignature.ts makes when it keeps connectionId out of a feed URL.
--   2. THE DOCUMENT IS BOUNDED, to the numbers app/widgets/apiSpec.ts declares:
--      8 controllers, 12 endpoints per controller, 32 endpoints in total, 12 steps
--      and 16 params per endpoint. A spec that has to be truncated to fit is not
--      trimmed, it is DROPPED — see the whole-tree rule below.
--   3. THE STRUCTURE IS REBUILT field by field — spec, controllers, endpoints and
--      their scalars — so an unknown key cannot ride along inside the shape.
--
-- WHAT IS NOT REBUILT, AND WHY THAT IS THE RIGHT CALL
--
-- `steps` and `params` are carried as type-checked, size-bounded, connection-stripped
-- JSON rather than re-derived member by member. That is a deliberate limit, and it
-- follows `sanitize_bot_payload` (0074), which carries a processor's `params` and a
-- signal's `payload` the same way and for the same reason: the vocabulary inside
-- belongs to another layer. Re-deriving six step kinds, eighteen transform ops and
-- the ref grammar here would fork a 1300-line TypeScript contract into SQL that must
-- be edited in lockstep forever — and the copy would drift, which is a worse failure
-- than the one it guards against.
--
-- It is safe to stop here because THIS DOCUMENT NEVER EXECUTES. Nothing reads a
-- step out of an artifact and runs it. The only path from a spec to a running
-- endpoint is planApiPublish → widget_api_endpoints, and that path re-validates the
-- whole spec client-side (validateApiSpec) and again against the CHECK constraints
-- 0148 put on the rows, at the one moment it can matter: when the person now holding
-- the widget publishes it as their own. A forged step in a payload is a forged step
-- in a draft — it reaches an executor only by passing every gate a hand-written one
-- would have to pass.
--
-- A CAP DROPS THE ENDPOINT WHOLE
--
-- Like sanitize_widget_files (0146), every bound here discards the whole unit rather
-- than trimming it. An endpoint missing its fourth step is not a smaller endpoint,
-- it is a handler that does something its author never wrote — and it would fail
-- somewhere in the middle of a request, with an error nobody could trace back to
-- this function. An endpoint that trips any bound is dropped; a spec left with no
-- endpoints is null, and carries no key at all.
--
-- A COMPILED PUBLISH CARRIES NO API AT ALL
--
-- An author who publishes `compiled` is withholding their source, and a spec is
-- authored design of exactly that kind: the endpoint list alone says what the widget
-- does in enough detail to reimplement it.
--
-- The tempting halfway house — carry the contract, drop the handlers — argues that
-- those URLs are already callable, so naming them reveals nothing. That argument
-- holds only for a spec that has actually been PUBLISHED, and this function cannot
-- tell the difference: a widget's `api` is a draft until planApiPublish writes rows
-- for it, and a draft's contract is private design that no stranger could otherwise
-- discover. Since the one case the code cannot distinguish is the one where the
-- halfway house leaks, `compiled` drops the spec whole. It is also the rule
-- docs/widget-apis.md states, and the two must not disagree.
--
-- SCOPE. Widget artifacts only. `sanitize_asset_widget` — a widget PLACED on a
-- published screen or workspace — is untouched: that payload is a placement (geometry
-- and runnable code), it carries no `meta` or `chat` either, and the client never
-- writes an `api` into one. Publishing a screen that contains an API widget carries
-- no spec today, and this migration does not change that.
-- ---------------------------------------------------------------------------------

create or replace function public.sanitize_widget_api(p_api jsonb)
returns jsonb
language sql
immutable
as $$
  with controllers as (
    select
      c.value as controller,
      c.ord as cord
    from jsonb_array_elements(
      case when jsonb_typeof(p_api -> 'controllers') = 'array' then p_api -> 'controllers' else '[]'::jsonb end
    ) with ordinality as c(value, ord)
    where jsonb_typeof(c.value) = 'object'
      -- A controller is a URL segment. Same grammar as apiSpec.ts's NAME_RE, so a
      -- name this refuses is one the client would have refused to build.
      and (c.value ->> 'name') ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'
    order by c.ord
    limit 8
  ),
  -- Every endpoint of every kept controller, flattened once so both the per-controller
  -- cap and the TOTAL cap can be applied as window functions over the same ordering.
  -- The total is the bound that matters: without it a hostile spec would put all 96 of
  -- its endpoints behind a single controller.
  endpoints as (
    select
      c.cord,
      e.value as endpoint,
      e.ord as eord,
      row_number() over (partition by c.cord order by e.ord) as in_controller,
      row_number() over (order by c.cord, e.ord) as overall
    from controllers c
    cross join lateral jsonb_array_elements(
      case
        when jsonb_typeof(c.controller -> 'endpoints') = 'array' then c.controller -> 'endpoints'
        else '[]'::jsonb
      end
    ) with ordinality as e(value, ord)
    where jsonb_typeof(e.value) = 'object'
      and (e.value ->> 'name') ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'
      and (e.value ->> 'method') in ('GET', 'POST')
      and (e.value ->> 'auth') in ('public', 'user', 'owner')
  ),
  -- The handler, stripped and bounded. Null when this endpoint may not carry one:
  -- either the payload is compiled, or the steps failed a bound and the endpoint is
  -- about to be dropped whole.
  built as (
    select
      e.cord,
      e.eord,
      e.endpoint,
      s.steps,
      p.params
    from endpoints e
    cross join lateral (
      select case
        when jsonb_typeof(e.endpoint -> 'steps') <> 'array' then null
        else (
          select case
            -- No steps is no handler, and 12 is MAX_STEPS. Either way this endpoint
            -- does not survive; see the whole-unit rule in the header.
            when count(*) = 0 or count(*) > 12 then null
            -- One step may legitimately hold a 4096-character literal (MAX_LITERAL_CHARS)
            -- plus its structure. Well past that is not a step this app wrote.
            when max(length(st.step::text)) > 16384 then null
            else jsonb_agg(st.step order by st.ord)
          end
          from (
            select
              -- The one field that must not travel, removed at the only depth the
              -- contract allows it to appear.
              (t.value - 'connection') as step,
              t.ord as ord
            from jsonb_array_elements(e.endpoint -> 'steps') with ordinality as t(value, ord)
            where jsonb_typeof(t.value) = 'object'
              and jsonb_typeof(t.value -> 'op') = 'string'
            order by t.ord
            -- Bounds the work on a hostile array; anything past MAX_STEPS is rejected
            -- by the count above regardless.
            limit 64
          ) st
        )
      end as steps
    ) s
    cross join lateral (
      select case
        when jsonb_typeof(e.endpoint -> 'params') <> 'array' then null
        else (
          select case
            when count(*) = 0 then null
            -- MAX_PARAMS. A spec asking for more is malformed rather than truncatable.
            when count(*) > 16 then null
            when max(length(pr.param::text)) > 8192 then null
            else jsonb_agg(pr.param order by pr.ord)
          end
          from (
            select t.value as param, t.ord as ord
            from jsonb_array_elements(e.endpoint -> 'params') with ordinality as t(value, ord)
            where jsonb_typeof(t.value) = 'object'
              and (t.value ->> 'name') ~ '^[A-Za-z_][A-Za-z0-9_]{0,31}$'
              and (t.value ->> 'type') in ('string', 'number', 'boolean')
            order by t.ord
            limit 64
          ) pr
        )
      end as params
    ) p
    where e.in_controller <= 12
      and e.overall <= 32
      -- An endpoint whose steps tripped a bound is dropped here, whole.
      and s.steps is not null
  ),
  shaped as (
    select
      b.cord,
      jsonb_strip_nulls(jsonb_build_object(
        'name', b.endpoint ->> 'name',
        'method', b.endpoint ->> 'method',
        'auth', b.endpoint ->> 'auth',
        -- Only meaningful with auth 'user', but echoed as written: effectiveAuth() is
        -- what decides, and it reads the tier, not this.
        'audience', case
          when b.endpoint ->> 'audience' in ('everyone', 'followers', 'friends', 'friend_tag')
            then b.endpoint ->> 'audience'
          else null
        end,
        'audienceTag', nullif(left(coalesce(b.endpoint ->> 'audienceTag', ''), 24), ''),
        'summary', nullif(left(coalesce(b.endpoint ->> 'summary', ''), 280), ''),
        'description', nullif(left(coalesce(b.endpoint ->> 'description', ''), 1000), ''),
        'respond', nullif(left(coalesce(b.endpoint ->> 'respond', ''), 64), ''),
        'ttlSeconds', case
          when jsonb_typeof(b.endpoint -> 'ttlSeconds') = 'number'
            -- Via numeric: jsonb allows 1.5 here, and casting that text straight to
            -- bigint raises inside an immutable function the publish trigger calls.
            then least(greatest((b.endpoint ->> 'ttlSeconds')::numeric::bigint, 0), 86400)
          else null
        end,
        'params', b.params,
        'steps', b.steps
      )) as endpoint,
      b.eord
    from built b
  ),
  grouped as (
    select
      c.cord,
      jsonb_strip_nulls(jsonb_build_object(
        'name', c.controller ->> 'name',
        'summary', nullif(left(coalesce(c.controller ->> 'summary', ''), 280), '')
      )) || jsonb_build_object('endpoints', s.endpoints) as controller
    from controllers c
    cross join lateral (
      select jsonb_agg(sh.endpoint order by sh.eord) as endpoints
      from shaped sh
      where sh.cord = c.cord
    ) s
    -- A controller every one of whose endpoints was dropped is not an empty
    -- controller, it is nothing. It does not travel.
    where s.endpoints is not null
  )
  select case
    when p_api is null or jsonb_typeof(p_api) <> 'object' then null
    else (
      select case
        when count(*) = 0 then null
        else jsonb_strip_nulls(jsonb_build_object(
          -- The contract version of the document's own shape. Pinned rather than
          -- echoed: this function knows how to read exactly one shape, and that is
          -- the one it just rebuilt.
          'version', 1,
          'slug', case
            when (p_api ->> 'slug') ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$' then p_api ->> 'slug'
            else null
          end,
          'title', nullif(left(coalesce(p_api ->> 'title', ''), 120), ''),
          'description', nullif(left(coalesce(p_api ->> 'description', ''), 1000), ''),
          'minimumAuth', case
            when (p_api ->> 'minimumAuth') in ('public', 'user', 'owner') then p_api ->> 'minimumAuth'
            else null
          end
        )) || jsonb_build_object('controllers', jsonb_agg(g.controller order by g.cord))
      end
      from grouped g
    )
  end;
$$;

comment on function public.sanitize_widget_api(jsonb) is
  'A published widget artifact''s declared API, as a DRAFT: structure rebuilt and bounded to app/widgets/apiSpec.ts''s limits, with every venue step''s `connection` removed. Never a live API — only planApiPublish writes endpoint rows. A compiled publish carries no spec at all; that gate is in sanitize_widget_artifact.';

-- ---------------------------------------------------------------------------------
-- The artifact sanitizer carries it.
--
-- Body redefined verbatim from 0146 (which was 0133's plus `files`) with one thing
-- added: the `api` key, merged at the end beside `chat`. Nothing else about this
-- function changes — it is reproduced in full because that is the only way to
-- change a `create or replace` body.
--
-- LANGUAGE sql resolves callees at CREATE time. This project's remote has 0146
-- recorded as applied but public.sanitize_widget_files is absent (SQLSTATE 42883
-- on the first apply of this file). Restate the helper verbatim from 0146 so the
-- body below can compile; CREATE OR REPLACE is a no-op when it is already there.
-- ---------------------------------------------------------------------------------

create or replace function public.sanitize_widget_files(p_files jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_files is null or jsonb_typeof(p_files) <> 'array' then null
    else (
      select case
        when count(*) < 2 then null
        when count(*) > 32 then null
        when max(length(f.code)) > 100000 then null
        when coalesce(sum(length(f.code)), 0) > 300000 then null
        when not bool_or(f.path = 'index.js') then null
        else jsonb_agg(jsonb_build_object('path', f.path, 'code', f.code) order by f.ord)
      end
      from (
        select distinct on (c.path) c.path, c.code, c.ord
        from (
          select
            e.value ->> 'path' as path,
            e.value ->> 'code' as code,
            e.ord as ord
          from jsonb_array_elements(p_files) with ordinality as e(value, ord)
          where jsonb_typeof(e.value) = 'object'
            and jsonb_typeof(e.value -> 'path') = 'string'
            and jsonb_typeof(e.value -> 'code') = 'string'
            and length(e.value ->> 'path') between 1 and 120
            and (e.value ->> 'path') ~ '^[A-Za-z0-9._/-]+$'
            and (e.value ->> 'path') !~ '^/'
            and (e.value ->> 'path') !~ '/$'
            and (e.value ->> 'path') !~ '//'
            and (e.value ->> 'path') !~ '(^|/)\.\.?(/|$)'
            and array_length(string_to_array(e.value ->> 'path', '/'), 1) <= 5
            and (e.value ->> 'path') ~ '\.(js|json|css|md)$'
          order by e.ord
          limit 200
        ) c
        order by c.path, c.ord desc
      ) f
    )
  end;
$$;

comment on function public.sanitize_widget_files(jsonb) is
  'A published widget version''s file tree, rebuilt field-by-field under the same path/size rules as app/widgets/files.ts. Null for anything that is not a real (2+ file) tree.';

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
      -- A small downscaled JPEG data URL, captured client-side once at share/publish
      -- time — never live code, so it carries no disclosure risk and survives every
      -- visibility/scope choice below.
      'thumbnail', left(coalesce(p_artifact->>'thumbnail', ''), 200000),
      -- Public market candles the author's own run recorded, so a reader without
      -- their connectors still sees the widget alive. Numeric-only by
      -- construction — see sanitize_widget_demo (0133).
      'demo', public.sanitize_widget_demo(p_artifact -> 'demo'),
      -- Echoed, not consumed — see the header on idempotence. `compiled` collapses the
      -- other two, so what is echoed is the EFFECTIVE scope, never the contradictory
      -- pair a client may have sent.
      'scope', case
        when coalesce(p_artifact #> '{scope,compiled}', 'false'::jsonb) = 'true'::jsonb
          then jsonb_build_object('versions', 'latest', 'chat', false, 'compiled', true)
        else jsonb_build_object(
          'versions', case when p_artifact #>> '{scope,versions}' = 'all' then 'all' else 'latest' end,
          'chat', coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
        )
      end,
      -- The count means "commits this widget has had", which is what the card claims,
      -- and it is carried FORWARD so a second pass cannot rewrite a twelve-commit widget
      -- into a one-commit one. True for compiled too: publishing one version does not
      -- make the widget's past shorter, and the history below still records it.
      'versionCount', greatest(
        case
          when jsonb_typeof(p_artifact -> 'versions') = 'array' then jsonb_array_length(p_artifact -> 'versions')
          else 0
        end,
        jsonb_array_length(coalesce(public.sanitize_widget_history(p_artifact->'history'), '[]'::jsonb)),
        case
          when jsonb_typeof(p_artifact -> 'versionCount') = 'number' then (p_artifact ->> 'versionCount')::int
          else 0
        end
      ),
      'versions', case
        -- The whole rail, oldest first. Unreachable when compiled: the condition
        -- requires 'all' AND not compiled, so a payload asking for both gets one version.
        when p_artifact #>> '{scope,versions}' = 'all'
          and coalesce(p_artifact #> '{scope,compiled}', 'false'::jsonb) <> 'true'::jsonb
        then coalesce(
          (
            select jsonb_agg(
              jsonb_build_object(
                'id', av.value ->> 'id',
                'code', av.value ->> 'code',
                'createdAt', case
                  when jsonb_typeof(av.value -> 'createdAt') = 'number' then (av.value ->> 'createdAt')::bigint
                  else null
                end,
                'prompt', case
                  when coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
                    then left(coalesce(av.value ->> 'prompt', ''), 4000)
                  else ''
                end,
                'provenance', public.sanitize_widget_provenance(av.value -> 'provenance')
              )
              -- The tree, merged so a single-file version carries no `files` key at all
              -- (its stored bytes and content hash are unchanged) rather than a null.
              || jsonb_strip_nulls(jsonb_build_object('files', public.sanitize_widget_files(av.value -> 'files')))
              order by av.ord
            )
            from (
              select e.value as value, e.ord as ord
              from jsonb_array_elements(
                case
                  when jsonb_typeof(p_artifact -> 'versions') = 'array' then p_artifact -> 'versions'
                  else '[]'::jsonb
                end
              ) with ordinality as e(value, ord)
              where jsonb_typeof(e.value) = 'object'
                and coalesce(btrim(e.value ->> 'code'), '') <> ''
              order by e.ord desc
              limit 40
            ) av
          ),
          '[]'::jsonb
        )
        else coalesce(
          (
            select jsonb_build_array(
              jsonb_build_object(
                'id', av->>'id',
                'code', av->>'code',
                'createdAt', case
                  when jsonb_typeof(av->'createdAt') = 'number' then (av->>'createdAt')::bigint
                  else null
                end,
                -- The prompt is part of the conversation disclosure, so a compiled
                -- payload blanks it even if `chat` was left true alongside `compiled`.
                'prompt', case
                  when coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
                    and coalesce(p_artifact #> '{scope,compiled}', 'false'::jsonb) <> 'true'::jsonb
                    then left(coalesce(av ->> 'prompt', ''), 4000)
                  else ''
                end,
                'provenance', public.sanitize_widget_provenance(av->'provenance')
              )
              || jsonb_strip_nulls(jsonb_build_object('files', public.sanitize_widget_files(av -> 'files')))
            )
            from jsonb_array_elements(
              case
                when jsonb_typeof(p_artifact -> 'versions') = 'array' then p_artifact -> 'versions'
                else '[]'::jsonb
              end
            ) av
            where jsonb_typeof(av) = 'object'
              and av->>'id' = p_artifact->>'activeVersionId'
            limit 1
          ),
          '[]'::jsonb
        )
      end,
      -- Traceability survives every visibility. Withholding the source is not the same
      -- as withholding the credit, and the royalty chain reads these.
      'lineage', public.sanitize_widget_lineage(p_artifact->'lineage'),
      'history', public.sanitize_widget_history(p_artifact->'history'),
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
    -- Merged rather than named above, so a payload with no conversation carries no
    -- `chat` key at all instead of an explicit null. Compiled never reaches it.
    || case
      when coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
        and coalesce(p_artifact #> '{scope,compiled}', 'false'::jsonb) <> 'true'::jsonb
        and public.sanitize_widget_chat(p_artifact -> 'chat') is not null
        then jsonb_build_object('chat', public.sanitize_widget_chat(p_artifact -> 'chat'))
      else '{}'::jsonb
    end
    -- Merged, not named in the object above, so a widget that declares no API
    -- sanitizes to EXACTLY the bytes it did before this migration — no `api: null`
    -- key appears on the millions of rows that have never had one, and re-running
    -- the sanitizer over an already-sanitized payload is still a fixed point.
    --
    -- Gated on `compiled` exactly as `chat` is, and for the same reason: both are
    -- authored work an author who withheld their source did not agree to hand over.
    -- See the header.
    || case
      when coalesce(p_artifact #> '{scope,compiled}', 'false'::jsonb) <> 'true'::jsonb
        and public.sanitize_widget_api(p_artifact -> 'api') is not null
        then jsonb_build_object('api', public.sanitize_widget_api(p_artifact -> 'api'))
      else '{}'::jsonb
    end
  end;
$$;

comment on function public.sanitize_widget_artifact(jsonb) is
  'Publishable projection of a widget: title, the versions its scope admits (entry + validated file tree), lineage, commit history, discovery metadata, demo candles, an optional conversation, and the declared API as a connection-stripped draft. Prompts outside scope, spend, and vault ids never pass.';
