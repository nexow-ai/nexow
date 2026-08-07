-- ---------------------------------------------------------------------------------
-- PUBLISH DESTINATIONS — marketplace and community feed are independent choices.
--
-- Until now a publish always created a catalogue listing; the feed announcement was
-- the only opt-in. Authors can now leave the asset off the Marketplace shelf (still
-- installable from a feed post) and pick who can see that post.
--
--   p_list_in_marketplace  — false → marketplace_assets.unlisted = true (not on the
--                            shelf). Installs still work when the linked post is
--                            feed_listed, so a community-only share is usable.
--   p_visibility           — profile_posts.visibility for the announcement post
--                            (public / followers / friends / private).
--
-- A new parameter means a new signature: drop the fifteen-parameter form (0111)
-- first so PostgREST does not see two overloads.
-- ---------------------------------------------------------------------------------

drop function if exists public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text, uuid, integer
);

create or replace function public.publish_marketplace_asset(
  p_kind                 text,
  p_payload              jsonb,
  p_description          text default '',
  p_category             text default 'other',
  p_tags                 jsonb default '[]'::jsonb,
  p_connectors           jsonb default '[]'::jsonb,
  p_parent_id            uuid default null,
  p_body                 text default null,
  p_share_to_feed        boolean default true,
  p_price_usdc           numeric default 0,
  p_seller_wallet        text default null,
  p_media                jsonb default '[]'::jsonb,
  p_subcategory          text default '',
  p_source_post_id       uuid default null,
  p_royalty_bps          integer default 0,
  p_list_in_marketplace  boolean default true,
  p_visibility           text default 'public'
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
  v_lineage         text;
  v_forked_from     text;
  v_feed_listed     boolean;
  v_listed          boolean;
  v_visibility      text;
  v_fork_origin     text := '';
  v_royalty         integer := least(greatest(coalesce(p_royalty_bps, 0), 0), 3000);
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
  if v_price > 0 and (length(v_wallet) < 32 or length(v_wallet) > 44) then
    raise exception 'a paid listing needs a payout wallet' using errcode = '22023';
  end if;

  v_payload := public.sanitize_asset_payload(p_kind, p_payload);
  if v_payload is null then
    raise exception 'nothing to publish' using errcode = '22023';
  end if;

  -- Paid listings live on the shelf: a price with nowhere to browse is a trap.
  v_listed := coalesce(p_list_in_marketplace, true) or v_price > 0;
  v_feed_listed := coalesce(p_share_to_feed, true)
    and p_kind not in ('bot', 'agent', 'theme')
    and v_price = 0;
  -- Bots/agents/themes have no feed card — they must land on the shelf.
  if p_kind in ('bot', 'agent', 'theme') then
    v_listed := true;
  end if;
  if not v_listed and not v_feed_listed then
    raise exception 'pick a destination' using errcode = '22023';
  end if;

  v_visibility := case
    when coalesce(p_visibility, '') in ('public', 'followers', 'friends', 'private')
      then p_visibility
    else 'public'
  end;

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

  if p_kind = 'widget' then
    v_lineage := nullif(left(coalesce(v_payload -> 'lineage' ->> 'id', ''), 64), '');
    v_forked_from := nullif(left(coalesce(v_payload -> 'lineage' -> 'forkedFrom' ->> 'lineageId', ''), 64), '');
    v_fork_origin := left(coalesce(v_payload -> 'lineage' ->> 'originAuthorUsername', ''), 64);
  end if;

  if v_wallet <> '' then
    update public.profiles set payout_wallet = v_wallet where id = v_uid;
  end if;

  v_preview := case
    when v_price > 0 then public.asset_locked_preview(p_kind, v_payload)
    else public.asset_preview(p_kind, v_payload)
  end || jsonb_build_object('assetId', v_id, 'rootId', v_root)
     || case when v_price > 0 then jsonb_build_object('priceUsdc', v_price) else '{}'::jsonb end;

  insert into public.profile_posts (profile_id, body, kind, artifact, feed_listed, visibility)
    values (
      v_uid,
      nullif(btrim(coalesce(p_body, '')), ''),
      p_kind,
      v_preview,
      v_feed_listed,
      v_visibility
    )
    returning id into v_post_id;

  insert into public.marketplace_assets (
    id, kind, root_id, parent_id, version,
    author_id, author_username, origin_author_id, origin_author_username,
    title, description, category, subcategory, tags, connectors,
    payload, media, post_id, published_at, price_usdc, seller_wallet,
    lineage_id, forked_from_lineage_id, royalty_bps, unlisted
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
    v_post_id, v_published_at, v_price, v_wallet,
    v_lineage, v_forked_from, v_royalty, not v_listed
  );

  insert into public.marketplace_activity (
    kind, asset_id, lineage_id, actor_id, actor_username, title, kind_of,
    origin_username, origin_lineage_id
  ) values (
    case when v_forked_from is not null then 'forked' else 'published' end,
    v_id, v_lineage, v_uid, coalesce(v_username, ''),
    left(coalesce(v_payload ->> 'title', ''), 120), p_kind,
    case when v_forked_from is not null then v_fork_origin else '' end,
    v_forked_from
  );

  return query select v_id, v_post_id, v_version, v_root, v_published_at;
end;
$$;

grant execute on function public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text, uuid, integer, boolean, text
) to authenticated;

