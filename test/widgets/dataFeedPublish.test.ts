import { describe, it, expect } from 'vitest'
import { buildFeedEndpoints, feedVenues, MAX_ENUM_VALUES } from '~/widgets/dataFeedPublish'
import { dataSignature, type WidgetDataCall } from '~/widgets/dataSignature'

const call = (method: string, venue: string, params: Record<string, unknown>): WidgetDataCall =>
  dataSignature(method, venue, params)!

const opts = {
  connectionIdFor: (venueId: string) => ({ oanda: 'conn-oanda', clickhouse: 'conn-ch' }[venueId] ?? null),
  requiresKey: (venueId: string) => venueId !== 'open_meteo'
}

describe('buildFeedEndpoints', () => {
  it('folds calls that differ only in a scalar into ONE endpoint', () => {
    const out = buildFeedEndpoints([
      call('history', 'oanda', { symbol: 'EUR_USD', interval: 'H1' }),
      call('history', 'oanda', { symbol: 'GBP_USD', interval: 'H1' })
    ], opts)
    expect(out).toHaveLength(1)
    expect(out[0]!.slug).toBe('history-oanda')
    expect(out[0]!.paramEnum.symbol).toEqual(['EUR_USD', 'GBP_USD'])
    expect(out[0]!.paramEnum.interval).toEqual(['H1'])
    expect(out[0]!.callCount).toBe(2)
  })

  it('never publishes a keyless venue — the viewer can already reach it', () => {
    expect(buildFeedEndpoints([call('history', 'open_meteo', { symbol: 'x' })], opts)).toEqual([])
  })

  it('drops an endpoint with no resolvable connection rather than publishing a dangling one', () => {
    expect(buildFeedEndpoints([call('history', 'binance', { symbol: 'BTCUSDT' })], opts)).toEqual([])
  })

  it('gives every endpoint a credential to burn', () => {
    const out = buildFeedEndpoints([call('history', 'oanda', { symbol: 'EUR_USD' })], opts)
    expect(out[0]!.connectionId).toBe('conn-oanda')
  })

  it('splits two SQL queries into two endpoints — a URL cannot tell them apart', () => {
    const out = buildFeedEndpoints([
      call('query', 'clickhouse', { sql: 'select 1', limit: 10 }),
      call('query', 'clickhouse', { sql: 'select 2', limit: 10 })
    ], opts)
    expect(out).toHaveLength(2)
    // ...and each gets a distinct, disambiguated slug
    expect(new Set(out.map((d) => d.slug)).size).toBe(2)
    for (const d of out) expect(d.slug).toMatch(/^query-clickhouse-[0-9a-f]{8}$/)
  })

  it('carries the opaque half so the server can replay it', () => {
    const out = buildFeedEndpoints([call('query', 'clickhouse', { sql: 'select 1' })], opts)
    expect(out[0]!.opaque).toEqual({ sql: 'select 1' })
    // and it is NOT reachable as a URL param
    expect(out[0]!.paramEnum.sql).toBeUndefined()
  })

  it('deduplicates identical repeated calls', () => {
    const out = buildFeedEndpoints([
      call('history', 'oanda', { symbol: 'EUR_USD' }),
      call('history', 'oanda', { symbol: 'EUR_USD' }),
      call('history', 'oanda', { symbol: 'EUR_USD' })
    ], opts)
    expect(out[0]!.callCount).toBe(1)
    expect(out[0]!.paramEnum.symbol).toEqual(['EUR_USD'])
  })

  it('refuses an endpoint whose param varies beyond the cap', () => {
    const many = Array.from({ length: MAX_ENUM_VALUES + 1 }, (_, i) =>
      call('history', 'oanda', { symbol: `SYM_${i}` }))
    expect(buildFeedEndpoints(many, opts)).toEqual([])
  })

  it('refuses a group where a param is present on some calls and absent on others', () => {
    // The server requires every published param on every request, so serving this
    // would 404 exactly the calls that omitted it.
    const out = buildFeedEndpoints([
      call('history', 'oanda', { symbol: 'EUR_USD', interval: 'H1' }),
      call('history', 'oanda', { symbol: 'GBP_USD' })
    ], opts)
    expect(out).toEqual([])
  })

  it('is deterministic — republishing an unchanged widget keeps its URLs', () => {
    const input = [
      call('history', 'oanda', { symbol: 'GBP_USD' }),
      call('history', 'oanda', { symbol: 'EUR_USD' })
    ]
    const a = buildFeedEndpoints(input, opts)
    const b = buildFeedEndpoints([...input].reverse(), opts)
    expect(a.map((d) => d.slug)).toEqual(b.map((d) => d.slug))
  })

  it('caps the endpoint count so the publish RPC never rejects the whole batch', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      call('query', 'clickhouse', { sql: `select ${i}` }))
    expect(buildFeedEndpoints(many, opts).length).toBeLessThanOrEqual(12)
  })

  it('names the venues for the confirm screen', () => {
    const out = buildFeedEndpoints([
      call('history', 'oanda', { symbol: 'EUR_USD' }),
      call('query', 'clickhouse', { sql: 'select 1' })
    ], opts)
    expect(feedVenues(out).sort()).toEqual(['clickhouse', 'oanda'])
  })
})
