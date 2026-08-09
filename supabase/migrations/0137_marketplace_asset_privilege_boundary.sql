-- ---------------------------------------------------------------------------------
-- The marketplace paywall becomes a PRIVILEGE, not a convention.
--
-- Every lock built since 0081 is a projection: `browse_marketplace_assets` and
-- `marketplace_asset_detail` read the whole row and hand back
-- `asset_locked_preview(kind, payload)` when the caller has not paid. That is the
-- right shape for a read path, but it was the ONLY thing standing between a paid
-- listing and the world, because 0061 — written before paid assets existed — left
-- the table underneath it open:
--
--     create policy "Marketplace assets are public"
--       on public.marketplace_assets for select using (true);
--     grant select on table public.marketplace_assets to anon, authenticated;
--
-- `payload` is the product. With the anon key that ships in every bundle,
--
--     GET /rest/v1/marketplace_assets?select=payload&price_usdc=gt.0
--
-- returned the full source of every paid listing: no login, no order, no install
-- count, no royalty. 0104 closed exactly this leak on the backing `profile_posts`
-- row and left the table it copies from readable.
--
-- The fix has to move the boundary rather than add a seventh careful `case`:
--
--   1. the two catalogue RPCs that legitimately read `payload` become SECURITY
--      DEFINER, so they keep working when the caller loses the column;
--   2. `payload` is revoked at the column level — the RPCs become the only way to
--      read it, and their existing access checks become load-bearing instead of
--      advisory;
--   3. writes are narrowed to the columns the app actually writes, as a WHITELIST,
--      so a column added tomorrow is closed by default. Enumerating what may NOT
--      change is how `lineage_id`, `view_count` and `install_count` ended up
--      writable: they were added (0103) after the freeze list (0061) was written;
--   4. payloads are sanitized AT REST, the way `profile_posts` (0065) and
--      `shared_screens` (0092) already are, so the sanitizer is not something a
--      direct INSERT can walk around.
--
-- Nothing here re-issues a function body. Privileges are changed with ALTER
-- FUNCTION against the exact live signature, which is what keeps a 15-argument
-- rewrite from forking into a dead second overload (see 0111's note, and the
-- payoff 0107/0108 got from enforcing in triggers).
-- ---------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------------
-- 1. The catalogue RPCs read the payload on the caller's behalf.
-- ---------------------------------------------------------------------------------

-- Both already compute entitlement per row and swap in the locked preview when the
-- caller has not paid; DEFINER only lets them keep reading the column the caller is
-- about to lose. Signatures are the live ones: `browse` was last declared in 0104
-- (8 args, the 7-arg original dropped in 0081/0087) and `detail` in 0103.
--
-- One behavioural delta, deliberate and small: `browse` LEFT JOINs `profile_posts`
-- for the like/comment counters on a listing's own announcement post, and that table
-- has visibility RLS. Running as owner, those counters now populate regardless of the
-- post's visibility. They are engagement counts on a post announcing a PUBLIC
-- catalogue listing — no content, no identities — and the alternative is editing a
-- 150-line body to re-check something the listing's own publicness already implies.
alter function public.browse_marketplace_assets(text, text, text, text, text, int, int, text)
  security definer
  set search_path = public;

alter function public.marketplace_asset_detail(uuid)
  security definer
  set search_path = public;

-- ---------------------------------------------------------------------------------
-- 2. `payload` leaves the client's reach.
-- ---------------------------------------------------------------------------------

-- Re-granted column by column so the catalogue keeps working — the client still
-- reads counters directly (`useAssetSocial`, `reputationLoad`) — with `payload`
-- omitted. Generated rather than typed out because a hand-written list of 26 names
-- is a list that is wrong the first time a column is added and nobody notices; a
-- column added AFTER this migration is simply ungranted, which fails loudly on the
-- next read instead of quietly exposing itself.
revoke select on table public.marketplace_assets from anon, authenticated;

do $$
declare
  v_col text;
begin
  for v_col in
    select column_name
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'marketplace_assets'
       and column_name <> 'payload'
     order by ordinal_position
  loop
    execute format(
      'grant select (%I) on table public.marketplace_assets to anon, authenticated',
      v_col
    );
  end loop;
end $$;

-- ---------------------------------------------------------------------------------
-- 3. Writes are a whitelist.
-- ---------------------------------------------------------------------------------

-- Exactly what `useMarketplaceAssets.updateListing` patches: how a listing is
-- PRESENTED and what it costs. Everything describing what the asset IS stays
-- immutable, and — unlike the freeze trigger, which can only forbid what it
-- remembers to name — a column added later is not writable until someone says so.
--
-- `install_count` and `view_count` are deliberately absent: they were writable by
-- their own author, which is a free hand on the catalogue's ranking signal. Nothing
-- legitimate needs the grant, because the functions that bump them
-- (`marketplace_asset_install`, `record_asset_view`) are SECURITY DEFINER and move
-- them as the owner.
revoke update on table public.marketplace_assets from authenticated;
grant update (price_usdc, seller_wallet, unlisted, media, subcategory)
  on table public.marketplace_assets to authenticated;

-- Publishing is `publish_marketplace_asset` (SECURITY DEFINER, so it inserts as the
-- owner and is unaffected). A direct INSERT was reachable — the RLS policy checks
-- only that you claim yourself as author — and it skipped `sanitize_asset_payload`
-- entirely, which is the whitelist that enforces the publish-scope disclosure rules
-- (0110) and the https-only avatar rule on chat authors, a field that renders in
-- every reader's browser. The "Users publish as themselves" policy is left in place:
-- it costs nothing and states the intent if the grant ever comes back.
revoke insert on table public.marketplace_assets from authenticated;

