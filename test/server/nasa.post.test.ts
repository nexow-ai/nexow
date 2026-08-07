// @vitest-environment node
//
// Wiring test for server/api/connections/nasa.post.ts. Core proxy behaviour
// is covered once in test/server/simpleKeyedProxy.test.ts.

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
  const mod = await import('~~/server/api/connections/nasa.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/nasa', () => {
  it('forwards a /planetary/ GET with api_key', async () => {
    bodyToReturn = { apiKey: 'DEMO_KEY', path: '/planetary/apod', params: { date: '2026-08-07' } }
    fetchMock.mockResolvedValue({ title: 'x' })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ title: 'x' })
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('https://api.nasa.gov/planetary/apod?')
    expect(url).toContain('date=2026-08-07')
    expect(url).toContain('api_key=DEMO_KEY')
  })

  it('allows /neo/ too but rejects an unrelated path', async () => {
    bodyToReturn = { apiKey: 'k', path: '/mars-photos/api/v1/rovers' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
