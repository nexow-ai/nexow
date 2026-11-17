import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { cloudHydrated } from '~/sync/replicator'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import { useScreenLibrary } from '~/composables/library/useScreenLibrary'
import { createDeployOps, type DeployOpsCtx } from '~/widgets/dashboards/deployOps'
import { addVersion, getLibrary, getWidgetRecord, getWidgetState, putWidgetDataItem, saveToLibrary, setWidgetState } from '~/widgets/db'
import { publishWidgetArtifact } from '~/utils/community/widgetArtifact'
import type { Dashboard, Workspace } from '~/widgets/dashboards/types'

const hooks = vi.hoisted(() => ({ capture: vi.fn(), validate: vi.fn(), privateData: vi.fn() }))
// Fresh caller/RLS/source validation is tested in archiveBinding.test.ts. These
// integration assertions verify that approved associations stay pointer-only
// through the real library/recycle drivers and same-source placement hooks.
vi.mock('~/widgets/dataCollab/archiveBinding', async importOriginal => ({
  ...await importOriginal<typeof import('~/widgets/dataCollab/archiveBinding')>(),
  captureWidgetDataArchiveBinding: hooks.capture,
  validateWidgetDataArchiveRestore: hooks.validate,
  assertWidgetUsesPrivateData: hooks.privateData
}))
vi.mock('~/sync/layoutSync', () => ({ ensureLayoutFresh: vi.fn(async () => true) }))

const account = ref<{ sub: string } | null>({ sub: 'owner-a' })
beforeEach(() => {
  setSyncSession({} as SupabaseClient, account)
  setStorageMode('cloud')
  cloudHydrated().value = true
  hooks.capture.mockReset()
  hooks.validate.mockReset()
  hooks.privateData.mockReset().mockRejectedValue(new Error('Shared data cannot use its old private journal'))
})
afterEach(() => { setStorageMode('local'); cloudHydrated().value = false })

function canvas() {
  const screen = ref<Dashboard>({ id: crypto.randomUUID(), name: 'Reopened', widgets: [] })
  const workspace = ref<Workspace>({ id: crypto.randomUUID(), name: 'Workspace', dashboards: [screen.value], activeDashboardId: screen.value.id })
  const ctx: DeployOpsCtx = {
    getDashboard: () => screen.value, snapshot: vi.fn(), placeOnScreen: () => ({ fx: 0, fy: 0, fw: 0.5, fh: 0.5 }),
    avoidTinySlot: () => false, workspaces: ref([workspace.value]), dashboards: ref([screen.value]), activeWorkspace: computed(() => workspace.value),
    activeWorkspaceId: ref(workspace.value.id), activeDashboard: computed(() => screen.value), activeScreenIdFor: () => screen.value.id,
    setActiveWorkspace: vi.fn(), focusWidget: vi.fn(), isGesturing: () => false,
    recycleAndArchive: vi.fn(async () => {}), copyThumbnailTo: vi.fn(async () => {})
  }
  return { screen, ops: createDeployOps(ctx) }
}
async function fixture() {
  const id = crypto.randomUUID()
  const version = await addVersion(id, { code: 'export async function render(ctx) {}', prompt: 'Shared tasks' })
  await setWidgetState(id, { privateBeforeSharing: 'must stay private' })
  await putWidgetDataItem({ widgetId: id, key: 'old-private-task', value: 'stale', updatedAt: 1 })
  const binding = { id: 'session-' + id, sourceWidgetId: id, ownerId: 'owner-a' }
  hooks.capture.mockResolvedValue(binding)
  hooks.validate.mockResolvedValue({ widgetId: id })
  return { id, version, binding }
}

