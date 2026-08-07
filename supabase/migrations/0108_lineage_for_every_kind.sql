-- ---------------------------------------------------------------------------------
-- Every published asset gets a lineage, not just widgets.
--
-- lineage_id was lifted out of the payload only when p_kind = 'widget', because only
-- widgets mint one client-side (they have a version history to hang it on). Since 0104
-- made bots, agents and themes sellable, half the catalogue could be bought, forked and
-- resold with no traceable identity at all: `widget_lineage()` returned nothing for
-- them, and a fork looked like an unrelated first publish.
--
-- What a non-widget CAN have is asset-level lineage — this listing is version N of the
-- same thing, and it descends from that one. That is what the lineage sheet reads and
-- what the marketplace needs to attribute a resale. What it cannot have yet is
-- per-COMMIT authorship: bots, agents and themes carry no version array, so there are
-- no commits to attribute. Giving them one is a change to those editors, not to this.
--
-- Done as a BEFORE trigger for the same reason as 0107: re-declaring the publish RPC to
-- flip one condition is how a stale parameter list forks into a dead second overload.
-- The trigger name matters — BEFORE triggers fire in alphabetical order, and `lift`
-- must run before `verify` so the ownership check sees the lineage that was just
-- resolved rather than a null.
-- ---------------------------------------------------------------------------------

create or replace function public.tg_lift_asset_lineage()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.lineage_id is not null then
    return new;
  end if;

  -- A descendant continues its parent's lineage: that is what makes it a VERSION of
  -- the same asset rather than a new one that happens to look similar.
  if new.parent_id is not null then
    select a.lineage_id into new.lineage_id
      from public.marketplace_assets a
     where a.id = new.parent_id;
  end if;

  -- Otherwise this listing starts its own. Derived from the asset id so it is stable,
  -- unique without a lookup, and recognisable as server-minted — a widget's own id is
  -- minted on the device that built it, long before any publish.
  new.lineage_id := coalesce(new.lineage_id, 'ml-' || replace(new.id::text, '-', ''));
  return new;
end $$;

drop trigger if exists marketplace_assets_lift_lineage on public.marketplace_assets;
create trigger marketplace_assets_lift_lineage
  before insert on public.marketplace_assets
  for each row execute function public.tg_lift_asset_lineage();

comment on function public.tg_lift_asset_lineage() is
  'Gives every asset a lineage: inherited from its parent when it has one, otherwise minted from its id. Widgets still bring their own from the payload (0108).';

-- Existing listings predate this and have no lineage. Backfill in dependency order so a
-- child adopts the root it descends from rather than minting its own: order by version
-- means a parent is always resolved before the children that point at it.
do $$
declare
  r record;
  v_parent_lineage text;
begin
  for r in
    select id, parent_id from public.marketplace_assets
     where lineage_id is null
     order by version asc, published_at asc
  loop
    v_parent_lineage := null;
    if r.parent_id is not null then
      select a.lineage_id into v_parent_lineage
        from public.marketplace_assets a where a.id = r.parent_id;
    end if;
    update public.marketplace_assets
       set lineage_id = coalesce(v_parent_lineage, 'ml-' || replace(r.id::text, '-', ''))
     where id = r.id;
  end loop;
end $$;
