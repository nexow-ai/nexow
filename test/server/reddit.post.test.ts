// @vitest-environment node
//
// Unit tests for the Reddit API proxy `server/api/connections/reddit.post.ts`.
// Reddit is OAuth2 client-credentials, so the route makes TWO calls: a token
// exchange, then the read GET against oauth.reddit.com. We stub $fetch to answer
// each in turn and assert the Basic-auth token request, the Bearer read, the
// descriptive User-Agent Reddit requires, the path allow-list, and error mapping.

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
  const mod = await import('~~/server/api/connections/reddit.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/reddit', () => {
  it('exchanges the client credentials, then reads oauth.reddit.com with the bearer token', async () => {
    bodyToReturn = {
      clientId: '  cid  ',
      clientSecret: '  csecret  ',
      path: '/r/stocks/hot',
      params: { limit: 5 }
    }
    fetchMock
      .mockResolvedValueOnce({ access_token: 'TKN', token_type: 'bearer' })
      .mockResolvedValueOnce({ data: { children: [] } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ data: { children: [] } })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 1) token exchange: Basic base64(cid:csecret) against www.reddit.com
    const [tokenUrl, tokenOpts] = fetchMock.mock.calls[0] as [string, Record<string, any>]
    expect(tokenUrl).toBe('https://www.reddit.com/api/v1/access_token')
    expect(tokenOpts.method).toBe('POST')
    expect(tokenOpts.body).toBe('grant_type=client_credentials')
    expect(tokenOpts.headers.Authorization).toBe(`Basic ${Buffer.from('cid:csecret').toString('base64')}`)
    // Reddit throttles generic User-Agents hard — ours must be descriptive.
    expect(tokenOpts.headers['User-Agent']).toMatch(/nexow/i)

    // 2) read GET: Bearer + the listing params, always with raw_json=1
    const [readUrl, readOpts] = fetchMock.mock.calls[1] as [string, Record<string, any>]
    expect(readUrl).toContain('https://oauth.reddit.com/r/stocks/hot?')
    expect(readUrl).toContain('limit=5')
    expect(readUrl).toContain('raw_json=1')
    expect(readOpts.headers.Authorization).toBe('Bearer TKN')
    expect(readOpts.headers['User-Agent']).toMatch(/nexow/i)
  })

  it('rejects missing credentials with 400 and never calls upstream', async () => {
    bodyToReturn = { clientId: 'cid', path: '/r/stocks/hot' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Reddit Client ID or Secret'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the allow-list or with traversal', async () => {
    bodyToReturn = { clientId: 'c', clientSecret: 's', path: '/api/submit' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Reddit path'
    })
    bodyToReturn = { clientId: 'c', clientSecret: 's', path: '/r/../api/submit' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Reddit path'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream token failure to the code/message it carries', async () => {
    bodyToReturn = { clientId: 'c', clientSecret: 's', path: '/r/popular/hot' }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { message: 'Unauthorized' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
  })

  it('treats a token response without an access_token as an auth failure', async () => {
    bodyToReturn = { clientId: 'c', clientSecret: 's', path: '/r/popular/hot' }
    fetchMock.mockResolvedValueOnce({ error: 'invalid_grant' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
    // Never attempts the read without a token.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
