// @vitest-environment node
//
// The routes the mobile app calls, answered for a caller who has no cookie.
//
// `requestUserId` has existed since the mobile Bearer work, but it was wired into
// exactly one route — so every other authenticated endpoint answered 401 to the
// app while looking perfectly healthy from a browser. The credit balance was the
// visible casualty: the app's widget builder reads it, got 401 forever, and
// silently showed no credits at all until a build failed with 402.
//
// Two shapes are covered here because the routes come in two shapes:
//
//   * service-role routes need only the caller's ID — `requestUserId`, and the
//     `.eq('user_id', …)` filter IS the authorization (the deviceRows rule);
//   * RLS-scoped routes ALSO need a client the policies recognise. A Bearer
//     request handed to `serverSupabaseClient` carries no session, so the read
//     comes back empty and the route reports an empty account rather than a
//     refusal — the failure this suite exists to prevent.

import { readFile } from 'node:fs/promises'
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler, type H3Event } from 'h3'

type Row = Record<string, any>

const authState = vi.hoisted(() => ({
  /** Claims the cookie path resolves to, or null for a signed-out browser. */
  cookieUser: null as Record<string, unknown> | null,
  /** access token → user id the auth server accepts. */
  tokens: {} as Record<string, string>
}))

const db = vi.hoisted(() => ({
  /** Rows the RLS-scoped client returns, keyed by the client that asked. */
  creditRows: {} as Record<string, Row>,
  /** Which Authorization header the anon client was built with, if any. */
  lastAuthHeader: null as string | null,
  subs: [] as Row[]
}))

// A bare `useRuntimeConfig()` auto-import is rewritten by the unimport transform
// into an import from #app/nuxt under vitest, so a global shim never sees it —
// and the real one throws "[nuxt] instance unavailable" outside an app.
const runtimeConfig = {
  klipyApiKey: 'klipy-key',
  public: { supabase: { url: 'https://db.test', key: 'anon-key' } }
}
vi.mock('#imports', () => ({ useRuntimeConfig: () => runtimeConfig }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => runtimeConfig }))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.cookieUser),
  // The cookie client answers for the cookie user, and for nobody when there is
  // no cookie — exactly what a Bearer caller used to get.
  serverSupabaseClient: vi.fn(async () => creditClient(
    (authState.cookieUser?.sub as string | undefined) ?? null
  ))
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options?: { global?: { headers?: Record<string, string> } }) => {
    const header = options?.global?.headers?.Authorization ?? null
    db.lastAuthHeader = header
    const token = header?.replace(/^Bearer\s+/i, '') ?? null
    const asUser = token ? (authState.tokens[token] ?? null) : null
    return {
      ...creditClient(asUser),
      auth: {
        getUser: async (t: string) => {
          const id = authState.tokens[t]
          return id
            ? { data: { user: { id } }, error: null }
            : { data: { user: null }, error: { message: 'bad token' } }
        },
        getClaims: async (t: string) => {
          const id = authState.tokens[t]
          return id
            ? { data: { claims: { sub: id, session_id: `session-${id}` } }, error: null }
            : { data: null, error: { message: 'bad token' } }
        }
      }
    }
  }
}))

/** A client that can only see `asUser`'s row — a stand-in for the RLS policy. */
function creditClient(asUser: string | null) {
  return {
    from(table: string) {
      if (table !== 'credit_accounts') throw new Error(`unexpected table ${table}`)
      const b = {
        select: () => b,
        eq: () => b,
        async maybeSingle() {
          const row = asUser ? db.creditRows[asUser] : undefined
          return { data: row ?? null, error: null }
        }
      }
      return b
    }
  }
}

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from(table: string) {
      if (table !== 'user_push_subscriptions') throw new Error(`unexpected table ${table}`)
      return {
        upsert: async (row: Row) => {
          db.subs.push({ ...row })
          return { error: null }
        }
      }
    }
  })
}))

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.getQuery = vi.fn(() => queryToReturn)
  g.getRequestIP = vi.fn(() => '203.0.113.7')
  g.setResponseHeader = vi.fn()
})

