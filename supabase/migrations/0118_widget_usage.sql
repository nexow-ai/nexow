-- PER-WIDGET USAGE DATA — the durable channel behind ctx.usage.
--
-- A published widget (a quiz, a game) can now ask each viewer's OWN account to
-- remember something about their activity in it — a score, a level, a progress
-- marker — and read back everyone else's, keyed to the widget's LINEAGE (see
-- app/widgets/lineage.ts) so a leaderboard aggregates across every install of the
-- same widget, not one canvas. This is the one channel that lets a public widget's
-- code make one viewer's data visible to OTHER viewers (the sandbox otherwise has
-- no network of its own — see app/widgets/sandbox.ts) — everything here exists to
-- keep that channel narrow: gated to lineages that have actually been PUBLISHED,
-- one row per (lineage, viewer), no history, no free-form growth.
--
-- Modeled on marketplace_asset_views / record_asset_view (0103): write-only via a
-- security-definer RPC, no direct table policy. Unlike a view count, a leaderboard
-- has to read OTHER people's rows too, so there is a matching read RPC — but it
-- still never grants raw table access, and it still only ever returns rows for a
-- lineage that has a real marketplace_assets row (i.e. was actually published).

create table if not exists public.widget_usage (
  lineage_id text not null,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  -- Author-controlled shape (e.g. { score, level }) — small and structured, not a
  -- log. Size-capped in record_widget_usage() below.
  data       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (lineage_id, user_id)
);

create index if not exists widget_usage_lineage_idx
  on public.widget_usage (lineage_id, updated_at desc);

alter table public.widget_usage enable row level security;

-- No select/insert/update policy at all: every access goes through the two
-- security-definer RPCs below, which apply the "must be a published lineage"
-- rule that a raw RLS predicate on this table would otherwise have to repeat.

/**
 * Upsert the CALLER's own row for a widget lineage. Silently returns false
 * (never raises) when the lineage isn't a published one — a private or
 * not-yet-published widget calling ctx.usage.record() gets a no-op, which the
 * codegen contract documents as expected, not an error a widget must handle.
 *
 * auth.uid() is taken server-side; a widget can only ever write data attributed
 * to whoever is actually running it, never to another user.
 */
create or replace function public.record_widget_usage(p_lineage_id text, p_data jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_lineage text := nullif(btrim(coalesce(p_lineage_id, '')), '');
begin
  if v_uid is null or v_lineage is null then
    return false;
  end if;
  if p_data is null or pg_column_size(p_data) > 8192 then
    return false;
  end if;
  if not exists (
    select 1 from public.marketplace_assets where lineage_id = v_lineage
  ) then
    return false;
  end if;

  insert into public.widget_usage (lineage_id, user_id, data)
    values (v_lineage, v_uid, p_data)
    on conflict (lineage_id, user_id)
    do update set data = excluded.data, updated_at = now();

  return true;
end;
$$;

grant execute on function public.record_widget_usage(text, jsonb) to authenticated;

/**
 * Every recorded entry for a widget lineage, joined with the public profile
 * fields a leaderboard needs to render a name + link. Same "must be published"
 * gate as the write side; readable by anonymous visitors too, since a public
 * widget preview (community feed, profile page) can render while signed out.
 */
create or replace function public.widget_usage_list(p_lineage_id text, p_limit integer default 50)
returns table (
  user_id     uuid,
  username    text,
  display_name text,
  avatar_url  text,
  data        jsonb,
  updated_at  timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lineage text := nullif(btrim(coalesce(p_lineage_id, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if v_lineage is null then
    return;
  end if;
  if not exists (
    select 1 from public.marketplace_assets where lineage_id = v_lineage
  ) then
    return;
  end if;

  return query
    select u.user_id, p.username, p.display_name, p.avatar_url, u.data, u.updated_at
    from public.widget_usage u
    join public.profiles p on p.id = u.user_id
    where u.lineage_id = v_lineage
    order by u.updated_at desc
    limit v_limit;
end;
$$;

grant execute on function public.widget_usage_list(text, integer) to anon, authenticated;
