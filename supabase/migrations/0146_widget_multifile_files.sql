-- Multi-file widgets survive publishing.
--
-- A widget is now a FILE TREE (WidgetVersion.files = [{path, code}, …], entry index.js;
-- `code` stays the entry module). The publish sanitizers below rebuild every version and
-- every screen widget field-by-field — and they run AT REST via trigger — so a tree that
-- reached marketplace_assets / posts / shared_screens was silently flattened to its
-- index.js, permanently. The installer then ran an entry whose imports pointed at files
-- that never travelled: "index.js imports './lib/x.js' but there is no lib/x.js in this
-- widget." This migration teaches both sanitizers the `files` key.
--
-- Rules, mirroring app/widgets/files.ts (isValidPath / normalizeFiles / commitFields):
--   · path: POSIX-relative, [A-Za-z0-9._/-], no leading or trailing '/', no '//', no '.'
--     or '..' segment, at most 5 segments, at most 120 chars, ending in .js/.json/.css/.md.
--     This is a security boundary as well as a tidiness one — a path becomes an
--     import-map key inside the reader's sandbox — so the SQL check is deliberately not
--     the client's alone.
--   · code: at most 100 000 chars per file (MAX_FILE_CHARS); at most 32 files (MAX_FILES);
--     at most 300 000 chars in total (MAX_TREE_CHARS — set by screen_collab_docs' 512 KB
--     row cap, not taste); and an index.js entry is required. Breaking ANY of those drops
--     the tree WHOLE rather than trimming it: a widget missing its libs fails with a
--     legible import error, a widget with a truncated lib fails somewhere inside it.
--   · duplicate paths collapse last-wins BEFORE the file count is checked; a tree of fewer
--     than two files is not stored (a lone entry is the single-file shape and lives in
--     `code`), so a single-file version's stored bytes — and its content hash — are
--     unchanged.
--
-- Both `sanitize_widget_artifact` branches are redefined verbatim from 0133 plus the
-- merged `files` key; `sanitize_asset_widget` (the SCREEN / workspace path, easy to miss)
-- gains the same key. Nothing else about either function changes.

create or replace function public.sanitize_widget_files(p_files jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_files is null or jsonb_typeof(p_files) <> 'array' then null
    else (
      select case
        -- Fewer than two files is not a tree: a lone entry lives in `code`, and storing
        -- it here as well would change a single-file version's bytes and its hash.
        when count(*) < 2 then null
        -- EVERY cap drops the tree WHOLE rather than trimming it. A widget missing its
        -- libs fails with a legible "there is no lib/x.js in this widget"; a widget whose
        -- lib was silently cut in half fails somewhere inside that file, with a syntax
        -- error nobody can trace back to here. The client refuses all of these outright
        -- (validateFiles / repoDraft / the request guards), so a payload that trips one
        -- did not come from this app.
        when count(*) > 32 then null
        when max(length(f.code)) > 100000 then null
        when coalesce(sum(length(f.code)), 0) > 300000 then null
        -- No entry, no widget: the host imports index.js and nothing else.
        when not bool_or(f.path = 'index.js') then null
        else jsonb_agg(jsonb_build_object('path', f.path, 'code', f.code) order by f.ord)
      end
      from (
        -- Duplicate paths collapse LAST-WINS, exactly like normalizeFiles(), and the
        -- dedupe happens BEFORE the file-count check — deduping after a raw cut would
        -- both keep the wrong 32 and let a repeated path push a real file out.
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
          -- Bounds the work on a hostile array; a real tree is at most 32 files and
          -- anything past that count is rejected above anyway.
          limit 200
        ) c
        order by c.path, c.ord desc
      ) f
    )
  end;
$$;

comment on function public.sanitize_widget_files(jsonb) is
  'A published widget version''s file tree, rebuilt field-by-field under the same path/size rules as app/widgets/files.ts. Null for anything that is not a real (2+ file) tree.';

-- ---------------------------------------------------------------------------
-- Widget artifacts (posts, marketplace widget assets) — body from 0133 + `files`.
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
  end;
$$;

-- ---------------------------------------------------------------------------
-- Marketplace screens / workspaces / shared screens — body from 0097 + `files`.
-- ---------------------------------------------------------------------------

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
    -- Null (and therefore stripped) for a single-file widget, so an existing payload
    -- sanitizes to exactly what it did before.
    'files', public.sanitize_widget_files(p_widget -> 'files'),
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
  'Publishable projection of one widget on a screen: geometry, runnable code (entry + validated file tree), and its identity + commit record. Prompts, spend and historical bodies never pass.';
