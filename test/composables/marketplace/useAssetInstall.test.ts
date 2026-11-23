// @vitest-environment nuxt
//
// Installing an asset onto the live canvas — the I/O half of the install path
// (buildScreen/buildScreens do the pure remapping and are covered in
// test/marketplace/assetInstall.test.ts).
//
// What this protects:
//
//   * CODE BEFORE BOXES. Each widget's code record and each link is written before
//     the screen joins the tree, because a WidgetBox mounts the instant the screen
//     appears and must find its code. The tests read the records back out of the
//     real IndexedDB rather than spying on the writer, so a reordering that left the
//     boxes codeless would show up as a missing record.
//   * ONE UNDO SNAPSHOT PER INSTALL, so "add this workspace" is a single Ctrl+Z.
//   * THE HEAD COMMIT'S ATTRIBUTION travels onto the materialised version (author,
//     model, content hash) instead of arriving authorless, and everything older
//     becomes ancestry rather than being dropped.
//   * The per-kind install rules that are deliberate refusals, not omissions: a bot
//     and an agent listing convert into app widgets that arrive PAUSED / undeployed,
//     and a theme is filed but NOT applied
//     — switching someone's whole UI because they pressed Add would be hostile.
//   * A priced asset the caller hasn't bought comes back as the paywall answer, so
//     the card can open checkout instead of showing an error for something working
//     exactly as intended.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useAssetInstall } from '~/composables/marketplace/useAssetInstall'
import type { Dashboard, Workspace } from '~/composables/widgets/useDashboards'
import type { AssetInstallResult, ScreenPayload } from '~/marketplace/assetTypes'
import { addVersion, getWidgetRecord, getLibrary, getWidgetState, listWidgetData, setWidgetState, putWidgetDataItem } from '~/widgets/db'
import { setStorageMode } from '~/sync/mode'
import { getAllLinks } from '~/widgets/db/linkDb'
import { hashWidgetCode } from '~/widgets/db/codeHash'
import { defaultAppearance } from '~/composables/settings/useAppearance'
import { themeAssetPayload } from '~/marketplace/themeAssets'

const archives = vi.hoisted(() => ({ capture: vi.fn(async (_id: string): Promise<null> => null), validate: vi.fn() }))
vi.mock('~/widgets/dataCollab/archiveBinding', () => ({
  captureWidgetDataArchiveBinding: archives.capture,
  validateWidgetDataArchiveRestore: archives.validate
}))

// ---- the surfaces useAssetInstall drives -----------------------------------

function workspace(id: string, name: string): Workspace {
  return { id, name, dashboards: [], activeDashboardId: '' }
}

const dash = {
  workspaces: ref<Workspace[]>([]),
  activeWorkspace: ref<Workspace>(workspace('ws-1', 'Home')),
  setActive: vi.fn((_dashboardId: string) => {}),
  setActiveWorkspace: vi.fn((_workspaceId: string) => {}),
  snapshot: vi.fn(),
  deployWidgetArtifact: vi.fn(
    async (_input: Record<string, unknown>, _screenId?: string, _install?: Record<string, unknown>) => 'widget-1'
  )
}

const market = {
  fetchForInstallOrPrice: vi.fn(async (_assetId: string): Promise<Record<string, unknown>> => ({}))
}

const libraries = {
  addScreenEntry: vi.fn(async (_input: Record<string, unknown>) => {}),
  addWorkspaceEntry: vi.fn(async (_input: Record<string, unknown>) => {}),
  loadLibrary: vi.fn(async () => {})
}

const appearance = {
  addUserTheme: vi.fn((_name: string, _prefs: unknown): { id: string } | null => ({ id: 'theme-1' })),
  patchUserTheme: vi.fn((_id: string, _patch: Record<string, unknown>) => {})
}

