// Cross-device credential freshness at the useConnections seam.
//
// Connection METADATA replicates as a user_docs row; the credentials live in the
// cloud vault, which has no feed of its own. So a remote change arrives here as
// "re-list the connections", and the two failure modes this file pins are the ones
// that made an API key added on one device unusable on another:
//
//  * a listing whose vault fetch FAILED comes back with empty credentials
//    (cloudListConnections degrades rather than throwing). Writing that over
//    connections this tab already holds keys for breaks working venues on one flaky
//    request — the phone-on-a-weak-link case. Keep what we have, stay un-`loaded` so
//    the next call retries.
//  * reloadFromStorage({ keepSecretsCache: true }) must NOT drop the vault cache: the
//    remote-change path has already refreshed it in place, and a reset would only
//    re-open the empty-credentials window the refresh exists to close.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Connection } from '~/connections/connectionTypes'

const listConnections = vi.fn<() => Promise<Connection[]>>(async () => [])
const resetConnectionSecretsCache = vi.fn()

vi.mock('~/connections/connectionDb', () => ({
  listConnections: (...args: []) => listConnections(...args),
  saveConnection: vi.fn(async (c: unknown) => c),
  deleteConnectionById: vi.fn(async () => {}),
  resetConnectionSecretsCache: (...args: []) => resetConnectionSecretsCache(...args)
}))
vi.mock('~/connections/connectionCatalog', () => ({
  getVenue: vi.fn(() => undefined),
  venueMatchesQuery: vi.fn(() => false)
}))
vi.mock('~/connections/connectionDocs', () => ({
  loadBrief: vi.fn(async () => null),
  listDocs: vi.fn(() => [])
}))

import { useConnections } from '~/composables/connections/useConnections'
import { setStorageMode } from '~/sync/mode'
import { hydrateVaultCache, __resetVaultCache } from '~/sync/vaultCache'

const OANDA: Connection = {
  id: 'conn-1',
  venueId: 'oanda',
  label: 'OANDA live',
  environment: 'live',
  scope: 'both',
  credentials: { apiKey: 'oanda-key' },
  accounts: [],
  status: 'active',
  connectedAt: 1
}

/** What a degraded cloud listing looks like: metadata intact, credentials gone. */
const OANDA_NO_CREDS: Connection = { ...OANDA, credentials: {} }

beforeEach(() => {
  vi.clearAllMocks()
  __resetVaultCache()
  setStorageMode('cloud')
  useConnections().connections.value = {}
  loadedFlag().value = false
})

/** `loaded` is internal to the composable; reach it through the same useState key. */
function loadedFlag() {
  return useState<boolean>('nexow:connections:loaded', () => false)
}

afterEach(() => {
  setStorageMode('local')
  vi.unstubAllGlobals()
})

describe('reloadFromStorage with a degraded vault', () => {
  it('keeps credentials this tab already holds instead of blanking them', async () => {
    const { connections, reloadFromStorage, runtimeConnFor } = useConnections()
    connections.value = { [OANDA.id]: OANDA }

    // The vault was never hydrated (the fetch failed), so the listing degrades.
    listConnections.mockResolvedValueOnce([OANDA_NO_CREDS])
    await reloadFromStorage({ keepSecretsCache: true })

    expect(connections.value[OANDA.id]?.credentials).toEqual({ apiKey: 'oanda-key' })
    expect(runtimeConnFor('oanda')?.apiKey).toBe('oanda-key')
    // Left un-loaded on purpose: the vault still owes us a fetch.
    expect(loadedFlag().value).toBe(false)
  })

  it('still adopts remote metadata changes while degraded', async () => {
    const { connections, reloadFromStorage } = useConnections()
    connections.value = { [OANDA.id]: OANDA }

    listConnections.mockResolvedValueOnce([{ ...OANDA_NO_CREDS, label: 'renamed elsewhere' }])
    await reloadFromStorage({ keepSecretsCache: true })

    expect(connections.value[OANDA.id]?.label).toBe('renamed elsewhere')
    expect(connections.value[OANDA.id]?.credentials).toEqual({ apiKey: 'oanda-key' })
  })

  it('retires the unreadable-secrets marker when it carries working credentials over', async () => {
    const { connections, reloadFromStorage, runtimeConnFor } = useConnections()
    connections.value = { [OANDA.id]: OANDA }

    // The driver flags the listing as unreadable, but this tab still holds a key
    // that works. Leaving the flag on would block a venue we can demonstrably reach.
    listConnections.mockResolvedValueOnce([{ ...OANDA_NO_CREDS, credentialsUnavailable: true }])
    await reloadFromStorage({ keepSecretsCache: true })

    expect(connections.value[OANDA.id]?.credentialsUnavailable).toBe(false)
    expect(runtimeConnFor('oanda')?.credentialsUnavailable).toBeUndefined()
    expect(runtimeConnFor('oanda')?.apiKey).toBe('oanda-key')
  })

  it('accepts a genuinely credential-less connection once the vault IS readable', async () => {
    vi.stubGlobal('$fetch', vi.fn(async () => ({ secrets: [], undecryptable: [] })))
    await hydrateVaultCache()

    const { connections, reloadFromStorage } = useConnections()
    connections.value = { [OANDA.id]: OANDA }

    // A hydrated vault reporting nothing means the credentials really are gone
    // (removed on another device) — not a failed read.
    listConnections.mockResolvedValueOnce([OANDA_NO_CREDS])
    await reloadFromStorage({ keepSecretsCache: true })

    expect(connections.value[OANDA.id]?.credentials).toEqual({})
    expect(loadedFlag().value).toBe(true)
  })
})

describe('reloadFromStorage secret-cache handling', () => {
  it('drops the vault cache by default (the account-switch path)', async () => {
    listConnections.mockResolvedValueOnce([])
    await useConnections().reloadFromStorage()
    expect(resetConnectionSecretsCache).toHaveBeenCalledTimes(1)
  })

  it('keeps it when the caller already refreshed the vault (the remote-change path)', async () => {
    listConnections.mockResolvedValueOnce([])
    await useConnections().reloadFromStorage({ keepSecretsCache: true })
    expect(resetConnectionSecretsCache).not.toHaveBeenCalled()
  })

  it('retires a listing already on the wire rather than answering with pre-change data', async () => {
    vi.stubGlobal('$fetch', vi.fn(async () => ({ secrets: [], undecryptable: [] })))
    await hydrateVaultCache()
    const { connections, ensureLoaded, reloadFromStorage } = useConnections()

    // A listing that started BEFORE the remote change; it resolves late with stale data.
    let releaseStale: (v: Connection[]) => void = () => {}
    listConnections.mockReturnValueOnce(new Promise<Connection[]>((r) => { releaseStale = r }))
    const stale = ensureLoaded()

    listConnections.mockResolvedValueOnce([OANDA])
    const fresh = reloadFromStorage({ keepSecretsCache: true })
    await fresh
    releaseStale([])
    await stale

    expect(connections.value[OANDA.id]?.credentials).toEqual({ apiKey: 'oanda-key' })
  })
})
