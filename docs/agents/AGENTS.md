# Working in this repo

`CLAUDE.md` includes this file. It had never existed, so those instructions were silently not
loading — this is a first pass assembled from conventions actually verified in the code and the
test suite. **Please edit it**: anything here that is your preference rather than a fact about the
codebase is a guess, and rules you disagree with are worse than no rules.

## Tooling

- **bun**, never npm or yarn. `bun run test:ci`, `bun run typecheck`, `bun run dev`.
- `bun run typecheck` is `nuxt typecheck` (vue-tsc). It must be clean before anything is done.
- The full suite is ~4 minutes. Run the affected files first, the whole suite before claiming done.

## Storage: the dual-backend seam

`app/widgets/db/index.ts` is the driver seam. Every exported function branches on `isCloudMode()`
and forwards to the identically-named implementation in `app/sync/cloudDb.ts`; otherwise the
IndexedDB code in the same file runs. Consequences:

- **Add a function to both backends, or to neither.** The two have drifted before (`addVersion`
  dropped `meta` in cloud only; chat was sanitized in local only), and each drift was a bug that
  only appeared for signed-in users — i.e. everyone.
- Pure logic shared by both goes in a sibling module (`./prune`, `./plainChat`, `./codeHash`), so
  the cloud driver never imports the IndexedDB module. That import would be a cycle.
- **Rebuild records by SPREADING the existing one**, never by listing fields. A field-by-field
  literal silently drops everything not on the list.
- A widget is replicated as THREE collections — a `widget` head, one `widget-version` doc per
  version, one `widget-chat` doc per message. Callers never see this: `getWidgetRecord` assembles a
  normal `WidgetRecord`. See `WIDGET_CHILD_SEP` in `app/sync/docTypes.ts` for why.

## Sync

- New replicated collection → register it in `app/sync/docTypes.ts` (flush tier, journalling) and,
  if the UI must react to remote changes, add a `registerCollectionApplier` from a client plugin.
  A collection with no applier and no ping fans out to **nothing**.
- Realtime payloads are **advisory** — large rows truncate. Never consume row data from an event;
  pull by watermark instead.
- Telemetry (logs, thumbnails, `ctx.state`, usage) must never be treated as an edit.

## Database

- Migrations are `supabase/migrations/00NN_name.sql`, sequential. Document each one in
  `supabase/README.md`.
- Validate before claiming done. There is a local Supabase Postgres on `127.0.0.1:54322`; applying
  the chain to a scratch database catches far more than reading the SQL does.
- RLS is not the only boundary — check column-level grants too. A whole-table `grant update` has
  let an author rewrite published content and forge a ranking counter.
- Prefer enforcing an invariant in the DATA (a write-side trigger) over per-read redaction. Every
  read path added later silently opts out of a read-side sanitizer.

## i18n

- `t()` in templates, never `$t()` — the linter rewrites it and `$t` trips vue-tsc.
- Every new key goes in **both** `en` and `es`. `test/i18n/locale-parity.test.ts` enforces it.
- Escape `@` in i18n values (vue-i18n treats it as a linked-message marker).
- Do NOT call `useI18n()` at the top of a widely-instantiated composable: `useWidgetLibrary` is
  created inside `useDashboards`, so doing that forced an i18n context onto every consumer and
  broke 8 component test files at once.

## Tests

- Vitest, with per-file `// @vitest-environment node | happy-dom | nuxt`.
- Fake timers **deadlock fake-indexeddb** — use them for cloud-mode cases only.
- Use a plain `ref()`, never `useTemplateRef`, in components under `mountSuspended` ("object is not
  extensible" kills the whole file).
- Cross-tab tests need a fake `BroadcastChannel` + a reset hook, or they pass alone and fail in the
  suite.
- When a test encodes behaviour you are deliberately changing, update it **and say why in a
  comment**. Do not delete an assertion to make a run green.

## Widget runtime

Generated widget code has **no network of its own** (`connect-src 'none'`). Data reaches it only
through `ctx`: a connected venue via `ctx.data.history/subscribe/query/feed/...`, or an arbitrary
public endpoint via `ctx.data.http()`, which the host performs. If you change this contract, change
it in all four places or it will be wrong somewhere: the type in `app/connections/contract.ts`, the
sandbox surface in `app/widgets/sandbox.ts`, the bridge in `useWidgetBridge.ts`, and the prompt in
`app/codegen/widgetPrompt.ts`.

## Git

- **Never** reference Claude, Copilot or any AI agent in commit messages, PR titles, PR bodies or
  commit trailers.
- Do not open a pull request unless asked. When a branch is ready, ask what to do with it.
- The user does their own commits, branches and tags — often while you are working, so the tree can
  change under you. Do not revert or "fix" changes you did not make.
