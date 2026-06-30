// The widget library: the store of saved, reusable widgets (persisted in
// IndexedDB) plus the side-panel open flag. Split out of useDashboards so the
// dashboard store stays focused on screens/widgets/layout. Placement of a
// library widget onto the canvas lives in useDashboards (deployFromLibrary),
// since that mutates a dashboard; everything here is pure library state + CRUD.

import {
  deleteWidgetRecord,
  getWidgetRecord,
  saveToLibrary,
  getLibrary,
  renameLibraryEntry,
  deleteLibraryEntry,
  type LibraryEntry,
  type WidgetVersion
} from '~/utils/widgetDb'

export function useWidgetLibrary() {
  /** Reactive mirror of the persisted widget library (loaded on demand). */
  const library = useState<LibraryEntry[]>('nexow-widget-library', () => [])
  // Whether the side panel is expanded. Shared state so the header button and
  // the in-flow panel (which shrinks the whole app) stay in sync.
  const libraryOpen = useState<boolean>('nexow-library-open', () => false)

  async function loadLibrary() {
    if (import.meta.client) library.value = await getLibrary()
  }

  /** Active version's code in a version list (used to dedupe library snapshots). */
  function activeCodeOf(versions: WidgetVersion[], activeVersionId: string | null): string | undefined {
    return (versions.find((v) => v.id === activeVersionId) ?? versions[versions.length - 1])?.code
  }

  /**
   * Save a snapshot of a widget's version history into the library, refreshing
   * the reactive list. Skips when an identical snapshot (same active code)
   * already exists, so re-saving or closing an unchanged widget never piles up
   * duplicates.
   */
  async function snapshotToLibrary(title: string, versions: WidgetVersion[], activeVersionId: string | null) {
    if (!import.meta.client || !versions.length) return
    const code = activeCodeOf(versions, activeVersionId)
    const current = await getLibrary()
    const dup = current.some((e) => activeCodeOf(e.versions, e.activeVersionId) === code)
    if (!dup) await saveToLibrary({ title, versions, activeVersionId })
    library.value = await getLibrary()
  }

  /** Snapshot a live widget (by id) into the library — called after each edit. */
  async function saveWidgetToLibrary(widgetId: string, title: string) {
    const rec = await getWidgetRecord(widgetId)
    if (rec) await snapshotToLibrary(title, rec.versions, rec.activeVersionId)
  }

  /**
   * Archive a closed widget into the library (instead of losing it), then drop
   * its now-orphaned instance record. Empty widgets carry nothing worth saving,
   * so they're just deleted.
   */
  async function archiveWidget(widget: { id: string; title: string }) {
    const rec = await getWidgetRecord(widget.id)
    if (rec && rec.versions.length) await snapshotToLibrary(widget.title, rec.versions, rec.activeVersionId)
    await deleteWidgetRecord(widget.id)
  }

  async function renameLibrary(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    await renameLibraryEntry(id, next)
    const e = library.value.find((x) => x.id === id)
    if (e) e.title = next
  }

  async function removeFromLibrary(id: string) {
    await deleteLibraryEntry(id)
    const idx = library.value.findIndex((x) => x.id === id)
    if (idx !== -1) library.value.splice(idx, 1)
  }

  return {
    library,
    libraryOpen,
    loadLibrary,
    saveWidgetToLibrary,
    archiveWidget,
    renameLibrary,
    removeFromLibrary
  }
}
