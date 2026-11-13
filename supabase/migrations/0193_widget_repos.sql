-- ---------------------------------------------------------------------------------
-- 0193 — widget repositories: one public tree of every version and every fork.
--
-- A widget used to be traceable only as far as its own payload went: a published
-- snapshot carried ≤40 code bodies and a flat history, a fork knew its parent lineage
-- one hop up, and nobody could see a fork that had not been published as a listing.
-- With hundreds of people forking an open-source widget there was no way to walk from
-- any copy back to the original first version — or forward to everything built on it.
--
-- This is the registry that makes that walkable. One REPO per lineage (a widget, or a
-- fork of one); one COMMIT row per version, keyed by the commit id the client derives
-- (0192) so every copy agrees on it; edges from each commit to the one it was built on,
-- across repos at the fork points. `root_lineage_id` is denormalized onto every repo and
-- commit, so "the whole tree of this widget" is one indexed read, never a recursion.
--
-- WHAT IS PUBLIC (the product decision, 2026-11-12):
--   - a repo's existence and its commit METADATA — who, when, which number, which
--     commit it was built on, whether it has a picture — are public for every repo:
--     a fork of an open-source widget is visible in the tree as soon as it is made;
--   - CODE is readable only from repos at visibility 'source' or 'public', and never
--     from a lineage with a priced listing the reader has not paid for;
--   - the CHAT only from 'public' repos.
--   A fork starts at 'metadata' (its code and chat stay with the forker) and is raised
--   when its owner publishes it. An open-source widget's owner commits sync on their
--   own (`sync`), so its public history is live, not a snapshot.
--
-- HOW IT IS GUARDED:
--   - no table is granted to anon/authenticated; every read and write is a SECURITY
--     DEFINER function with an empty search_path;
--   - the author of a pushed commit is always the caller (or, for server builds, the
--     job's owner through the service-role-only *_as variant) — a client cannot file a
--     commit under someone else's name; usernames come from `profiles`;
--   - a lineage already published by someone else (0127's originator) cannot be
--     registered by anyone else; a fork edge is VERIFIED only when the commit it names
--     is in the registry, and an unverified fork is never filed under another
--     person's root;
--   - commits and bodies are append-only (only `thumb_at` may change, by its author);
--   - every marketplace widget release is ingested by an AFTER INSERT trigger wrapped in
--     an exception block, so a publish can never fail because of the registry.
--
-- Applying it: idempotent (if not exists / create or replace / drop … if exists). The
-- client tolerates every function here being missing (PGRST202), because deploys ship
-- before migrations on the shared database.
-- ---------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------

create table if not exists public.widget_repos (
  lineage_id text primary key check (lineage_id ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  root_lineage_id text not null,
  forked_from_lineage_id text,
  forked_from_commit_id text,
  fork_verified boolean not null default false,
  owner_id uuid references public.profiles (id) on delete set null,
  owner_username text,
  title text not null default '' check (char_length(title) <= 120),
  icon jsonb,
  visibility text not null default 'metadata' check (visibility in ('metadata', 'source', 'public')),
  sync boolean not null default false,
  hidden boolean not null default false,
  head_commit_id text,
  commit_count integer not null default 0,
  fork_count integer not null default 0,
  clone_count integer not null default 0,
  release_asset_id uuid references public.marketplace_assets (id) on delete set null,
  origin_at timestamptz,
  registered_at timestamptz not null default now(),
  last_commit_at timestamptz
);

create index if not exists widget_repos_root_idx
  on public.widget_repos (root_lineage_id, last_commit_at desc nulls last);
create index if not exists widget_repos_forked_from_idx
  on public.widget_repos (forked_from_lineage_id) where forked_from_lineage_id is not null;
create index if not exists widget_repos_owner_idx
  on public.widget_repos (owner_id);
create index if not exists widget_repos_pending_fork_idx
  on public.widget_repos (forked_from_commit_id) where not fork_verified and forked_from_commit_id is not null;

comment on table public.widget_repos is
  'One row per widget lineage (a widget or a fork of one): the public tree of every version and fork, rooted at root_lineage_id. Read and written only through the widget_repo_* functions (0193).';

create table if not exists public.widget_commits (
  lineage_id text not null references public.widget_repos (lineage_id) on delete cascade,
  commit_id text not null check (commit_id ~ '^[a-z0-9-]{8,96}$'),
  root_lineage_id text not null,
  parent_lineage_id text,
  parent_commit_id text,
  n integer not null default 0 check (n >= 0),
  author_id uuid references public.profiles (id) on delete set null,
  author_username text,
  -- True when the author was CLAIMED by someone else's payload (a release carrying an
  -- upstream author's commit) rather than proven by who pushed it.
  author_asserted boolean not null default false,
  origin text not null default 'ai' check (origin in ('ai', 'manual', 'import', 'amend')),
  model text,
  code_hash text,
  is_fork boolean not null default false,
  created_at timestamptz not null,
  pushed_at timestamptz not null default now(),
  thumb_at timestamptz,
  primary key (lineage_id, commit_id)
);

create index if not exists widget_commits_root_idx
  on public.widget_commits (root_lineage_id, created_at);
create index if not exists widget_commits_lineage_n_idx
  on public.widget_commits (lineage_id, n desc);
create index if not exists widget_commits_parent_idx
  on public.widget_commits (parent_lineage_id, parent_commit_id);
create index if not exists widget_commits_commit_idx
  on public.widget_commits (commit_id);

create table if not exists public.widget_commit_bodies (
  lineage_id text not null,
  commit_id text not null,
  code text not null check (octet_length(code) <= 300000),
  files jsonb,
  prompt text check (prompt is null or char_length(prompt) <= 4000),
  primary key (lineage_id, commit_id),
  foreign key (lineage_id, commit_id)
    references public.widget_commits (lineage_id, commit_id) on delete cascade
);

create table if not exists public.widget_repo_chat (
  lineage_id text not null references public.widget_repos (lineage_id) on delete cascade,
  turn_id text not null check (char_length(turn_id) between 1 and 96),
  at timestamptz not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) <= 4000),
  author_id uuid references public.profiles (id) on delete set null,
  author_username text,
  author_avatar_url text check (author_avatar_url is null or author_avatar_url like 'https://%'),
  commit_id text,
  primary key (lineage_id, turn_id)
);

create index if not exists widget_repo_chat_lineage_idx
  on public.widget_repo_chat (lineage_id, at);

alter table public.widget_repos enable row level security;
alter table public.widget_commits enable row level security;
alter table public.widget_commit_bodies enable row level security;
alter table public.widget_repo_chat enable row level security;

revoke all on public.widget_repos from anon, authenticated;
revoke all on public.widget_commits from anon, authenticated;
revoke all on public.widget_commit_bodies from anon, authenticated;
revoke all on public.widget_repo_chat from anon, authenticated;

-- Append-only history: a commit is never rewritten, except that its author may say
-- "I uploaded a picture of it" (thumb_at), and a re-rooted fork moves its commits.
create or replace function public.widget_commits_freeze()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.lineage_id is distinct from old.lineage_id
     or new.commit_id is distinct from old.commit_id
     or new.parent_lineage_id is distinct from old.parent_lineage_id
     or new.parent_commit_id is distinct from old.parent_commit_id
     or new.n is distinct from old.n
     or new.author_id is distinct from old.author_id and new.author_id is not null
     or new.origin is distinct from old.origin
     or new.code_hash is distinct from old.code_hash
     or new.is_fork is distinct from old.is_fork
     or new.created_at is distinct from old.created_at
  then
    raise exception 'widget commits are immutable' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists widget_commits_freeze on public.widget_commits;
create trigger widget_commits_freeze
  before update on public.widget_commits
  for each row execute function public.widget_commits_freeze();

create or replace function public.widget_commit_bodies_freeze()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'widget commit bodies are immutable' using errcode = '42501';
end;
$$;

drop trigger if exists widget_commit_bodies_freeze on public.widget_commit_bodies;
create trigger widget_commit_bodies_freeze
  before update on public.widget_commit_bodies
  for each row execute function public.widget_commit_bodies_freeze();

-- ---------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------

/** epoch ms → timestamptz, or null for anything that is not a sane number. */
create or replace function private.widget_repo_ts(p_value jsonb)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_value) = 'number'
         and (p_value #>> '{}')::numeric between 0 and 253402300799999
      then to_timestamp((p_value #>> '{}')::numeric / 1000.0)
    else null
  end;
$$;

/** An icon whose picture lives in the owner's own storage folder, else null. Stricter
 *  than sanitize_widget_icon (any https): a registry icon renders in every reader's tree. */
create or replace function private.widget_repo_icon(p_icon jsonb, p_owner uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case
    when public.sanitize_widget_icon(p_icon) is null then null
    when p_owner is null then null
    when (p_icon ->> 'url') not like '%/storage/v1/object/public/profile-posts/' || p_owner::text || '/%' then null
    else public.sanitize_widget_icon(p_icon)
  end;
$$;

/** The commit id a payload entry names (0192), else the one SQL derives the same way
 *  the client does: `<codeHash>-<createdAt hex>`. */
create or replace function private.widget_repo_commit_id(p_id text, p_code_hash text, p_created jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    public.widget_commit_id(p_id),
    case
      when coalesce(p_code_hash, '') ~ '^[A-Za-z0-9]{1,64}$'
           and jsonb_typeof(p_created) = 'number'
           and (p_created #>> '{}')::numeric >= 0
        then public.widget_commit_id(lower(p_code_hash) || '-' || to_hex(floor((p_created #>> '{}')::numeric)::bigint))
      else null
    end
  );
$$;

/** Can the CURRENT caller read this repo's code? Owner always; others only from a
 *  source/public repo whose lineage has no priced listing they lack access to. */
create or replace function private.widget_repo_readable(p_repo public.widget_repos)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- coalesce: for an anonymous reader the owner test is NULL, not false, and a NULL here
  -- would read as "not refused" to every `continue when not …` that asks.
  select coalesce(
    (p_repo.owner_id is not null and p_repo.owner_id = (select auth.uid()))
    or (
      p_repo.visibility in ('source', 'public')
      and not exists (
        select 1
          from public.marketplace_assets a
         where a.kind = 'widget'
           and a.lineage_id = p_repo.lineage_id
           and a.price_usdc > 0
           and not public.marketplace_has_asset_access(a.id)
      )
    ),
    false
  );
$$;

/** One repo as the client reads it. */
create or replace function private.widget_repo_json(p_repo public.widget_repos)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'lineageId', p_repo.lineage_id,
    'rootLineageId', p_repo.root_lineage_id,
    'forkedFromLineageId', p_repo.forked_from_lineage_id,
    'forkedFromCommitId', p_repo.forked_from_commit_id,
    'forkVerified', p_repo.fork_verified,
    'ownerId', p_repo.owner_id,
    'ownerUsername', coalesce(pr.username, p_repo.owner_username),
    'ownerAvatarUrl', case when pr.avatar_url like 'https://%' then pr.avatar_url end,
    'title', p_repo.title,
    'icon', p_repo.icon,
    'visibility', p_repo.visibility,
    'sync', p_repo.sync,
    'hidden', case when p_repo.hidden then true end,
    'headCommitId', p_repo.head_commit_id,
    'commitCount', p_repo.commit_count,
    'forkCount', p_repo.fork_count,
    'cloneCount', p_repo.clone_count,
    'releaseAssetId', p_repo.release_asset_id,
    'originAt', (extract(epoch from p_repo.origin_at) * 1000)::bigint,
    'registeredAt', (extract(epoch from p_repo.registered_at) * 1000)::bigint,
    'lastCommitAt', (extract(epoch from p_repo.last_commit_at) * 1000)::bigint
  ))
  from (select 1) one
  left join public.profiles pr on pr.id = p_repo.owner_id;
$$;

/** One commit's metadata as the client reads it. */
create or replace function private.widget_commit_json(p_commit public.widget_commits)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p_commit.commit_id,
    'lineageId', p_commit.lineage_id,
    'parentLineageId', p_commit.parent_lineage_id,
    'parentId', p_commit.parent_commit_id,
    'n', p_commit.n,
    'authorId', p_commit.author_id,
    'authorUsername', p_commit.author_username,
    'authorAsserted', case when p_commit.author_asserted then true end,
    'origin', p_commit.origin,
    'model', p_commit.model,
    'codeHash', p_commit.code_hash,
    'fork', case when p_commit.is_fork then true end,
    'createdAt', (extract(epoch from p_commit.created_at) * 1000)::bigint,
    'thumb', case when p_commit.thumb_at is not null then true end,
    'hasBody', case when exists (
      select 1 from public.widget_commit_bodies b
       where b.lineage_id = p_commit.lineage_id and b.commit_id = p_commit.commit_id
    ) then true end
  ));
$$;

/** Move a set of repos (and every verified fork below them) under a root. */
create or replace function private.widget_repo_reroot(p_lineages text[], p_root text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_all text[];
begin
  with recursive sub(lineage_id, depth) as (
    select unnest(p_lineages), 0
    union
    select r.lineage_id, s.depth + 1
      from public.widget_repos r
      join sub s on r.forked_from_lineage_id = s.lineage_id
     where r.fork_verified and s.depth < 64
  )
  select array_agg(distinct lineage_id) into v_all from sub;
  if v_all is null then return; end if;
  update public.widget_repos set root_lineage_id = p_root where lineage_id = any (v_all) and root_lineage_id <> p_root;
  update public.widget_commits set root_lineage_id = p_root where lineage_id = any (v_all) and root_lineage_id <> p_root;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 3. Register (create or update) a repo
-- ---------------------------------------------------------------------------------

create or replace function private.widget_repo_register_core(
  p_user uuid,
  p_lineage_id text,
  p_visibility text,
  p_sync boolean,
  p_title text,
  p_icon jsonb,
  p_origin_at_ms bigint,
  p_forked_from_lineage_id text,
  p_forked_from_commit_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_repo public.widget_repos;
  v_parent public.widget_repos;
  v_username text;
  v_originator uuid;
  v_root text;
  v_verified boolean := false;
  v_fork_commit text := public.widget_commit_id(p_forked_from_commit_id);
  v_visibility text := coalesce(p_visibility, 'metadata');
begin
  if p_user is null then
    raise exception 'sign in to register a widget' using errcode = '28000';
  end if;
  if coalesce(p_lineage_id, '') !~ '^[A-Za-z0-9_.:-]{1,64}$' then
    raise exception 'not a widget lineage id' using errcode = '22023';
  end if;
  if v_visibility not in ('metadata', 'source', 'public') then
    raise exception 'unknown visibility' using errcode = '22023';
  end if;
  if not (select allowed from public.hit_rate_limit('widget-repo-register:' || p_user::text, 200, 86400000)) then
    raise exception 'too many widget registrations today' using errcode = '54000';
  end if;

  select * into v_repo from public.widget_repos where lineage_id = p_lineage_id for update;
  if found and v_repo.owner_id is distinct from p_user then
    raise exception 'this widget belongs to someone else' using errcode = '42501';
  end if;

  -- A lineage already published belongs to whoever published it first (0127).
  v_originator := private.widget_lineage_originator(p_lineage_id);
  if v_originator is not null and v_originator <> p_user then
    raise exception 'this widget belongs to someone else' using errcode = '42501';
  end if;

  -- The source of a widget sold in the marketplace stays behind its paywall.
  if v_visibility <> 'metadata' and exists (
    select 1 from public.marketplace_assets a
     where a.kind = 'widget' and a.lineage_id = p_lineage_id and a.price_usdc > 0 and not a.unlisted
  ) then
    v_visibility := 'metadata';
  end if;

  select username into v_username from public.profiles where id = p_user;

  if v_repo.lineage_id is null then
    v_root := p_lineage_id;
    if coalesce(p_forked_from_lineage_id, '') <> '' and p_forked_from_lineage_id <> p_lineage_id then
      select * into v_parent from public.widget_repos where lineage_id = p_forked_from_lineage_id;
      if found and v_fork_commit is not null and exists (
        select 1 from public.widget_commits c
         where c.root_lineage_id = v_parent.root_lineage_id and c.commit_id = v_fork_commit
      ) then
        v_verified := true;
        v_root := v_parent.root_lineage_id;
      end if;
    end if;

    insert into public.widget_repos (
      lineage_id, root_lineage_id, forked_from_lineage_id, forked_from_commit_id, fork_verified,
      owner_id, owner_username, title, icon, visibility, sync, origin_at
    ) values (
      p_lineage_id,
      v_root,
      nullif(left(coalesce(p_forked_from_lineage_id, ''), 64), ''),
      v_fork_commit,
      v_verified,
      p_user,
      v_username,
      left(coalesce(btrim(p_title), ''), 120),
      private.widget_repo_icon(p_icon, p_user),
      v_visibility,
      coalesce(p_sync, false),
      case when p_origin_at_ms between 0 and 253402300799999 then to_timestamp(p_origin_at_ms / 1000.0) end
    )
    returning * into v_repo;

    if v_verified then
      update public.widget_repos set fork_count = fork_count + 1 where lineage_id = p_forked_from_lineage_id;
    end if;
  else
    update public.widget_repos
       set title = case when p_title is null then title else left(btrim(p_title), 120) end,
           icon = case when p_icon is null then icon else private.widget_repo_icon(p_icon, p_user) end,
           visibility = v_visibility,
           sync = coalesce(p_sync, sync),
           owner_username = coalesce(v_username, owner_username)
     where lineage_id = p_lineage_id
     returning * into v_repo;
  end if;

  return private.widget_repo_json(v_repo);
end;
$$;

create or replace function public.widget_repo_register(
  p_lineage_id text,
  p_visibility text default 'metadata',
  p_sync boolean default false,
  p_title text default null,
  p_icon jsonb default null,
  p_origin_at_ms bigint default null,
  p_forked_from_lineage_id text default null,
  p_forked_from_commit_id text default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.widget_repo_register_core(
    (select auth.uid()), p_lineage_id, p_visibility, p_sync, p_title, p_icon,
    p_origin_at_ms, p_forked_from_lineage_id, p_forked_from_commit_id
  );
$$;

-- ---------------------------------------------------------------------------------
-- 4. Push commits
-- ---------------------------------------------------------------------------------

create or replace function private.widget_repo_push_core(p_user uuid, p_lineage_id text, p_commits jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_repo public.widget_repos;
  v_username text;
  v_entry jsonb;
  v_id text;
  v_parent text;
  v_parent_lineage text;
  v_parent_n integer;
  v_n integer;
  v_created timestamptz;
  v_accepted text[] := '{}';
  v_skipped integer := 0;
  v_bytes bigint := 0;
  v_code text;
  v_waiting text[];
begin
  if p_user is null then
    raise exception 'sign in to push widget commits' using errcode = '28000';
  end if;
  if jsonb_typeof(p_commits) <> 'array' or jsonb_array_length(p_commits) > 50 then
    raise exception 'push 1 to 50 commits at a time' using errcode = '22023';
  end if;

  select * into v_repo from public.widget_repos where lineage_id = p_lineage_id for update;
  if not found then
    raise exception 'register the widget before pushing to it' using errcode = 'P0002';
  end if;
  if v_repo.owner_id is distinct from p_user then
    raise exception 'this widget belongs to someone else' using errcode = '42501';
  end if;
  if not (select allowed from public.hit_rate_limit('widget-repo-push:' || p_user::text, 2000, 3600000)) then
    raise exception 'too many widget commits this hour' using errcode = '54000';
  end if;

  select username into v_username from public.profiles where id = p_user;

  for v_entry in select value from jsonb_array_elements(p_commits) loop
    if jsonb_typeof(v_entry) <> 'object' then v_skipped := v_skipped + 1; continue; end if;
    v_id := public.widget_commit_id(v_entry ->> 'id');
    -- Never file a commit under a name the pusher is not: a commit stamped with
    -- another author is inherited, and lives in that author's repo.
    if v_id is null
       or (coalesce(v_entry ->> 'authorId', '') <> '' and v_entry ->> 'authorId' <> p_user::text)
       or exists (select 1 from public.widget_commits c where c.lineage_id = p_lineage_id and c.commit_id = v_id)
    then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- The parent: in this repo first, else anywhere in this widget's tree (a fork's
    -- first commit is built on a commit of the repo it forked).
    v_parent := public.widget_commit_id(v_entry ->> 'parentId');
    v_parent_lineage := null;
    v_parent_n := null;
    if v_parent is not null then
      select c.lineage_id, c.n into v_parent_lineage, v_parent_n
        from public.widget_commits c
       where c.commit_id = v_parent
         and (c.lineage_id = p_lineage_id or c.root_lineage_id = v_repo.root_lineage_id)
       order by (c.lineage_id = p_lineage_id) desc, c.pushed_at asc
       limit 1;
    end if;

    v_n := case
      when jsonb_typeof(v_entry -> 'n') = 'number'
           and (v_entry ->> 'n')::numeric between 0 and 1000000
        then floor((v_entry ->> 'n')::numeric)::integer
      else 0
    end;
    if v_parent_n is not null then v_n := greatest(v_n, v_parent_n + 1); end if;

    v_created := least(coalesce(private.widget_repo_ts(v_entry -> 'createdAt'), now()), now() + interval '5 minutes');

    insert into public.widget_commits (
      lineage_id, commit_id, root_lineage_id, parent_lineage_id, parent_commit_id, n,
      author_id, author_username, origin, model, code_hash, is_fork, created_at
    ) values (
      p_lineage_id, v_id, v_repo.root_lineage_id, v_parent_lineage, v_parent, v_n,
      p_user, v_username,
      case when v_entry ->> 'origin' in ('ai', 'manual', 'import', 'amend') then v_entry ->> 'origin' else 'ai' end,
      nullif(left(coalesce(v_entry ->> 'model', ''), 64), ''),
      nullif(left(coalesce(v_entry ->> 'codeHash', ''), 64), ''),
      coalesce((v_entry ->> 'fork') = 'true', false),
      v_created
    )
    on conflict do nothing;

    -- The body, when this repo publishes code. Bounded per push.
    v_code := v_entry ->> 'code';
    if v_repo.visibility in ('source', 'public') and coalesce(v_code, '') <> '' then
      v_bytes := v_bytes + octet_length(v_code) + coalesce(octet_length((v_entry -> 'files')::text), 0);
      if v_bytes <= 4000000 and octet_length(v_code) <= 300000 then
        insert into public.widget_commit_bodies (lineage_id, commit_id, code, files, prompt)
        values (
          p_lineage_id, v_id, v_code,
          public.sanitize_widget_files(v_entry -> 'files'),
          case when v_repo.visibility = 'public' then nullif(left(coalesce(v_entry ->> 'prompt', ''), 4000), '') end
        )
        on conflict do nothing;
      end if;
    end if;

    v_accepted := v_accepted || v_id;
  end loop;

  if array_length(v_accepted, 1) > 0 then
    update public.widget_repos r
       set commit_count = (select count(*) from public.widget_commits c where c.lineage_id = r.lineage_id),
           last_commit_at = (select max(c.created_at) from public.widget_commits c where c.lineage_id = r.lineage_id),
           head_commit_id = coalesce(
             public.widget_commit_id((select e ->> 'id' from jsonb_array_elements(p_commits) e
                                       where (e ->> 'head') = 'true' limit 1)),
             (select c.commit_id from public.widget_commits c where c.lineage_id = r.lineage_id
               order by c.created_at desc limit 1)
           )
     where r.lineage_id = p_lineage_id;

    -- Forks that were waiting on one of these commits are now verified, and move —
    -- with everything forked off them — under this widget's root.
    select array_agg(r.lineage_id) into v_waiting
      from public.widget_repos r
     where not r.fork_verified
       and r.forked_from_commit_id = any (v_accepted)
       and r.forked_from_lineage_id = p_lineage_id;
    if v_waiting is not null then
      update public.widget_repos set fork_verified = true where lineage_id = any (v_waiting);
      update public.widget_repos set fork_count = fork_count + array_length(v_waiting, 1) where lineage_id = p_lineage_id;
      perform private.widget_repo_reroot(v_waiting, v_repo.root_lineage_id);
    end if;
  end if;

  return jsonb_build_object('accepted', to_jsonb(v_accepted), 'skipped', v_skipped);
end;
$$;

create or replace function public.widget_repo_push(p_lineage_id text, p_commits jsonb)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.widget_repo_push_core((select auth.uid()), p_lineage_id, p_commits);
$$;

-- Server builds commit on the owner's behalf: the job's user is the author.
create or replace function public.widget_repo_push_as(p_user uuid, p_lineage_id text, p_commits jsonb)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.widget_repo_push_core(p_user, p_lineage_id, p_commits);
$$;

-- ---------------------------------------------------------------------------------
-- 5. Chat, pictures, hiding
-- ---------------------------------------------------------------------------------

create or replace function public.widget_repo_push_chat(p_lineage_id text, p_turns jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_repo public.widget_repos;
  v_username text;
  v_avatar text;
  v_turn jsonb;
  v_count integer := 0;
begin
  select * into v_repo from public.widget_repos where lineage_id = p_lineage_id;
  if not found or v_repo.owner_id is distinct from v_uid or v_uid is null then
    raise exception 'this widget belongs to someone else' using errcode = '42501';
  end if;
  if v_repo.visibility <> 'public' then
    return jsonb_build_object('accepted', 0);
  end if;
  if jsonb_typeof(p_turns) <> 'array' or jsonb_array_length(p_turns) > 200 then
    raise exception 'push 1 to 200 turns at a time' using errcode = '22023';
  end if;
  select username, case when avatar_url like 'https://%' then left(avatar_url, 512) end
    into v_username, v_avatar from public.profiles where id = v_uid;

  for v_turn in select value from jsonb_array_elements(p_turns) loop
    -- Only the owner's own words: an upstream turn lives in the upstream repo.
    continue when jsonb_typeof(v_turn) <> 'object'
      or (v_turn ->> 'role') not in ('user', 'assistant')
      or coalesce(btrim(v_turn ->> 'content'), '') = ''
      or coalesce(v_turn ->> 'id', '') !~ '^[A-Za-z0-9_.:-]{1,96}$'
      or (coalesce(v_turn ->> 'authorId', '') <> '' and v_turn ->> 'authorId' <> v_uid::text);
    insert into public.widget_repo_chat (lineage_id, turn_id, at, role, content, author_id, author_username, author_avatar_url, commit_id)
    values (
      p_lineage_id,
      v_turn ->> 'id',
      least(coalesce(private.widget_repo_ts(v_turn -> 'at'), now()), now() + interval '5 minutes'),
      v_turn ->> 'role',
      left(v_turn ->> 'content', 4000),
      v_uid, v_username, v_avatar,
      public.widget_commit_id(v_turn ->> 'commitId')
    )
    on conflict do nothing;
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object('accepted', v_count);
end;
$$;

/** Its author uploaded a picture of this commit (profile-posts/<uid>/widget-thumbs/<id>.jpg). */
create or replace function public.widget_repo_set_thumb(p_lineage_id text, p_commit_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then return false; end if;
  if not exists (
    select 1 from storage.objects o
     where o.bucket_id = 'profile-posts'
       and o.name = v_uid::text || '/widget-thumbs/' || public.widget_commit_id(p_commit_id) || '.jpg'
  ) then
    return false;
  end if;
  update public.widget_commits
     set thumb_at = now()
   where lineage_id = p_lineage_id and commit_id = p_commit_id and author_id = v_uid and thumb_at is null;
  return found;
end;
$$;

/** The ROOT owner keeps their tree readable: a spam fork can be hidden (never deleted). */
create or replace function public.widget_repo_hide_fork(p_lineage_id text, p_hidden boolean default true)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  update public.widget_repos r
     set hidden = coalesce(p_hidden, true)
   where r.lineage_id = p_lineage_id
     and r.lineage_id <> r.root_lineage_id
     and exists (select 1 from public.widget_repos root
                  where root.lineage_id = r.root_lineage_id and root.owner_id = v_uid and v_uid is not null);
  return found;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 6. Reads
-- ---------------------------------------------------------------------------------

/**
 * The tree a widget belongs to: its root, a page of the repos in it (most recently
 * active first, hidden forks left out), and — always — the chain of repos from this one
 * up to the root, however deep, so a fork of a fork of a fork still shows its whole path.
 */
create or replace function public.widget_repo_tree(
  p_lineage_id text,
  p_limit integer default 100,
  p_before timestamptz default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start public.widget_repos;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_chain text[];
  v_repos jsonb;
  v_more boolean;
begin
  select * into v_start from public.widget_repos where lineage_id = p_lineage_id;
  if not found then return null; end if;

  with recursive up(lineage_id, parent, depth) as (
    select r.lineage_id, case when r.fork_verified then r.forked_from_lineage_id end, 0
      from public.widget_repos r where r.lineage_id = p_lineage_id
    union
    select r.lineage_id, case when r.fork_verified then r.forked_from_lineage_id end, u.depth + 1
      from public.widget_repos r join up u on r.lineage_id = u.parent
     where u.depth < 64
  )
  select array_agg(lineage_id order by depth desc) into v_chain from up;

  with page as (
    select r.*
      from public.widget_repos r
     where r.root_lineage_id = v_start.root_lineage_id
       and (not r.hidden or r.lineage_id = any (v_chain))
       and (p_before is null or coalesce(r.last_commit_at, r.registered_at) < p_before)
     order by coalesce(r.last_commit_at, r.registered_at) desc
     limit v_limit + 1
  ), picked as (
    select * from page limit v_limit
  ), chained as (
    select r.* from public.widget_repos r where r.lineage_id = any (v_chain)
  )
  select
    coalesce(jsonb_agg(private.widget_repo_json(x::public.widget_repos)), '[]'::jsonb),
    (select count(*) from page) > v_limit
    into v_repos, v_more
    from (select * from picked union select * from chained) x;

  return jsonb_build_object(
    'rootLineageId', v_start.root_lineage_id,
    'chain', to_jsonb(v_chain),
    'repos', v_repos,
    'more', v_more
  );
end;
$$;

/** Commit metadata of one repo, newest first, paged by number. */
create or replace function public.widget_repo_commits(
  p_lineage_id text,
  p_before_n integer default null,
  p_limit integer default 200
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(private.widget_commit_json(c) order by c.n desc, c.created_at desc), '[]'::jsonb)
    from (
      select * from public.widget_commits c
       where c.lineage_id = p_lineage_id
         and (p_before_n is null or c.n < p_before_n)
       order by c.n desc, c.created_at desc
       limit least(greatest(coalesce(p_limit, 200), 1), 500)
    ) c;
$$;

/**
 * Check a commit out: the commit, the path back to the widget's first version (across
 * every fork point on the way), code for the nearest `p_bodies` commits on that path
 * whose repos the caller may read, and the conversation along the path from repos that
 * published theirs. What an install, a fork-from-here, and "go back to the original"
 * all read.
 */
create or replace function public.widget_repo_checkout(
  p_lineage_id text,
  p_commit_id text,
  p_bodies integer default 10,
  p_with_path boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.widget_commits;
  v_repo public.widget_repos;
  -- The path, as parallel arrays (no temp table: with an empty search_path a caller's own
  -- temporary relation would be searched first).
  v_lineages text[];
  v_commits text[];
  v_depths integer[];
  v_created timestamptz[];
  v_path jsonb;
  v_bodies jsonb := '{}'::jsonb;
  v_chat jsonb := '[]'::jsonb;
  v_budget integer := least(greatest(coalesce(p_bodies, 10), 0), 50);
  r record;
begin
  select * into v_target from public.widget_commits where lineage_id = p_lineage_id and commit_id = p_commit_id;
  if not found then return null; end if;
  select * into v_repo from public.widget_repos where lineage_id = p_lineage_id;

  if coalesce(p_with_path, true) then
    with recursive walk(lineage_id, commit_id, parent_lineage_id, parent_commit_id, created_at, depth) as (
      select v_target.lineage_id, v_target.commit_id, v_target.parent_lineage_id, v_target.parent_commit_id, v_target.created_at, 0
      union all
      select c.lineage_id, c.commit_id, c.parent_lineage_id, c.parent_commit_id, c.created_at, w.depth + 1
        from walk w
        join public.widget_commits c
          on c.lineage_id = w.parent_lineage_id and c.commit_id = w.parent_commit_id
       where w.depth < 1000
    )
    select array_agg(lineage_id order by depth), array_agg(commit_id order by depth),
           array_agg(depth order by depth), array_agg(created_at order by depth)
      into v_lineages, v_commits, v_depths, v_created
      from walk;
  else
    v_lineages := array[v_target.lineage_id];
    v_commits := array[v_target.commit_id];
    v_depths := array[0];
    v_created := array[v_target.created_at];
  end if;

  select coalesce(jsonb_agg(private.widget_commit_json(c) order by p.depth desc), '[]'::jsonb)
    into v_path
    from unnest(v_lineages, v_commits, v_depths) as p(lineage_id, commit_id, depth)
    join public.widget_commits c on c.lineage_id = p.lineage_id and c.commit_id = p.commit_id;

  -- Bodies, nearest first, each checked against ITS OWN repo (a path crosses repos).
  for r in
    select p.depth, b.lineage_id, b.commit_id, b.code, b.files, b.prompt, rp as repo
      from unnest(v_lineages, v_commits, v_depths) as p(lineage_id, commit_id, depth)
      join public.widget_commit_bodies b on b.lineage_id = p.lineage_id and b.commit_id = p.commit_id
      join public.widget_repos rp on rp.lineage_id = p.lineage_id
     order by p.depth asc
  loop
    exit when v_budget <= 0;
    continue when not private.widget_repo_readable(r.repo);
    v_bodies := v_bodies || jsonb_build_object(r.commit_id, jsonb_strip_nulls(jsonb_build_object(
      'lineageId', r.lineage_id,
      'code', r.code,
      'files', r.files,
      'prompt', case when (r.repo).visibility = 'public' then r.prompt end
    )));
    v_budget := v_budget - 1;
  end loop;

  -- The conversation along the path: from each PUBLIC repo on it, the turns up to the
  -- newest path commit in that repo, minus build turns that produced a commit OFF the
  -- path (a sibling branch).
  if coalesce(p_with_path, true) then
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'id', t.turn_id,
             'lineageId', t.lineage_id,
             'role', t.role,
             'content', t.content,
             'at', (extract(epoch from t.at) * 1000)::bigint,
             'commitId', t.commit_id,
             'authorId', t.author_id,
             'authorUsername', t.author_username,
             'authorAvatarUrl', t.author_avatar_url
           )) order by t.at asc), '[]'::jsonb)
      into v_chat
      from public.widget_repo_chat t
      join public.widget_repos rp on rp.lineage_id = t.lineage_id and rp.visibility = 'public'
      join (
        select p.lineage_id, max(p.created_at) as upto
          from unnest(v_lineages, v_created) as p(lineage_id, created_at)
         group by p.lineage_id
      ) bound on bound.lineage_id = t.lineage_id
     where t.at <= bound.upto + interval '2 minutes'
       and (t.commit_id is null or t.commit_id = any (v_commits))
       and private.widget_repo_readable(rp);
  end if;

  if coalesce(p_with_path, true) then
    update public.widget_repos set clone_count = clone_count + 1 where lineage_id = p_lineage_id;
  end if;

  return jsonb_build_object(
    'repo', private.widget_repo_json(v_repo),
    'commit', private.widget_commit_json(v_target),
    'path', v_path,
    'bodies', v_bodies,
    'chat', v_chat
  );
end;
$$;

-- ---------------------------------------------------------------------------------
-- 7. Releases: every marketplace widget is a commit in the registry
-- ---------------------------------------------------------------------------------

alter table public.marketplace_assets add column if not exists commit_id text;
grant select (commit_id) on public.marketplace_assets to anon, authenticated;

comment on column public.marketplace_assets.commit_id is
  'The commit (0192 id) this release published — its widget''s head version. Set at insert from the sanitized payload; frozen.';

create or replace function public.marketplace_assets_lift_commit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_head jsonb;
begin
  if new.kind <> 'widget' or jsonb_typeof(new.payload -> 'versions') <> 'array' then
    return new;
  end if;
  select v into v_head
    from jsonb_array_elements(new.payload -> 'versions') v
   where v ->> 'id' = new.payload ->> 'activeVersionId'
   limit 1;
  v_head := coalesce(v_head, new.payload -> 'versions' -> -1);
  new.commit_id := private.widget_repo_commit_id(
    v_head #>> '{provenance,commitId}',
    v_head #>> '{provenance,codeHash}',
    v_head -> 'createdAt'
  );
  return new;
end;
$$;

-- BEFORE triggers fire alphabetically: after 00_sanitize, before lift/verify (0107/0108).
drop trigger if exists marketplace_assets_10_commit on public.marketplace_assets;
create trigger marketplace_assets_10_commit
  before insert on public.marketplace_assets
  for each row execute function public.marketplace_assets_lift_commit();

-- The freeze list (latest: 0137) learns about commit_id.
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
     -- 0193: which commit a release published.
     or new.commit_id is distinct from old.commit_id
  then
    raise exception 'marketplace assets are immutable — publish a new version instead'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

/**
 * File one widget release in the registry: its repo (created for its author, never for
 * anyone else), its commits from the payload's history — only the ones made in THIS
 * lineage; inherited ones belong to the repo they were made in — its code when it is free
 * and not compiled, and its conversation when it published one. Idempotent.
 */
create or replace function private.widget_repo_ingest_asset(p_asset_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.marketplace_assets;
  v_repo public.widget_repos;
  v_parent public.widget_repos;
  v_lineage text;
  v_fork_lineage text;
  v_fork_commit text;
  v_fork_at timestamptz;
  v_priced boolean;
  v_compiled boolean;
  v_visibility text;
  v_root text;
  v_verified boolean := false;
  v_entry jsonb;
  v_ord bigint;
  v_id text;
  v_prev text;
  v_author uuid;
  v_asserted boolean;
  v_n integer;
  v_head text;
begin
  select * into a from public.marketplace_assets where id = p_asset_id;
  if not found or a.kind <> 'widget' or a.author_id is null or coalesce(a.lineage_id, '') = '' then
    return;
  end if;
  if a.lineage_id !~ '^[A-Za-z0-9_.:-]{1,64}$' then return; end if;
  v_lineage := a.lineage_id;

  select * into v_repo from public.widget_repos where lineage_id = v_lineage;
  if found and v_repo.owner_id is distinct from a.author_id then
    return; -- somebody else's repo: a remake under their lineage is not theirs to write
  end if;

  v_priced := coalesce(a.price_usdc, 0) > 0;
  v_compiled := coalesce(a.payload #> '{scope,compiled}', 'false'::jsonb) = 'true'::jsonb;
  -- An UNLISTED release (retracted, or a feed-only post whose audience may be private)
  -- opens nothing: its commits are recorded, its code and chat stay where they were.
  v_visibility := case
    when v_priced or v_compiled or coalesce(a.unlisted, false) then 'metadata'
    when jsonb_typeof(a.payload -> 'chat') = 'array' then 'public'
    else 'source'
  end;
  v_fork_lineage := nullif(left(coalesce(a.payload #>> '{lineage,forkedFrom,lineageId}', ''), 64), '');
  v_fork_commit := public.widget_commit_id(a.payload #>> '{lineage,forkedFrom,atCommitId}');
  v_fork_at := private.widget_repo_ts(a.payload #> '{lineage,forkedFrom,at}');

  if v_repo.lineage_id is null then
    v_root := v_lineage;
    if v_fork_lineage is not null and v_fork_lineage <> v_lineage then
      select * into v_parent from public.widget_repos where lineage_id = v_fork_lineage;
      if found and v_fork_commit is not null and exists (
        select 1 from public.widget_commits c
         where c.root_lineage_id = v_parent.root_lineage_id and c.commit_id = v_fork_commit
      ) then
        v_verified := true;
        v_root := v_parent.root_lineage_id;
      end if;
    end if;
    insert into public.widget_repos (
      lineage_id, root_lineage_id, forked_from_lineage_id, forked_from_commit_id, fork_verified,
      owner_id, owner_username, title, icon, visibility, sync, origin_at, release_asset_id
    ) values (
      v_lineage, v_root, v_fork_lineage, v_fork_commit, v_verified,
      a.author_id, a.author_username, left(coalesce(a.title, ''), 120),
      private.widget_repo_icon(a.payload -> 'icon', a.author_id),
      v_visibility, false,
      private.widget_repo_ts(a.payload #> '{lineage,createdAt}'),
      a.id
    )
    on conflict (lineage_id) do nothing
    returning * into v_repo;
    if v_repo.lineage_id is null then return; end if;
    if v_verified then
      update public.widget_repos set fork_count = fork_count + 1 where lineage_id = v_fork_lineage;
    end if;
  else
    update public.widget_repos
       set release_asset_id = a.id,
           title = left(coalesce(a.title, title), 120),
           -- A paywall always wins; otherwise a release can only open a repo further.
           visibility = case
             when v_priced then 'metadata'
             when visibility = 'metadata' and v_visibility <> 'metadata' then v_visibility
             when visibility = 'source' and v_visibility = 'public' then 'public'
             else visibility
           end
     where lineage_id = v_lineage
     returning * into v_repo;
  end if;

  -- Commits: the history the release carried, in order, minus what was inherited.
  v_prev := null;
  for v_entry, v_ord in
    select e, o from jsonb_array_elements(coalesce(a.payload -> 'history', '[]'::jsonb)) with ordinality as h(e, o)
  loop
    continue when jsonb_typeof(v_entry) <> 'object';
    v_id := private.widget_repo_commit_id(v_entry ->> 'id', v_entry ->> 'codeHash', v_entry -> 'createdAt');
    continue when v_id is null;
    -- Made in another lineage (stamped, or older than this lineage's fork point).
    if coalesce(v_entry ->> 'lineageId', '') <> '' then
      if v_entry ->> 'lineageId' <> v_lineage then v_prev := v_id; continue; end if;
    elsif v_fork_at is not null and private.widget_repo_ts(v_entry -> 'createdAt') < v_fork_at then
      v_prev := v_id; continue;
    end if;
    v_author := null;
    v_asserted := false;
    if coalesce(v_entry ->> 'authorId', '') = a.author_id::text or coalesce(v_entry ->> 'authorId', '') = '' then
      v_author := a.author_id;
    elsif (v_entry ->> 'authorId') ~ '^[0-9a-fA-F-]{36}$' then
      select p.id into v_author from public.profiles p where p.id = (v_entry ->> 'authorId')::uuid;
      v_asserted := true;
    end if;
    v_n := case
      when jsonb_typeof(v_entry -> 'n') = 'number' and (v_entry ->> 'n')::numeric between 0 and 1000000
        then floor((v_entry ->> 'n')::numeric)::integer
      else (v_ord - 1)::integer
    end;
    insert into public.widget_commits (
      lineage_id, commit_id, root_lineage_id, parent_lineage_id, parent_commit_id, n,
      author_id, author_username, author_asserted, origin, model, code_hash, is_fork, created_at
    ) values (
      v_lineage, v_id, v_repo.root_lineage_id,
      case
        when public.widget_commit_id(v_entry ->> 'parentId') is not null then (
          select c.lineage_id from public.widget_commits c
           where c.commit_id = public.widget_commit_id(v_entry ->> 'parentId')
             and (c.lineage_id = v_lineage or c.root_lineage_id = v_repo.root_lineage_id)
           order by (c.lineage_id = v_lineage) desc limit 1)
        when v_prev is not null then (
          select c.lineage_id from public.widget_commits c
           where c.commit_id = v_prev and (c.lineage_id = v_lineage or c.root_lineage_id = v_repo.root_lineage_id)
           order by (c.lineage_id = v_lineage) desc limit 1)
      end,
      coalesce(public.widget_commit_id(v_entry ->> 'parentId'), v_prev),
      v_n,
      v_author,
      case when v_author = a.author_id then a.author_username else nullif(left(coalesce(v_entry ->> 'authorUsername', ''), 64), '') end,
      v_asserted,
      case when v_entry ->> 'origin' in ('ai', 'manual', 'import', 'amend') then v_entry ->> 'origin' else 'ai' end,
      nullif(left(coalesce(v_entry ->> 'model', ''), 64), ''),
      nullif(left(coalesce(v_entry ->> 'codeHash', ''), 64), ''),
      coalesce((v_entry ->> 'fork') = 'true', false),
      least(coalesce(private.widget_repo_ts(v_entry -> 'createdAt'), a.published_at), a.published_at + interval '5 minutes')
    )
    on conflict do nothing;
    v_prev := v_id;
  end loop;

  -- Bodies: the versions the release carried, when anyone may read them.
  if v_visibility <> 'metadata' then
    for v_entry in select e from jsonb_array_elements(coalesce(a.payload -> 'versions', '[]'::jsonb)) e loop
      continue when jsonb_typeof(v_entry) <> 'object' or coalesce(v_entry ->> 'code', '') = '';
      v_id := private.widget_repo_commit_id(
        v_entry #>> '{provenance,commitId}', v_entry #>> '{provenance,codeHash}', v_entry -> 'createdAt');
      continue when v_id is null or octet_length(v_entry ->> 'code') > 300000;
      continue when not exists (
        select 1 from public.widget_commits c where c.lineage_id = v_lineage and c.commit_id = v_id);
      insert into public.widget_commit_bodies (lineage_id, commit_id, code, files, prompt)
      values (
        v_lineage, v_id, v_entry ->> 'code',
        public.sanitize_widget_files(v_entry -> 'files'),
        case when v_visibility = 'public' then nullif(left(coalesce(v_entry ->> 'prompt', ''), 4000), '') end
      )
      on conflict do nothing;
    end loop;
  end if;

  -- The conversation, when the release published it: the publisher's own turns.
  if v_visibility = 'public' then
    insert into public.widget_repo_chat (lineage_id, turn_id, at, role, content, author_id, author_username, author_avatar_url, commit_id)
    select
      v_lineage,
      'rel-' || replace(a.id::text, '-', '') || '-' || t.o,
      coalesce(private.widget_repo_ts(t.e -> 'at'), a.published_at),
      t.e ->> 'role',
      left(t.e ->> 'content', 4000),
      a.author_id,
      a.author_username,
      case when t.e ->> 'authorAvatarUrl' like 'https://%' then left(t.e ->> 'authorAvatarUrl', 512) end,
      public.widget_commit_id(t.e ->> 'commitId')
    from jsonb_array_elements(a.payload -> 'chat') with ordinality as t(e, o)
    where jsonb_typeof(t.e) = 'object'
      and t.e ->> 'role' in ('user', 'assistant')
      and coalesce(btrim(t.e ->> 'content'), '') <> ''
      and (coalesce(t.e ->> 'authorId', '') = '' or t.e ->> 'authorId' = a.author_id::text)
    on conflict do nothing;
  end if;

  v_head := a.commit_id;
  update public.widget_repos r
     set commit_count = (select count(*) from public.widget_commits c where c.lineage_id = r.lineage_id),
         last_commit_at = (select max(c.created_at) from public.widget_commits c where c.lineage_id = r.lineage_id),
         head_commit_id = coalesce(
           (select c.commit_id from public.widget_commits c where c.lineage_id = r.lineage_id and c.commit_id = v_head),
           r.head_commit_id,
           (select c.commit_id from public.widget_commits c where c.lineage_id = r.lineage_id order by c.created_at desc limit 1)
         )
   where r.lineage_id = v_lineage;

  -- Forks waiting on a commit this release brought in.
  perform private.widget_repo_verify_waiting(v_lineage);
end;
$$;

/** Verify (and re-root) forks of `p_lineage` whose fork commit is now registered. */
create or replace function private.widget_repo_verify_waiting(p_lineage text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_root text;
  v_waiting text[];
begin
  select root_lineage_id into v_root from public.widget_repos where lineage_id = p_lineage;
  if v_root is null then return; end if;
  select array_agg(r.lineage_id) into v_waiting
    from public.widget_repos r
   where not r.fork_verified
     and r.forked_from_lineage_id = p_lineage
     and exists (select 1 from public.widget_commits c
                  where c.root_lineage_id = v_root and c.commit_id = r.forked_from_commit_id);
  if v_waiting is null then return; end if;
  update public.widget_repos set fork_verified = true where lineage_id = any (v_waiting);
  update public.widget_repos set fork_count = fork_count + array_length(v_waiting, 1) where lineage_id = p_lineage;
  perform private.widget_repo_reroot(v_waiting, v_root);
end;
$$;

create or replace function public.marketplace_assets_widget_repo_ingest()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.widget_repo_ingest_asset(new.id);
  exception when others then
    -- The registry is a reading of the release, never a condition of it.
    raise warning 'widget registry ingest skipped for %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists marketplace_assets_widget_repo_ingest on public.marketplace_assets;
create trigger marketplace_assets_widget_repo_ingest
  after insert on public.marketplace_assets
  for each row execute function public.marketplace_assets_widget_repo_ingest();

-- ---------------------------------------------------------------------------------
-- 8. Account deletion: credit stays, words go
-- ---------------------------------------------------------------------------------

/** Called by the server's account deletion before the auth user goes: the person's chat
 *  turns are deleted, their name is blanked from repos and commits (the profile FK nulls
 *  the id), their commits and published code stay — other people's forks are built on
 *  them. */
create or replace function public.widget_repos_forget_user(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.widget_repo_chat where author_id = p_user;
  update public.widget_repos set owner_username = null, sync = false where owner_id = p_user;
  update public.widget_commits set author_username = null where author_id = p_user;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 9. Grants
-- ---------------------------------------------------------------------------------

revoke all on function private.widget_repo_ts(jsonb) from public;
revoke all on function private.widget_repo_icon(jsonb, uuid) from public;
revoke all on function private.widget_repo_commit_id(text, text, jsonb) from public;
revoke all on function private.widget_repo_readable(public.widget_repos) from public;
revoke all on function private.widget_repo_json(public.widget_repos) from public;
revoke all on function private.widget_commit_json(public.widget_commits) from public;
revoke all on function private.widget_repo_reroot(text[], text) from public;
revoke all on function private.widget_repo_register_core(uuid, text, text, boolean, text, jsonb, bigint, text, text) from public;
revoke all on function private.widget_repo_push_core(uuid, text, jsonb) from public;
revoke all on function private.widget_repo_ingest_asset(uuid) from public;
revoke all on function private.widget_repo_verify_waiting(text) from public;

revoke all on function public.widget_repo_register(text, text, boolean, text, jsonb, bigint, text, text) from public;
revoke all on function public.widget_repo_push(text, jsonb) from public;
revoke all on function public.widget_repo_push_as(uuid, text, jsonb) from public;
revoke all on function public.widget_repo_push_chat(text, jsonb) from public;
revoke all on function public.widget_repo_set_thumb(text, text) from public;
revoke all on function public.widget_repo_hide_fork(text, boolean) from public;
revoke all on function public.widget_repo_tree(text, integer, timestamptz) from public;
revoke all on function public.widget_repo_commits(text, integer, integer) from public;
revoke all on function public.widget_repo_checkout(text, text, integer, boolean) from public;
revoke all on function public.widget_repos_forget_user(uuid) from public;
revoke all on function public.marketplace_assets_widget_repo_ingest() from public;

grant execute on function public.widget_repo_register(text, text, boolean, text, jsonb, bigint, text, text) to authenticated;
grant execute on function public.widget_repo_push(text, jsonb) to authenticated;
grant execute on function public.widget_repo_push_chat(text, jsonb) to authenticated;
grant execute on function public.widget_repo_set_thumb(text, text) to authenticated;
grant execute on function public.widget_repo_hide_fork(text, boolean) to authenticated;
grant execute on function public.widget_repo_tree(text, integer, timestamptz) to anon, authenticated;
grant execute on function public.widget_repo_commits(text, integer, integer) to anon, authenticated;
grant execute on function public.widget_repo_checkout(text, text, integer, boolean) to anon, authenticated;

grant execute on function public.widget_repo_push_as(uuid, text, jsonb) to service_role;
grant execute on function public.widget_repos_forget_user(uuid) to service_role;
grant select, insert, update, delete on public.widget_repos to service_role;
grant select, insert, update, delete on public.widget_commits to service_role;
grant select, insert, update, delete on public.widget_commit_bodies to service_role;
grant select, insert, update, delete on public.widget_repo_chat to service_role;
