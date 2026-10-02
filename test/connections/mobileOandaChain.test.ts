// OANDA from the phone, end to end on the web side, with fakes at both edges.
//
// The fixture is the doc and vault value the mobile app writes when an OANDA
// practice token is connected from the phone (nexow-mobile:
// test/connector_chain_test.dart pins the same shape on its side). From there:
//
//   worker join (server/utils/mobileConnections.ts, scoped to the widget's code)
//   → the frame's source (~/connections/mobileConnections, Bearer)
//   → useConnections.runtimeConnFor — what the bridge's resolve() calls
//   → the OANDA adapter → the /api/connections/oanda proxy body
//
// Each arrow is a place the chain has broken before; the assertions name them.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('~/connections/connectionDb', () => ({
  listConnections: vi.fn(async () => []),
  saveConnection: vi.fn(async (c: unknown) => c),
  deleteConnectionById: vi.fn(async () => {})
}))

import { joinMobileConnections, widgetVenueScope } from '~~/server/utils/mobileConnections'
import { mobileConnectionsSource, resolveMissingAccounts } from '~/connections/mobileConnections'
import { useConnections } from '~/composables/connections/useConnections'
import { PROVIDERS } from '~/connections'
import { MOBILE_DIAG_HANDLER } from '~/connections/mobileDiagnostics'
import type { Connection } from '~/connections/connectionTypes'

const TOKEN = 'practice-token-0123456789abcdef0123456789abcdef'
const ACCOUNT = '101-004-1234567-001'

/** What the phone writes: user_docs `connection` doc + the vault value. */
const MOBILE_DOC = {
  id: '6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f',
  venueId: 'oanda',
  label: 'Oanda (demo)',
  environment: 'demo',
  scope: 'both',
  accounts: [{ id: ACCOUNT, label: 'Primary', currency: 'USD' }],
  defaultAccountId: ACCOUNT,
  status: 'active',
  connectedAt: 1_759_400_000_000,
  hasCredentials: true
}
const MOBILE_VAULT_VALUE = JSON.stringify({ apiKey: TOKEN })

const WIDGET_CODE = `export default async function render(ctx) {
  const candles = await ctx.data.history({ provider: 'oanda', symbol: 'EUR_USD', interval: '1m', limit: 2 })
  ctx.mount.textContent = String(candles.at(-1).close)
}`

const OANDA_CANDLES = {
  candles: [
    { time: '2026-10-02T10:00:00.000000000Z', mid: { o: '1.1000', h: '1.1010', l: '1.0990', c: '1.1005' }, volume: 10, complete: true },
    { time: '2026-10-02T10:01:00.000000000Z', mid: { o: '1.1005', h: '1.1012', l: '1.1001', c: '1.1008' }, volume: 7, complete: false }
  ]
}

async function workerListing() {
  return joinMobileConnections(
    [{ doc_id: MOBILE_DOC.id, data: MOBILE_DOC }],
    [{ name: `connection:${MOBILE_DOC.id}`, ciphertext: MOBILE_VAULT_VALUE, iv: 'iv', key_fingerprint: null }],
    widgetVenueScope(WIDGET_CODE),
    async (row) => row.ciphertext
  )
}

