-- Whiteboard board elements ride shared/published screens.
--
-- 0061's sanitize_screen_payload rebuilds a screen payload field-by-field at
-- rest, so the new `boardElements` array (freeform annotations: text, sticky
-- notes, shapes, lines — pure data, no code) was silently stripped from every
-- shared_screens row and marketplace screen asset. Teach the sanitizer the new
-- list, with the same shape the client parser (parseScreenPayload) enforces.

-- One annotation: id + kind + fractional geometry + presentation fields.
-- No code, no prompts — nothing here can carry executable content.
create or replace function public.sanitize_board_element(p_el jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', left(coalesce(p_el ->> 'id', ''), 64),
    'kind', case
      when p_el ->> 'kind' in ('text', 'note', 'rect', 'ellipse', 'line', 'arrow') then p_el ->> 'kind'
      else null
    end,
    'fx', public.asset_num(p_el, 'fx', 0),
    'fy', public.asset_num(p_el, 'fy', 0),
    'fw', public.asset_num(p_el, 'fw', 0.2),
    'fh', public.asset_num(p_el, 'fh', 0.15),
    'above', case when public.asset_bool(p_el, 'above', false) then true else null end,
    'content', nullif(left(coalesce(p_el ->> 'content', ''), 4000), ''),
    'color', nullif(left(coalesce(p_el ->> 'color', ''), 32), ''),
    'fontSize', case
      when jsonb_typeof(p_el -> 'fontSize') = 'number' then public.asset_num(p_el, 'fontSize', 16)
      else null
    end,
    'thickness', case
      when jsonb_typeof(p_el -> 'thickness') = 'number' then public.asset_num(p_el, 'thickness', 2)
      else null
    end,
    'filled', case
      when jsonb_typeof(p_el -> 'filled') = 'boolean' then (p_el ->> 'filled')::boolean
      else null
    end,
    'dir', case
      when p_el ->> 'dir' in ('h', 'v', 'dd', 'du') then p_el ->> 'dir'
      else null
    end
  ));
$$;

-- Same body as 0061 plus the boardElements list (capped like the others).
-- Elements without a usable id/kind are dropped rather than kept half-empty.
create or replace function public.sanitize_screen_payload(p_screen jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'title', left(coalesce(p_screen ->> 'title', ''), 120),
    'allowXScroll', case when public.asset_bool(p_screen, 'allowXScroll', false) then true else null end,
    'allowYScroll', case when public.asset_bool(p_screen, 'allowYScroll', false) then true else null end,
    'widgets', coalesce(
      (
        select jsonb_agg(public.sanitize_asset_widget(s.w))
        from (
          select value as w
          from jsonb_array_elements(
            case when jsonb_typeof(p_screen -> 'widgets') = 'array' then p_screen -> 'widgets' else '[]'::jsonb end
          )
          limit 60
        ) s
      ),
      '[]'::jsonb
    ),
    'groups', coalesce(
      (
        select jsonb_agg(public.sanitize_asset_group(s.g))
        from (
          select value as g
          from jsonb_array_elements(
            case when jsonb_typeof(p_screen -> 'groups') = 'array' then p_screen -> 'groups' else '[]'::jsonb end
          )
          limit 30
        ) s
      ),
      '[]'::jsonb
    ),
    'links', coalesce(
      (
        select jsonb_agg(public.sanitize_asset_link(s.l))
        from (
          select value as l
          from jsonb_array_elements(
            case when jsonb_typeof(p_screen -> 'links') = 'array' then p_screen -> 'links' else '[]'::jsonb end
          )
          limit 80
        ) s
      ),
      '[]'::jsonb
    ),
    'boardElements', (
      select jsonb_agg(e.clean)
      from (
        select public.sanitize_board_element(value) as clean
        from jsonb_array_elements(
          case when jsonb_typeof(p_screen -> 'boardElements') = 'array' then p_screen -> 'boardElements' else '[]'::jsonb end
        )
        limit 60
      ) e
      where coalesce(e.clean ->> 'id', '') <> '' and e.clean ? 'kind'
    )
  ));
$$;
