// @vitest-environment node
//
// Key resolution + input validation behind ctx.map's tile proxy
// (server/api/maps/tile.get.ts). Unlike openHttp/openImage/openStream, the upstream
// host here is never attacker-chosen (fixed provider template + platform key), so
// there is no SSRF boundary to test — the thing that matters is that z/x/y/style
// are validated against a hard allow-list before ever reaching the upstream URL,
// and that the platform key resolves the same runtimeConfig-then-env-fallback way
// every other platform-held secret in this codebase does.

import { describe, it, expect, vi } from 'vitest'
import type { H3Event } from 'h3'

// `useRuntimeConfig` is auto-imported; vitest resolves it through `#app/nuxt` (the
// billingUtils.test.ts precedent). A plain object is enough here — mapTileAccess
// only reads two flat keys off it. vi.mock is hoisted above the import below
// regardless of source order, so this works as a normal static import.
const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))

vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

import {
  MapTileError,
  ALLOWED_MAP_STYLES,
  DARK_STYLE_VARIANT,
  attributionForStyle,
  buildCelestialTileUrl,
  buildGibsTileUrl,
  isCelestialStyle,
  isGibsStyle,
  isKeylessStyle,
  maxZoomForStyle,
  tileGridFor,
  resolveUpstreamStyle,
  parseTileCoords,
  buildMapTileUpstreamUrl,
  mapTileProviderConfig,
  resolveMapSession,
  clearMapSessionCache
} from '~/../server/utils/mapTileAccess'

function fakeEvent(cloudflareEnv?: Record<string, string>): H3Event {
  return { context: cloudflareEnv ? { cloudflare: { env: cloudflareEnv } } : {} } as unknown as H3Event
}

describe('parseTileCoords', () => {
  it('accepts valid coordinates and defaults the style, dark off, scale 1', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2' })).toEqual({ z: 4, x: 3, y: 2, style: 'streets-v2', dark: false, scale: 1, date: '' })
  })

  it('accepts an explicit allowed style', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2', style: 'satellite' })).toEqual({
      z: 4, x: 3, y: 2, style: 'satellite', dark: false, scale: 1, date: ''
    })
  })

  it('accepts dark=1, seeded from the widget\'s live ctx.theme.dark', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2', dark: '1' })).toEqual({
      z: 4, x: 3, y: 2, style: 'streets-v2', dark: true, scale: 1, date: ''
    })
  })

  it('accepts the street-level styles the map needs for a precise location', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2', style: 'hybrid' }).style).toBe('hybrid')
    expect(parseTileCoords({ z: '4', x: '3', y: '2', style: 'traffic' }).style).toBe('traffic')
  })

  it('accepts scale=2 for retina tiles and rejects any other factor', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2', scale: '2' }).scale).toBe(2)
    // Absent means 1 — a widget that never asks must not start paying for 2x tiles.
    expect(parseTileCoords({ z: '4', x: '3', y: '2' }).scale).toBe(1)
    expect(() => parseTileCoords({ z: '4', x: '3', y: '2', scale: '3' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: '4', x: '3', y: '2', scale: '0' })).toThrow(MapTileError)
  })

  it('treats any value other than \'1\'/\'true\' as dark off', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2', dark: '0' }).dark).toBe(false)
    expect(parseTileCoords({ z: '4', x: '3', y: '2', dark: undefined }).dark).toBe(false)
  })

  it('rejects a non-integer coordinate', () => {
    expect(() => parseTileCoords({ z: '4.5', x: '3', y: '2' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: 'nope', x: '3', y: '2' })).toThrow(MapTileError)
  })

  it('rejects a zoom level outside 0-22', () => {
    expect(() => parseTileCoords({ z: '-1', x: '0', y: '0' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: '23', x: '0', y: '0' })).toThrow(MapTileError)
  })

  it('allows zoom past 19 — street level needs 20-22, and 19 is a block away', () => {
    expect(parseTileCoords({ z: '20', x: '0', y: '0' }).z).toBe(20)
    expect(parseTileCoords({ z: '22', x: '0', y: '0' }).z).toBe(22)
  })

  it('rejects x/y outside the tile grid for the given zoom', () => {
    // At z=2 the grid is 4x4 (0..3) — 4 and -1 are both out of range.
    expect(() => parseTileCoords({ z: '2', x: '4', y: '0' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: '2', x: '0', y: '-1' })).toThrow(MapTileError)
  })

  it('accepts x/y at the edge of the grid', () => {
    expect(parseTileCoords({ z: '2', x: '3', y: '3' })).toEqual({ z: 2, x: 3, y: 3, style: 'streets-v2', dark: false, scale: 1, date: '' })
  })

  it('rejects an unknown style rather than passing it through', () => {
    expect(() => parseTileCoords({ z: '4', x: '3', y: '2', style: 'attacker-supplied' })).toThrow(MapTileError)
  })

  it('rejects a widget-supplied dark style id directly — dark is a flag, not a style', () => {
    // A widget never learns 'streets-v2-dark' exists; only the base family ids are
    // in ALLOWED_MAP_STYLES, so passing the dark id straight through must still 400.
    expect(() => parseTileCoords({ z: '4', x: '3', y: '2', style: 'streets-v2-dark' })).toThrow(MapTileError)
  })
})

