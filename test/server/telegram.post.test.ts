// @vitest-environment node
//
// Unit tests for the Telegram Bot API proxy
// `server/api/connections/telegram.post.ts`. Same pattern as the other connector
// proxy tests: install Nitro auto-imports on globalThis, stub $fetch, and assert
// the upstream URL, the method allow-list, and error mapping.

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
  const mod = await import('~~/server/api/connections/telegram.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/telegram', () => {
  it('forwards an allow-listed method as a GET to /bot<token>/<method> with params', async () => {
    bodyToReturn = { apiKey: '  123:ABC  ', method: 'getUpdates', params: { limit: 100 } }
    fetchMock.mockResolvedValue({ ok: true, result: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ ok: true, result: [] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toContain('https://api.telegram.org/bot123:ABC/getUpdates?')
    expect(url).toContain('limit=100')
    expect(opts.method).toBe('GET')
  })

  it('rejects a missing token with 400 and never calls upstream', async () => {
    bodyToReturn = { method: 'getMe' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Telegram bot token'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a method outside the allow-list (e.g. sendMessage)', async () => {
    bodyToReturn = { apiKey: 'k', method: 'sendMessage', params: { chat_id: 1, text: 'hi' } }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Telegram method'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream failure to the code/message it carries', async () => {
    bodyToReturn = { apiKey: 'k', method: 'getMe' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'Unauthorized' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Unauthorized' })
  })
})
