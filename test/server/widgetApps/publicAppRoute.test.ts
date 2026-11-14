// @vitest-environment node
//
// The public API of a deployed widget app: server/routes/[username]/apps/[slug]/[...path].ts.
//
// Pinned here is the SILENCE of its refusals — an unknown user, slug or route, a
// wrong verb, a deeper path and a tier the caller is not in are all the same 404 —
// and the two deliberate exceptions (401 when a tier needs a caller, 429). CORS is
// granted to exactly one shape (a public GET), the cache header to exactly one
// (an anonymous public GET with a ttl), and the backend is invoked with the
// request's query/body as the `call` object a handler expects.
//
// Harness: the widgetApiRoute.test.ts shape — Nitro auto-imports shimmed on
// globalThis (setResponseStatus is the real h3 one and writes event.node.res),
// `#supabase/server` mocked, the engine faked.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { makeFakeDb, rowsIn, type Row } from './fakeAppDb'

const db = makeFakeDb(['widget_app_deployments', 'widget_app_runs', 'widget_app_members'])

const state = vi.hoisted(() => ({
  user: null as { sub: string } | null,
  token: null as { ownerId: string; username: string } | null,
  ipBlocks: [] as { ip: string }[],
  ip: '203.0.113.9',
  rateAllowed: true
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => { if (!state.user) throw new Error('no session'); return state.user }),
  serverSupabaseServiceRole: vi.fn(() => db.client)
}))
vi.mock('~~/server/utils/ipBlockCache', () => ({ cachedIpBlocks: vi.fn(async () => state.ipBlocks) }))

// The widget Stats tab's activity log (0206): asserted on, never written.
const activity = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }))
vi.mock('~~/server/utils/widgetActivity', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('~~/server/utils/widgetActivity')
  return { ...actual, logWidgetActivity: vi.fn((row: Record<string, unknown>) => { activity.rows.push(row) }) }
})

// `setResponseStatus` is also a Nuxt app composable (`#app/composables/ssr`), and under
// Vitest the real one takes its client branch, so the route's status never lands on
// the fake response. Point that import back at h3 — the fix contactAndHealth.test.ts
// documents — so the status asserted here is the production one.
vi.mock('#app/composables/ssr', async () => ({
  setResponseStatus: (await vi.importActual<typeof import('h3')>('h3')).setResponseStatus
}))

const engine = vi.hoisted(() => ({ requests: [] as Request[], answer: { ok: true, result: { price: 1 }, logs: [], usage: { waCalls: 1, wallMs: 2 } } as Row }))
vi.mock('~~/server/utils/widgetApps/engine', () => ({
  widgetAppEngine: () => ({
    deploy: async () => ({ ok: true }),
    remove: async () => {},
    invoke: async ({ request }: { request: Request }) => { engine.requests.push(request); return new Response(JSON.stringify(engine.answer)) }
  })
}))

interface FakeEvent {
  method: string
  params: Record<string, string>
  query: Record<string, unknown>
  headers: Record<string, string>
  body?: string
  context: Record<string, unknown>
  res: { headers: Record<string, string | number> }
  node: { res: { statusCode: number } }
}
function ev(over: Partial<FakeEvent> = {}): FakeEvent {
  return { method: 'GET', params: { username: 'alice', slug: 'quotes', path: 'latest' }, query: {}, headers: {}, context: {}, res: { headers: {} }, node: { res: { statusCode: 200 } }, ...over }
}

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler
let resetCache: () => void
const PREV = process.env.NUXT_WIDGET_APPS_SIGNING_KEY