describe('ALLOWED_MAP_STYLES', () => {
  it('is a fixed, non-empty allow-list covering Earth and the celestial bodies', () => {
    expect(ALLOWED_MAP_STYLES.size).toBeGreaterThan(0)
    expect(ALLOWED_MAP_STYLES.has('streets-v2')).toBe(true)
    expect(ALLOWED_MAP_STYLES.has('moon')).toBe(true)
    expect(ALLOWED_MAP_STYLES.has('mars')).toBe(true)
  })
})

describe('celestial styles', () => {
  it('classifies moon/mars as celestial and Earth styles as not', () => {
    expect(isCelestialStyle('moon')).toBe(true)
    expect(isCelestialStyle('mars')).toBe(true)
    expect(isCelestialStyle('hybrid')).toBe(false)
    expect(isCelestialStyle('streets-v2')).toBe(false)
  })

  it('caps zoom per body — these are global mosaics, not a street-level pyramid', () => {
    expect(maxZoomForStyle('moon')).toBe(8)
    expect(maxZoomForStyle('mars')).toBe(7)
    expect(maxZoomForStyle('hybrid')).toBe(22)
    // Verified against the live service: Moon 404s at z9, Mars at z8.
    expect(() => parseTileCoords({ z: '9', x: '0', y: '0', style: 'moon' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: '8', x: '0', y: '0', style: 'mars' })).toThrow(MapTileError)
    expect(parseTileCoords({ z: '8', x: '0', y: '0', style: 'moon' }).z).toBe(8)
  })

  it('uses the EPSG:4326 grid — twice as WIDE as Mercator, same height', () => {
    // 2 columns x 1 row at level 0. Applying the square Mercator bound here would
    // 400 the entire eastern hemisphere of every lunar map.
    expect(parseTileCoords({ z: '0', x: '1', y: '0', style: 'moon' }).x).toBe(1)
    expect(() => parseTileCoords({ z: '0', x: '2', y: '0', style: 'moon' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: '0', x: '0', y: '1', style: 'moon' })).toThrow(MapTileError)
    // z3 -> 16 cols x 8 rows
    expect(parseTileCoords({ z: '3', x: '15', y: '7', style: 'moon' }).x).toBe(15)
    expect(() => parseTileCoords({ z: '3', x: '16', y: '0', style: 'moon' })).toThrow(MapTileError)
    // ...while Earth stays square: x=1 at z0 is out of range there.
    expect(() => parseTileCoords({ z: '0', x: '1', y: '0', style: 'hybrid' })).toThrow(MapTileError)
  })

  it('builds a WMTS URL with row BEFORE column ({z}/{y}/{x})', () => {
    // The opposite of XYZ. Verified live: /3/7/15 is 200 and /3/15/7 is 404, so a
    // transposed URL yields a wrong-but-plausible map where the grid is square and
    // 404s everywhere else.
    const coords = parseTileCoords({ z: '3', x: '15', y: '7', style: 'moon' })
    expect(buildCelestialTileUrl(coords)).toBe(
      'https://trek.nasa.gov/tiles/Moon/EQ/LRO_WAC_Mosaic_Global_303ppd_v02/1.0.0/default/default028mm/3/7/15.jpg'
    )
  })

  it('attributes each body to NASA, never to Google', () => {
    expect(attributionForStyle('moon')).toMatch(/NASA/)
    expect(attributionForStyle('mars')).toMatch(/NASA/)
    expect(attributionForStyle('moon')).not.toMatch(/Google/)
    expect(attributionForStyle('hybrid')).toBe('© Google')
  })

  it('refuses to build a celestial URL for an Earth style', () => {
    const coords = parseTileCoords({ z: '3', x: '1', y: '2', style: 'hybrid' })
    expect(() => buildCelestialTileUrl(coords)).toThrow(MapTileError)
  })
})

