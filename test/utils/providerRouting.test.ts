// SCALABILITY_BACKLOG #45 — the highest-value slice: drive the real provider
// adapters (via the exported PROVIDERS registry) and assert the direct/proxy
// ROUTING SWITCH end-to-end, not just the flag read (connectionDirect.test.ts covers
// the read). This guards the BYOK key-leak seam directly:
//   • flag OFF (default) → the call posts to our own /api/connections/* proxy and the
//     raw key/secret NEVER travels to a third-party host.
//   • flag ON  (opt-in)  → the call hits the venue host directly with the venue's
//     auth header, and does NOT also hit our proxy.
// A regression in either branch silently misroutes or leaks a live BYOK credential,
// which is why #45 rates this above broad response-mapping coverage.
//
// Runs in the default `nuxt` environment so `import.meta.client` is true (the flag
// short-circuits to false on the server), localStorage (happy-dom) exists, and
// `$fetch` is a stubbable global — mirroring useConnections.test.ts / connectionDirect.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PROVIDERS, directFlagStorageKey } from '~/connections'

const OANDA_KEY = 'OANDA-SECRET-TOKEN-do-not-leak'
const ALPACA_KEY = 'ALPACA-KEY-ID-do-not-leak'

// Both venues' validate() make GET-only reads; one canned shape satisfies every
// call (extra fields are ignored). Returns a fresh mock each time so call logs
// don't bleed across tests.
function stubFetch() {
  // The parameters are DECLARED even though the body ignores them: without a
  // signature the mock's call tuple is `[]`, and every `calls[0][0]` below becomes
  // "tuple of length 0 has no element at index 0" — the URL assertions that are the
  // whole point of this file would not type-check.
  const mock = vi.fn(async (_url: string, _opts?: Record<string, any>) => ({
    // OANDA reads `.accounts` (list) then `.account` (per-account summary);
    // Alpaca's /v2/account returns the account fields at the TOP level. One object
    // with all keys satisfies both — each venue ignores the fields it doesn't read.
    accounts: [{ id: '001-abc' }],
    account: { alias: 'Main', currency: 'USD' },
    account_number: '001-abc',
    id: '001-abc',
    currency: 'USD'
  }))
  vi.stubGlobal('$fetch', mock)
  return mock
}

/** PROVIDERS is keyed by venue id, so a read off it is `Provider | undefined`. Both
 *  venues register at module load; a miss means the registry broke, not that this
 *  test should quietly skip its leak assertions. */
function provider(id: 'oanda' | 'alpaca') {
  const p = PROVIDERS[id]
  if (!p) throw new Error(`provider ${id} is not registered`)
  return p
}

/** Every URL a run touched, as strings — used to assert the leak invariants. */
function urls(mock: ReturnType<typeof stubFetch>): string[] {
  return mock.mock.calls.map((c) => String(c[0]))
}

