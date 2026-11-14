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
  saveToLibrary,
  getLibrary,
  mergeLibraryEntryHistory,
  renameLibraryEntry,
  deleteLibraryEntry,
  type LibraryEntry,
  type WidgetChatMessage,
  type WidgetMeta,
  type WidgetVersion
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

// Registers the cross-tab library subscriber only once, however many components
// use the composable (mirrors useLinks).
let _libraryCrossTabBound = false

/** Tabs of the widgets side panel (LibraryPanel). There is deliberately no 'links'
 *  tab: a Link belongs to the two widgets it wires, so it is managed from the widget
 *  editor's own Links tab (LinksTab.vue) — an account-wide list here could only ever
 *  show a flat roll-call of rows detached from the widgets they act on. */
export type LibraryPanelTab = 'on-canvas' | 'library' | 'apps' | 'groups' | 'screens' | 'workspaces'

const LIBRARY_TABS: readonly LibraryPanelTab[] = [
  'on-canvas', 'library', 'apps', 'groups', 'screens', 'workspaces'
]

export function isLibraryTab(value: string): value is LibraryPanelTab {
  return (LIBRARY_TABS as readonly string[]).includes(value)
}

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
    entries.map((e) => `${e.id}\u0000${e.updatedAt}\u0000${e.activeVersionId ?? ''}\u0000${e.title}`).join('\u0001')

  async function loadLibrary() {
    if (!import.meta.client) return
    const next = await getLibrary()
    // Reloaded on every panel open and cross-tab change; most of those bring back the
    // list that is already on screen, and a fresh array would re-render every row for it.
    if (signature(next) === signature(library.value)) return
    library.value = next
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
    icon?: WidgetIconSpec
  ): Promise<LibraryEntry | null> {
    if (!import.meta.client) return null
    // A conversation with no build yet is still worth archiving (a DRAFT) — it is
    // the only copy of the thread once the widget's record is deleted.
    if (!versions.length && !chat?.length) return null
    const code = activeCodeOf(versions, activeVersionId)
    const current = await getLibrary()
    // Dedupe identical snapshots by active code — but ONLY for entries that have
    // code. A draft's activeCodeOf() is undefined, so matching on it would make
    // every draft collapse onto the first one (undefined === undefined) and each
    // subsequent archived conversation would be silently dropped.
    let entry = code === undefined
      ? null
      : current.find((e) => e.versions.length && activeCodeOf(e.versions, e.activeVersionId) === code) ?? null
    if (!entry) {
      entry = await saveToLibrary({ title, versions, activeVersionId, meta, chat, lineage, ancestry, origin, api, icon })
    } else {
      // A DEDUPE MUST MERGE, NEVER DISCARD. The matched entry has the same active code —
      // that is all it has in common. It is routinely the entry written after the last
      // build, which carries no conversation at all, while `chat` here is the widget's
      // entire thread and its record is about to be deleted by the caller (archiveWidget).
      // Returning the match unchanged therefore destroyed the conversation on the ordinary
      // act of closing a widget. Folding is additive: nothing already on the entry is
      // overwritten (see applyLibraryHistoryPatch).
      await mergeLibraryEntryHistory(entry.id, { chat, versions, activeVersionId, meta, origin, lineage, ancestry, api, icon })
    }
    library.value = await getLibrary()
    broadcastStoreChange('library')
    return entry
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
    const rec = await getWidgetRecord(widgetId)
    if (!rec) return null
    return snapshotToLibrary(title, rec.versions, rec.activeVersionId, rec.meta, rec.chat, rec.lineage, rec.ancestry, rec.origin, rec.api, rec.icon)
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
    const rec = await getWidgetRecord(widget.id)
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
        rec.icon
      )
      if (entry) await copyThumbnail(widget.id, entry.id)
    }
    // An installed app points at this record, so closing the widget here must not break it.
    // It's on no screen now, and the Library's Apps tab is how to find it again.
    if (rec?.pwa) {
      notifyAppKeptRunning()
      return
    }
    await deleteWidgetRecord(widget.id)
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
    const placed = new Set(placedWidgetIds)
    let rescued = 0
    let ids: string[] = []
    try {
      ids = await getAllWidgetIds()
    } catch {
      return 0
    }
    for (const id of ids) {
      if (placed.has(id)) continue
      const rec = await getWidgetRecord(id)
      // Nothing worth rescuing (and nothing to lose): let the normal delete path clean it.
      if (!rec || (!rec.versions.length && !rec.chat?.length)) continue
      // On no screen on purpose: it's an installed app, not a lost widget.
      if (rec.pwa) continue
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
      const entry = await snapshotToLibrary(title, rec.versions, rec.activeVersionId, rec.meta, rec.chat, rec.lineage, rec.ancestry, rec.origin, rec.api, rec.icon)
      if (!entry) continue
      await copyThumbnail(id, entry.id).catch(() => {})
      await deleteWidgetRecord(id)
      rescued++
    }
    if (rescued) library.value = await getLibrary()
    return rescued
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

  async function removeFromLibrary(id: string) {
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
    removeFromLibrary
  }
}
