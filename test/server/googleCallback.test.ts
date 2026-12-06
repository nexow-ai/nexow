// @vitest-environment node
// GET /api/google/callback stores tokens only for a signed-in caller whose state cookie
// matches the state Google sent back. Every other answer is a redirect with the code never
// exchanged and nothing saved, so a forged callback (login CSRF) cannot attach someone
// else's Google account to the victim.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import * as h3 from 'h3'
import { SERVICE_SCOPES } from '~~/server/utils/googleOAuth'

const auth = vi.hoisted(() => ({ userId: 'u1' as string | null }))
vi.mock('~~/server/utils/requestUser', async () =>
  (await import('./requestUserMock')).withRequireUserId({ requestUserId: async () => auth.userId }))

vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => ({}) }))

const saved = vi.hoisted(() => [] as Record<string, unknown>[])
vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: () => ({ upsert: async (row: Record<string, unknown>) => { saved.push(row); return { error: null } } })
  })
}))

const fetched = vi.hoisted(() => [] as string[])

let callback: (event: h3.H3Event) => Promise<unknown>

beforeAll(async () => {
  process.env.NUXT_GOOGLE_CLIENT_ID = 'client-id'
  process.env.NUXT_GOOGLE_CLIENT_SECRET = 'client-secret'
  process.env.NUXT_SECRETS_KEY = 'test-secrets-key'
  const g = globalThis as Record<string, unknown>
  for (const name of ['defineEventHandler', 'setHeader', 'getQuery', 'sendRedirect'] as const) g[name] = h3[name]
  g.$fetch = async (url: string) => {
    fetched.push(url)
    return url.endsWith('/token')
      ? { access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }
      : { email: 'me@example.com', scope: SERVICE_SCOPES.calendar.join(' ') }
  }
  callback = (await import('~~/server/api/google/callback.get')).default as unknown as typeof callback
})

beforeEach(() => {
  auth.userId = 'u1'
  saved.length = 0
  fetched.length = 0
})

async function hit(query: string, cookies: Record<string, string>): Promise<string> {
  const req = new IncomingMessage(new Socket())
  req.method = 'GET'
  req.url = `/api/google/callback?${query}`
  req.headers.host = 'localhost:3000'
  req.headers.cookie = Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ')
  const event = h3.createEvent(req, new ServerResponse(req))
  await callback(event)
  return String(event.node.res.getHeader('location'))
}

const COOKIES = { google_oauth_state: 'state-1', google_oauth_service: 'calendar' }

describe('GET /api/google/callback', () => {
  it('connects a signed-in caller whose state matches', async () => {
    expect(await hit('code=c1&state=state-1', COOKIES)).toBe('/oauth/google?google=connected&service=calendar')
    expect(fetched).toHaveLength(2)
    expect(saved).toEqual([expect.objectContaining({ user_id: 'u1', email: 'me@example.com' })])
    // Stored sealed, never as the plaintext tokens.
    expect(JSON.stringify(saved)).not.toMatch(/"(access|refresh)"/)
  })

  it.each([
    ['a state that does not match the cookie', 'code=c1&state=forged', COOKIES],
    ['no state cookie at all', 'code=c1&state=state-1', { google_oauth_service: 'calendar' }],
    ['no code', 'state=state-1', COOKIES],
    ['an error from Google', 'error=access_denied&state=state-1', COOKIES],
    ['an unknown service cookie', 'code=c1&state=state-1', { ...COOKIES, google_oauth_service: 'drive' }]
  ])('refuses %s without exchanging the code', async (_case, query, cookies) => {
    expect(await hit(query, cookies)).toContain('google=error')
    expect(fetched).toEqual([])
    expect(saved).toEqual([])
  })

  it('refuses a signed-out caller even with a valid state', async () => {
    auth.userId = null
    expect(await hit('code=c1&state=state-1', COOKIES)).toContain('google=error')
    expect(fetched).toEqual([])
    expect(saved).toEqual([])
  })

  it('never redirects off-site, whatever the return cookie says', async () => {
    expect(await hit('code=c1&state=forged', { ...COOKIES, google_oauth_to: '//evil.example' })).toMatch(/^\/oauth\/google\?/)
  })
})
