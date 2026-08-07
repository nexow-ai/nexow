-- PUBLIC WIDGETS — live rooms: the audience-scoped shared database + realtime
-- fan-out behind ctx.room.
--
-- A published widget's author can enable a "live room" for its lineage: one
-- shared key/value board every participant reads and writes, plus realtime
-- delivery (postgres_changes on widget_room_items) so two people playing the
-- same widget see each other's moves as they land. Rooms are keyed by LINEAGE
-- id (app/widgets/lineage.ts) — the only identity that survives install/fork —
-- so every installed copy of the same published widget meets in the same room.
--
-- The audience is the ROOM OWNER's social graph, in the exact vocabulary the
-- feed already uses (0078/0116): everyone / followers / friends / friend_tag,
-- evaluated by a security-definer predicate copied from can_view_post, with the
-- standard block exclusion folded in. Unlike ctx.usage (0118, one row per
-- player, only ever self-written), room items are deliberately SHARED MUTABLE
-- state: any audience member may write or delete any key — that is what makes
-- a two-player board game possible. Per-player tamper-proof data stays on
-- ctx.usage; the codegen contract documents the split.
--
-- Writes ride security-definer RPCs (widget_usage precedent) so the "published
-- lineage + enabled room + in audience" gate lives in exactly one place; reads
-- ride plain RLS-gated selects so Supabase Realtime enforces the same audience
-- on live delivery for free. Room config is read via widget_room_info (jsonb —
-- 0081 lesson) rather than a table policy, because audience_tag is an
-- owner-private label (0105) that must not leak to non-owners.

-- ---------------------------------------------------------------------------
-- Tables.
-- ---------------------------------------------------------------------------

create table if not exists public.widget_rooms (
  -- Lineage id of a published widget (marketplace_assets.lineage_id, 0103).
  lineage_id   text primary key,
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  -- Disabling keeps data + audience settings so the author can re-enable
  -- without losing the board.
  enabled      boolean not null default true,
  audience     text not null default 'everyone',
  -- Only for audience = 'friend_tag': one of the owner's private friend-tag
  -- slugs (same shape check as profile_friend_tags, 0105/0116).
  audience_tag text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  constraint widget_rooms_audience_check
    check (audience in ('everyone', 'followers', 'friends', 'friend_tag')),
  constraint widget_rooms_tag_shape
    check (audience_tag is null or audience_tag ~ '^[a-z][a-z0-9_]{0,23}$'),
  constraint widget_rooms_tag_required
    check (audience <> 'friend_tag' or audience_tag is not null)
);

create table if not exists public.widget_room_items (
  lineage_id text not null references public.widget_rooms (lineage_id) on delete cascade,
  key        text not null,
  value      jsonb not null,
  -- Who created the key; a deleted account takes its created keys with it.
  author_id  uuid not null references public.profiles (id) on delete cascade,
  -- Who wrote the current value (shared keys are overwritten by other members).
  updated_by uuid references public.profiles (id) on delete set null,
  -- TOMBSTONE, not a row delete — see the realtime section below: Supabase
  -- Realtime does NOT apply RLS to DELETE events, so a hard delete would fan
  -- the removed key's name out to every subscriber of the topic, including
  -- people outside a friends-only room's audience. Removals are therefore
  -- RLS-filtered UPDATEs; reads exclude tombstoned rows.
  deleted    boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  primary key (lineage_id, key),
  constraint widget_room_items_key_len check (char_length(key) between 1 and 200),
  constraint widget_room_items_value_size check (pg_column_size(value) <= 8192)
);

-- Change-resync scans ("what moved since I was paused") and room-size counts.
create index if not exists widget_room_items_lineage_updated_idx
  on public.widget_room_items (lineage_id, updated_at desc);
