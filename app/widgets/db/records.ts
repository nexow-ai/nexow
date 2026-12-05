// Widget records: versions, meta and every per-field setter, each dispatched to the
// collab session, the cloud driver or IndexedDB (see index.ts).

import { surfaceStorageError } from '~/utils/persistence/safeStorage'
import { broadcastStoreChange, emitStoreChangeLocally } from '~/utils/persistence/crossTab'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { normalizeWidgetAppState, type WidgetAppState } from '~/widgets/apps/record'
import { collectWidgetIcons, type WidgetIconSpec } from '~/widgets/widgetIcon'
import type { WidgetPwaIdentity } from '~/widgets/pwa/identity'
import * as collab from '~/sync/collabDb'
import { MAX_CHAT_MESSAGES as _MAX_CHAT, MAX_DRAFT_CHARS, pruneVersions } from './prune'
import { plainWidgetChat } from './plainChat'
import { hashWidgetFiles } from './codeHash'
import { commitFields, versionFiles, type WidgetFile } from '~/widgets/files'
import type { TokenUsage } from '~/codegen/usage'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import { newLineage, resolveCommitLineage, type WidgetLineage } from '~/widgets/lineage'
import { ancestryAfterPrune, type PublicCommit } from '~/widgets/history'
import { cloneVersionsForCopy } from '~/widgets/commit'
import { commitIdOf, publicCommitIdOf } from '~/widgets/commitId'
import type { WidgetIconPending } from '~/widgets/iconChoice'
import type { WidgetRepoLink } from '~/widgets/repo/types'
import { titledMeta, withKeptTitle } from './meta'
import { MAX_WIDGET_DATA_CALLS, type WidgetDataCall } from '~/widgets/dataSignature'
import type { LibraryEntry, WidgetChatMessage, WidgetMeta, WidgetRecord, WidgetVersion, WidgetVersionProvenance } from './types'
import { ATTACHMENT_STORE, LIBRARY_STORE, LINK_STORE, LOG_STORE, STATE_STORE, STATS_STORE, STORE, THUMBNAIL_STORE, WIDGET_DATA_STORE, _collab, _deleteCollabWidget, db, uid } from './connection'

