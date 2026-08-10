// Seeding the built-in examples onto a new account.
//
// What is pinned here is everything that would be invisible until it hurt someone:
//
//   - the pack lands as its OWN workspace and does not touch the active one, so the
//     onboarding send-off still puts its prefilled box on the user's empty screen;
//   - each example keeps its conversation and its marketplace stamps, because a seeded
//     copy that arrives anonymous makes the user who improves it start a rival lineage
//     instead of continuing the official one;
//   - it happens ONCE per account, and never on a canvas somebody has already used —
//     ten boxes arriving on your work is vandalism, not a welcome;
//   - asking for it explicitly (Settings → General) overrides both gates, because they
//     asked.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { createWidgetRecord, setWidgetChat } from '~/widgets/db'
import { useStarterPack } from '~/composables/account/useStarterPack'
import { useDashboards } from '~/composables/widgets/useDashboards'
import type { StarterScreen } from '~/onboarding/starterPack'

const { rowsResult } = vi.hoisted(() => ({
  rowsResult: { value: null as { data: unknown } | null }
}))

// The composable names the workspace and its screens through i18n, which is only
// callable from a component setup — so it is stubbed to echo the key. The names are
// not what this file is about; where the widgets land is.
mockNuxtImport('useI18n', () => () => ({ t: (key: string) => key }))

// A chainable stand-in for the registry read. `null` makes it throw, which is the
// offline path: the bundled asset ids are used and seeding still happens.
mockNuxtImport('useSupabaseClient', () => () => ({
  from: () => {
    if (!rowsResult.value) throw new Error('offline')
    const chain = { select: () => chain, eq: () => chain, then: (fn: (v: unknown) => void) => fn(rowsResult.value) }
    return chain
  }
}))

vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  createWidgetRecord: vi.fn(async () => {}),
  setWidgetChat: vi.fn(async () => {})
}))

const { screensSpy } = vi.hoisted(() => ({ screensSpy: vi.fn() }))

vi.mock('~/onboarding/starterPackFiles', () => ({
  starterScreens: (rows: unknown) => {
    screensSpy(rows)
    return pack
  },
  starterWorkspaceIcon: () => '✨'
}))

const mockedCreate = vi.mocked(createWidgetRecord)
const mockedChat = vi.mocked(setWidgetChat)

function widget(slug: string, fx: number, withChat = true): StarterScreen['widgets'][number] {
  return {
    slug,
    placement: { slug, fx, fy: 0, fw: 0.5, fh: 1 },
    asset: { id: `asset-${slug}`, rootId: `root-${slug}`, version: 2, authorUsername: 'nexow' },
    artifact: {
      kind: 'widget',
      title: `Title ${slug}`,
      activeVersionId: 'v1',
      versions: [{ id: 'v1', prompt: 'make it', code: 'export function render(){}', createdAt: 1 }],
      scope: { versions: 'all', chat: true },
      lineage: { id: `lineage-${slug}`, createdAt: 1, originAuthorUsername: 'nexow' },
      ...(withChat
        ? { chat: [{ role: 'user' as const, content: 'make it', versionId: 'v1' }] }
        : {})
    }
  }
}

let pack: StarterScreen[] = []

