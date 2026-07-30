-- 0094 · Feed-share provenance: credit the post author when a feed-imported widget
-- is published to the marketplace.
--
-- A widget shared on the community feed (composer path) is a post ARTIFACT, not a
-- marketplace asset — so when someone imports it ("+ Add") and later publishes their
-- copy, there is no parent asset to thread a lineage through, and the publisher
-- became origin author of work they didn't create.
--
-- The client now remembers WHICH post a copy was imported from and passes it here as
-- p_source_post_id. The credit is server-verified: the origin author is read from the
-- post row (never from client-supplied text), and only applies when the publish is
-- not already a marketplace remake (p_parent_id wins — it carries the full lineage).
-- A dangling or mismatched post id degrades quietly to self-origin rather than
-- blocking the publish: a deleted source post shouldn't strand a republication.

-- New parameter = new signature; drop the 0087 one first so PostgREST never sees two
-- overloads side by side.
drop function if exists public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text
);

create or replace function public.publish_marketplace_asset(
  p_kind           text,
  p_payload        jsonb,
  p_description    text default '',
  p_category       text default 'other',
  p_tags           jsonb default '[]'::jsonb,
  p_connectors     jsonb default '[]'::jsonb,
  p_parent_id      uuid default null,
  p_body           text default null,
  p_share_to_feed  boolean default true,
  p_price_usdc     numeric default 0,
  p_seller_wallet  text default null,
  p_media          jsonb default '[]'::jsonb,
  p_subcategory    text default '',
  p_source_post_id uuid default null
)
returns table (
  asset_id     uuid,
  post_id      uuid,
  version      integer,
  root_id      uuid,
  published_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid             uuid := (select auth.uid());
  v_username        text;
  v_payload         jsonb;
  v_preview         jsonb;
  v_id              uuid := gen_random_uuid();
  v_root            uuid;
  v_version         integer := 1;
  v_parent_kind     text;
  v_origin_id       uuid;
  v_origin_username text;
  v_post_id         uuid;
  v_published_at    timestamptz := now();
  v_price           numeric(12, 2) := round(greatest(coalesce(p_price_usdc, 0), 0), 2);
  v_wallet          text := btrim(coalesce(p_seller_wallet, ''));
begin
  if v_uid is null then
    raise exception 'sign in to publish' using errcode = '42501';
  end if;
  if p_kind not in ('widget', 'screen', 'workspace', 'bot', 'agent', 'theme') then
    raise exception 'unsupported asset kind %', p_kind using errcode = '22023';
  end if;
  if v_price > 100000 then
    raise exception 'price is too high' using errcode = '22023';
  end if;
  -- A Solana address is 32-44 base58 characters. Cheap shape check only — the real
  -- validation is that the buyer's transfer has to land on it.
  if v_price > 0 and (length(v_wallet) < 32 or length(v_wallet) > 44) then
    raise exception 'a paid listing needs a payout wallet' using errcode = '22023';
  end if;

  v_payload := public.sanitize_asset_payload(p_kind, p_payload);
  if v_payload is null then
    raise exception 'nothing to publish' using errcode = '22023';
  end if;

  select p.username into v_username from public.profiles p where p.id = v_uid;

  if p_parent_id is not null then
    select a.root_id, a.version, a.kind, a.origin_author_id, a.origin_author_username
      into v_root, v_version, v_parent_kind, v_origin_id, v_origin_username
      from public.marketplace_assets a
      where a.id = p_parent_id;
    if not found then
      raise exception 'unknown parent asset' using errcode = '23503';
    end if;
    if v_parent_kind is distinct from p_kind then
      raise exception 'a % cannot descend from a %', p_kind, v_parent_kind using errcode = '22023';
    end if;
    v_version := v_version + 1;
  elsif p_source_post_id is not null then
    -- Feed-share provenance: this copy was imported from someone's post, not from a
    -- marketplace asset. The lineage still starts here (own root, v1) — the credit
    -- is what carries: the ORIGIN AUTHOR is the post's author, read from the post
    -- row itself so it cannot be forged into arbitrary text. Publishing your own
    -- post's widget stays self-origin (no-op), and a vanished post falls through to
    -- self-origin rather than failing the publish.
    select pp.profile_id, pr.username
      into v_origin_id, v_origin_username
      from public.profile_posts pp
      join public.profiles pr on pr.id = pp.profile_id
      where pp.id = p_source_post_id
        and pp.kind = p_kind
        and pp.profile_id <> v_uid;
  end if;

  v_root := coalesce(v_root, v_id);
  v_origin_id := coalesce(v_origin_id, v_uid);
  v_origin_username := coalesce(nullif(v_origin_username, ''), coalesce(v_username, ''));

  -- Remember the address so the next share dialog prefills it.
  if v_wallet <> '' then
    update public.profiles set payout_wallet = v_wallet where id = v_uid;
  end if;

  -- Feed announcement (optional). Bots, agents and themes skip it: profile_posts has
  -- no card for them. A PRICED asset skips it too — the feed's attachment installs in
  -- one click, which is the wrong affordance for something that has to be paid for.
  -- The listing itself is unaffected.
  if coalesce(p_share_to_feed, true) and p_kind not in ('bot', 'agent', 'theme') and v_price = 0 then
    v_preview := public.asset_preview(p_kind, v_payload) || jsonb_build_object('assetId', v_id);
    insert into public.profile_posts (profile_id, body, kind, artifact)
      values (v_uid, nullif(btrim(coalesce(p_body, '')), ''), p_kind, v_preview)
      returning id into v_post_id;
  end if;

  insert into public.marketplace_assets (
    id, kind, root_id, parent_id, version,
    author_id, author_username, origin_author_id, origin_author_username,
    title, description, category, subcategory, tags, connectors,
    payload, media, post_id, published_at, price_usdc, seller_wallet
  ) values (
    v_id, p_kind, v_root, p_parent_id, v_version,
    v_uid, coalesce(v_username, ''), v_origin_id, v_origin_username,
    left(coalesce(v_payload ->> 'title', ''), 120),
    left(coalesce(p_description, ''), 280),
    left(coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'other'), 24),
    left(coalesce(btrim(coalesce(p_subcategory, '')), ''), 40),
    public.asset_strings(p_tags, 8, 24),
    public.asset_strings(p_connectors, 20, 40),
    v_payload, public.sanitize_asset_media(p_media),
    v_post_id, v_published_at, v_price, v_wallet
  );

  return query select v_id, v_post_id, v_version, v_root, v_published_at;
end;
$$;

grant execute on function public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text, uuid
) to authenticated;
