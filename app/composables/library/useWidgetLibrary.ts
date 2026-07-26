// The widget library: the store of saved, reusable widgets (persisted in
// IndexedDB) plus the side-panel open flag. Split out of useDashboards so the
// dashboard store stays focused on screens/widgets/layout. Placement of a
// library widget onto the canvas lives in useDashboards (deployFromLibrary),
// since that mutates a dashboard; everything here is pure library state + CRUD.

import {
  copyThumbnail,
  deleteWidgetRecord,
  getWidgetRecord,
  saveToLibrary,
  getLibrary,
  renameLibraryEntry,
  deleteLibraryEntry,
  type LibraryEntry,
  type WidgetMeta,
  type WidgetVersion
} from '~/widgets/db'
import { broadcastStoreChange, onStoreChange } from '~/utils/persistence/crossTab'

// Registers the cross-tab library subscriber only once, however many components
// use the composable (mirrors useLinks).
let _libraryCrossTabBound = false

/** Tabs of the widgets side panel (LibraryPanel). */
export type LibraryPanelTab = 'on-canvas' | 'library' | 'groups' | 'screens' | 'workspaces' | 'links'

export function useWidgetLibrary() {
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

  function openLibraryTab(tab: LibraryPanelTab) {
    libraryOpen.value = true
    libraryTabRequest.value = { tab, nonce: Date.now() }
  }

  async function loadLibrary() {
    if (import.meta.client) library.value = await getLibrary()
  }

  // Another tab mutated the library → reload ours from IndexedDB. Bound once; the
  // plain loadLibrary() (no re-broadcast) keeps it loop-free.
  if (import.meta.client && !_libraryCrossTabBound) {
    _libraryCrossTabBound = true
    onStoreChange('library', () => {
      void loadLibrary()
    })
  }

  /** Active version's code in a version list (used to dedupe library snapshots). */
  function activeCodeOf(versions: WidgetVersion[], activeVersionId: string | null): string | undefined {
    return (versions.find((v) => v.id === activeVersionId) ?? versions[versions.length - 1])?.code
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
    meta?: WidgetMeta
  ): Promise<LibraryEntry | null> {
    if (!import.meta.client || !versions.length) return null
    const code = activeCodeOf(versions, activeVersionId)
    const current = await getLibrary()
    let entry = current.find((e) => activeCodeOf(e.versions, e.activeVersionId) === code) ?? null
    if (!entry) entry = await saveToLibrary({ title, versions, activeVersionId, meta })
    library.value = await getLibrary()
    broadcastStoreChange('library')
    return entry
  }

  /** Snapshot a live widget (by id) into the library — called after each edit. */
  async function saveWidgetToLibrary(widgetId: string, title: string): Promise<LibraryEntry | null> {
    const rec = await getWidgetRecord(widgetId)
    if (!rec) return null
    return snapshotToLibrary(title, rec.versions, rec.activeVersionId, rec.meta)
  }

  /**
   * Archive a closed widget into the library (instead of losing it), then drop
   * its now-orphaned instance record. Empty widgets carry nothing worth saving,
   * so they're just deleted. The widget's rendered preview travels to the archived
   * entry before the instance (and its preview) is deleted.
   */
  async function archiveWidget(widget: { id: string; title: string }) {
    const rec = await getWidgetRecord(widget.id)
    if (rec && rec.versions.length) {
      const entry = await snapshotToLibrary(widget.title, rec.versions, rec.activeVersionId, rec.meta)
      if (entry) await copyThumbnail(widget.id, entry.id)
    }
    await deleteWidgetRecord(widget.id)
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
    await deleteLibraryEntry(id)
    const idx = library.value.findIndex((x) => x.id === id)
    if (idx !== -1) library.value.splice(idx, 1)
    broadcastStoreChange('library')
  }

  return {
    library,
    libraryOpen,
    libraryTabRequest: readonly(libraryTabRequest),
    openLibraryTab,
    loadLibrary,
    saveWidgetToLibrary,
    archiveWidget,
    renameLibrary,
    removeFromLibrary
  }
}
