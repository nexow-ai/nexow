// @vitest-environment node
//
// Unit tests for the Strava API proxy `server/api/connections/strava.post.ts`.
// Strava is OAuth2 with a refresh token, so the route makes TWO calls: a
// refresh-token exchange, then the read GET. We stub $fetch to answer each in
// turn and assert the form-encoded token request, the Bearer read, the path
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
  const mod = await import('~~/server/api/connections/strava.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/strava', () => {
  it('exchanges the refresh token, then reads with the bearer token', async () => {
    bodyToReturn = {
      clientId: '  12345  ',
      clientSecret: '  csecret  ',
      refreshToken: '  rtoken  ',
      path: '/athlete/activities',
      params: { per_page: 30 }
    }
    fetchMock
      .mockResolvedValueOnce({ access_token: 'TKN', token_type: 'Bearer' })
      .mockResolvedValueOnce([{ id: 1 }])

    const res = await handler(fakeEvent())
    expect(res).toEqual([{ id: 1 }])
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 1) token exchange: form-encoded refresh_token grant
    const [tokenUrl, tokenOpts] = fetchMock.mock.calls[0] as [string, Record<string, any>]
    expect(tokenUrl).toBe('https://www.strava.com/oauth/token')
    expect(tokenOpts.method).toBe('POST')
    expect(tokenOpts.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(tokenOpts.body).toContain('grant_type=refresh_token')
    expect(tokenOpts.body).toContain('client_id=12345')
    expect(tokenOpts.body).toContain('client_secret=csecret')
    expect(tokenOpts.body).toContain('refresh_token=rtoken')

    // 2) read GET: Bearer + the query
    const [readUrl, readOpts] = fetchMock.mock.calls[1] as [string, Record<string, any>]
    expect(readUrl).toContain('https://www.strava.com/api/v3/athlete/activities?')
    expect(readUrl).toContain('per_page=30')
    expect(readOpts.headers.Authorization).toBe('Bearer TKN')
  })

  it('exchanges a one-time authorization code and returns only the refresh token', async () => {
    bodyToReturn = { clientId: '12345', clientSecret: 'csecret', code: 'ONETIME' }
    fetchMock.mockResolvedValueOnce({ access_token: 'TKN', refresh_token: 'RFT', athlete: { id: 7 } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ refreshToken: 'RFT' })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [tokenUrl, tokenOpts] = fetchMock.mock.calls[0] as [string, Record<string, any>]
    expect(tokenUrl).toBe('https://www.strava.com/oauth/token')
    expect(tokenOpts.body).toContain('grant_type=authorization_code')
    expect(tokenOpts.body).toContain('code=ONETIME')
  })

  it('maps an exchange that yields no refresh token to 401', async () => {
    bodyToReturn = { clientId: '12345', clientSecret: 'csecret', code: 'ONETIME' }
    fetchMock.mockResolvedValueOnce({ access_token: 'TKN' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
  })

  it('rejects missing credentials with 400 and never calls upstream', async () => {
    bodyToReturn = { clientId: 'cid', clientSecret: 's', path: '/athlete' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Strava Client ID, Secret, or Refresh Token'
    })
    bodyToReturn = { clientSecret: 's', code: 'ONETIME' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Strava Client ID, Secret, or Refresh Token'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the allow-list or with traversal', async () => {
    bodyToReturn = { clientId: 'c', clientSecret: 's', refreshToken: 'r', path: '/uploads' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Strava path'
    })
    bodyToReturn = { clientId: 'c', clientSecret: 's', refreshToken: 'r', path: '/athlete/../uploads' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Strava path'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream token failure to the code/message it carries', async () => {
    bodyToReturn = { clientId: 'c', clientSecret: 's', refreshToken: 'r', path: '/athlete' }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { message: 'Bad Request' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
  })
})
