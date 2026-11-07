// @vitest-environment node
//
// /api/boards/resolve-link answers the browser's cookie AND the mobile app's
// Bearer token: the app's post composer previews links through it. The route
// makes the server fetch a URL on the caller's behalf, so it stays closed to
// anonymous traffic and to a token the auth server refuses.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, type H3Event } from 'h3'

const state = vi.hoisted(() => ({
  cookieUser: null as { sub: string } | null,
  tokens: {} as Record<string, string>,
  body: undefined as unknown,
  resolved: [] as unknown[]
}))

vi.mock('h3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('h3')>()
  return {
    ...actual,
    readBody: vi.fn(async () => state.body),
    setResponseHeader: vi.fn()
  }
})

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => state.cookieUser),
  serverSupabaseClient: vi.fn()
}))

vi.mock('~~/server/utils/widgetEmbed', () => ({
  assertNotConnectedAppToken: () => {},
  bearerTokenFromAuthorization: (value: string | null | undefined) =>
    /^Bearer\s+(.+)$/i.exec(value?.trim() ?? '')?.[1]?.trim() || null,
  userIdFromBearerToken: async (token: string) => {
    const id = state.tokens[token]
    if (!id) throw createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
    return id
  }
}))

vi.mock('~~/server/utils/linkPreview', () => ({
  resolveLinkPreview: vi.fn(async (url: unknown) => {
    state.resolved.push(url)
    if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error('Unsupported link')
    return { url, title: 'Example', thumbnail: null }
  })
}))

type Handler = (event: unknown) => Promise<any>
let handler: Handler

beforeAll(async () => {
  handler = (await import('~~/server/api/boards/resolve-link.post')).default as unknown as Handler
})

beforeEach(() => {
  state.cookieUser = null
  state.tokens = {}
  state.body = { url: 'https://example.com/a' }
  state.resolved = []
})

const bearerEvent = (token: string) =>
  ({ headers: new Headers({ authorization: `Bearer ${token}` }), context: {} }) as unknown as H3Event
const cookieEvent = () => ({ headers: new Headers(), context: {} }) as unknown as H3Event

describe('boards/resolve-link', () => {
  it('previews a link for the mobile app’s Bearer session', async () => {
    state.tokens = { 'mobile-token': 'user-1' }
    await expect(handler(bearerEvent('mobile-token'))).resolves.toMatchObject({
      url: 'https://example.com/a',
      title: 'Example'
    })
  })

  it('still previews for the browser’s cookie session', async () => {
    state.cookieUser = { sub: 'user-2' }
    await expect(handler(cookieEvent())).resolves.toMatchObject({ title: 'Example' })
  })

  it('refuses anonymous callers without fetching anything', async () => {
    await expect(handler(cookieEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(state.resolved).toEqual([])
  })

  it('refuses an invalid token instead of falling back to the cookie', async () => {
    state.cookieUser = { sub: 'user-2' }
    await expect(handler(bearerEvent('expired'))).rejects.toMatchObject({ statusCode: 401 })
    expect(state.resolved).toEqual([])
  })

  it('answers an unreadable link with a 400', async () => {
    state.tokens = { 'mobile-token': 'user-1' }
    state.body = { url: 'file:///etc/passwd' }
    await expect(handler(bearerEvent('mobile-token'))).rejects.toMatchObject({ statusCode: 400 })
  })
})
