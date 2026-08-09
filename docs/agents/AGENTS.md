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

Generated widget code **cannot reach a third-party host**: the sandbox CSP's `connect-src` allows
only the app's own origin (the `ctx.image`/`ctx.video`/`ctx.map` proxy URLs, so a library can read
those bytes for a canvas texture) and the module CDNs. External data reaches it only through `ctx`:
a connected venue via `ctx.data.history/subscribe/query/feed/...`, or an arbitrary public endpoint
via `ctx.data.http()`, which the host performs. If you change this contract, change it in all four
places or it will be wrong somewhere: the type in `app/connections/contract.ts`, the sandbox surface
in `app/widgets/sandbox.ts`, the bridge in `useWidgetBridge.ts`, and the prompt in
`app/codegen/widgetPrompt.ts`.

Only routes that explicitly set `access-control-allow-origin` are reachable from the sandbox at all
(the iframe is opaque-origin, so its requests arrive with `Origin: null` and no credentials). Today
that is exactly the read-only public-asset proxies: `/api/connections/image`, `/api/connections/video`,
`/api/maps/tile`, `/api/maps/streetview`, `/api/maps/geocode`. That per-route opt-in is the real
boundary — keep it deliberate when adding routes.

## Git

- **Never** reference Claude, Copilot or any AI agent in commit messages, PR titles, PR bodies or
  commit trailers.
- Do not open a pull request unless asked. When a branch is ready, ask what to do with it.
- The user does their own commits, branches and tags — often while you are working, so the tree can
  change under you. Do not revert or "fix" changes you did not make.

## Rules

JS Package Manegr (Runtime): In JS/TS project always use pnpm or bun, look for pnpm-lock.yaml and pnpm-workspace.yaml, or for bun.lock, to decide which one do you have to use. If there is none of them, then use pnpm by default.

Git commits: When the user asks you to commit, you must look at the changes and do multiple commits grouping the changes based on new features, fixes, refactors, etc. Always use Conventional Commits:

1. fix: a commit of the type fix patches a bug in your codebase (this correlates with PATCH in Semantic Versioning).
2. feat: a commit of the type feat introduces a new feature to the codebase (this correlates with MINOR in Semantic Versioning).
3. BREAKING CHANGE: a commit that has a footer BREAKING CHANGE:, or appends a ! after the type/scope, introduces a breaking API change (correlating with MAJOR in Semantic Versioning). A 4. BREAKING CHANGE can be part of commits of any type.
   types other than fix: and feat: are allowed, for example @commitlint/config-conventional (based on the Angular convention) recommends build:, chore:, ci:, docs:, style:, refactor:, perf:, test:, and others.
4. footers other than BREAKING CHANGE: <description> may be provided and follow a convention similar to git trailer format.

Additional types are not mandated by the Conventional Commits specification, and have no implicit effect in Semantic Versioning (unless they include a BREAKING CHANGE). A scope may be provided to a commit’s type, to provide additional contextual information and is contained within parenthesis, e.g., feat(parser): add ability to parse arrays.

The key words “MUST”, “MUST NOT”, “REQUIRED”, “SHALL”, “SHALL NOT”, “SHOULD”, “SHOULD NOT”, “RECOMMENDED”, “MAY”, and “OPTIONAL” in this document are to be interpreted as described in RFC 2119.

1. Commits MUST be prefixed with a type, which consists of a noun, feat, fix, etc., followed by the OPTIONAL scope, OPTIONAL !, and REQUIRED terminal colon and space.
2. The type feat MUST be used when a commit adds a new feature to your application or library.
3. The type fix MUST be used when a commit represents a bug fix for your application.
4. A scope MAY be provided after a type. A scope MUST consist of a noun describing a section of the codebase surrounded by parenthesis, e.g., fix(parser):
5. A description MUST immediately follow the colon and space after the type/scope prefix. The description is a short summary of the code changes, e.g., fix: array parsing issue when multiple spaces were contained in string.
6. A longer commit body MAY be provided after the short description, providing additional contextual information about the code changes. The body MUST begin one blank line after the description.
7. A commit body is free-form and MAY consist of any number of newline separated paragraphs.
8. One or more footers MAY be provided one blank line after the body. Each footer MUST consist of a word token, followed by either a :<space> or <space># separator, followed by a string value (this is inspired by the git trailer convention).
9. A footer’s token MUST use - in place of whitespace characters, e.g., Acked-by (this helps differentiate the footer section from a multi-paragraph body). An exception is made for BREAKING CHANGE, which MAY also be used as a token.
10. A footer’s value MAY contain spaces and newlines, and parsing MUST terminate when the next valid footer token/separator pair is observed.
11. Breaking changes MUST be indicated in the type/scope prefix of a commit, or as an entry in the footer.
12. If included as a footer, a breaking change MUST consist of the uppercase text BREAKING CHANGE, followed by a colon, space, and description, e.g., BREAKING CHANGE: environment variables now take precedence over config files.
13. If included in the type/scope prefix, breaking changes MUST be indicated by a ! immediately before the :. If ! is used, BREAKING CHANGE: MAY be omitted from the footer section, and the commit description SHALL be used to describe the breaking change.
14. Types other than feat and fix MAY be used in your commit messages, e.g., docs: update ref docs.
15. The units of information that make up Conventional Commits MUST NOT be treated as case-sensitive by implementors, with the exception of BREAKING CHANGE which MUST be uppercase.
16. BREAKING-CHANGE MUST be synonymous with BREAKING CHANGE, when used as a token in a footer.

Other rules:

- Do not co-author, neither add agent comments (like cursor, claude, codex, etc.) in your commits.
- Do not commit anything if the user doesn't ask for.
- Do not create \*.md docs or modify the CHANGELOG.md if the user doesn't ask for.
