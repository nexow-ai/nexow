import { describe, it, expect, vi, beforeEach } from 'vitest'

// Stub the IndexedDB-backed connector store so add/remove persistence is
// observable without touching real storage.
vi.mock('~/connections/connectionDb', () => ({
  listConnections: vi.fn(async () => []),
  saveConnection: vi.fn(async (c: unknown) => c),
  deleteConnectionById: vi.fn(async () => {})
}))

// The docs/catalog helpers are only used by connectedVenueBriefs (not exercised
// here); stub them so importing the composable doesn't pull in the asset globs.
vi.mock('~/connections/connectionCatalog', () => ({
  getVenue: vi.fn(() => undefined),
  venueMatchesQuery: vi.fn(() => false)
}))
vi.mock('~/connections/connectionDocs', () => ({
  loadBrief: vi.fn(async () => null),
  listDocs: vi.fn(() => [])
}))

import { useConnections } from '~/composables/connections/useConnections'
import { listConnections, saveConnection, deleteConnectionById } from '~/connections/connectionDb'

describe('useConnections', () => {
  beforeEach(() => {
    // Reset the shared (useState) connection map between tests.
    useConnections().connections.value = {}
    vi.clearAllMocks()
    // Binance's validate() probes the proxy via $fetch; resolve it so account
    // discovery succeeds without a server. Each market verify returns {}.
    vi.stubGlobal('$fetch', vi.fn(async () => ({})))
  })

  it('addConnection stores a connection and persists it', async () => {
    const { addConnection, connectionsForVenue, isVenueConnected } = useConnections()
    const c = await addConnection('binance', { credentials: { apiKey: 'k1', secret: 's1' }, label: 'A' })

    expect(c.venueId).toBe('binance')
    expect(connectionsForVenue('binance')).toHaveLength(1)
    expect(isVenueConnected('binance')).toBe(true)
    expect(saveConnection).toHaveBeenCalledWith(expect.objectContaining({ venueId: 'binance', label: 'A' }))
  })

  it('supports multiple accounts per venue and resolves by id / account / default', async () => {
    const { addConnection, connectionsForVenue, defaultConnectionForVenue, runtimeConnFor } = useConnections()
    const a = await addConnection('binance', { credentials: { apiKey: 'k1', secret: 's1' }, label: 'first' })
    const b = await addConnection('binance', { credentials: { apiKey: 'k2', secret: 's2' }, label: 'second' })

    expect(connectionsForVenue('binance')).toHaveLength(2)
    // Earliest connection is the default.
    expect(defaultConnectionForVenue('binance')?.id).toBe(a.id)
    expect(runtimeConnFor('binance')?.apiKey).toBe('k1')
    // Explicit selection by connectionId and by label.
    expect(runtimeConnFor('binance', { connectionId: b.id })?.apiKey).toBe('k2')
    expect(runtimeConnFor('binance', { account: 'second' })?.apiKey).toBe('k2')
  })

  it('rejects duplicate labels for the same venue', async () => {
    const { addConnection, connectionsForVenue } = useConnections()
    await addConnection('binance', { credentials: { apiKey: 'k1', secret: 's1' }, label: 'Demo account' })

    await expect(
      addConnection('binance', { credentials: { apiKey: 'k2', secret: 's2' }, label: '  demo   account  ' })
    ).rejects.toMatchObject({ code: 'duplicateLabel' })
    expect(connectionsForVenue('binance')).toHaveLength(1)
    expect(saveConnection).toHaveBeenCalledTimes(1)
  })

  it('rejects duplicate API keys for the same venue', async () => {
    const { addConnection, connectionsForVenue } = useConnections()
    await addConnection('binance', { credentials: { apiKey: 'k1', secret: 's1' }, label: 'first' })

    await expect(
      addConnection('binance', { credentials: { apiKey: ' k1 ', secret: 'different' }, label: 'second' })
    ).rejects.toMatchObject({ code: 'duplicateApiKey' })
    expect(connectionsForVenue('binance')).toHaveLength(1)
    expect(saveConnection).toHaveBeenCalledTimes(1)
  })

  it('discovers Binance spot + usdm markets as accounts and routes by market', async () => {
    const { addConnection, runtimeConnFor } = useConnections()
    const c = await addConnection('binance', {
      credentials: { apiKey: 'spotK', secret: 'spotS', futuresApiKey: 'futK', futuresSecret: 'futS' },
      environment: 'demo',
      label: 'BN testnet'
    })
    // Both markets the keys reach become selectable accounts; spot is the default.
    expect(c.accounts?.map((a) => a.id)).toEqual(['spot', 'usdm'])
    expect(c.defaultAccountId).toBe('spot')

    // Default -> spot; meta carries the secret and the demo->practice environment.
    const def = runtimeConnFor('binance')
    expect(def?.meta?.accountId).toBe('spot')
    expect(def?.meta?.environment).toBe('practice')
    expect(def?.meta?.secret).toBe('spotS')
    expect(def?.meta?.futuresApiKey).toBe('futK')

    // Target USD-M futures by account id or by label.
    expect(runtimeConnFor('binance', { account: 'usdm' })?.meta?.accountId).toBe('usdm')
    expect(runtimeConnFor('binance', { account: 'USD-M Futures' })?.meta?.accountId).toBe('usdm')
  })

  it('resolves a specific account within a single multi-account connection', () => {
    const { connections, runtimeConnFor } = useConnections()
    // One connection (one token) reaching two OANDA sub-accounts.
    connections.value = {
      x: {
        id: 'x',
        venueId: 'oanda',
        label: 'OANDA (demo)',
        environment: 'demo',
        scope: 'both',
        credentials: { apiKey: 'tok' },
        accounts: [
          { id: '001-001-1-001', label: 'Main' },
          { id: '001-001-1-002', label: 'Hedge' }
        ],
        defaultAccountId: '001-001-1-001',
        status: 'active',
        connectedAt: 1
      }
    }
    // Default -> first/default account.
    expect(runtimeConnFor('oanda')?.meta?.accountId).toBe('001-001-1-001')
    // By account id, and by account label, both pin the right sub-account.
    expect(runtimeConnFor('oanda', { account: '001-001-1-002' })?.meta?.accountId).toBe('001-001-1-002')
    expect(runtimeConnFor('oanda', { account: 'Hedge' })?.meta?.accountId).toBe('001-001-1-002')
    // connectionId + account narrows within that connection.
    expect(runtimeConnFor('oanda', { connectionId: 'x', account: 'Hedge' })?.meta?.accountId).toBe('001-001-1-002')
  })

  it('removeConnection drops it from state and persistence', async () => {
    const { addConnection, removeConnection, connectionsForVenue } = useConnections()
    const c = await addConnection('binance', { credentials: { apiKey: 'k', secret: 's' } })

    await removeConnection(c.id)

    expect(connectionsForVenue('binance')).toHaveLength(0)
    expect(deleteConnectionById).toHaveBeenCalledWith(c.id)
  })

  it('addConnection rejects a venue with no registry adapter', async () => {
    const { addConnection } = useConnections()
    await expect(addConnection('nope', { credentials: {} })).rejects.toThrow(/not available/)
  })

  it('providerInfo marks keyless venues connected and key-required ones not', () => {
    const { providerInfo } = useConnections()
    const info = providerInfo()
    // Keyless providers (binance) are always usable.
    expect(info.find((p) => p.id === 'binance')?.connected).toBe(true)
    // Key-required providers (oanda) are only connected once an account exists.
    expect(info.find((p) => p.id === 'oanda')?.connected).toBe(false)
  })

  it('isVenueConnected treats keyless/public venues as connected without a stored account', () => {
    const { isVenueConnected, connectionsForVenue } = useConnections()
    // Market keyless (public charts) and open-data services (no credential).
    expect(isVenueConnected('binance')).toBe(true)
    expect(isVenueConnected('open_meteo')).toBe(true)
    expect(isVenueConnected('frankfurter')).toBe(true)
    expect(isVenueConnected('world_bank')).toBe(true)
    expect(connectionsForVenue('open_meteo')).toHaveLength(0)
    // Key-required venues stay disconnected until an account is stored.
    expect(isVenueConnected('oanda')).toBe(false)
    expect(isVenueConnected('postgres')).toBe(false)
  })
})

