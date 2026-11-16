import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import * as widgetDb from '~/widgets/db'
import { setSyncSession } from '~/sync/session'
import {
  addVersion, getLibrary, getWidgetRecord, getWidgetState, listWidgetData,
  putWidgetDataItem, setWidgetState, type LibraryEntry, type WidgetRuntimeData
} from '~/widgets/db'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { createDeployOps, type DeployOpsCtx } from '~/widgets/dashboards/deployOps'
import { setStorageMode } from '~/sync/mode'
import type { Dashboard, Workspace } from '~/widgets/dashboards/types'
import { applyLibraryHistoryPatch } from '~/widgets/db/libraryMerge'
import { libraryInputFromArtifact, publishWidgetArtifact } from '~/utils/community/widgetArtifact'
import { WidgetJournal } from '~/widgets/mobilePersistence/journal'
import { indexedDbJournalStorage, closeJournalStorage } from '~/widgets/mobilePersistence/indexedDb'

// Association/RLS behavior is exercised by archiveBinding and shared archive
// tests. This suite isolates the actual private journal/archive storage path.
vi.mock('~/widgets/dataCollab/archiveBinding', async importOriginal => ({
  ...await importOriginal<typeof import('~/widgets/dataCollab/archiveBinding')>(),
  captureWidgetDataArchiveBinding: vi.fn(async () => null),
  assertWidgetUsesPrivateData: vi.fn(async () => {}),
  validateWidgetDataArchiveRestore: vi.fn()
}))

function screenOps() {
  const screen = ref<Dashboard>({ id: 'restore-screen', name: 'Restored', widgets: [] })
  const workspace = ref<Workspace>({ id: 'restore-space', name: 'Workspace', dashboards: [screen.value], activeDashboardId: screen.value.id })
  const ctx: DeployOpsCtx = {
    getDashboard: () => screen.value, snapshot: vi.fn(),
    placeOnScreen: () => ({ fx: 0, fy: 0, fw: 0.5, fh: 0.5 }),
    avoidTinySlot: () => false, workspaces: ref([workspace.value]), dashboards: ref([screen.value]),
    activeWorkspace: computed(() => workspace.value), activeWorkspaceId: ref(workspace.value.id),
    activeDashboard: computed(() => screen.value), activeScreenIdFor: () => screen.value.id,
    setActiveWorkspace: vi.fn(), focusWidget: vi.fn(), isGesturing: () => false,
    recycleAndArchive: vi.fn(async () => {}), copyThumbnailTo: vi.fn(async () => {})
  }
  return { screen, ops: createDeployOps(ctx) }
}

const runtimeData: WidgetRuntimeData = {
  state: { schemaVersion: 2, draft: 'My input', enabled: false, progress: 0, timer: { endAt: 1_900_000_000_000 } },
  items: [{ key: 'todo:stable', value: { text: 'Keep me', done: true }, updatedAt: 123 }]
}
const account = ref<{ sub: string } | null>({ sub: 'owner-a' })
beforeEach(() => {
  // The Nuxt auth plugin replaces the module-time session during environment
  // boot, so bind the account used by this test after that initialization.
  setSyncSession({} as SupabaseClient, account)
  setStorageMode('local')
})
afterEach(async () => {
  account.value = { sub: 'owner-a' }
  setStorageMode('local')
  vi.restoreAllMocks()
  await closeJournalStorage()
})

