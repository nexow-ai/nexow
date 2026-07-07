// @vitest-environment node
//
// Pure-logic tests for the Polymarket connector: the browser-safe mappers and
// symbol/interval helpers in app/connectors/providers/polymarket.ts, plus the
// catalog / registry / direct wiring. Everything Polymarket-public is keyless and
// CORS `*` (no proxy, no server util), so there is no signing code to test — the
// network resolution is integration-only; the deterministic helpers are here. No
// Nuxt environment needed — the `~` alias still resolves (vitest.config).

import { describe, it, expect } from 'vitest'
import {
  polymarket,
  POLYMARKET_INTERVALS,
  polymarketFidelityMinutes,
  polymarketIntervalSeconds,
  parsePolymarketSymbol,
  pickOutcomeToken,
  pricePointToCandle,
  positionSymbol,
  mapPolymarketPosition,
  normalizeAddress
} from '~/connections/providers/polymarket'
import { PROVIDERS, DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const TOKEN = '98022490269692409998126496127597032490334070080325855126491859374983463996227'
const CONDITION = '0x1fad72fae204143ff1c3035e99e7c0f65ea8d5cd9bd1070987bd1a3316f772be'

describe('polymarketFidelityMinutes / intervalSeconds', () => {
  it('maps Nexow intervals to prices-history fidelity (minutes), default 1h', () => {
    expect(polymarketFidelityMinutes('1m')).toBe(1)
    expect(polymarketFidelityMinutes('1h')).toBe(60)
    expect(polymarketFidelityMinutes('1d')).toBe(1440)
    expect(polymarketFidelityMinutes('1w')).toBe(10080)
    expect(polymarketFidelityMinutes('nope')).toBe(60)
    expect(polymarketFidelityMinutes(undefined)).toBe(60)
  })

  it('interval seconds is fidelity minutes × 60', () => {
    expect(polymarketIntervalSeconds('5m')).toBe(300)
    expect(polymarketIntervalSeconds('1h')).toBe(3600)
    expect(polymarketIntervalSeconds('1d')).toBe(86400)
  })

  it('exposes the accepted interval set', () => {
    expect(POLYMARKET_INTERVALS).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'])
  })
})

describe('parsePolymarketSymbol', () => {
  it('treats a long all-digit string as a CLOB token id', () => {
    expect(parsePolymarketSymbol(TOKEN)).toEqual({ tokenId: TOKEN })
  })

  it('treats a 0x…64hex string as a condition id', () => {
    expect(parsePolymarketSymbol(CONDITION)).toEqual({ conditionId: CONDITION, outcome: undefined })
  })

  it('treats anything else as a lowercased slug', () => {
    expect(parsePolymarketSymbol('Will-It-Rain')).toEqual({ slug: 'will-it-rain', outcome: undefined })
  })

  it('splits a trailing outcome selector off a slug (: or #)', () => {
    expect(parsePolymarketSymbol('will-it-rain:No')).toEqual({ slug: 'will-it-rain', outcome: 'No' })
    expect(parsePolymarketSymbol('election-winner#1')).toEqual({ slug: 'election-winner', outcome: '1' })
  })

  it('keeps an outcome selector on a condition id, but never on a bare token id', () => {
    expect(parsePolymarketSymbol(`${CONDITION}:Yes`)).toEqual({ conditionId: CONDITION, outcome: 'Yes' })
    // a token id already pins the outcome, so no selector is parsed
    expect(parsePolymarketSymbol(TOKEN)).toEqual({ tokenId: TOKEN })
  })

  it('throws on empty input (there is no default market)', () => {
    expect(() => parsePolymarketSymbol('')).toThrow(/slug or token id/i)
    expect(() => parsePolymarketSymbol('   ')).toThrow()
  })
})

describe('pickOutcomeToken', () => {
  const tokens = JSON.stringify(['TOKEN_YES', 'TOKEN_NO'])
  const outcomes = JSON.stringify(['Yes', 'No'])

  it('defaults to the first outcome when no selector is given', () => {
    expect(pickOutcomeToken(tokens, outcomes)).toBe('TOKEN_YES')
  })

  it('matches an outcome label case-insensitively', () => {
    expect(pickOutcomeToken(tokens, outcomes, 'no')).toBe('TOKEN_NO')
    expect(pickOutcomeToken(tokens, outcomes, 'YES')).toBe('TOKEN_YES')
  })

  it('accepts a numeric index selector', () => {
    expect(pickOutcomeToken(tokens, outcomes, '1')).toBe('TOKEN_NO')
  })

  it('falls back to yes→0 / no→1 when labels are missing', () => {
    expect(pickOutcomeToken(tokens, '[]', 'no')).toBe('TOKEN_NO')
    expect(pickOutcomeToken(tokens, undefined, 'y')).toBe('TOKEN_YES')
  })

  it('accepts already-parsed arrays as well as JSON strings', () => {
    expect(pickOutcomeToken(['A', 'B'], ['Up', 'Down'], 'Down')).toBe('B')
  })

  it('throws on an unknown outcome label or empty token list', () => {
    expect(() => pickOutcomeToken(tokens, outcomes, 'Maybe')).toThrow(/no "Maybe" outcome/i)
    expect(() => pickOutcomeToken('[]', outcomes)).toThrow(/no tradable outcome/i)
  })
})

describe('pricePointToCandle', () => {
  it('maps a {t,p} point to a flat OHLC candle in unix seconds', () => {
    expect(pricePointToCandle({ t: 1700000000, p: 0.55 })).toEqual({
      time: 1700000000,
      open: 0.55,
      high: 0.55,
      low: 0.55,
      close: 0.55,
      volume: 0
    })
  })

  it('floors a fractional timestamp', () => {
    expect(pricePointToCandle({ t: 1700000000.9, p: 0.4 })?.time).toBe(1700000000)
  })

  it('drops points with no finite time or price', () => {
    expect(pricePointToCandle({ t: 0, p: 0.5 })).toBeNull()
    expect(pricePointToCandle({ p: 0.5 })).toBeNull()
    expect(pricePointToCandle({ t: 1700000000 })).toBeNull()
    expect(pricePointToCandle({ t: 1700000000, p: Number.NaN })).toBeNull()
  })

  it('keeps a legitimate zero price (a resolved-No outcome)', () => {
    expect(pricePointToCandle({ t: 1700000000, p: 0 })?.close).toBe(0)
  })
})

describe('positionSymbol / mapPolymarketPosition', () => {
  const raw = {
    asset: TOKEN,
    conditionId: CONDITION,
    size: 1200.5,
    avgPrice: 0.42,
    curPrice: 0.61,
    currentValue: 732.3,
    cashPnl: 228.1,
    realizedPnl: 15,
    title: 'Will it rain?',
    slug: 'will-it-rain',
    outcome: 'Yes'
  }

  it('re-charts a held outcome as slug:outcome', () => {
    expect(positionSymbol(raw)).toBe('will-it-rain:Yes')
  })

  it('falls back to the asset token id when slug/outcome are missing', () => {
    expect(positionSymbol({ asset: TOKEN })).toBe(TOKEN)
  })

  it('maps a Data API position to the normalized shape (always long)', () => {
    expect(mapPolymarketPosition(raw)).toEqual({
      provider: 'polymarket',
      symbol: 'will-it-rain:Yes',
      units: 1200.5,
      side: 'long',
      averagePrice: 0.42,
      unrealizedPL: 228.1,
      realizedPL: 15,
      marginUsed: 732.3
    })
  })

  it('marks a zero-size line flat', () => {
    expect(mapPolymarketPosition({ size: 0 }).side).toBe('flat')
  })
})

describe('normalizeAddress', () => {
  it('lowercases a valid EVM address', () => {
    expect(normalizeAddress('0xAbC0000000000000000000000000000000000123')).toBe(
      '0xabc0000000000000000000000000000000000123'
    )
  })

  it('rejects malformed addresses', () => {
    expect(() => normalizeAddress('0x123')).toThrow(/valid Polygon wallet address/i)
    expect(() => normalizeAddress('not-an-address')).toThrow()
    expect(() => normalizeAddress('')).toThrow()
  })
})

describe('polymarket wiring (registry + catalog + direct)', () => {
  it('is registered in the provider registry, keyless and data-scoped', () => {
    expect(PROVIDERS.polymarket).toBe(polymarket)
    expect(polymarket.requiresKey).toBe(false)
    expect(polymarket.scopes).toEqual(['data'])
    // Read-only portfolio is exposed; order placement is not.
    expect(typeof polymarket.fetchPositions).toBe('function')
    expect(typeof polymarket.fetchAccount).toBe('function')
    expect(polymarket.placeOrder).toBeUndefined()
    expect(polymarket.closePosition).toBeUndefined()
  })

  it('is available in the catalog as a data venue with the doc brief attached', () => {
    const venue = getVenue('polymarket')
    expect(venue?.available).toBe(true)
    expect(venue?.trading).toBe(false)
    expect(venue?.capabilities).toContain('market_data')
    expect(venue?.capabilities).not.toContain('trading')
    expect(venue?.docs).toContain('polymarket/POLYMARKET.md')
  })

  it('is keyless browser-direct: in neither the direct flag keys nor the blocked set', () => {
    // Every Polymarket public API serves CORS `*`, so it is called straight from
    // the browser with no proxy and no toggle (the LMAX public-data shape).
    expect(Object.keys(DIRECT_FLAG_KEYS)).not.toContain('polymarket')
    expect(DIRECT_BLOCKED_VENUES.polymarket).toBeUndefined()
  })
})
