// @vitest-environment node
//
// Wiring test for server/api/connections/fred.post.ts — confirms it hands the
// right config (host, /fred/ prefix, api_key query auth, forced file_type)
// to the shared handler. Core proxy behaviour (allow-list, key-stripping,
// error mapping) is covered once in test/server/simpleKeyedProxy.test.ts.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'

let bodyToReturn: unknown
const fetchMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = fetchMock
})

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/connections/fred.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/fred', () => {
  it('forwards a /fred/ GET with api_key and forces file_type=json', async () => {
    bodyToReturn = { apiKey: ' mykey ', path: '/fred/series/observations', params: { series_id: 'GDP' } }
    fetchMock.mockResolvedValue({ observations: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ observations: [] })

    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('https://api.stlouisfed.org/fred/series/observations?')
    expect(url).toContain('series_id=GDP')
    expect(url).toContain('file_type=json')
    expect(url).toContain('api_key=mykey')
  })

  it('rejects a path outside /fred/', async () => {
    bodyToReturn = { apiKey: 'k', path: '/other/path' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
