-- CARRYING A WIDGET'S DECLARED API THROUGH PUBLICATION.
--
-- 0148 gave a widget an HTTP API. This lets the DECLARATION travel with the
-- widget when it is published to the marketplace or shared to the community, so
-- a hybrid widget arrives whole: whoever installs it can see what it exposes,
-- and can publish their own version of it under their own username with their
-- own connections.
--
-- WHY THIS NEEDS A MIGRATION AT ALL. sanitize_widget_artifact (0065, last
-- rebuilt in 0146) is a WHITELIST: it rebuilds the payload key by key with
-- jsonb_build_object, so anything it does not name is dropped at rest. That is
-- the 0137 discipline — a new field is closed by default — and it means adding
-- `api` to the TypeScript artifact type accomplishes exactly nothing until it is
-- named here. A publish would silently strip it and the API tab of an installed
-- copy would be empty, with nothing anywhere reporting why.
--
-- WHAT MUST NOT TRAVEL, and why the server strips it rather than trusting the
-- client to: a venue step's `connection` names a row in the AUTHOR'S vault
-- (user_secrets 'connection:<id>'). app/widgets/apiPublish.ts strips it on the
-- way out, but that is a convenience, not a boundary — the payload is a client
-- claim, and the whole reason 0106-0112 exist is that client claims about
-- published widgets are not believed. Stripped again here, where it is a fact.
--
-- What travels is a SHAPE, never an entitlement. An installed copy resolves the
-- author's live endpoints through the lineage id it inherits (0148); publishing
-- this draft is a separate, explicit act by whoever now holds the widget.

-- ---------------------------------------------------------------------------
-- The spec sanitizer. Bounded the way every other artifact sanitizer is:
-- structure checked, sizes capped, unknown keys dropped.
-- ---------------------------------------------------------------------------

create or replace function public.sanitize_widget_api_step(p_step jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_step) <> 'object' then null
    -- The same six ops widget_api_endpoints_steps_shape (0148) accepts. A step
    -- this build does not recognise is dropped rather than passed through, so a
    -- payload cannot smuggle a future op into an older deployment's stored spec.
    when coalesce(p_step ->> 'op', '') not in (
      'venue', 'http', 'records.query', 'records.put', 'records.delete', 'transform'
    ) then null
    -- `connection` removed unconditionally. It is the only key here that names
    -- something private, and a spec never needs it to describe itself.
    else p_step - 'connection'
  end;
$$;

create or replace function public.sanitize_widget_api_endpoint(p_endpoint jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_endpoint) <> 'object' then null
    when coalesce(p_endpoint ->> 'name', '') !~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$' then null
    when coalesce(p_endpoint ->> 'method', '') not in ('GET', 'POST') then null
    else jsonb_strip_nulls(jsonb_build_object(
      'name', p_endpoint ->> 'name',
      'method', p_endpoint ->> 'method',
      -- An unrecognised tier becomes the CLOSED one. A payload cannot make an
      -- endpoint look more public than it is by naming a tier this build does
      -- not know.
      'auth', case
        when coalesce(p_endpoint ->> 'auth', '') in ('public', 'user', 'owner')
          then p_endpoint ->> 'auth'
        else 'owner'
      end,
      'audience', case
        when coalesce(p_endpoint ->> 'audience', '') in ('everyone', 'followers', 'friends', 'friend_tag')
          then p_endpoint ->> 'audience'
        else null
      end,
      -- audienceTag is an owner-private label (0105) and never travels.
      'summary', nullif(left(coalesce(p_endpoint ->> 'summary', ''), 500), ''),
      'description', nullif(left(coalesce(p_endpoint ->> 'description', ''), 2000), ''),
      'params', case
        when jsonb_typeof(p_endpoint -> 'params') = 'array'
          and jsonb_array_length(p_endpoint -> 'params') <= 16
          then p_endpoint -> 'params'
        else null
      end,
      'respond', nullif(left(coalesce(p_endpoint ->> 'respond', ''), 32), ''),
      'ttlSeconds', case
        when jsonb_typeof(p_endpoint -> 'ttlSeconds') = 'number'
          and (p_endpoint ->> 'ttlSeconds')::numeric between 0 and 86400
          then to_jsonb(((p_endpoint ->> 'ttlSeconds')::numeric)::integer)
        else null
      end,
      'steps', coalesce((
        select jsonb_agg(s.step order by s.ord)
        from (
          select public.sanitize_widget_api_step(av.value) as step, av.ordinality as ord
          from jsonb_array_elements(
            case when jsonb_typeof(p_endpoint -> 'steps') = 'array'
                 then p_endpoint -> 'steps' else '[]'::jsonb end
          ) with ordinality as av(value, ordinality)
          limit 12
        ) s
        where s.step is not null
      ), '[]'::jsonb)
    ))
  end;
