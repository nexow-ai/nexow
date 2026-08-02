// @vitest-environment node
//
// Pure-logic tests for the LMAX Public Data API helpers shared by the two LMAX
// venues (app/connectors/providers/lib/lmaxApi.ts) and the thin adapters built on
// them. No Nuxt environment needed — the `~` alias still resolves (vitest.config).

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHmac } from 'node:crypto'
import {
  foldTickIntoCandle,
  isLmaxTerminal,
  lmaxBucketStart,
  lmaxClosedMessage,
  lmaxInstrumentId,
  lmaxInstrumentsUrl,
  lmaxIntervalSeconds,
  lmaxTickerPrice,
  mapLmaxOrder,
  seedCandlesFromTicker,
  wsTickerPrice
} from '~/connections/providers/lib/lmaxApi'
import { lmax } from '~/connections/providers/lmax'
import { lmaxDigital } from '~/connections/providers/lmax-digital'
import { PROVIDERS, DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES } from '~/connections'
import { lmaxAuthMessage, lmaxServerRequest, lmaxSignature, LMAX_ACCOUNT_HOSTS } from '~~/server/utils/lmax'

describe('lmaxInstrumentId', () => {
  it('normalizes separators to a lowercase hyphen slug', () => {
    expect(lmaxInstrumentId('EUR/USD', 'eur-usd')).toBe('eur-usd')
    expect(lmaxInstrumentId('btc_usd', 'btc-usd')).toBe('btc-usd')
    expect(lmaxInstrumentId('ETH-BTC', 'btc-usd')).toBe('eth-btc')
    expect(lmaxInstrumentId('USD JPY', 'eur-usd')).toBe('usd-jpy')
  })

  it('splits a bare 6-letter FX token 3/3', () => {
    expect(lmaxInstrumentId('eurusd', 'eur-usd')).toBe('eur-usd')
    expect(lmaxInstrumentId('BTCUSD', 'btc-usd')).toBe('btc-usd')
  })

  it('falls back to the venue default for empty input', () => {
    expect(lmaxInstrumentId('', 'btc-usd')).toBe('btc-usd')
  })
})

describe('lmaxIntervalSeconds', () => {
  it('maps intervals to bucket seconds, defaulting to 1h', () => {
    expect(lmaxIntervalSeconds('1m')).toBe(60)
    expect(lmaxIntervalSeconds('1h')).toBe(3600)
    expect(lmaxIntervalSeconds('1d')).toBe(86400)
    expect(lmaxIntervalSeconds('nope')).toBe(3600)
    expect(lmaxIntervalSeconds(undefined)).toBe(3600)
  })
})

describe('lmaxBucketStart + foldTickIntoCandle', () => {
  it('buckets a timestamp to the start of its interval', () => {
    expect(lmaxBucketStart(3600 * 13 + 37 * 60 + 20, 3600)).toBe(3600 * 13)
    expect(lmaxBucketStart(125, 60)).toBe(120)
  })

  it('synthesizes a live candle from ticks, rolling at the bucket boundary', () => {
    const iv = 60
    let c = foldTickIntoCandle(null, 100, 70, iv)
    expect(c).toEqual({ time: 60, open: 100, high: 100, low: 100, close: 100, volume: 0 })
    c = foldTickIntoCandle(c, 105, 80, iv)
    c = foldTickIntoCandle(c, 95, 90, iv)
    expect(c).toEqual({ time: 60, open: 100, high: 105, low: 95, close: 95, volume: 0 })
    // A tick in the next bucket (t=130 → start 120) opens a fresh candle.
    c = foldTickIntoCandle(c, 98, 130, iv)
    expect(c).toEqual({ time: 120, open: 98, high: 98, low: 98, close: 98, volume: 0 })
  })
})

describe('lmaxTickerPrice', () => {
  it('prefers last_price, falls back to the bid/ask mid', () => {
    expect(lmaxTickerPrice({ last_price: '58709.87', best_bid: '1', best_ask: '2' })).toBe(58709.87)
    expect(lmaxTickerPrice({ best_bid: '10', best_ask: '12' })).toBe(11)
    expect(lmaxTickerPrice({ best_bid: '10' })).toBe(10)
    expect(lmaxTickerPrice({})).toBeUndefined()
  })
})

