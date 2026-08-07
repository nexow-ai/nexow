import { describe, it, expect } from 'vitest'
import {
  PUBLISHABLE_DATA_METHODS,
  BLOCKED_DATA_METHODS,
  dataSignature,
  signatureKey,
  urlKey,
  endpointSlug,
  paramKey,
  stableStringify,
  isPublishableDataMethod,
  scalarParamsFor,
  opaqueParamsFor
} from '~/widgets/dataSignature'

describe('the publishable/blocked split', () => {
  it('never lets a money-moving or balance-revealing read be published', () => {
    // The list this asserts is the feature's safety story; changing it is a
    // product decision, not a refactor.
    for (const m of ['account', 'positions', 'order', 'closePosition', 'upsert', 'delete', 'scrape', 'http']) {
      expect(isPublishableDataMethod(m), `${m} must not be publishable`).toBe(false)
    }
  })

  it('classifies every method exactly once', () => {
    const overlap = PUBLISHABLE_DATA_METHODS.filter((m) => (BLOCKED_DATA_METHODS as readonly string[]).includes(m))
    expect(overlap).toEqual([])
    const all = [...PUBLISHABLE_DATA_METHODS, ...BLOCKED_DATA_METHODS]
    expect(new Set(all).size).toBe(all.length)
  })

  it('gives every publishable method a scalar and opaque spec', () => {
    // A method with no entry would silently publish zero params — i.e. one
    // endpoint answering for every possible request.
    for (const m of PUBLISHABLE_DATA_METHODS) {
      expect(scalarParamsFor(m), m).toBeDefined()
      expect(opaqueParamsFor(m), m).toBeDefined()
    }
  })

  it('never puts the author private routing in a public URL', () => {
    for (const m of PUBLISHABLE_DATA_METHODS) {
      expect(scalarParamsFor(m), m).not.toContain('connectionId')
      expect(scalarParamsFor(m), m).not.toContain('account')
      expect(scalarParamsFor(m), m).not.toContain('provider')
    }
  })
})

describe('dataSignature', () => {
  it('keeps the scalar params a method declares and drops the rest', () => {
    const call = dataSignature('history', 'oanda', {
      symbol: 'EUR_USD',
      interval: 'H1',
      limit: 500,
      connectionId: 'conn-private-id',
      account: '001-001-1234567-001',
      provider: 'oanda'
    })
    expect(call).toEqual({
      method: 'history',
      venueId: 'oanda',
      scalars: { symbol: 'EUR_USD', interval: 'H1', limit: 500 }
    })
  })

  it('refuses a blocked method', () => {
    expect(dataSignature('positions', 'oanda', {})).toBeNull()
    expect(dataSignature('order', 'oanda', { symbol: 'EUR_USD', units: 100 })).toBeNull()
  })

  it('normalizes subscribe to history — a feed is polled, never socketed', () => {
    const call = dataSignature('subscribe', 'oanda', { symbol: 'EUR_USD', interval: 'H1' })
    expect(call?.method).toBe('history')
  })

  it('routes large or nested params to the opaque half, never the URL', () => {
    const call = dataSignature('query', 'clickhouse', {
      sql: 'select toDate(ts) d, count() c from events group by d',
      limit: 100
    })
    expect(call?.scalars).toEqual({ limit: 100 })
    expect(call?.opaque).toEqual({ sql: 'select toDate(ts) d, count() c from events group by d' })
  })

  it('keeps a query vector out of the URL but inside the identity', () => {
    const a = dataSignature('search', 'qdrant', { collection: 'docs', vector: [0.1, 0.2], limit: 10 })
    const b = dataSignature('search', 'qdrant', { collection: 'docs', vector: [0.9, 0.8], limit: 10 })
    expect(a?.scalars).toEqual({ collection: 'docs', limit: 10 })
    // Same URL, different data — they must not collapse into one variant...
    expect(urlKey(a!)).toBe(urlKey(b!))
    expect(signatureKey(a!)).not.toBe(signatureKey(b!))
  })

  it('rejects a call whose scalar slot holds a non-scalar', () => {
    expect(dataSignature('history', 'oanda', { symbol: { toString: () => 'EUR_USD' } })).toBeNull()
  })

  it('returns null rather than throwing on junk — it runs in the bridge hot path', () => {
    expect(dataSignature('history', '', { symbol: 'X' })).toBeNull()
    expect(dataSignature('nonsense', 'oanda', {})).toBeNull()
    expect(dataSignature('history', 'oanda', undefined)).toEqual({
      method: 'history', venueId: 'oanda', scalars: {}
    })
  })

  it('ignores undefined and null params instead of freezing them', () => {
    const call = dataSignature('history', 'oanda', { symbol: 'EUR_USD', interval: undefined, limit: null })
    expect(call?.scalars).toEqual({ symbol: 'EUR_USD' })
  })
})

describe('identity and addressing', () => {
  it('is insensitive to param construction order', () => {
    const a = dataSignature('history', 'oanda', { symbol: 'EUR_USD', interval: 'H1' })!
    const b = dataSignature('history', 'oanda', { interval: 'H1', symbol: 'EUR_USD' })!
    expect(signatureKey(a)).toBe(signatureKey(b))
  })

  it('sorts nested object keys at every depth', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(stableStringify({ a: { c: 3, d: 2 }, b: 1 }))
  })

  it('separates variants that differ only in a scalar', () => {
    const eur = dataSignature('history', 'oanda', { symbol: 'EUR_USD' })!
    const gbp = dataSignature('history', 'oanda', { symbol: 'GBP_USD' })!
    expect(signatureKey(eur)).not.toBe(signatureKey(gbp))
    // ...but they share one endpoint, distinguished by ?symbol=
    expect(endpointSlug(eur)).toBe(endpointSlug(gbp))
  })

  it('builds a URL-safe slug, and disambiguates on request', () => {
    const call = dataSignature('venueGet', 'trading_economics', { path: '/historical' })!
    expect(endpointSlug(call)).toMatch(/^[a-z0-9-]+$/)
    expect(endpointSlug(call, true)).toMatch(/^venueget-trading-economics-[0-9a-f]{8}$/)
  })

  it('matches a query string to a variant regardless of number/string typing', () => {
    // A URL cannot preserve 5 vs '5', so the cache key must not either.
    expect(paramKey({ symbol: 'EUR_USD', limit: 500 })).toBe(paramKey({ limit: '500', symbol: 'EUR_USD' }))
  })

  it('produces a stable cache key for the empty-param case', () => {
    expect(paramKey({})).toBe('')
  })
})
