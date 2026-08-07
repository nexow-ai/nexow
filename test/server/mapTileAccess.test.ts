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
  it('accepts valid coordinates and defaults the style, dark off', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2' })).toEqual({ z: 4, x: 3, y: 2, style: 'streets-v2', dark: false })
  })

  it('accepts an explicit allowed style', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2', style: 'satellite' })).toEqual({
      z: 4, x: 3, y: 2, style: 'satellite', dark: false
    })
  })

  it('accepts dark=1, seeded from the widget\'s live ctx.theme.dark', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2', dark: '1' })).toEqual({
      z: 4, x: 3, y: 2, style: 'streets-v2', dark: true
    })
  })

  it('treats any value other than \'1\'/\'true\' as dark off', () => {
    expect(parseTileCoords({ z: '4', x: '3', y: '2', dark: '0' }).dark).toBe(false)
    expect(parseTileCoords({ z: '4', x: '3', y: '2', dark: undefined }).dark).toBe(false)
  })

  it('rejects a non-integer coordinate', () => {
    expect(() => parseTileCoords({ z: '4.5', x: '3', y: '2' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: 'nope', x: '3', y: '2' })).toThrow(MapTileError)
  })

  it('rejects a zoom level outside 0-19', () => {
    expect(() => parseTileCoords({ z: '-1', x: '0', y: '0' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: '20', x: '0', y: '0' })).toThrow(MapTileError)
  })

  it('rejects x/y outside the tile grid for the given zoom', () => {
    // At z=2 the grid is 4x4 (0..3) — 4 and -1 are both out of range.
    expect(() => parseTileCoords({ z: '2', x: '4', y: '0' })).toThrow(MapTileError)
    expect(() => parseTileCoords({ z: '2', x: '0', y: '-1' })).toThrow(MapTileError)
  })

  it('accepts x/y at the edge of the grid', () => {
    expect(parseTileCoords({ z: '2', x: '3', y: '3' })).toEqual({ z: 2, x: 3, y: 3, style: 'streets-v2', dark: false })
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
  it('is a fixed, non-empty allow-list', () => {
    expect(ALLOWED_MAP_STYLES.size).toBeGreaterThan(0)
    expect(ALLOWED_MAP_STYLES.has('streets-v2')).toBe(true)
  })
})

describe('DARK_STYLE_VARIANT / resolveUpstreamStyle', () => {
  it('has a dark counterpart for every allowed style except satellite imagery', () => {
    expect(DARK_STYLE_VARIANT['streets-v2']).toBe('streets-v2-dark')
    expect(DARK_STYLE_VARIANT['topo-v2']).toBe('topo-v2-dark')
    expect(DARK_STYLE_VARIANT.dataviz).toBe('dataviz-dark')
    expect(DARK_STYLE_VARIANT.satellite).toBeUndefined()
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
    const url = buildMapTileUpstreamUrl({ z: 4, x: 3, y: 2, style: 'streets-v2', dark: false }, 'a b&c', 'sess ion')
    expect(url).toBe('https://tile.googleapis.com/v1/2dtiles/4/3/2?session=sess%20ion&key=a%20b%26c')
  })

  it('does not itself encode style/dark — those are already baked into the session', () => {
    const dark = buildMapTileUpstreamUrl({ z: 4, x: 3, y: 2, style: 'streets-v2', dark: true }, 'key', 'sess')
    const light = buildMapTileUpstreamUrl({ z: 4, x: 3, y: 2, style: 'streets-v2', dark: false }, 'key', 'sess')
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

  it('falls back further to the generic GOOGLE_API_KEY when no maps-specific var is set', () => {
    cfgState.runtimeConfig = {}
    const cfg = mapTileProviderConfig(fakeEvent({ GOOGLE_API_KEY: 'generic-key' }))
    expect(cfg.apiKey).toBe('generic-key')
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
    const first = await resolveMapSession('streets-v2', 'key-a', fetchImpl)
    const second = await resolveMapSession('streets-v2', 'key-a', fetchImpl)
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
    await resolveMapSession('streets-v2-dark', 'key-a', fetchImpl)
    expect(body?.mapType).toBe('roadmap')
    expect(Array.isArray(body?.styles)).toBe(true)
  })

  it('requests a separate session per upstream style', async () => {
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({ ok: true, json: () => ({ session: 'tok', expiry: String(Math.floor(Date.now() / 1000) + 3600) }) }))
    await resolveMapSession('streets-v2', 'key-a', fetchImpl)
    await resolveMapSession('satellite', 'key-a', fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('refreshes once the cached session is at/past its expiry', async () => {
    clearMapSessionCache()
    const expired = String(Math.floor(Date.now() / 1000) - 10)
    const fetchImpl = fakeFetch(() => ({ ok: true, json: () => ({ session: 'tok-2', expiry: expired }) }))
    await resolveMapSession('streets-v2', 'key-a', fetchImpl)
    await resolveMapSession('streets-v2', 'key-a', fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('throws MapTileError(502) when the provider rejects the session request', async () => {
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({ ok: false, json: () => ({}) }))
    await expect(resolveMapSession('streets-v2', 'bad-key', fetchImpl)).rejects.toMatchObject({ statusCode: 502 })
  })

  it('throws MapTileError(502) when the network request itself fails', async () => {
    clearMapSessionCache()
    const fetchImpl = vi.fn(async () => { throw new Error('network down') }) as unknown as typeof fetch
    await expect(resolveMapSession('streets-v2', 'key-a', fetchImpl)).rejects.toMatchObject({ statusCode: 502 })
  })

  it('throws MapTileError(502) when the response carries no session token', async () => {
    clearMapSessionCache()
    const fetchImpl = fakeFetch(() => ({ ok: true, json: () => ({}) }))
    await expect(resolveMapSession('streets-v2', 'key-a', fetchImpl)).rejects.toMatchObject({ statusCode: 502 })
  })
})
