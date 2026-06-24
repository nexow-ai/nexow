// The group library: saved, reusable groups (a layout + every member's version
// history), persisted in IndexedDB. Mirrors useWidgetLibrary. Placement of a
// saved group back onto the canvas lives in useDashboards (deployGroup), since
// that mutates a dashboard; everything here is pure library state + CRUD.

import {
  getWidgetRecord,
  saveGroupToLibrary,
  getGroupLibrary,
  renameGroupLibraryEntry,
  deleteGroupLibraryEntry,
  type GroupLibraryEntry,
  type GroupLibraryMember
} from '~/utils/widgetDb'

export function useGroupLibrary() {
  const groupLibrary = useState<GroupLibraryEntry[]>('nexow-group-library', () => [])

  async function loadGroupLibrary() {
    if (import.meta.client) groupLibrary.value = await getGroupLibrary()
  }

  /**
   * Archive a snapshot of a live group into the library: read each member's
   * version history from IndexedDB and store it alongside the group's layout.
   * Members with no generated code are skipped; a group with nothing worth
   * saving isn't archived.
   */
  async function archiveGroup(input: {
    title: string
    layout: 'tabs' | 'mosaic' | 'group'
    members: { id: string; title: string; fx: number; fy: number; fw: number; fh: number }[]
  }) {
    if (!import.meta.client) return
    const members: GroupLibraryMember[] = []
    for (const m of input.members) {
      const rec = await getWidgetRecord(m.id)
      if (rec && rec.versions.length) {
        members.push({
          title: m.title,
          versions: rec.versions,
          activeVersionId: rec.activeVersionId,
          fx: m.fx,
          fy: m.fy,
          fw: m.fw,
          fh: m.fh
        })
      }
    }
    if (!members.length) return
    await saveGroupToLibrary({ title: input.title, layout: input.layout, members })
    groupLibrary.value = await getGroupLibrary()
  }

  async function renameGroupLibrary(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    await renameGroupLibraryEntry(id, next)
    const e = groupLibrary.value.find((x) => x.id === id)
    if (e) e.title = next
  }

  async function removeFromGroupLibrary(id: string) {
    await deleteGroupLibraryEntry(id)
    const idx = groupLibrary.value.findIndex((x) => x.id === id)
    if (idx !== -1) groupLibrary.value.splice(idx, 1)
  }

  return {
    groupLibrary,
    loadGroupLibrary,
    archiveGroup,
    renameGroupLibrary,
    removeFromGroupLibrary
  }
}
