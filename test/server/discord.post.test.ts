// @vitest-environment node
//
// Unit tests for the Discord REST proxy `server/api/connections/discord.post.ts`.
// Same pattern as the other connector proxy tests: install Nitro auto-imports on
// globalThis, stub $fetch, and assert the upstream URL, the auth header, the path
// allow-list, and error mapping.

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
  const mod = await import('~~/server/api/connections/discord.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/discord', () => {
  it('forwards an allow-listed path as a GET with an Authorization: Bot header', async () => {
    bodyToReturn = { apiKey: '  k  ', path: '/channels/99/messages', params: { limit: 25 } }
    fetchMock.mockResolvedValue([])

    const res = await handler(fakeEvent())
    expect(res).toEqual([])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string> }]
    expect(url).toContain('https://discord.com/api/v10/channels/99/messages?')
    expect(url).toContain('limit=25')
    expect(opts.method).toBe('GET')
    expect(opts.headers.Authorization).toBe('Bot k')
  })

  it('rejects a missing token with 400 and never calls upstream', async () => {
    bodyToReturn = { path: '/users/@me' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Discord bot token'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the allow-list', async () => {
    bodyToReturn = { apiKey: 'k', path: '/guilds/1/bans' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Discord path'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path containing ".." even under an allow-listed prefix', async () => {
    bodyToReturn = { apiKey: 'k', path: '/channels/../guilds/1' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Discord path'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream failure to the code/message it carries', async () => {
    bodyToReturn = { apiKey: 'k', path: '/users/@me' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'Unauthorized' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Unauthorized' })
  })
})