describe('NASA GIBS Earth-observation styles', () => {
  it('is keyless, like the celestial bodies', () => {
    expect(isGibsStyle('earth')).toBe(true)
    expect(isKeylessStyle('earth')).toBe(true)
    expect(isKeylessStyle('moon')).toBe(true)
    expect(isKeylessStyle('hybrid')).toBe(false)
  })

  it('uses the REAL GIBS matrix, which is not a power-of-two pyramid at low zoom', () => {
    // Read from its WMTS GetCapabilities: 2x1, 3x2, 5x3, 10x5, then doubling.
    // Deriving these with 2^z rejects real tiles (z1 col 2) and accepts impossible
    // ones (z1 col 3) — both silent, both wrong-looking-map bugs.
    expect(tileGridFor('earth', 0)).toEqual([2, 1])
    expect(tileGridFor('earth', 1)).toEqual([3, 2])
    expect(tileGridFor('earth', 2)).toEqual([5, 3])
    expect(tileGridFor('earth', 3)).toEqual([10, 5])
    expect(parseTileCoords({ z: '1', x: '2', y: '1', style: 'earth' }).x).toBe(2)
    expect(() => parseTileCoords({ z: '1', x: '3', y: '0', style: 'earth' })).toThrow(MapTileError)
    // Verified live: row 5 at z3 is a 400 upstream (grid is 10x5).
    expect(() => parseTileCoords({ z: '3', x: '0', y: '5', style: 'earth' })).toThrow(MapTileError)
  })

  it('caps zoom by TileMatrixSet depth — 250m 0-8, 500m 0-7, 1km 0-6', () => {
    expect(maxZoomForStyle('earth')).toBe(8)
    expect(maxZoomForStyle('bluemarble')).toBe(7)
    expect(maxZoomForStyle('earth-sst')).toBe(6)
    expect(() => parseTileCoords({ z: '9', x: '0', y: '0', style: 'earth' })).toThrow(MapTileError)
  })

  it('defaults a dated layer to yesterday, not today', () => {
    // GIBS publishes a day's imagery only once that day has ended somewhere on Earth,
    // so defaulting to "today" would routinely serve an empty map.
    const d = parseTileCoords({ z: '0', x: '0', y: '0', style: 'earth' }).date
    expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(d).toBe(new Date(Date.now() - 86_400_000).toISOString().slice(0, 10))
  })

  it('accepts an explicit date and rejects a malformed one', () => {
    expect(parseTileCoords({ z: '0', x: '0', y: '0', style: 'earth', date: '2005-08-29' }).date).toBe('2005-08-29')
    expect(() => parseTileCoords({ z: '0', x: '0', y: '0', style: 'earth', date: 'yesterday' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: '0', x: '0', y: '0', style: 'earth', date: '29/08/2005' })).toThrow(MapTileError)
  })

  it('carries no date for a layer with no time dimension', () => {
    expect(parseTileCoords({ z: '0', x: '0', y: '0', style: 'bluemarble' }).date).toBe('')
    // ...and every non-GIBS style is likewise dateless.
    expect(parseTileCoords({ z: '0', x: '0', y: '0', style: 'moon' }).date).toBe('')
  })

  it('builds the WMTS URL with row before column, and omits the date segment when absent', () => {
    expect(buildGibsTileUrl(parseTileCoords({ z: '3', x: '5', y: '2', style: 'earth', date: '2026-08-01' })))
      .toBe('https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/2026-08-01/250m/3/2/5.jpg')
    expect(buildGibsTileUrl(parseTileCoords({ z: '3', x: '5', y: '2', style: 'bluemarble' })))
      .toBe('https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/BlueMarble_ShadedRelief_Bathymetry/default/500m/3/2/5.jpg')
  })

  it('attributes NASA, never Google', () => {
    expect(attributionForStyle('earth')).toMatch(/NASA/)
    expect(attributionForStyle('earth-night')).toMatch(/NASA/)
    expect(attributionForStyle('earth')).not.toMatch(/Google/)
  })
})

