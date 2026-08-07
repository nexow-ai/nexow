// @vitest-environment node
//
// The ten service connectors of the connectors-v2 wave are thin adapters on
// openDataProvider: they register the venue, hold a key where one exists, and
// refuse the candle surface (open data is reached via ctx.data.http(); the SaaS
// keys are consumed by remote-browser embeds / agent tools). These tests pin the
// registry contract for each: identity, requiresKey, the ['data'] scope, the
// not-market-data throw on fetchHistory, onError routing on subscribe, and — for
// the two venues whose upstream accepts a query-param token (Browserless, Apify)
// — that validate rejects empty keys and pings the right URL through the
// open-HTTP proxy. The header-auth venues must have NO validate at all: the
// proxy strips credential headers, so a ping there could never prove anything.
// pingOpenHttp calls the Nuxt-global $fetch — stubbed here so no unit test ever
// hits the network.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import type { MarketProvider } from '~/connections/providers/lib/types'
import { browserUse } from '~/connections/providers/browser-use'
import { steel } from '~/connections/providers/steel'
import { browserless } from '~/connections/providers/browserless'
import { anchorBrowser } from '~/connections/providers/anchor-browser'
import { firecrawl } from '~/connections/providers/firecrawl'
import { apify } from '~/connections/providers/apify'
import { brightData } from '~/connections/providers/bright-data'
import { tavily } from '~/connections/providers/tavily'
import { nominatim } from '~/connections/providers/nominatim'
import { opensky } from '~/connections/providers/opensky'

const fetchMock = vi.fn()

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).$fetch = fetchMock
})

beforeEach(() => {
  fetchMock.mockReset()
})

/** Venues that store a key: [provider, expected id, has a connect-time validate]. */
const keyed: [MarketProvider, string, boolean][] = [
  [browserUse, 'browser_use', false],
  [steel, 'steel', false],
  [browserless, 'browserless', true],
  [anchorBrowser, 'anchor_browser', false],
  [firecrawl, 'firecrawl', false],
  [apify, 'apify', true],
  [brightData, 'bright_data', false],
  [tavily, 'tavily', false]
]

const keyless: [MarketProvider, string][] = [
  [nominatim, 'nominatim'],
  [opensky, 'opensky']
]

const all: MarketProvider[] = [...keyed.map(([p]) => p), ...keyless.map(([p]) => p)]

describe('service connector registry contract', () => {
  it('sets id, name, description and the data scope on every provider', () => {
    for (const p of all) {
      expect(p.id).toBeTruthy()
      expect(p.name).toBeTruthy()
      expect(p.description).toBeTruthy()
      expect(p.scopes).toEqual(['data'])
      expect(p.fields).toEqual([])
      expect(p.multiAccount).toBe(false)
    }
  })

  it('marks the SaaS venues as requiring a key', () => {
    for (const [p, id] of keyed) {
      expect(p.id).toBe(id)
      expect(p.requiresKey).toBe(true)
    }
  })

  it('marks the open-data venues as keyless', () => {
    for (const [p, id] of keyless) {
      expect(p.id).toBe(id)
      expect(p.requiresKey).toBe(false)
    }
  })

  it('gives validate ONLY to the query-param-auth venues', () => {
    for (const [p, , hasValidate] of keyed) {
      expect(typeof p.validate === 'function').toBe(hasValidate)
    }
    for (const [p] of keyless) {
      expect(p.validate).toBeUndefined()
    }
  })

  it('refuses the candle surface: fetchHistory throws the not-market-data error', () => {
    for (const p of all) {
      // Open-data venues point at ctx.data.http(); scrape venues (Firecrawl) at
      // ctx.data.scrape() — both refuse history()/subscribe().
      expect(() => p.fetchHistory({} as never, null)).toThrow(/ctx\.data\.(http|scrape)/)
    }
  })

  it('routes subscribe to onError and returns a no-op unsubscribe', () => {
    for (const p of all) {
      let message = ''
      const off = p.subscribe({} as never, null, () => {}, (m) => { message = m })
      expect(message).toMatch(/ctx\.data\.(http|scrape)/)
      expect(typeof off).toBe('function')
      expect(() => off()).not.toThrow()
    }
  })

  it('steers keyless widgets to the real endpoints in the description', () => {
    expect(nominatim.description).toContain('nominatim.openstreetmap.org')
    expect(nominatim.description).toContain('ctx.data.http')
    expect(opensky.description).toContain('opensky-network.org/api/states/all')
    expect(opensky.description).toContain('ctx.data.http')
  })
})

describe('browserless validate', () => {
  it('rejects an empty or blank token before touching the network', async () => {
    await expect(browserless.validate!({ apiKey: '', meta: {} }))
      .rejects.toThrow('Browserless API token is required')
    await expect(browserless.validate!({ apiKey: '   ', meta: {} }))
      .rejects.toThrow('Browserless API token is required')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('pings /pressure with the URL-encoded token through the open-HTTP proxy', async () => {
    fetchMock.mockResolvedValue({ status: 200 })
    await expect(browserless.validate!({ apiKey: ' tok/en+1 ', meta: {} })).resolves.toEqual({})
    const [url, opts] = fetchMock.mock.calls[0] as [string, { body: { url: string } }]
    expect(url).toBe('/api/connections/http')
    expect(opts.body.url).toBe('https://production-sfo.browserless.io/pressure?token=tok%2Fen%2B1')
  })

  it('rejects when the upstream answers 401 (bad token)', async () => {
    fetchMock.mockResolvedValue({ status: 401 })
    await expect(browserless.validate!({ apiKey: 'bad', meta: {} }))
      .rejects.toThrow('Upstream returned HTTP 401')
  })
})

describe('apify validate', () => {
  it('rejects an empty or blank token before touching the network', async () => {
    await expect(apify.validate!({ apiKey: '', meta: {} }))
      .rejects.toThrow('Apify API token is required')
    await expect(apify.validate!({ apiKey: '  ', meta: {} }))
      .rejects.toThrow('Apify API token is required')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('pings /v2/users/me with the URL-encoded token through the open-HTTP proxy', async () => {
    fetchMock.mockResolvedValue({ status: 200 })
    await expect(apify.validate!({ apiKey: ' apify_api_x ', meta: {} })).resolves.toEqual({})
    const [url, opts] = fetchMock.mock.calls[0] as [string, { body: { url: string } }]
    expect(url).toBe('/api/connections/http')
    expect(opts.body.url).toBe('https://api.apify.com/v2/users/me?token=apify_api_x')
  })

  it('rejects when the upstream answers 401 (bad token)', async () => {
    fetchMock.mockResolvedValue({ status: 401 })
    await expect(apify.validate!({ apiKey: 'bad', meta: {} }))
      .rejects.toThrow('Upstream returned HTTP 401')
  })
})