describe('private widget archive data', () => {
  it('survives close → library → original instance with inputs, tasks, settings, progress and deadline intact', async () => {
    const sourceId = 'owner-runtime-roundtrip'
    await addVersion(sourceId, { prompt: 'Tasks and timer', code: 'export async function render(ctx) {}' })
    await setWidgetState(sourceId, runtimeData.state)
    await putWidgetDataItem({ ...runtimeData.items[0]!, widgetId: sourceId })
    await useWidgetLibrary().archiveWidget({ id: sourceId, title: 'My widget' })
    // A close keeps the original source available for another device's delayed
    // journal and reopens that current source instead of cloning stale data.
    expect(await getWidgetRecord(sourceId)).toBeDefined()
    expect(await listWidgetData(sourceId)).toEqual([{ ...runtimeData.items[0]!, widgetId: sourceId }])
    const entry = (await getLibrary()).find(item => item.sourceWidgetId === sourceId)!
    expect(entry.runtimeData).toEqual(runtimeData)
    const { screen, ops } = screenOps()
    await ops.deployFromLibrary(entry)
    const restoredId = screen.value.widgets[0]!.id
    expect(restoredId).toBe(sourceId)
    expect(await getWidgetState(restoredId)).toEqual(runtimeData.state)
    expect(await listWidgetData(restoredId)).toEqual([{ ...runtimeData.items[0]!, widgetId: restoredId }])
    await putWidgetDataItem({ ...runtimeData.items[0]!, value: { text: 'Changed copy', done: false }, widgetId: restoredId })
    expect((await getLibrary()).find(item => item.id === entry.id)!.runtimeData).toEqual(runtimeData)
  })

  it('does not hydrate a public artifact with private runtime data even if extra fields arrive', async () => {
    const entry: LibraryEntry = {
      id: 'private-entry', title: 'Tasks', versions: [{ id: 'v', code: 'export async function render(ctx) {}', prompt: 'Tasks', createdAt: 1 }],
      activeVersionId: 'v', createdAt: 1, updatedAt: 1, sourceWidgetId: 'private-owner', runtimeData
    }
    const wire = publishWidgetArtifact({ ...entry, kind: 'widget' })!
    expect(wire).not.toHaveProperty('runtimeData')
    expect(wire).not.toHaveProperty('sourceWidgetId')
    expect(libraryInputFromArtifact(wire)).not.toHaveProperty('runtimeData')
    const { screen, ops } = screenOps()
    const artifactWithExtraPrivateFields = { ...entry, runtimeData }
    await ops.deployWidgetArtifact(artifactWithExtraPrivateFields)
    expect(await getWidgetState(screen.value.widgets[0]!.id)).toEqual({})
    expect(await listWidgetData(screen.value.widgets[0]!.id)).toEqual([])
  })

  it('archives the canonical journal after its frame is gone even while the cloud cache still contains older inputs', async () => {
    setStorageMode('cloud')
    const sourceId = 'cloud-journal-archive'
    await addVersion(sourceId, { prompt: 'Tasks and timer', code: 'export async function render(ctx) {}' })
    await setWidgetState(sourceId, { draft: 'stale cache' })
    await putWidgetDataItem({ widgetId: sourceId, key: 'deleted-task', value: { text: 'stale task' }, updatedAt: 1 })
    const journal = new WidgetJournal(indexedDbJournalStorage, 'owner-a', sourceId, () => 456)
    await journal.seed({ documents: {
      state: { value: { draft: 'last accepted input', enabled: false }, deleted: false, revision: 'state-r1' },
      'store:deleted-task': { value: null, deleted: true, revision: 'task-r2' },
      'store:kept-task': { value: { text: 'latest task', done: true }, deleted: false, revision: 'task-r1' }
    } })
    // This edit is locally durable but has not reached either the network or
    // realtime cache. No live bridge remains to supply an in-memory snapshot.
    await journal.stage('state', value => ({ ...value as object, draft: 'offline final input' }))
    await useWidgetLibrary().archiveWidget({ id: sourceId, title: 'My cloud widget' })
    const archived = (await getLibrary()).find(item => item.sourceWidgetId === sourceId)!
    expect(archived.runtimeData).toEqual({
      state: { draft: 'offline final input', enabled: false },
      items: [{ key: 'kept-task', value: { text: 'latest task', done: true }, updatedAt: 456 }]
    })
    expect(await getWidgetRecord(sourceId)).toBeDefined()
  })

  it('reopens the original current data after another device edits it, instead of overwriting it with its older archive', async () => {
    const sourceId = 'archive-with-later-mobile-input'
    await addVersion(sourceId, { prompt: 'Notes', code: 'export async function render(ctx) {}' })
    await setWidgetState(sourceId, { draft: 'archived input' })
    await useWidgetLibrary().archiveWidget({ id: sourceId, title: 'Notes' })
    const entry = (await getLibrary()).find(item => item.sourceWidgetId === sourceId)!
    await setWidgetState(sourceId, { draft: 'newer mobile input', progress: 9 })
    await putWidgetDataItem({ widgetId: sourceId, key: 'task', value: { text: 'created after close' }, updatedAt: 789 })
    const { screen, ops } = screenOps()
    await ops.deployFromLibrary(entry)
    expect(screen.value.widgets[0]!.id).toBe(sourceId)
    expect(await getWidgetState(sourceId)).toEqual({ draft: 'newer mobile input', progress: 9 })
    expect((await listWidgetData(sourceId))[0]!.value).toEqual({ text: 'created after close' })
    expect(entry.runtimeData!.state).toEqual({ draft: 'archived input' })
    await ops.deployFromLibrary(entry)
    expect(screen.value.widgets).toHaveLength(1)
  })

  it('uses an independent recovery copy only after the original private source was truly deleted', async () => {
    const sourceId = 'deleted-archived-source'
    await addVersion(sourceId, { prompt: 'Notes', code: 'export async function render(ctx) {}' })
    await setWidgetState(sourceId, runtimeData.state)
    await putWidgetDataItem({ ...runtimeData.items[0]!, widgetId: sourceId })
    await useWidgetLibrary().archiveWidget({ id: sourceId, title: 'Notes' })
    const entry = (await getLibrary()).find(item => item.sourceWidgetId === sourceId)!
    await widgetDb.deleteWidgetRecord(sourceId)
    const { screen, ops } = screenOps()
    await ops.deployFromLibrary(entry)
    expect(screen.value.widgets[0]!.id).not.toBe(sourceId)
    expect(await getWidgetState(screen.value.widgets[0]!.id)).toEqual(runtimeData.state)
  })

  it('refreshes same-source runtime snapshots including deletion but never merges another instance’s private data', () => {
    const entry: LibraryEntry = {
      id: 'private-entry', title: 'Tasks', versions: [], activeVersionId: null,
      createdAt: 1, updatedAt: 1, sourceWidgetId: 'one', runtimeData
    }
    const cleared: WidgetRuntimeData = { state: { draft: '', enabled: false }, items: [] }
    expect(applyLibraryHistoryPatch(entry, { sourceWidgetId: 'two', runtimeData: cleared })).toBeNull()
    expect(applyLibraryHistoryPatch(entry, { runtimeData: cleared })).toBeNull()
    const updated = applyLibraryHistoryPatch(entry, { sourceWidgetId: 'one', runtimeData: cleared })!
    expect(updated.runtimeData).toEqual(cleared)
    expect(entry.runtimeData).toEqual(runtimeData)
    cleared.state.draft = 'Later mutation'
    expect(updated.runtimeData!.state.draft).toBe('')
  })

  it('does not restore private data after the account changes during record creation, including A → B → A', async () => {
    let finish!: () => void
    vi.spyOn(widgetDb, 'createWidgetRecord').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const stateWrite = vi.spyOn(widgetDb, 'setWidgetState')
    const itemWrite = vi.spyOn(widgetDb, 'putWidgetDataItem')
    const { screen, ops } = screenOps()
    const restore = ops.deployFromLibrary({
      id: 'delayed-entry', title: 'Private', versions: [{ id: 'v', code: 'CODE', prompt: '', createdAt: 1 }],
      activeVersionId: 'v', createdAt: 1, updatedAt: 1, runtimeData
    })
    const rejected = expect(restore).rejects.toThrow('account or storage mode changed')
    expect(finish).toBeTypeOf('function')
    account.value = { sub: 'owner-b' }
    account.value = { sub: 'owner-a' }
    finish()
    await rejected
    expect(stateWrite).not.toHaveBeenCalled()
    expect(itemWrite).not.toHaveBeenCalled()
    expect(screen.value.widgets).toEqual([])
  })

})
