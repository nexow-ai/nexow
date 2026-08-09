-- WIDGET TEMPLATES — the curated starter pack a brand-new account is seeded with,
-- and the registry that keeps the repo folder (`starter/`) and this database in step.
--
-- A new account used to land on an empty canvas: two blank workspaces and a single
-- prefilled composer box. Nothing on screen showed what a widget IS, what its build
-- conversation looks like, or that versions and lineage exist — the three things the
-- product is actually about. So ten finished widgets now ship WITH the app, each one
-- published the ordinary way and installed onto an "Examples" workspace at first run,
-- carrying the real conversation that produced it.
--
-- THIS IS NOT A SECOND CATALOGUE. Every template is an ordinary `marketplace_assets`
-- row published by the official account through `publish_marketplace_asset` — the same
-- RPC, the same sanitizers, the same lineage DAG, the same install path and royalty
-- chain as any author's work. Nothing about a starter widget is special-cased server
-- side, which is the point: a user who forks one continues a real lineage rather than
-- discovering that the app's own examples live in a private dialect.
--
-- What this table adds is the CURATION on top: which published assets make up the
-- pack, in what order, on which screen, and whether they are still part of it. One row
-- per `slug`, where the slug is owned by the repo folder (`starter/widgets/<slug>/`)
-- and is what makes re-seeding idempotent — `code_hash` tells the seed script whether
-- the folder has drifted from what was published, so an unchanged run republishes
-- nothing and mints no new version.
--
-- WHY THE CLIENT READS IT. The seeding payloads themselves are BUNDLED (the repo
-- folder), so first-run seeding needs no network and works in privacy mode. But the
-- asset ids baked into that folder are the ids of the environment they were pulled
-- from — production. A dev or staging database that seeded its own copies has
-- different ids, and stamping a user's widget with a dangling `assetId` would quietly
-- break "where did this come from". So the client resolves slug → asset id from THIS
-- table at seed time and only falls back to the bundled ids when the read fails.
--
-- WRITES ARE SERVICE-ROLE ONLY. There is deliberately no insert/update/delete policy:
-- the pack is curated in the repo and applied by `bun run starter:seed`, never from a
-- browser. Reads are public (anon included) for the same reason the assets themselves
-- are — a signed-out visitor on a listing page may be looking at one.

create table if not exists public.widget_templates (
  -- Owned by the repo folder: starter/widgets/<slug>/. Stable across republishes,
  -- which is what makes the seed script idempotent.
  slug        text primary key,
  -- The published asset this template points at. Cascade is safe because marketplace
  -- history is append-only and only the service role can delete from it at all.
  asset_id    uuid not null references public.marketplace_assets (id) on delete cascade,
  -- The lineage root, denormalized so a client can tell whether a user's copy
  -- descends from the official one without walking the DAG.
  root_id     uuid not null,
  version     integer not null default 1,
  -- Hash of the active version's code as published. The seed script's "has the folder
  -- changed?" answer — equal means do nothing, different means publish a new version.
  code_hash   text not null default '',
  -- Which screen of the Examples workspace it belongs on, and its order within the
  -- pack. Geometry stays in the repo manifest (layout is presentation, and seeding
  -- must not need a round trip to lay a screen out).
  screen      text not null default '',
  sort        integer not null default 0,
  -- Part of the first-run pack. A template can stay published and installable while
  -- being dropped from what new accounts are seeded with.
  starter     boolean not null default true,
  -- Kill switch that doesn't rewrite history: retire a template without deleting the
  -- row the published asset is still reachable through.
  enabled     boolean not null default true,
  updated_at  timestamptz not null default now()
);

comment on table public.widget_templates is
  'Curated starter pack: which published marketplace assets ship as the built-in examples. Written only by the starter:seed script (service role); read by anyone.';

-- The pack read, in pack order.
create index if not exists widget_templates_pack_idx
  on public.widget_templates (enabled, starter, sort);
-- Reverse lookup: "is this asset one of the official examples?"
create index if not exists widget_templates_asset_idx
  on public.widget_templates (asset_id);

alter table public.widget_templates enable row level security;

-- Public, like the assets they point at: a signed-out visitor may be reading a
-- listing page for one, and the first-run seeder resolves slugs before the user has
-- done anything at all.
drop policy if exists "Widget templates are public" on public.widget_templates;
create policy "Widget templates are public"
  on public.widget_templates for select
  using (true);

grant select on table public.widget_templates to anon, authenticated;
grant select, insert, update, delete on table public.widget_templates to service_role;

-- `updated_at` means "when the seed script last touched this", so it is stamped by
-- the write rather than trusted from the caller.
create or replace function public.widget_templates_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists widget_templates_touch on public.widget_templates;
create trigger widget_templates_touch
  before insert or update on public.widget_templates
  for each row execute function public.widget_templates_touch();
