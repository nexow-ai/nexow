-- A widget post/listing's mosaic tile used to mount a LIVE widget runtime just to
-- have something to show — expensive across a feed of dozens of tiles. The client
-- now captures a small downscaled screenshot once, at share/publish time, and rides
-- it on the artifact as `thumbnail` (a data URL); tiles show that static image and
-- only mount the real widget when the post/listing is actually opened.
--
-- `sanitize_widget_artifact` is an explicit field whitelist (see 0110), so the new
-- key needs adding there — this redefinition is 0110's body plus `thumbnail`.
-- `sanitize_asset_payload` (0081) already routes widget kind through this same
-- function, so marketplace publish/browse pick the field up for free; only the
-- paywalled `asset_locked_preview` widget branch (0081) needs its own addition so a
-- locked card can still show a picture.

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
  end;
$$;

comment on function public.sanitize_widget_artifact(jsonb) is
  'Publish projection for a widget: its identity and commit record (lineage, history, provenance), a small captured-thumbnail data URL, plus the code the author chose to send — the active version by default, every version when scope.versions = ''all'', and the build conversation (with version prompts and per-turn authors) only when scope.chat is true. scope.compiled overrides both: one version, no prompts, no conversation. Token spend, AI mode, attachments and reasoning never pass.';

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
      'versions', '[]'::jsonb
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