describe('seedCandlesFromTicker', () => {
  const ticker = { session_open: '100', session_high: '110', session_low: '90', last_price: '105' }

  it('builds a real session OHLC bar for day+ intervals', () => {
    const [c] = seedCandlesFromTicker(ticker, 86400, 86400 * 5 + 10)
    expect(c).toMatchObject({ time: 86400 * 5, open: 100, high: 110, low: 90, close: 105 })
  })

  it('seeds a flat bar at the last price for intraday intervals', () => {
    const [c] = seedCandlesFromTicker(ticker, 3600, 3600 * 4 + 10)
    expect(c).toEqual({ time: 3600 * 4, open: 105, high: 105, low: 105, close: 105, volume: 0 })
  })

  it('returns no candle when the ticker carries no usable price', () => {
    expect(seedCandlesFromTicker({}, 3600, 1000)).toEqual([])
  })
})

describe('wsTickerPrice', () => {
  it('extracts the matching instrument price from assorted frame shapes', () => {
    expect(wsTickerPrice({ type: 'TICKER', instrument_id: 'btc-usd', last_price: '58709.87' }, 'btc-usd')).toBe(58709.87)
    // Nested wrapper objects.
    expect(wsTickerPrice({ body: { instrument_id: 'btc-usd', last_price: '100' } }, 'btc-usd')).toBe(100)
    // Array of tickers — pick the matching instrument.
    expect(
      wsTickerPrice([{ instrument_id: 'eth-usd', last_price: '1' }, { instrument_id: 'btc-usd', last_price: '2' }], 'btc-usd')
    ).toBe(2)
    // Bid/ask mid fallback inside a channel wrapper.
    expect(wsTickerPrice({ channels: [{ instrument_id: 'btc-usd', best_bid: '10', best_ask: '12' }] }, 'btc-usd')).toBe(11)
  })

  it('ignores non-matching instruments and control frames', () => {
    expect(wsTickerPrice({ instrument_id: 'eth-usd', last_price: '1' }, 'btc-usd')).toBeUndefined()
    expect(wsTickerPrice({ type: 'SUBSCRIPTIONS', channels: [] }, 'btc-usd')).toBeUndefined()
    expect(wsTickerPrice('not-json', 'btc-usd')).toBeUndefined()
  })
})

describe('LMAX provider adapters', () => {
  it('LMAX Exchange: keyless public data + keyed trading FX provider', () => {
    expect(lmax.id).toBe('lmax')
    expect(lmax.name).toBe('LMAX Exchange')
    // Public market data is keyless; a key only unlocks trading/account.
    expect(lmax.requiresKey).toBe(false)
    expect(lmax.scopes).toEqual(['both'])
    expect(lmax.spec?.symbolExamples).toContain('eur-usd')
    expect(typeof lmax.fetchHistory).toBe('function')
    expect(typeof lmax.subscribe).toBe('function')
    // Trading + account surface is present.
    expect(typeof lmax.validate).toBe('function')
    expect(typeof lmax.placeOrder).toBe('function')
    expect(typeof lmax.closePosition).toBe('function')
    expect(typeof lmax.fetchAccount).toBe('function')
    expect(typeof lmax.fetchPositions).toBe('function')
  })

  it('LMAX Digital: keyless public data + keyed trading crypto provider', () => {
    expect(lmaxDigital.id).toBe('lmax_digital')
    expect(lmaxDigital.name).toBe('LMAX Digital')
    expect(lmaxDigital.requiresKey).toBe(false)
    expect(lmaxDigital.scopes).toEqual(['both'])
    expect(lmaxDigital.spec?.symbolExamples).toContain('btc-usd')
    expect(typeof lmaxDigital.placeOrder).toBe('function')
  })

  it('both are registered in the provider registry', () => {
    expect(PROVIDERS.lmax).toBe(lmax)
    expect(PROVIDERS.lmax_digital).toBe(lmaxDigital)
  })

  it('keyed calls are proxy-only: the browser-direct toggle is locked off (like Binance)', () => {
    // Public market data is always browser-direct, but the keyed Account-API calls
    // sign with the secret server-side, so neither venue is a working direct flag.
    expect(DIRECT_FLAG_KEYS).not.toHaveProperty('lmax')
    expect(DIRECT_FLAG_KEYS).not.toHaveProperty('lmax_digital')
    expect(DIRECT_BLOCKED_VENUES.lmax).toBe('connections.detail.directBlockedLmax')
    expect(DIRECT_BLOCKED_VENUES.lmax_digital).toBe('connections.detail.directBlockedLmax')
  })
})

