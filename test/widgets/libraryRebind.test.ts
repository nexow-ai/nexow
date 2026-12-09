// Putting a library card back on a screen must not grow a second card for the
// same widget: the entry follows the new instance. An explicit Duplicate, and a
// pinned (frozen) entry, stay independent.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { getLibrary, saveToLibrary, type LibraryEntry } from '~/widgets/db'
import { createDeployOps, type DeployOpsCtx } from '~/widgets/dashboards/deployOps'
import { setStorageMode } from '~/sync/mode'
import type { Dashboard, Workspace } from '~/widgets/dashboards/types'
import { reboundLibraryEntry } from '~/widgets/db/libraryMerge'

function screenOps() {
  const screen = ref<Dashboard>({ id: 'rebind-screen', name: 'Screen', widgets: [] })
  const workspace = ref<Workspace>({ id: 'rebind-space', name: 'Workspace', dashboards: [screen.value], activeDashboardId: screen.value.id })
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

async function savedEntry(title: string, extra: Partial<LibraryEntry> = {}): Promise<LibraryEntry> {
  const saved = await saveToLibrary({
    title,
    versions: [{ id: `${title}-v`, prompt: title, code: 'export async function render(ctx) {}', createdAt: 1 }],
    activeVersionId: `${title}-v`,
    sourceWidgetId: `${title}-gone`
  })
  return { ...saved!, ...extra }
}

beforeEach(() => {
  setSyncSession({} as SupabaseClient, ref({ sub: 'owner-a' }))
  setStorageMode('local')
})

describe('putting a library card back on a screen', () => {
  it('binds the entry to the new instance instead of leaving it orphaned', async () => {
    const entry = await savedEntry('rebind-add')
    const { screen, ops } = screenOps()
    const placed = await ops.deployFromLibrary(entry)
    expect(placed).toBe(screen.value.widgets[0]!.id)
    const after = (await getLibrary()).find((e) => e.id === entry.id)!
    expect(after.sourceWidgetId).toBe(placed)
  })

  it('keeps an explicit duplicate independent of the card', async () => {
    const entry = await savedEntry('rebind-duplicate')
    const { ops } = screenOps()
    await ops.deployFromLibrary(entry, undefined, { duplicate: true })
    expect((await getLibrary()).find((e) => e.id === entry.id)!.sourceWidgetId).toBe('rebind-duplicate-gone')
  })

  it('leaves a pinned (frozen) entry a template', async () => {
    const entry = await savedEntry('rebind-pinned', { pinned: true })
    const { ops } = screenOps()
    await ops.deployFromLibrary(entry)
    expect((await getLibrary()).find((e) => e.id === entry.id)!.sourceWidgetId).toBe('rebind-pinned-gone')
  })
})

describe('reboundLibraryEntry', () => {
  it('moves the entry to the new instance and drops the old resume bindings', () => {
    const next = reboundLibraryEntry(
      { id: 'e', title: 'T', versions: [], activeVersionId: null, createdAt: 1, updatedAt: 1, sourceWidgetId: 'old', resumeSource: true, dataSession: {} as never },
      'new'
    )
    expect(next.sourceWidgetId).toBe('new')
    expect(next).not.toHaveProperty('resumeSource')
    expect(next).not.toHaveProperty('dataSession')
  })
})

describe('deleting a closed widget from the library', () => {
  it('takes its retained source record with it, so orphan recovery cannot bring it back', async () => {
    const { addVersion, getWidgetRecord } = await import('~/widgets/db')
    const { useWidgetLibrary } = await import('~/composables/library/useWidgetLibrary')
    const sourceId = 'closed-source-delete'
    await addVersion(sourceId, { prompt: 'Draft', code: 'export async function render(ctx) {}' })
    const lib = useWidgetLibrary()
    await lib.archiveWidget({ id: sourceId, title: 'Closed' })
    await lib.loadLibrary()
    const entry = lib.library.value.find((e) => e.sourceWidgetId === sourceId)!
    expect(await getWidgetRecord(sourceId)).toBeDefined()
    await lib.removeFromLibrary(entry.id, { dropClosedSource: true })
    expect(await getWidgetRecord(sourceId)).toBeUndefined()
    await lib.recoverOrphans([])
    await lib.loadLibrary()
    expect(lib.library.value.some((e) => e.sourceWidgetId === sourceId)).toBe(false)
  })
})