mockNuxtImport('useDashboards', () => () => dash)
mockNuxtImport('useMarketplaceAssets', () => () => market)
mockNuxtImport('useScreenLibrary', () => () => ({ addScreenEntry: libraries.addScreenEntry }))
mockNuxtImport('useWorkspaceLibrary', () => () => ({ addWorkspaceEntry: libraries.addWorkspaceEntry }))
mockNuxtImport('useWidgetLibrary', () => () => ({ loadLibrary: libraries.loadLibrary }))
mockNuxtImport('useAppearance', () => () => appearance)

// ---- fixtures ---------------------------------------------------------------

const CODE = 'export function render(){ return 1 }'

function screenPayload(over: Partial<ScreenPayload> = {}): ScreenPayload {
  return {
    title: 'Desk',
    widgets: [
      { ref: 'w1', title: 'Price', fx: 0, fy: 0, fw: 0.5, fh: 0.5, code: CODE },
      { ref: 'w2', title: 'Depth', fx: 0.5, fy: 0, fw: 0.5, fh: 0.5, code: CODE }
    ],
    groups: [],
    links: [],
    ...over
  }
}

// `payload` is deliberately loosened to unknown: several cases feed the parsers
// deliberately malformed payloads, which is the whole point of testing them.
function installResult(
  over: Partial<Omit<AssetInstallResult, 'payload'>> & { payload?: unknown } = {}
): AssetInstallResult {
  const { payload, ...rest } = over
  return {
    assetId: 'asset-1',
    kind: 'widget',
    rootId: 'root-1',
    parentId: null,
    version: 4,
    authorId: 'author-1',
    authorUsername: 'alice',
    originAuthorUsername: 'alice',
    title: 'BTC desk',
    description: 'a desk',
    category: 'trading',
    tags: ['btc'],
    connectors: ['binance'],
    publishedAt: '2026-07-01T00:00:00Z',
    ...rest,
    payload: (payload ?? {
      kind: 'widget',
      title: 'BTC desk',
      versions: [],
      activeVersionId: null
    }) as AssetInstallResult['payload']
  }
}

/** The one screen the active workspace ends up holding. */
function installed(): Dashboard {
  return dash.activeWorkspace.value.dashboards[0]!
}

