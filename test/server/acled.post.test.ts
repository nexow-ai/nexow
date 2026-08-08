// @vitest-environment node
//
// Wiring test for server/api/connections/acled.post.ts. Core proxy behaviour is
// covered once in test/server/simpleKeyedProxy.test.ts.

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
  const mod = await import('~~/server/api/connections/acled.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/acled', () => {
  it('forwards a filtered read with the key as the `key` query param', async () => {
    bodyToReturn = {
      apiKey: 'mykey',
      path: '/acled/read',
      params: { country: 'Nigeria', event_date: '2020-01-01|2024-12-31', event_date_where: 'BETWEEN', limit: 500 }
    }
    fetchMock.mockResolvedValue({ success: true, count: 0, data: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ success: true, count: 0, data: [] })
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('https://api.acleddata.com/acled/read?')
    expect(url).toContain('country=Nigeria')
    // The date-range filter only works alongside its `_where` companion — a widget
    // that sends the range without it gets an exact-match query and zero rows.
    expect(url).toContain('event_date_where=BETWEEN')
    expect(url).toContain('key=mykey')
  })

  it('ignores a caller-supplied `key` so the connection\'s own key always wins', async () => {
    bodyToReturn = { apiKey: 'real', path: '/acled/read', params: { key: 'attacker-supplied' } }
    fetchMock.mockResolvedValue({ success: true })
    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('key=real')
    expect(url).not.toContain('attacker-supplied')
  })

  it('rejects a path outside the read endpoints', async () => {
    bodyToReturn = { apiKey: 'k', path: '/admin/whatever' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('still rejects traversal', async () => {
    bodyToReturn = { apiKey: 'k', path: '/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
