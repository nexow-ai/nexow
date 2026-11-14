# Widget docs and files

A widget is a folder of files ([`app/widgets/files.ts`](../app/widgets/files.ts)).
This note covers the three things that folder grew: a **README every build keeps
true**, a **Docs tab** that renders it, and the two doors — **upload** and
**download as zip** — in the Code tab.

## The problem

Three gaps, one shape.

1. **A widget could not say what it was.** The only record of a build was the
   chat thread that produced it, which is not published with a compiled copy, is
   pruned locally, and is unreadable at a glance anyway. Open an installed widget
   — or your own from three weeks ago — and the only way to find out what it
   shows, where its data comes from, or why a number is in cents is to read the
   module.
2. **Files could only be added by the agent.** The build agent has six file tools;
   a person had none. A JSON fixture, a stylesheet, a helper module the user
   already had on disk: the only way in was to paste it into the entry module.
3. **Source could only leave one file at a time**, by selecting text in the
   editor.

## The layout

Markdown lives in exactly two places, and both are enforced:

| Path | What it is |
|---|---|
| `README.md` | the front page. Every widget has one |
| `docs/*.md` | everything longer, linked from the README |

Markdown anywhere else (`NOTES.md`, `lib/api.md`) is a **stray**. It still
renders in the Docs tab — hiding a file the author wrote would be worse — but it
is badged, and the verifier asks for it to be moved.

`app/widgets/docs.ts` is the one definition of all of that: `isDocPath`,
`docFiles` (README first, then `docs/**` sorted), `strayDocFiles`, and
`lintWidgetDocs`. It is pure and imports only `files.ts`, because the Docs tab,
the upload path, the codegen file tools and the verifier all need the same
answers and none of them may import each other.

## "Every build updates the README" — how it is actually enforced

Three layers, cheapest first:

1. **The prompt.** `WIDGET_CHAT_DIRECTIVE` states the rule, the section order
   (`## Data`, `## Files`, `## Notes`) and the `docs/` placement, in the same
   block that describes the file tools — so it cannot drift out of the window
   separately from them.
2. **The tool boundary.** `createRepoDraft`'s `refuseWrite` refuses a **new**
   `.md` outside its two homes and names the destination
   (`Write it to docs/NOTES.md instead of "NOTES.md"`). One round, no repair
   turn. An **existing** stray stays editable: refusing to let the model touch a
   file it can see is the one outcome worse than the misplacement.
3. **The verifier.** `buildVerifierLint()` = `lintWidgetCode` **+**
   `lintWidgetDocs` **+** `lintWidgetPerformance` (`~/codegen/widgetPerf`). A
   missing README, a stub README (< 120 characters), or a stray buys the one
   automatic in-turn repair round the verifier already spends — while the build's
   context is hot and the fix costs one `edit_file`. The performance lint is the
   same kind of finding: it asks for a first paint before the first `await`, no
   sub-250 ms timers, and no `ctx.store` used as a time series (a key per sample
   plus a prune loop leaves a permanent tombstone per delete that every device
   downloads at every cold start). The matching prompt section is the
   PERFORMANCE CONTRACT in `WIDGET_CONTRACT_PROMPT`.

`lintWidgetDocs` is deliberately **not** inside `lintWidgetCode`. Those findings
also ride into the chat message as red "issues" chips, and an undocumented widget
still works: a documentation gap does not belong on the same footing as a widget
that renders nothing.

`buildVerifierLint` exists so the four executors (BYOK client loop, the generate
route, the `widgets:build` sweep, `test/live/live-codegen.test.ts`) share one
definition. A verifier that checks different things depending on who is paying
for the turn is not a verifier.

## Markdown is not linked

`linkWidgetFiles` skips `.md` outright. Feeding docs through the module linker
was harmful twice over: each became a `data:` URL in the import map that nothing
could import (charged against `MAX_LINKED_BYTES`), and `importsOf` ran over their
prose — so a README containing the ordinary sample

````markdown
```js
import { fmt } from './lib/format.js'
```
````

made the **whole widget fail to link** the moment that example drifted from the
real tree. A doc must never be able to stop a widget booting.

`linkableFiles()` is the one definition of "what reaches the document", and
`frameKey` reads it too. That matters now that the builder rewrites the README on
every build: the frame key is what decides when a running iframe is thrown away,
and keying it on a file that never enters the document would cost the widget its
boot, its data subscriptions and its in-memory state every time the docs changed.
Two trees that differ only in their README produce the same frame.