beforeAll(async () => {
  process.env.NUXT_WIDGET_APPS_SIGNING_KEY = 'test-signing-key'
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRouterParam = (e: FakeEvent, k: string) => e.params[k]
  g.getQuery = (e: FakeEvent) => e.query
  g.getRequestHeader = (e: FakeEvent, k: string) => e.headers[k.toLowerCase()]
  g.getRequestIP = () => state.ip
  g.readRawBody = async (e: FakeEvent) => e.body
  g.setResponseHeader = (e: FakeEvent, k: string, v: string | number) => { e.res.headers[k] = v }
  g.useRuntimeConfig = () => ({})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const mod = await import('~~/server/routes/[username]/apps/[slug]/[...path]')
  handler = mod.default as unknown as Handler
  resetCache = mod.__resetAppResponseCache
})
afterAll(() => {
  if (PREV === undefined) delete process.env.NUXT_WIDGET_APPS_SIGNING_KEY
  else process.env.NUXT_WIDGET_APPS_SIGNING_KEY = PREV
})

const MANIFEST = {
  version: 1, slug: 'quotes', name: 'Quotes',
  api: {
    latest: { method: 'GET', auth: 'public', ttlSeconds: 60 },
    live: { method: 'GET', auth: 'public' },
    mine: { method: 'GET', auth: 'user' },
    post: { method: 'POST', auth: 'member' },
    admin: { method: 'POST', auth: 'owner' }
  }
}

let ipSeq = 0
beforeEach(async () => {
  db.reset()
  resetCache()
  const { __resetDeploymentCache } = await import('~~/server/utils/widgetApps/deployments')
  __resetDeploymentCache()
  state.user = null
  state.token = null
  state.ipBlocks = []
  state.ip = `203.0.113.${(ipSeq++ % 200) + 1}`
  state.rateAllowed = true
  engine.requests = []
  activity.rows = []
  engine.answer = { ok: true, result: { price: 1 }, logs: [], usage: { waCalls: 1, wallMs: 2 } }
  rowsIn(db, 'widget_app_deployments').push({ id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice-id', slug: 'quotes', manifest: MANIFEST, script_name: 'w-dep-1', status: 'active', plan_key: 'free', limits: null })
  db.rpc.resolve_widget_app = (a) => (a.p_username === 'alice' && a.p_slug === 'quotes' ? 'dep-1' : null)
  db.rpc.widget_app_role = (a) => {
    if (!a.p_viewer) return 'anon'
    if (a.p_viewer === 'alice-id') return 'owner'
    const m = rowsIn(db, 'widget_app_members').find((r) => r.user_id === a.p_viewer && r.status === 'active')
    return m ? m.role : 'user'
  }
  db.rpc.resolve_widget_api_token = () => state.token
  db.rpc.hit_rate_limit = (a) => [{ allowed: state.rateAllowed, remaining: (a.p_limit as number) - 1, reset_at: new Date(Date.now() + 60_000).toISOString() }]
  db.rpc.widget_app_usage_bump = () => null
})

async function call(e: FakeEvent): Promise<{ status: number; body?: unknown; message?: string; headers: Record<string, string | number> }> {
  try {
    const body = await handler(e)
    return { status: e.node.res.statusCode, body, headers: e.res.headers }
  } catch (err) {
    const e2 = err as { statusCode?: number; statusMessage?: string }
    return { status: e2.statusCode ?? 500, message: e2.statusMessage, headers: e.res.headers }
  }
}

describe('ctx.auth.username', () => {
  const profileReads = () => db.calls.filter((c) => c.table === 'profiles')
  const sentCaller = async () => (await engine.requests[0]!.json()).call.caller

  it('is looked up for a signed-in cookie caller', async () => {
    state.user = { sub: 'bob-id' }
    rowsIn(db, 'profiles').push({ id: 'bob-id', username: 'bob_u' })
    const out = await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'mine' }, headers: { cookie: 'sb=1' } }))
    expect(out.status).toBe(200)
    expect(await sentCaller()).toEqual({ id: 'bob-id', username: 'bob_u', role: 'user' })
  })

  it('costs an anonymous caller no database read', async () => {
    const out = await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'live' } }))
    expect(out.status).toBe(200)
    expect(await sentCaller()).toBeNull()
    expect(profileReads()).toHaveLength(0)
  })

  it('a refused caller costs no read either, and a token already carries the name', async () => {
    state.user = { sub: 'bob-id' }
    expect((await call(ev({ method: 'POST', body: '{}', params: { username: 'alice', slug: 'quotes', path: 'admin' }, headers: { cookie: 'sb=1' } }))).status).toBe(404)
    expect(profileReads()).toHaveLength(0)

    state.user = null
    state.token = { ownerId: 'carol-id', username: 'carol_u' }
    const out = await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'live' }, headers: { authorization: 'Bearer nxw_' + 'a'.repeat(43) } }))
    expect(out.status).toBe(200)
    expect(await sentCaller()).toMatchObject({ id: 'carol-id', username: 'carol_u' })
    expect(profileReads()).toHaveLength(0)
  })
})