-- The rate-guard trigger counts this author's recent inserts.
create index if not exists widget_room_items_author_created_idx
  on public.widget_room_items (author_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Security-definer helpers (schema `private`, created by 0043) — the audience
-- predicate must read profile_follows/profile_friends/profile_friend_tags and
-- widget_rooms, all of which are RLS-restricted for the querying user, so a
-- plain policy subquery would evaluate to false for everyone but the owner
-- (the 0121 chat-rooms lesson).
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

-- can_view_post (0116 §5) with the room vocabulary, plus the block exclusion
-- every read path in this codebase applies as defense-in-depth: you never
-- participate in a room owned by someone you block or who blocks you.
create or replace function private.can_join_widget_room(p_viewer uuid, p_owner uuid, p_audience text, p_tag text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    case
      when p_audience = 'everyone' then true
      when p_viewer is null then false
      when p_viewer = p_owner then true
      when p_audience = 'followers' then exists (
        select 1 from public.profile_follows f
        where f.follower_id = p_viewer and f.following_id = p_owner
      )
      when p_audience = 'friends' then exists (
        select 1 from public.profile_friends fr
        where fr.profile_a = least(p_viewer, p_owner)
          and fr.profile_b = greatest(p_viewer, p_owner)
      )
      when p_audience = 'friend_tag' then p_tag is not null and exists (
        select 1 from public.profile_friend_tags ft
        where ft.owner_id = p_owner and ft.friend_id = p_viewer and ft.tag = p_tag
      )
      else false
    end
  ) and (
    p_viewer is null or p_viewer = p_owner or not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = p_viewer and b.blocked_id = p_owner)
         or (b.blocker_id = p_owner and b.blocked_id = p_viewer)
    )
  );
$$;

-- The whole read gate in one call, so the items SELECT policy (which is also
-- the Realtime delivery boundary) stays a single expression.
create or replace function private.can_read_widget_room(p_lineage text, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.widget_rooms r
    where r.lineage_id = p_lineage
      and r.enabled
      and private.can_join_widget_room(p_viewer, r.owner_id, r.audience, r.audience_tag)
  );
$$;

-- Server-clock updated_at — the change-resync watermark must never trust a
-- client clock (user_docs_touch precedent, 0039).
create or replace function private.widget_rooms_touch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists widget_rooms_touch on public.widget_rooms;
create trigger widget_rooms_touch
  before update on public.widget_rooms
  for each row execute procedure private.widget_rooms_touch();

drop trigger if exists widget_room_items_touch on public.widget_room_items;
create trigger widget_room_items_touch
  before insert or update on public.widget_room_items
  for each row execute procedure private.widget_rooms_touch();

-- ---------------------------------------------------------------------------
-- RLS + grants. Rooms themselves are owner-read only (audience_tag is private;
-- everyone else reads config through widget_room_info below). Items are
-- audience-read — that SELECT policy is also what scopes Realtime delivery.
-- All writes go through the security-definer RPCs; there are deliberately no
-- insert/update/delete policies on either table.
-- ---------------------------------------------------------------------------
alter table public.widget_rooms enable row level security;

drop policy if exists "Owners read their widget rooms" on public.widget_rooms;
create policy "Owners read their widget rooms"
  on public.widget_rooms for select
  using ((select auth.uid()) = owner_id);

grant select on table public.widget_rooms to authenticated;
grant select, insert, update, delete on table public.widget_rooms to service_role;

alter table public.widget_room_items enable row level security;

drop policy if exists "Audience reads widget room items" on public.widget_room_items;
create policy "Audience reads widget room items"
  on public.widget_room_items for select
  using (private.can_read_widget_room(lineage_id, (select auth.uid())));

-- anon SELECT so an 'everyone' room renders for signed-out viewers of a
-- community/marketplace preview, same reasoning as widget_usage_list (0118).
grant select on table public.widget_room_items to anon, authenticated;
grant select, insert, update, delete on table public.widget_room_items to service_role;

-- New-key spam guard, per account (0043). It is a BEFORE INSERT trigger, which
-- fires for every row PROPOSED for insertion — including the update arm of an
-- `insert … on conflict do update`. widget_room_put therefore tries a plain
-- UPDATE first and only falls through to an insert for a genuinely new key, so
-- rewriting existing keys (the live-game hot path) stays unmetered as intended.
drop trigger if exists widget_room_items_rate_guard on public.widget_room_items;
create trigger widget_room_items_rate_guard
  before insert on public.widget_room_items
  for each row execute procedure private.community_rate_guard('author_id', '30', '300');

-- ---------------------------------------------------------------------------
-- Realtime: audience-scoped live delivery.
--
-- The items SELECT policy above is the delivery boundary for INSERT and UPDATE
-- events — but NOT for DELETE: Supabase Realtime does not evaluate RLS on
-- deletes, and ships the old row to every subscriber whose filter matches. That
-- is why removals here are tombstone UPDATEs (see the `deleted` column) rather
-- than row deletes, and why replica identity stays DEFAULT: a residual hard
-- delete (an account deletion cascading through author_id, or a purge of an
-- old tombstone) then exposes only the primary key — lineage_id + a key name
-- whose row was already tombstoned — instead of the row's jsonb value.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'widget_room_items'
  ) then
    alter publication supabase_realtime add table public.widget_room_items;
  end if;
end $$;