describe('DARK_STYLE_VARIANT / resolveUpstreamStyle', () => {
  it('has a dark counterpart for every allowed style except the imagery-backed ones', () => {
    expect(DARK_STYLE_VARIANT['streets-v2']).toBe('streets-v2-dark')
    expect(DARK_STYLE_VARIANT['topo-v2']).toBe('topo-v2-dark')
    expect(DARK_STYLE_VARIANT.dataviz).toBe('dataviz-dark')
    expect(DARK_STYLE_VARIANT.traffic).toBe('traffic-dark')
    // Imagery has no light/dark skin — Google only honors custom styles on roadmap.
    expect(DARK_STYLE_VARIANT.satellite).toBeUndefined()
    expect(DARK_STYLE_VARIANT.hybrid).toBeUndefined()
  })

  it('resolves to the dark id when dark is true and one exists', () => {
    expect(resolveUpstreamStyle('streets-v2', true)).toBe('streets-v2-dark')
  })

  it('resolves to the base id when dark is false', () => {
    expect(resolveUpstreamStyle('streets-v2', false)).toBe('streets-v2')
  })

  it('falls back to the base id in dark mode when no dark variant exists (satellite)', () => {
    expect(resolveUpstreamStyle('satellite', true)).toBe('satellite')
  })
})

describe('buildMapTileUpstreamUrl', () => {
  it('builds the Google 2D tile URL from z/x/y, with the session and key URL-encoded', () => {
    const url = buildMapTileUpstreamUrl({ z: 4, x: 3, y: 2, style: 'streets-v2', dark: false, scale: 1, date: '' }, 'a b&c', 'sess ion')
    expect(url).toBe('https://tile.googleapis.com/v1/2dtiles/4/3/2?session=sess%20ion&key=a%20b%26c')
  })

  it('does not itself encode style/dark/scale — those are already baked into the session', () => {
    const dark = buildMapTileUpstreamUrl({ z: 4, x: 3, y: 2, style: 'streets-v2', dark: true, scale: 2, date: '' }, 'key', 'sess')
    const light = buildMapTileUpstreamUrl({ z: 4, x: 3, y: 2, style: 'streets-v2', dark: false, scale: 1, date: '' }, 'key', 'sess')
    expect(dark).toBe(light)
  })
})

