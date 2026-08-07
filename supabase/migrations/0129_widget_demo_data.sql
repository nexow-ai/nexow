-- Demo market data on a published widget.
--
-- A community reader without the author's connectors used to get "Connect OANDA"
-- (or a blank canvas) where the author sees a live chart — the widget reads as
-- broken rather than as something worth installing. The author's client now
-- records the ctx.data.history() responses their widget actually fetched and
-- attaches them at publish; previews replay those candles when a live fetch
-- fails.
--
-- WHAT MAY TRAVEL, and why this is safe to store on a public row: history() is
-- OHLCV for a public market symbol — the same numbers any visitor with the same
-- venue would receive. Account balances, positions, SQL rows, vector payloads,
-- social feeds and ctx.store contents are the AUTHOR'S data and are never
-- recorded (the client enforces this at a single call site; this function is the
-- second lock: it rebuilds every candle from numeric fields only, so no string
-- an author's payload might smuggle in survives the trip).
--
-- Bounds mirror the client's reader (~/widgets/demoData): at most 6 series of
-- 200 candles. `sanitize_widget_artifact` is an explicit field whitelist (see
-- 0110/0119), so this redefinition is 0119's body plus `demo`.

create or replace function public.sanitize_widget_demo(p_demo jsonb)
returns jsonb
language sql
immutable
as $$
  -- One series per (provider|symbol|interval) key, each candle rebuilt from the
  -- five required numbers (plus optional volume). A row missing any of them, or
  -- carrying a non-number where a number belongs, is dropped rather than coerced.
  select case
    when p_demo is null or jsonb_typeof(p_demo) <> 'object' then null
    when jsonb_typeof(p_demo -> 'history') <> 'object' then null
    else (
      select case when count(*) = 0 then null else jsonb_build_object('history', jsonb_object_agg(s.key, s.candles)) end
      from (
        select h.key as key, c.candles as candles
        from jsonb_each(p_demo -> 'history') h
        cross join lateral (
          select coalesce(jsonb_agg(cl.candle order by cl.ord), '[]'::jsonb) as candles
          from (
            select jsonb_strip_nulls(jsonb_build_object(
              'time', e.value -> 'time',
              'open', e.value -> 'open',
              'high', e.value -> 'high',
              'low', e.value -> 'low',
              'close', e.value -> 'close',
              'volume', case when jsonb_typeof(e.value -> 'volume') = 'number' then e.value -> 'volume' else null end
            )) as candle, e.ord as ord
            from jsonb_array_elements(
              case when jsonb_typeof(h.value) = 'array' then h.value else '[]'::jsonb end
            ) with ordinality as e(value, ord)
            where jsonb_typeof(e.value) = 'object'
              and jsonb_typeof(e.value -> 'time') = 'number'
              and jsonb_typeof(e.value -> 'open') = 'number'
              and jsonb_typeof(e.value -> 'high') = 'number'
              and jsonb_typeof(e.value -> 'low') = 'number'
              and jsonb_typeof(e.value -> 'close') = 'number'
            order by e.ord
            limit 200
          ) cl
        ) c
        where length(h.key) <= 120
          and jsonb_array_length(c.candles) > 0
        order by h.key
        limit 6
      ) s
    )
  end;
$$;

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
      -- construction — see sanitize_widget_demo above.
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