describe('useAssetInstall', () => {
  beforeEach(() => {
    setStorageMode('local')
    archives.capture.mockReset().mockResolvedValue(null)
    archives.validate.mockReset()
    const home = workspace('ws-1', 'Home')
    dash.workspaces.value = [home]
    dash.activeWorkspace.value = home
    dash.setActive.mockClear()
    dash.setActiveWorkspace.mockClear()
    dash.snapshot.mockClear()
    dash.deployWidgetArtifact.mockClear()
    market.fetchForInstallOrPrice.mockReset()
    libraries.addScreenEntry.mockClear()
    libraries.addWorkspaceEntry.mockClear()
    libraries.loadLibrary.mockClear()
    appearance.addUserTheme.mockReset()
    appearance.addUserTheme.mockReturnValue({ id: 'theme-1' })
    appearance.patchUserTheme.mockClear()
  })

  describe('installScreen', () => {
    it('reopens retained sources with their newest inputs and shared data across repeated archived-screen views', async () => {
      const sourceId = crypto.randomUUID()
      await addVersion(sourceId, { code: CODE, prompt: 'My notes' })
      await setWidgetState(sourceId, { draft: 'newer mobile input', enabled: false })
      await putWidgetDataItem({ widgetId: sourceId, key: 'task', value: { text: 'newer task' }, updatedAt: 456 })
      const payload = screenPayload({ widgets: [{ ref: 'saved-ref', title: 'Notes', fx: 0, fy: 0, fw: 1, fh: 1, code: CODE }] })
      const resumeSources = [{ ref: 'saved-ref', sourceWidgetId: sourceId,
        runtimeData: { state: { draft: 'older archived input' }, items: [] } }]
      const api = useAssetInstall()
      await api.installScreen(payload, { resumeSources })
      await api.installScreen(payload, { resumeSources })
      expect(dash.activeWorkspace.value.dashboards.map(screen => screen.widgets[0]!.id)).toEqual([sourceId, sourceId])
      expect(await getWidgetState(sourceId)).toEqual({ draft: 'newer mobile input', enabled: false })
      expect((await listWidgetData(sourceId))[0]!.value).toEqual({ text: 'newer task' })
      expect((await getWidgetRecord(sourceId))!.versions).toHaveLength(1)
      // An explicit ordinary install still means a fresh code-only copy.
      await api.installScreen(payload)
      const fresh = dash.activeWorkspace.value.dashboards.at(-1)!.widgets[0]!.id
      expect(fresh).not.toBe(sourceId)
      expect(await getWidgetState(fresh)).toEqual({})
    })

    it('recovers a truly deleted private source into a fresh instance before its screen is displayed', async () => {
      const missing = crypto.randomUUID()
      const payload = screenPayload({ widgets: [{ ref: 'lost-ref', title: 'Notes', fx: 0, fy: 0, fw: 1, fh: 1, code: CODE }] })
      await useAssetInstall().installScreen(payload, { resumeSources: [{ ref: 'lost-ref', sourceWidgetId: missing,
        runtimeData: { state: { draft: 'recovered input', progress: 0 }, items: [{ key: 'task', value: { done: true }, updatedAt: 789 }] } }] })
      const id = installed().widgets[0]!.id
      expect(id).not.toBe(missing)
      expect(await getWidgetState(id)).toEqual({ draft: 'recovered input', progress: 0 })
      expect(await listWidgetData(id)).toEqual([{ widgetId: id, key: 'task', value: { done: true }, updatedAt: 789 }])
    })

    it('keeps shared pointers attached to their original source and blocks denied sessions without private copies', async () => {
      const sourceId = crypto.randomUUID()
      await addVersion(sourceId, { code: CODE, prompt: 'Shared tasks' })
      const dataSession = { id: 'shared-session', sourceWidgetId: sourceId, ownerId: 'owner-a' }
      const payload = screenPayload({ widgets: [{ ref: 'shared-ref', title: 'Tasks', fx: 0, fy: 0, fw: 1, fh: 1, code: CODE }] })
      const resumeSources = [{ ref: 'shared-ref', sourceWidgetId: sourceId, dataSession }]
      archives.validate.mockResolvedValueOnce({ widgetId: sourceId })
      await useAssetInstall().installScreen(payload, { resumeSources })
      expect(installed().widgets[0]!.id).toBe(sourceId)
      expect(archives.validate).toHaveBeenCalledWith(dataSession, expect.any(Array))
      expect(await getWidgetState(sourceId)).toEqual({})
      const before = dash.activeWorkspace.value.dashboards.length
      archives.validate.mockRejectedValueOnce(new Error('access_revoked'))
      await expect(useAssetInstall().installScreen(payload, { resumeSources })).rejects.toThrow('access_revoked')
      expect(dash.activeWorkspace.value.dashboards).toHaveLength(before)
    })

    it('rejects incomplete private recovery metadata instead of displaying blank widgets', async () => {
      await expect(useAssetInstall().installScreen(screenPayload(), { resumeSources: [] })).rejects.toThrow('source is missing')
      expect(dash.activeWorkspace.value.dashboards).toEqual([])
    })

    it('restores an automatically saved whiteboard-only screen without requiring a code widget', async () => {
      await useAssetInstall().installScreen(screenPayload({ widgets: [], boardElements: [
        { id: 'note', kind: 'text', fx: 0, fy: 0, fw: 0.5, fh: 0.5, content: 'Keep this note' }
      ] }), { resumeSources: [] })
      expect(installed().widgets).toEqual([])
      expect(installed().boardElements?.[0]?.content).toBe('Keep this note')
    })
    it('writes every widget’s code before the screen joins the tree, under one snapshot', async () => {
      const id = await useAssetInstall().installScreen(screenPayload())
      expect(id).toBeTruthy()

      const screen = installed()
      expect(screen.widgets).toHaveLength(2)
      // The boxes are on the canvas; each one must already have code to run.
      for (const widget of screen.widgets) {
        const record = await getWidgetRecord(widget.id)
        expect(record?.versions[0]?.code).toBe(CODE)
      }
      expect(dash.snapshot).toHaveBeenCalledTimes(1)
      expect(dash.setActive).toHaveBeenCalledWith(id)
    })

    it('de-duplicates the screen name against its siblings', async () => {
      dash.activeWorkspace.value.dashboards.push({ id: 'd0', name: 'Desk', widgets: [] })
      await useAssetInstall().installScreen(screenPayload())
      expect(dash.activeWorkspace.value.dashboards[1]!.name).toBe('Desk (2)')
    })

    it('installs into a named workspace without stealing focus', async () => {
      const other = workspace('ws-2', 'Other')
      dash.workspaces.value.push(other)

      const id = await useAssetInstall().installScreen(screenPayload(), { workspaceId: 'ws-2' })
      expect(other.dashboards).toHaveLength(1)
      expect(dash.activeWorkspace.value.dashboards).toHaveLength(0)
      expect(dash.setActive).not.toHaveBeenCalled()
      expect(id).toBe(other.dashboards[0]!.id)
    })

    it('can install without activating', async () => {
      await useAssetInstall().installScreen(screenPayload(), { activate: false })
      expect(dash.activeWorkspace.value.dashboards).toHaveLength(1)
      expect(dash.setActive).not.toHaveBeenCalled()
    })

    it('refuses an unknown workspace and a payload with nothing installable', async () => {
      const api = useAssetInstall()
      expect(await api.installScreen(screenPayload(), { workspaceId: 'nope' })).toBeNull()

      const empty = screenPayload({ widgets: [{ ref: 'w1', title: 'Blank', fx: 0, fy: 0, fw: 1, fh: 1, code: '  ' }] })
      expect(await api.installScreen(empty)).toBeNull()
      expect(dash.snapshot).not.toHaveBeenCalled()
      expect(dash.activeWorkspace.value.dashboards).toHaveLength(0)
    })

    it('recreates the links between the installed widgets, disabled ones included', async () => {
      const payload = screenPayload({
        links: [
          { sourceRef: 'w1', targetRef: 'w2', title: 'sync symbol', code: 'link()', enabled: true, bidirectional: true },
          { sourceRef: 'w2', targetRef: 'w1', title: 'muted', code: 'link()', enabled: false, bidirectional: false }
        ]
      })
      await useAssetInstall().installScreen(payload)

      const links = await getAllLinks()
      const ids = installed().widgets.map((w) => w.id)
      expect(links).toHaveLength(2)
      const sync = links.find((l) => l.title === 'sync symbol')!
      expect(sync.enabled).toBe(true)
      expect(sync.bidirectional).toBe(true)
      expect(ids).toContain(sync.sourceWidgetId)
      expect(links.find((l) => l.title === 'muted')!.enabled).toBe(false)
    })

    // The head commit describes the code that actually travelled, so the installed
    // version is stamped with ITS attribution rather than arriving authorless.
    it('stamps the installed version with the head commit’s author and model', async () => {
      const payload = screenPayload({
        widgets: [{
          ref: 'w1',
          title: 'Price',
          fx: 0,
          fy: 0,
          fw: 1,
          fh: 1,
          code: CODE,
          history: [
            { createdAt: 1000, origin: 'ai', authorUsername: 'ancestor', model: 'old-model', codeHash: 'older-hash' },
            {
              createdAt: 2000,
              origin: 'manual',
              authorId: 'author-1',
              authorUsername: 'alice',
              model: 'claude-x',
              fork: true,
              codeHash: hashWidgetCode(CODE)
            }
          ]
        }]
      })
      await useAssetInstall().installScreen(payload)

      const record = (await getWidgetRecord(installed().widgets[0]!.id))!
      const version = record.versions[0]!
      // Installed code carries no prompt — the author's words never travel.
      expect(version.prompt).toBe('Price')
      expect(version.createdAt).toBe(2000)
      expect(version.provenance).toMatchObject({
        origin: 'manual',
        authorId: 'author-1',
        authorUsername: 'alice',
        model: 'claude-x',
        fork: true,
        codeHash: hashWidgetCode(CODE)
      })
      // The older commit's code did not travel, so it survives as ancestry — and
      // the head is NOT listed twice, once as an ancestor and once as itself.
      expect(record.ancestry?.map((c) => c.authorUsername)).toEqual(['ancestor'])
    })

    it('falls back to an import stamp when the payload carries no history', async () => {
      await useAssetInstall().installScreen(screenPayload())
      const record = (await getWidgetRecord(installed().widgets[0]!.id))!
      expect(record.versions[0]!.provenance?.origin).toBe('import')
    })
  })

  describe('installWorkspace', () => {
    it('adds every screen, opens the first, and switches to it', async () => {
      const id = await useAssetInstall().installWorkspace({
        title: 'Home',
        icon: '🏠',
        screens: [screenPayload({ title: 'One' }), screenPayload({ title: 'Two' })]
      })

      const created = dash.workspaces.value.find((w) => w.id === id)!
      // Named around the existing "Home".
      expect(created.name).toBe('Home (2)')
      expect(created.icon).toBe('🏠')
      expect(created.dashboards.map((d) => d.name)).toEqual(['One', 'Two'])
      expect(created.activeDashboardId).toBe(created.dashboards[0]!.id)
      expect(dash.setActiveWorkspace).toHaveBeenCalledWith(id)
      expect(dash.snapshot).toHaveBeenCalledTimes(1)

      const record = await getWidgetRecord(created.dashboards[1]!.widgets[0]!.id)
      expect(record?.versions[0]?.code).toBe(CODE)
    })

    it('refuses a workspace with no installable screen', async () => {
      expect(await useAssetInstall().installWorkspace({ title: 'Empty', screens: [] })).toBeNull()
      expect(dash.snapshot).not.toHaveBeenCalled()
      expect(dash.workspaces.value).toHaveLength(1)
    })

    it('can install a workspace without switching to it', async () => {
      await useAssetInstall().installWorkspace(
        { title: 'Home', screens: [screenPayload()] },
        { activate: false }
      )
      expect(dash.setActiveWorkspace).not.toHaveBeenCalled()
      expect(dash.workspaces.value).toHaveLength(2)
    })
  })

  describe('installing from the marketplace', () => {
    it('hands back the paywall answer instead of failing', async () => {
      const payment = {
        error: 'payment_required' as const,
        assetId: 'asset-1',
        kind: 'widget' as const,
        title: 'BTC desk',
        priceUsdc: 12,
        sellerWallet: 'So1anaSeller',
        authorUsername: 'alice'
      }
      market.fetchForInstallOrPrice.mockResolvedValue({ payment })

      const api = useAssetInstall()
      expect(await api.installOrPrice('asset-1', 'canvas')).toEqual({ payment })
      // …and the kind-only caller simply gets nothing to install.
      expect(await api.installFromMarketplace('asset-1', 'canvas')).toBeNull()
      expect(dash.deployWidgetArtifact).not.toHaveBeenCalled()
    })

    it('returns nothing when the asset cannot be read at all', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({})
      expect(await useAssetInstall().installOrPrice('asset-1', 'canvas')).toEqual({})
    })

    // The lineage id is NOT re-minted: an install is the same widget in a new
    // place, and the marketplace stamp is what a later publish descends from.
    it('deploys a widget to the canvas stamped with where it came from', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({ result: installResult() })

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBe('widget')
      expect(dash.deployWidgetArtifact).toHaveBeenCalledTimes(1)
      const install = dash.deployWidgetArtifact.mock.calls[0]![2]!
      expect(install).toMatchObject({
        source: 'marketplace',
        assetId: 'asset-1',
        assetVersion: 4,
        rootAssetId: 'root-1',
        authorId: 'author-1',
        authorUsername: 'alice'
      })
    })

    // The store's Install names the screen: the widget lands on THAT screen — opened
    // first, so the ordinary placement puts it there — and nothing is fetched (or
    // counted) for a screen that cannot take it.
    it('installs a widget onto the screen the reader chose, in another workspace too', async () => {
      const home = workspace('ws-1', 'Home')
      home.dashboards = [{ id: 's-main', name: 'Main', widgets: [] } as unknown as Dashboard]
      const trading = workspace('ws-2', 'Trading')
      trading.dashboards = [
        { id: 's-desk', name: 'Desk', widgets: [] } as unknown as Dashboard,
        { id: 's-frozen', name: 'Frozen', widgets: [], locked: true } as unknown as Dashboard
      ]
      dash.workspaces.value = [home, trading]
      dash.activeWorkspace.value = home
      const order: string[] = []
      dash.setActiveWorkspace.mockImplementation((id: string) => { order.push(`workspace:${id}`) })
      dash.setActive.mockImplementation((id: string) => { order.push(`screen:${id}`) })
      dash.deployWidgetArtifact.mockImplementation(async () => { order.push('deploy'); return 'widget-1' })
      market.fetchForInstallOrPrice.mockResolvedValue({ result: installResult() })

      expect(await useAssetInstall().installOrPrice('asset-1', 'canvas', { screenId: 's-desk' })).toEqual({ kind: 'widget' })
      expect(order).toEqual(['workspace:ws-2', 'screen:s-desk', 'deploy'])

      // A locked (or vanished) screen refuses before anything is read or counted.
      market.fetchForInstallOrPrice.mockClear()
      await expect(useAssetInstall().installOrPrice('asset-1', 'canvas', { screenId: 's-frozen' })).rejects.toThrow()
      await expect(useAssetInstall().installOrPrice('asset-1', 'canvas', { screenId: 'gone' })).rejects.toThrow()
      expect(market.fetchForInstallOrPrice).not.toHaveBeenCalled()
      dash.setActive.mockReset()
      dash.setActiveWorkspace.mockReset()
      dash.deployWidgetArtifact.mockReset().mockResolvedValue('widget-1')
    })

    it('files a widget in the library instead, and reloads it', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({
          payload: {
            kind: 'widget',
            title: 'BTC desk',
            versions: [{ id: 'v1', prompt: 'p', code: CODE, createdAt: 1 }],
            activeVersionId: 'v1',
            description: 'a desk',
            tags: ['btc']
          }
        })
      })

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'library')).toBe('widget')
      expect(dash.deployWidgetArtifact).not.toHaveBeenCalled()
      expect(libraries.loadLibrary).toHaveBeenCalledTimes(1)

      const entry = (await getLibrary()).find((e) => e.title === 'BTC desk')!
      expect(entry.versions[0]!.code).toBe(CODE)
      expect(entry.origin).toMatchObject({ assetId: 'asset-1', rootId: 'root-1', version: 4, authorUsername: 'alice' })
    })

    // A legacy bot listing goes through the bot → app-widget converter and lands as a
    // WIDGET — on the canvas here — paused in its manifest and NOT deployed.
    it('converts a bot listing into a paused app widget on the canvas', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({
          kind: 'bot',
          title: 'BTC breakout',
          payload: {
            kind: 'bot',
            title: 'BTC breakout',
            processor: 'threshold',
            source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
            params: { op: 'gt', value: 100000 },
            signal: { topic: 'alert' },
            schedule: '15m',
            delivery: ['notify']
          }
        })
      })

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBe('bot')
      expect(dash.deployWidgetArtifact).toHaveBeenCalledTimes(1)
      const [input, , install, origin] = dash.deployWidgetArtifact.mock.calls[0]! as unknown as [
        { title: string; versions: { prompt: string; files?: { path: string; code: string }[]; provenance?: { origin: string } }[]; lineage?: { id: string } },
        unknown,
        unknown,
        Record<string, unknown>
      ]
      expect(input.title).toBe('BTC breakout')
      expect(input.versions).toHaveLength(1)
      expect(input.versions[0]!.prompt).toBe('Converted from bot')
      expect(input.versions[0]!.provenance).toMatchObject({ origin: 'import' })
      const manifest = JSON.parse(input.versions[0]!.files!.find((f) => f.path === 'app.json')!.code) as { legacy: Record<string, unknown>; jobs: unknown }
      expect(manifest.legacy).toMatchObject({ kind: 'bot', processor: 'threshold', enabled: false })
      expect(manifest.jobs).toEqual({ tick: { schedule: '15m' } })
      // A lineage of its own (no install stamp to copy), and a migration origin that
      // credits the listing without naming it as a publish parent.
      expect(input.lineage?.id).toBeTruthy()
      expect(install).toBeUndefined()
      expect(origin).toMatchObject({ kind: 'widget', source: 'migration', legacyKind: 'bot', legacyAssetId: 'asset-1', legacyRootAssetId: 'root-1', authorUsername: 'alice' })
      expect(origin.assetId).toBeUndefined()
    })

    it('refuses a bot payload it cannot make sense of', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({ kind: 'bot', payload: { kind: 'bot', processor: 'not-a-processor', source: { provider: 'binance' } } })
      })
      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBeNull()
      expect(dash.deployWidgetArtifact).not.toHaveBeenCalled()
    })

    // A legacy agent listing converts into an app widget — filed in the library here —
    // NOT deployed: the first run is always something its new owner chose.
    it('converts an agent listing into an undeployed app widget in the library', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({
          kind: 'agent',
          title: 'Funding watcher',
          payload: {
            kind: 'agent',
            title: 'Funding watcher',
            instructions: 'Watch BTC funding.',
            harnesses: ['model', 'tools'],
            grants: ['web'],
            skills: [],
            cadence: '1h',
            icon: 'i-lucide-radar',
            accent: '#10b981'
          }
        })
      })

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'library')).toBe('agent')
      expect(dash.deployWidgetArtifact).not.toHaveBeenCalled()
      expect(libraries.loadLibrary).toHaveBeenCalledTimes(1)
      const entry = (await getLibrary()).find((e) => e.title === 'Funding watcher')!
      expect(entry.versions).toHaveLength(1)
      expect(entry.versions[0]!.prompt).toBe('Converted from agent')
      const files = entry.versions[0]!.files!
      const manifest = JSON.parse(files.find((f) => f.path === 'app.json')!.code) as { legacy: Record<string, unknown>; jobs: unknown; permissions: Record<string, unknown> }
      // The listing's cadence rides the triggers harness, which this one leaves off —
      // so the converted backend is run-now only, exactly as Deploy would have made it.
      expect(manifest.legacy).toMatchObject({ kind: 'agent', cadence: 'manual' })
      expect(manifest.jobs).toBeUndefined()
      expect(manifest.permissions.ai).toMatchObject({ webSearch: true })
      expect(files.find((f) => f.path === 'docs/legacy/agent.json')!.code).toContain('Watch BTC funding.')
      expect(entry.origin).toMatchObject({ kind: 'widget', source: 'migration', legacyKind: 'agent', legacyAssetId: 'asset-1' })
      expect(entry.origin?.assetId).toBeUndefined()
    })

    it('refuses an agent payload with neither instructions nor a harness', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({ kind: 'agent', payload: { kind: 'agent', title: 'Empty', instructions: '', harnesses: [] } })
      })
      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBeNull()
      expect(dash.deployWidgetArtifact).not.toHaveBeenCalled()
    })

    // Switching someone's entire UI because they pressed Add would be a hostile
    // install: a theme is FILED, never applied.
    it('files a theme in the local library without applying it', async () => {
      const payload = themeAssetPayload({ name: 'Terminal', prefs: defaultAppearance() })!
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({ kind: 'theme', title: 'Terminal', description: 'green on black', payload })
      })

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBe('theme')
      expect(appearance.addUserTheme).toHaveBeenCalledTimes(1)
      expect(appearance.addUserTheme.mock.calls[0]![0]).toBe('Terminal')
      expect(appearance.patchUserTheme).toHaveBeenCalledWith('theme-1', { description: 'green on black' })
    })

    it('reports failure when the theme cap refuses the install', async () => {
      const payload = themeAssetPayload({ name: 'Terminal', prefs: defaultAppearance() })!
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({ kind: 'theme', title: 'Terminal', payload })
      })
      appearance.addUserTheme.mockReturnValue(null)

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBeNull()
      expect(appearance.patchUserTheme).not.toHaveBeenCalled()
    })

    it('refuses a locked theme preview, which carries a swatch and no look', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({
          kind: 'theme',
          payload: { kind: 'theme', locked: true, title: 'Terminal', swatch: ['#fff', '#f00', '#000', '#0f0'] }
        })
      })
      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBeNull()
      expect(appearance.addUserTheme).not.toHaveBeenCalled()
    })

    // The live canvas has nowhere to carry provenance, so the canvas install ALSO
    // files a saved copy — that is what keeps a later republish on the same lineage.
    it('a screen installed to the canvas is also filed with its origin', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({ kind: 'screen', title: 'Desk', payload: { kind: 'screen', ...screenPayload() } })
      })

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBe('screen')
      expect(dash.activeWorkspace.value.dashboards).toHaveLength(1)
      const entry = libraries.addScreenEntry.mock.calls[0]![0] as { title: string; origin: { assetId: string } }
      expect(entry.title).toBe('Desk')
      expect(entry.origin).toMatchObject({ assetId: 'asset-1', rootId: 'root-1', version: 4 })
    })

    it('a screen installed to the library never touches the canvas', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({ kind: 'screen', title: 'Desk', payload: { kind: 'screen', ...screenPayload() } })
      })

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'library')).toBe('screen')
      expect(dash.activeWorkspace.value.dashboards).toHaveLength(0)
      expect(libraries.addScreenEntry).toHaveBeenCalledTimes(1)
    })

    it('does not file a screen whose canvas install produced nothing', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({
          kind: 'screen',
          payload: {
            kind: 'screen',
            ...screenPayload({ widgets: [{ ref: 'w1', title: 'Blank', fx: 0, fy: 0, fw: 1, fh: 1, code: '   ' }] })
          }
        })
      })
      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBeNull()
      expect(libraries.addScreenEntry).not.toHaveBeenCalled()
    })

    it('installs a workspace to the canvas and files it too', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({
          kind: 'workspace',
          title: 'Trading',
          payload: { kind: 'workspace', title: 'Trading', icon: '📈', screens: [screenPayload()] }
        })
      })

      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBe('workspace')
      expect(dash.workspaces.value).toHaveLength(2)
      const entry = libraries.addWorkspaceEntry.mock.calls[0]![0] as { title: string; icon: string; screens: unknown[] }
      expect(entry.title).toBe('Trading')
      expect(entry.icon).toBe('📈')
      expect(entry.screens).toHaveLength(1)
    })

    it('refuses a workspace payload with no readable screen', async () => {
      market.fetchForInstallOrPrice.mockResolvedValue({
        result: installResult({ kind: 'workspace', payload: { kind: 'workspace', title: 'Broken', screens: [] } })
      })
      expect(await useAssetInstall().installFromMarketplace('asset-1', 'canvas')).toBeNull()
      expect(libraries.addWorkspaceEntry).not.toHaveBeenCalled()
    })
  })
})