describe('mapTileProviderConfig', () => {
  it('prefers runtimeConfig over the env fallback', () => {
    cfgState.runtimeConfig = { googleMapsApiKey: 'from-config', mapDefaultStyle: 'topo-v2' }
    const cfg = mapTileProviderConfig(fakeEvent({ GOOGLE_MAPS_API_KEY: 'from-env' }))
    expect(cfg).toEqual({ apiKey: 'from-config', defaultStyle: 'topo-v2' })
  })

  it('falls back to the Workers env binding when runtimeConfig is empty', () => {
    cfgState.runtimeConfig = { googleMapsApiKey: '', mapDefaultStyle: '' }
    const cfg = mapTileProviderConfig(fakeEvent({ GOOGLE_MAPS_API_KEY: 'from-env' }))
    expect(cfg.apiKey).toBe('from-env')
    expect(cfg.defaultStyle).toBe('streets-v2')
  })

  // CHANGED 2026-08-08: a generic GOOGLE_API_KEY used to be accepted as a last-resort
  // fallback. Removed — the two keys lived in different Cloud projects with different
  // APIs enabled, so a misconfigured maps key silently fell through to an unrelated
  // one and the only symptom was a blank map. A non-maps key must not become the maps
  // key by accident.
  it('does NOT fall back to a generic GOOGLE_API_KEY', () => {
    cfgState.runtimeConfig = {}
    const cfg = mapTileProviderConfig(fakeEvent({ GOOGLE_API_KEY: 'generic-key' }))
    expect(cfg.apiKey).toBe('')
  })

  it('still accepts the unprefixed GOOGLE_MAPS_API_KEY (the Workers binding spelling)', () => {
    cfgState.runtimeConfig = {}
    const cfg = mapTileProviderConfig(fakeEvent({ GOOGLE_MAPS_API_KEY: 'maps-key' }))
    expect(cfg.apiKey).toBe('maps-key')
  })

  it('resolves to an empty key when nothing is configured, rather than throwing', () => {
    cfgState.runtimeConfig = {}
    const cfg = mapTileProviderConfig(fakeEvent())
    expect(cfg.apiKey).toBe('')
  })
})