describe('owned shared widget close and restore', () => {
  it('replaces an old private archive with a session pointer and keeps the source head available', async () => {
    const { id, version, binding } = await fixture()
    await saveToLibrary({ title: 'Old archive', versions: [version], activeVersionId: version.id, sourceWidgetId: id,
      runtimeData: { state: { stale: true }, items: [] } })
    await useWidgetLibrary().archiveWidget({ id, title: 'Shared tasks' })
    const entries = (await getLibrary()).filter(entry => entry.sourceWidgetId === id)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ dataSession: binding, resumeSource: true })
    expect(entries[0]).not.toHaveProperty('runtimeData')
    expect(await getWidgetRecord(id)).toBeDefined()
    expect(hooks.privateData).not.toHaveBeenCalled()
    const published = publishWidgetArtifact({ ...entries[0]!, kind: 'widget' })!
    expect(published).not.toHaveProperty('dataSession')
    expect(published).not.toHaveProperty('resumeSource')
  })

  it('reopens the same shared source and focuses it on a repeated restore without writing private data', async () => {
    const { id, binding } = await fixture()
    await useWidgetLibrary().archiveWidget({ id, title: 'Shared tasks' })
    const entry = (await getLibrary()).find(item => item.sourceWidgetId === id)!
    const { screen, ops } = canvas()
    await ops.deployFromLibrary(entry)
    await ops.deployFromLibrary(entry)
    expect(screen.value.widgets.map(widget => widget.id)).toEqual([id])
    expect(hooks.validate).toHaveBeenCalledWith(binding, expect.any(Array))
    expect(await getWidgetState(id)).toEqual({ privateBeforeSharing: 'must stay private' })
    expect(hooks.privateData).not.toHaveBeenCalled()
  })

  it('revalidates the shared association on undo even when the retained source head already exists', async () => {
    const { id, binding } = await fixture()
    const bin = useRecycleBin()
    await bin.recycleAndArchive({ id, title: 'Shared tasks' })
    const { screen } = canvas()
    screen.value.widgets.push({ id, title: 'Shared tasks', fx: 0, fy: 0, fw: 0.5, fh: 0.5 })
    const layout = { workspaces: [{ id: 'workspace', name: 'Workspace', dashboards: [screen.value], activeDashboardId: screen.value.id }], activeWorkspaceId: 'workspace' }
    await bin.restoreMissingRecords(layout)
    expect(hooks.validate).toHaveBeenCalledWith(binding, expect.any(Array))
    expect(hooks.privateData).not.toHaveBeenCalled()
    hooks.validate.mockRejectedValueOnce(new Error('access_revoked'))
    await expect(bin.restoreMissingRecords(layout)).rejects.toThrow('access_revoked')
    expect(await getWidgetState(id)).toEqual({ privateBeforeSharing: 'must stay private' })
  })

  it('blocks an unavailable shared session without creating a private recovery copy', async () => {
    const { id } = await fixture()
    await useWidgetLibrary().archiveWidget({ id, title: 'Shared tasks' })
    const entry = (await getLibrary()).find(item => item.sourceWidgetId === id)!
    hooks.validate.mockRejectedValueOnce(new Error('Shared access ended'))
    const { screen, ops } = canvas()
    await expect(ops.deployFromLibrary(entry)).rejects.toThrow('Shared access ended')
    expect(screen.value.widgets).toEqual([])
    expect(await getWidgetRecord(id)).toBeDefined()
  })

  it('stores shared associations outside the code-only screen payload during an automatic screen close', async () => {
    const { id, binding } = await fixture()
    const screen: Dashboard = { id: crypto.randomUUID(), name: 'Shared screen', widgets: [{ id, title: 'Shared tasks', fx: 0, fy: 0, fw: 1, fh: 1 }] }
    const saved = (await useScreenLibrary().saveScreen(screen, { resumeSources: true }))!
    expect(saved.resumeSources).toEqual([{ ref: id, sourceWidgetId: id, dataSession: binding }])
    expect(saved.resumeSources![0]).not.toHaveProperty('runtimeData')
    expect(saved.screen).not.toHaveProperty('resumeSources')
    expect(saved.screen.widgets[0]).not.toHaveProperty('dataSession')
    expect(hooks.privateData).not.toHaveBeenCalled()
  })
})
