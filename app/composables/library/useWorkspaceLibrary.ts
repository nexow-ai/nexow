// The workspace library: saved multi-screen workspaces. The workspace-shaped twin
// of useScreenLibrary — same store semantics, same cross-tab binding; deploying a
// saved workspace back into the tree lives in useAssetInstall.

import {
  deleteWorkspaceLibraryEntry,
  getWorkspaceLibrary,
  saveWorkspaceToLibrary,
  updateWorkspaceLibraryEntry,
  type WidgetMeta,
  type WorkspaceLibraryEntry
} from '~/widgets/db'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'
import type { Workspace } from '~/composables/widgets/useDashboards'
import { captureWorkspacePayload } from '~/marketplace/capture'
import { broadcastStoreChange, onStoreChange } from '~/utils/persistence/crossTab'
import { useScreenPictures } from '~/composables/library/useScreenPictures'

let _workspacesCrossTabBound = false

export function useWorkspaceLibrary() {
  const workspaceLibrary = useState<WorkspaceLibraryEntry[]>('nexow-workspace-library', () => [])
  // Resolved here, not inside the async actions: past an `await` there is no Nuxt context.
  const pictures = import.meta.client ? useScreenPictures() : null

  async function loadWorkspaceLibrary() {
    if (import.meta.client) workspaceLibrary.value = await getWorkspaceLibrary()
  }

  if (import.meta.client && !_workspacesCrossTabBound) {
    _workspacesCrossTabBound = true
    onStoreChange('workspace-lib', () => {
      void loadWorkspaceLibrary()
    })
  }

  /** Save a live workspace: every screen that has something runnable on it.
   *  Returns null when none do. */
  async function saveWorkspace(workspace: Workspace): Promise<WorkspaceLibraryEntry | null> {
    if (!import.meta.client) return null
    const payload = await captureWorkspacePayload(workspace)
    if (!payload) return null
    const entry = await saveWorkspaceToLibrary(payload)
    workspaceLibrary.value = await getWorkspaceLibrary()
    broadcastStoreChange('workspace-lib')
    // The saved card wears the workspace's screens' pictures, as one mosaic. Detached: the
    // save itself is already done.
    void pictures?.saveWorkspacePicture(workspace, entry.id).catch(() => {})
    return entry
  }

  /** Store an already-built payload (a marketplace install). */
  async function addWorkspaceEntry(input: {
    title: string
    icon?: string
    screens: ScreenPayload[]
    meta?: WidgetMeta
    origin?: AssetOrigin
  }): Promise<WorkspaceLibraryEntry> {
    const entry = await saveWorkspaceToLibrary(input)
    workspaceLibrary.value = await getWorkspaceLibrary()
    broadcastStoreChange('workspace-lib')
    return entry
  }

  async function renameWorkspaceEntry(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    await updateWorkspaceLibraryEntry(id, { title: next })
    const entry = workspaceLibrary.value.find((e) => e.id === id)
    if (entry) entry.title = next
    broadcastStoreChange('workspace-lib')
  }

  async function stampWorkspaceOrigin(id: string, origin: AssetOrigin, meta?: WidgetMeta) {
    await updateWorkspaceLibraryEntry(id, { origin, ...(meta ? { meta } : {}) })
    const entry = workspaceLibrary.value.find((e) => e.id === id)
    if (entry) {
      entry.origin = origin
      if (meta) entry.meta = meta
    }
    broadcastStoreChange('workspace-lib')
  }

  async function removeWorkspaceEntry(id: string) {
    await deleteWorkspaceLibraryEntry(id)
    void pictures?.removeWorkspaceEntryPicture(id)
    const idx = workspaceLibrary.value.findIndex((e) => e.id === id)
    if (idx !== -1) workspaceLibrary.value.splice(idx, 1)
    broadcastStoreChange('workspace-lib')
  }

  return {
    workspaceLibrary,
    loadWorkspaceLibrary,
    saveWorkspace,
    addWorkspaceEntry,
    renameWorkspaceEntry,
    stampWorkspaceOrigin,
    removeWorkspaceEntry
  }
}
