# Screen bundles

A **screen bundle** is a whole canvas as a folder of files: every widget's source and
history, every conversation that produced it, the wires between them, and every setting
the screen and its boxes had. Right-click a canvas → **Download screen (.zip)** writes
one; **Import screen from .zip…** turns one back into a screen — as does dropping the
.zip straight onto the canvas, which is the route that still works if a browser refuses
to open a file dialog.

It is the third way a screen can leave the app, and the only one that copies it:

| Door | Carries | For |
| --- | --- | --- |
| Publish (`app/marketplace/capture.ts`) | the running version of each widget, geometry, wires, lineage metadata | a stranger installing your work |
| Collaborate (`app/sync/collab*`) | a live projection, for as long as the session lasts | working on one screen together |
| **Bundle** (`app/screens/*`) | **everything** | a backup, a handover, a move between accounts |

Publishing deliberately sheds prompts, the build thread, older versions, the zoom, the
scroll axes and the per-box chrome, because a published asset is a product. A bundle
sheds nothing that belongs to the screen.

## The pieces

| Piece | Where | What it is |
| --- | --- | --- |
| The format | `app/screens/bundle.ts` | The folder layout, and both directions of it (`writeBundleFiles` / `readBundleFiles`). Pure. |
| The read | `app/screens/capture.ts` | Live records → a bundle. I/O against the local stores only. |
| The write | `app/screens/install.ts` | A bundle → fresh records, with every id re-minted. Pure. |
| The store writes | `app/screens/materialize.ts` | Puts a built bundle into the record stores. Split out so the tests drive the REAL writer on both storage backends. |
| The doors | `app/composables/widgets/useScreenBundle.ts` | File picker, zip, toasts, sequencing. |
| The archive | `app/widgets/zip.ts` | Reader and writer. Deflates on the way out (a bundle is ~8× bigger than a widget tree), reads stored *and* deflated on the way in. |

## The layout

```
btc-desk/
  README.md                        what this is (informational)
  config.json                      the screen: canvas settings, layout, groups,
                                   board elements, and the index of everything below
  widgets/01-btc-chart/
    widget.json                    record head, version index, chat, state, ctx.store,
                                   attachments, preview
    chat.md                        the conversation, readable (informational)
    src/index.js                   the ACTIVE version's tree
    src/lib/ma.js
    versions/001-9f2a1c/index.js   every other version, oldest first
  links/01-chart-to-ticker/
    link.json
    src/link.js                    the active wire's code
    versions/001-3b7e/link.js
```

Two rules make that an interchange format rather than a pretty dump:

1. **Every byte of source lives in exactly one file.** The JSON names a `dir` per version
   and never holds the code, so there is no second copy to disagree with the first. Extract
   the folder, edit `src/index.js`, zip it back up, import — and the edit is what runs.
   `chat.md` and `README.md` are the only derived files, and neither is ever read back.
2. **Ids never travel.** Folder names are the refs: a group points at `01-btc-chart`, not
   at a UUID that means nothing on the importing device.

## Importing

Always **additive**. Every id is re-minted — widgets, groups, versions, links, board
elements, chat messages — so a file can be imported twice, or imported back onto the
machine it came from, without colliding with what is already there. The screen name is
de-duplicated against its new siblings (`Clone lab (2)`).

Re-minting version ids costs one thing that has to be paid for rather than ignored: a chat
turn points at the version it built (`versionId`), and the rail's "Widget updated" button
follows that pointer. `buildScreenBundle` remaps the thread through the **same** map as the
version list, so an imported transcript still jumps to the right commit.

The caps the app enforces on its own data are re-applied to a file: `MAX_FILES` /
`MAX_TREE_CHARS` per version (a version that breaks them is dropped, the rest import),
`MAX_VERSIONS`, `MAX_CHAT_MESSAGES`, `MAX_DRAFT_CHARS`, and limits on what an archive may
unpack to at all. The API draft is re-validated with `validateApiSpec`, board elements go
through the marketplace's `parseBoardElements`, and a preview is only accepted as an inline
`data:image/…` URL.

### Nothing happens in silence

A picker that yields no file has three different reasons behind it, and they are not the
same sentence: the user cancelled (say nothing), the file was not a bundle (say what was
wrong with it), or **the dialog never opened at all** (say that, or the menu item looks
broken). `useFilePicker.openFilesDetailed` reports which one, and a blocked dialog is
detected rather than waited on — a file chooser only opens with transient user
activation, and a click the browser ignores fires no `change`, no `cancel` and no
`focus`, so a promise waiting for one of those never settles. Every notice this feature
raises is `force`d past `notify`'s 8-second title throttle, because a deliberate one-shot
action must never complete without a word.

Records are written **before** the screen joins the workspace tree — a `WidgetBox` mounts
the moment its box appears and reads its code immediately. Same rule as `installScreen`
and `createScreenWithWidgets`.

## What never travels

Nothing that belongs to the device rather than to the screen:

- **credentials of any kind.** The venues a widget reads through are named, so the importer
  is offered a Connect row; the keys behind them are not. A screen that reads from a broker
  arrives wired to that broker and unconnected to it.
- **live-collaboration pointers** (`collabId` / `collabOwned`) — they name a session that
  exists nowhere else.
- **logs and CPU/memory metrics** — this machine's telemetry.
- **`dataCalls`** — the record of reads that actually ran, which gates publishing a data
  API. It is an observation, not a setting: a file cannot vouch for what a widget did, and
  the copy re-earns the list the first time it runs.
- **chat attachment bytes** — the metadata travels (so the transcript stays honest about
  what the model was shown); a base64 screenshot is not part of a screen.

Code, of course, *does* travel, and runs in the same sandbox any installed widget runs in.
That boundary is unchanged: a bundle is no more privileged than a marketplace install.

## Lineage

A copy is the same widget somewhere else, so `lineage.id` is preserved and stamped with
`installedFrom: { source: 'file' }` — a fifth source alongside marketplace, community,
library and copy. The version rail says "Added from a file". Provenance on each commit
(author, model, content hash) is carried verbatim; like all client-side lineage it is a
claim the client makes, and publishing re-verifies it server-side.

## Tests

`test/screens/screenBundle.test.ts` runs the whole loop — live records → folder → real zip
bytes → folder → live records — and asserts field by field, including the hand-edited
folder, the macOS re-zip, the stored-not-deflated archive, and the archives that should be
refused.

`test/composables/widgets/useScreenBundle.test.ts` covers what that file cannot reach: the
picker (cancelled, failed), a .zip that is not a bundle, the shared-screens workspace
fallback, and that an import is a single Ctrl+Z.

The format suite runs the loop **on both storage backends**. Everything defaults to the IndexedDB driver
(`storageMode` is `'local'` with no session), which is not what a signed-in user runs: cloud
mode decomposes a record into head + per-version + per-chat-message docs and answers reads by
reassembling them. So the last block switches to `'cloud'` and repeats the round trip —
guarded by an `isCloudMode()` assertion, so the suite can never quietly go vacuous.
