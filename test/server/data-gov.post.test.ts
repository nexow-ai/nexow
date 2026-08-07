// @vitest-environment node
//
// Wiring test for server/api/connections/data-gov.post.ts. Core proxy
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
  const mod = await import('~~/server/api/connections/data-gov.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/data-gov', () => {
  it('forwards a College Scorecard GET with api_key, any api.data.gov sub-path allowed', async () => {
    bodyToReturn = {
      apiKey: 'DEMO_KEY',
      path: '/ed/collegescorecard/v1/schools',
      params: { per_page: 1, fields: 'id,school.name' }
    }
    fetchMock.mockResolvedValue({ results: [{ id: 1 }] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ results: [{ id: 1 }] })
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('https://api.data.gov/ed/collegescorecard/v1/schools?')
    expect(url).toContain('api_key=DEMO_KEY')
  })

  it('a different member API path (NREL) is also allowed — the gateway has no fixed prefix', async () => {
    bodyToReturn = { apiKey: 'k', path: '/nrel/utility_rates/v3.json' }
    fetchMock.mockResolvedValue({})
    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('https://api.data.gov/nrel/utility_rates/v3.json?')
  })

  it('still rejects traversal', async () => {
    bodyToReturn = { apiKey: 'k', path: '/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
