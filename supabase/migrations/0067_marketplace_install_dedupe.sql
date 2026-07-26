-- Make the install count mean something.
--
-- THE PROBLEM. `install_count` is the primary trust signal on every marketplace card AND the
-- default ordering of browse_marketplace_assets / browse_widget_posts / search_widget_posts.
-- It was a bare integer bumped by `marketplace_asset_install`, which is `security definer` and
-- granted to `anon`, with no record of WHO installed and no uniqueness of any kind. So the
-- ranking of the whole marketplace could be moved by anyone, without an account, by calling one
-- RPC in a loop — and even an honest user reinstalling the same widget twice inflated it. The
-- original 0034 header comment admits the duplicate-count weakness; the anon-spam path was the
-- larger half.
--
-- THE FIX. Count `count(*)` over per-installer rows instead of trusting an incrementable
-- integer. A counter derived from rows cannot be inflated without creating rows, and a unique
-- constraint makes a repeat install by the same account a no-op.
--
-- Anonymous callers still RECEIVE the payload — installing without an account keeps working,
-- and the app's own auth wall is a separate product decision — they simply cannot move the
-- ranking, because there is no identity to attribute an install to.
--
-- `install_count` stays on the row as a denormalized read cache (every card and every ORDER BY
-- already reads it, and changing all of those is not worth it); it is now maintained solely
-- from this table.

create table if not exists public.marketplace_asset_installs (
  asset_id    uuid not null references public.marketplace_assets(id) on delete cascade,
  installer_id uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (asset_id, installer_id)
);

comment on table public.marketplace_asset_installs is
  'One row per (asset, installer). The uniqueness IS the dedupe, and it is what makes install_count a count of people rather than a count of RPC calls. Also the honest answer to "which of my widgets did this account take?", which nothing recorded before.';

alter table public.marketplace_asset_installs enable row level security;

-- An installer may see their OWN installs. The aggregate is public through install_count, but
-- who installed what is not: that is a behavioural trail, and exposing it would let anyone
-- enumerate what a given account uses.
drop policy if exists "Installers read their own installs" on public.marketplace_asset_installs;
create policy "Installers read their own installs"
  on public.marketplace_asset_installs for select
  using ((select auth.uid()) = installer_id);

-- Writes go through the security-definer RPC only.
revoke all on table public.marketplace_asset_installs from anon, authenticated;
grant select on table public.marketplace_asset_installs to authenticated;

create index if not exists marketplace_asset_installs_asset_idx
  on public.marketplace_asset_installs (asset_id);

/**
 * Install an asset: return its payload, and count the install ONCE per account.
 *
 * Same signature and same return shape as before, so no client change is required.
 *
 * Behaviour changes:
 *   * a signed-in caller's first install inserts a row and bumps the cached counters;
 *   * a repeat install by the same account returns the payload and changes no count;
 *   * an anonymous caller receives the payload and changes no count.
 */
create or replace function public.marketplace_asset_install(p_asset_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.marketplace_assets;
  v_uid uuid := (select auth.uid());
  v_first boolean := false;
begin
  select * into v_row
    from public.marketplace_assets
   where id = p_asset_id and not unlisted;
  if not found then
    return null;
  end if;

  if v_uid is not null then
    insert into public.marketplace_asset_installs (asset_id, installer_id)
    values (p_asset_id, v_uid)
    on conflict (asset_id, installer_id) do nothing;
    v_first := found;
  end if;

  -- Only a genuinely new installer moves the numbers. The counters are a cache of
  -- count(*) over the table above, not an independent tally anyone can drive.
  if v_first then
    update public.marketplace_assets
       set install_count = (select count(*) from public.marketplace_asset_installs where asset_id = p_asset_id)
     where id = p_asset_id
    returning * into v_row;

    -- Keep the announcement post's counter in step, so a feed card and a catalogue card for
    -- the same asset never disagree. Goes through the freeze trigger's allowed columns.
    if v_row.post_id is not null then
      update public.profile_posts
         set install_count = v_row.install_count
       where id = v_row.post_id;
    end if;
  end if;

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
    'payload', v_row.payload
  );
end;
$$;

grant execute on function public.marketplace_asset_install(uuid) to anon, authenticated;

-- The legacy widget-post import path (0034) has the same anon-spam shape. It predates
-- marketplace_assets and only serves posts that were published before the cutover, so rather
-- than re-plumb it, stop it moving the ranking at all: it keeps returning the sanitized
-- artifact, and the counter it used to bump is now owned by the table above.
do $$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'community_widget_import'
  ) then
    execute $fn$
      create or replace function public.community_widget_import(p_post_id uuid)
      returns jsonb
      language plpgsql
      security definer
      set search_path = public
      as $body$
      declare
        v_artifact jsonb;
      begin
        select public.sanitize_widget_artifact(artifact) into v_artifact
          from public.profile_posts
         where id = p_post_id and artifact is not null and artifact->>'kind' = 'widget';
        -- Deliberately does NOT touch install_count: the counter is derived from
        -- marketplace_asset_installs (see 0066), and this path has no installer identity.
        return v_artifact;
      end $body$;
    $fn$;
  end if;
end $$;