describe('provider direct/proxy routing (BYOK key-leak seam, #45)', () => {
  beforeEach(() => {
    localStorage.removeItem(directFlagStorageKey('oanda'))
    localStorage.removeItem(directFlagStorageKey('alpaca'))
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    localStorage.removeItem(directFlagStorageKey('oanda'))
    localStorage.removeItem(directFlagStorageKey('alpaca'))
    vi.unstubAllGlobals()
  })

  describe('OANDA (Bearer-token venue)', () => {
    it('proxy mode (default): posts to /api/connections/oanda, key in body, never to a third-party host', async () => {
      const fetchMock = stubFetch()
      await provider('oanda').validate!({ apiKey: OANDA_KEY, meta: { environment: 'practice' } })

      const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, any>]
      expect(url).toBe('/api/connections/oanda')
      expect(opts.method).toBe('POST')
      expect(opts.body.apiKey).toBe(OANDA_KEY)
      // Invariant: with the flag off, NOTHING leaves for an external host, and the
      // key is never placed in an Authorization header on the wire.
      for (const u of urls(fetchMock)) {
        expect(u.startsWith('http')).toBe(false)
        expect(u).toContain('/api/connections/')
      }
    })

    it('direct mode (opt-in): calls the OANDA host with Authorization: Bearer <key>, not our proxy', async () => {
      localStorage.setItem(directFlagStorageKey('oanda'), '1')
      const fetchMock = stubFetch()
      await provider('oanda').validate!({ apiKey: OANDA_KEY, meta: { environment: 'practice' } })

      const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, any>]
      expect(url).toMatch(/^https:\/\/api-fxpractice\.oanda\.com\/v3\/accounts/)
      expect(opts.headers.Authorization).toBe(`Bearer ${OANDA_KEY}`)
      // Invariant: direct mode must not ALSO forward through our proxy.
      for (const u of urls(fetchMock)) expect(u).not.toContain('/api/connections/')
    })
  })

  describe('Alpaca (APCA-header venue)', () => {
    it('proxy mode (default): posts to /api/connections/alpaca, key in body, never to a third-party host', async () => {
      const fetchMock = stubFetch()
      await provider('alpaca').validate!({ apiKey: ALPACA_KEY, meta: { environment: 'practice' } })

      const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, any>]
      expect(url).toBe('/api/connections/alpaca')
      expect(opts.method).toBe('POST')
      expect(opts.body.apiKey).toBe(ALPACA_KEY)
      for (const u of urls(fetchMock)) {
        expect(u.startsWith('http')).toBe(false)
        expect(u).toContain('/api/connections/')
      }
    })

    it('direct mode (opt-in): calls the Alpaca host with the APCA-API-KEY-ID header, not our proxy', async () => {
      localStorage.setItem(directFlagStorageKey('alpaca'), '1')
      const fetchMock = stubFetch()
      await provider('alpaca').validate!({ apiKey: ALPACA_KEY, meta: { environment: 'practice' } })

      const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, any>]
      expect(url).toMatch(/^https:\/\/[^/]*alpaca\.markets\//)
      expect(opts.headers['APCA-API-KEY-ID']).toBe(ALPACA_KEY)
      for (const u of urls(fetchMock)) expect(u).not.toContain('/api/connections/')
    })
  })
})

// Response-mapping coverage (the secondary #45 ask): drive fetchHistory through the
// public adapter with the raw venue JSON mocked, and assert the normalized Candle[].
// The map* helpers aren't exported, so this is the intended way to test them.
describe('provider response mapping (#45)', () => {
  beforeEach(() => {
    localStorage.removeItem(directFlagStorageKey('oanda')) // proxy mode
  })
  afterEach(() => vi.unstubAllGlobals())

  it('OANDA fetchHistory maps mid candles to numeric Candles and drops rows without mid', async () => {
    // Declared parameters, for the same reason as stubFetch above.
    const fetchMock = vi.fn(async (_url: string, _opts?: Record<string, any>) => ({
      candles: [
        { time: '2024-01-01T00:00:00.000Z', volume: 100, complete: true, mid: { o: '1.1000', h: '1.1050', l: '1.0980', c: '1.1020' } },
        { time: '2024-01-01T01:00:00.000Z', volume: 7, complete: false }, // no `mid` → dropped
        { time: '2024-01-01T02:00:00.000Z', volume: 50, complete: true, mid: { o: '1.1020', h: '1.1080', l: '1.1010', c: '1.1070' } }
      ]
    }))
    vi.stubGlobal('$fetch', fetchMock)

    const conn = { providerId: 'oanda', apiKey: OANDA_KEY, meta: { accountId: '001-abc', environment: 'practice' } }
    const candles = await provider('oanda').fetchHistory({ symbol: 'EUR_USD', interval: '1h', limit: 300 }, conn as any)

    // Read went through the proxy (flag off), and only the two mid-bearing rows map.
    expect(String(fetchMock.mock.calls[0]![0])).toBe('/api/connections/oanda')
    expect(candles).toHaveLength(2)
    // String OHLC coerced to numbers; RFC3339 time → unix seconds; volume passthrough.
    expect(candles[0]).toEqual({
      time: Math.floor(Date.parse('2024-01-01T00:00:00.000Z') / 1000),
      open: 1.1,
      high: 1.105,
      low: 1.098,
      close: 1.102,
      volume: 100
    })
    expect(candles[1]!.close).toBe(1.107)
    expect(typeof candles[1]!.time).toBe('number')
  })
})
