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
// The rule now is: a service venue is exposed when it needs no key, OR when it has
// a typed capability of its own beyond keyless http — today that's 'custom_api'
// (its restCustomApi is genuinely usable once connected, unlike Tavily, which
// would need a credential ctx.data.http() has no way to attach), 'firecrawl'
// (its scrape is genuinely usable, but ONLY once connected — unlike custom_api,
// which is generic/self-describing and shown even disconnected), and FRED / NASA /
// Guardian / Data.gov / OpenAQ (each has a real restGet via its own server proxy —
// see app/connections/providers/lib/venueRest.ts — so ctx.data.venueGet() genuinely
// works once connected; same "ONLY once connected" shape as firecrawl). Every OTHER
// keyed service stays hidden ON PURPOSE — `ctx.data.http()` attaches no credentials,
// so a widget cannot call Tavily even after the user connects it, and offering it
// would only produce code that 401s.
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
import { listDocs } from '~/connections/connectionDocs'

/** Keyed service venues with a real restGet — the venue-REST twin of the
 *  firecrawl/custom_api exceptions, exercised in the dedicated test below. */
const REST_ONLY_VENUES = ['fred', 'nasa', 'guardian', 'data_gov', 'openaq']

/** Every venue with a real adapter whose catalog kind is `service`, split by
 *  whether the ADAPTER (not the catalog) says it needs a credential. `custom_api`,
 *  `firecrawl` and the REST_ONLY_VENUES are excluded from the keyed bucket: they're
 *  the DELIBERATE exceptions (see the dedicated tests below), not something this
 *  split should flag as a leak. */
