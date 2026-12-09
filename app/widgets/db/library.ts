// The widget library (saved, reusable widgets) and the thumbnails shown for them.

import { safeIdbWrite } from '~/utils/persistence/safeStorage'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'
import * as collab from '~/sync/collabDb'
import { pruneVersions } from './prune'
import { plainWidgetChat } from './plainChat'
import { applyLibraryHistoryPatch, applyLibraryOrganisation, applyLibraryRefresh, reboundLibraryEntry, type LibraryHistoryPatch } from './libraryMerge'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import { withAuthorCategory } from './meta'
import type { WidgetDataArchiveBinding } from '~/widgets/dataCollab/archiveBinding'
import type { LibraryEntry, LibraryEntryOrganisation, WidgetChatMessage, WidgetMeta, WidgetRuntimeData, WidgetThumbnail, WidgetVersion } from './types'
import { LIBRARY_STORE, THUMBNAIL_STORE, _collab, db, uid } from './connection'

// ---------------------------------------------------------------------------
// Widget library — saved, reusable widgets
// ---------------------------------------------------------------------------

/** Archive a snapshot of a widget's version history into the library. Pass `chat`
 *  to preserve the build conversation — required when archiving a widget that has
 *  no versions yet, whose thread would otherwise die with its record. */
export async function saveToLibrary(input: {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  meta?: WidgetMeta
  /** Set when the entry is a marketplace install — see LibraryEntry.origin. */
  origin?: AssetOrigin
  /** The build conversation — see LibraryEntry.chat. */
  chat?: WidgetChatMessage[]
  /** The widget's identity and the commits that predate this copy. Archiving must
   *  preserve both, or deploying from the library would silently launder a widget
   *  into an anonymous new one. */
  lineage?: WidgetLineage
  ancestry?: PublicCommit[]
  /** The declared API spec to archive alongside the code — see LibraryEntry.api. */
  api?: WidgetApiSpec
  /** The widget's chosen icon — see LibraryEntry.icon. */
  icon?: WidgetIconSpec
  sourceWidgetId?: string
  runtimeData?: WidgetRuntimeData
  dataSession?: WidgetDataArchiveBinding
  resumeSource?: true
  /** A version the owner saved on purpose — see LibraryEntry.pinned. */
  pinned?: true
}): Promise<LibraryEntry> {
  if (isCloudMode()) return cloud.saveToLibrary(input)
  const now = Date.now()
  const entry: LibraryEntry = {
    id: uid(),
    title: input.title,
    // Cap the archived history so saving a heavily-iterated widget to the library
    // doesn't clone an unbounded version chain.
    versions: pruneVersions(input.versions, input.activeVersionId),
    activeVersionId: input.activeVersionId,
    createdAt: now,
    updatedAt: now,
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.chat?.length ? { chat: plainWidgetChat(input.chat) } : {}),
    ...(input.lineage ? { lineage: input.lineage } : {}),
    ...(input.ancestry?.length ? { ancestry: input.ancestry } : {}),
    ...(input.api ? { api: input.api } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.sourceWidgetId ? { sourceWidgetId: input.sourceWidgetId } : {}),
    ...(input.resumeSource ? { resumeSource: true as const } : {}),
    ...(input.pinned ? { pinned: true as const } : {}),
    ...(input.dataSession ? { dataSession: JSON.parse(JSON.stringify(input.dataSession)) as WidgetDataArchiveBinding }
      : input.runtimeData ? { runtimeData: JSON.parse(JSON.stringify(input.runtimeData)) as WidgetRuntimeData } : {})
  }
  await (await db()).put(LIBRARY_STORE, entry)
  return entry
}

/** Record the published version a library entry now corresponds to, so a later
 *  publish of it descends from that version instead of starting a new lineage. */
export async function stampLibraryEntryOrigin(id: string, origin: AssetOrigin): Promise<void> {
  if (isCloudMode()) return cloud.stampLibraryEntryOrigin(id, origin)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  if (!entry) return
  entry.origin = origin
  entry.updatedAt = Date.now()
  await tx.store.put(entry)
  await tx.done
}

/** Record the category the author picked when publishing a saved widget (see
 *  WidgetMeta.categoryByAuthor). A missing entry is a no-op. */
export async function setLibraryEntryCategory(id: string, category: string): Promise<void> {
  if (isCloudMode()) return cloud.setLibraryEntryCategory(id, category)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  if (!entry) return
  entry.meta = withAuthorCategory(entry.meta, category)
  entry.updatedAt = Date.now()
  await tx.store.put(entry)
  await tx.done
}

/**
 * Fold a widget's history into an entry that already exists, instead of discarding it.
 *
 * The archive path dedupes by active code, because saving the same unchanged widget twice
 * should not pile up entries. But "the code matches" was being read as "there is nothing
 * here worth keeping", and the *conversation* was thrown away with the duplicate — after
 * which the widget's record (the only other copy) was deleted. Since an entry is written
 * after every build with no chat attached, the very next close of that widget always hit
 * the dedupe and always destroyed the thread.
 *
 * So a dedupe now MERGES. Additive by construction: the thread is unioned (see
 * mergeChatThreads), and identity/provenance fields are only filled in where the entry has
 * none — nothing already recorded on it is overwritten. `versions` is adopted only when the
 * incoming history is strictly longer, so an entry can gain the commits a copy carries
 * without a shorter copy truncating it.
 */
