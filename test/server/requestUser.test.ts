// @vitest-environment node
//
// requestUserId is the one place a platform-AI route learns who is calling: the web's
// session cookie, or the mobile app's `Authorization: Bearer <access token>`. What
// matters is that both reach the same user id, and that a bad token is refused rather
// than quietly swapped for whatever cookie rides along.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, type H3Event } from 'h3'

const authState = vi.hoisted(() => ({
  cookieUser: null as Record<string, unknown> | null,
  /** access token → user id Supabase auth accepts. */
  tokens: {} as Record<string, string>
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.cookieUser)
}))

vi.mock('~~/server/utils/widgetEmbed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetEmbed')>()),
  userIdFromBearerToken: async (token: string) => {
    const id = authState.tokens[token]
    if (!id) throw createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
    return id
  }
}))

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

beforeEach(() => {
  authState.cookieUser = null
  authState.tokens = {}
})

function eventWith(authorization?: string): H3Event {
  const headers = new Headers(authorization ? { authorization } : {})
  return { headers, context: {} } as unknown as H3Event
}

async function requestUserId(event: H3Event) {
  const mod = await import('~~/server/utils/requestUser')
  return mod.requestUserId(event)
}

describe('requestUserId', () => {
  it('reads the web session cookie when no Authorization header is sent', async () => {
    authState.cookieUser = { sub: 'web-user' }
    await expect(requestUserId(eventWith())).resolves.toBe('web-user')
  })

  it('reads the mobile Bearer token', async () => {
    authState.tokens = { 'mobile-token': 'mobile-user' }
    await expect(requestUserId(eventWith('Bearer mobile-token'))).resolves.toBe('mobile-user')
  })

  it('refuses an invalid Bearer token instead of falling back to the cookie', async () => {
    authState.cookieUser = { sub: 'web-user' }
    await expect(requestUserId(eventWith('Bearer expired'))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('answers null when the request carries no session at all', async () => {
    await expect(requestUserId(eventWith())).resolves.toBeNull()
  })

  it('tolerates the bare event node tests hand to routes', async () => {
    authState.cookieUser = { sub: 'web-user' }
    await expect(requestUserId({} as H3Event)).resolves.toBe('web-user')
  })
})
