-- The marketplace gallery sanitizer refused EVERY item with an error.
--
-- 0087's sanitize_asset_media_item checks an item's URL with
--
--   url !~* '^https://[^\s<>"'']{3,1000}$'
--
-- and Postgres caps a regex repetition bound at 255: the pattern does not compile, so the
-- first item that reaches the comparison raises 2201B "invalid regular expression: invalid
-- repetition count(s)" and takes the whole publish (or gallery edit) down with it. A
-- listing with an empty gallery never evaluates it, which is why publishing kept working
-- and the failure went unnoticed. Reproduced on Postgres 14 and 17, and on the live
-- project through `rpc/sanitize_asset_media`.
--
-- Same rule, written so it compiles: the length is checked on its own, the pattern only
-- says "https, then no whitespace or markup characters". Nothing else about the item
-- changes — same kinds, same 1000-character URL cap, same caption.

create or replace function public.sanitize_asset_media_item(p_item jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_item is null or jsonb_typeof(p_item) <> 'object' then null
    when char_length(coalesce(p_item ->> 'url', '')) not between 11 and 1000 then null
    when (p_item ->> 'url') !~* '^https://[^\s<>"'']+$' then null
    else jsonb_strip_nulls(jsonb_build_object(
      'type', case when p_item ->> 'type' = 'video' then 'video' else 'image' end,
      'url', p_item ->> 'url',
      'caption', nullif(left(coalesce(p_item ->> 'caption', ''), 140), '')
    ))
  end;
$$;
