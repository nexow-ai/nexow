// @vitest-environment node
//
// Unit tests for the shared "one venue, one fixed host, key injected
// server-side" proxy handler (server/utils/simpleKeyedProxy.ts) — the piece
// FRED/NASA/Guardian/Data.gov/OpenAQ's thin route files all delegate to.
// Same globalThis-stubbing pattern as the Trading Economics proxy test.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError } from 'h3'

const fetchMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.createError = createError
  g.$fetch = fetchMock
})

let handleSimpleKeyedProxy: typeof import('~~/server/utils/simpleKeyedProxy').handleSimpleKeyedProxy

beforeAll(async () => {
  const mod = await import('~~/server/utils/simpleKeyedProxy')
  handleSimpleKeyedProxy = mod.handleSimpleKeyedProxy
})

beforeEach(() => {
  fetchMock.mockReset()
})

const QUERY_CFG = {
  label: 'Testvenue',
  baseUrl: 'https://api.testvenue.example',
  allowedPrefixes: ['/v1/'],
  auth: { mode: 'query' as const, key: 'api_key' }
}

describe('handleSimpleKeyedProxy — query auth', () => {
  it('forwards a GET with the trimmed key appended as the configured query param', async () => {
    fetchMock.mockResolvedValue({ ok: true })
    const res = await handleSimpleKeyedProxy(
      { apiKey: '  secret  ', path: '/v1/things', params: { q: 'x' } },
      QUERY_CFG
    )
    expect(res).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://api.testvenue.example/v1/things?q=x&api_key=secret')
    expect(opts.method).toBe('GET')
  })

  it('strips a caller-supplied copy of the auth param so the real key wins', async () => {
    fetchMock.mockResolvedValue({})
    await handleSimpleKeyedProxy({ apiKey: 'real', path: '/v1/things', params: { api_key: 'evil' } }, QUERY_CFG)
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('api_key=real')
    expect(url).not.toContain('evil')
  })

  it('force-sets configured params, overriding any caller-supplied value', async () => {
    fetchMock.mockResolvedValue({})
    await handleSimpleKeyedProxy(
      { apiKey: 'k', path: '/v1/things', params: { file_type: 'xml', q: 'x' } },
      { ...QUERY_CFG, forcedParams: { file_type: 'json' } }
    )
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('file_type=json')
    expect(url).not.toContain('xml')
  })

  it('rejects a missing API key with 400 and never calls upstream', async () => {
    await expect(handleSimpleKeyedProxy({ path: '/v1/things' }, QUERY_CFG)).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Testvenue API key'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the allow-list or with traversal', async () => {
    await expect(handleSimpleKeyedProxy({ apiKey: 'k', path: '/v2/other' }, QUERY_CFG)).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Testvenue path'
    })
    await expect(handleSimpleKeyedProxy({ apiKey: 'k', path: '/v1/../secrets' }, QUERY_CFG)).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Testvenue path'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream failure to the code/message it carries', async () => {
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'Invalid API key' } })
    await expect(handleSimpleKeyedProxy({ apiKey: 'k', path: '/v1/things' }, QUERY_CFG)).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Invalid API key'
    })
  })
})

describe('handleSimpleKeyedProxy — header auth', () => {
  const HEADER_CFG = {
    label: 'Headervenue',
    baseUrl: 'https://api.headervenue.example',
    allowedPrefixes: ['/v3/'],
    auth: { mode: 'header' as const, key: 'X-API-Key' }
  }

  it('sends the key as a header, never in the query string', async () => {
    fetchMock.mockResolvedValue({})
    await handleSimpleKeyedProxy({ apiKey: 'headerkey', path: '/v3/locations', params: { limit: 1 } }, HEADER_CFG)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://api.headervenue.example/v3/locations?limit=1')
    expect(url).not.toContain('headerkey')
    expect((opts.headers as Record<string, string>)['X-API-Key']).toBe('headerkey')
  })
})