describe('resolveMapSession', () => {
  function fakeFetch(handler: (url: string, init?: RequestInit) => { ok: boolean, json: () => unknown }) {
    return vi.fn(async (url: string, init?: RequestInit) => handler(url, init)) as unknown as typeof fetch
  }

  it('creates a session against createSession and caches it for repeat calls with the same style', async () => {
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({ ok: true, json: () => ({ session: 'tok-1', expiry: String(Math.floor(Date.now() / 1000) + 3600) }) }))
    const first = await resolveMapSession('streets-v2', 'key-a', 1, fetchImpl)
    const second = await resolveMapSession('streets-v2', 'key-a', 1, fetchImpl)
    expect(first).toBe('tok-1')
    expect(second).toBe('tok-1')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('posts the mapType (and styles, when the family has one) to createSession', async () => {
    clearMapSessionCache()
    let body: Record<string, unknown> | undefined
    const fetchImpl = fakeFetch((_url, init) => {
      body = JSON.parse(String(init?.body))
      return { ok: true, json: () => ({ session: 'tok', expiry: String(Math.floor(Date.now() / 1000) + 3600) }) }
    })
    await resolveMapSession('streets-v2-dark', 'key-a', 1, fetchImpl)
    expect(body?.mapType).toBe('roadmap')
    expect(Array.isArray(body?.styles)).toBe(true)
  })

  it('posts layerTypes for the overlay-backed families', async () => {
    clearMapSessionCache()
    const bodies: Record<string, unknown>[] = []
    const fetchImpl = fakeFetch((_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return { ok: true, json: () => ({ session: 'tok', expiry: String(Math.floor(Date.now() / 1000) + 3600) }) }
    })
    // hybrid is what makes "see even the street" possible: imagery WITH road labels.
    await resolveMapSession('hybrid', 'key-a', 1, fetchImpl)
    expect(bodies[0]).toMatchObject({ mapType: 'satellite', layerTypes: ['layerRoadmap'] })
    await resolveMapSession('traffic', 'key-a', 1, fetchImpl)
    expect(bodies[1]).toMatchObject({ mapType: 'roadmap', layerTypes: ['layerTraffic'] })
    // Bare satellite must NOT carry an overlay, or every satellite map silently
    // gains labels the widget never asked for.
    await resolveMapSession('satellite', 'key-a', 1, fetchImpl)
    expect(bodies[2]!.layerTypes).toBeUndefined()
  })

  it('requests a separate session per upstream style', async () => {
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({ ok: true, json: () => ({ session: 'tok', expiry: String(Math.floor(Date.now() / 1000) + 3600) }) }))
    await resolveMapSession('streets-v2', 'key-a', 1, fetchImpl)
    await resolveMapSession('satellite', 'key-a', 1, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('requests a separate session per scale, and only asks for highDpi at 2x', async () => {
    clearMapSessionCache()
    const bodies: Record<string, unknown>[] = []
    const fetchImpl = fakeFetch((_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return { ok: true, json: () => ({ session: 'tok', expiry: String(Math.floor(Date.now() / 1000) + 3600) }) }
    })
    await resolveMapSession('streets-v2', 'key-a', 1, fetchImpl)
    await resolveMapSession('streets-v2', 'key-a', 2, fetchImpl)
    // Google bakes scale into the SESSION, so sharing one token across scales would
    // serve whichever variant happened to be created first.
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(bodies[0]!.scale).toBeUndefined()
    expect(bodies[0]!.highDpi).toBeUndefined()
    expect(bodies[1]).toMatchObject({ scale: 'scaleFactor2x', highDpi: true })
  })

  it('refreshes once the cached session is at/past its expiry', async () => {
    clearMapSessionCache()
    const expired = String(Math.floor(Date.now() / 1000) - 10)
    const fetchImpl = fakeFetch(() => ({ ok: true, json: () => ({ session: 'tok-2', expiry: expired }) }))
    await resolveMapSession('streets-v2', 'key-a', 1, fetchImpl)
    await resolveMapSession('streets-v2', 'key-a', 1, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('throws MapTileError(502) when the provider rejects the session request', async () => {
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({ ok: false, json: () => ({}) }))
    await expect(resolveMapSession('streets-v2', 'bad-key', 1, fetchImpl)).rejects.toMatchObject({ statusCode: 502 })
  })

  it("carries Google's own reason through, so a blank map is attributable", async () => {
    // Every realistic failure here is a deployment misconfiguration with a precise
    // fix (API not enabled; an HTTP-referrer-restricted key, which can never work for
    // a server-to-server createSession). They are indistinguishable from the outside
    // — the widget just shows blank tiles — so the reason has to survive.
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({
      ok: false,
      json: () => ({ error: { message: 'Map Tiles API has not been used in project 1 before or it is disabled.' } })
    }))
    await expect(resolveMapSession('streets-v2', 'k', 1, fetchImpl))
      .rejects.toThrow(/Map Tiles API has not been used/)
  })

  it('still refuses cleanly when the error body is unreadable', async () => {
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({ ok: false, json: () => { throw new Error('not json') } }))
    await expect(resolveMapSession('streets-v2', 'k', 1, fetchImpl)).rejects.toMatchObject({ statusCode: 502 })
  })

  it('throws MapTileError(502) when the network request itself fails', async () => {
    clearMapSessionCache()
    const fetchImpl = vi.fn(async () => { throw new Error('network down') }) as unknown as typeof fetch
    await expect(resolveMapSession('streets-v2', 'key-a', 1, fetchImpl)).rejects.toMatchObject({ statusCode: 502 })
  })

  it('throws MapTileError(502) when the response carries no session token', async () => {
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({ ok: true, json: () => ({}) }))
    await expect(resolveMapSession('streets-v2', 'key-a', 1, fetchImpl)).rejects.toMatchObject({ statusCode: 502 })
  })
})
