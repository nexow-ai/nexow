-- WIDGET PUBLISH SCOPE — let an author publish the build history and the
-- conversation, on purpose.
--
-- The publish boundary has always been one fixed answer: the active version's code,
-- prompts blanked, older bodies dropped. That is the right DEFAULT and it stays the
-- default. It was the wrong absolute. A widget's value is often the road to it —
-- forty commits of a chart getting better, and the conversation that argued it into
-- shape — and an author who wants to teach with that has, until now, had no way to
-- send it. "Never" was protecting people from a disclosure they were asking to make.
--
-- So the payload may now carry the author's answer with it:
--
--   scope.versions = 'all'   every version's CODE travels, oldest first, capped
--   scope.chat     = true    the conversation travels, and with it the prompt on
--                            each version — they are one disclosure, because a
--                            prompt IS what the author typed
--
-- Everything about how this is enforced is unchanged. The sanitizer still rebuilds
-- the payload with jsonb_build_object, so a field not named here still cannot reach
-- a reader: token spend, AI mode, attachments (file names off the author's machine),
-- reasoning traces, lint output and streaming transients have no route out, whatever
-- the client sends and whichever switch is on.
--
-- ABSENT SCOPE MEANS THE OLD ANSWER. Every artifact published before this migration
-- has no `scope`, reads as latest-only-no-words, and sanitizes to exactly the bytes
-- it does today. That matters beyond politeness: 0065 re-sanitizes at rest through
-- an insert trigger and backfilled every existing row, so a change of default would
-- have retroactively published thousands of prompts nobody consented to publish.
--
-- IDEMPOTENCE IS LOAD-BEARING for the same reason: sanitize(sanitize(x)) must equal
-- sanitize(x), or the trigger would erode a payload every time it was rewritten.
-- That is why the scope is echoed into the output rather than consumed — the second
-- pass has to be able to see what the first one was told.

-- ---------------------------------------------------------------------------
-- The conversation
-- ---------------------------------------------------------------------------

/**
 * A build thread reduced to what may be published: who said what, and which version
 * a turn produced. Nothing else about a turn travels — see the header.
 *
 * Every cast is guarded and every text is capped: this runs inside an insert trigger,
 * where raising on a malformed payload would take the whole write down.
 */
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
            'versionId', m.version_id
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
            nullif(left(coalesce(e.value ->> 'versionId', ''), 64), '') as version_id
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

comment on function public.sanitize_widget_chat(jsonb) is
  'Publishable projection of a widget build thread: role, text, time and the version a turn produced. Attachments, token spend, reasoning, diagnostics and streaming state never pass.';

-- ---------------------------------------------------------------------------
-- The artifact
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
      -- Echoed, not consumed: the at-rest trigger sanitizes an already-sanitized
      -- payload, and a second pass that could not see the author's answer would
      -- quietly strip what the first one was told to keep.
      'scope', jsonb_build_object(
        'versions', case when p_artifact #>> '{scope,versions}' = 'all' then 'all' else 'latest' end,
        'chat', coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
      ),
      -- The count means "commits this widget has had", which is what the card claims.
      -- The published history is the longer, truer list, since older commits travel
      -- as metadata rather than as versions.
      -- Counted from the SANITIZED history, not the raw one: entries this function
      -- drops (junk timestamps, non-objects) must not inflate the number a card shows.
      --
      -- A count already on the payload is carried FORWARD, and that is what makes the
      -- whole function idempotent. Sanitizing latest-only drops the version array to
      -- one entry, so a second pass over its own output would have recomputed the
      -- count as 1 and quietly rewritten a twelve-commit widget into a one-commit
      -- one — every time the at-rest trigger touched the row.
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
        -- The whole rail, oldest first, so an installer reading it top to bottom is
        -- reading the widget being built. Over the cap it is the OLDEST that go: the
        -- recent past is the part that explains the code someone is about to run.
        when p_artifact #>> '{scope,versions}' = 'all' then coalesce(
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
                'prompt', case
                  when coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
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
    -- `chat` key at all instead of an explicit null.
    || case
      when coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
        and public.sanitize_widget_chat(p_artifact -> 'chat') is not null
        then jsonb_build_object('chat', public.sanitize_widget_chat(p_artifact -> 'chat'))
      else '{}'::jsonb
    end
  end;
$$;

comment on function public.sanitize_widget_artifact(jsonb) is
  'Publish projection for a widget: its identity and commit record (lineage, history, provenance) plus the code the author chose to send — the active version by default, every version when scope.versions = ''all'', and the build conversation (with version prompts) only when scope.chat is true. Token spend, AI mode, attachments and reasoning never pass.';