export async function mergeLibraryEntryHistory(id: string, patch: LibraryHistoryPatch): Promise<void> {
  if (isCloudMode()) return cloud.mergeLibraryEntryHistory(id, patch)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  if (!entry) return
  const merged = applyLibraryHistoryPatch(entry, patch)
  if (!merged) {
    await tx.done
    return
  }
  await tx.store.put(merged)
  await tx.done
}

/** Refresh a widget's LIVING card in place after a build — see applyLibraryRefresh. */
export async function refreshLibraryEntry(
  id: string,
  patch: LibraryHistoryPatch & { title?: string; versions: WidgetVersion[]; activeVersionId: string | null }
): Promise<void> {
  if (isCloudMode()) return cloud.refreshLibraryEntry(id, patch)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  if (!entry) return
  await tx.store.put(applyLibraryRefresh(entry, patch))
  await tx.done
}

/** Star, file in folders or pin an entry — see applyLibraryOrganisation. */
export async function organizeLibraryEntry(id: string, patch: LibraryEntryOrganisation): Promise<void> {
  if (isCloudMode()) return cloud.organizeLibraryEntry(id, patch)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  const next = entry ? applyLibraryOrganisation(entry, patch) : null
  if (next) await tx.store.put(next)
  await tx.done
}

/**
 * Make `sourceWidgetId` the canvas instance this entry follows. Putting a card back
 * on a screen creates a new widget instance; without re-binding, that instance had
 * no card of its own and its next snapshot added a SECOND card for what the owner
 * sees as the same widget. The old instance's resume bindings go with it.
 */
export async function bindLibraryEntrySource(id: string, sourceWidgetId: string): Promise<void> {
  if (isCloudMode()) return cloud.bindLibraryEntrySource(id, sourceWidgetId)
  const database = await db()
  const tx = database.transaction(LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as LibraryEntry | undefined
  if (entry) await tx.store.put(reboundLibraryEntry(entry, sourceWidgetId))
  await tx.done
}

/** Every saved widget, most recently updated first. */
export async function getLibrary(): Promise<LibraryEntry[]> {
  if (isCloudMode()) return cloud.getLibrary()
  const entries: LibraryEntry[] = await (await db()).getAll(LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function renameLibraryEntry(id: string, title: string): Promise<void> {
  if (isCloudMode()) return cloud.renameLibraryEntry(id, title)
  const database = await db()
  const entry: LibraryEntry | undefined = await database.get(LIBRARY_STORE, id)
  if (!entry) return
  entry.title = title
  entry.updatedAt = Date.now()
  await database.put(LIBRARY_STORE, entry)
}

export async function deleteLibraryEntry(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteLibraryEntry(id)
  const database = await db()
  const tx = database.transaction([LIBRARY_STORE, THUMBNAIL_STORE], 'readwrite')
  await tx.objectStore(LIBRARY_STORE).delete(id)
  // Drop the entry's rendered preview alongside it.
  await tx.objectStore(THUMBNAIL_STORE).delete(id)
  await tx.done
}

// ---------------------------------------------------------------------------
// Widget thumbnails — rendered previews captured after each codegen, shown in
// the library + on-canvas panel rows. Keyed by widget id or library-entry id.
// ---------------------------------------------------------------------------

/** The rendered preview for an id, or undefined if none captured yet. */
export async function getThumbnail(id: string): Promise<WidgetThumbnail | undefined> {
  if (_collab(id)) return collab.getThumbnail(_collab(id)!, id)
  if (isCloudMode()) return cloud.getThumbnail(id)
  return (await db()).get(THUMBNAIL_STORE, id)
}

/** Every stored preview (for hydrating the reactive map on panel open). */
export async function getAllThumbnails(): Promise<WidgetThumbnail[]> {
  if (isCloudMode()) return cloud.getAllThumbnails()
  return (await db()).getAll(THUMBNAIL_STORE)
}

/** Store (or replace) an id's rendered preview. */
export async function saveThumbnail(id: string, dataUrl: string): Promise<void> {
  if (_collab(id)) return collab.saveThumbnail(_collab(id)!, id, dataUrl)
  if (isCloudMode()) return cloud.saveThumbnail(id, dataUrl)
  await safeIdbWrite(
    (await db()).put(THUMBNAIL_STORE, { id, dataUrl, updatedAt: Date.now() } satisfies WidgetThumbnail),
    'widget preview'
  )
}

/** Copy one id's preview onto another (deploy / archive), if the source exists. */
export async function copyThumbnail(fromId: string, toId: string): Promise<void> {
  if (_collab(toId)) return collab.copyThumbnail(_collab(toId)!, fromId, toId)
  if (isCloudMode()) return cloud.copyThumbnail(fromId, toId)
  const src = await getThumbnail(fromId)
  if (src) await saveThumbnail(toId, src.dataUrl)
}

export async function deleteThumbnail(id: string): Promise<void> {
  if (_collab(id)) return collab.deleteThumbnail(_collab(id)!, id)
  if (isCloudMode()) return cloud.deleteThumbnail(id)
  await (await db()).delete(THUMBNAIL_STORE, id)
}