describe('OANDA practice, phone → frame → proxy', () => {
  const diag: Record<string, unknown>[] = []

  beforeEach(() => {
    const { connections, useSource } = useConnections()
    connections.value = {}
    useSource(null)
    diag.length = 0
    vi.stubGlobal('flutter_inappwebview', {
      callHandler: (name: string, event: Record<string, unknown>) => {
        if (name === MOBILE_DIAG_HANDLER) diag.push(event)
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('the worker hands the frame the token, the environment and the account', async () => {
    const listing = await workerListing()
    expect(listing.undecryptable).toEqual([])
    expect(listing.connections).toHaveLength(1)
    const joined = listing.connections[0]!
    expect(joined).toMatchObject({ venueId: 'oanda', environment: 'demo', defaultAccountId: ACCOUNT, credentials: { apiKey: TOKEN } })
    // The flag stays on the worker: the frame decides from the credentials themselves.
    expect(joined).not.toHaveProperty('hasCredentials')
    expect(joined.credentialsUnavailable).toBeUndefined()
  })

  it('the adapter reaches the practice proxy for the account, with the token', async () => {
    const listing = await workerListing()
    const fetchMock = vi.fn(async (url: string, _init?: { body?: Record<string, unknown> }) => {
      if (url === '/api/mobile/widgets/w-1/connections') return listing
      if (url === '/api/connections/oanda') return OANDA_CANDLES
      throw Object.assign(new Error(`unexpected ${url}`), { statusCode: 404 })
    })
    vi.stubGlobal('$fetch', fetchMock)

    const { useSource, ensureLoaded, runtimeConnFor, isVenueConnected } = useConnections()
    useSource(mobileConnectionsSource('w-1', 'bearer-1'))
    await ensureLoaded()
    expect(isVenueConnected('oanda')).toBe(true)

    const conn = runtimeConnFor('oanda')
    expect(conn).toMatchObject({ providerId: 'oanda', apiKey: TOKEN, meta: { environment: 'practice', accountId: ACCOUNT } })

    const candles = await PROVIDERS.oanda!.fetchHistory!({ provider: 'oanda', symbol: 'EUR/USD', interval: '1m', limit: 2 }, conn)
    expect(candles.at(-1)?.close).toBeCloseTo(1.1008)

    const proxied = fetchMock.mock.calls.find(([url]) => url === '/api/connections/oanda')!
    expect(proxied[1]?.body).toMatchObject({
      apiKey: TOKEN,
      environment: 'practice',
      path: `/v3/accounts/${ACCOUNT}/instruments/EUR_USD/candles`,
      query: { granularity: 'M1', count: 2, price: 'M' },
      method: 'GET'
    })

    // The app's journal was told the listing worked — and never saw the token.
    const listingEvent = diag.find((e) => e.step === 'listing')
    expect(listingEvent).toMatchObject({ ok: true, status: 200, count: 1, venues: ['oanda'] })
    expect(JSON.stringify(diag)).not.toContain(TOKEN)
  })

  it('a refused listing is reported with its status, and still throws', async () => {
    vi.stubGlobal('$fetch', vi.fn(async () => {
      throw Object.assign(new Error('Invalid mobile session token'), { statusCode: 401 })
    }))
    await expect(mobileConnectionsSource('w-1', 'bearer-1')()).rejects.toThrow()
    expect(diag).toContainEqual(expect.objectContaining({ step: 'listing', ok: false, status: 401 }))
  })
})

describe('resolveMissingAccounts — a multi-account venue saved unverified on the phone', () => {
  const base: Connection = {
    id: 'c-fxcm',
    venueId: 'fxcm',
    label: 'Fxcm (demo)',
    environment: 'demo',
    scope: 'both',
    credentials: { apiKey: 'fx-token' },
    accounts: [],
    status: 'unverified',
    connectedAt: 1
  }

  it('runs the web validator once and keeps the accounts it finds', async () => {
    const validate = vi.fn(async () => ({ environment: 'practice' as const, accounts: [{ id: 'A1', label: 'Main' }] }))
    const [conn] = await resolveMissingAccounts([base], { fxcm: { ...PROVIDERS.fxcm!, validate } })
    expect(validate).toHaveBeenCalledWith({ apiKey: 'fx-token', meta: { apiKey: 'fx-token', environment: 'practice' } })
    expect(conn).toMatchObject({ accounts: [{ id: 'A1' }], defaultAccountId: 'A1', environment: 'demo' })
  })

  it('leaves a record alone when it already has accounts, has no secret, or the check fails', async () => {
    const validate = vi.fn(async () => { throw new Error('rejected') })
    const providers = { fxcm: { ...PROVIDERS.fxcm!, validate } }
    const withAccounts = { ...base, accounts: [{ id: 'A0' }] }
    const unreadable = { ...base, credentials: {}, credentialsUnavailable: true }
    expect(await resolveMissingAccounts([withAccounts, unreadable], providers)).toEqual([withAccounts, unreadable])
    expect(validate).not.toHaveBeenCalled()
    expect(await resolveMissingAccounts([base], providers)).toEqual([base])
  })

  it('a single-account venue is never re-validated', async () => {
    const validate = vi.fn()
    const finnhub: Connection = { ...base, id: 'c-f', venueId: 'finnhub', environment: null }
    await resolveMissingAccounts([finnhub], { finnhub: { ...PROVIDERS.finnhub!, validate } })
    expect(validate).not.toHaveBeenCalled()
  })
})
