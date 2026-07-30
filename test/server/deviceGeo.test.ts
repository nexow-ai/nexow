// @vitest-environment node
//
// Where a request came from. Two things are worth pinning here:
//
//  1. WHICH header is trusted. X-Forwarded-For is client-writable on a bare
//     origin, so honouring it unconditionally would let a blocked client mint a
//     fresh identity per request and walk straight through the deny list. It stays
//     behind NEXOW_TRUST_PROXY; cf-connecting-ip does not, because Cloudflare
//     overwrites it at the edge.
//  2. That an unresolvable location is a null, not a guess — every field of the
//     device row that claims to be a fact has to actually be one.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { createError, getRequestHeader, getRequestIP } from 'h3'

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.createError = createError
  g.getRequestHeader = getRequestHeader
  g.getRequestIP = getRequestIP
})

const { clientIp, edgeGeo, hasLocation, resolveGeo, EMPTY_GEO } = await import('~~/server/utils/deviceGeo')

/** A minimal H3-shaped event: headers plus an optional platform context. */
function eventWith(headers: Record<string, string>, context: Record<string, unknown> = {}) {
  return {
    node: { req: { headers, socket: { remoteAddress: '10.0.0.1' } } },
    context,
    web: undefined
  } as never
}

beforeEach(() => {
  delete process.env.NEXOW_TRUST_PROXY
  delete process.env.NEXOW_GEOIP_URL
  vi.unstubAllGlobals()
})

describe('clientIp', () => {
  it('trusts cf-connecting-ip unconditionally — the edge writes it', () => {
    expect(clientIp(eventWith({ 'cf-connecting-ip': '203.0.113.9' }))).toBe('203.0.113.9')
  })

  it('ignores X-Forwarded-For unless the deployment says a proxy rewrites it', () => {
    const event = eventWith({ 'x-forwarded-for': '198.51.100.7' })
    // Without the flag the spoofable header must not become the caller's identity.
    expect(clientIp(event)).not.toBe('198.51.100.7')

    process.env.NEXOW_TRUST_PROXY = '1'
    expect(clientIp(event)).toBe('198.51.100.7')
  })

  it('takes the leftmost entry of a forwarded chain', () => {
    process.env.NEXOW_TRUST_PROXY = '1'
    const event = eventWith({ 'x-forwarded-for': '198.51.100.7, 10.0.0.3, 10.0.0.4' })
    expect(clientIp(event)).toBe('198.51.100.7')
  })

  it('canonicalizes whatever it finds', () => {
    expect(clientIp(eventWith({ 'cf-connecting-ip': '::ffff:203.0.113.9' }))).toBe('203.0.113.9')
    expect(clientIp(eventWith({ 'cf-connecting-ip': '2001:0db8::0001' }))).toBe('2001:db8:0:0:0:0:0:1')
  })

  it('returns null rather than a bogus address', () => {
    expect(clientIp(eventWith({ 'cf-connecting-ip': 'not-an-ip' }))).toBeNull()
  })
})

describe('edgeGeo', () => {
  it('reads Cloudflare request.cf when running on Workers', () => {
    const event = eventWith(
      {},
      {
        cloudflare: {
          request: {
            cf: {
              city: 'Barcelona',
              region: 'Catalonia',
              country: 'ES',
              latitude: '41.38',
              longitude: '2.17',
              timezone: 'Europe/Madrid',
              asOrganization: 'Vodafone ES'
            }
          }
        }
      }
    )
    expect(edgeGeo(event)).toEqual({
      city: 'Barcelona',
      region: 'Catalonia',
      country: null,
      countryCode: 'ES',
      latitude: 41.38,
      longitude: 2.17,
      timezone: 'Europe/Madrid',
      org: 'Vodafone ES'
    })
  })

  it('treats Cloudflare’s "unplaced" country codes as unknown', () => {
    // XX/T1 mean "we declined to place this" (Tor, some proxies) — not a country.
    const event = eventWith({}, { cloudflare: { request: { cf: { country: 'T1' } } } })
    expect(edgeGeo(event).countryCode).toBeNull()
  })

  it('falls back to the CDN headers when there is no request.cf', () => {
    const geo = edgeGeo(eventWith({ 'cf-ipcountry': 'DE', 'cf-ipcity': 'Berlin' }))
    expect(geo.countryCode).toBe('DE')
    expect(geo.city).toBe('Berlin')
  })

  it('decodes the percent-encoded city other CDNs send', () => {
    const geo = edgeGeo(eventWith({ 'x-vercel-ip-country': 'US', 'x-vercel-ip-city': 'San%20Francisco' }))
    expect(geo.city).toBe('San Francisco')
    expect(geo.countryCode).toBe('US')
  })

  it('reports nothing at all in local dev, where there is no edge', () => {
    expect(edgeGeo(eventWith({}))).toEqual(EMPTY_GEO)
    expect(hasLocation(EMPTY_GEO)).toBe(false)
  })
})

describe('resolveGeo', () => {
  it('does not call out when the edge already placed the request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    process.env.NEXOW_GEOIP_URL = 'https://example.test/{ip}'

    const event = eventWith({}, { cloudflare: { request: { cf: { country: 'ES', city: 'Barcelona' } } } })
    const geo = await resolveGeo(event, '203.0.113.9')

    expect(geo.city).toBe('Barcelona')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is off unless the operator configures a lookup', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    // No NEXOW_GEOIP_URL: sending a user's IP to a third party is the operator's
    // call to make, so the default is to send nothing.
    expect(await resolveGeo(eventWith({}), '203.0.113.9')).toEqual(EMPTY_GEO)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fills in from the configured lookup when the edge knew nothing', async () => {
    process.env.NEXOW_GEOIP_URL = 'https://example.test/{ip}/json'
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('https://example.test/203.0.113.9/json')
      return {
        ok: true,
        json: async () => ({ city: 'Lisbon', country_name: 'Portugal', country_code: 'PT', latitude: 38.7, longitude: -9.1 })
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const geo = await resolveGeo(eventWith({}), '203.0.113.9')
    expect(geo.city).toBe('Lisbon')
    expect(geo.country).toBe('Portugal')
    expect(geo.countryCode).toBe('PT')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('survives a lookup that fails, times out or changes shape', async () => {
    process.env.NEXOW_GEOIP_URL = 'https://example.test/{ip}'
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down') }))
    // A device ledger that can't reach a geo service still records the device.
    await expect(resolveGeo(eventWith({}), '203.0.113.9')).resolves.toEqual(EMPTY_GEO)

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })))
    await expect(resolveGeo(eventWith({}), '203.0.113.9')).resolves.toEqual(EMPTY_GEO)
  })

  it('skips the lookup entirely when there is no address to look up', async () => {
    process.env.NEXOW_GEOIP_URL = 'https://example.test/{ip}'
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await resolveGeo(eventWith({}), null)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
