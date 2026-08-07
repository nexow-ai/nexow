# Widget traceability

Every widget carries a record of who made it, where it came from, and where it split
off — through publishing, installing, forking and reinstalling, on anyone's device.

## Why `widgetId` could not do this

`widgetId` is an **instance** id. It is re-minted on every copy (`createWidgetRecord`,
`buildScreen`), because two copies on one canvas must not share a record. Version ids
are re-minted for the same reason. So before this, the same widget installed twice had
no id in common with itself, and nothing linked a published widget back to the
conversation that created it.

Identity is therefore split in two:

| | means | lifetime |
|---|---|---|
| `WidgetRecord.widgetId` | *where this copy lives* | re-minted on every copy |
| `WidgetRecord.lineage.id` | *what this widget is* | minted once at inception, preserved forever |
| `provenance.codeHash` | *which code a commit produced* | stable across copies — the only commit identity that survives re-minting |

## The pieces

- **`app/widgets/lineage.ts`** — `WidgetLineage`: the widget's id, when it began, who
  started it, the fork edge it came off (`forkedFrom`), and how this copy arrived
  (`installedFrom`). Pure; the db layer persists what it returns.
- **`app/widgets/history.ts`** — `PublicCommit`: one commit reduced to what may be
  published (who, when, kind, content hash, fork marker). No prompt, no spend, no body.
- **`WidgetRecord.ancestry`** — commits that happened *before this copy existed*. They
  have no local code and never will; they exist so an installed widget can show its
  whole past instead of appearing to have been born on the installer's canvas.

## What travels, and what does not

Publishing carries identity, not words:

| travels | stays home |
|---|---|
| `lineage` (minus `installedFrom`) | prompts |
| `history` — commit metadata, capped at 200 | token spend (`usage`) |
| the active version's `provenance` | `provenance.mode` (own key vs credits) |
| the active version's code | every other version's code |
| | the chat thread |

Both sanitizers enforce this server-side — `sanitize_widget_artifact` (community posts)
and `sanitize_asset_widget` (marketplace screens/workspaces), via shared helpers in
`supabase/migrations/0097_widget_traceability.sql`. They are strict whitelists: a field
not named there never reaches a reader, whatever the client sends.

## Forking

A copy stays the same widget until someone who is not its author commits to it. That
commit forks it:

- the record takes a **new** `lineage.id`, with `forkedFrom` recording the parent
  lineage, the commit it split at, and who did it;
- the version itself is stamped `provenance.fork`, so the fork point is legible from
  the version list alone — which is what travels when the fork is republished;
- `createdAt` and the origin author are **inherited**, so a fork still points at the
  widget's inception.

The decision lives in one place, `resolveCommitLineage()`, used by both the IndexedDB
writer and its cloud twin. It is asked against the *lineage owner*, not the version
stamps, so it fires exactly once: after the fork, the forker owns the lineage and their
next commit is ordinary work.

Editing your own widget is never a fork. Neither is unattributed work (signed out, or
privacy mode) — there is nobody to attribute it to and nowhere to publish it.

## Pruning demotes, it does not delete

`pruneVersions` caps stored versions because each holds a full copy of the code. That
was silently also a history decision: a dropped version took its author with it. Now
dropped versions are demoted to `ancestry` (`ancestryAfterPrune`) — the code is gone,
the commit and its author are not. Genesis is still never pruned.

## The chat comes back

A published widget never carries a chat. But an owner reinstalling their own widget
gets their thread back: `ownChatForLineage()` looks in the local library — which is
per-account and therefore always the holder's own work — for an archive with the same
`lineage.id`. Redeploying any library entry restores its thread for the same reason.

## Where it surfaces

`WidgetsVersionRail` draws ancestry and local versions as **one** timeline, numbered
from inception (so `v3` names the same commit on every copy), with:

- inherited commits drawn hollow and inert — real, attributable, not runnable here;
- the fork commit marked with a branch icon;
- a hover card per commit: number, short id (from the content hash), time, author,
  spend, prompt;
- a head card naming the widget's traceable id, who started it, how this copy arrived,
  and every contributor as a `CommunityAuthorChip` — avatar, profile link, and the one
  action the server would allow (message a contact, ask to connect otherwise).

## Adding a new copy path

Any code that materialises a widget from another one must pass the source's identity
through, or it will silently launder the widget into an anonymous new one:

```ts
await createWidgetRecord(
  newWidgetId,
  versions,
  activeVersionId,
  meta,
  copiedLineage(sourceLineage, { source: 'marketplace', at: Date.now() }),
  ancestryForInstall(publishedHistory, versions)
)
```

Omitting `lineage` starts a fresh one — correct only for a widget with no ancestry.