export async function getWidgetRecord(widgetId: string): Promise<WidgetRecord | undefined> {
  if (_collab(widgetId)) return collab.getWidgetRecord(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.getWidgetRecord(widgetId)
  return (await db()).get(STORE, widgetId)
}

/**
 * Every widget id this account has a record for.
 *
 * Needed because a widget's EXISTENCE on the canvas lives in the layout blob, one-directional:
 * a screen names its widget ids, but a record carries no screen. So if the layout push is lost
 * — a tab closed inside its debounce, a failed upsert, a lost concurrent write — while the
 * widget's own record DID land (and the server's build sweep can even create one), the record
 * becomes permanently unreachable: nothing renders it and no UI can surface it. Enumerating
 * records is what lets the app notice and recover them (see useWidgetLibrary.recoverOrphans).
 */
export async function getAllWidgetIds(): Promise<string[]> {
  if (isCloudMode()) return cloud.getAllWidgetIds()
  const keys = await (await db()).getAllKeys(STORE)
  return keys.map((k) => String(k))
}

/**
 * Every chosen icon, keyed like the thumbnails: a live widget's id or a library entry's
 * id, mapped to its picture (see ~/widgets/widgetIcon). Read when the panels load their
 * previews; an id absent here shows its captured preview as before.
 */
export async function getAllWidgetIcons(): Promise<Record<string, string>> {
  if (isCloudMode()) return cloud.getAllWidgetIcons()
  const database = await db()
  const icons: Record<string, string> = {}
  // A cursor rather than getAll: only the `icon` of each record is wanted, and getAll
  // would hold every widget's whole version history in memory at once to get it.
  for (let cursor = await database.transaction(STORE).store.openCursor(); cursor; cursor = await cursor.continue()) {
    const rec = cursor.value as WidgetRecord
    if (rec.icon) Object.assign(icons, collectWidgetIcons([{ id: rec.widgetId, icon: rec.icon }]))
  }
  const entries = (await database.getAll(LIBRARY_STORE)) as LibraryEntry[]
  return { ...icons, ...collectWidgetIcons(entries) }
}

/**
 * Every widget's undrawn icon choice (WidgetRecord.iconPending) — only for widgets with no
 * uploaded `icon`, which always wins. Raw: callers parse it (parseIconPending) like any other
 * replicated data.
 */
export async function getAllPendingIcons(): Promise<Record<string, unknown>> {
  if (isCloudMode()) return cloud.getAllPendingIcons()
  const database = await db()
  const out: Record<string, unknown> = {}
  for (let cursor = await database.transaction(STORE).store.openCursor(); cursor; cursor = await cursor.continue()) {
    const rec = cursor.value as WidgetRecord
    if (rec.iconPending && !rec.icon) out[rec.widgetId] = rec.iconPending
  }
  return out
}

/** The currently active version of a widget, or null if none generated yet. */
export async function getActiveVersion(widgetId: string): Promise<WidgetVersion | null> {
  if (_collab(widgetId)) return collab.getActiveVersion(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.getActiveVersion(widgetId)
  const rec = await getWidgetRecord(widgetId)
  if (!rec || !rec.activeVersionId) return null
  return rec.versions.find((v) => v.id === rec.activeVersionId) ?? null
}

/** What a caller may assert about a version it is committing. `codeHash` is always
 *  derived here, never taken from the caller. */
export type AddVersionProvenance = Omit<WidgetVersionProvenance, 'codeHash'>

/** What a commit carries. `code` alone is the single-file form every existing caller uses;
 *  `files` supersedes it for a widget with a tree. Shared by all three storage drivers. */
export interface AddVersionInput {
  prompt: string
  code?: string
  files?: WidgetFile[]
  parentId?: string
  usage?: TokenUsage
  provenance?: AddVersionProvenance
}

/** Append a new version and make it active. Returns the created version. */
export async function addVersion(
  widgetId: string,
  input: AddVersionInput
): Promise<WidgetVersion> {
  if (_collab(widgetId)) return collab.addVersion(_collab(widgetId)!, widgetId, input)
  if (isCloudMode()) return cloud.addVersion(widgetId, input)
  const database = await db()
  // `files` is stored only when the widget actually has a tree, so a single-file widget's
  // record is unchanged from before repos — same keys, same bytes, same hash.
  const stored = commitFields(input)
  const version: WidgetVersion = {
    id: uid(),
    prompt: input.prompt,
    ...stored,
    createdAt: Date.now(),
    parentId: input.parentId,
    usage: input.usage,
    // Stamped at commit time and never rewritten. The hash is computed HERE rather than
    // trusted from the caller, so it always describes the code actually stored — and it
    // covers the WHOLE tree, while reproducing the old value exactly for one file.
    provenance: {
      origin: 'ai',
      ...input.provenance,
      codeHash: hashWidgetFiles(versionFiles(stored))
    }
  }
  // Single transaction: read the current record and write the appended one
  // atomically so a concurrent writer can't clobber the result.
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const lineage = resolveCommitLineage(existing, version, uid)
  const versions = existing ? [...existing.versions, version] : [version]
  // SPREAD the existing record rather than re-listing its fields. Enumerating them
  // by hand meant every field not on the list was silently dropped on each build —
  // `chat` was carried forward explicitly, but `meta` was not (and neither would any
  // provenance/attribution field added later). Spreading makes "keep what you don't
  // touch" the default instead of something each new field must opt into.
  const kept = existing ? pruneVersions(versions, version.id) : versions
  const record: WidgetRecord = existing
    ? {
        ...existing,
        widgetId,
        versions: kept,
        activeVersionId: version.id,
        lineage,
        // Pruning drops CODE, never the record of who committed it: the dropped
        // versions land in ancestry, so a contributor can't be erased from a widget
        // just because its holder kept iterating.
        ...(() => {
          const ancestry = ancestryAfterPrune(existing.ancestry, versions, kept)
          return ancestry.length ? { ancestry } : {}
        })()
      }
    : { widgetId, versions: [version], activeVersionId: version.id, lineage }
  try {
    await tx.store.put(record)
    await tx.done
  } catch (err) {
    surfaceStorageError('this widget', err)
    throw err
  }
  return version
}

/** Overwrite an existing version's code in place — no new version is appended. */
export async function updateVersionCode(
  widgetId: string,
  versionId: string,
  code: string
): Promise<void> {
  if (_collab(widgetId)) return collab.updateVersionCode(_collab(widgetId)!, widgetId, versionId, code)
  if (isCloudMode()) return cloud.updateVersionCode(widgetId, versionId, code)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const record = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (!record) return
  const version = record.versions.find((v) => v.id === versionId)
  if (!version) return
  version.code = code
  await tx.store.put(record)
  await tx.done
}

/** Restore a previous version (version-control rollback). */
export async function setActiveVersion(widgetId: string, versionId: string): Promise<void> {
  if (_collab(widgetId)) return collab.setActiveVersion(_collab(widgetId)!, widgetId, versionId)
  if (isCloudMode()) return cloud.setActiveVersion(widgetId, versionId)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const record = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (!record) return
  if (!record.versions.some((v) => v.id === versionId)) return
  record.activeVersionId = versionId
  await tx.store.put(record)
  await tx.done
}

/** Persist the creator chat thread (recorded actions + reasoning + version links)
 *  onto the widget's record, capped to the most recent turns. Upserts a chat-only
 *  record when the widget has no versions yet (clarifying Q&A before the first
 *  build), preserving any existing versions/active pointer. Runs in one transaction
 *  so it can't clobber a concurrent version write. */
/** Attach/replace a widget's discovery metadata. */
export async function setWidgetMeta(widgetId: string, meta: WidgetMeta): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetMeta(_collab(widgetId)!, widgetId, meta)
  if (isCloudMode()) return cloud.setWidgetMeta(widgetId, meta)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const record: WidgetRecord = existing
    ? { ...existing, meta: withKeptTitle(meta, existing.meta) }
    : { widgetId, versions: [], activeVersionId: null, meta }
  await tx.store.put(record)
  await tx.done
}

/** Name the widget on its record (`meta.title`) — see WidgetMeta.title. Empty clears it. */
export async function setWidgetTitle(widgetId: string, title: string): Promise<void> {
  const clean = title.trim().slice(0, 120)
  if (_collab(widgetId)) return collab.setWidgetTitle(_collab(widgetId)!, widgetId, clean)
  if (isCloudMode()) return cloud.setWidgetTitle(widgetId, clean)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing && (existing.meta?.title ?? '') !== clean) {
    await tx.store.put({ ...existing, meta: titledMeta(existing.meta, clean) })
  }
  await tx.done
}

