// WHAT THE WIDGET BUILDER IS ALLOWED TO SEE — the regression guard for a bug that
// left no trace when it happened.
//
// `providerInfo()` used to drop every `kind: 'service'` venue wholesale. That
// silently hid all 23 of them, including the NINE keyless open-data sources —
// weather, ECB reference rates, World Bank indicators, USGS earthquakes,
// Wikipedia, public holidays, geocoding, live flights, and the ~700-entry public
// API directory. The builder therefore had no idea non-financial data was within
// reach and reached for demo data instead, which is exactly what "the builder is
// only focused on trading" looks like from the outside. Nothing failed.
//
// The rule now is one line: a service venue is exposed IFF it needs no key.
// Keyed services stay hidden ON PURPOSE — `ctx.data.http()` attaches no
// credentials, so a widget cannot call Tavily or FRED even after the user
// connects one, and offering it would only produce code that 401s.
//
// This file asserts that rule against the REAL catalog and the REAL registry
// (only storage and the doc globs are stubbed), so it fails if the filter is
// refactored away, if a keyless open-data venue is dropped, or if a keyed
// service leaks into the builder's list. It is the builder-side twin of
// test/utils/keylessCoverage.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest'

// IndexedDB-backed store — stubbed so no venue reads as "connected" via storage.
vi.mock('~/connections/connectionDb', () => ({
  listConnections: vi.fn(async () => []),
  saveConnection: vi.fn(async (c: unknown) => c),
  deleteConnectionById: vi.fn(async () => {})
}))

// Only the doc/brief globs are stubbed; the CATALOG is deliberately real, because
// the `kind === 'service'` decision this file exists to guard comes from it.
vi.mock('~/connections/connectionDocs', () => ({
  loadBrief: vi.fn(async () => null),
  listDocs: vi.fn(() => [])
}))

import { useConnections } from '~/composables/connections/useConnections'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

/** Every venue with a real adapter whose catalog kind is `service`, split by
 *  whether the ADAPTER (not the catalog) says it needs a credential. */
function serviceVenues() {
  const entries = Object.entries(PROVIDERS).filter(([id, p]) => !!p && getVenue(id)?.kind === 'service')
  return {
    keyless: entries.filter(([, p]) => p!.requiresKey === false).map(([id]) => id).sort(),
    keyed: entries.filter(([, p]) => p!.requiresKey !== false).map(([id]) => id).sort()
  }
}

/** The open-data venues whose ABSENCE is what made the builder look trading-only.
 *  Named explicitly, not derived, so deleting one is a deliberate act that breaks
 *  this test rather than a silent narrowing of what a widget can be about. */
const OPEN_DATA_DOMAINS: Record<string, string> = {
  open_meteo: 'weather',
  frankfurter: 'ECB reference exchange rates',
  world_bank: 'country economic indicators',
  usgs_earthquake: 'live earthquakes',
  wikipedia: 'encyclopedia lookups',
  nager_date: 'public holidays',
  nominatim: 'place/address geocoding',
  opensky: 'live flight positions',
  public_apis: 'directory of ~700 free no-auth APIs'
}

describe('which venues reach the widget builder', () => {
  beforeEach(() => {
    useConnections().connections.value = {}
    vi.clearAllMocks()
    vi.stubGlobal('$fetch', vi.fn(async () => ({})))
  })

  it('offers every KEYLESS open-data service, flagged as public HTTP', () => {
    const info = useConnections().providerInfo()
    const { keyless } = serviceVenues()

    expect(keyless.length, 'no keyless service venues found — the catalog or the registry moved').toBeGreaterThanOrEqual(9)

    for (const id of keyless) {
      const card = info.find((p) => p.id === id)
      expect(card, `${id} is a keyless open-data venue but the builder never sees it`).toBeTruthy()
      expect(card!.capabilities?.http, `${id} must be flagged as a public-HTTP source`).toBe(true)
      // No credential to wait for, so it is usable immediately.
      expect(card!.connected, `${id} needs no key and should read as usable`).toBe(true)
    }
  })

  it('keeps every non-financial domain the builder is expected to cover', () => {
    const info = useConnections().providerInfo()
    const missing = Object.entries(OPEN_DATA_DOMAINS)
      .filter(([id]) => !info.some((p) => p.id === id))
      .map(([id, domain]) => `${id} (${domain})`)

    expect(missing, 'a whole dashboard domain just became invisible to the builder').toEqual([])
  })

  it('hides KEYED services — ctx.data.http() sends no credentials, so a widget cannot call them', () => {
    const info = useConnections().providerInfo()
    const { keyed } = serviceVenues()

    expect(keyed.length, 'expected keyed service venues to exist (Tavily, FRED, Guardian…)').toBeGreaterThan(0)

    const leaked = keyed.filter((id) => info.some((p) => p.id === id))
    expect(leaked, 'keyed services offered to the builder would generate code that 401s').toEqual([])
  })

  it('an open-data card carries a URL and nothing it cannot honour', () => {
    const info = useConnections().providerInfo()
    const { keyless } = serviceVenues()

    for (const id of keyless) {
      const card = info.find((p) => p.id === id)!
      // These venues have no candles, no SQL, no vector index and no feed — only a
      // public URL. Advertising any of those would send the builder down a path
      // that ends in an undefined ctx.data method.
      for (const cap of ['data', 'query', 'vector', 'social', 'trading', 'account'] as const) {
        expect(card.capabilities?.[cap], `${id} must not advertise "${cap}"`).toBeFalsy()
      }
      // The description is the ONLY place the builder learns which host to call.
      expect(card.description, `${id} has no description — the builder cannot know what to fetch`).toBeTruthy()
      expect(card.description!.length, `${id}'s description is too thin to name an endpoint`).toBeGreaterThan(40)
    }
  })

  it('leaves non-service venues alone', () => {
    const info = useConnections().providerInfo()
    // A market venue still reports candle data and is unaffected by the service rule.
    const binance = info.find((p) => p.id === 'binance')
    expect(binance).toBeTruthy()
    expect(binance!.capabilities?.data).toBe(true)
    expect(binance!.capabilities?.http).toBeFalsy()
  })
})