$$;

create or replace function public.sanitize_widget_api(p_api jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_api) <> 'object' then null
    when jsonb_typeof(p_api -> 'controllers') <> 'array' then null
    -- `slug` deliberately does NOT travel: it is the URL segment in the AUTHOR'S
    -- namespace, and carrying it would invite a new holder to publish under a
    -- name that reads like the original author's. publish_widget_api defaults it
    -- from their own widget's lineage instead.
    else jsonb_strip_nulls(jsonb_build_object(
      'version', 1,
      'title', nullif(left(coalesce(p_api ->> 'title', ''), 120), ''),
      'description', nullif(left(coalesce(p_api ->> 'description', ''), 2000), ''),
      'minimumAuth', case
        when coalesce(p_api ->> 'minimumAuth', '') in ('public', 'user', 'owner')
          then p_api ->> 'minimumAuth'
        else null
      end,
      'controllers', coalesce((
        select jsonb_agg(c.controller order by c.ord)
        from (
          select jsonb_build_object(
                   'name', cv.value ->> 'name',
                   'summary', nullif(left(coalesce(cv.value ->> 'summary', ''), 500), ''),
                   'endpoints', coalesce((
                     select jsonb_agg(e.endpoint order by e.ord)
                     from (
                       select public.sanitize_widget_api_endpoint(ev.value) as endpoint,
                              ev.ordinality as ord
                       from jsonb_array_elements(
                         case when jsonb_typeof(cv.value -> 'endpoints') = 'array'
                              then cv.value -> 'endpoints' else '[]'::jsonb end
                       ) with ordinality as ev(value, ordinality)
                       limit 12
                     ) e
                     where e.endpoint is not null
                   ), '[]'::jsonb)
                 ) as controller,
                 cv.ordinality as ord
          from jsonb_array_elements(p_api -> 'controllers') with ordinality as cv(value, ordinality)
          where jsonb_typeof(cv.value) = 'object'
            and coalesce(cv.value ->> 'name', '') ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'
          limit 8
        ) c
      ), '[]'::jsonb)
    ))
  end;
$$;

-- ---------------------------------------------------------------------------
-- Thread it into the artifact sanitizer.
--
-- Merged with `||` rather than named inside jsonb_build_object, exactly as `chat`
-- is: a widget with no API then carries no `api` key at all, instead of an
-- explicit null — so every payload published before this migration sanitizes to
-- byte-identical output and nothing about existing listings changes.
--
-- A COMPILED publication (scope.compiled — the author withheld the source)
-- carries no API either. The endpoint list describes what the code does, in
-- enough detail to reimplement it; publishing it while withholding the source
-- would hand back most of what the author chose to keep.
-- ---------------------------------------------------------------------------

create or replace function public.sanitize_widget_artifact_api(p_artifact jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when coalesce(p_artifact #> '{scope,compiled}', 'false'::jsonb) = 'true'::jsonb then '{}'::jsonb
    when public.sanitize_widget_api(p_artifact -> 'api') is null then '{}'::jsonb
    else jsonb_build_object('api', public.sanitize_widget_api(p_artifact -> 'api'))
  end;
$$;

comment on function public.sanitize_widget_artifact_api(jsonb) is
  'The `api` fragment merged into sanitize_widget_artifact. Split out so the '
  'artifact function itself is amended by one `||` clause rather than rewritten, '
  'which is what keeps 0146''s body the reviewable version of it.';

-- ---------------------------------------------------------------------------
-- sanitize_widget_artifact, re-declared.
--
-- This is 0146's body VERBATIM plus one trailing `|| sanitize_widget_artifact_api`
-- clause. A SQL function is replaced wholesale, so the whole body has to appear
-- here; keeping it otherwise byte-identical is what makes the diff against 0146
-- readable as "one clause was added".
-- ---------------------------------------------------------------------------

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
    -- NEW IN 0149: the widget's declared HTTP API. Merged the same way `chat` is,
    -- so a widget without one carries no `api` key and every payload published
    -- before 0149 sanitizes to byte-identical output.
    || public.sanitize_widget_artifact_api(p_artifact)
  end;
$$;
