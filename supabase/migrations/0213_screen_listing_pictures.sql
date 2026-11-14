-- Screen and workspace listings carry a picture of themselves.
--
-- A widget listing ships its picture inline as payload.thumbnail (a JPEG data URL), kept by
-- sanitize_widget_artifact and shown on its card, page and post. A screen or workspace had no
-- such slot: its sanitizers are whitelists, so the picture the publish dialog showed was
-- stripped, and every surface drew a box wireframe instead. The client now ships the
-- screen's own background shot (or its workspace's mosaic) the same way; this keeps it:
--
--   1. listing_picture(text): an image data URL (jpeg / png / webp, base64) within 200,000
--      characters, else null. Dropped whole, never cut: a truncated data URL is a broken
--      image, not a smaller one.
--   2. sanitize_asset_payload: the screen and workspace branches keep a top-level
--      `thumbnail` through listing_picture. Top level only, never per screen, or a workspace
--      could carry 24 of them. Idempotent, as the 0137 trigger runs it a second time.
--   3. asset_preview: the screen and workspace branches add the picture, but only while the
--      whole preview stays under 195,000 characters. The backing post's artifact must fit
--      profile_posts_artifact_len (200,000, 0014) together with the listing stamps, and a
--      publish that broke it would roll back. Covers browse, detail, the backing post, the
--      price relock and the locked preview (a picture is the pitch, not the product: 0104).
--   4. tg_sanitize_post_artifact: a screen or workspace post inserted directly gets the
--      same check on its thumbnail; the widget branch is unchanged.
--
-- Functions only, same signatures: no overloads, no table changes. Each body is re-derived
-- from the LIVE definition (pg_get_functiondef on the hosted project, 2026-11-14), not from
-- the migration files: the hosted sanitize_asset_payload and asset_preview have no `theme`
-- branch (0081's file has one, and calls sanitize_theme_payload, which the hosted project
-- never got), so copying the file failed there with 42883. Only the picture is added here.
-- Listings published before this keep their wireframes (payloads and posts are frozen);
-- pictures start with the next publish.

create or replace function public.listing_picture(p_value text)
returns text
language sql
immutable
as $$
  select case
    when p_value is not null
      and length(p_value) <= 200000
      and p_value ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$'
    then p_value
  end;
$$;

-- Called from SECURITY INVOKER readers (browse, detail), so every API role needs it (0198).
grant execute on function public.listing_picture(text) to anon, authenticated, service_role;

create or replace function public.sanitize_asset_payload(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then public.sanitize_widget_artifact(p_payload)
    when p_kind = 'screen' then jsonb_build_object('kind', 'screen')
      || public.sanitize_screen_payload(p_payload)
      || jsonb_strip_nulls(jsonb_build_object('thumbnail', public.listing_picture(p_payload ->> 'thumbnail')))
    when p_kind = 'bot' then public.sanitize_bot_payload(p_payload)
    when p_kind = 'agent' then public.sanitize_agent_payload(p_payload)
    when p_kind = 'workspace' then jsonb_strip_nulls(jsonb_build_object(
      'kind', 'workspace',
      'title', left(coalesce(p_payload ->> 'title', ''), 120),
      'icon', nullif(left(coalesce(p_payload ->> 'icon', ''), 4), ''),
      'screens', coalesce(
        (
          select jsonb_agg(public.sanitize_screen_payload(s.d))
          from (
            select value as d
            from jsonb_array_elements(
              case when jsonb_typeof(p_payload -> 'screens') = 'array' then p_payload -> 'screens' else '[]'::jsonb end
            )
            limit 24
          ) s
        ),
        '[]'::jsonb
      ),
      'thumbnail', public.listing_picture(p_payload ->> 'thumbnail')
    ))
    else null
  end;
$$;

create or replace function public.asset_preview(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when x.base is not null
      and x.pic is not null
      and length(x.base::text) + length(x.pic) < 195000
    then x.base || jsonb_build_object('thumbnail', x.pic)
    else x.base
  end
  from (
    select
      case
        when p_payload is null then null
        when p_kind = 'widget' then p_payload
        when p_kind = 'bot' then p_payload
        when p_kind = 'agent' then p_payload
        when p_kind = 'screen' then jsonb_build_object('kind', 'screen') || public.asset_screen_preview(p_payload)
        when p_kind = 'workspace' then jsonb_build_object(
          'kind', 'workspace',
          'title', coalesce(p_payload ->> 'title', ''),
          'icon', p_payload ->> 'icon',
          'screenCount', jsonb_array_length(coalesce(p_payload -> 'screens', '[]'::jsonb)),
          'screens', coalesce(
            (
              select jsonb_agg(public.asset_screen_preview(s.d))
              from (
                select value as d
                from jsonb_array_elements(coalesce(p_payload -> 'screens', '[]'::jsonb))
                limit 24
              ) s
            ),
            '[]'::jsonb
          )
        )
        else null
      end as base,
      case
        when p_kind in ('screen', 'workspace') then public.listing_picture(p_payload ->> 'thumbnail')
      end as pic
  ) x;
$$;

create or replace function public.tg_sanitize_post_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_picture text;
begin
  if new.artifact is not null and new.artifact->>'kind' = 'widget' then
    new.artifact := public.sanitize_widget_artifact(new.artifact);
  elsif new.artifact is not null
    and new.artifact->>'kind' in ('screen', 'workspace')
    and new.artifact ? 'thumbnail' then
    v_picture := public.listing_picture(new.artifact->>'thumbnail');
    new.artifact := case
      when v_picture is null then new.artifact - 'thumbnail'
      else jsonb_set(new.artifact, '{thumbnail}', to_jsonb(v_picture))
    end;
  end if;
  return new;
end $$;
