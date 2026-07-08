// @vitest-environment node
//
// Unit tests for the Spotify Web API proxy `server/api/connections/spotify.post.ts`.
// Spotify is OAuth2 client-credentials, so the route makes TWO calls: a token
// exchange, then the read GET. We stub $fetch to answer each in turn and assert the
// Basic-auth token request, the Bearer read, the path allow-list, and error mapping.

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
  const mod = await import('~~/server/api/connections/spotify.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/spotify', () => {
  it('exchanges the client credentials, then reads with the bearer token', async () => {
    bodyToReturn = {
      clientId: '  cid  ',
      clientSecret: '  csecret  ',
      path: '/search',
      params: { q: 'daft punk', type: 'track', limit: 5 }
    }
    fetchMock
      .mockResolvedValueOnce({ access_token: 'TKN', token_type: 'Bearer' })
      .mockResolvedValueOnce({ tracks: { items: [] } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ tracks: { items: [] } })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 1) token exchange: Basic base64(cid:csecret)
    const [tokenUrl, tokenOpts] = fetchMock.mock.calls[0] as [string, Record<string, any>]
    expect(tokenUrl).toBe('https://accounts.spotify.com/api/token')
    expect(tokenOpts.method).toBe('POST')
    expect(tokenOpts.body).toBe('grant_type=client_credentials')
    expect(tokenOpts.headers.Authorization).toBe(`Basic ${Buffer.from('cid:csecret').toString('base64')}`)

    // 2) read GET: Bearer + the search query
    const [readUrl, readOpts] = fetchMock.mock.calls[1] as [string, Record<string, any>]
    expect(readUrl).toContain('https://api.spotify.com/v1/search?')
    expect(readUrl).toContain('q=daft+punk')
    expect(readUrl).toContain('type=track')
    expect(readOpts.headers.Authorization).toBe('Bearer TKN')
  })

  it('rejects missing credentials with 400 and never calls upstream', async () => {
    bodyToReturn = { clientId: 'cid', path: '/search' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Spotify Client ID or Secret'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the allow-list or with traversal', async () => {
    bodyToReturn = { clientId: 'c', clientSecret: 's', path: '/me/tracks' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Spotify path'
    })
    bodyToReturn = { clientId: 'c', clientSecret: 's', path: '/search/../me' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Spotify path'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream token failure to the code/message it carries', async () => {
    bodyToReturn = { clientId: 'c', clientSecret: 's', path: '/browse/new-releases' }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { error: 'invalid_client' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
  })
})