describe('closed-session reporting (LmaxDataError)', () => {
  // LMAX answers a ticker whose trading session is CLOSED with 204 No Content.
  // That used to unwind into an empty candle array and a permanently blank chart
  // with no message — the "keyless public data that isn't" case. These pin the
  // contract that lets the widget say what is actually happening.
  it('isLmaxTerminal separates unrecoverable states from retryable ones', () => {
    const closed = Object.assign(new Error('closed'), { terminal: true, sessionClosed: true })
    const rateLimited = new Error('LMAX rate limit reached (1 request/second) — retrying shortly.')
    expect(isLmaxTerminal(closed)).toBe(true)
    expect(isLmaxTerminal(rateLimited)).toBe(false)
    // Never throws on the shapes a catch block really sees.
    expect(isLmaxTerminal(null)).toBe(false)
    expect(isLmaxTerminal(undefined)).toBe(false)
    expect(isLmaxTerminal('a string rejection')).toBe(false)
  })

  it('lmaxClosedMessage names the instrument and points at the 24/7 alternative', () => {
    const msg = lmaxClosedMessage('eur-usd')
    expect(msg).toContain('eur-usd')
    expect(msg).toMatch(/trading session is closed/i)
    // The actionable half: LMAX Digital quotes at any hour.
    expect(msg).toMatch(/24\/7/)
  })

  it('lmaxInstrumentsUrl builds the keyless catalog URL for a host', () => {
    expect(lmaxInstrumentsUrl('https://example.lmax.com')).toBe('https://example.lmax.com/v1/instruments')
  })

  it('seedCandlesFromTicker yields nothing for an unquoted ticker — hence the error path', () => {
    // The empty body a 204 parses to carries no price, so there is no bar to seed
    // and no stream tick coming either: returning [] silently is the bug.
    expect(seedCandlesFromTicker({}, 3600, 1_700_000_000)).toEqual([])
  })
})

describe('mapLmaxOrder', () => {
  it('maps a filled BID order to signed units + average price', () => {
    const r = mapLmaxOrder(
      'lmax',
      {
        order_id: 'o1',
        instrument_id: 'eur-usd',
        side: 'BID',
        matched_quantity: '80000.0000',
        unfilled_quantity: '0.0000',
        cancelled_quantity: '40000.0000',
        matched_cost: '88000.00000'
      },
      'eur-usd'
    )
    expect(r).toMatchObject({ provider: 'lmax', status: 'filled', orderId: 'o1', instrument: 'eur-usd', units: 80000 })
    expect(r.price).toBeCloseTo(1.1, 6)
  })

  it('signs ASK fills negative', () => {
    const r = mapLmaxOrder('lmax_digital', { side: 'ASK', matched_quantity: '0.5000', matched_cost: '30000.00000', instrument_id: 'btc-usd' }, 'btc-usd')
    expect(r.units).toBe(-0.5)
    expect(r.status).toBe('filled')
  })

  it('reports a resting limit as pending and an all-cancelled order as cancelled', () => {
    expect(
      mapLmaxOrder('lmax', { side: 'BID', matched_quantity: '0', unfilled_quantity: '70000', quantity: '70000' }, 'eur-usd')
    ).toMatchObject({ status: 'pending', units: 70000, price: undefined })
    expect(
      mapLmaxOrder('lmax', { side: 'BID', matched_quantity: '0', unfilled_quantity: '0', cancelled_quantity: '70000' }, 'eur-usd')
    ).toMatchObject({ status: 'cancelled' })
  })
})

describe('LMAX Account API signing (server)', () => {
  it('signs client_key_id + nonce + timestamp with base64-decoded secret', () => {
    const secret = Buffer.from('a-very-secret-key').toString('base64')
    const sig = lmaxSignature(secret, 'key-1', '12345', '2024-01-21T22:24:55.874Z')
    const expected = createHmac('sha256', Buffer.from(secret, 'base64'))
      .update('key-1' + '12345' + '2024-01-21T22:24:55.874Z')
      .digest('base64')
    expect(sig).toBe(expected)
  })

  it('builds the message in the exact client_key_id+nonce+timestamp order', () => {
    expect(lmaxAuthMessage('k', 'n', 't')).toBe('knt')
  })

  it('maps venues + environments to the right Account API hosts', () => {
    expect(LMAX_ACCOUNT_HOSTS.lmax!.live).toBe('https://account-api.london.lmax.com')
    expect(LMAX_ACCOUNT_HOSTS.lmax!.practice).toBe('https://account-api.london-demo.lmax.com')
    expect(LMAX_ACCOUNT_HOSTS.lmax_digital!.live).toBe('https://account-api.london-digital.lmax.com')
    expect(LMAX_ACCOUNT_HOSTS.lmax_digital!.practice).toBe('https://account-api.digital-uat.lmax.com')
  })
})

