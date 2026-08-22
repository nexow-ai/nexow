-- Bots get a commit history and a build conversation.
--
-- A widget has kept an immutable version list and a build thread since the beginning; a
-- bot was ONE MUTABLE ROW. Every edit overwrote spec/schedule/delivery in place, so the
-- configuration a bot was running last Tuesday — when it fired the alert the user is now
-- asking about — no longer existed anywhere. That is a worse gap for a bot than for a
-- widget, because a bot runs unattended: nobody is watching at the moment it acts, so the
-- record is the only account of what it was.
--
-- Two tables, mirroring what `bots` + `bot_runs` already do:
--
--   bot_versions — one row per commit. Append-only BY POLICY (there is deliberately no
--                  UPDATE policy below): an immutable history cannot have one version id
--                  standing for two different documents, and the widget path learned that
--                  the hard way (see useWidgetVersions.updateCurrent, which APPENDS an
--                  'amend' version rather than rewriting in place). Here the database
--                  enforces it rather than trusting every future caller to remember.
--
--   bot_messages — the build conversation, one row per turn, each optionally naming the
--                  version it produced. Its own table, NOT a jsonb column on `bots`:
--                  the fleet query is `select * from bots`, and threading a growing
--                  transcript through it would make opening the panel pay for every
--                  conversation the account has ever had.
--
-- `bots.active_version` already exists (0008 reserved it and nothing ever wrote it). It
-- becomes the pointer to the running version — no new column needed.
--
-- Additive and idempotent: nothing here changes an existing column, and a bot with no
-- versions still runs exactly as it did (the client falls back to the row's own spec).

-- ── bot_versions ──────────────────────────────────────────────────────────────
-- `code` is TEXT, not jsonb, and that is load-bearing: the version's identity is the
-- hash of this exact text, and jsonb does not preserve object key order — the document
-- would come back ordered differently than it went in and every version would read as
-- tampered on the next device. It is stored as the client serialized it. (Same reason
-- WidgetVersion.files is an array rather than a record.)
create table if not exists public.bot_versions (
  id          uuid primary key default gen_random_uuid(),
  bot_id      uuid not null references public.bots on delete cascade,
  user_id     uuid not null references auth.users on delete cascade,
  prompt      text not null default '',
  code        text not null,
  parent_id   uuid,
  usage       jsonb,
  provenance  jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),

  -- The client caps history at MAX_BOT_VERSIONS (~200 documents of a few hundred bytes);
  -- this bounds a single row so a malformed client cannot park a megabyte per commit.
  constraint bot_versions_code_len check (char_length(code) <= 200000),
  constraint bot_versions_prompt_len check (char_length(prompt) <= 4000)
);

alter table public.bot_versions enable row level security;

drop policy if exists "Users read their own bot versions" on public.bot_versions;
create policy "Users read their own bot versions"
  on public.bot_versions for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their own bot versions" on public.bot_versions;
create policy "Users insert their own bot versions"
  on public.bot_versions for insert
  with check ((select auth.uid()) = user_id);

-- Deleting is allowed (the client prunes an over-long history, and dropping a bot must
-- take its versions with it). Updating is NOT: see the header.
drop policy if exists "Users delete their own bot versions" on public.bot_versions;
create policy "Users delete their own bot versions"
  on public.bot_versions for delete
  using ((select auth.uid()) = user_id);

-- No `update` in this grant, deliberately — the missing policy already refuses it, and a
-- privilege that is never meant to be used should not be handed out. See the header.
grant select, insert, delete on table public.bot_versions to authenticated;

-- The rail's query: one bot's history, newest first.
create index if not exists bot_versions_bot_idx
  on public.bot_versions (bot_id, created_at desc);

-- ── bot_messages ──────────────────────────────────────────────────────────────
-- The build conversation. `version_id` links a turn to the commit it produced, which is
-- what lets the rail jump into the transcript and the transcript link out to a version.
-- Nullable and NOT a foreign key: a pruned version must not delete the message that
-- explains it — the conversation is the more durable of the two records.
create table if not exists public.bot_messages (
  id          uuid primary key default gen_random_uuid(),
  bot_id      uuid not null references public.bots on delete cascade,
  user_id     uuid not null references auth.users on delete cascade,
  role        text not null,
  content     text not null default '',
  version_id  uuid,
  usage       jsonb,
  meta        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),

  constraint bot_messages_role_chk check (role in ('user', 'assistant')),
  constraint bot_messages_content_len check (char_length(content) <= 20000)
);

alter table public.bot_messages enable row level security;

drop policy if exists "Users read their own bot messages" on public.bot_messages;
create policy "Users read their own bot messages"
  on public.bot_messages for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their own bot messages" on public.bot_messages;
create policy "Users insert their own bot messages"
  on public.bot_messages for insert
  with check ((select auth.uid()) = user_id);

-- A turn is written twice: once when it is sent (pending), once when it settles with its
-- text and the version it built. So unlike versions, messages ARE updatable.
drop policy if exists "Users update their own bot messages" on public.bot_messages;
create policy "Users update their own bot messages"
  on public.bot_messages for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete their own bot messages" on public.bot_messages;
create policy "Users delete their own bot messages"
  on public.bot_messages for delete
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on table public.bot_messages to authenticated;

-- The thread's query: one bot's conversation in order.
create index if not exists bot_messages_bot_idx
  on public.bot_messages (bot_id, created_at);