-- Community-only shares are unlisted on the shelf but still installable from the
-- feed card. The shelf stays filtered by `not unlisted`; installs also accept a
-- feed_listed linked post. Body otherwise matches 0103.
create or replace function public.marketplace_asset_install(p_asset_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.marketplace_assets;
  v_uid uuid := (select auth.uid());
  v_actor text := '';
begin
  select a.* into v_row
    from public.marketplace_assets a
    left join public.profile_posts p on p.id = a.post_id
   where a.id = p_asset_id
     and (not a.unlisted or coalesce(p.feed_listed, false));
  if not found then
    return null;
  end if;

  if v_row.price_usdc > 0 and not public.marketplace_has_asset_access(p_asset_id) then
    return jsonb_build_object(
      'error', 'payment_required',
      'assetId', v_row.id,
      'kind', v_row.kind,
      'title', v_row.title,
      'priceUsdc', v_row.price_usdc,
      'sellerWallet', v_row.seller_wallet,
      'authorUsername', v_row.author_username
    );
  end if;

  update public.marketplace_assets
    set install_count = install_count + 1
    where id = p_asset_id
    returning * into v_row;

  if v_row.post_id is not null then
    update public.profile_posts set install_count = install_count + 1 where id = v_row.post_id;
  end if;

  if v_uid is not null then
    select p.username into v_actor from public.profiles p where p.id = v_uid;
  end if;

  insert into public.marketplace_activity (
    kind, asset_id, lineage_id, actor_id, actor_username, title, kind_of, origin_username
  ) values (
    'installed', v_row.id, v_row.lineage_id, v_uid, coalesce(v_actor, ''),
    v_row.title, v_row.kind, coalesce(v_row.author_username, '')
  );

  return jsonb_build_object(
    'assetId', v_row.id,
    'kind', v_row.kind,
    'rootId', v_row.root_id,
    'parentId', v_row.parent_id,
    'version', v_row.version,
    'authorId', v_row.author_id,
    'authorUsername', v_row.author_username,
    'originAuthorUsername', v_row.origin_author_username,
    'title', v_row.title,
    'description', v_row.description,
    'category', v_row.category,
    'tags', v_row.tags,
    'connectors', v_row.connectors,
    'publishedAt', v_row.published_at,
    'priceUsdc', v_row.price_usdc,
    'lineageId', v_row.lineage_id,
    'forkedFromLineageId', v_row.forked_from_lineage_id,
    'viewCount', v_row.view_count,
    'payload', v_row.payload
  );
end;
$$;

grant execute on function public.marketplace_asset_install(uuid) to anon, authenticated;