// The bearer-token cache behind /api/connections/lmax.
//
// REGRESSION. The key used to be `${host}|${clientKeyId}` and a cache hit
// returned before `authenticate` ever ran. The route is unauthenticated by
// design and `client_key_id` is an account identifier, not a secret — so within
// the 4-minute TTL of a victim's own request, anyone who knew their key id could
// POST any non-blank secret and have it served the cached token, executing
// against the victim's account with no signature ever verified.
describe('lmaxServerRequest token cache', () => {
  const VICTIM = Buffer.from('victim-secret').toString('base64')
  const ATTACKER = Buffer.from('attacker-guess').toString('base64')

  let calls: { url: string, init: Record<string, unknown> }[] = []
  let authFails: boolean
  const originalFetch = globalThis.$fetch

  beforeEach(() => {
    calls = []
    authFails = false
    // A fresh key id per case: the cache is module-global and survives between
    // tests in a file.
    globalThis.$fetch = (async (url: string, init: Record<string, unknown> = {}) => {
      calls.push({ url, init })
      if (url.endsWith('/v1/authenticate')) {
        if (authFails) throw Object.assign(new Error('bad signature'), { status: 401 })
        return { token: `token-for-${calls.length}` }
      }
      return { ok: true }
    }) as unknown as typeof globalThis.$fetch
  })

  afterEach(() => {
    globalThis.$fetch = originalFetch
  })

  const request = (clientKeyId: string, secret: string) =>
    lmaxServerRequest({
      venueId: 'lmax',
      environment: 'live',
      clientKeyId,
      secret,
      method: 'GET',
      path: '/v1/account'
    })

  const authCalls = () => calls.filter(c => c.url.endsWith('/v1/authenticate'))
  const bearers = () =>
    calls
      .filter(c => !c.url.endsWith('/v1/authenticate'))
      .map(c => (c.init.headers as Record<string, string>).Authorization)

  it('reuses the token for a repeat call with the SAME secret', async () => {
    const key = `key-reuse-${Date.now()}`
    await request(key, VICTIM)
    await request(key, VICTIM)

    expect(authCalls()).toHaveLength(1)
    expect(bearers()[0]).toBe(bearers()[1])
  })

  // The whole point: a different secret must not ride the victim's token.
  it('does not serve a cached token to a different secret', async () => {
    const key = `key-attack-${Date.now()}`
    await request(key, VICTIM)
    const victimToken = bearers()[0]

    authFails = true
    await expect(request(key, ATTACKER)).rejects.toThrow()

    // It had to go and authenticate rather than being handed the cached token.
    expect(authCalls()).toHaveLength(2)
    expect(authCalls()[1]!.init.body).toMatchObject({ client_key_id: key })
    // And the victim's token never reached an outbound request for the attacker.
    expect(bearers()).toEqual([victimToken])
  })

  // A wrong secret that DOES authenticate upstream (a second legitimate key on
  // the same account) still gets its own entry rather than sharing one.
  it('keeps a separate entry per secret', async () => {
    const key = `key-two-${Date.now()}`
    await request(key, VICTIM)
    await request(key, ATTACKER)
    await request(key, VICTIM)

    expect(authCalls()).toHaveLength(2)
    // Third call was the victim again — served from cache, same token as the first.
    expect(bearers()[2]).toBe(bearers()[0])
    expect(bearers()[1]).not.toBe(bearers()[0])
  })

  // The secret must not be recoverable from anything the cache holds.
  it('never stores the secret itself in the key', async () => {
    const key = `key-digest-${Date.now()}`
    await request(key, VICTIM)

    const serialized = JSON.stringify(calls)
    expect(serialized).not.toContain(VICTIM)
  })
})
