// Seeding the built-in examples the user picked onto their account.
//
// What is pinned here is everything that would be invisible until it hurt someone:
//
//   - the picks become ONE screen per category, in catalogue order, named after the
//     category, tiled to the examples that actually loaded — and only the picked
//     categories' examples are loaded at all;
//   - the pack lands as its OWN workspace and does not touch the active one (the
//     caller decides whether to switch to it);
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
import { useExampleSeedProgress } from '~/composables/account/useExampleSeedProgress'
import { useDashboards } from '~/composables/widgets/useDashboards'
import type { StarterManifest, StarterScreen } from '~/onboarding/starterPack'
import { categoryById, DEFAULT_CATEGORY_IDS } from '~/onboarding/templateCategories'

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

// The save barrier, controllable: docs must be acknowledged BEFORE the layout is touched.
const { flushSpy, rejectedSpy } = vi.hoisted(() => ({
  flushSpy: vi.fn(async () => true),
  rejectedSpy: vi.fn(() => [] as unknown[])
}))
vi.mock('~/sync/outbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/outbox')>()),
  flushOutboxUntilEmpty: flushSpy,
  rejectedOutboxWrites: rejectedSpy
}))

const { screensSpy } = vi.hoisted(() => ({ screensSpy: vi.fn() }))

// Answers like the real loader: the screens of the manifest it was handed, minus any
// whose examples are missing (here: any category the fixture pack doesn't have).
vi.mock('~/onboarding/starterPackFiles', () => ({
  loadStarterScreens: async (manifest: StarterManifest, rows: unknown) => {
    screensSpy(manifest, rows)
    return pack.filter((screen) => manifest.screens.some((s) => s.key === screen.key))
  }
}))