describe('refusals are indistinguishable', () => {
  it.each([
    ['reserved username', { params: { username: 'api', slug: 'quotes', path: 'latest' } }],
    ['bad slug', { params: { username: 'alice', slug: 'Not A Slug', path: 'latest' } }],
    ['deeper path', { params: { username: 'alice', slug: 'quotes', path: 'latest/extra' } }],
    ['traversal', { params: { username: 'alice', slug: 'quotes', path: '..' } }]
  ])('404s on %s without touching the database', async (_label, over) => {
    const out = await call(ev(over as Partial<FakeEvent>))
    expect(out.status).toBe(404)
    expect(db.rpcCalls).toHaveLength(0)
  })

  it('404s an unknown user/slug, an inactive deployment, an undeclared route and a wrong verb alike', async () => {
    expect((await call(ev({ params: { username: 'bob', slug: 'quotes', path: 'latest' } }))).status).toBe(404)
    expect((await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'nope' } }))).status).toBe(404)
    expect((await call(ev({ method: 'POST', body: '{}' }))).status).toBe(404) // latest is GET
    expect((await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'post' } }))).status).toBe(404) // post is POST
    rowsIn(db, 'widget_app_deployments')[0]!.status = 'paused'
    const out = await call(ev())
    expect(out).toMatchObject({ status: 404, message: 'Not found' })
    expect(engine.requests).toHaveLength(0)
  })

  it('404s (not 403) a tier the caller is not in; 401 only when there is no caller at all', async () => {
    expect((await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'mine' } }))).status).toBe(401)
    state.user = { sub: 'bob-id' }
    expect((await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'mine' }, headers: { cookie: 'sb=1' } }))).status).toBe(200)
    expect((await call(ev({ method: 'POST', body: '{}', params: { username: 'alice', slug: 'quotes', path: 'post' }, headers: { cookie: 'sb=1' } }))).status).toBe(404)
    rowsIn(db, 'widget_app_members').push({ deployment_id: 'dep-1', user_id: 'bob-id', role: 'member', status: 'active' })
    expect((await call(ev({ method: 'POST', body: '{}', params: { username: 'alice', slug: 'quotes', path: 'post' }, headers: { cookie: 'sb=1' } }))).status).toBe(200)
    expect((await call(ev({ method: 'POST', body: '{}', params: { username: 'alice', slug: 'quotes', path: 'admin' }, headers: { cookie: 'sb=1' } }))).status).toBe(404)
  })

  it('OPTIONS answers 204 with CORS whether or not the route exists', async () => {
    const out = await call(ev({ method: 'OPTIONS', params: { username: 'nobody', slug: 'x', path: 'y' } }))
    expect(out.status).toBe(204)
    expect(out.headers['access-control-allow-origin']).toBe('*')
    expect(db.rpcCalls).toHaveLength(0)
    expect((await call(ev({ method: 'DELETE' }))).status).toBe(405)
  })

  it('a bearer nxw_ token that does not resolve is a 401', async () => {
    const out = await call(ev({ headers: { authorization: 'Bearer nxw_' + 'a'.repeat(43) } }))
    expect(out.status).toBe(401)
  })

  it('honours the caller’s own IP deny list', async () => {
    state.user = { sub: 'bob-id' }
    state.ipBlocks = [{ ip: state.ip }]
    const out = await call(ev({ headers: { cookie: 'sb=1' } }))
    expect(out.status).toBe(403)
  })
})

