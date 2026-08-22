-- ---------------------------------------------------------------------------------
-- Commit ordinals are 0-based: the first build is `v0`, not `v1`.
--
-- 0113 let `n` survive publish, but only as a whole positive number (`>= 1`). The
-- rail and `publishableHistory` now assign from 0, so the first commit of every new
-- widget is `n = 0`. Without this, sanitize would strip that 0 on the way out and
-- the install would fall back to counting — fine for an uncapped record, and exactly
-- the silent renumber 0113 was written to stop the moment the list is capped.
--
-- Same signature, same whitelist, same 200-row cap. The only change is the floor:
-- a whole non-negative ordinal or nothing.
-- ---------------------------------------------------------------------------------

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
              -- Position since inception, 0-based. A whole non-negative number or
              -- nothing: the rail falls back to counting when it is absent, which is
              -- the correct reading of an older record, whereas a believed-bad
              -- ordinal would misnumber the whole timeline below it.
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

comment on function public.sanitize_widget_history(jsonb) is
  'Publish projection for a widget commit record: whitelisted metadata only, including the since-inception 0-based ordinal `n` so a capped history cannot silently renumber itself between copies (0113, 0144).';