Everything else that keys on `canonicalTree` keeps the whole tree on purpose: the
content hash (a README **is** part of a version's identity), and the verifier's
re-arm key — without the docs in it, writing the README would not re-run the
check that asked for it.

## The Docs tab

`app/components/widgets/DocsTab.vue`, sitting between Wires and Code in the
editor strip (`WIDGET_EDITOR_TABS`). It renders the README and `docs/*.md` of the
version **the rail is pointing at**, like Code and Wires — the docs shown belong
to the build being read, not to the build that happens to be running.

Since 2026-11-13 the docs are also edited by hand (`widgets/docs/Editor.vue`): a rich
markdown editor (UEditor) with pages to add, rename and delete, pictures and videos
added as `assets/…` files of the widget (`![alt](assets/board.png)`, a video with the
same syntax), and ```` ```mermaid ```` diagrams. One Save is ONE version
(`useWidgetVersions.saveDocs` → `app/widgets/docsEdit.ts`), built on the version the
rail is pointing at; a compiled copy has no Edit. The top of the tab
(`widgets/docs/Hero.vue`) shows the selected version's picture and the widget's title
and icon, both editable. The same docs render on the marketplace listing, behind the
Widget ⇄ Docs switch on any shared widget, and on the server-rendered `/m/<id>` page;
paid listings show them before purchase (0204), and search reads them.

## Upload

The Code tab's toolbar (upload / download, plus the active file's path so a
collapsed explorer is not the only clue).

- `app/widgets/upload.ts` is pure: `uploadPath` turns an OS filename into a
  widget path (POSIX separators, no traversal, deepest 5 segments, invalid
  characters hyphenated) **and applies the docs layout** — an uploaded
  `guide.md` is filed at `docs/guide.md`. `planUpload` merges, with uploads
  winning over what is there, and validates the result **as a whole** against
  `MAX_FILES` / `MAX_FILE_CHARS` / `MAX_TREE_CHARS`. A rejected upload changes
  nothing; there is no partial application.
- **A browser hands JavaScript the file's NAME, never its folder.** Selecting every
  file in a widget folder delivers `format.js` for `lib/format.js`, so the obvious
  gesture used to commit a tree whose `index.js` imported a module that was no
  longer there — behind a green "Files added" toast, with only the canvas saying
  so. `planUpload` re-files an upload that landed at the root when exactly one
  unresolved import in the tree ends in that basename. Conservative on purpose:
  ambiguity is left alone, and a file with relative imports of its own is never
  moved, because moving it would silently re-point those specifiers.
- **The last gate is `linkWidgetFiles`.** If the merged tree does not link but the
  base tree did, the upload is refused whole — never commit a break the widget did
  not already have. A tree that was *already* unlinkable is allowed through:
  uploading the missing half of a broken widget is exactly how you fix it.
- `useWidgetVersions.addFiles` commits the plan through the same `addVersion`
  path a build uses: a real commit, parented to the **selected** version, stamped
  `origin: 'manual'`, and refused outright on a compiled copy.
- Two refusals exist only because they are reachable in one gesture: an upload
  whose text matches what is already stored (it would commit a version identical
  to the one before it), and helper-only files dropped on a widget with no build
  yet — `validateFiles` is happy with an **empty** `index.js`, so that would
  commit a version that cannot run and cannot say why.

## Download

`app/widgets/zip.ts` — a hand-rolled STORE-method zip, ~80 lines and no
dependency. A widget tree is capped at 300k characters, so the worst case is a
~300KB download of text; shipping DEFLATE would cost far more in the client
bundle than it saves, and `CompressionStream('deflate-raw')` would need a second
code path anyway.

Everything lands under one folder named after the widget (`sun-clock.zip` →
`sun-clock/index.js`). The archive holds the tree **as it is on screen** — the
unsaved editor draft, not the stored entry — because handing the user a different
program from the one they are looking at, with nothing saying so, is the worse
failure.

## Gotchas

- Adding a README makes a previously single-file widget **multi-file**, so its
  content hash changes and `commitFields` starts writing `files`. That is
  correct (the README is part of the version's identity) but it is why the ten
  starter widgets in `starter/widgets/` deliberately have **no** README: their
  hashes are baked into `widget_templates.code_hash` and published
  `marketplace_assets` rows.
- `.md` is already in `ALLOWED_EXT` and in the SQL sanitizer's extension pattern
  (`0146_widget_multifile_files.sql`), so nothing server-side needed changing.
- `scannableCode` filters to `.js`, so the privacy/venue scanners never read
  prose.
