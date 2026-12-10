// The widget library: the store of saved, reusable widgets (persisted in
// IndexedDB) plus the side-panel open flag. Split out of useDashboards so the
// dashboard store stays focused on screens/widgets/layout. Placement of a
// library widget onto the canvas lives in useDashboards (deployFromLibrary),
// since that mutates a dashboard; everything here is pure library state + CRUD.

import {
  copyThumbnail,
  deleteWidgetRecord,
  getAllWidgetIds,
  getWidgetRecord,
  getWidgetState,
  listWidgetData,
  saveToLibrary,
  getLibrary,
  mergeLibraryEntryHistory,
  organizeLibraryEntry,
  refreshLibraryEntry,
  renameLibraryEntry,
  deleteLibraryEntry,
  type LibraryEntry,
  type LibraryEntryOrganisation,
  type WidgetChatMessage,
  type WidgetMeta,
  type WidgetVersion,
  type WidgetRuntimeData
} from '~/widgets/db'
import { readPcWidget } from '~/utils/dashboard/pcWidget'
import { notify } from '~/utils/notify'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'
import { canonicalTree, versionFiles } from '~/widgets/files'
import { titleFromPrompt } from '~/codegen/titleContract'
import { broadcastStoreChange, onStoreChange } from '~/utils/persistence/crossTab'
import { drainWidgetData } from '~/widgets/dataCollab/persistence'
import { beginWidgetDataOperation, type WidgetDataOperation } from '~/widgets/db/operationScope'
import { readWidgetRuntimeSnapshot } from '~/widgets/mobilePersistence/snapshot'
import { captureWidgetDataArchiveBinding, type WidgetDataArchiveBinding } from '~/widgets/dataCollab/archiveBinding'
import { commitOutboxJournal } from '~/sync/outbox'
import { isCloudMode } from '~/sync/mode'
import { uid } from '~/sync/session'
import { redundantLibraryCopies } from '~/widgets/libraryOrganisation'
import { commitIdOf } from '~/widgets/commitId'

// Registers the cross-tab library subscriber only once, however many components
// use the composable (mirrors useLinks).
let _libraryCrossTabBound = false
let inflight: Promise<void> | null = null

/** Tabs of the widgets side panel (LibraryPanel). There is deliberately no 'links'
 *  tab: a Link belongs to the two widgets it wires, so it is managed from the widget
 *  editor's own Links tab (LinksTab.vue) — an account-wide list here could only ever
 *  show a flat roll-call of rows detached from the widgets they act on. The
 *  Marketplace was a top-level panel until 2026-12-06; it is a tab here now, in the
 *  slot the Apps tab had (see useMarketplacePanel). */
export type LibraryPanelTab = 'on-canvas' | 'library' | 'marketplace' | 'groups' | 'screens' | 'workspaces'

const LIBRARY_TABS: readonly LibraryPanelTab[] = [
  'on-canvas', 'library', 'marketplace', 'groups', 'screens', 'workspaces'
]

export function isLibraryTab(value: string): value is LibraryPanelTab {
  return (LIBRARY_TABS as readonly string[]).includes(value)
}