describe('useStarterPack', () => {
  beforeEach(() => {
    mockedCreate.mockClear()
    mockedChat.mockClear()
    screensSpy.mockClear()
    rowsResult.value = null
    pack = [
      { key: 'liveWorld', widgets: [widget('a', 0), widget('b', 0.5)] },
      { key: 'markets', widgets: [widget('c', 0, false)] }
    ]
    // Fresh layout + fresh flag for every case.
    const dashboards = useDashboards()
    dashboards.reloadFromStorage()
    useStarterPack().seeded.value = false
  })

  it('adds one Examples workspace without taking the active one', async () => {
    const dashboards = useDashboards()
    const before = dashboards.activeWorkspaceId.value
    const count = dashboards.workspaces.value.length

    const id = await useStarterPack().seedStarterPack()

    expect(id).toBeTruthy()
    expect(dashboards.workspaces.value).toHaveLength(count + 1)
    // The user stays where they were: the examples are one click away, not in the way.
    expect(dashboards.activeWorkspaceId.value).toBe(before)

    const workspace = dashboards.workspaces.value.find((w) => w.id === id)!
    expect(workspace.icon).toBe('✨')
    expect(workspace.dashboards).toHaveLength(2)
    expect(workspace.dashboards[0]!.widgets.map((w) => w.title)).toEqual(['Title a', 'Title b'])
    // Laid out by hand in the manifest — the canvas must not re-tile it.
    expect(workspace.dashboards[0]!.handArranged).toBe(true)
    expect(workspace.dashboards[0]!.widgets[1]).toMatchObject({ fx: 0.5, fy: 0, fw: 0.5, fh: 1 })
  })

  it('writes every example with its conversation and its marketplace stamps', async () => {
    await useStarterPack().seedStarterPack()

    expect(mockedCreate).toHaveBeenCalledTimes(3)
    const [, versions, activeVersionId, , lineage, , origin] = mockedCreate.mock.calls[0]!
    expect(versions).toHaveLength(1)
    expect(activeVersionId).toBe('v1')
    // The copy is the same widget somewhere else: same lineage id, plus how it arrived.
    expect(lineage).toMatchObject({
      id: 'lineage-a',
      installedFrom: { source: 'marketplace', assetId: 'asset-a', rootAssetId: 'root-a', assetVersion: 2 }
    })
    // And the origin, so archiving + republishing it continues that publication chain.
    expect(origin).toMatchObject({ kind: 'widget', assetId: 'asset-a', rootId: 'root-a', version: 2 })

    // Only the two examples that were published with a thread get one.
    expect(mockedChat).toHaveBeenCalledTimes(2)
    expect(mockedChat.mock.calls[0]![1][0]).toMatchObject({ role: 'user', content: 'make it' })
  })

  it('hands the pack this database\'s asset ids when the registry answers', async () => {
    // Bundled ids are production's; a dev project published its own copies under
    // different ones, and stamping a user there with a dangling id would quietly
    // break "where did this come from" (resolveAsset does the swap — see
    // test/onboarding/starterPack.test.ts).
    rowsResult.value = { data: [{ slug: 'a', asset_id: 'dev-a', root_id: 'dev-root-a', version: 1 }] }

    await useStarterPack().seedStarterPack()

    const rows = screensSpy.mock.calls.at(-1)![0] as Map<string, { asset_id: string }>
    expect(rows.get('a')).toMatchObject({ asset_id: 'dev-a', root_id: 'dev-root-a' })
  })

  it('still seeds when the registry cannot be read', async () => {
    rowsResult.value = null // the read throws

    expect(await useStarterPack().seedStarterPack()).toBeTruthy()
    // No rows: the bundled ids are the best answer available, and seeding matters
    // more than the precision of the stamp.
    expect(screensSpy.mock.calls.at(-1)![0]).toBeUndefined()
  })

  it('seeds once per account', async () => {
    const starter = useStarterPack()
    expect(await starter.seedStarterPack()).toBeTruthy()
    expect(starter.seeded.value).toBe(true)
    expect(await starter.seedStarterPack()).toBeNull()
    expect(mockedCreate).toHaveBeenCalledTimes(3)
  })

  it('refuses a canvas that has already been used', async () => {
    const dashboards = useDashboards()
    dashboards.addWidget(dashboards.activeDashboard.value!.id)

    expect(await useStarterPack().seedStarterPack()).toBeNull()
    expect(mockedCreate).not.toHaveBeenCalled()
  })

  it('adds them anyway when the user asks for them', async () => {
    const dashboards = useDashboards()
    dashboards.addWidget(dashboards.activeDashboard.value!.id)
    const starter = useStarterPack()
    starter.seeded.value = true

    const id = await starter.seedStarterPack({ force: true })

    expect(id).toBeTruthy()
    expect(dashboards.workspaces.value.find((w) => w.id === id)).toBeTruthy()
  })

  it('adds nothing when the pack is empty', async () => {
    pack = []
    const dashboards = useDashboards()
    const count = dashboards.workspaces.value.length

    expect(await useStarterPack().seedStarterPack()).toBeNull()
    expect(dashboards.workspaces.value).toHaveLength(count)
  })
})
