-- WIDGET TRACEABILITY — carry a shared widget's identity and commit record.
--
-- The publish boundary is a strict whitelist: sanitize_widget_artifact (community
-- posts) and sanitize_asset_widget (marketplace screens/workspaces) both rebuild the
-- payload with jsonb_build_object, so anything not named there never reaches a
-- reader. That is what keeps prompts, token spend and non-active version bodies off
-- the wire, and it must stay that way.
--
-- What it also did, until now, was erase the widget's IDENTITY. A shared widget
-- arrived as one anonymous code blob: no author on the code that travelled, no record
-- of the people who built it, and no id tying it to the widget it was copied from.
-- Anyone could add it and nobody — including its author — could tell where it came
-- from afterwards.
--
-- So three things join the whitelist, all of them metadata:
--
--   provenance   who committed the code that travelled, of what kind, from which
--                content hash. NOT the prompt, NOT the spend, and not `mode` —
--                whether the author used their own key or platform credits is their
--                business, not the installer's
--   lineage      the widget's identity since inception, plus the fork edge it came
--                off. `installedFrom` is deliberately NOT carried: how the PUBLISHER's
--                copy reached them says nothing about how this copy reaches its
--                reader, and the reader's own device records that itself
--   history      the commit record — who, when, of what kind, of which code hash.
--                Capped, and never carrying a prompt or a body
--
-- Shared helpers rather than inline copies, because the two sanitizers must not drift
-- on what "publishable provenance" means: a field one of them dropped and the other
-- carried would be a privacy leak on the generous side and a broken chain on the
-- strict one.
--
-- Every cast is guarded. These run inside insert triggers, so a payload carrying
-- `"createdAt": "banana"` has to sanitize down to something harmless rather than raise
-- and take the whole write down with it.

-- ---------------------------------------------------------------------------
-- Shared projections
-- ---------------------------------------------------------------------------

/** One commit stamp, reduced to what may be published. */
create or replace function public.sanitize_widget_provenance(p_provenance jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_provenance) <> 'object' then null
    else jsonb_strip_nulls(jsonb_build_object(
      'origin', case
        when p_provenance ->> 'origin' in ('ai', 'manual', 'import', 'amend')
          then p_provenance ->> 'origin'
        else 'ai'
      end,
      'authorId', nullif(left(coalesce(p_provenance ->> 'authorId', ''), 64), ''),
      'authorUsername', nullif(left(coalesce(p_provenance ->> 'authorUsername', ''), 64), ''),
      'codeHash', nullif(left(coalesce(p_provenance ->> 'codeHash', ''), 64), ''),
      'model', nullif(left(coalesce(p_provenance ->> 'model', ''), 64), ''),
      -- The fork marker has to travel: it is how a reader sees WHERE this widget
      -- split off someone else's, from the version list alone.
      'fork', case when (p_provenance ->> 'fork') = 'true' then true else null end
    ))
  end;
$$;

/** A widget's identity since inception, plus the edge it forked off. */
create or replace function public.sanitize_widget_lineage(p_lineage jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_lineage) <> 'object' then null
    -- No usable id means no identity to carry. Dropping it whole is deliberate: a
    -- copy that starts a fresh lineage is merely untraceable, while one that adopts a
    -- half-parsed identity would be WRONG, and wrong provenance is worse than absent.
    when coalesce(p_lineage ->> 'id', '') = '' then null
    else jsonb_strip_nulls(jsonb_build_object(
      'id', left(p_lineage ->> 'id', 64),
      'createdAt', case
        when jsonb_typeof(p_lineage -> 'createdAt') = 'number' then (p_lineage ->> 'createdAt')::bigint
        else null
      end,
      'originAuthorId', nullif(left(coalesce(p_lineage ->> 'originAuthorId', ''), 64), ''),
      'originAuthorUsername', nullif(left(coalesce(p_lineage ->> 'originAuthorUsername', ''), 64), ''),
      'forkedFrom', case
        when jsonb_typeof(p_lineage -> 'forkedFrom') = 'object'
          and coalesce(p_lineage -> 'forkedFrom' ->> 'lineageId', '') <> ''
        then jsonb_strip_nulls(jsonb_build_object(
          'lineageId', left(p_lineage -> 'forkedFrom' ->> 'lineageId', 64),
          'atVersion', case
            when jsonb_typeof(p_lineage -> 'forkedFrom' -> 'atVersion') = 'number'
              then (p_lineage -> 'forkedFrom' ->> 'atVersion')::int
            else 0
          end,
          'at', case
            when jsonb_typeof(p_lineage -> 'forkedFrom' -> 'at') = 'number'
              then (p_lineage -> 'forkedFrom' ->> 'at')::bigint
            else null
          end,
          'atCodeHash', nullif(left(coalesce(p_lineage -> 'forkedFrom' ->> 'atCodeHash', ''), 64), ''),
          'authorId', nullif(left(coalesce(p_lineage -> 'forkedFrom' ->> 'authorId', ''), 64), ''),
          'authorUsername', nullif(left(coalesce(p_lineage -> 'forkedFrom' ->> 'authorUsername', ''), 64), '')
        ))
        else null
      end
    ))
  end;
