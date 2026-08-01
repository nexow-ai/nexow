-- THE PAYWALL AT THE *POST* BOUNDARY, AND THE NUMBERS A CARD NEEDS.
--
-- 0103 gave every marketplace asset a backing `profile_posts` row so that likes,
-- comments, reactions and realtime would work for every listing rather than only for
-- free shared ones. That was right, and it opened a hole: the post's `artifact` is
-- written from `asset_preview()` — the FULL payload — and `profile_posts` is read
-- straight off the table by half a dozen surfaces (the post modal, the permalink
-- page, profile feeds, boards) as well as by `community_widget_import`.
--
-- So a priced widget's code was one public post read away, and the catalogue's
-- careful `asset_locked_preview` swap was being routed around by the listing's own
-- social surface. Everything below follows from closing that:
--
--   1. A PRICED LISTING'S POST CARRIES THE LOCKED PREVIEW. Same projection the
--      catalogue uses. The pitch is public; the product is not.
--
--   2. THE MARKETPLACE STAMPS SURVIVE SANITIZING. `sanitize_widget_artifact` rebuilds
--      a widget artifact from a whitelist, which silently dropped `assetId` — so an
--      install from a feed card fell back to the legacy post-import path: it never
--      counted against the asset, never stamped marketplace provenance, and (once a
--      priced asset had a post) never consulted the paywall. `assetId`, `rootId`,
--      `locked` and `priceUsdc` now ride through, which is what lets a community card
--      install through the same gated RPC the Marketplace panel uses.
--
--   3. `feed_listed` IS ACTUALLY READ. 0103 added the flag and nothing filtered on
--      it, so bot/agent/theme listings — which have no feed card to render — were
--      being advertised as near-empty text posts. Now the discover feed honours it,
--      and priced widgets/screens/workspaces become feed-listed, because a locked
--      preview is exactly what makes advertising them safe.
--
--   4. CARDS GET THEIR SIGNALS. browse returns views, forks, likes and comments
--      alongside installs, so a catalogue card can show what a listing page shows.
--
--   5. FORKS ARE ATTRIBUTABLE LIVE. `marketplace_activity.origin_lineage_id` records
--      WHICH lineage a fork came off, so an open catalogue can bump the forked
--      listing's counter the moment somebody forks it.

-- ---------------------------------------------------------------------------------
-- 1. The stamps survive the widget sanitizer
-- ---------------------------------------------------------------------------------

-- Appended to whatever the whitelist built, rather than folded into it: these keys
-- exist only on marketplace-published artifacts, and a hand-composed feed post must
-- not grow four null fields because of them.
--
-- None of the four is trusted for anything but rendering. `assetId` selects which
-- listing an install RPC is asked about — and that RPC re-checks entitlement itself
-- — while `priceUsdc` is a label; the amount actually charged comes from the
-- server's order quote. A forged stamp can therefore mislabel a card, never buy or
-- unlock anything.
create or replace function public.widget_artifact_market_stamps(p_artifact jsonb)
returns jsonb
language sql
immutable
as $$
  select
    case
      when coalesce(p_artifact ->> 'assetId', '') ~ '^[0-9a-fA-F-]{36}$'
        then jsonb_build_object('assetId', p_artifact ->> 'assetId')
      else '{}'::jsonb
    end
    || case
      when coalesce(p_artifact ->> 'rootId', '') ~ '^[0-9a-fA-F-]{36}$'
        then jsonb_build_object('rootId', p_artifact ->> 'rootId')
      else '{}'::jsonb
    end
    || case
      when coalesce(p_artifact -> 'locked', 'false'::jsonb) = 'true'::jsonb
        then jsonb_build_object('locked', true)
      else '{}'::jsonb
    end
    || case
      when jsonb_typeof(p_artifact -> 'priceUsdc') = 'number'
        and (p_artifact ->> 'priceUsdc')::numeric > 0
        then jsonb_build_object('priceUsdc', round((p_artifact ->> 'priceUsdc')::numeric, 2))
      else '{}'::jsonb
    end;
$$;

comment on function public.widget_artifact_market_stamps(jsonb) is
  'The marketplace identity a widget artifact carries through sanitizing: which listing it is, its lineage root, whether it is showing a locked preview, and the sticker price. Display + RPC addressing only — never an authority for entitlement or amount.';