/** How long a closed widget's own record outlives it (see recoverOrphans). */
export const CLOSED_SOURCE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export function useWidgetLibrary() {
  // Taken here because archiving runs after awaits, where the Nuxt context is gone. Going
  // through $i18n keeps this composable from needing an i18n context (see recoverOrphans).
  const nuxtApp = tryUseNuxtApp()
  function notifyAppKeptRunning(): void {
    const i18n = nuxtApp?.$i18n as { t?: (key: string) => string } | undefined
    notify({ level: 'info', title: i18n?.t?.('widget.install.keptRunning') ?? 'Removed from this screen. The installed app keeps working.' })
  }

  /** Reactive mirror of the persisted widget library (loaded on demand). */
  const library = useState<LibraryEntry[]>('nexow-widget-library', () => [])
  // Whether the side panel is expanded. Shared state so the header button and
  // the in-flow panel (which shrinks the whole app) stay in sync.
  const libraryOpen = usePersistedBooleanState('nexow-library-open')
  // Outside surfaces (e.g. the Community filter bar) can open the panel on a
  // specific tab; LibraryPanel watches this (nonce so repeat requests re-fire).
  const libraryTabRequest = useState<{ tab: LibraryPanelTab, nonce: number } | null>(
    'nexow-library-tab-request',
    () => null
  )
  // The visible tab, shared rather than local to LibraryPanel so `/?library=screens`
  // can drive it AND read it back for the URL mirror.
  const libraryTab = useState<LibraryPanelTab>('nexow-library-tab', () => 'on-canvas')

  function openLibraryTab(tab: LibraryPanelTab) {
    libraryOpen.value = true
    libraryTab.value = tab
    libraryTabRequest.value = { tab, nonce: Date.now() }
  }

  /** What the list renders from: a change in any of these is a change on screen. */
  const signature = (entries: LibraryEntry[]) =>
    entries.map((e) => [
      e.id, e.updatedAt, e.activeVersionId ?? '', e.title,
      // Organisation does not bump updatedAt (it is not an edit), so it is read here or
      // a star set on another tab would never reach this one.
      e.favorite ? 1 : 0, e.pinned ? 1 : 0, (e.folderIds ?? []).join(',')
    ].join('\u0000')).join('\u0001')

  // getLibrary() deep-clones every entry (inline versions + chat: tens of MB on a long-lived
  // account) and several components call loadLibrary() on the same boot tick. Share one load.
  async function loadLibrary() {
    if (!import.meta.client) return
    if (inflight) return inflight
    inflight = (async () => {
      const operation = beginWidgetDataOperation()
      try {
        const next = await getLibrary()
        operation.assert()
        // Reloaded on every panel open and cross-tab change; most of those bring back the
        // list that is already on screen, and a fresh array would re-render every row for it.
        if (signature(next) === signature(library.value)) return
        library.value = next
      } finally { operation.dispose() }
    })().finally(() => { inflight = null })
    return inflight
  }

  // Another tab mutated the library → reload ours from IndexedDB. Bound once; the
  // plain loadLibrary() (no re-broadcast) keeps it loop-free.
  if (import.meta.client && !_libraryCrossTabBound) {
    _libraryCrossTabBound = true
    onStoreChange('library', () => {
      void loadLibrary()
    })
  }

  /** Identity of a version list's active version, used to dedupe library snapshots:
   *  the WHOLE tree (canonicalTree), which is the bare source for a one-file widget —
   *  so legacy keys are unchanged, and two trees differing only in lib/x.js no longer
   *  merge onto one entry. */
  function activeCodeOf(versions: WidgetVersion[], activeVersionId: string | null): string | undefined {
    const v = versions.find((x) => x.id === activeVersionId) ?? versions[versions.length - 1]
    return v ? canonicalTree(versionFiles(v)) : undefined
  }

  /**
   * Save a snapshot of a widget's version history into the library, refreshing
   * the reactive list. Skips when an identical snapshot (same active code)
   * already exists, so re-saving or closing an unchanged widget never piles up
   * duplicates. Returns the resulting entry (new or the matched duplicate) so the
   * caller can attach its freshly-rendered preview to it, or null when there's
   * nothing to save.
   */
  async function snapshotToLibrary(
    title: string,
    versions: WidgetVersion[],
    activeVersionId: string | null,
    meta?: WidgetMeta,
    chat?: WidgetChatMessage[],
    /** The widget's identity and inherited commits. Archiving must carry them or a
     *  close → redeploy round trip would strip a widget of its whole ancestry — and
     *  of the id that makes its chat findable again after a reinstall. */
    lineage?: WidgetLineage,
    ancestry?: PublicCommit[],
    /** Provenance carried from the live record (marketplace install / feed import),
     *  so republishing the archived entry continues the lineage. */
    origin?: AssetOrigin,
    /** The widget's declared API (see LibraryEntry.api). Archiving must carry it for
     *  the same reason it carries `lineage`: closing a widget and putting it back is
     *  a round trip, and a round trip that silently emptied the Public API would destroy
     *  a spec its author had spent a conversation writing. */
    api?: WidgetApiSpec,
    /** The widget's chosen icon (see LibraryEntry.icon): a library round trip must not
     *  hand a widget back with the default face its owner replaced. */
    icon?: WidgetIconSpec,
    sourceWidgetId?: string,
    runtimeData?: WidgetRuntimeData,
    dataSession?: WidgetDataArchiveBinding,
    resumeSource?: true
  ): Promise<LibraryEntry | null> {
    if (!import.meta.client) return null
    const operation = beginWidgetDataOperation()
    const ownerId = uid()
    try {
      // A conversation with no build yet is still worth archiving (a DRAFT) — it is
      // the only copy of the thread once the widget's record is deleted.
      if (!versions.length && !chat?.length) return null
      const code = activeCodeOf(versions, activeVersionId)
      const current = await getLibrary()
      operation.assert()
      // THE LIVING CARD. A widget instance owns one card, refreshed in place by every
      // build, so iterating on a widget no longer leaves a trail of near-identical cards
      // (each holding its own copy of the whole history). The newest unpinned entry of
      // this instance is that card: a pinned one is a version its owner froze on purpose.
      // A version-less snapshot never refreshes a card that has versions — it would wipe
      // a built history with an empty one.
      const living = sourceWidgetId
        ? current.find((e) => e.sourceWidgetId === sourceWidgetId && !e.pinned && (versions.length > 0 || !e.versions.length)) ?? null
        : null
      if (living && code !== undefined && activeCodeOf(living.versions, living.activeVersionId) !== code) {
        await refreshLibraryEntry(living.id, { title, versions, activeVersionId, meta, chat, lineage, ancestry, origin, api, icon, sourceWidgetId, runtimeData, dataSession, resumeSource })
        operation.assert()
        if (isCloudMode()) commitOutboxJournal(ownerId)
        const refreshed = await getLibrary()
        operation.assert()
        library.value = refreshed
        broadcastStoreChange('library')
        return refreshed.find((e) => e.id === living.id) ?? living
      }
      // Dedupe identical snapshots by active code — but ONLY for entries that have
      // code. A draft's activeCodeOf() is undefined, so matching on it would make
      // every draft collapse onto the first one (undefined === undefined) and each
      // subsequent archived conversation would be silently dropped.
      let entry = code === undefined
        ? null
        : (living && living.versions.length ? living : null) ?? current.find((e) => e.versions.length
          && !e.pinned
          && e.sourceWidgetId === sourceWidgetId
          && (!e.runtimeData || !!sourceWidgetId)
          && activeCodeOf(e.versions, e.activeVersionId) === code) ?? null
      if (!entry) {
        entry = await saveToLibrary({ title, versions, activeVersionId, meta, chat, lineage, ancestry, origin, api, icon, sourceWidgetId, runtimeData, dataSession, resumeSource })
      } else {
        // A DEDUPE MUST MERGE, NEVER DISCARD. The matched entry has the same active code —
        // that is all it has in common. It is routinely the entry written after the last
        // build, which carries no conversation at all, while `chat` here is the widget's
        // entire thread and its record is about to be deleted by the caller (archiveWidget).
        // Returning the match unchanged therefore destroyed the conversation on the ordinary
        // act of closing a widget. Folding is additive: nothing already on the entry is
        // overwritten (see applyLibraryHistoryPatch).
        await mergeLibraryEntryHistory(entry.id, { chat, versions, activeVersionId, meta, origin, lineage, ancestry, api, icon, sourceWidgetId, runtimeData, dataSession, resumeSource })
      }
      operation.assert()
      if (isCloudMode()) commitOutboxJournal(ownerId)
      operation.assert()
      const nextLibrary = await getLibrary()
      operation.assert()
      library.value = nextLibrary
      broadcastStoreChange('library')
      const entryId = entry.id
      return library.value.find((e) => e.id === entryId) ?? entry
    } finally { operation.dispose() }
  }

  async function captureRuntimeData(widgetId: string, operation: WidgetDataOperation): Promise<{ runtimeData?: WidgetRuntimeData; dataSession?: WidgetDataArchiveBinding }> {
    await drainWidgetData(widgetId)
    operation.assert()
    const dataSession = await captureWidgetDataArchiveBinding(widgetId)
    operation.assert()
    // Shared sessions keep their canonical dataset and original source. An old
    // pre-share private journal must never become a replacement archive.
    if (dataSession) return { dataSession }
    const canonical = await readWidgetRuntimeSnapshot(widgetId)
    operation.assert()
    if (canonical) return { runtimeData: canonical }
    const [state, items] = await Promise.all([getWidgetState(widgetId), listWidgetData(widgetId)])
    operation.assert()
    // A private archive is an independent snapshot, including explicit empty
    // values/deleted items. Never retain a reference to a live runtime's data.
    const runtimeData = JSON.parse(JSON.stringify({
      state,
      items: items.map(({ key, value, updatedAt }) => ({ key, value, updatedAt }))
    })) as WidgetRuntimeData
    return { runtimeData }
  }

  /**
   * Snapshot a live widget (by id) into the library — called after each edit.
   *
   * The CONVERSATION travels with it. It used to be omitted here, which had two costs:
   * the entry this writes after every build became the one the later archive-on-close
   * deduped onto, so the thread was silently dropped at exactly the moment its record was
   * deleted; and `shareCanvasWidget` publishes from this entry, so "publish the build
   * conversation" was offered against an entry that never had one (chatCount always 0).
   */
  async function saveWidgetToLibrary(widgetId: string, title: string): Promise<LibraryEntry | null> {
    const operation = beginWidgetDataOperation()
    try {
      const { runtimeData, dataSession } = await captureRuntimeData(widgetId, operation)
      const rec = await getWidgetRecord(widgetId)
      operation.assert()
      if (!rec) return null
      const entry = await snapshotToLibrary(title, rec.versions, rec.activeVersionId, rec.meta, rec.chat, rec.lineage, rec.ancestry, rec.origin, rec.api, rec.icon, widgetId, runtimeData, dataSession)
      operation.assert()
      return entry
    } finally { operation.dispose() }
  }

  /**
   * Archive a closed widget into the library (instead of losing it), then drop
   * its now-orphaned instance record. The widget's rendered preview travels to the
   * archived entry before the instance (and its preview) is deleted.
   *
   * "Empty" means NO versions AND no conversation. It used to mean `!versions.length`
   * alone, which predated `chat` on WidgetRecord: a widget closed mid-conversation
   * (before its first build) fell straight through to deleteWidgetRecord, and in
   * cloud mode that tombstone replicated to every device — destroying the thread
   * account-wide with only an in-memory, session-scoped recycle bin behind it.
   */
  async function archiveWidget(widget: { id: string; title: string }) {
    const operation = beginWidgetDataOperation()
    try {
      const { runtimeData, dataSession } = await captureRuntimeData(widget.id, operation)
      const rec = await getWidgetRecord(widget.id)
      operation.assert()
      if (rec && (rec.versions.length || rec.chat?.length)) {
        const entry = await snapshotToLibrary(
          widget.title,
          rec.versions,
          rec.activeVersionId,
          rec.meta,
          rec.chat,
          rec.lineage,
          rec.ancestry,
          rec.origin,
          rec.api,
          rec.icon,
          widget.id,
          runtimeData,
          dataSession,
          true
        )
        operation.assert()
        if (entry) await copyThumbnail(widget.id, entry.id)
        operation.assert()
      }
      // Closing removes a placement. Keep the original useful record so another
      // device's offline journal can still sync and reopening uses current data.
      if (rec?.pwa) {
        notifyAppKeptRunning()
        return
      }
      if (rec && (rec.versions.length || rec.chat?.length || dataSession || Object.keys(runtimeData?.state ?? {}).length || runtimeData?.items.length)) return
      if (!rec) return
      await deleteWidgetRecord(widget.id)
      operation.assert()
    } finally { operation.dispose() }
  }

  /**
   * Rescue widget records that no screen references any more, by archiving them into the
   * library where the user can find and redeploy them.
   *
   * WHY ORPHANS HAPPEN. A widget's existence on the canvas lives ONLY in the layout blob, and
   * the link is one-directional: a screen names its widget ids, but a record carries no screen.
   * The two also have different durability windows — the layout row and the widget doc flush
   * separately. So the record can land while the layout push does not (tab closed inside its
   * debounce, a failed upsert, a lost concurrent write), and the server's build sweep can even
   * CREATE a record for a widget whose box never made it. The result was a permanently
   * unreachable widget: its code and its whole conversation intact in storage, rendered by
   * nothing, and surfaced by no UI at all — indistinguishable, to the user, from the work
   * having been destroyed.
   *
   * Recovery is deliberately non-destructive and idempotent: archiving reuses the normal
   * snapshot path (so an already-archived orphan dedupes on its active code), and the record is
   * then removed only because the library copy now holds it. Returns how many were rescued.
   */
  async function recoverOrphans(placedWidgetIds: Iterable<string>): Promise<number> {
    if (!import.meta.client) return 0
    const operation = beginWidgetDataOperation()
    try {
      const placed = new Set(placedWidgetIds)
      let rescued = 0
      let ids: string[] = []
      try {
        ids = await getAllWidgetIds()
        operation.assert()
      } catch {
        operation.assert()
        return 0
      }
      for (const id of ids) {
        if (placed.has(id)) continue
        const rec = await getWidgetRecord(id)
        operation.assert()
        // Nothing worth rescuing (and nothing to lose): let the normal delete path clean it.
        if (!rec || (!rec.versions.length && !rec.chat?.length)) continue
        // Retained closed sources and installed apps intentionally have no box.
        if (rec.pwa) continue
        const existing = await getLibrary()
        operation.assert()
        const archived = existing.find(entry => entry.resumeSource && entry.sourceWidgetId === id)
        if (archived) {
          // A closed source is kept so reopening it from the Library resumes the widget
          // itself, with its live data. Kept FOREVER, those records were the account's
          // ghost widgets: on no screen, reachable from nowhere but that entry, yet every
          // one of them (head, versions, chat, data, thumbnail) hydrated on every boot —
          // one account had 134. After CLOSED_SOURCE_RETENTION_MS untouched the entry
          // alone carries it: deployFromLibrary restores the archived copy (with the data
          // captured at close) when the source is gone, and says so.
          if (Date.now() - (archived.updatedAt ?? 0) > CLOSED_SOURCE_RETENTION_MS && !archived.dataSession) {
            await deleteWidgetRecord(id)
            operation.assert()
          }
          continue
        }
        // Name it from what the widget itself knows, NOT from an i18n string: this composable
        // is instantiated inside useDashboards, so taking an i18n dependency here would force
        // an i18n context on every consumer of the dashboard store. The first user message is
        // also simply a better label than "Recovered widget" — it is how the user thinks of it.
        //
        // A name the head already carries comes first: a widget built in the mobile app
        // lives on no screen until it is placed, and its name — the user's rename or the
        // auto-title — is filed in `meta.title` (WidgetMeta does not declare it, so it is
        // read loosely). A prompt is shortened to a title rather than cut mid-word.
        const firstAsk = rec.chat?.find((m) => m.role === 'user')?.content?.trim()
        const named = (rec.meta as { title?: unknown } | undefined)?.title
        const fromPrompt = (p: string | undefined) => (p ? titleFromPrompt(p) || p.slice(0, 60) : '')
        const title = (typeof named === 'string' && named.trim())
          || rec.meta?.description?.slice(0, 60)
          || fromPrompt(firstAsk)
          || fromPrompt(rec.versions[0]?.prompt?.trim())
          || 'Widget'
        const { runtimeData, dataSession } = await captureRuntimeData(id, operation)
        if (dataSession) continue
        const entry = await snapshotToLibrary(title, rec.versions, rec.activeVersionId, rec.meta, rec.chat, rec.lineage, rec.ancestry, rec.origin, rec.api, rec.icon, id, runtimeData, undefined, true)
        operation.assert()
        if (!entry) continue
        await copyThumbnail(id, entry.id).catch(() => {})
        operation.assert()
        rescued++
      }
      if (rescued) {
        const nextLibrary = await getLibrary()
        operation.assert()
        library.value = nextLibrary
      }
      operation.assert()
      return rescued
    } finally { operation.dispose() }
  }

  /** True when closing this widget would destroy an unarchivable conversation —
   *  i.e. it has a thread but no built version yet. Drives the close confirmation:
   *  a draft IS archived, but it stops being a live widget on the canvas, so the
   *  user should know rather than have it vanish. */
  async function widgetIsDraft(widgetId: string): Promise<boolean> {
    const rec = await getWidgetRecord(widgetId)
    return !!rec && !rec.versions.length && !!rec.chat?.length
  }

  /** Whether closing creates a Library entry. Empty placeholder widgets do not. */
  async function widgetHasContent(widgetId: string): Promise<boolean> {
    const rec = await getWidgetRecord(widgetId)
    return !!rec && (!!rec.versions.length || !!rec.chat?.length)
  }

  async function renameLibrary(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    await renameLibraryEntry(id, next)
    const e = library.value.find((x) => x.id === id)
    if (e) e.title = next
    broadcastStoreChange('library')
  }

  /** Write an entry's organisation and mirror it into the reactive list. */
  async function organize(id: string, patch: LibraryEntryOrganisation) {
    await organizeLibraryEntry(id, patch)
    const idx = library.value.findIndex((x) => x.id === id)
    const e = library.value[idx]
    if (e) {
      const next: LibraryEntry = { ...e }
      if (patch.favorite !== undefined) { if (patch.favorite) next.favorite = true; else delete next.favorite }
      if (patch.pinned !== undefined) { if (patch.pinned) next.pinned = true; else delete next.pinned }
      if (patch.folderIds !== undefined) {
        const ids = [...new Set(patch.folderIds)]
        if (ids.length) next.folderIds = ids
        else delete next.folderIds
      }
      library.value.splice(idx, 1, next)
    }
    broadcastStoreChange('library')
  }

  function setFavorite(id: string, favorite: boolean) {
    return organize(id, { favorite })
  }

  /** Keep an old automatic copy on purpose: it becomes a saved card of its own. */
  function keepEntry(id: string) {
    return organize(id, { pinned: true })
  }

  /** Put an entry in a folder or take it out (a label: other folders are untouched). */
  function setInFolder(id: string, folderId: string, inFolder: boolean) {
    const e = library.value.find((x) => x.id === id)
    if (!e) return Promise.resolve()
    const current = e.folderIds ?? []
    if (inFolder === current.includes(folderId)) return Promise.resolve()
    return organize(id, { folderIds: inFolder ? [...current, folderId] : current.filter((f) => f !== folderId) })
  }

  /** Take a deleted folder off every entry that carried it. */
  async function forgetFolder(folderId: string) {
    for (const e of [...library.value]) {
      if (e.folderIds?.includes(folderId)) await organize(e.id, { folderIds: e.folderIds.filter((f) => f !== folderId) })
    }
  }

  /**
   * "Guardar esta versión": freeze one version of an entry as its own card.
   *
   * The copy is INDEPENDENT (no source instance, no private data, no resume), so no build
   * ever refreshes it and the cleanup never touches it. Its history is the version and what
   * came before it: a copy of v3 that remembered v7 would not be v3.
   */
  async function pinVersion(entry: LibraryEntry, versionId: string, title: string): Promise<LibraryEntry | null> {
    const idx = entry.versions.findIndex((v) => v.id === versionId)
    if (idx === -1) return null
    const saved = await saveToLibrary({
      title,
      versions: entry.versions.slice(0, idx + 1),
      activeVersionId: versionId,
      ...(entry.meta ? { meta: entry.meta } : {}),
      ...(entry.origin ? { origin: entry.origin } : {}),
      ...(entry.lineage ? { lineage: entry.lineage } : {}),
      ...(entry.ancestry?.length ? { ancestry: entry.ancestry } : {}),
      ...(entry.api ? { api: entry.api } : {}),
      ...(entry.icon ? { icon: entry.icon } : {}),
      pinned: true
    })
    // The card's picture is of its CURRENT version; it is only this copy's when they match.
    if (versionId === entry.activeVersionId) await copyThumbnail(entry.id, saved.id).catch(() => {})
    library.value = await getLibrary()
    broadcastStoreChange('library')
    return library.value.find((e) => e.id === saved.id) ?? saved
  }

  /**
   * "Guardar en la biblioteca" from the canvas: freeze what a widget on the canvas shows
   * right now as a saved card, the same copy the history's "Guardar esta versión" makes.
   *
   * The living card is brought up to date first (a widget edited by hand, or never built
   * through the prompt, may have none yet), then its current version is pinned. Saving a
   * version that is already saved hands back that copy instead of piling up a duplicate.
   * The picture is the widget's own, which is what the user is looking at. Returns null
   * when the widget has nothing to save (no version yet).
   */
  async function saveCanvasWidget(
    widgetId: string,
    title: string
  ): Promise<{ entry: LibraryEntry, alreadySaved: boolean } | null> {
    const living = await saveWidgetToLibrary(widgetId, title)
    const versionId = living?.activeVersionId
    const version = versionId ? living.versions.find((v) => v.id === versionId) : undefined
    if (!living || !versionId || !version) return null
    const commit = commitIdOf(version)
    const existing = library.value.find((e) => {
      if (!e.pinned || (e.lineage?.id ?? '') !== (living.lineage?.id ?? '')) return false
      const shown = e.versions.find((v) => v.id === e.activeVersionId)
      return !!shown && commitIdOf(shown) === commit
    })
    if (existing) return { entry: existing, alreadySaved: true }
    const pinned = await pinVersion(living, versionId, title)
    if (!pinned) return null
    await copyThumbnail(widgetId, pinned.id).catch(() => {})
    return { entry: pinned, alreadySaved: false }
  }

  /** Old automatic copies whose content a newer card of the same widget already holds. */
  const redundantCopies = computed(() => redundantLibraryCopies(library.value))

  /** Delete those copies (the caller confirms first). Returns how many went. */
  async function cleanUpRedundantCopies(): Promise<number> {
    const ids = redundantCopies.value.map((e) => e.id)
    for (const id of ids) await removeFromLibrary(id)
    return ids.length
  }

  /**
   * `dropClosedSource`: the caller knows the entry's widget is on no screen. A closed
   * widget's own record is kept so its entry can reopen it (see archiveWidget), so
   * deleting only the entry left an orphan record that the next recoverOrphans pass
   * archived straight back — the "deleted three times, it keeps coming back" card. The
   * record goes with the entry. Only when nothing on a screen is that widget.
   */
  async function removeFromLibrary(id: string, opts?: { dropClosedSource?: boolean }) {
    // A PC widget's machine persists across a widget delete + Library archive; permanently
    // deleting its Library entry is the ONE place it is destroyed. Tear the VM down
    // best-effort BEFORE dropping the entry — resolved by the vmId in the widget code. The
    // meter sweep reconciles a 'removing' row if this call doesn't land.
    const entry = library.value.find((x) => x.id === id)
    const code = entry ? activeCodeOf(entry.versions, entry.activeVersionId) : undefined
    const pc = code ? readPcWidget(code) : null
    if (pc?.vmId) {
      try {
        await $fetch<unknown>('/api/vms/remove', { method: 'POST', body: { vmKey: pc.vmId } })
      } catch {
        // non-fatal: the user can still delete the library entry; the sweep catches orphans
      }
    }
    await deleteLibraryEntry(id)
    // Another entry still pointing at the same source (a saved version) keeps it alive.
    const source = entry?.resumeSource ? entry.sourceWidgetId : undefined
    if (opts?.dropClosedSource && source && !library.value.some((x) => x.id !== id && x.sourceWidgetId === source)) {
      await deleteWidgetRecord(source).catch(() => {})
    }
    const idx = library.value.findIndex((x) => x.id === id)
    if (idx !== -1) library.value.splice(idx, 1)
    broadcastStoreChange('library')
  }

  return {
    library,
    libraryOpen,
    libraryTab,
    libraryTabRequest: readonly(libraryTabRequest),
    openLibraryTab,
    loadLibrary,
    saveWidgetToLibrary,
    archiveWidget,
    widgetIsDraft,
    widgetHasContent,
    recoverOrphans,
    renameLibrary,
    removeFromLibrary,
    setFavorite,
    keepEntry,
    setInFolder,
    forgetFolder,
    pinVersion,
    saveCanvasWidget,
    redundantCopies,
    cleanUpRedundantCopies
  }
}