$$;

/** The commit record: metadata for every commit since inception, oldest first. */
create or replace function public.sanitize_widget_history(p_history jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_history) <> 'array' then null
    else coalesce(
      (
        select jsonb_agg(s.c order by s.ord)
        from (
          select
            jsonb_strip_nulls(jsonb_build_object(
              -- Guarded in the projection as well as the filter below: a planner is
              -- free to evaluate a SELECT expression before the WHERE meant to
              -- protect it, and this runs inside an insert trigger.
              'createdAt', case
                when jsonb_typeof(hv -> 'createdAt') = 'number' then (hv ->> 'createdAt')::bigint
                else 0
              end,
              'origin', case
                when hv ->> 'origin' in ('ai', 'manual', 'import', 'amend') then hv ->> 'origin'
                else 'ai'
              end,
              'codeHash', nullif(left(coalesce(hv ->> 'codeHash', ''), 64), ''),
              'authorId', nullif(left(coalesce(hv ->> 'authorId', ''), 64), ''),
              'authorUsername', nullif(left(coalesce(hv ->> 'authorUsername', ''), 64), ''),
              'model', nullif(left(coalesce(hv ->> 'model', ''), 64), ''),
              'fork', case when (hv ->> 'fork') = 'true' then true else null end
            )) as c,
            ord
          from jsonb_array_elements(p_history) with ordinality as t(hv, ord)
          where jsonb_typeof(hv) = 'object'
            and jsonb_typeof(hv -> 'createdAt') = 'number'
          limit 200
        ) s
      ),
      '[]'::jsonb
    )
  end;
$$;

-- ---------------------------------------------------------------------------
-- Community posts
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
      -- The count means "commits this widget has had", which is what the card claims.
      -- The published history is the longer, truer list, since older commits travel
      -- as metadata rather than as versions.
      -- Counted from the SANITIZED history, not the raw one: entries this function
      -- drops (junk timestamps, non-objects) must not inflate the number a card shows.
      'versionCount', greatest(
        jsonb_array_length(coalesce(p_artifact->'versions', '[]'::jsonb)),
        jsonb_array_length(coalesce(public.sanitize_widget_history(p_artifact->'history'), '[]'::jsonb))
      ),
      'versions', coalesce(
        (
          select jsonb_build_array(
            jsonb_build_object(
              'id', av->>'id',
              'code', av->>'code',
              'createdAt', case
                when jsonb_typeof(av->'createdAt') = 'number' then (av->>'createdAt')::bigint
                else null
              end,
              'prompt', '',
              'provenance', public.sanitize_widget_provenance(av->'provenance')
            )
          )
          from jsonb_array_elements(p_artifact->'versions') av
          where av->>'id' = p_artifact->>'activeVersionId'
          limit 1
        ),
        '[]'::jsonb
      ),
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
  end;
$$;

comment on function public.sanitize_widget_artifact(jsonb) is
  'Feed projection for a shared widget: the active version''s code plus its identity and commit record (lineage, history, provenance). Prompts, token spend, AI mode and non-active version bodies never pass.';

-- ---------------------------------------------------------------------------
-- Marketplace screens / workspaces
-- ---------------------------------------------------------------------------

-- Same addition on the asset side. A published SCREEN installed every widget on it
-- as an authorless copy, which erased every contributor to every widget in one
-- publish — the largest single loss of attribution in the app.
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
    'lineage', public.sanitize_widget_lineage(p_widget -> 'lineage'),
    'history', public.sanitize_widget_history(p_widget -> 'history'),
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

comment on function public.sanitize_asset_widget(jsonb) is
  'Publishable projection of one widget on a screen: geometry, runnable code, and its identity + commit record. Prompts, spend and historical bodies never pass.';
