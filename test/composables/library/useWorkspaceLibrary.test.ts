import { describe, it, expect } from 'vitest'
import { useWorkspaceLibrary } from '~/composables/library/useWorkspaceLibrary'
import { addVersion, type WidgetMeta } from '~/widgets/db'
import type { Dashboard, Widget, Workspace } from '~/composables/widgets/useDashboards'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'

// The workspace-shaped twin of useScreenLibrary: one entry holds SEVERAL saved
// screens. Capture is per-screen, so the interesting behaviour is what a
// workspace does with its empty screens — they are dropped, and a workspace where
// every screen is empty is not saved at all.
//
// Runs against the real widget DB (fake-indexeddb), like useGroupLibrary's suite.
let n = 0
const uniq = (p: string) => `${p}-${n++}-${Math.round(performance.now())}`

function widget(id: string, over: Partial<Widget> = {}): Widget {
  return { id, fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'W', ...over }
}

function dashboard(name: string, widgets: Widget[]): Dashboard {
  return { id: uniq('d'), name, widgets }
}

function workspace(name: string, dashboards: Dashboard[], icon?: string): Workspace {
  return {
    id: uniq('ws'),
    name,
    dashboards,
    activeDashboardId: dashboards[0]?.id ?? '',
    ...(icon ? { icon } : {})
  }
}

function payload(title: string): ScreenPayload {
  return { title, widgets: [], groups: [], links: [] }
}

const ORIGIN: AssetOrigin = {
  kind: 'workspace',
  assetId: 'a1',
  rootId: 'r1',
  version: 3,
  authorId: 'u1',
  authorUsername: 'ada',
  originAuthorUsername: 'ada',
  installedAt: '2026-08-01T00:00:00.000Z'
}
const META: WidgetMeta = { description: 'A saved workspace', category: 'markets', tags: ['desk'] }

/** A widget id with generated code behind it, so capture keeps its screen. */
async function builtWidget(): Promise<string> {
  const id = uniq('w')
  await addVersion(id, { prompt: 'p', code: 'export function render(){}' })
  return id
}

