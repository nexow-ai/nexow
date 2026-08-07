// @vitest-environment node
//
// Wiring test for server/api/connections/guardian.post.ts. Core proxy
// behaviour is covered once in test/server/simpleKeyedProxy.test.ts.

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
  const mod = await import('~~/server/api/connections/guardian.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/guardian', () => {
  it('forwards a search GET with the hyphenated api-key param', async () => {
    bodyToReturn = { apiKey: 'mykey', path: '/search', params: { q: 'fintech' } }
    fetchMock.mockResolvedValue({ response: { status: 'ok', results: [] } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ response: { status: 'ok', results: [] } })
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('https://content.guardianapis.com/search?')
    expect(url).toContain('q=fintech')
    expect(url).toContain('api-key=mykey')
  })

  it('allows an arbitrary content-id path (no fixed prefix beyond the host)', async () => {
    bodyToReturn = { apiKey: 'k', path: '/world/2026/aug/07/some-slug' }
    fetchMock.mockResolvedValue({})
    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('https://content.guardianapis.com/world/2026/aug/07/some-slug?')
  })

  it('still rejects traversal', async () => {
    bodyToReturn = { apiKey: 'k', path: '/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
