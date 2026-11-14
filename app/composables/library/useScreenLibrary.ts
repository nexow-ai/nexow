// The screen library: saved dashboard configurations (persisted in IndexedDB in
// privacy mode, replicated as `screen-lib` docs in cloud mode). Mirrors
// useWidgetLibrary / useGroupLibrary — pure library state + CRUD; DEPLOYING a saved
// screen back onto the canvas lives in useAssetInstall, since that mutates the
// workspace tree.

import {
  deleteScreenLibraryEntry,
  getScreenLibrary,
  saveScreenToLibrary,
  updateScreenLibraryEntry,
  type ScreenLibraryEntry,
  type WidgetMeta
} from '~/widgets/db'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { captureScreen } from '~/marketplace/capture'
import { broadcastStoreChange, onStoreChange } from '~/utils/persistence/crossTab'
import { useScreenPictures } from '~/composables/library/useScreenPictures'

// Registers the cross-tab subscriber only once, however many components use the
// composable (mirrors useWidgetLibrary).
let _screensCrossTabBound = false

export function useScreenLibrary() {
  const screenLibrary = useState<ScreenLibraryEntry[]>('nexow-screen-library', () => [])
  // Resolved here, not inside the async actions: past an `await` there is no Nuxt context.
  const pictures = import.meta.client ? useScreenPictures() : null

  async function loadScreenLibrary() {
    if (import.meta.client) screenLibrary.value = await getScreenLibrary()
  }

  if (import.meta.client && !_screensCrossTabBound) {
    _screensCrossTabBound = true
    onStoreChange('screen-lib', () => {
      void loadScreenLibrary()
    })
  }

  /**
   * Save a live screen: read every widget's active code (plus its groups and the
   * links between them) into a publishable payload. Returns null when the screen
   * has nothing runnable on it — an empty screen is not worth an entry.
   */
  async function saveScreen(dashboard: Dashboard): Promise<ScreenLibraryEntry | null> {
    if (!import.meta.client) return null
    const screen = await captureScreen(dashboard)
    if (!screen) return null
    const entry = await saveScreenToLibrary({ title: dashboard.name, screen })
    screenLibrary.value = await getScreenLibrary()
    broadcastStoreChange('screen-lib')
    // The saved card wears the live screen's picture. Detached: a screen never shot yet
    // is shot now, which waits for its widgets — the save itself is already done.
    void pictures?.copyToEntry(dashboard.id, entry.id).catch(() => {})
    return entry
  }

  /** Store an already-built payload (a marketplace install, or a re-capture). */
  async function addScreenEntry(input: {
    title: string
    screen: ScreenPayload
    meta?: WidgetMeta
    origin?: AssetOrigin
  }): Promise<ScreenLibraryEntry> {
    const entry = await saveScreenToLibrary(input)
    screenLibrary.value = await getScreenLibrary()
    broadcastStoreChange('screen-lib')
    return entry
  }

  async function renameScreenEntry(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    await updateScreenLibraryEntry(id, { title: next })
    const entry = screenLibrary.value.find((e) => e.id === id)
    if (entry) entry.title = next
    broadcastStoreChange('screen-lib')
  }

  /** Record what a publish produced, so a later republish knows its parent. */
  async function stampScreenOrigin(id: string, origin: AssetOrigin, meta?: WidgetMeta) {
    await updateScreenLibraryEntry(id, { origin, ...(meta ? { meta } : {}) })
    const entry = screenLibrary.value.find((e) => e.id === id)
    if (entry) {
      entry.origin = origin
      if (meta) entry.meta = meta
    }
    broadcastStoreChange('screen-lib')
  }

  async function removeScreenEntry(id: string) {
    await deleteScreenLibraryEntry(id)
    void pictures?.removeEntryPicture(id)
    const idx = screenLibrary.value.findIndex((e) => e.id === id)
    if (idx !== -1) screenLibrary.value.splice(idx, 1)
    broadcastStoreChange('screen-lib')
  }

  return {
    screenLibrary,
    loadScreenLibrary,
    saveScreen,
    addScreenEntry,
    renameScreenEntry,
    stampScreenOrigin,
    removeScreenEntry
  }
}