describe('headers', () => {
  it('CORS * only on a public GET; cache-control public only for an ANONYMOUS public GET with a ttl', async () => {
    const anon = await call(ev())
    expect(anon.headers['access-control-allow-origin']).toBe('*')
    expect(anon.headers['cache-control']).toBe('public, max-age=60')

    const anonNoTtl = await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'live' } }))
    expect(anonNoTtl.headers['access-control-allow-origin']).toBe('*')
    expect(anonNoTtl.headers['cache-control']).toBe('private, no-store')

    state.user = { sub: 'bob-id' }
    const signedIn = await call(ev({ headers: { cookie: 'sb=1' } }))
    expect(signedIn.headers['access-control-allow-origin']).toBe('*')
    expect(signedIn.headers['cache-control']).toBe('private, no-store')

    const userTier = await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'mine' }, headers: { cookie: 'sb=1' } }))
    expect(userTier.headers['access-control-allow-origin']).toBeUndefined()

    rowsIn(db, 'widget_app_members').push({ deployment_id: 'dep-1', user_id: 'bob-id', role: 'member', status: 'active' })
    const post = await call(ev({ method: 'POST', body: '{}', params: { username: 'alice', slug: 'quotes', path: 'post' }, headers: { cookie: 'sb=1' } }))
    expect(post.status).toBe(200)
    expect(post.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('serves an anonymous public GET from the in-process cache within its ttl, and never a signed-in one', async () => {
    const a = await call(ev({ query: { s: 'BTC' } }))
    const b = await call(ev({ query: { s: 'BTC' } }))
    expect(a.body).toBe(b.body)
    expect(b.headers['x-nexow-cache']).toBe('hit')
    expect(engine.requests).toHaveLength(1)
    await call(ev({ query: { s: 'ETH' } }))
    expect(engine.requests).toHaveLength(2)
    state.user = { sub: 'bob-id' }
    await call(ev({ query: { s: 'BTC' }, headers: { cookie: 'sb=1' } }))
    expect(engine.requests).toHaveLength(3)
  })
})

