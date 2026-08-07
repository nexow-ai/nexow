// @vitest-environment node
//
// Tests for the shared keyed-REST-only provider factory
// (app/connections/providers/lib/venueRest.ts) — the base FRED, NASA,
// Guardian, Data.gov and OpenAQ are all built from. $fetch stubbed per
// docs/provider-capabilities.md (network lives in the proxy, not here).

import { describe, it, expect, vi, afterEach } from 'vitest'
import { venueRestProvider } from '~/connections/providers/lib/venueRest'

afterEach(() => {
  vi.unstubAllGlobals()
})

function makeProvider() {
  return venueRestProvider({
    id: 'testvenue',
    name: 'Testvenue',
    description: 'A test venue.',
    proxyRoute: 'testvenue',
    ping: { path: '/v1/ping', params: { foo: 'bar' } },
    checkPingResponse(data) {
      if (!(data as { ok?: boolean })?.ok) throw new Error('Testvenue API key is invalid')
    }
  })
}

describe('venueRestProvider — shape', () => {
  it('builds a keyed, data-only provider with restGet and no candle data', () => {
    const p = makeProvider()
    expect(p.requiresKey).toBe(true)
    expect(p.scopes).toEqual(['data'])
    expect(p.restGet).toBeTypeOf('function')
  })

  it('fetchHistory/subscribe throw pointing at venueGet', () => {
    const p = makeProvider()
    expect(() => p.fetchHistory({ symbol: 'x' }, null)).toThrow(/ctx\.data\.venueGet/)
    const onError = vi.fn()
    p.subscribe({ symbol: 'x' }, null, vi.fn(), onError)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/ctx\.data\.venueGet/))
  })
})

describe('venueRestProvider — validate', () => {
  it('calls the proxy with the ping path/params and rejects a blank key up front', async () => {
    const p = makeProvider()
    await expect(p.validate!({ apiKey: '  ', meta: {} })).rejects.toThrow(/API key is required/)
  })

  it('runs checkPingResponse against the proxy result', async () => {
    const p = makeProvider()
    const mock = vi.fn(async (_url: string, _opts?: unknown) => ({ ok: false }))
    vi.stubGlobal('$fetch', mock)
    await expect(p.validate!({ apiKey: 'k', meta: {} })).rejects.toThrow(/API key is invalid/)

    const [url, opts] = mock.mock.calls[0] as unknown as [string, { body: { apiKey: string; path: string; params: unknown } }]
    expect(url).toBe('/api/connections/testvenue')
    expect(opts.body).toEqual({ apiKey: 'k', path: '/v1/ping', params: { foo: 'bar' } })
  })

  it('resolves when checkPingResponse is satisfied', async () => {
    const p = makeProvider()
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => ({ ok: true }))
    )
    await expect(p.validate!({ apiKey: 'k', meta: {} })).resolves.toEqual({})
  })
})

describe('venueRestProvider — restGet', () => {
  const conn = { providerId: 'testvenue', apiKey: 'k', meta: {} }

  it('requires a connection', async () => {
    const p = makeProvider()
    await expect(p.restGet!({ path: '/v1/things' }, null)).rejects.toThrow(/Connect Testvenue/)
  })

  it('rejects a relative path or traversal before calling the proxy', async () => {
    const p = makeProvider()
    const mock = vi.fn()
    vi.stubGlobal('$fetch', mock)
    await expect(p.restGet!({ path: 'things' }, conn)).rejects.toThrow(/absolute REST path/)
    await expect(p.restGet!({ path: '/v1/../secrets' }, conn)).rejects.toThrow(/absolute REST path/)
    expect(mock).not.toHaveBeenCalled()
  })

  it('forwards path + coerced params to the proxy', async () => {
    const p = makeProvider()
    const mock = vi.fn(async (_url: string, _opts?: unknown) => ({ result: 1 }))
    vi.stubGlobal('$fetch', mock)
    const res = await p.restGet!({ path: '/v1/things', params: { limit: 5, flag: true, name: 'x', bad: {} as never } }, conn)
    expect(res).toEqual({ result: 1 })

    const [url, opts] = mock.mock.calls[0] as unknown as [string, { body: { apiKey: string; path: string; params: Record<string, unknown> } }]
    expect(url).toBe('/api/connections/testvenue')
    expect(opts.body.apiKey).toBe('k')
    expect(opts.body.path).toBe('/v1/things')
    // Numbers/strings/booleans pass through (booleans stringified); other
    // types (an object) are silently dropped, mirroring massive.ts's restGet.
    expect(opts.body.params).toEqual({ limit: 5, flag: 'true', name: 'x' })
  })
})