// ---------------------------------------------------------------------------------
// App Lock: the store is the last place decrypted credentials live once the vault
// caches are emptied, and reloadFromStorage() cannot clear it in either mode —
// privacy-mode listings park on the unlock gate, cloud-mode listings take doLoad's
// `degraded` branch and carry the previous credentials straight back over. So the
// lock rewrites the store directly, synchronously, with no listing involved.
// ---------------------------------------------------------------------------------

describe('stripCredentialsForLock', () => {
  // Sibling describe: the file's other beforeEach belongs to describe('useConnections')
  // and does not run here, so reset the shared (useState) store explicitly.
  beforeEach(() => {
    useConnections().connections.value = {}
    vi.clearAllMocks()
    vi.stubGlobal('$fetch', vi.fn(async () => ({})))
  })

  it('empties credentials and flags them unavailable, keeping connections listed', async () => {
    const { addConnection, stripCredentialsForLock, connections } = useConnections()
    const a = await addConnection('binance', { credentials: { apiKey: 'k1', secret: 's1' }, label: 'A' })
    const b = await addConnection('binance', { credentials: { apiKey: 'k2', secret: 's2' }, label: 'B' })

    stripCredentialsForLock()

    // Still listed: a locked app should show what you connected, just not use it —
    // the same state a cloud listing degrades to when the vault is unreachable.
    expect(Object.keys(connections.value)).toHaveLength(2)
    for (const id of [a.id, b.id]) {
      expect(connections.value[id]!.credentials).toEqual({})
      expect(connections.value[id]!.credentialsUnavailable).toBe(true)
      expect(connections.value[id]!.label).toBeTruthy()
    }
  })

  it('does not read storage — a locked listing would hang or hand the keys back', async () => {
    const { addConnection, stripCredentialsForLock } = useConnections()
    await addConnection('binance', { credentials: { apiKey: 'k1', secret: 's1' } })
    vi.mocked(listConnections).mockClear()

    stripCredentialsForLock()

    expect(listConnections).not.toHaveBeenCalled()
  })

  it('leaves nothing for a later degraded reload to carry over', async () => {
    const { addConnection, stripCredentialsForLock, connections } = useConnections()
    const c = await addConnection('binance', { credentials: { apiKey: 'k1', secret: 's1' } })

    stripCredentialsForLock()

    // doLoad's anti-flap rule re-adopts `connections.value[id].credentials` when a
    // listing comes back degraded. Stripping to {} is what makes that a no-op
    // instead of a way back in.
    expect(Object.keys(connections.value[c.id]!.credentials)).toHaveLength(0)
  })
})