describe('invocation', () => {
  it('hands the query to a GET handler and the JSON body to a POST handler, as the caller', async () => {
    const get = await call(ev({ query: { s: 'BTC' } }))
    expect(get.status).toBe(200)
    expect(JSON.parse(get.body as string)).toEqual({ price: 1 })
    const req = engine.requests[0]!
    expect(req.url).toBe('https://w.internal/api/latest')
    const sent = await req.json()
    expect(sent.call).toEqual({ method: 'GET', route: 'latest', query: { s: 'BTC' }, body: null, caller: null })
    expect(sent.input).toEqual({ s: 'BTC' })

    state.token = { ownerId: 'alice-id', username: 'alice' }
    const post = await call(ev({ method: 'POST', body: '{"x":1}', params: { username: 'alice', slug: 'quotes', path: 'admin' }, headers: { authorization: 'Bearer nxw_' + 'b'.repeat(43) } }))
    expect(post.status).toBe(200)
    const sent2 = await engine.requests[1]!.json()
    expect(sent2.call).toEqual({ method: 'POST', route: 'admin', query: {}, body: { x: 1 }, caller: { id: 'alice-id', username: 'alice', role: 'owner' } })
    expect(db.rpcCalls.some((c) => c.fn === 'resolve_widget_api_token' && c.args.p_lineage === 'lin-1')).toBe(true)
  })

  it('maps the envelope to HTTP: status honoured, errors as { error } with a recorded run, and nothing cached', async () => {
    engine.answer = { ok: true, status: 201, result: { made: true }, logs: [], usage: { waCalls: 0, wallMs: 1 } }
    expect((await call(ev())).status).toBe(201)
    resetCache()
    engine.answer = { ok: false, status: 400, error: { message: 'bad symbol' }, logs: [], usage: { waCalls: 0, wallMs: 1 } }
    const err = await call(ev())
    expect(err.status).toBe(400)
    expect(JSON.parse(err.body as string)).toEqual({ error: 'bad symbol' })
    expect(rowsIn(db, 'widget_app_runs')[0]).toMatchObject({ trigger: 'api', name: 'latest', status: 'error', error: 'bad symbol', caller_id: null })
    engine.answer = { ok: false, error: { message: 'threw' }, logs: [], usage: { waCalls: 0, wallMs: 1 } }
    expect((await call(ev())).status).toBe(500)
    expect(engine.requests).toHaveLength(3)
  })

  it('refuses an oversized or non-JSON POST body before any lookup', async () => {
    const big = await call(ev({ method: 'POST', body: 'x'.repeat(40 * 1024), params: { username: 'alice', slug: 'quotes', path: 'post' } }))
    expect(big.status).toBe(413)
    const bad = await call(ev({ method: 'POST', body: 'nope', params: { username: 'alice', slug: 'quotes', path: 'post' } }))
    expect(bad.status).toBe(400)
    expect(db.rpcCalls).toHaveLength(0)
  })

  it('429s when the shared budget is exhausted, saying nothing about what exists', async () => {
    state.rateAllowed = false
    const out = await call(ev())
    expect(out.status).toBe(429)
    expect(out.headers['retry-after']).toBeDefined()
    expect(engine.requests).toHaveLength(0)
  })

  it('per-IP: the 31st POST in a minute is refused', async () => {
    state.user = { sub: 'alice-id' }
    const params = { username: 'alice', slug: 'quotes', path: 'admin' }
    let last = 0
    for (let i = 0; i < 31; i++) last = (await call(ev({ method: 'POST', body: '{}', params, headers: { cookie: 'sb=1' } }))).status
    expect(last).toBe(429)
  })
})

describe('activity log (the widget Stats tab)', () => {
  it('files every request under the deployer: a run, a cache hit, a failure that keeps its run row', async () => {
    await call(ev({ query: { s: 'BTC' } }))
    await call(ev({ query: { s: 'BTC' } }))
    expect(activity.rows).toHaveLength(2)
    expect(activity.rows[0]).toMatchObject({
      userId: 'alice-id', lineageId: 'lin-1', deploymentId: 'dep-1',
      category: 'api', kind: 'app-route', name: 'latest', status: 'ok', httpStatus: 200, waCalls: 1,
      details: { method: 'GET', query: { s: 'BTC' }, cache: 'miss' }
    })
    expect(typeof activity.rows[0]!.invocationId).toBe('string')
    expect(activity.rows[1]).toMatchObject({ status: 'ok', httpStatus: 200, details: { cache: 'hit' } })
    expect(activity.rows[1]!.invocationId).toBeUndefined()

    resetCache()
    engine.answer = { ok: false, status: 400, error: { message: 'bad symbol' }, logs: [{ level: 'error', message: 'nope', time: 1 }], usage: { waCalls: 0, wallMs: 1 } }
    await call(ev())
    const failed = activity.rows[2]!
    expect(failed).toMatchObject({ status: 'error', httpStatus: 400, summary: 'bad symbol' })
    // The run row and the activity row share the invocation id, so the detail view finds the logs.
    expect(rowsIn(db, 'widget_app_runs')[0]!.id).toBe(failed.invocationId)
  })

  it('files a refusal once the route is known, and nothing for an unknown one', async () => {
    await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'mine' } }))
    expect(activity.rows).toHaveLength(1)
    expect(activity.rows[0]).toMatchObject({ status: 'refused', httpStatus: 401, name: 'mine' })
    await call(ev({ params: { username: 'alice', slug: 'quotes', path: 'nope' } }))
    expect(activity.rows).toHaveLength(1)
  })
})
