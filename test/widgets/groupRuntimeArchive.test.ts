import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createGroupOps, type GroupOpsCtx } from '~/widgets/dashboards/groupOps'
import { useGroupLibrary } from '~/composables/library/useGroupLibrary'
import { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import { addVersion, deleteWidgetRecord, getGroupLibrary, getWidgetRecord, getWidgetState, putWidgetDataItem, setWidgetState } from '~/widgets/db'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { registerWidgetDataFlush } from '~/widgets/dataCollab/persistence'
import type { Dashboard } from '~/widgets/dashboards/types'

const shared = vi.hoisted(() => ({ capture: vi.fn(), validate: vi.fn() }))
vi.mock('~/widgets/dataCollab/archiveBinding', async importOriginal => ({
  ...await importOriginal<typeof import('~/widgets/dataCollab/archiveBinding')>(),
  captureWidgetDataArchiveBinding: shared.capture,
  validateWidgetDataArchiveRestore: shared.validate,
  assertWidgetUsesPrivateData: vi.fn(async () => {})
}))
const account = ref<{ sub: string } | null>({ sub: 'owner-a' })
beforeEach(() => {
  setSyncSession({} as SupabaseClient, account)
  setStorageMode('local')
  shared.capture.mockReset().mockResolvedValue(null)
  shared.validate.mockReset()
})
afterEach(() => setStorageMode('local'))

async function fixture() {
  const ids = [crypto.randomUUID(), crypto.randomUUID()], title = 'Closed group ' + crypto.randomUUID(), groupId = crypto.randomUUID()
  for (const id of ids) {
    await addVersion(id, { prompt: 'Tasks', code: 'export function render() {}' })
    await setWidgetState(id, { draft: 'archived ' + id, enabled: false })
    await putWidgetDataItem({ widgetId: id, key: 'task', value: { text: id, done: true }, updatedAt: 123 })
  }
  const screen = ref<Dashboard>({ id: crypto.randomUUID(), name: 'Screen', widgets: ids.map((id, index) => ({
    id, title: 'Tasks', groupId, fx: index / 2, fy: 0, fw: 0.5, fh: 1
  })), groups: [{ id: groupId, title, layout: 'tabs', memberIds: ids, activeWidgetId: ids[0], fx: 0, fy: 0, fw: 1, fh: 1 }] })
  const library = useGroupLibrary()
  const ctx: GroupOpsCtx = {
    getDashboard: () => screen.value, snapshot: vi.fn(), beginGesture: vi.fn(), endGesture: vi.fn(),
    placeOnScreen: () => ({ fx: 0, fy: 0, fw: 1, fh: 1 }), avoidTinySlot: () => false,
    dashboards: ref([screen.value]), activeDashboard: computed(() => screen.value),
    recycleAndArchive: useRecycleBin().recycleAndArchive, archiveGroupToLibrary: library.archiveGroup
  }
  return { ids, title, groupId, screen, ops: createGroupOps(ctx), library }
}

describe('closed group runtime data', () => {
  it('retains original heads and reopens their newest data without duplicate rows when restored twice', async () => {
    const { ids, title, groupId, screen, ops } = await fixture()
    expect(await ops.removeGroup(groupId, screen.value.id)).toBe(true)
    expect(screen.value.widgets).toEqual([])
    const entry = (await getGroupLibrary()).find(item => item.title === title)!
    for (const id of ids) {
      expect(await getWidgetRecord(id)).toBeDefined()
      await setWidgetState(id, { draft: 'newer mobile input ' + id, progress: 7 })
    }
    const restoredGroup = await ops.deployGroup(entry)
    expect(screen.value.widgets.map(item => item.id)).toEqual(ids)
    for (const id of ids) expect(await getWidgetState(id)).toEqual({ draft: 'newer mobile input ' + id, progress: 7 })
    expect(await ops.deployGroup(entry)).toBe(restoredGroup)
    expect(screen.value.widgets).toHaveLength(2)
    expect(screen.value.groups).toHaveLength(1)
  })

  it('uses a fresh private recovery copy only for a truly deleted source', async () => {
    const { ids, title, groupId, screen, ops } = await fixture()
    await ops.removeGroup(groupId, screen.value.id)
    const entry = (await getGroupLibrary()).find(item => item.title === title)!
    await deleteWidgetRecord(ids[0]!)
    await ops.deployGroup(entry)
    expect(screen.value.widgets[0]!.id).not.toBe(ids[0])
    expect(screen.value.widgets[1]!.id).toBe(ids[1])
    expect(await getWidgetState(screen.value.widgets[0]!.id)).toEqual({ draft: 'archived ' + ids[0], enabled: false })
  })

  it('keeps manual saved groups as independent code-only copies', async () => {
    const { ids, screen, ops, library } = await fixture()
    const title = 'Manual group ' + crypto.randomUUID()
    await library.archiveGroup({ title, layout: 'tabs', members: ids.map(id => ({ id, title: 'Tasks', fx: 0, fy: 0, fw: 1, fh: 1 })) })
    const entry = (await getGroupLibrary()).find(item => item.title === title)!
    expect(entry).not.toHaveProperty('resumeSources')
    await ops.deployGroup(entry)
    const copies = screen.value.widgets.filter(widget => !ids.some(id => id === widget.id))
    expect(copies).toHaveLength(2)
    for (const copy of copies) expect(await getWidgetState(copy.id)).toEqual({})
  })

  it('keeps a shared member as a session pointer and blocks a revoked restore without a private fork', async () => {
    setStorageMode('cloud')
    const { ids, title, groupId, screen, ops } = await fixture()
    const binding = { id: 'shared-session', sourceWidgetId: ids[0]!, ownerId: 'owner-a' }
    shared.capture.mockImplementation(async (id: string) => id === ids[0] ? binding : null)
    await ops.removeGroup(groupId, screen.value.id)
    const entry = (await getGroupLibrary()).find(item => item.title === title)!
    expect(entry.resumeSources![0]).toEqual({ ref: '0', sourceWidgetId: ids[0], dataSession: binding })
    expect(entry.resumeSources![0]).not.toHaveProperty('runtimeData')
    shared.validate.mockRejectedValueOnce(new Error('access_revoked'))
    await expect(ops.deployGroup(entry)).rejects.toThrow('access_revoked')
    expect(screen.value.widgets).toEqual([])
    expect(await getWidgetRecord(ids[0]!)).toBeDefined()
  })

  it('does not remove a group when its action is cancelled during the backup', async () => {
    const { ids, groupId, screen, ops } = await fixture()
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const unregister = registerWidgetDataFlush(ids[0]!, () => gate)
    let current = true
    try {
      const closing = ops.removeGroup(groupId, screen.value.id, { assertCurrent() { if (!current) throw new Error('Action cancelled') } })
      expect(screen.value.widgets).toHaveLength(2)
      current = false
      finish()
      expect(await closing).toBe(false)
      expect(screen.value.widgets).toHaveLength(2)
      expect(screen.value.groups).toHaveLength(1)
    } finally { unregister() }
  })
})