describe('useWorkspaceLibrary', () => {
  it('captures every runnable screen under one entry, keeping the rail icon', async () => {
    const lib = useWorkspaceLibrary()
    const name = uniq('desk')

    const entry = await lib.saveWorkspace(workspace(name, [
      dashboard('Markets', [widget(await builtWidget())]),
      dashboard('Ops', [widget(await builtWidget())])
    ], '📈'))

    expect(entry).toBeTruthy()
    expect(entry!.title).toBe(name)
    expect(entry!.icon).toBe('📈')
    expect(entry!.screens).toHaveLength(2)
    expect(lib.workspaceLibrary.value.some(e => e.id === entry!.id)).toBe(true)
  })

  // A screen with nothing runnable on it contributes nothing to install, so it
  // is left out rather than shipped as a blank tab.
  it('drops the empty screens and keeps the rest', async () => {
    const lib = useWorkspaceLibrary()

    const entry = await lib.saveWorkspace(workspace(uniq('mixed'), [
      dashboard('Kept', [widget(await builtWidget())]),
      dashboard('Blank', [widget(uniq('never-built'))]),
      dashboard('AlsoBlank', [])
    ]))

    expect(entry!.screens).toHaveLength(1)
    expect(entry!.screens[0]!.title).toBe('Kept')
  })

  it('refuses a workspace where no screen has anything on it', async () => {
    const lib = useWorkspaceLibrary()
    const name = uniq('hollow')

    const entry = await lib.saveWorkspace(workspace(name, [
      dashboard('A', [widget(uniq('never-built'))]),
      dashboard('B', [])
    ]))

    expect(entry).toBeNull()
    expect(lib.workspaceLibrary.value.some(e => e.title === name)).toBe(false)
  })

  it('stores an already-built payload (a marketplace install)', async () => {
    const lib = useWorkspaceLibrary()
    const title = uniq('installed')

    const entry = await lib.addWorkspaceEntry({
      title,
      icon: '🧰',
      screens: [payload('One'), payload('Two')],
      meta: META,
      origin: ORIGIN
    })

    expect(entry).toMatchObject({ title, icon: '🧰' })
    expect(entry.screens).toHaveLength(2)
    expect(lib.workspaceLibrary.value.some(e => e.id === entry.id)).toBe(true)
  })

  it('renames an entry in both the store and the live list', async () => {
    const lib = useWorkspaceLibrary()
    const entry = await lib.addWorkspaceEntry({ title: uniq('before'), screens: [payload('S')] })

    await lib.renameWorkspaceEntry(entry.id, '  Renamed  ')
    expect(lib.workspaceLibrary.value.find(e => e.id === entry.id)?.title).toBe('Renamed')

    await lib.loadWorkspaceLibrary()
    expect(lib.workspaceLibrary.value.find(e => e.id === entry.id)?.title).toBe('Renamed')
  })

  // A blank rename is a cancelled inline edit, not a request to erase the name.
  it('ignores a blank rename', async () => {
    const lib = useWorkspaceLibrary()
    const title = uniq('keepme')
    const entry = await lib.addWorkspaceEntry({ title, screens: [payload('S')] })

    await lib.renameWorkspaceEntry(entry.id, '   ')
    expect(lib.workspaceLibrary.value.find(e => e.id === entry.id)?.title).toBe(title)
  })

  // Origin is what makes a REpublish an update of the same asset rather than a
  // second listing, so it has to survive a reload.
  it('stamps the publish origin and persists it', async () => {
    const lib = useWorkspaceLibrary()
    const entry = await lib.addWorkspaceEntry({ title: uniq('published'), screens: [payload('S')] })

    await lib.stampWorkspaceOrigin(entry.id, ORIGIN, META)
    expect(lib.workspaceLibrary.value.find(e => e.id === entry.id)?.origin).toEqual(ORIGIN)

    await lib.loadWorkspaceLibrary()
    const reloaded = lib.workspaceLibrary.value.find(e => e.id === entry.id)
    expect(reloaded?.origin).toEqual(ORIGIN)
    expect(reloaded?.meta).toEqual(META)
  })

  it('stamping without meta leaves the existing meta alone', async () => {
    const lib = useWorkspaceLibrary()
    const entry = await lib.addWorkspaceEntry({ title: uniq('meta'), screens: [payload('S')], meta: META })

    await lib.stampWorkspaceOrigin(entry.id, ORIGIN)
    await lib.loadWorkspaceLibrary()
    expect(lib.workspaceLibrary.value.find(e => e.id === entry.id)?.meta).toEqual(META)
  })

  it('removes an entry from the store and the live list', async () => {
    const lib = useWorkspaceLibrary()
    const entry = await lib.addWorkspaceEntry({ title: uniq('doomed'), screens: [payload('S')] })

    await lib.removeWorkspaceEntry(entry.id)
    expect(lib.workspaceLibrary.value.some(e => e.id === entry.id)).toBe(false)

    await lib.loadWorkspaceLibrary()
    expect(lib.workspaceLibrary.value.some(e => e.id === entry.id)).toBe(false)
  })

  it('removing an unknown id leaves the list alone', async () => {
    const lib = useWorkspaceLibrary()
    await lib.loadWorkspaceLibrary()
    const before = lib.workspaceLibrary.value.length

    await lib.removeWorkspaceEntry('not-an-entry')
    expect(lib.workspaceLibrary.value).toHaveLength(before)
  })

  it('shares one list across composable instances', async () => {
    const entry = await useWorkspaceLibrary().addWorkspaceEntry({
      title: uniq('shared'),
      screens: [payload('S')]
    })
    expect(useWorkspaceLibrary().workspaceLibrary.value.some(e => e.id === entry.id)).toBe(true)
  })
})
