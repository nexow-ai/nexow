import { describe, it, expect } from 'vitest'
import { filterCatalog, getCatalog, getVenue, validCapabilitiesFor, venueMatchesQuery, CAPABILITIES } from '~/connectors/connectionCatalog'

describe('connectionCatalog', () => {
  it('exposes the capability facet options', () => {
    expect(CAPABILITIES).toEqual(['trading', 'data', 'db'])
  })

  it('assigns one exclusive capability category and flags db connectors', () => {
    // Tradeable venues ('both' scope) are Trading-only — NOT Data.
    expect(getVenue('oanda')?.capabilities).toEqual(['trading'])
    expect(getVenue('binance')?.capabilities).toEqual(['trading'])
    // A read-only feed is Data.
    expect(getVenue('polygon_io')?.capabilities).toEqual(['data'])

    const pg = getVenue('postgres')
    expect(pg?.kind).toBe('db')
    expect(pg?.capabilities).toEqual(['db'])
    // DB connectors are future/coming-soon — never "available".
    expect(pg?.available).toBe(false)
  })

  it('marks Alpaca available with a trading capability', () => {
    const alpaca = getVenue('alpaca')
    // A 'both' scope broker with a registered provider adapter is connectable.
    expect(alpaca?.available).toBe(true)
    expect(alpaca?.capabilities).toEqual(['trading'])
  })

  it('resolves nested icon and banner logos for OANDA', () => {
    const oanda = getVenue('oanda')
    expect(oanda?.logoUrl).toMatch(/oanda-icon/)
    expect(oanda?.bannerLogoUrl).toMatch(/oanda-logo/)
    expect(oanda?.logoFit).toBe('cover')
    expect(oanda?.links?.apiKey?.url).toContain('oanda.com')
    expect(oanda?.links?.officialDocs?.url).toContain('developer.oanda.com')
  })

  it('flags available-but-untested venues as beta, keeping Alpaca/OANDA stable', () => {
    // The two end-to-end-tested venues keep the plain "Available" badge.
    expect(getVenue('alpaca')?.beta).toBe(false)
    expect(getVenue('oanda')?.beta).toBe(false)
    // Every other available venue is surfaced as BETA.
    expect(getVenue('binance')?.beta).toBe(true)
    expect(getVenue('bitmex')?.beta).toBe(true)
    // Coming-soon venues are neither available nor beta.
    expect(getVenue('postgres')?.available).toBe(false)
    expect(getVenue('postgres')?.beta).toBe(false)
  })

  it('exposes Binance trading auth: testnet/live environments and key fields', () => {
    const binance = getVenue('binance')
    expect(binance?.available).toBe(true)
    // Demo (testnet) + live, mirroring OANDA's environment split.
    expect(binance?.auth.environments?.map((e) => e.value)).toEqual(['demo', 'live'])
    // Holds a Spot key-pair plus an optional Futures key-pair in one connection.
    const fieldKeys = binance?.auth.fields.map((f) => f.key)
    expect(fieldKeys).toEqual(['apiKey', 'secret', 'futuresApiKey', 'futuresSecret'])
    expect(binance?.auth.multiAccount).toBe(true)
  })

  it('the Data filter shows only data-only venues, excluding trading venues', () => {
    const data = filterCatalog({ capabilities: ['data'] })
    expect(data.some((v) => v.id === 'polygon_io')).toBe(true)
    // Tradeable venues must NOT appear under the Data filter.
    expect(data.some((v) => v.id === 'oanda')).toBe(false)
    expect(data.some((v) => v.id === 'binance')).toBe(false)
    expect(data.every((v) => v.capabilities[0] === 'data')).toBe(true)
  })

  it('orders the catalog alphabetically by name', () => {
    const names = getCatalog().map((v) => v.name)
    const sorted = [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    expect(names).toEqual(sorted)
  })

  it('filters by capability as a union (ANY selected), keeping kinds separate', () => {
    const dbOnly = filterCatalog({ capabilities: ['db'] })
    expect(dbOnly.length).toBeGreaterThan(0)
    expect(dbOnly.every((v) => v.kind === 'db')).toBe(true)

    const trading = filterCatalog({ capabilities: ['trading'] })
    expect(trading.some((v) => v.id === 'oanda')).toBe(true)
    expect(trading.every((v) => v.kind === 'market')).toBe(true)

    // Mixed selection unions both sets.
    const mixed = filterCatalog({ capabilities: ['db', 'data'] })
    expect(mixed.some((v) => v.kind === 'db')).toBe(true)
    expect(mixed.some((v) => v.id === 'polygon_io')).toBe(true)
  })

  it('a market asset-class filter excludes db connectors (they have none)', () => {
    const fx = filterCatalog({ assetClasses: ['fx'] })
    expect(fx.some((v) => v.id === 'oanda')).toBe(true)
    expect(fx.some((v) => v.kind === 'db')).toBe(false)
  })

  it('validCapabilitiesFor disables db when market facets are selected', () => {
    const fx = validCapabilitiesFor(['fx'], [])
    expect(fx.has('trading')).toBe(true)
    expect(fx.has('data')).toBe(true)
    expect(fx.has('db')).toBe(false)

    const all = validCapabilitiesFor([], [])
    expect(all.has('trading')).toBe(true)
    expect(all.has('data')).toBe(true)
    expect(all.has('db')).toBe(true)
  })

  describe('venueMatchesQuery (codegen brief relevance)', () => {
    it('matches by venue id or name', () => {
      expect(venueMatchesQuery('oanda', 'build an OANDA fx panel')).toBe(true)
      expect(venueMatchesQuery('binance', 'binance order book')).toBe(true)
    })

    it('matches by a provider symbol example (underscored / concatenated kept whole)', () => {
      expect(venueMatchesQuery('binance', 'a BTCUSDT candlestick chart')).toBe(true)
      expect(venueMatchesQuery('oanda', 'show EUR_USD please')).toBe(true)
    })

    it('matches by an asset-class keyword, scoped to the venue', () => {
      // oanda covers fx (-> 'forex') but not crypto.
      expect(venueMatchesQuery('oanda', 'a forex dashboard')).toBe(true)
      expect(venueMatchesQuery('oanda', 'a bitcoin tracker')).toBe(false)
      // binance covers crypto.
      expect(venueMatchesQuery('binance', 'a bitcoin tracker')).toBe(true)
    })

    it('returns false for unrelated text, empty query, or unknown venues', () => {
      expect(venueMatchesQuery('oanda', 'a digital clock widget')).toBe(false)
      expect(venueMatchesQuery('binance', '   ')).toBe(false)
      expect(venueMatchesQuery('nope', 'binance everything')).toBe(false)
    })

    it('avoids substring false positives via whole-word matching', () => {
      // crypto synonym 'eth' must not match inside 'method'.
      expect(venueMatchesQuery('binance', 'a method for ranking signals')).toBe(false)
    })
  })
})
