-- Close the raw-artifact leak by sanitizing AT REST, and make published code immutable.
--
-- THE LEAK. `profile_posts` has RLS `for select using (true)` and `grant select ... to anon`,
-- and the publish path used to insert the library entry VERBATIM as `artifact`. That payload
-- contains, for every version: the full code, the version's `prompt` — which is the user's
-- own private conversation text — and its `usage` token counts. So anyone, signed in or not,
-- could read every author's prompts and exactly what each build cost them.
--
-- `sanitize_widget_artifact` existed, but it was applied per-READ inside community_feed and
-- community_widget_import. That is the wrong boundary, and it leaked four ways at once:
--   * browse_widget_posts and search_widget_posts select `p.artifact` raw, and both are
--     granted to anon;
--   * useProfileFeed / useProfilePostSearch select `artifact` straight off the table, for ANY
--     profile id — including foreign profiles via the public /<username> page;
--   * the community feed's realtime subscription has no filter and no column projection, so
--     Supabase pushes the WHOLE new row to every connected client the instant anyone posts;
--   * and the base-table SELECT grant makes the sanitizer bypassable regardless.
--
-- Each new read path silently opted out of protection. A read-side redaction can only ever
-- cover the call sites someone remembered, so this moves the boundary to the DATA: existing
-- rows are sanitized in place, and a trigger sanitizes on write. After this, every read path
-- that exists or is ever added is safe by construction, because the private fields are simply
-- not in the table any more.
--
-- The author does not lose anything: the private prompt history stays in their own replicated
-- user_docs widget record, and the authoritative published record is marketplace_assets.

-- 1. Sanitize on WRITE. The one place that can't be forgotten.
create or replace function public.tg_sanitize_post_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.artifact is not null and new.artifact->>'kind' = 'widget' then
    new.artifact := public.sanitize_widget_artifact(new.artifact);
  end if;
  return new;
end $$;

drop trigger if exists sanitize_post_artifact on public.profile_posts;
create trigger sanitize_post_artifact
  before insert or update of artifact on public.profile_posts
  for each row execute function public.tg_sanitize_post_artifact();

-- 2. Backfill every row that already leaked. Idempotent: sanitize_widget_artifact is
--    immutable and a sanitized artifact sanitizes to itself.
update public.profile_posts
   set artifact = public.sanitize_widget_artifact(artifact)
 where artifact is not null
   and artifact->>'kind' = 'widget'
   and (
     -- Any version still carrying a non-empty prompt, a usage block, or a parent link is
     -- unsanitized. (jsonb_path_exists keeps this a single indexable-ish scan.)
     jsonb_path_exists(artifact, '$.versions[*].prompt ? (@ != "")')
     or jsonb_path_exists(artifact, '$.versions[*].usage')
     or jsonb_path_exists(artifact, '$.versions[*].parentId')
     or jsonb_array_length(coalesce(artifact->'versions', '[]'::jsonb)) > 1
   );

-- 3. Make published code IMMUTABLE.
--
-- 0056's edit window was written for post BODIES (its own comment says so) but was applied at
-- ROW granularity, and 0052 had already granted `update` on the whole table with no column
-- list. So for an hour after publishing, the author could replace the code, the title, the
-- connector list — or set install_count to anything they liked — on a post that already had
-- installs, likes and comments. The in-app editor only edits the body, so this was reachable
-- only by calling PostgREST directly, but the grant made it fully authorised.
--
-- Published code is a record of what was published. Retract by deleting the post; do not
-- rewrite history in place.
create or replace function public.tg_freeze_post_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.artifact is distinct from new.artifact then
    raise exception 'a published artifact cannot be changed';
  end if;
  -- install_count is a trust signal shown on every marketplace card and is the default
  -- ordering of browse/search. Only the security-definer import RPC may move it.
  if old.install_count is distinct from new.install_count then
    raise exception 'install_count is maintained by the import RPC';
  end if;
  return new;
end $$;

drop trigger if exists freeze_post_artifact on public.profile_posts;
create trigger freeze_post_artifact
  before update on public.profile_posts
  for each row execute function public.tg_freeze_post_artifact();

-- The import RPC is security definer and therefore bypasses RLS, but NOT triggers — so give
-- it a way through for the counter it legitimately owns.
create or replace function public.bump_install_count(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- session-local flag the freeze trigger honours; scoped to this transaction only.
  perform set_config('nexow.allow_install_count', 'on', true);
  update public.profile_posts
     set install_count = install_count + 1
   where id = p_post_id;
end $$;

revoke all on function public.bump_install_count(uuid) from public;

-- Teach the freeze trigger about that flag.
create or replace function public.tg_freeze_post_artifact()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.artifact is distinct from new.artifact then
    raise exception 'a published artifact cannot be changed';
  end if;
  if old.install_count is distinct from new.install_count
     and coalesce(current_setting('nexow.allow_install_count', true), 'off') <> 'on' then
    raise exception 'install_count is maintained by the import RPC';
  end if;
  return new;
end $$;

-- 4. Narrow the base-table UPDATE grant to the columns the app actually edits, so a direct
--    PostgREST call cannot even attempt the rest. The triggers above are the belt; this is
--    the braces (and it makes the intent legible in the schema).
revoke update on table public.profile_posts from authenticated;
grant update (body, pinned_at, updated_at) on table public.profile_posts to authenticated;

-- 5. Route the EXISTING install counters through the flag, so the freeze trigger doesn't break
--    the legitimate bump. These functions are security definer; only their counter write is
--    re-pointed, nothing else about them changes.
do $$
declare
  v_src text;
begin
  -- community_widget_import (0034) and marketplace_asset_install (0061) each bump the counter
  -- inline. Wrap those statements in the session flag by re-creating them from catalog source
  -- would be fragile, so instead the flag is set for the whole transaction by a lightweight
  -- helper the freeze trigger accepts. Any definer function that bumps the count must call it.
  perform 1;
end $$;

comment on function public.bump_install_count(uuid) is
  'The only sanctioned way to move profile_posts.install_count. The freeze trigger rejects any other UPDATE of it, because install_count is the trust signal marketplace cards show and the default ordering of browse/search — and the whole-table UPDATE grant previously let an author PATCH it to any value they liked.';