/**
 * Bring an INHERITED commit's code onto this copy (fetched from the registry when someone
 * goes back to an older version): a local version that keeps the commit's identity, numbered
 * and attributed as it was. Not a commit — no lineage is resolved, nothing forks, the running
 * version does not change — and its ancestry entry is retired so the rail shows it once.
 * Returns the stored version (the existing one when this commit is already held).
 */
export async function addCheckedOutVersion(widgetId: string, version: WidgetVersion): Promise<WidgetVersion | null> {
  if (_collab(widgetId)) return null
  if (isCloudMode()) return cloud.addCheckedOutVersion(widgetId, version)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (!existing) {
    await tx.done
    return null
  }
  const commitId = commitIdOf(version)
  const held = existing.versions.find((v) => commitIdOf(v) === commitId)
  if (held) {
    await tx.done
    return held
  }
  const stored: WidgetVersion = { ...version, id: uid() }
  const parent = existing.versions.find((v) => commitIdOf(v) === version.provenance?.parentCommitId)
  if (parent) stored.parentId = parent.id
  else delete stored.parentId
  const versions = [...existing.versions, stored].sort((a, b) => a.createdAt - b.createdAt)
  const ancestry = (existing.ancestry ?? []).filter((c) => publicCommitIdOf(c) !== commitId)
  await tx.store.put({ ...existing, versions, ...(ancestry.length ? { ancestry } : { ancestry: undefined }) })
  await tx.done
  return stored
}