-- ---------------------------------------------------------------------------------
-- 4. Sanitize at rest.
-- ---------------------------------------------------------------------------------

-- Belt and braces behind the INSERT revoke above, and the same move 0065 made for
-- `profile_posts` after discovering that per-READ sanitizing is one un-sanitized
-- read path away from useless. Idempotent: every branch of `sanitize_asset_payload`
-- rebuilds from an explicit whitelist, so the publish RPC sanitizing first and this
-- trigger sanitizing again produce the same jsonb.
--
-- An unrecognised kind sanitizes to NULL and hits the column's NOT NULL — which is
-- the correct answer for a payload nothing knows how to make safe.
create or replace function public.tg_sanitize_marketplace_payload()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.payload := public.sanitize_asset_payload(new.kind, new.payload);
  return new;
end $$;

comment on function public.tg_sanitize_marketplace_payload() is
  'Runs every marketplace payload through sanitize_asset_payload on the way in, so the sanitizer is a property of the table rather than of one publish path.';

-- `00_` so it sorts first: BEFORE triggers fire alphabetically, and a guard should
-- inspect the row that will actually be stored. Today `lift` (0108) and `verify`
-- (0107) read columns, not the payload, so the order is not load-bearing — naming it
-- this way is what keeps that true if one of them ever learns to read it.
drop trigger if exists marketplace_assets_00_sanitize on public.marketplace_assets;
create trigger marketplace_assets_00_sanitize
  before insert on public.marketplace_assets
  for each row execute function public.tg_sanitize_marketplace_payload();

-- ---------------------------------------------------------------------------------
-- 5. The freeze list learns about lineage.
-- ---------------------------------------------------------------------------------

-- 0107 corroborates a lineage claim and 0108 mints one, both BEFORE INSERT. Neither
-- fires on UPDATE, and the freeze list — last rewritten in 0111 — never learned about
-- the lineage columns 0103 added, so a plain PATCH could re-parent a finished listing
-- into someone else's lineage and inherit its provenance. Same shape as the repricing
-- bypass 0106 closed for wallets: the RPC was guarded, the UPDATE was not.
--
-- The column grant in §3 already makes this unreachable from `authenticated`. It is
-- restated here because the freeze trigger is the guard that survives a future grant,
-- and because 0111 said it plainly: a column missing from this list is a column
-- silently exempt from it.
--
-- `install_count` and `view_count` stay OUT of the list on purpose. This trigger
-- fires for every role including the owner, so naming them here would break
-- `marketplace_asset_install` and `record_asset_view`; §3 is what protects them.
create or replace function public.marketplace_assets_freeze()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.id is distinct from old.id
     or new.kind is distinct from old.kind
     or new.root_id is distinct from old.root_id
     or new.parent_id is distinct from old.parent_id
     or new.version is distinct from old.version
     or new.author_id is distinct from old.author_id
     or new.author_username is distinct from old.author_username
     or new.origin_author_id is distinct from old.origin_author_id
     or new.origin_author_username is distinct from old.origin_author_username
     or new.payload is distinct from old.payload
     or new.published_at is distinct from old.published_at
     -- Raising a royalty after someone has already forked you rewrites a deal that
     -- was struck under the old terms. Publish a new version instead.
     or new.royalty_bps is distinct from old.royalty_bps
     -- Provenance is settled at insert (0107/0108) and never re-opened.
     or new.lineage_id is distinct from old.lineage_id
     or new.forked_from_lineage_id is distinct from old.forked_from_lineage_id
  then
    raise exception 'marketplace assets are immutable — publish a new version instead'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

comment on table public.marketplace_assets is
  'Published marketplace listings. `payload` is the product and is NOT selectable by anon/authenticated (0137) — read it through browse_marketplace_assets, marketplace_asset_detail or marketplace_asset_install, all of which check entitlement. Writes are a column whitelist, not a freeze list.';

-- ---------------------------------------------------------------------------------
-- 6. The socket carries counters, not the product.
-- ---------------------------------------------------------------------------------

-- 0103 put this table in the `supabase_realtime` publication so the catalogue's
-- counters move live. A publication with no column list replicates the WHOLE row,
-- which would make the websocket a second delivery route for `payload` — around
-- everything §2 just did, and one that a column GRANT does not obviously govern
-- (Realtime's documented default is to send the full row; the opt-in `select`
-- parameter that narrows it is a client-side request, not a server-side boundary).
--
-- A publication column list is the server-side version of the same idea: the
-- unlisted columns never reach the WAL stream at all, so no subscriber can ask for
-- them and no client-library version can change that. `install_count` and
-- `view_count` are precisely what the two subscribers read (useMarketplaceLive's
-- shelf channel and useAssetSocial's per-listing channel); `id` is required because
-- it is the replica identity.
--
-- Postgres 15+. On anything older the statement does not parse, so the whole
-- migration would fail on a database this feature cannot protect — hence the guard,
-- and the warning that says the row is still going out whole.
do $$
begin
  if current_setting('server_version_num')::int < 150000 then
    raise warning 'marketplace_assets: publication column lists need PG15+; realtime still replicates every column, including payload';
    return;
  end if;

  if exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'marketplace_assets'
  ) then
    execute 'alter publication supabase_realtime drop table public.marketplace_assets';
  end if;

  execute 'alter publication supabase_realtime add table public.marketplace_assets (id, install_count, view_count)';
end $$;

-- PostgREST caches function volatility/security and column privileges; without this
-- the paywall stays open until the next pool recycle.
notify pgrst, 'reload schema';
