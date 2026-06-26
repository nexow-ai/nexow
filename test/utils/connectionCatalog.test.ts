import { describe, it, expect } from 'vitest'
import { filterCatalog, getCatalog, getVenue, CAPABILITIES } from '~/utils/connectionCatalog'

describe('connectionCatalog', () => {
  it('exposes the capability facet options', () => {
    expect(CAPABILITIES).toEqual(['data', 'trading', 'db'])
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
})