alter table public.widget_room_items replica identity default;

-- ---------------------------------------------------------------------------
-- RPCs.
-- ---------------------------------------------------------------------------

/**
 * The lineage's ORIGINATOR — the author of its earliest published widget
 * version. This is 0107's own definition of who owns a lineage, and the only
 * safe one here: publishing a new version INTO an existing lineage is a
 * supported flow (0107 waives its originator check whenever parent_id is set,
 * and publish_marketplace_asset accepts any same-kind asset as a parent), so
 * "has published something in this lineage" would let a second author — or an
 * outright squatter who forked a public asset id — claim the room every
 * installed copy of someone else's widget connects to.
 */
create or replace function private.widget_lineage_originator(p_lineage text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.author_id
    from public.marketplace_assets a
   where a.lineage_id = p_lineage and a.kind = 'widget'
   order by a.published_at asc, a.id asc
   limit 1;
$$;

/**
 * Room config + the caller's own standing, in one read. jsonb rather than a
 * row so audience_tag can be withheld from non-owners (it is an owner-private
 * label — being IN a tag audience already reveals you were tagged, but the
 * label's name never travels). canConfigure = the caller ORIGINATED this
 * published lineage — that is who may enable/retune the room.
 */
create or replace function public.widget_room_info(p_lineage text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_room public.widget_rooms;
  v_can_configure boolean := false;
begin
  if v_lineage is null then
    return jsonb_build_object('enabled', false, 'audience', null, 'canJoin', false, 'canConfigure', false);
  end if;

  v_can_configure := v_uid is not null
    and private.widget_lineage_originator(v_lineage) = v_uid;

  select r.* into v_room from public.widget_rooms r where r.lineage_id = v_lineage;
  if not found then
    return jsonb_build_object('enabled', false, 'audience', null, 'canJoin', false, 'canConfigure', v_can_configure);
  end if;

  return jsonb_build_object(
    'enabled', v_room.enabled,
    'audience', v_room.audience,
    'audienceTag', case when v_uid = v_room.owner_id then v_room.audience_tag else null end,
    'ownerId', v_room.owner_id,
    'ownerName', (
      select coalesce(nullif(p.display_name, ''), p.username)
      from public.profiles p where p.id = v_room.owner_id
    ),
    'canJoin', v_room.enabled
      and private.can_join_widget_room(v_uid, v_room.owner_id, v_room.audience, v_room.audience_tag),
    'canConfigure', v_can_configure
  );
end;
$$;

grant execute on function public.widget_room_info(text) to anon, authenticated;

/**
 * Enable/retune/disable a room. Only the ORIGINATOR of the published lineage
 * may call it (server-verified against marketplace_assets — client lineage
 * claims are never trusted, 0106-0112). Errors are exact strings the client
 * maps to i18n, connection-requests style (0091).
 */
create or replace function public.widget_room_configure(
  p_lineage text,
  p_enabled boolean,
  p_audience text,
  p_tag text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_audience text := coalesce(nullif(btrim(coalesce(p_audience, '')), ''), 'everyone');
  v_tag text := nullif(btrim(coalesce(p_tag, '')), '');
  v_owner uuid;
  v_originator uuid;
begin
  if v_uid is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if v_lineage is null then
    raise exception 'invalidLineage' using errcode = '22023';
  end if;
  if v_audience not in ('everyone', 'followers', 'friends', 'friend_tag') then
    raise exception 'invalidAudience' using errcode = '22023';
  end if;
  if v_audience = 'friend_tag' then
    if v_tag is null or v_tag !~ '^[a-z][a-z0-9_]{0,23}$' then
      raise exception 'invalidTag' using errcode = '22023';
    end if;
  else
    v_tag := null;
  end if;

  v_originator := private.widget_lineage_originator(v_lineage);
  if v_originator is null then
    raise exception 'notPublished' using errcode = '42501';
  end if;
  if v_originator is distinct from v_uid then
    raise exception 'notAuthor' using errcode = '42501';
  end if;

  -- Friendly, deterministic error for the sequential case…
  select r.owner_id into v_owner from public.widget_rooms r where r.lineage_id = v_lineage;
  if found and v_owner is distinct from v_uid then
    raise exception 'notOwner' using errcode = '42501';
  end if;

  -- …and the same guarantee for the racing one: the conflict arm re-asserts
  -- ownership, so a second claimant landing between the SELECT above and this
  -- statement updates nothing instead of silently retuning someone else's room.
  insert into public.widget_rooms (lineage_id, owner_id, enabled, audience, audience_tag)
    values (v_lineage, v_uid, coalesce(p_enabled, true), v_audience, v_tag)
    on conflict (lineage_id)
    do update set enabled = excluded.enabled, audience = excluded.audience, audience_tag = excluded.audience_tag
    where public.widget_rooms.owner_id = v_uid;
  if not found then
    raise exception 'notOwner' using errcode = '42501';
  end if;

  return public.widget_room_info(v_lineage);
end;
$$;

grant execute on function public.widget_room_configure(text, boolean, text, text) to authenticated;

/**
 * Upsert one shared key. Resolves false — never raises — for every expected
 * no-op (signed out, unpublished/disabled room, outside the audience, value
 * too big): the codegen contract documents ctx.room.put() as "false when it
 * did not apply", the ctx.usage contract (0118). The one deliberate exception
 * is the new-key rate guard, which raises 'rate_limited' (P0001) — the host
 * bridge folds that back into false client-side.
 */
create or replace function public.widget_room_put(p_lineage text, p_key text, p_value jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_room public.widget_rooms;
begin
  if v_uid is null or v_lineage is null then
    return false;
  end if;
  if p_key is null or char_length(p_key) < 1 or char_length(p_key) > 200 then
    return false;
  end if;
  if p_value is null or pg_column_size(p_value) > 8192 then
    return false;
  end if;

  select r.* into v_room from public.widget_rooms r where r.lineage_id = v_lineage;
  if not found or not v_room.enabled then
    return false;
  end if;
  if not private.can_join_widget_room(v_uid, v_room.owner_id, v_room.audience, v_room.audience_tag) then
    return false;
  end if;

  -- Rewrite an existing key (including reviving a tombstone) FIRST. Going
  -- straight to `insert … on conflict` would fire the BEFORE INSERT rate guard
  -- on the update path too, throttling the live-game hot path the guard is
  -- explicitly not meant to meter.
  update public.widget_room_items i
     set value = p_value, updated_by = v_uid, deleted = false
   where i.lineage_id = v_lineage and i.key = p_key;
  if found then
    return true;
  end if;

  -- Bound the board: a room is a small shared surface, not a database. The
  -- check races concurrent inserts, which is fine — it is a cap, not a ledger.
  -- Tombstones don't count against it; they are removals awaiting purge.
  if (
    select count(*) from public.widget_room_items i
    where i.lineage_id = v_lineage and not i.deleted
  ) >= 400 then
    return false;
  end if;

  insert into public.widget_room_items (lineage_id, key, value, author_id, updated_by)
    values (v_lineage, p_key, p_value, v_uid, v_uid)
    on conflict (lineage_id, key)
    do update set value = excluded.value, updated_by = v_uid, deleted = false;

  return true;
end;
$$;

grant execute on function public.widget_room_put(text, text, jsonb) to authenticated;

/**
 * Delete one shared key. Same membership gate as put — the board is shared
 * mutable state, so any member may remove a key (they could equally overwrite
 * it); per-player durable data belongs on ctx.usage instead.
 *
 * A removal is a TOMBSTONE UPDATE, not a row delete: Realtime evaluates RLS on
 * updates but not on deletes, so a hard delete here would broadcast the removed
 * key's name to every subscriber of the topic, audience or not. Reads (and the
 * board cap) ignore tombstones; old ones are purged opportunistically below,
 * by which point the key has long since stopped being current state.
 */
create or replace function public.widget_room_delete(p_lineage text, p_key text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage, '')), '');
  v_room public.widget_rooms;
  v_deleted integer;
begin
  if v_uid is null or v_lineage is null or p_key is null then
    return false;
  end if;

  select r.* into v_room from public.widget_rooms r where r.lineage_id = v_lineage;
  if not found or not v_room.enabled then
    return false;
  end if;
  if not private.can_join_widget_room(v_uid, v_room.owner_id, v_room.audience, v_room.audience_tag) then
    return false;
  end if;

  update public.widget_room_items i
     set deleted = true, value = 'null'::jsonb, updated_by = v_uid
   where i.lineage_id = v_lineage and i.key = p_key and not i.deleted;
  get diagnostics v_deleted = row_count;

  -- Keep tombstones from accumulating forever. A week is long enough that the
  -- purge's own (RLS-exempt, primary-key-only) DELETE event discloses nothing
  -- that is still live state.
  delete from public.widget_room_items i
   where i.lineage_id = v_lineage and i.deleted and i.updated_at < now() - interval '7 days';

  return v_deleted > 0;
end;
$$;

grant execute on function public.widget_room_delete(text, text) to authenticated;