-- Re-declared as 0102''s function with the stamps merged on. Everything else is
-- byte-identical: the whitelist, the scope echo, the version cap, the chat rule.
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
      'scope', jsonb_build_object(
        'versions', case when p_artifact #>> '{scope,versions}' = 'all' then 'all' else 'latest' end,
        'chat', coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
      ),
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
    || case
      when coalesce(p_artifact #> '{scope,chat}', 'false'::jsonb) = 'true'::jsonb
        and public.sanitize_widget_chat(p_artifact -> 'chat') is not null
        then jsonb_build_object('chat', public.sanitize_widget_chat(p_artifact -> 'chat'))
      else '{}'::jsonb
    end
    -- Which listing this is, and whether it is showing a locked preview. Without
    -- these an install from a feed card cannot address the gated install RPC, which
    -- is the whole reason a priced listing may safely have a feed card at all.
    || public.widget_artifact_market_stamps(p_artifact)
  end;
$$;

comment on function public.sanitize_widget_artifact(jsonb) is
  'Publish projection for a widget: its identity and commit record (lineage, history, provenance), the code the author chose to send — the active version by default, every version when scope.versions = ''all'', and the build conversation (with version prompts) only when scope.chat is true — and its marketplace stamps (assetId/rootId/locked/priceUsdc). Token spend, AI mode, attachments and reasoning never pass.';

-- ---------------------------------------------------------------------------------
-- 2. Fork attribution on the activity stream
-- ---------------------------------------------------------------------------------

-- 0103 recorded a fork's OWN lineage but not the one it came off, so nothing could
-- answer "did anyone just fork the listing I am looking at?" without a re-query.
alter table public.marketplace_activity
  add column if not exists origin_lineage_id text;

create index if not exists marketplace_activity_origin_lineage_idx
  on public.marketplace_activity (origin_lineage_id, created_at desc)
  where origin_lineage_id is not null;

comment on column public.marketplace_activity.origin_lineage_id is
  'For a fork: the lineage that was forked. Lets an open catalogue bump the source listing''s fork counter live.';

update public.marketplace_activity a
  set origin_lineage_id = m.forked_from_lineage_id
  from public.marketplace_assets m
  where m.id = a.asset_id
    and a.kind = 'forked'
    and a.origin_lineage_id is null
    and m.forked_from_lineage_id is not null;

-- ---------------------------------------------------------------------------------
-- 3. Publish — the post gets the pitch, not the product
-- ---------------------------------------------------------------------------------

create or replace function public.publish_marketplace_asset(
  p_kind          text,
  p_payload       jsonb,
  p_description   text default '',
  p_category      text default 'other',
  p_tags          jsonb default '[]'::jsonb,
  p_connectors    jsonb default '[]'::jsonb,
  p_parent_id     uuid default null,
  p_body          text default null,
  p_share_to_feed boolean default true,
  p_price_usdc    numeric default 0,
  p_seller_wallet text default null,
  p_media         jsonb default '[]'::jsonb,
  p_subcategory   text default '',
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
  v_lineage         text;
  v_forked_from     text;
  v_feed_listed     boolean;
  v_fork_origin     text := '';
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

  -- Bots, agents and themes have no feed card to render — a post for one shows as a
  -- near-empty text post, which is why they are created unlisted and the discover
  -- feed now honours the flag. PRICED listings, by contrast, ARE advertised: their
  -- post carries the locked preview, so the feed card can show the pitch and a Buy
  -- button exactly as the catalogue does. That is the whole point of locking it.
  v_feed_listed := coalesce(p_share_to_feed, true)
    and p_kind not in ('bot', 'agent', 'theme');

  -- The post is a PITCH for a priced listing and the thing itself for a free one.
  -- `asset_locked_preview` is the same projection the catalogue and the listing page
  -- use, so there is exactly one definition of what an unpaid viewer may see.
  v_preview := case
    when v_price > 0 then public.asset_locked_preview(p_kind, v_payload)
    else public.asset_preview(p_kind, v_payload)
  end || jsonb_build_object('assetId', v_id, 'rootId', v_root)
     || case when v_price > 0 then jsonb_build_object('priceUsdc', v_price) else '{}'::jsonb end;

  insert into public.profile_posts (profile_id, body, kind, artifact, feed_listed)
    values (v_uid, nullif(btrim(coalesce(p_body, '')), ''), p_kind, v_preview, v_feed_listed)
    returning id into v_post_id;

  insert into public.marketplace_assets (
    id, kind, root_id, parent_id, version,
    author_id, author_username, origin_author_id, origin_author_username,
    title, description, category, subcategory, tags, connectors,
    payload, media, post_id, published_at, price_usdc, seller_wallet,
    lineage_id, forked_from_lineage_id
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
    v_lineage, v_forked_from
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
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text, uuid
) to authenticated;

-- ---------------------------------------------------------------------------------
-- 4. Repricing a live listing re-locks (or unlocks) its post
-- ---------------------------------------------------------------------------------

-- 0065 froze `profile_posts.artifact` after insert, and 0099 opened exactly one
-- exception (a link post's card following its edited body). Re-projecting a listing's
-- post when its PRICE changes is a second, narrower one: the artifact is not being
-- rewritten by its author, it is being recomputed by the server from the frozen
-- `marketplace_assets.payload` — which the asset freeze trigger still protects.
--
-- Gated on a transaction-local GUC rather than on a role or a shape check, following
-- 0091's suppress-follow-notify idiom: only code that sets the marker inside its own
-- transaction gets through, so `authenticated`'s UPDATE grant is unaffected and there
-- is no new bypass for a client PATCH.
create or replace function public.tg_freeze_post_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Kind is immutable except between the two card-less/link shapes.
  if old.kind is distinct from new.kind
     and (old.kind not in ('text', 'link') or new.kind not in ('text', 'link')) then
    raise exception 'a post''s kind cannot be changed';
  end if;
  if old.artifact is distinct from new.artifact then
    if coalesce(current_setting('nexow.relock_listing_post', true), '') = 'on' then
      return new;
    end if;
    -- Only the text↔link pair may swap its artifact, and only for a link
    -- snapshot (or dropping the card entirely).
    if not (old.kind in ('text', 'link') and new.kind in ('text', 'link')
            and (new.artifact is null or new.artifact ->> 'kind' = 'link')) then
      raise exception 'a published artifact cannot be changed';
    end if;
  end if;
  return new;
end $$;

comment on function public.tg_freeze_post_artifact() is
  'A published artifact is immutable, with two exceptions: a link post''s card may follow its edited body (0099), and a listing''s post may be re-projected by the server when the listing''s price changes (0104, gated on nexow.relock_listing_post).';

-- Price is deliberately mutable — an author may put a price on last month's free
-- listing, or drop one to zero. Either way the backing post's artifact has to follow,
-- or the pitch and the product fall out of step: pricing a free listing would leave
-- its code sitting in a public post, and freeing a priced one would leave a locked
-- card nobody can install from.
create or replace function public.marketplace_asset_post_relock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.post_id is null or new.price_usdc is not distinct from old.price_usdc then
    return new;
  end if;

  -- Transaction-local, and cleared below: the window in which the artifact freeze
  -- yields is exactly this one statement.
  perform set_config('nexow.relock_listing_post', 'on', true);

  update public.profile_posts
    set artifact = (
      case
        when new.price_usdc > 0 then public.asset_locked_preview(new.kind, new.payload)
        else public.asset_preview(new.kind, new.payload)
      end
      || jsonb_build_object('assetId', new.id, 'rootId', new.root_id)
      || case when new.price_usdc > 0 then jsonb_build_object('priceUsdc', new.price_usdc) else '{}'::jsonb end
    ),
    -- A listing that becomes free after being sold keeps its card; one that becomes
    -- priced keeps its card too, now locked. Only the withdrawal path unlists.
    feed_listed = feed_listed and not new.unlisted
    where id = new.post_id;

  perform set_config('nexow.relock_listing_post', 'off', true);

  return new;
end;
$$;

drop trigger if exists marketplace_assets_post_relock on public.marketplace_assets;
create trigger marketplace_assets_post_relock
  after update of price_usdc on public.marketplace_assets
  for each row execute function public.marketplace_asset_post_relock();

-- Retracting a listing takes its card off the shelf; re-listing puts it back. The
-- post itself survives either way — its likes and comments are a conversation, not
-- an advertisement, and deleting them because an author repriced would be wrong.
create or replace function public.marketplace_asset_post_relist()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.post_id is null or new.unlisted is not distinct from old.unlisted then
    return new;
  end if;
  update public.profile_posts
    set feed_listed = not new.unlisted and new.kind not in ('bot', 'agent', 'theme')
    where id = new.post_id;
  return new;
end;
$$;

drop trigger if exists marketplace_assets_post_relist on public.marketplace_assets;
create trigger marketplace_assets_post_relist
  after update of unlisted on public.marketplace_assets
  for each row execute function public.marketplace_asset_post_relist();

-- ---------------------------------------------------------------------------------
-- 5. The discover feed honours feed_listed
-- ---------------------------------------------------------------------------------

drop function if exists public.community_feed(text, timestamptz, integer, text, text, text);

create function public.community_feed(
  p_mode       text default 'discover',
  p_before     timestamptz default null,
  p_limit      integer default 20,
  p_kind       text default null,
  p_media_type text default null,
  p_tag        text default null
)
returns table (
  id                   uuid,
  profile_id           uuid,
  body                 text,
  kind                 text,
  artifact             jsonb,
  visibility           text,
  created_at           timestamptz,
  updated_at           timestamptz,
  like_count           integer,
  comment_count        integer,
  install_count        integer,
  author_username      text,
  author_display_name  text,
  author_avatar_url    text,
  author_country_code  text,
  author_accent_color  text,
  author_profile_theme jsonb,
  liked_by_viewer      boolean,
  following_author     boolean,
  media                jsonb
)
language sql
stable
as $$
  select
    p.id,
    p.profile_id,
    p.body,
    p.kind,
    case
      when p.kind = 'widget' then public.sanitize_widget_artifact(p.artifact)
      else p.artifact
    end as artifact,
    p.visibility,
    p.created_at,
    p.updated_at,
    p.like_count,
    p.comment_count,
    p.install_count,
    pr.username,
    pr.display_name,
    pr.avatar_url,
    case when pr.show_country_on_posts then pr.country_code else null end,
    case when pr.show_accent_on_posts then pr.accent_color else null end,
    pr.profile_theme,
    exists (
      select 1 from public.profile_post_likes l
      where l.post_id = p.id and l.profile_id = (select auth.uid())
    ) as liked_by_viewer,
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = (select auth.uid()) and f.following_id = p.profile_id
    ) as following_author,
    coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.position)
        from public.profile_post_media m
        where m.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    -- Listing-backing posts that exist only to carry likes/comments/reactions stay
    -- out of the shelf. They remain readable, likeable and commentable in place.
    and p.feed_listed
    and (p_before is null or p.created_at < p_before)
    and (p_kind is null or p.kind = p_kind)
    and (
      p_media_type is null
      or exists (
        select 1 from public.profile_post_media m
        where m.post_id = p.id and m.media_type = p_media_type
      )
    )
    and (
      public.hashtag_pattern(p_tag) is null
      or p.body ~* public.hashtag_pattern(p_tag)
    )
    and (
      p_mode is distinct from 'following'
      or exists (
        select 1 from public.profile_follows f2
        where f2.follower_id = (select auth.uid()) and f2.following_id = p.profile_id
      )
    )
    and (
      p_mode is distinct from 'contacts'
      or exists (
        select 1 from public.profile_contacts c
        where (select auth.uid()) in (c.profile_a, c.profile_b)
          and p.profile_id in (c.profile_a, c.profile_b)
          and p.profile_id <> (select auth.uid())
      )
    )
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = (select auth.uid()) and b.blocked_id = p.profile_id)
         or (b.blocker_id = p.profile_id and b.blocked_id = (select auth.uid()))
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.community_feed(text, timestamptz, integer, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 6. Browse — the signals a card shows
-- ---------------------------------------------------------------------------------

-- Views, forks, likes and comments join installs. A catalogue card and a listing page
-- were showing different amounts of truth about the same listing, which made the card
-- feel like a stub of the page rather than a summary of it.
drop function if exists public.browse_marketplace_assets(text, text, text, text, text, int, int, text);

create or replace function public.browse_marketplace_assets(
  p_kind      text default null,
  p_query     text default null,
  p_category  text default null,
  p_connector text default null,
  p_sort      text default 'installs',
  p_limit     int default 24,
  p_offset    int default 0,
  p_price     text default null
)
returns table (
  asset_id               uuid,
  kind                   text,
  root_id                uuid,
  parent_id              uuid,
  version                integer,
  title                  text,
  description            text,
  category               text,
  subcategory            text,
  tags                   jsonb,
  connectors             jsonb,
  install_count          integer,
  view_count             integer,
  fork_count             integer,
  like_count             integer,
  comment_count          integer,
  published_at           timestamptz,
  author_id              uuid,
  author_username        text,
  author_display_name    text,
  author_avatar_url      text,
  origin_author_username text,
  is_remake              boolean,
  lineage_size           integer,
  lineage_id             text,
  preview                jsonb,
  post_id                uuid,
  price_usdc             numeric,
  seller_wallet          text,
  owned                  boolean,
  cover                  jsonb
)
language sql
stable
security invoker
as $$
  with latest as (
    select distinct on (a.root_id, a.author_id) a.*
    from public.marketplace_assets a
    where not a.unlisted
      and (p_kind is null or trim(p_kind) = '' or a.kind = trim(p_kind))
    order by a.root_id, a.author_id, a.version desc, a.published_at desc
  ),
  -- The facet filters stay INSIDE this CTE, ahead of the per-row entitlement check:
  -- marketplace_has_asset_access runs an exists() per row, and evaluating it for
  -- rows the filters are about to discard is the difference between one page's work
  -- and the whole catalogue's. The same reasoning keeps fork/social counts in the
  -- OUTER target list, where they are computed for one page of rows.
  scoped as (
    select l.*, public.marketplace_has_asset_access(l.id) as has_access
    from latest l
    where (
        p_category is null or trim(p_category) = ''
        or l.category = trim(p_category)
      )
      and (
        p_connector is null or trim(p_connector) = ''
        or l.connectors ? trim(p_connector)
      )
      and (
        p_price is null or trim(p_price) = ''
        or (trim(p_price) = 'free' and l.price_usdc <= 0)
        or (trim(p_price) = 'paid' and l.price_usdc > 0)
      )
  )
  select
    s.id,
    s.kind,
    s.root_id,
    s.parent_id,
    s.version,
    s.title,
    s.description,
    s.category,
    s.subcategory,
    s.tags,
    s.connectors,
    s.install_count,
    s.view_count,
    -- "Others built on this" — the strongest trust signal a listing carries, and
    -- until now only the detail page could show it.
    case
      when s.lineage_id is null then 0
      else (
        select count(*)::int
        from public.marketplace_assets f
        where f.forked_from_lineage_id = s.lineage_id and not f.unlisted
      )
    end,
    coalesce(pp.like_count, 0),
    coalesce(pp.comment_count, 0),
    s.published_at,
    s.author_id,
    coalesce(pr.username, s.author_username),
    pr.display_name,
    pr.avatar_url,
    s.origin_author_username,
    s.author_id is distinct from s.origin_author_id,
    (select count(*)::int from public.marketplace_assets x where x.root_id = s.root_id),
    s.lineage_id,
    -- The paywall: an unpaid priced asset ships its pitch, never its product.
    case
      when s.price_usdc > 0 and not s.has_access then public.asset_locked_preview(s.kind, s.payload)
      else public.asset_preview(s.kind, s.payload)
    end,
    s.post_id,
    s.price_usdc,
    s.seller_wallet,
    s.has_access,
    s.media -> 0
  from scoped s
  left join public.profiles pr on pr.id = s.author_id
  left join public.profile_posts pp on pp.id = s.post_id
  where (
      p_query is null or length(trim(p_query)) < 2
      or s.title ilike '%' || trim(p_query) || '%'
      or s.description ilike '%' || trim(p_query) || '%'
      or s.subcategory ilike '%' || trim(p_query) || '%'
      or s.author_username ilike '%' || trim(p_query) || '%'
      or s.origin_author_username ilike '%' || trim(p_query) || '%'
      or pr.display_name ilike '%' || trim(p_query) || '%'
      or exists (
        select 1 from jsonb_array_elements_text(s.tags) t where t ilike '%' || trim(p_query) || '%'
      )
    )
  order by
    case when p_sort = 'recent' then extract(epoch from s.published_at)
         else s.install_count::double precision end desc,
    s.published_at desc
  limit least(greatest(coalesce(p_limit, 24), 1), 48)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

grant execute on function public.browse_marketplace_assets(text, text, text, text, text, int, int, text)
  to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 7. Backfill — close the hole on everything already published
-- ---------------------------------------------------------------------------------

-- The backfill rewrites frozen artifacts, so it opens the same window the relock
-- trigger uses. Transaction-local: it is gone the moment this migration commits.
select set_config('nexow.relock_listing_post', 'on', true);

-- Every priced listing published before this migration has its product sitting in a
-- public post. Re-project those posts through the locked preview.
update public.profile_posts p
  set artifact = public.asset_locked_preview(a.kind, a.payload)
    || jsonb_build_object('assetId', a.id, 'rootId', a.root_id, 'priceUsdc', a.price_usdc)
  from public.marketplace_assets a
  where a.post_id = p.id
    and a.price_usdc > 0;

-- Free listings keep their payload but gain the stamps, so installing from a feed
-- card counts against the asset and stamps provenance instead of falling through to
-- the legacy import path.
update public.profile_posts p
  set artifact = p.artifact || jsonb_build_object('assetId', a.id, 'rootId', a.root_id)
  from public.marketplace_assets a
  where a.post_id = p.id
    and a.price_usdc <= 0
    and coalesce(p.artifact ->> 'assetId', '') = '';

-- Bot / agent / theme listings have no feed card; take them off the shelf they were
-- never meant to be on. Withdrawn listings go with them.
update public.profile_posts p
  set feed_listed = false
  from public.marketplace_assets a
  where a.post_id = p.id
    and p.feed_listed
    and (a.kind in ('bot', 'agent', 'theme') or a.unlisted);

select set_config('nexow.relock_listing_post', 'off', true);
