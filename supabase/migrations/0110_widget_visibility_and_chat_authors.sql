-- WIDGET VISIBILITY (public / source / compiled) and WHO SAID WHAT in a published
-- build conversation.
--
-- Two changes to the publish projection, both extending 0102 rather than replacing it.
--
-- 1. A published conversation now names its speakers.
--
--    0102 shipped role, text, time and the version a turn produced — which is exactly
--    right for a thread with one author, and wrong the moment there is more than one.
--    A published widget gets installed, added to, and republished as a remix, and the
--    whole reason to ship the conversation is that the next reader can follow the
--    argument that produced the code. Without a per-turn author that merged transcript
--    collapses into a single anonymous voice and credits every word — including the
--    original creator's — to whoever forked it last.
--
--    So three fields travel: the profile id, the username AS IT WAS when the turn was
--    sent, and an avatar to render. The username is denormalized on purpose, the same
--    way version provenance already is: usernames are user-settable, and a live join
--    would silently rewrite the record of who said what every time somebody renamed
--    themselves. It is also the profile link (/<username>).
--
--    This is a WIDENING of what may be published, so it applies only to turns that
--    carry the stamp. Every conversation published before this has no author fields,
--    reads as it always did, and — because 0065 re-sanitizes at rest through an insert
--    trigger — is not retroactively changed by the new branch.
--
-- 2. COMPILED is enforced here, not just offered in the dialog.
--
--    `scope.compiled` says the author published a finished program: one runnable
--    version, no source rail, no conversation. The client already projects that before
--    upload, but the client is a promise to the author, not a guarantee to readers —
--    the guarantee is this function, which rebuilds the payload from named fields over
--    whatever actually arrives.
--
--    Compiled therefore OVERRIDES the other two switches rather than sitting beside
--    them: a payload claiming `{compiled: true, chat: true}` publishes no chat, and one
--    claiming `{compiled: true, versions: 'all'}` publishes one version. A conflicting
--    pair has to resolve the safe way, because the alternative is that the narrower
--    promise can be escaped by contradicting it.
--
--    What compiled does NOT strip is lineage and history. Those are metadata — who
--    committed what, when, of which code hash — and they are what keeps the asset
--    traceable and its royalty chain honest. Withholding the source is not the same as
--    withholding the credit, and only the first was asked for.
--
-- IDEMPOTENCE remains load-bearing (0065 sanitizes at rest, so sanitize(sanitize(x))
-- must equal sanitize(x)): `compiled` is echoed into the output scope for the same
-- reason `versions` and `chat` are, so the second pass can see what the first was told.

-- ---------------------------------------------------------------------------
-- The conversation, with its speakers
-- ---------------------------------------------------------------------------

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
            nullif(left(coalesce(e.value ->> 'authorId', ''), 64), '') as author_id,
            nullif(left(coalesce(e.value ->> 'authorUsername', ''), 40), '') as author_username,
            -- Only an https URL may travel. A published avatar is rendered by every
            -- reader's browser, so an http (or javascript:) URL here would be this
            -- function handing an author a mixed-content — or worse — vector into
            -- everyone else's page.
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

comment on function public.sanitize_widget_chat(jsonb) is
  'Publishable projection of a widget build thread: role, text, time, the version a turn produced, and WHO sent it (profile id, username as it was, https avatar). Attachments, token spend, reasoning, diagnostics and streaming state never pass.';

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
  'Publish projection for a widget: its identity and commit record (lineage, history, provenance) plus the code the author chose to send — the active version by default, every version when scope.versions = ''all'', and the build conversation (with version prompts and per-turn authors) only when scope.chat is true. scope.compiled overrides both: one version, no prompts, no conversation. Token spend, AI mode, attachments and reasoning never pass.';
