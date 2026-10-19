// @vitest-environment node
//
// The deny list applied to every authenticated request, not just the heartbeat.
//
// The behaviour being pinned is the one that makes "blocked" mean what a user
// assumes it means: a session that is ALREADY signed in from an address the
// account blocks stops working immediately, on every route — not at its next
// heartbeat, and not never (a client that doesn't heartbeat).
//
// The other half is the cost and failure shape: anonymous traffic must do no work,
// the deny list must be read from cache rather than per request, and an unreadable
// list must let traffic through rather than 403 the whole site.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler, getRequestHeader, getRequestIP } from 'h3'

const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as Record<string, unknown> | null, throws: false }))
const dbState = vi.hoisted(() => ({ blocks: [] as { ip: string }[], reads: 0, fail: false }))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => {
    if (authState.throws) throw new Error('jwt expired')
    return authState.user
  })
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: (table: string) => {
      if (table !== 'user_ip_blocks') throw new Error(`unexpected table ${table}`)
      return {
        select: () => ({
          eq: async () => {
            dbState.reads += 1
            if (dbState.fail) return { data: null, error: { message: 'connection reset' } }
            return { data: dbState.blocks, error: null }
          }
        })
      }
    }
  })
}))

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestHeader = getRequestHeader
  g.getRequestIP = getRequestIP
})

type Handler = (event: unknown) => Promise<unknown>
let middleware: Handler
let resetIpBlockCache: () => void
let invalidateIpBlocks: (id: string) => void
let cachedIpBlocks: (c: unknown, id: string, now?: number) => Promise<unknown>
let CACHE_TTL_MS: number

beforeAll(async () => {
  middleware = (await import('~~/server/middleware/1.ipblock')).default as unknown as Handler
  const cache = await import('~~/server/utils/ipBlockCache')
  resetIpBlockCache = cache.resetIpBlockCache
  invalidateIpBlocks = cache.invalidateIpBlocks
  cachedIpBlocks = cache.cachedIpBlocks as never
  CACHE_TTL_MS = cache.CACHE_TTL_MS
})

const AUTH_COOKIE = 'sb-abcdefg-auth-token=eyJhbGciOi...; other=1'

function request(path: string, ip = '203.0.113.9', cookie: string | null = AUTH_COOKIE) {
  const headers: Record<string, string> = { 'cf-connecting-ip': ip }
  if (cookie) headers.cookie = cookie
  return { path, node: { req: { headers, socket: { remoteAddress: ip } } }, context: {} } as unknown
}

beforeEach(() => {
  resetIpBlockCache()
  authState.user = { sub: 'user-1' }
  authState.throws = false
  dbState.blocks = []
  dbState.reads = 0
  dbState.fail = false
})

describe('IP block middleware', () => {
  it('refuses a blocked caller on a route that has nothing to do with devices', async () => {
    // This is the whole point: the vault must close immediately, not at the next
    // heartbeat.
    dbState.blocks = [{ ip: '203.0.113.0/24' }]
    await expect(middleware(request('/api/vault/list'))).rejects.toMatchObject({
      statusCode: 403,
      data: { blocked: true, rule: '203.0.113.0/24' }
    })
  })

  it('lets an unblocked caller through', async () => {
    dbState.blocks = [{ ip: '198.51.100.0/24' }]
    await expect(middleware(request('/api/vault/list'))).resolves.toBeUndefined()
  })

  it('scopes the deny list to the account it belongs to', async () => {
    // The list is fetched per user id; another account's blocks are never consulted.
    dbState.blocks = [{ ip: '203.0.113.9' }]
    await expect(middleware(request('/api/vault/list'))).rejects.toMatchObject({ statusCode: 403 })

    authState.user = { sub: 'user-2' }
    dbState.blocks = []
    await expect(middleware(request('/api/vault/list'))).resolves.toBeUndefined()
  })

  it('does no work at all for anonymous traffic', async () => {
    dbState.blocks = [{ ip: '203.0.113.9' }]
    await expect(middleware(request('/api/vault/list', '203.0.113.9', null))).resolves.toBeUndefined()
    expect(dbState.reads).toBe(0)
  })

  it('skips non-API paths', async () => {
    dbState.blocks = [{ ip: '203.0.113.9' }]
    await expect(middleware(request('/dashboard'))).resolves.toBeUndefined()
    expect(dbState.reads).toBe(0)
  })

  it('exempts the routes with no account behind them', async () => {
    dbState.blocks = [{ ip: '203.0.113.9' }]
    // Stripe's and Twilio's webhooks, the signed-out public readers, and pre-session auth lookups.
    for (const path of ['/api/billing/webhook', '/api/phones/twilio/sms', '/api/public-profile/alice', '/api/auth/exists', '/api/health']) {
      await expect(middleware(request(path))).resolves.toBeUndefined()
    }
    expect(dbState.reads).toBe(0)
  })

  it('leaves a dead token to the route rather than 403ing it', async () => {
    authState.throws = true
    dbState.blocks = [{ ip: '203.0.113.9' }]
    // The route will 401 on its own; a confusing 403 here would be worse.
    await expect(middleware(request('/api/vault/list'))).resolves.toBeUndefined()
  })

  it('fails OPEN when the deny list cannot be read', async () => {
    // A flaky database must not 403 every request on the site. The heartbeat's own
    // fail-CLOSED read is what still ends the session.
    dbState.fail = true
    await expect(middleware(request('/api/vault/list'))).resolves.toBeUndefined()
  })

  it('reads the list once per user, not once per request', async () => {
    dbState.blocks = [{ ip: '198.51.100.0/24' }]
    for (let i = 0; i < 5; i++) await middleware(request('/api/vault/list'))
    expect(dbState.reads).toBe(1)
  })
})

describe('ipBlockCache', () => {
  const client = { from: () => ({ select: () => ({ eq: async () => {
    dbState.reads += 1
    if (dbState.fail) return { data: null, error: { message: 'boom' } }
    return { data: dbState.blocks, error: null }
  } }) }) } as never

  it('re-reads once the TTL has elapsed', async () => {
    const t0 = 1_000_000
    await cachedIpBlocks(client, 'user-1', t0)
    await cachedIpBlocks(client, 'user-1', t0 + CACHE_TTL_MS - 1)
    expect(dbState.reads).toBe(1)
    await cachedIpBlocks(client, 'user-1', t0 + CACHE_TTL_MS)
    expect(dbState.reads).toBe(2)
  })

  it('invalidate() makes the next block take effect immediately', async () => {
    const t0 = 1_000_000
    await cachedIpBlocks(client, 'user-1', t0)
    dbState.blocks = [{ ip: '203.0.113.9' }]
    // Without the bust this would still be the empty list for another 30s.
    invalidateIpBlocks('user-1')
    await expect(cachedIpBlocks(client, 'user-1', t0 + 1)).resolves.toEqual([{ ip: '203.0.113.9' }])
  })

  it('keeps serving a stale list rather than nothing when a refresh fails', async () => {
    const t0 = 1_000_000
    dbState.blocks = [{ ip: '203.0.113.9' }]
    await cachedIpBlocks(client, 'user-1', t0)
    dbState.fail = true
    // Strictly closer to the truth than "no blocks" — a flapping database must not
    // open the gate.
    await expect(cachedIpBlocks(client, 'user-1', t0 + CACHE_TTL_MS + 1)).resolves.toEqual([{ ip: '203.0.113.9' }])
  })

  it('reports "unknown" (null), not "no blocks", when it never had a list', async () => {
    dbState.fail = true
    await expect(cachedIpBlocks(client, 'user-fresh', 1_000_000)).resolves.toBeNull()
  })
})
