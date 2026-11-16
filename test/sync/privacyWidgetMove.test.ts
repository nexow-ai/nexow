// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { BackupBundle } from '~/backup'
import { activatePrivacyMode, deactivatePrivacyMode } from '~/sync/privacyMode'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { cacheSet, __resetDocCache } from '~/sync/cache'
import { setAccountTransitionInFlight } from '~/accounts/storageMoveGuard'

const io = vi.hoisted(() => ({
  events: [] as string[], device: null as unknown, move: vi.fn(), hydrate: vi.fn(), recovery: vi.fn(),
  imported: vi.fn(), exportDb: vi.fn(), exportBundle: vi.fn(), wipeLocal: vi.fn(), rpc: vi.fn(), profile: vi.fn(), remount: vi.fn()
}))
vi.mock('~/widgets/mobilePersistence/migration', () => ({ beginWidgetPersistenceMove: io.move }))
vi.mock('~/widgets/assetStore', () => ({ copyCloudFilesToDevice: vi.fn(async () => {}), removeCloudFiles: vi.fn(async () => {}), uploadDeviceFilesToCloud: vi.fn(async () => {}) }))
vi.mock('~/sync/outbox', () => ({ enqueueDocs: vi.fn(), flushOutbox: vi.fn(async () => true) }))
vi.mock('~/sync/replicator', () => ({ hydrateFromCloud: io.hydrate, hydrateDeferredCollections: vi.fn(async () => {}), startDocFeed: vi.fn(), teardownCloudReplication: vi.fn() }))
vi.mock('~/sync/hydrationGate', () => ({ whenDeferredHydrated: vi.fn(async () => {}) }))
vi.mock('~/sync/vault', () => ({ connectionSecretName: (id: string) => 'connection:' + id, listVaultSecrets: vi.fn(async () => ({ secrets: [], undecryptable: [] })), parseConnectionCredentials: vi.fn(), setVaultSecrets: vi.fn(async () => {}) }))
vi.mock('~/sync/vaultCache', () => ({ announceVaultChange: vi.fn() }))
vi.mock('~/sync/localMirror', () => ({ withMirrorSuppressedAsync: (run: () => unknown) => run(), installLocalMirrorReplication: vi.fn(), WORKSPACES_KEY: 'nexow:workspaces:v1' }))
vi.mock('~/backup', () => ({ exportBundle: io.exportBundle, importBundle: io.imported, wipeLocalData: io.wipeLocal }))
vi.mock('~/backup/recovery', () => ({ saveRecoverySnapshot: io.recovery }))
vi.mock('~/widgets/db', () => ({ exportWidgetDb: io.exportDb }))
vi.mock('~/agents/agentDb', () => ({ listAgents: vi.fn(async () => []), listAgentMemories: vi.fn(async () => []), deleteAgent: vi.fn(), putAgent: vi.fn(), putAgentMemory: vi.fn() }))
vi.mock('~/copilot/copilotDb', () => ({ listConversations: vi.fn(async () => []), deleteConversation: vi.fn(), saveConversation: vi.fn() }))
vi.mock('~/sync/bootSnapshot', () => ({ clearAllBootSnapshots: vi.fn(async () => {}) }))
vi.mock('~/composables/account/rehydrateWorkspace', () => ({ rehydrateWorkspace: io.remount }))
vi.mock('~/sync/layoutSync', () => ({ startLayoutSync: vi.fn(async () => {}), queueLayoutPush: vi.fn(), flushLayoutPush: vi.fn(async () => 'pushed') }))
vi.mock('~/composables/widgets/useDashboards', () => ({ createDefaultState: vi.fn(), cancelWorkspacesPersist: vi.fn() }))

const owner = ref<{ sub: string } | null>({ sub: 'owner' })
const client = {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'owner' }, access_token: 'verified' } }, error: null }) },
  rpc: io.rpc,
  from(table: string) {
    return {
      select: () => table === 'screen_collab_sessions' ? { neq: async () => ({ data: [], error: null }) }
        : table === 'phones' ? { eq: async () => ({ count: 0, error: null }) } : Promise.resolve({ data: [], error: null }),
      delete: () => ({ eq: async () => ({ error: null }) }),
      update: () => ({ eq: io.profile }), upsert: async () => ({ error: null })
    }
  },
  storage: { from: () => ({ list: async () => ({ data: [] }), remove: vi.fn() }) }
}
const runtime = (input: string) => ({ widgets: [], logs: [], library: [], groups: [], links: [],
  state: [{ widgetId: 'widget', state: { input, enabled: false } }], data: [{ widgetId: 'widget', key: 'task', value: { text: input, done: true }, updatedAt: 123 }] })