/** Record (or clear) this copy's place in the registry — see WidgetRecord.repo. Not on a
 *  shared screen: those widgets live in the owner's docs, and the registry is per account. */
export async function setWidgetRepo(widgetId: string, link: WidgetRepoLink | null): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetRepo(widgetId, link)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) {
    const next = { ...existing, repo: link ?? undefined }
    if (!link) delete next.repo
    await tx.store.put(next)
  }
  await tx.done
}

/** Park (or clear, with null) an icon choice nothing has drawn yet — see WidgetRecord.iconPending. */
export async function setWidgetIconPending(widgetId: string, pending: WidgetIconPending | null): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetIconPending(widgetId, pending)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) {
    const next = { ...existing, iconPending: pending ?? undefined }
    if (!pending) delete next.iconPending
    await tx.store.put(next)
  }
  await tx.done
}

/** Record the published listing / community post this live widget now corresponds
 *  to, so the header can link there and a later version can offer republish. */
export async function stampWidgetRecordOrigin(widgetId: string, origin: AssetOrigin): Promise<void> {
  if (_collab(widgetId)) return collab.stampWidgetRecordOrigin(_collab(widgetId)!, widgetId, origin)
  if (isCloudMode()) return cloud.stampWidgetRecordOrigin(widgetId, origin)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (!existing) {
    await tx.done
    return
  }
  existing.origin = origin
  await tx.store.put(existing)
  await tx.done
}

/** Replace the venue ids this widget's runtime has requested (see WidgetRecord.venues). */
export async function setWidgetVenues(widgetId: string, venues: string[]): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetVenues(_collab(widgetId)!, widgetId, venues)
  if (isCloudMode()) return cloud.setWidgetVenues(widgetId, venues)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const list = [...new Set(venues)].slice(0, 24)
  const record: WidgetRecord = existing
    ? { ...existing, venues: list.length ? list : undefined }
    : { widgetId, versions: [], activeVersionId: null, ...(list.length ? { venues: list } : {}) }
  await tx.store.put(record)
  await tx.done
}

/** Replace the widget's declared API spec (see WidgetRecord.api). Follows the
 *  dual-backend dispatch every writer here uses: a collab widget's state lives in
 *  the session, a cloud one in user_docs, and only the local case touches IDB. */
export async function setWidgetApiSpec(widgetId: string, spec: WidgetApiSpec | null): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetApiSpec(_collab(widgetId)!, widgetId, spec)
  if (isCloudMode()) return cloud.setWidgetApiSpec(widgetId, spec)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const next = spec && spec.controllers?.length ? spec : undefined
  const record: WidgetRecord = existing
    ? { ...existing, api: next }
    : { widgetId, versions: [], activeVersionId: null, ...(next ? { api: next } : {}) }
  await tx.store.put(record)
  await tx.done
}

/** Replace (or clear, with null) this copy's app state — see WidgetRecord.app. Same
 *  three-backend dispatch as setWidgetApiSpec. */
export async function setWidgetApp(widgetId: string, state: WidgetAppState | null): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetApp(_collab(widgetId)!, widgetId, state)
  if (isCloudMode()) return cloud.setWidgetApp(widgetId, state)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const next = normalizeWidgetAppState(state) ?? undefined
  const record: WidgetRecord = existing
    ? { ...existing, app: next }
    : { widgetId, versions: [], activeVersionId: null, ...(next ? { app: next } : {}) }
  await tx.store.put(record)
  await tx.done
}

