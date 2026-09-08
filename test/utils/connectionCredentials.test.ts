// The "we hold this connection but can't read its secrets" gate.
//
// Connection metadata and connection secrets travel on separate rails: metadata
// replicates through user_docs, secrets sit in the cloud vault encrypted under the
// deployment's NUXT_SECRETS_KEY. Deploy the app with a key that differs from the one
// that wrote a row and the vault answers 200 with that row listed `undecryptable` —
// the connection stays visible, `credentials` degrades to `{}`, and the empty map
// used to sail into a live request. Every connector proxy answers a credential-less
// call with `400 "Missing <Venue> API key"`, which from the widget is
// indistinguishable from the venue rejecting the account. That is the bug these
// tests pin shut: the degraded state must be NAMED at the persistence boundary and
// REFUSED at the runtime boundary, for every venue at once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  assertCredentialsAvailable,
  credentialsUnavailable,
  CredentialsUnavailableError
} from '~/connections/credentials'
import { toRuntimeConn, type Connection } from '~/connections/connectionTypes'

const cacheGetAll = vi.fn<() => unknown[]>(() => [])
const cacheGet = vi.fn<() => unknown>(() => undefined)
const cacheEntries = vi.fn<() => [string, unknown][]>(() => [])
const vaultCachePeek = vi.fn<(name: string) => string | undefined>(() => undefined)
const vaultCacheSet = vi.fn(async () => {})
const enqueueDoc = vi.fn()
const isCloudMode = vi.fn(() => true)

vi.mock('~/sync/mode', () => ({ isCloudMode: () => isCloudMode() }))
// PARTIAL mock. Only the three readers below are steered by this file; everything
// else comes from the real module. A full factory used to list just those three,
// so the day cloudDb started destructuring the child-collection index
// (cacheChildEntries / cacheChildOwners) this file stopped IMPORTING — vitest
// reports that as 8 skipped tests, which reads exactly like 8 deliberately
// disabled ones. importOriginal keeps the mock immune to a new export.
vi.mock('~/sync/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/cache')>()),
  cacheGetAll: (...a: unknown[]) => cacheGetAll(...(a as [])),
  cacheGet: (...a: unknown[]) => cacheGet(...(a as [])),
  cacheEntries: (...a: unknown[]) => cacheEntries(...(a as []))
}))
vi.mock('~/sync/outbox', () => ({ enqueueDoc: (...a: unknown[]) => enqueueDoc(...a) }))
vi.mock('~/sync/vaultCache', () => ({
  hydrateVaultCache: vi.fn(async () => {}),
  vaultCachePeek: (name: string) => vaultCachePeek(name),
  vaultCacheSet: (...a: unknown[]) => vaultCacheSet(...(a as [])),
  vaultCacheDelete: vi.fn(async () => {}),
  resetVaultSecretsCache: vi.fn(),
  surfaceVaultError: vi.fn()
}))

import { listConnections, saveConnection } from '~/connections/connectionDb'

const conn = (over: Partial<Connection> = {}): Connection => ({
  id: 'c-1',
  venueId: 'oanda',
  label: 'OANDA (demo)',
  environment: 'demo',
  scope: 'both',
  credentials: { apiKey: 'tok' },
  accounts: [{ id: '101-004-1-002' }],
  defaultAccountId: '101-004-1-002',
  status: 'active',
  connectedAt: 1,
  ...over
})

/** The replicated metadata doc: a Connection minus credentials, plus the flag that
 *  records whether the vault is supposed to be holding secrets for it. */
function metaDoc(over: Record<string, unknown> = {}) {
  const { credentials: _c, ...rest } = conn()
  return { ...rest, hasCredentials: true, ...over }
}

beforeEach(() => {
  vi.clearAllMocks()
  isCloudMode.mockReturnValue(true)
  vaultCachePeek.mockReturnValue(undefined)
  cacheGet.mockReturnValue(undefined)
  cacheGetAll.mockReturnValue([])
  cacheEntries.mockReturnValue([])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('assertCredentialsAvailable', () => {
  it('throws a typed, venue-named error for an unreadable connection', () => {
    const c = { providerId: 'oanda', apiKey: '', credentialsUnavailable: true }
    expect(() => assertCredentialsAvailable('OANDA', c)).toThrow(CredentialsUnavailableError)
    // The message must point at the real cause and the real fix — NOT at the venue.
    expect(() => assertCredentialsAvailable('OANDA', c)).toThrow(/could not be read on this device/)
    expect(() => assertCredentialsAvailable('OANDA', c)).toThrow(/re-enter its key/)
  })

  it('is a no-op for a healthy connection and for keyless venues (null)', () => {
    expect(() => assertCredentialsAvailable('OANDA', { providerId: 'oanda', apiKey: 'tok' })).not.toThrow()
    expect(() => assertCredentialsAvailable('Binance', null)).not.toThrow()
    expect(credentialsUnavailable(null)).toBe(false)
    expect(credentialsUnavailable({ providerId: 'x', apiKey: 'k' })).toBe(false)
  })
})

describe('toRuntimeConn', () => {
  it('carries the marker onto the runtime view the adapters receive', () => {
    const rc = toRuntimeConn(conn({ credentials: {}, credentialsUnavailable: true }))
    expect(rc.credentialsUnavailable).toBe(true)
    expect(rc.apiKey).toBe('')
    // Metadata still resolves — it is only the secret half that is missing.
    expect(rc.meta?.accountId).toBe('101-004-1-002')
  })

  it('leaves the marker off a healthy connection', () => {
    expect(toRuntimeConn(conn()).credentialsUnavailable).toBeUndefined()
  })
})

describe('cloud listing marks unreadable secrets', () => {
  it('flags a connection whose doc claims secrets the vault could not produce', async () => {
    cacheGetAll.mockReturnValue([metaDoc()])
    const [c] = await listConnections()
    expect(c!.credentialsUnavailable).toBe(true)
    expect(c!.credentials).toEqual({})
    // The connection stays LISTED — losing it would hide the thing needing repair.
    expect(c!.label).toBe('OANDA (demo)')
  })

  it('leaves a genuinely credential-less connection unflagged', async () => {
    cacheGetAll.mockReturnValue([metaDoc({ hasCredentials: false })])
    const [c] = await listConnections()
    expect(c!.credentialsUnavailable).toBeUndefined()
  })

  it('leaves a healthy connection unflagged once the vault produces its secrets', async () => {
    cacheGetAll.mockReturnValue([metaDoc()])
    vaultCachePeek.mockReturnValue(JSON.stringify({ apiKey: 'tok' }))
    const [c] = await listConnections()
    expect(c!.credentialsUnavailable).toBeUndefined()
    expect(c!.credentials).toEqual({ apiKey: 'tok' })
  })
})

describe('the marker never replicates', () => {
  it('is stripped from the doc a save enqueues', async () => {
    await saveConnection(conn({ credentialsUnavailable: true }))
    expect(enqueueDoc).toHaveBeenCalledTimes(1)
    const doc = enqueueDoc.mock.calls[0]![2] as Record<string, unknown>
    // One device's vault outage must not be broadcast to every other device.
    expect(doc).not.toHaveProperty('credentialsUnavailable')
    expect(doc.hasCredentials).toBe(true)
  })
})