beforeEach(() => {
  setAccountTransitionInFlight(false)
  setSyncSession(client as unknown as SupabaseClient, owner)
  setStorageMode('cloud')
  __resetDocCache()
  cacheSet('widget', 'widget', { widgetId: 'widget', activeVersionId: 'version' })
  cacheSet('widget-version', 'widget:version', { widgetId: 'widget', version: { id: 'version', code: 'CODE', prompt: '', createdAt: 1 } })
  cacheSet('state', 'widget', { widgetId: 'widget', state: { input: 'stale cache' } })
  io.events.length = 0
  io.move.mockReset().mockImplementation(async () => {
    io.events.push('drain-and-seal')
    return { assertCurrent() {}, assertSealed: async () => {}, setMode: setStorageMode, release: async () => { io.events.push('release') } }
  })
  io.hydrate.mockReset().mockImplementation(async () => {
    io.events.push('fresh-read')
    cacheSet('state', 'widget', runtime('latest journal/API input').state[0])
    cacheSet('widget-data', 'widget:task', runtime('latest journal/API input').data[0])
  })
  io.recovery.mockReset().mockImplementation(async (bundle: BackupBundle) => { io.events.push('snapshot'); return { bundle } })
  io.imported.mockReset().mockImplementation(async (bundle: BackupBundle) => { io.events.push('import'); io.device = structuredClone(bundle.widgets) })
  io.exportDb.mockReset().mockImplementation(async () => structuredClone(io.device))
  io.exportBundle.mockReset().mockResolvedValue({ format: 'nexow-backup', bundleVersion: 1, exportedAt: 1, includesSecrets: true, local: {}, widgets: runtime('local input'), connections: [], secrets: [] })
  io.wipeLocal.mockReset().mockImplementation(async () => { io.events.push('wipe-local') })
  io.rpc.mockReset().mockImplementation(async (name: string) => { io.events.push(name); return { error: null } })
  io.profile.mockReset().mockResolvedValue({ error: null })
  io.remount.mockReset().mockImplementation(async () => { io.events.push('remount') })
  io.device = runtime('local input')
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} })
})
afterEach(() => { setStorageMode('local'); setAccountTransitionInFlight(false); vi.unstubAllGlobals() })

describe('widget-safe privacy boundaries', () => {
  it('refreshes authoritative widget values before the backup and remounts after the verified activation', async () => {
    await activatePrivacyMode()
    const saved = io.recovery.mock.calls[0]![0] as BackupBundle
    expect(saved.widgets.state[0]!.state).toEqual({ input: 'latest journal/API input', enabled: false })
    expect(saved.widgets.data![0]!.value).toEqual({ text: 'latest journal/API input', done: true })
    expect(io.hydrate).toHaveBeenCalledWith(expect.objectContaining({ offlineSnapshot: false }))
    expect(io.events.indexOf('drain-and-seal')).toBeLessThan(io.events.indexOf('fresh-read'))
    expect(io.events.indexOf('fresh-read')).toBeLessThan(io.events.indexOf('snapshot'))
    expect(io.events.indexOf('import')).toBeLessThan(io.events.indexOf('user_docs_wipe'))
    expect(io.events.indexOf('user_docs_wipe')).toBeLessThan(io.events.indexOf('remount'))
    expect(io.events.at(-1)).toBe('release')
  })

  it('performs no source wipe when accepted journal changes cannot be resolved', async () => {
    io.move.mockRejectedValueOnce(new Error('Resolve saved widget conflicts'))
    await expect(activatePrivacyMode()).rejects.toThrow('Resolve saved widget conflicts')
    expect(io.imported).not.toHaveBeenCalled()
    expect(io.rpc).not.toHaveBeenCalled()
    expect(io.profile).not.toHaveBeenCalled()
  })

  it('refuses to wipe a local source whose input changed after export', async () => {
    setStorageMode('local')
    io.exportDb.mockResolvedValueOnce(runtime('later accepted local input'))
    await expect(deactivatePrivacyMode()).rejects.toThrow('source has been kept')
    expect(io.wipeLocal).not.toHaveBeenCalled()
    expect(io.profile).not.toHaveBeenCalled()
    expect(io.events.at(-1)).toBe('release')
  })

  it('refuses either storage move while an account transition is already running', async () => {
    setAccountTransitionInFlight(true)
    await expect(activatePrivacyMode()).rejects.toThrow('account change')
    setStorageMode('local')
    await expect(deactivatePrivacyMode()).rejects.toThrow('account change')
    expect(io.move).not.toHaveBeenCalled()
  })
})