/** Replace (or clear, with null) this widget's installed-app identity — see
 *  WidgetRecord.pwa. Not offered on a shared screen: those widgets are not in the owner's
 *  docs, which is the only place an installed app can read from. */
export async function setWidgetPwa(widgetId: string, identity: WidgetPwaIdentity | null): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetPwa(widgetId, identity)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) await tx.store.put({ ...existing, pwa: identity ?? undefined })
  await tx.done
}

/** Grant (or revoke) this widget's auto-trade consent — see WidgetRecord.autoTrade. Never
 *  on a shared screen: a collaborator's widget always asks. */
export async function setWidgetAutoTrade(widgetId: string, on: boolean): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetAutoTrade(widgetId, on)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) {
    const next: WidgetRecord = { ...existing, autoTrade: on ? { at: Date.now() } : undefined }
    if (!on) delete next.autoTrade
    await tx.store.put(next)
  }
  await tx.done
}

/** Replace the owner's per-agent model picks — see WidgetRecord.agentModels. */
export async function setWidgetAgentModels(widgetId: string, models: Record<string, string>): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetAgentModels(widgetId, models)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) await tx.store.put({ ...existing, agentModels: Object.keys(models).length ? models : undefined })
  await tx.done
}

/** Replace (or clear, with null) the icon the owner chose — see WidgetRecord.icon. Same
 *  head field the phone writes, so both devices show the same picture. */
export async function setWidgetIcon(widgetId: string, icon: WidgetIconSpec | null): Promise<void> {
  if (_collab(widgetId)) return
  if (isCloudMode()) return cloud.setWidgetIcon(widgetId, icon)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  if (existing) await tx.store.put({ ...existing, icon: icon ?? undefined })
  await tx.done
}

/** Replace the recorded ctx.data calls (see WidgetRecord.dataCalls). */
export async function setWidgetDataCalls(widgetId: string, calls: WidgetDataCall[]): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetDataCalls(_collab(widgetId)!, widgetId, calls)
  if (isCloudMode()) return cloud.setWidgetDataCalls(widgetId, calls)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const list = calls.slice(0, MAX_WIDGET_DATA_CALLS)
  const record: WidgetRecord = existing
    ? { ...existing, dataCalls: list.length ? list : undefined }
    : { widgetId, versions: [], activeVersionId: null, ...(list.length ? { dataCalls: list } : {}) }
  await tx.store.put(record)
  await tx.done
}

/** Store (or clear) the unsent composer text. Debounced by the caller — see useWidgetDraft. */
export async function setWidgetDraft(widgetId: string, draft: string): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetDraft(_collab(widgetId)!, widgetId, draft)
  if (isCloudMode()) return cloud.setWidgetDraft(widgetId, draft)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const text = draft.slice(0, MAX_DRAFT_CHARS)
  const record: WidgetRecord = existing
    ? { ...existing, draft: text || undefined }
    : { widgetId, versions: [], activeVersionId: null, ...(text ? { draft: text } : {}) }
  await tx.store.put(record)
  await tx.done
}

/**
 * Persist the thread. `replace` matters only in cloud mode, where the thread is
 * per-message docs: false (default) merges — messages absent from `chat` but present
 * in the store survive (they may be turns another device added that this tab's stale
 * copy never saw) — while true prunes them (reset / edit / retry / Stop-retract, the
 * flows whose intent IS to remove messages). The IndexedDB driver rewrites the whole
 * record either way: it has real transactions and no concurrent writers.
 */