function serviceVenues() {
  const exceptions = new Set(['custom_api', 'firecrawl', ...REST_ONLY_VENUES])
  const entries = Object.entries(PROVIDERS).filter(([id, p]) => !!p && getVenue(id)?.kind === 'service' && !exceptions.has(id))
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
      // A keyless venue with its own venueGet (CoinGecko, DefiLlama: services
      // proxy) advertises `rest` instead of the generic public-HTTP door.
      if (PROVIDERS[id]!.restGet) expect(card!.capabilities?.rest, `${id} must advertise venueGet`).toBe(true)
      else expect(card!.capabilities?.http, `${id} must be flagged as a public-HTTP source`).toBe(true)
      // No credential to wait for, so it is usable immediately.
      expect(card!.connected, `${id} needs no key and should read as usable`).toBe(true)
      // ...but "usable" is only the public half. With no stored row the card must
      // not also read as authenticated, or the builder promises account/orders.
      expect(card!.credentialed, `${id} has no stored key and must not read as one`).toBe(false)
    }
  })

  // The distinction the builder needs to advise on keys: binance and friends serve
  // candles anonymously AND expose placeOrder, so `connected` alone cannot say
  // whether an order call would work.
  it('reports a keyless trading venue as uncredentialed until a key is stored', () => {
    const before = useConnections().providerInfo().find((p) => p.id === 'binance')
    expect(before, 'binance must reach the builder').toBeTruthy()
    expect(before!.connected, 'public binance data needs no key').toBe(true)
    expect(before!.credentialed, 'no key is on file yet').toBe(false)
    expect(before!.capabilities?.trading, 'binance does expose placeOrder').toBe(true)

    useConnections().connections.value = {
      bn1: {
        id: 'bn1',
        venueId: 'binance',
        label: 'Binance',
        environment: null,
        scope: 'trading',
        credentials: { apiKey: 'bn-test-key', secret: 'bn-test-secret' },
        status: 'active',
        connectedAt: 1
      }
    }

    const after = useConnections().providerInfo().find((p) => p.id === 'binance')
    expect(after!.connected).toBe(true)
    expect(after!.credentialed, 'a stored key must flip the credentialed half').toBe(true)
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

    expect(keyed.length, 'expected keyed service venues to exist (Tavily, Steel, Browser Use…)').toBeGreaterThan(0)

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

  it('exposes custom_api as the one deliberate keyed-service exception, flagged as customApi not http', () => {
    const info = useConnections().providerInfo()
    const card = info.find((p) => p.id === 'custom_api')
    expect(card, 'custom_api has a real typed capability (restCustomApi) and must reach the builder').toBeTruthy()
    expect(card!.capabilities?.customApi, 'custom_api must be flagged as the customApi capability').toBe(true)
    // Distinct from the open-data services above: it is keyed/per-connection, has
    // no fixed endpoint to describe, and must NOT be told to use ctx.data.http()
    // (which sends no credentials) instead of ctx.data.customApi().
    expect(card!.capabilities?.http, 'custom_api is keyed, not a keyless open-data source').toBeFalsy()
    for (const cap of ['data', 'query', 'vector', 'social', 'trading', 'account'] as const) {
      expect(card!.capabilities?.[cap], `custom_api must not advertise "${cap}"`).toBeFalsy()
    }
  })

  it('hides firecrawl while disconnected, but exposes it once connected — flagged as scrape, not http', () => {
    const disconnected = useConnections().providerInfo()
    expect(disconnected.some((p) => p.id === 'firecrawl'), 'firecrawl must stay hidden with no key on file').toBe(false)

    useConnections().connections.value = {
      fc1: {
        id: 'fc1',
        venueId: 'firecrawl',
        label: 'Firecrawl',
        environment: null,
        scope: 'data',
        credentials: { apiKey: 'fc-test-key' },
        status: 'active',
        connectedAt: 1
      }
    }
    const connected = useConnections().providerInfo()
    const card = connected.find((p) => p.id === 'firecrawl')
    expect(card, 'a connected firecrawl must reach the builder — ctx.data.scrape() genuinely works now').toBeTruthy()
    expect(card!.connected).toBe(true)
    expect(card!.capabilities?.scrape, 'firecrawl must be flagged as the scrape capability').toBe(true)
    expect(card!.capabilities?.http, 'firecrawl is not a keyless open-data source').toBeFalsy()
    for (const cap of ['data', 'query', 'vector', 'social', 'trading', 'account', 'customApi'] as const) {
      expect(card!.capabilities?.[cap], `firecrawl must not advertise "${cap}"`).toBeFalsy()
    }
  })

  it.each(REST_ONLY_VENUES)(
    'hides %s while disconnected, but exposes it once connected — flagged as rest, not http',
    (id) => {
      const disconnected = useConnections().providerInfo()
      expect(disconnected.some((p) => p.id === id), `${id} must stay hidden with no key on file`).toBe(false)

      useConnections().connections.value = {
        c1: {
          id: 'c1',
          venueId: id,
          label: id,
          environment: null,
          scope: 'data',
          credentials: { apiKey: 'test-key' },
          status: 'active',
          connectedAt: 1
        }
      }
      const connected = useConnections().providerInfo()
      const card = connected.find((p) => p.id === id)
      expect(card, `a connected ${id} must reach the builder — ctx.data.venueGet() genuinely works now`).toBeTruthy()
      expect(card!.connected).toBe(true)
      expect(card!.capabilities?.rest, `${id} must be flagged as the rest capability`).toBe(true)
      expect(card!.capabilities?.http, `${id} is not usable via ctx.data.http() — its key needs its own proxy`).toBeFalsy()
      for (const cap of ['data', 'query', 'vector', 'social', 'trading', 'account', 'customApi', 'scrape'] as const) {
        expect(card!.capabilities?.[cap], `${id} must not advertise "${cap}"`).toBeFalsy()
      }
    }
  )

  it('leaves non-service venues alone', () => {
    const info = useConnections().providerInfo()
    // A market venue still reports candle data and is unaffected by the service rule.
    const binance = info.find((p) => p.id === 'binance')
    expect(binance).toBeTruthy()
    expect(binance!.capabilities?.data).toBe(true)
    expect(binance!.capabilities?.http).toBeFalsy()
  })

  // An AI-provider key (the AI tab) is a model credential, not a data source: no
  // ctx.data method can call OpenAI with it. Advertised, the builder would write
  // widgets against a venue that answers nothing — so it stays out even CONNECTED,
  // and its brief stays out of the build context too.
  it('never offers an AI provider to the builder, even once connected', () => {
    const aiIds = Object.keys(PROVIDERS).filter((id) => getVenue(id)?.kind === 'ai')
    expect(aiIds.length, 'the AI tab venues are missing from the registry').toBeGreaterThanOrEqual(8)

    useConnections().connections.value = {
      oa1: {
        id: 'oa1',
        venueId: 'openai',
        label: 'OpenAI',
        environment: null,
        scope: 'data',
        credentials: { apiKey: 'sk-test' },
        status: 'active',
        connectedAt: 1
      }
    }

    const info = useConnections().providerInfo()
    const leaked = aiIds.filter((id) => info.some((p) => p.id === id))
    expect(leaked, 'AI venues offered to the builder').toEqual([])

    vi.mocked(listDocs).mockReturnValue(['openai/OPENAI.md', 'binance/BINANCE.md'])
    const docs = useConnections().connectedVenueDocs()
    expect(docs.some((d) => d.id === 'openai'), 'a connected AI key dragged its brief into the build').toBe(false)
  })

  // The universal fallback: the Public APIs directory's doc tree must reach the
  // builder for ANY topic — the wordings that need it ("tide times", "ISS
  // position") are exactly the ones no keyword list anticipates. Relevance gating
  // still applies to every OTHER venue, so this must not open the floodgates.
  it('always includes the public_apis doc tree, however unrelated the request', () => {
    vi.mocked(listDocs).mockReturnValue([
      'public_apis/PUBLIC_APIS.md',
      'public_apis/categories/animals.md',
      'binance/BINANCE.md'
    ])
    const docs = useConnections().connectedVenueDocs('tide times in lisbon tomorrow')
    const publicApis = docs.find((d) => d.id === 'public_apis')
    expect(publicApis, 'public_apis fell out of the doc index — the builder lost its fallback directory').toBeTruthy()
    expect(publicApis!.paths).toContain('public_apis/PUBLIC_APIS.md')
    expect(publicApis!.paths).toContain('public_apis/categories/animals.md')
    // The gate still holds for everyone else: an unrelated prompt attaches no
    // Binance tree just because Binance is keyless.
    expect(docs.some((d) => d.id === 'binance'), 'relevance gating stopped filtering other venues').toBe(false)
  })
})
