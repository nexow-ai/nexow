-- ---------------------------------------------------------------------------------
-- 0192 — widget commits get an identity that survives every copy.
--
-- A widget's version ids are re-minted on every copy, so until now a published
-- commit had no id at all: history was a flat, time-sorted list deduped by code
-- hash (which merged reverts), a fork recorded the LAST version as its fork point
-- whatever was actually edited, and no reader could rebuild the version tree.
--
-- The client now stamps each commit with
--   commitId        `<codeHash>-<createdAt hex>`: derived from two fields every copy
--                   path already preserves, so old copies, phone-made versions and
--                   published history all agree on it without a backfill;
--   parentCommitId  the commit it was built on (the tree edge);
--   lineageId       which repo it was committed to (a record's lineage is re-stamped
--                   when it forks, so inherited commits need their own);
--   n               its depth from the first commit (0-based; equals the old ordinal
--                   on a linear history, so existing rails keep their numbers).
--
-- This migration lets those fields through the publish whitelists (the client
-- projection already sends them; anything not named here is stripped), plus:
--   - lineage.forkedFrom.atCommitId (the exact commit a fork split at),
--   - history entries' id / parentId / lineageId / thumb,
--   - chat turns' commitId (the commit a build turn produced) and baseCommitId
--     (the commit that was active when a turn was sent),
--   - the widget's icon on a published artifact,
--   - and restores widget_artifact_market_stamps in sanitize_widget_artifact,
--     dropped by 0110 by accident.
--
-- Functions only: no table, no grant, no data change. Safe to apply before or after
-- the client ships — an older client simply sends none of the new fields.
-- ---------------------------------------------------------------------------------

/** A commit id as the client derives it: lowercase hex, digits and dashes. */
create or replace function public.widget_commit_id(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when coalesce(p_value, '') ~ '^[a-z0-9-]{8,96}$' then p_value
    else null
  end;
$$;

comment on function public.widget_commit_id(text) is
  'A widget commit id (`<codeHash>-<createdAt hex>`, or a client-minted id of the same alphabet), or null.';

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
      'fork', case when (p_provenance ->> 'fork') = 'true' then true else null end,
      -- 0192: the commit's identity and its edge in the version tree.
      'commitId', public.widget_commit_id(p_provenance ->> 'commitId'),
      'parentCommitId', public.widget_commit_id(p_provenance ->> 'parentCommitId'),
      'lineageId', nullif(left(coalesce(p_provenance ->> 'lineageId', ''), 64), ''),
      'n', case
        when jsonb_typeof(p_provenance -> 'n') = 'number'
             and (p_provenance ->> 'n')::numeric >= 0
             and (p_provenance ->> 'n')::numeric = floor((p_provenance ->> 'n')::numeric)
             and (p_provenance ->> 'n')::numeric < 1000000
          then (p_provenance ->> 'n')::int
        else null
      end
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
          -- 0192: the exact commit the fork split at.
          'atCommitId', public.widget_commit_id(p_lineage -> 'forkedFrom' ->> 'atCommitId'),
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
              -- Position since inception, 0-based (0144).
              'n', case
                when jsonb_typeof(hv -> 'n') = 'number'
                     and (hv ->> 'n')::numeric >= 0
                     and (hv ->> 'n')::numeric = floor((hv ->> 'n')::numeric)
                  then (hv ->> 'n')::bigint
                else null
              end,
              'codeHash', nullif(left(coalesce(hv ->> 'codeHash', ''), 64), ''),
              'authorId', nullif(left(coalesce(hv ->> 'authorId', ''), 64), ''),
              'authorUsername', nullif(left(coalesce(hv ->> 'authorUsername', ''), 64), ''),
              'model', nullif(left(coalesce(hv ->> 'model', ''), 64), ''),
              'fork', case when (hv ->> 'fork') = 'true' then true else null end,
              -- 0192: the commit's id, the commit it was built on, the repo it was
              -- committed to, and whether its author uploaded a still of it.
              'id', public.widget_commit_id(hv ->> 'id'),
              'parentId', public.widget_commit_id(hv ->> 'parentId'),
              'lineageId', nullif(left(coalesce(hv ->> 'lineageId', ''), 64), ''),
              'thumb', case when (hv ->> 'thumb') = 'true' then true else null end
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

create or replace function public.sanitize_widget_chat(p_chat jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_chat) <> 'array' then null
    else coalesce(
      (
        select jsonb_agg(
          jsonb_strip_nulls(jsonb_build_object(
            'role', m.role,
            'content', m.content,
            'at', m.at,
            'versionId', m.version_id,
            -- 0192: commit links survive the copy (a version id does not).
            'commitId', m.commit_id,
            'baseCommitId', m.base_commit_id,
            -- Absent (not null) on turns with no stamp: jsonb_strip_nulls drops them,
            -- so a single-author thread is byte-identical to what 0102 produced.
            'authorId', m.author_id,
            'authorUsername', m.author_username,
            'authorAvatarUrl', m.author_avatar_url
          ))
          order by m.ord
        )
        from (
          select
            e.ord as ord,
            e.value ->> 'role' as role,
            left(coalesce(e.value ->> 'content', ''), 4000) as content,
            case
              when jsonb_typeof(e.value -> 'at') = 'number' then (e.value ->> 'at')::bigint
              else null
            end as at,
            nullif(left(coalesce(e.value ->> 'versionId', ''), 64), '') as version_id,
            public.widget_commit_id(e.value ->> 'commitId') as commit_id,
            public.widget_commit_id(e.value ->> 'baseCommitId') as base_commit_id,
            nullif(left(coalesce(e.value ->> 'authorId', ''), 64), '') as author_id,
            nullif(left(coalesce(e.value ->> 'authorUsername', ''), 40), '') as author_username,
            -- Only an https URL may travel (0110).
            case
              when e.value ->> 'authorAvatarUrl' like 'https://%'
                then left(e.value ->> 'authorAvatarUrl', 512)
              else null
            end as author_avatar_url
          from jsonb_array_elements(p_chat) with ordinality as e(value, ord)
          where jsonb_typeof(e.value) = 'object'
            and e.value ->> 'role' in ('user', 'assistant')
            and coalesce(btrim(e.value ->> 'content'), '') <> ''
          order by e.ord
          limit 200
        ) m
      ),
      '[]'::jsonb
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
    -- 0192: the widget's own icon (its owner's pick, already rendered to an https
    -- square). Merged only when present, so a widget without one sanitizes to the
    -- same bytes as before and a second pass stays a fixed point.
    || case
      when public.sanitize_widget_icon(p_artifact -> 'icon') is not null
        then jsonb_build_object('icon', public.sanitize_widget_icon(p_artifact -> 'icon'))
      else '{}'::jsonb
    end
    -- 0192: the marketplace stamps 0104 added and 0110 lost (0110 was rebuilt from
    -- 0102's body, and every later redeclaration copied 0110). Without them a feed
    -- post backed by a listing has no assetId, so the card installs through the
    -- legacy import path: no lineage stamp, no paywall.
    || public.widget_artifact_market_stamps(p_artifact)
  end;
$$;
comment on function public.sanitize_widget_artifact(jsonb) is
  'Publishable projection of a widget: title, icon, the versions its scope admits (entry + validated file tree), lineage, commit history with commit ids, discovery metadata, demo candles, an optional conversation, the declared API as a connection-stripped draft, and its marketplace stamps. Prompts outside scope, spend, and vault ids never pass.';