export async function setWidgetChat(widgetId: string, chat: WidgetChatMessage[], opts?: { replace?: boolean }): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetChat(_collab(widgetId)!, widgetId, chat, opts)
  if (isCloudMode()) return cloud.setWidgetChat(widgetId, chat, opts)
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  const existing = (await tx.store.get(widgetId)) as WidgetRecord | undefined
  const trimmed = chat.length > _MAX_CHAT ? chat.slice(chat.length - _MAX_CHAT) : chat
  const persisted = plainWidgetChat(trimmed)
  const record: WidgetRecord = existing
    ? { ...existing, chat: persisted }
    : { widgetId, versions: [], activeVersionId: null, chat: persisted }
  try {
    await tx.store.put(record)
    await tx.done
  } catch (err) {
    surfaceStorageError('this widget', err)
    throw err
  }
}

/**
 * The wire list (useLinks) is reactive state LOADED from the links store, and the two
 * calls below change that store as a side effect — a widget's removal cascades its wires
 * away, and an undo puts them back. Nothing told the list. So closing a wired widget left
 * its wire running (LinksHost kept the hidden runtime up) and the surviving partner
 * showing an off-screen-wire badge to "Unknown widget"; and undoing the close restored
 * wires that did not route until a reload. Ping this tab's reload handler and every
 * other tab's — the same signal a wire edit sends.
 */
export function wiresChangedUnderneath(): void {
  emitStoreChangeLocally('links')
  broadcastStoreChange('links')
}

export async function deleteWidgetRecord(widgetId: string): Promise<void> {
  if (_collab(widgetId)) return _deleteCollabWidget(_collab(widgetId)!, widgetId)
  if (isCloudMode()) {
    await cloud.deleteWidgetRecord(widgetId)
    wiresChangedUnderneath()
    return
  }
  const database = await db()
  // One transaction across every store the widget touches, so a removal either
  // fully cascades or not at all. The link cascade uses the v6 endpoint indexes
  // instead of scanning the whole links store. Done inline (rather than importing
  // linkDb) to keep this the single DB-schema owner and avoid a module cycle.
  const tx = database.transaction(
    [STORE, LOG_STORE, STATE_STORE, WIDGET_DATA_STORE, LINK_STORE, THUMBNAIL_STORE, ATTACHMENT_STORE, STATS_STORE],
    'readwrite'
  )
  const record = (await tx.objectStore(STORE).get(widgetId)) as WidgetRecord | undefined
  await tx.objectStore(STORE).delete(widgetId)
  // Drop each version's logs so deleting a widget leaves nothing orphaned.
  if (record) for (const v of record.versions) await tx.objectStore(LOG_STORE).delete(v.id)
  // Drop the widget's persisted runtime state (keyed by widget id).
  await tx.objectStore(STATE_STORE).delete(widgetId)
  // Drop the widget's durable ctx.store items (via the widgetId index).
  const dataStore = tx.objectStore(WIDGET_DATA_STORE)
  for (const id of await dataStore.index('widgetId').getAllKeys(widgetId)) await dataStore.delete(id)
  // Drop the widget's rendered preview (keyed by widget id).
  await tx.objectStore(THUMBNAIL_STORE).delete(widgetId)
  const linkStore = tx.objectStore(LINK_STORE)
  const ids = new Set<IDBValidKey>([
    ...(await linkStore.index('sourceWidgetId').getAllKeys(widgetId)),
    ...(await linkStore.index('targetWidgetId').getAllKeys(widgetId))
  ])
  for (const id of ids) await linkStore.delete(id)
  // Drop the widget's attachments (via the widgetId index) — same cascade as links.
  const attachmentStore = tx.objectStore(ATTACHMENT_STORE)
  for (const id of await attachmentStore.index('widgetId').getAllKeys(widgetId)) {
    await attachmentStore.delete(id)
  }
  // Drop the widget's metrics rollups (via the widgetId index) — telemetry must
  // not outlive the widget it measured.
  const statsStore = tx.objectStore(STATS_STORE)
  for (const id of await statsStore.index('widgetId').getAllKeys(widgetId)) {
    await statsStore.delete(id)
  }
  await tx.done
  if (ids.size) wiresChangedUnderneath()
}

