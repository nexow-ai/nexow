-- ---------------------------------------------------------------------------------
-- Commit ordinals have to survive the publish boundary, or they are pointless.
--
-- A commit now carries `n` — its position since inception, assigned while the whole
-- history was still present. That exists because a capped history renumbers otherwise:
-- drop the middle of a 245-commit record and the survivors slide down, so one copy
-- calls a commit #201 and the copy it was installed from calls the same commit #245.
--
-- But `sanitize_widget_history` (0097) rebuilds every commit from an explicit
-- whitelist — createdAt, origin, codeHash, authorId, authorUsername, model, fork — and
-- anything absent from that list is dropped on the way out. `n` was absent. So the
-- ordinals were computed correctly on the device, written into the payload, and then
-- stripped by the server on publish: the numbering fix would have held locally and
-- failed at exactly the install it was written for.
--
-- This is the client/SQL whitelist pairing that has bitten this schema before. The
-- rule that catches it: a new field on a published artifact is not shipped until the
-- SQL projection that rebuilds that artifact names it too.
--
-- Same signature, so this replaces rather than overloads. The 200-row limit stays —
-- it is a payload bound, and `n` is precisely what keeps a bounded list honest about
-- where it was cut.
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
              -- Position since inception. A whole positive number or nothing: the rail
              -- falls back to counting when it is absent, which is the correct reading
              -- of an older record, whereas a believed-bad ordinal would misnumber the
              -- whole timeline below it.
              'n', case
                when jsonb_typeof(hv -> 'n') = 'number'
                     and (hv ->> 'n')::numeric >= 1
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
  'Publish projection for a widget commit record: whitelisted metadata only, including the since-inception ordinal `n` so a capped history cannot silently renumber itself between copies (0113).';
