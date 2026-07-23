-- Widget post artifacts now carry the connectors (venue ids) the widget uses,
-- stamped author-side at publish time: a static scan of the active code plus the
-- venues the author's runtime actually resolved to — the runtime half sees
-- auto-detected providers a viewer-side scan can't. Stored inside the artifact
-- jsonb (no new column), so the only server change is the sanitizer whitelist:
-- pass `connectors` through as a validated copy (strings only, capped at 20).
-- Same signature, so community_feed / search_posts / profile feeds /
-- community_widget_import all pick it up with no redefinition.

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
      'versionCount', jsonb_array_length(coalesce(p_artifact->'versions', '[]'::jsonb)),
      'versions', coalesce(
        (
          select jsonb_build_array(
            jsonb_build_object(
              'id', av->>'id',
              'code', av->>'code',
              'createdAt', (av->>'createdAt')::bigint,
              'prompt', ''
            )
          )
          from jsonb_array_elements(p_artifact->'versions') av
          where av->>'id' = p_artifact->>'activeVersionId'
          limit 1
        ),
        '[]'::jsonb
      ),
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
      end
    )
  end;
$$;
