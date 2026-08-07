-- ---------------------------------------------------------------------------------
-- Lineage stops being a claim the publisher makes about themselves.
--
-- Three fields on a publish came straight out of the client's payload jsonb:
--
--   payload.lineage.id                     -> marketplace_assets.lineage_id
--   payload.lineage.forkedFrom.lineageId   -> marketplace_assets.forked_from_lineage_id
--   payload.lineage.originAuthorUsername   -> marketplace_activity.origin_username
--
-- The asset's OWN origin_author_id/username were already derived server-side (from the
-- parent asset row, or from the shared post's row), so those were never forgeable. The
-- three above were: anyone could publish a widget declaring someone else's lineage id,
-- and it would then appear in that lineage's version list; or declare "forked from
-- @someone" and have the activity stream repeat it as fact.
--
-- Enforced with triggers rather than by re-issuing publish_marketplace_asset, for two
-- reasons: re-declaring a 150-line function to change three lines is how a stale
-- parameter list silently forks into a second overload, and a trigger also covers
-- direct INSERTs, which an RPC-only check never would.
-- ---------------------------------------------------------------------------------

-- 1. A lineage id that already belongs to a DIFFERENT author may only be reused when
--    the server can corroborate the link itself:
--
--      * parent_id      — this publish descends from a real marketplace asset, or
--      * origin_author  — differs from the publisher, which only happens on the
--                         feed-share path, where it was read out of the post row.
--
--    Both legitimate client flows already send one: republishing an installed asset
--    passes parentAssetId from its install-time origin stamp, and publishing from
--    someone's post passes sourcePostId. A bare publish carrying a stranger's lineage
--    is the forgery case, and is refused rather than quietly stripped — dropping the
--    claim would leave a widget whose history silently ends, which is worse than an
--    error the publisher can act on.
create or replace function public.tg_verify_lineage_claim()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_originator uuid;
begin
  if new.lineage_id is null then
    return new;
  end if;
  if new.parent_id is not null or new.origin_author_id is distinct from new.author_id then
    return new;
  end if;
  -- Ownership is the author of the EARLIEST asset in the lineage, not "anyone who has
  -- published into it". Those differ as soon as a second author contributes a version:
  -- checking membership instead of origin would lock the originator out of their own
  -- lineage the moment someone else published a descendant of it.
  select a.author_id into v_originator
    from public.marketplace_assets a
   where a.lineage_id = new.lineage_id
   order by a.published_at asc, a.id asc
   limit 1;
  if v_originator is not null and v_originator is distinct from new.author_id then
    raise exception 'that lineage belongs to another author'
      using errcode = '42501',
            hint = 'Publish it as a new version of the asset you installed, or fork it to start your own lineage.';
  end if;
  return new;
end $$;

drop trigger if exists marketplace_assets_verify_lineage on public.marketplace_assets;
create trigger marketplace_assets_verify_lineage
  before insert on public.marketplace_assets
  for each row execute function public.tg_verify_lineage_claim();

-- 2. The activity stream's "forked from @who" is derived, never accepted. The truth is
--    whoever published the earliest asset carrying that lineage — a fact the table
--    already holds, so there is no reason to take the publisher's word for it.
--
--    Only the fork rows are touched: 'installed' rows carry the asset author read from
--    the asset row, which was never client-supplied. A fork of a lineage that was never
--    published resolves to nobody, and says nothing rather than repeating a claim it
--    cannot check.
create or replace function public.tg_derive_activity_origin()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_origin text;
begin
  if new.origin_lineage_id is null then
    return new;
  end if;
  select a.author_username into v_origin
    from public.marketplace_assets a
   where a.lineage_id = new.origin_lineage_id
   order by a.published_at asc, a.id asc
   limit 1;
  new.origin_username := coalesce(v_origin, '');
  return new;
end $$;

drop trigger if exists marketplace_activity_derive_origin on public.marketplace_activity;
create trigger marketplace_activity_derive_origin
  before insert on public.marketplace_activity
  for each row execute function public.tg_derive_activity_origin();

comment on function public.tg_verify_lineage_claim() is
  'Refuses a publish that claims another author''s lineage id with no parent asset and no shared-post origin to back it (0107).';
comment on function public.tg_derive_activity_origin() is
  'Overwrites a fork activity row''s origin_username with the earliest publisher of that lineage, so the credit cannot be typed by the forker (0107).';
