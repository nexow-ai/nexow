// @vitest-environment node
//
// Pure-logic + transport tests for the "custom_api" connector (bring-your-own REST
// API): app/connections/providers/custom-api.ts, plus catalog/registry wiring. The
// server-side SSRF/auth-attachment boundary is covered separately in
// test/server/customApi.test.ts — everything deterministic on the client side
// lives here. No Nuxt environment needed — the `~` alias still resolves
// (vitest.config).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { customApi } from '~/connections/providers/custom-api'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

describe('custom_api adapter shape', () => {
  it('is a registered service venue with the restCustomApi capability marker', () => {
    expect(PROVIDERS.custom_api).toBe(customApi)
    expect(customApi.id).toBe('custom_api')
    expect(customApi.requiresKey).toBe(true)
    expect(customApi.scopes).toEqual(['data'])
    expect(customApi.multiAccount).toBe(false)
    expect(typeof customApi.restCustomApi).toBe('function')
  })

  it('is catalog-available as a service venue with an open_data facet', () => {
    const venue = getVenue('custom_api')
    expect(venue?.available).toBe(true)
    expect(venue?.kind).toBe('service')
    expect(venue?.capabilities).toContain('open_data')
  })

  it('is not a candle feed — fetchHistory throws and subscribe reports a terminal error', () => {
    expect(() => customApi.fetchHistory({ symbol: 'x' }, null)).toThrow(/custom api/i)
    const onError = vi.fn()
    const unsub = customApi.subscribe({ symbol: 'x' }, null, () => {}, onError)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/custom api/i))
    expect(typeof unsub).toBe('function')
    expect(() => unsub()).not.toThrow()
  })
})

describe('custom_api adapter validate()', () => {
  it('rejects a missing or non-https base URL before any network call', async () => {
    await expect(customApi.validate!({ apiKey: '', meta: {} })).rejects.toThrow(/valid base url/i)
    await expect(customApi.validate!({ apiKey: '', meta: { baseUrl: 'not a url' } })).rejects.toThrow(/valid base url/i)
    await expect(customApi.validate!({ apiKey: '', meta: { baseUrl: 'http://api.example.com' } })).rejects.toThrow(/https/i)
  })

  it('accepts a valid https base URL', async () => {
    await expect(customApi.validate!({ apiKey: '', meta: { baseUrl: 'https://api.example.com' } })).resolves.toEqual({ accounts: [] })
  })
})

describe('custom_api adapter transport (restCustomApi)', () => {
  const realFetch = (globalThis as Record<string, unknown>).$fetch
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).$fetch = realFetch
  })

  it('rejects when the venue is not connected', async () => {
    await expect(customApi.restCustomApi!({ path: '/x' }, null)).rejects.toThrow(/connect/i)
  })

  it('rejects a connection with no base URL configured', async () => {
    const conn = { providerId: 'custom_api', apiKey: '', meta: {} }
    await expect(customApi.restCustomApi!({ path: '/x' }, conn)).rejects.toThrow(/base url/i)
  })

  it('rejects a path that does not start with / or that tries to traverse up', async () => {
    const conn = { providerId: 'custom_api', apiKey: '', meta: { baseUrl: 'https://api.example.com' } }
    await expect(customApi.restCustomApi!({ path: 'x' }, conn)).rejects.toThrow(/invalid path/i)
    await expect(customApi.restCustomApi!({ path: '/../x' }, conn)).rejects.toThrow(/invalid path/i)
  })

  it('forwards the connection meta + apiKey + path/params to the proxy', async () => {
    const fetchMock = vi.fn(async (..._args: any[]) => ({ status: 200, data: { ok: true }, text: '{"ok":true}' }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    const conn = {
      providerId: 'custom_api',
      apiKey: 'secret-key',
      meta: { baseUrl: 'https://api.example.com', authType: 'bearer' }
    }
    const res = await customApi.restCustomApi!({ path: '/v1/items', params: { limit: 10, active: true } }, conn)
    expect(res).toEqual({ status: 200, data: { ok: true }, text: '{"ok":true}' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; body: Record<string, unknown> }]
    expect(url).toBe('/api/connections/custom-api')
    expect(opts.method).toBe('POST')
    expect(opts.body).toMatchObject({
      baseUrl: 'https://api.example.com',
      authType: 'bearer',
      apiKey: 'secret-key',
      path: '/v1/items',
      params: { limit: '10', active: 'true' }
    })
  })

  it('defaults an unknown/missing authType to "none" rather than passing it through', async () => {
    const fetchMock = vi.fn(async (..._args: any[]) => ({ status: 200, data: null, text: '' }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    const conn = { providerId: 'custom_api', apiKey: '', meta: { baseUrl: 'https://api.example.com', authType: 'sudo' } }
    await customApi.restCustomApi!({ path: '/x' }, conn)
    const [, opts] = fetchMock.mock.calls[0] as [string, { body: Record<string, unknown> }]
    expect(opts.body.authType).toBe('none')
  })
})