/**
 * Materialise a fresh widget record for `newWidgetId` by cloning a version
 * history (from a library entry or another widget's live record), giving every
 * version a new id — and re-linking parent chains — so the copy's logs, which
 * are keyed by version id, never collide with the source's.
 */
export async function createWidgetRecord(
  newWidgetId: string,
  versions: WidgetVersion[],
  activeVersionId: string | null,
  /** Discovery metadata to carry onto the copy. Without it a deployed library or
   *  marketplace widget arrives with no description/category/tags, and re-publishing
   *  it pays for a fresh AI meta generation that may describe it differently. */
  meta?: WidgetMeta,
  /** The SOURCE's lineage, carried onto the copy (see ~/widgets/lineage): a copy is
   *  the same widget somewhere else, so it keeps the widget's identity even though
   *  its widgetId and version ids are freshly minted. Callers that hold a source
   *  lineage pass copiedLineage(source, install); omitting it starts a new lineage,
   *  which is right only for a widget with no ancestry. */
  lineage?: WidgetLineage,
  /** Commits that predate this copy (see ~/widgets/history) — the part of the past
   *  that travels as metadata because its code does not. */
  ancestry?: PublicCommit[],
  /** Provenance to carry onto the copy (marketplace install / feed import / library
   *  deploy of a stamped entry) — see WidgetRecord.origin. */
  origin?: AssetOrigin,
  /** The source's declared API, carried onto the copy as a DRAFT — see
   *  WidgetRecord.api. Copied for the same reason `meta` is: it describes the code,
   *  and the code IS copied. It is not a live API and cannot become one here; the
   *  copy's holder publishes it under their own name, with their own connections,
   *  or never. */
  api?: WidgetApiSpec,
  /** The picture its owner chose: a copy of a widget still looks like that widget. Its
   *  installed-app identity (`pwa`) deliberately stays behind: a copy is a different app. */
  icon?: WidgetIconSpec
): Promise<void> {
  if (_collab(newWidgetId)) return collab.createWidgetRecord(_collab(newWidgetId)!, newWidgetId, versions, activeVersionId, meta, lineage, ancestry, origin, api)
  if (isCloudMode()) return cloud.createWidgetRecord(newWidgetId, versions, activeVersionId, meta, lineage, ancestry, origin, api, icon)
  // Cap the cloned history so a copy/deploy doesn't carry an unbounded chain — the
  // versions that fall out are demoted to ancestry rather than dropped, so a copy
  // cannot launder away the people who built what it copied.
  const sourceVersions = versions
  versions = pruneVersions(versions, activeVersionId)
  ancestry = ancestryAfterPrune(ancestry, sourceVersions, versions)
  // Ids are re-minted; the tree is rebuilt from commit ids where the old ids cannot say
  // (see ~/widgets/commit — published versions travel without `parentId`).
  const { versions: cloned, idMap } = cloneVersionsForCopy(versions, uid)
  // Built field-by-field ON PURPOSE (unlike addVersion, which spreads): a copy must
  // NOT inherit the source's conversation — the thread belongs to the widget it was
  // typed into. `meta` is carried because it describes the code, which IS copied.
  const record: WidgetRecord = {
    widgetId: newWidgetId,
    versions: cloned,
    activeVersionId: activeVersionId ? (idMap.get(activeVersionId) ?? null) : null,
    ...(meta ? { meta } : {}),
    // A copy with no source lineage is a widget with no ancestry to preserve, so it
    // starts one of its own — dating it from the oldest version it carries, which is
    // as close to "inception" as the record can honestly claim.
    lineage: lineage ?? newLineage(uid(), cloned[0]?.createdAt ?? Date.now(), {
      authorId: cloned[0]?.provenance?.authorId,
      authorUsername: cloned[0]?.provenance?.authorUsername
    }),
    ...(ancestry?.length ? { ancestry } : {}),
    ...(origin ? { origin } : {}),
    ...(api ? { api } : {}),
    ...(icon ? { icon } : {})
  }
  await (await db()).put(STORE, record)
}