/** Every category the seeder asked the loader for, in the order it asked. */
const requestedKeys = () =>
  screensSpy.mock.calls.flatMap(([manifest]) => (manifest as StarterManifest).screens.map((s) => s.key))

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
    flushSpy.mockReset().mockResolvedValue(true)
    rejectedSpy.mockReset().mockReturnValue([])
    rowsResult.value = null
    pack = [
      { key: 'trading', widgets: [widget('a', 0), widget('b', 0.5)] },
      { key: 'games', widgets: [widget('c', 0, false)] }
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
    // Each screen is named after its category (the stubbed t() echoes the key).
    expect(workspace.dashboards.map((d) => d.name)).toEqual([
      'account.templateCategories.trading.name',
      'account.templateCategories.games.name'
    ])
    expect(workspace.dashboards[0]!.widgets.map((w) => w.title)).toEqual(['Title a', 'Title b'])
    // Laid out deliberately — the canvas must not re-tile it.
    expect(workspace.dashboards[0]!.handArranged).toBe(true)
  })

  it('tiles each screen to the examples that actually loaded', async () => {
    const id = await useStarterPack().seedStarterPack()
    const [first, second] = useDashboards().workspaces.value.find((w) => w.id === id)!.dashboards
    // Two side by side, whatever the full category's grid would have been…
    expect(first!.widgets.map(({ fx, fy, fw, fh }) => ({ fx, fy, fw, fh }))).toEqual([
      { fx: 0, fy: 0, fw: 0.5, fh: 1 },
      { fx: 0.5, fy: 0, fw: 0.5, fh: 1 }
    ])
    // …and one alone fills its screen rather than leaving holes.
    expect(second!.widgets[0]).toMatchObject({ fx: 0, fy: 0, fw: 1, fh: 1 })
  })

  it('asks only for the picked categories, in catalogue order, one at a time', async () => {
    await useStarterPack().seedStarterPack({ categories: ['games', 'nope', 'trading', 'games'] })

    // Unknown ids dropped, duplicates collapsed, the catalogue decides the order —
    // and each category is its own load, so progress can move while it downloads.
    expect(screensSpy).toHaveBeenCalledTimes(2)
    expect(requestedKeys()).toEqual(['trading', 'games'])
    const games = screensSpy.mock.calls[1]![0] as StarterManifest
    expect(games.screens[0]!.widgets.map((w) => w.slug)).toEqual([...categoryById('games')!.slugs])
  })

  it('falls back to the default categories when none are named', async () => {
    await useStarterPack().seedStarterPack()
    expect(requestedKeys()).toEqual([...DEFAULT_CATEGORY_IDS])
  })

  it('skips a category none of whose examples could be read', async () => {
    const id = await useStarterPack().seedStarterPack({ categories: ['trading', 'health', 'games'] })
    const names = useDashboards().workspaces.value.find((w) => w.id === id)!.dashboards.map((d) => d.name)
    expect(names).toEqual(['account.templateCategories.trading.name', 'account.templateCategories.games.name'])
  })

  it('adds nothing for an empty pick', async () => {
    expect(await useStarterPack().seedStarterPack({ categories: [] })).toBeNull()
    expect(screensSpy).not.toHaveBeenCalled()
  })

  it('reports each category as it is done, skipped ones included', async () => {
    const progress: [number, number][] = []
    await useStarterPack().seedStarterPack({
      categories: ['trading', 'health', 'games'],
      onProgress: (done, total) => progress.push([done, total])
    })
    expect(progress).toEqual([[1, 3], [2, 3], [3, 3]])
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

    const rows = screensSpy.mock.calls.at(-1)![1] as Map<string, { asset_id: string }>
    expect(rows.get('a')).toMatchObject({ asset_id: 'dev-a', root_id: 'dev-root-a' })
  })

  it('still seeds when the registry cannot be read', async () => {
    rowsResult.value = null // the read throws

    expect(await useStarterPack().seedStarterPack()).toBeTruthy()
    // No rows: the bundled ids are the best answer available, and seeding matters
    // more than the precision of the stamp.
    expect(screensSpy.mock.calls.at(-1)![1]).toBeUndefined()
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
  describe('saving: docs first, layout last', () => {
    // A reopened app showed every example as an empty box because the layout (boxes and
    // titles) landed while the widget docs (code, versions, chat) never reached the server.
    it('waits for every widget doc to be acknowledged before the workspace appears', async () => {
      const dashboards = useDashboards()
      const count = dashboards.workspaces.value.length
      let seenAtBarrier = -1
      flushSpy.mockImplementationOnce(async () => {
        seenAtBarrier = dashboards.workspaces.value.length
        return true
      })

      const id = await useStarterPack().seedStarterPack({ force: true, categories: ['trading'] })

      expect(id).toBeTruthy()
      expect(flushSpy).toHaveBeenCalledTimes(1)
      expect(seenAtBarrier).toBe(count) // the layout had NOT been touched yet
      expect(dashboards.workspaces.value.length).toBe(count + 1)
    })

    it('adds nothing and fails loudly when the server refused the examples', async () => {
      const dashboards = useDashboards()
      const count = dashboards.workspaces.value.length
      flushSpy.mockResolvedValue(false)
      rejectedSpy.mockReturnValue([{ docId: 'w1' }])

      await expect(useStarterPack().seedStarterPack({ force: true, categories: ['trading'] })).rejects.toThrow(/could not be saved/)

      expect(dashboards.workspaces.value.length).toBe(count)
      expect(useStarterPack().seeded.value).toBe(false)
    })

    it('still adds the workspace when only offline, because the durable journal will deliver the docs', async () => {
      const dashboards = useDashboards()
      const count = dashboards.workspaces.value.length
      flushSpy.mockResolvedValue(false) // offline, nothing refused, journal healthy

      const id = await useStarterPack().seedStarterPack({ force: true, categories: ['trading'] })

      expect(id).toBeTruthy()
      expect(dashboards.workspaces.value.length).toBe(count + 1)
    })
  })

  describe('seedExampleWorkspaces', () => {
    it('adds one themed workspace per group as each is saved, never switching the active one', async () => {
      pack = [
        { key: 'predictions', widgets: [widget('a', 0), widget('b', 0.5)] },
        { key: 'journal', widgets: [widget('c', 0, false)] }
      ]
      const dashboards = useDashboards()
      const before = dashboards.activeWorkspaceId.value
      const count = dashboards.workspaces.value.length

      const { firstReady, done } = useStarterPack().seedExampleWorkspaces({ categories: ['journal', 'predictions'] })
      await firstReady
      // Workspaces land one at a time, docs flushed before the layout.
      expect(dashboards.workspaces.value.length).toBeGreaterThan(count)
      const ids = await done

      expect(ids).toHaveLength(2)
      expect(dashboards.workspaces.value).toHaveLength(count + 2)
      expect(dashboards.activeWorkspaceId.value).toBe(before)
      const added = dashboards.workspaces.value.slice(count)
      // Catalogue-theme order: crypto (predictions) before focus (journal).
      expect(added.map((w) => w.name)).toEqual([
        'account.starterPack.workspaces.crypto',
        'account.starterPack.workspaces.focus'
      ])
      expect(added[0]!.dashboards[0]!.handArranged).toBe(true)
      expect(flushSpy).toHaveBeenCalledTimes(2)
    })

    it('rejects when nothing could be added', async () => {
      pack = []
      const { done } = useStarterPack().seedExampleWorkspaces({ categories: ['journal'] })
      await expect(done).rejects.toThrow()
    })

    // ---- what the canvas loader is drawn from (useExampleSeedProgress) ----

    it('is busy from the call itself, for every caller, and refuses a second run meanwhile', async () => {
      pack = [{ key: 'journal', widgets: [widget('c', 0, false)] }]
      const dashboards = useDashboards()
      const count = dashboards.workspaces.value.length

      const first = useStarterPack().seedExampleWorkspaces({ categories: ['journal'] })
      // Synchronously, and on ANOTHER instance: the modal that started the run closes
      // while it is still going, and a fresh one must not be able to add the picks again.
      expect(useStarterPack().seeding.value).toBe(true)
      expect(useExampleSeedProgress().progress.value).toMatchObject({ running: true, screens: 1 })
      const second = useStarterPack().seedExampleWorkspaces({ categories: ['journal'] })

      expect(await second.done).toEqual([])
      expect(await first.done).toHaveLength(1)
      expect(dashboards.workspaces.value).toHaveLength(count + 1)
      expect(useStarterPack().seeding.value).toBe(false)
    })

    it('hands the landed widgets to the loader and ends the run with nothing still to come', async () => {
      pack = [
        { key: 'predictions', widgets: [widget('a', 0), widget('b', 0.5)] },
        { key: 'journal', widgets: [widget('c', 0, false)] }
      ]
      const dashboards = useDashboards()
      const count = dashboards.workspaces.value.length

      await useStarterPack().seedExampleWorkspaces({ categories: ['journal', 'predictions'] }).done

      const progress = useExampleSeedProgress().progress.value
      expect(progress).toMatchObject({ running: false, screens: 0, widgets: 0, failedScreens: 0 })
      // Exactly the widgets now on the layout wait for their box — no more, no fewer.
      const onLayout = dashboards.workspaces.value.slice(count).flatMap((w) => w.dashboards.flatMap((d) => d.widgets.map((x) => x.id)))
      expect([...progress.pendingWidgetIds].sort()).toEqual([...onLayout].sort())
      expect(onLayout).toHaveLength(3)
    })

    it('counts the screens of a workspace that could not be read, and queues nothing for it', async () => {
      // `journal` is in the fixture pack, `predictions` is not: one lands, one is skipped.
      pack = [{ key: 'journal', widgets: [widget('c', 0, false)] }]
      const dashboards = useDashboards()
      const count = dashboards.workspaces.value.length

      const ids = await useStarterPack().seedExampleWorkspaces({ categories: ['journal', 'predictions'] }).done

      expect(ids).toHaveLength(1)
      const progress = useExampleSeedProgress().progress.value
      expect(progress.running).toBe(false)
      expect(progress.failedScreens).toBeGreaterThan(0)
      const onLayout = dashboards.workspaces.value.slice(count).flatMap((w) => w.dashboards.flatMap((d) => d.widgets.map((x) => x.id)))
      expect(progress.pendingWidgetIds).toEqual(onLayout)
    })

    it('counts a workspace the save refused as failed, with no widget left waiting', async () => {
      pack = [{ key: 'journal', widgets: [widget('c', 0, false)] }]
      flushSpy.mockResolvedValue(false)
      rejectedSpy.mockReturnValue([{}])

      await expect(useStarterPack().seedExampleWorkspaces({ categories: ['journal'] }).done).rejects.toThrow()

      const progress = useExampleSeedProgress().progress.value
      expect(progress).toMatchObject({ running: false, screens: 0, widgets: 0 })
      expect(progress.failedScreens).toBeGreaterThan(0)
      expect(progress.pendingWidgetIds).toEqual([])
      expect(useStarterPack().seeding.value).toBe(false)
    })
  })
})