let bodyToReturn: unknown
let queryToReturn: Record<string, string> = {}

type Handler = (event: unknown) => Promise<any>
let balance: Handler
let subscribe: Handler
let gifs: Handler

beforeAll(async () => {
  gifs = (await import('~~/server/api/community/chat/gifs.get')).default as unknown as Handler
  balance = (await import('~~/server/api/billing/balance.get')).default as unknown as Handler
  subscribe = (await import('~~/server/api/push/subscribe.post')).default as unknown as Handler
})

beforeEach(() => {
  authState.cookieUser = null
  authState.tokens = {}
  db.creditRows = {}
  db.lastAuthHeader = null
  db.subs = []
  bodyToReturn = undefined
  queryToReturn = {}
})

/** An event carrying a Bearer token, the way the mobile app sends one. */
function bearerEvent(token: string): H3Event {
  return { headers: new Headers({ authorization: `Bearer ${token}` }), context: {} } as unknown as H3Event
}

/** An event with no Authorization header — the browser's cookie request. */
const cookieEvent = () => ({}) as unknown as H3Event

describe('billing/balance — an RLS-scoped route', () => {
  it('answers the mobile caller its own balance', async () => {
    authState.tokens = { 'mobile-token': 'user-1' }
    db.creditRows = { 'user-1': { balance: 120, held: 20, plan_key: 'supporter' } }

    const result = await balance(bearerEvent('mobile-token'))

    expect(result.balance).toBe(120)
    // available = balance − held is what actually gates a generation.
    expect(result.available).toBe(100)
    expect(result.plan_key).toBe('supporter')
  })

  it('reads AS the caller, so the policies still apply', async () => {
    authState.tokens = { 'mobile-token': 'user-1' }
    db.creditRows = { 'user-1': { balance: 5 } }

    await balance(bearerEvent('mobile-token'))

    // The token is on the client, not merely resolved to an id and dropped —
    // without this the read would run as the anon role and return nothing.
    expect(db.lastAuthHeader).toBe('Bearer mobile-token')
  })

  it('still answers the browser through its cookie', async () => {
    authState.cookieUser = { sub: 'user-2' }
    db.creditRows = { 'user-2': { balance: 42, held: 0 } }

    await expect(balance(cookieEvent())).resolves.toMatchObject({ balance: 42, available: 42 })
  })

  it('refuses a request with no session at all', async () => {
    await expect(balance(cookieEvent())).rejects.toMatchObject({ statusCode: 401 })
  })

  it('refuses an invalid token instead of falling back to the cookie', async () => {
    authState.cookieUser = { sub: 'user-2' }
    db.creditRows = { 'user-2': { balance: 999 } }

    await expect(balance(bearerEvent('expired'))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('an account with no credit row reads as zero, not as an error', async () => {
    authState.tokens = { 'mobile-token': 'fresh-user' }

    await expect(balance(bearerEvent('mobile-token'))).resolves.toMatchObject({
      balance: 0,
      available: 0,
      plan_key: 'free'
    })
  })
})

describe('the vault, which is deliberately only half open', () => {
  it('leaves the decrypting route on the cookie', async () => {
    // /api/vault/list returns every secret in PLAINTEXT — it exists to hydrate
    // the web client's in-memory vault. A native app has no business holding
    // the account's whole credential set, so this one must not learn to read a
    // Bearer token, however convenient that would be. (The frame's per-widget
    // listing is a different door with its own scope and its own tests —
    // server/api/mobile/widgets/[id]/connections.get.ts.)
    const source = await readFile(new URL('../../server/api/vault/list.get.ts', import.meta.url), 'utf8')
    expect(source).toContain('serverSupabaseUser')
    expect(source).not.toMatch(/\brequ(?:est|ire)UserId\b/)
  })

  it('opens the writing routes to the phone', async () => {
    // set and delete carry a secret IN, never out: the phone's connect form
    // posts a key here and never reads it back. Both resolve the caller as
    // the platform-AI routes do — cookie or Bearer, a forged token refused.
    for (const route of ['set.post', 'delete.post']) {
      const source = await readFile(new URL(`../../server/api/vault/${route}.ts`, import.meta.url), 'utf8')
      expect(source).toMatch(/\brequ(?:est|ire)UserId\(/)
      expect(source).not.toContain('serverSupabaseUser')
    }
  })

  it('opens the one route that answers with names and counts', async () => {
    // /api/vault/health says whether this deployment can READ the caller's
    // secrets, never what they are — which is how a client learns that a
    // connection with `hasCredentials: true` still will not work here.
    const source = await readFile(new URL('../../server/api/vault/health.get.ts', import.meta.url), 'utf8')
    expect(source).toMatch(/\brequ(?:est|ire)UserId\(/)
    expect(source).not.toContain('serverSupabaseUser')
  })
})

describe('push/subscribe — a service-role route', () => {
  const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123'
  const KEYS = { p256dh: 'B'.repeat(87) + '=', auth: 'A'.repeat(22) }

  it('registers an endpoint for the mobile caller', async () => {
    authState.tokens = { 'mobile-token': 'user-1' }
    bodyToReturn = { endpoint: ENDPOINT, keys: KEYS }

    await expect(subscribe(bearerEvent('mobile-token'))).resolves.toMatchObject({ ok: true })
    expect(db.subs.at(-1)?.user_id).toBe('user-1')
  })

  it('refuses an invalid token', async () => {
    bodyToReturn = { endpoint: ENDPOINT, keys: KEYS }
    await expect(subscribe(bearerEvent('expired'))).rejects.toMatchObject({ statusCode: 401 })
    expect(db.subs).toHaveLength(0)
  })

  it('still serves the browser', async () => {
    authState.cookieUser = { sub: 'user-2' }
    bodyToReturn = { endpoint: ENDPOINT, keys: KEYS }

    await subscribe(cookieEvent())
    expect(db.subs.at(-1)?.user_id).toBe('user-2')
  })
})

describe('community/chat/gifs — the sticker and GIF catalogue', () => {
  const sticker = 'https://static.klipy.com/ii/abc/0f/ab/1Sv8sUEx.gif'

  function stubKlipy() {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url)
      return new Response(JSON.stringify({
        next: '',
        results: [{
          id: 'k1',
          media_formats: {
            gif: { url: sticker, dims: [200, 200] },
            tinygif: { url: sticker.replace('1Sv8sUEx', 'tiny'), dims: [100, 100] }
          }
        }]
      }), { headers: { 'content-type': 'application/json' } })
    }))
    return calls
  }

  it('answers the mobile caller the same stickers the web picks from', async () => {
    // The phone has no cookie. Before this route read the Bearer token, its
    // sticker tab could only ever be empty, and "stickers" on the phone meant
    // emoji art under the wrong name.
    authState.tokens = { 'mobile-token': 'user-1' }
    queryToReturn = { kind: 'sticker' }
    const calls = stubKlipy()

    const result = await gifs(bearerEvent('mobile-token'))

    expect(result.results).toEqual([
      expect.objectContaining({ id: 'k1', fullUrl: sticker })
    ])
    expect(calls[0]).toContain('searchfilter=sticker')
    vi.unstubAllGlobals()
  })

  it('still serves the browser through its cookie', async () => {
    authState.cookieUser = { sub: 'user-2' }
    stubKlipy()

    await expect(gifs(cookieEvent())).resolves.toMatchObject({ next: null })
    vi.unstubAllGlobals()
  })

  it('refuses a caller with no session, and an invalid token', async () => {
    const calls = stubKlipy()

    await expect(gifs(cookieEvent())).rejects.toMatchObject({ statusCode: 401 })
    await expect(gifs(bearerEvent('expired'))).rejects.toMatchObject({ statusCode: 401 })
    // Nothing reaches the paid upstream for a caller who is not signed in.
    expect(calls).toHaveLength(0)
    vi.unstubAllGlobals()
  })
})
