// @vitest-environment node
//
// The widget API route itself — the surface every other module in this feature
// exists to protect, and the one an attacker actually touches.
//
// What is pinned here is the ORDER and the SILENCE of its refusals:
//
//   * the tier gate runs before a single step executes, and before any
//     credential is opened;
//   * an unknown widget, a wrong verb, a param outside its enum and an audience
//     the caller is not in are all the SAME 404 — the namespace must not be an
//     existence oracle;
//   * the two deliberate exceptions (401 when a tier needs a caller, 429) say
//     nothing about what exists;
//   * CORS is granted to exactly one shape — an anonymous public GET — and
//     never with credentials.
//
// Harness: Nitro auto-imports shimmed on globalThis, `#supabase/server` mocked,
// and the executor stubbed so this test is about the ROUTE's decisions rather
// than about step execution (covered by widgetApiEvaluate.test.ts).

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

// ---- state the mocks read ---------------------------------------------------
const state = vi.hoisted(() => ({
  user: null as { sub: string } | null,
  endpoint: null as Record<string, unknown> | null,
  gateAllows: true,
  token: null as { ownerId: string, username: string } | null,
  rpcCalls: [] as { fn: string, args: Record<string, unknown> }[],
  executed: 0,
  execResult: { ok: true } as unknown,
  cacheRow: null as Record<string, unknown> | null,
  ipBlocks: [] as { ip: string }[]
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => {
    if (!state.user) throw new Error('no session')
    return state.user
  }),
  serverSupabaseServiceRole: vi.fn(() => makeDb())
}))

vi.mock('~~/server/utils/widgetApi/execute', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('~~/server/utils/widgetApi/execute')
  return {
    ...actual,
    executeSteps: vi.fn(async () => { state.executed += 1; return state.execResult }),
    selfHostsFor: () => new Set(['nexow.ai'])
  }
})

vi.mock('~~/server/utils/ipBlockCache', () => ({
  cachedIpBlocks: vi.fn(async () => state.ipBlocks)
}))

// The widget Stats tab's activity log (0206): asserted on, never written.
const activity = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }))
vi.mock('~~/server/utils/widgetActivity', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('~~/server/utils/widgetActivity')
  return { ...actual, logWidgetActivity: vi.fn((row: Record<string, unknown>) => { activity.rows.push(row) }) }
})

function makeDb() {
  const table = (name: string) => ({
    select: () => table(name),
    eq: () => table(name),
    maybeSingle: async () => ({ data: name === 'widget_api_cache' ? state.cacheRow : null }),
    upsert: async () => ({ data: null, error: null }),
    order: () => table(name),
    limit: async () => ({ data: [], error: null })
  })
  return {
    from: (name: string) => table(name),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args })
      if (fn === 'resolve_widget_api_endpoint') return { data: state.endpoint, error: null }
      if (fn === 'can_call_widget_api') return { data: state.gateAllows, error: null }
      if (fn === 'resolve_widget_api_token') return { data: state.token, error: null }
      if (fn === 'take_widget_api_lease') return { data: true, error: null }
      return { data: null, error: null }
    }
  }
}

// ---- Nitro auto-imports -----------------------------------------------------
type Handler = (event: unknown) => Promise<unknown>
let handler: Handler

interface FakeEvent {
  method: string
  path: string
  params: Record<string, string>
  query: Record<string, unknown>
  headers: Record<string, string>
  body?: string
  res: { status: number, headers: Record<string, string | number> }
  /** Real h3's setResponseStatus writes here — see the note on the shims. */
  node: { res: { statusCode: number, statusMessage?: string } }
}

function ev(over: Partial<FakeEvent> = {}): FakeEvent {
  return {
    method: 'GET',
    path: '/alice/api/widgets/quotes-api/quotes/latest',
    params: { username: 'alice', slug: 'quotes-api', controller: 'quotes', endpoint: 'latest' },
    query: {},
    headers: {},
    res: { status: 200, headers: {} },
    node: { res: { statusCode: 200 } },
    ...over
  }
}

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRouterParam = (e: FakeEvent, k: string) => e.params[k]
  g.getQuery = (e: FakeEvent) => e.query
  g.getRequestHeader = (e: FakeEvent, k: string) => e.headers[k.toLowerCase()]
  g.getRequestIP = () => '203.0.113.9'
  g.getRequestHost = () => 'nexow.ai'
  g.readRawBody = async (e: FakeEvent) => e.body
  g.setResponseHeader = (e: FakeEvent, k: string, v: string | number) => { e.res.headers[k] = v }
  // NOT shimmed: the Nuxt transform auto-imports the real h3 setResponseStatus
  // (it does auto-import setResponseHeader, getRouterParam and getRequestIP,
  // which is why those ARE shimmed). Real h3 writes event.node.res.statusCode,
  // so the fake event carries that shape and `call()` reads it back. Shimming a
  // name the transform has already bound is how a route test starts asserting
  // against a function the route never calls.
  g.useRuntimeConfig = () => ({})

  const mod = await import('~~/server/routes/[username]/api/widgets/[slug]/[controller]/[endpoint]')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  activity.rows = []
  state.user = null
  state.gateAllows = true
  state.token = null
  state.rpcCalls = []
  state.executed = 0
  state.execResult = { ok: true }
  state.cacheRow = null
  state.ipBlocks = []
  state.endpoint = {
    endpointId: 'e1',
    lineageId: 'lin-1',
    ownerId: 'alice-id',
    slug: 'quotes-api',
    minimumAuth: 'public',
    controller: 'quotes',
    name: 'latest',
    method: 'GET',
    auth: 'public',
    audience: 'everyone',
    audienceTag: null,
    params: [],
    steps: [{ op: 'transform', as: 'out', from: { ok: true }, pipeline: [] }],
    respond: null,
    ttlSeconds: 0
  }
})

async function call(e: FakeEvent): Promise<{ status: number, body?: unknown, error?: { statusCode: number, statusMessage: string } }> {
  try {
    const body = await handler(e)
    return { status: e.node.res.statusCode, body }
  } catch (err) {
    const e2 = err as { statusCode?: number, statusMessage?: string }
    return { status: e2.statusCode ?? 500, error: { statusCode: e2.statusCode ?? 500, statusMessage: e2.statusMessage ?? '' } }
  }
}

// ─────────────────────────────────────────────────────────────────────────────

describe('path validation happens before any I/O', () => {
  it.each([
    ['reserved username', { username: 'api' }],
    ['malformed username', { username: 'A' }],
    ['bad slug', { slug: 'Not A Slug' }],
    ['traversal in controller', { controller: '..' }],
    ['traversal in endpoint', { endpoint: 'a/b' }]
  ])('404s on %s without touching the database', async (_label, params) => {
    const out = await call(ev({ params: { ...ev().params, ...params } }))
    expect(out.status).toBe(404)
    expect(state.rpcCalls).toHaveLength(0)
  })
})

describe('refusals are indistinguishable', () => {
  it('404s an endpoint that does not exist', async () => {
    state.endpoint = null
    const out = await call(ev())
    expect(out.error).toMatchObject({ statusCode: 404, statusMessage: 'Not found' })
  })

  it('404s a WRONG VERB rather than 405 — a 405 would confirm it exists', async () => {
    const out = await call(ev({ method: 'POST', body: '{}' }))
    expect(out.error?.statusCode).toBe(404)
  })

  it('404s an audience the caller is not in, with the same message', async () => {
    state.endpoint!.auth = 'user'
    state.user = { sub: 'bob' }
    state.gateAllows = false
    const out = await call(ev({ headers: { cookie: 'sb-x-auth-token=1' } }))
    expect(out.error).toMatchObject({ statusCode: 404, statusMessage: 'Not found' })
  })

  it('never executes a step when the gate refuses', async () => {
    state.endpoint!.auth = 'user'
    state.user = { sub: 'bob' }
    state.gateAllows = false
    await call(ev({ headers: { cookie: 'sb-x-auth-token=1' } }))
    expect(state.executed).toBe(0)
  })
})

describe('the tier gate runs before execution', () => {
  it('401s — not 404 — when a tier needs a caller and there is none', async () => {
    // The one place a 401 is right: a client that never authenticated cannot
    // otherwise discover that it should.
    state.endpoint!.auth = 'user'
    const out = await call(ev())
    expect(out.error?.statusCode).toBe(401)
    expect(state.executed).toBe(0)
  })

  it('applies the widget-wide floor over a weaker endpoint tier', async () => {
    state.endpoint!.auth = 'public'
    state.endpoint!.minimumAuth = 'user'
    const out = await call(ev())
    expect(out.error?.statusCode).toBe(401)
  })

  it('an UNKNOWN tier fails shut', async () => {
    state.endpoint!.auth = 'sometime-later'
    const out = await call(ev())
    expect(out.error?.statusCode).toBe(401)
    expect(state.executed).toBe(0)
  })

  it('runs a public endpoint for an anonymous caller', async () => {
    const out = await call(ev())
    expect(out.status).toBe(200)
    expect(state.executed).toBe(1)
    expect(JSON.parse(String(out.body))).toEqual({ ok: true })
  })

  it('passes the caller to the gate, never trusting the endpoint row alone', async () => {
    state.endpoint!.auth = 'user'
    state.user = { sub: 'bob' }
    await call(ev({ headers: { cookie: 'sb-x-auth-token=1' } }))
    const gate = state.rpcCalls.find((c) => c.fn === 'can_call_widget_api')
    expect(gate?.args.p_viewer).toBe('bob')
    expect(gate?.args.p_auth).toBe('user')
  })
})

describe('bearer tokens', () => {
  it('401s a token that does not resolve — it is a credential, not a probe', async () => {
    state.endpoint!.auth = 'user'
    state.token = null
    const out = await call(ev({ headers: { authorization: 'Bearer nxw_aaaaaaaaaaaaaaaaaaaaaa' } }))
    expect(out.error?.statusCode).toBe(401)
  })

  it('401s a malformed nxw_ token WITHOUT falling back to a session lookup', async () => {
    const out = await call(ev({ headers: { authorization: 'Bearer nxw_short' } }))
    expect(out.error?.statusCode).toBe(401)
    expect(state.rpcCalls.find((c) => c.fn === 'resolve_widget_api_token')).toBeUndefined()
  })

  it('never sends the token itself to the database — only its hash', async () => {
    state.endpoint!.auth = 'user'
    state.token = { ownerId: 'bob', username: 'bob' }
    const token = 'nxw_aaaaaaaaaaaaaaaaaaaaaa'
    await call(ev({ headers: { authorization: `Bearer ${token}` } }))
    const call0 = state.rpcCalls.find((c) => c.fn === 'resolve_widget_api_token')
    expect(call0!.args.p_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(call0!.args)).not.toContain(token)
  })

  it('authenticates the token holder', async () => {
    state.endpoint!.auth = 'user'
    state.token = { ownerId: 'bob', username: 'bob' }
    const out = await call(ev({ headers: { authorization: 'Bearer nxw_aaaaaaaaaaaaaaaaaaaaaa' } }))
    expect(out.status).toBe(200)
    expect(state.rpcCalls.find((c) => c.fn === 'can_call_widget_api')?.args.p_viewer).toBe('bob')
  })
})

describe('input validation happens before execution', () => {
  beforeEach(() => {
    state.endpoint!.params = [{ name: 'symbol', type: 'string', required: true, enum: ['EUR_USD'] }]
  })

  it('refuses a value outside the enum, without executing', async () => {
    const out = await call(ev({ query: { symbol: 'HACK' } }))
    expect(out.error?.statusCode).toBe(400)
    expect(state.executed).toBe(0)
  })

  it('refuses an undeclared parameter rather than ignoring it', async () => {
    const out = await call(ev({ query: { symbol: 'EUR_USD', extra: '1' } }))
    expect(out.error?.statusCode).toBe(400)
    expect(state.executed).toBe(0)
  })

  it('refuses a missing required parameter', async () => {
    const out = await call(ev({ query: {} }))
    expect(out.error?.statusCode).toBe(400)
  })

  it('accepts the published value', async () => {
    const out = await call(ev({ query: { symbol: 'EUR_USD' } }))
    expect(out.status).toBe(200)
    expect(state.executed).toBe(1)
  })
})

describe('POST bodies', () => {
  beforeEach(() => {
    state.endpoint!.method = 'POST'
    state.endpoint!.auth = 'public'
    state.endpoint!.params = [{ name: 'note', type: 'string', required: true }]
  })

  it('413s an oversized body from content-length, before any lookup', async () => {
    const out = await call(ev({
      method: 'POST',
      headers: { 'content-length': String(64 * 1024) },
      body: '{}'
    }))
    expect(out.error?.statusCode).toBe(413)
    expect(state.rpcCalls).toHaveLength(0)
  })

  it('413s an oversized body that declared no length', async () => {
    const out = await call(ev({ method: 'POST', body: 'x'.repeat(40_000) }))
    expect(out.error?.statusCode).toBe(413)
  })

  it('400s a body that is not a JSON object', async () => {
    for (const body of ['[1,2]', 'null', 'not json', '"a string"']) {
      const out = await call(ev({ method: 'POST', body }))
      expect(out.error?.statusCode).toBe(400)
    }
  })

  it('accepts a well-formed body', async () => {
    const out = await call(ev({ method: 'POST', body: JSON.stringify({ note: 'hi' }) }))
    expect(out.status).toBe(200)
    expect(state.executed).toBe(1)
  })
})

describe('CORS is granted to exactly one shape', () => {
  it('answers a preflight WITHOUT revealing whether the endpoint exists', async () => {
    state.endpoint = null
    const e = ev({ method: 'OPTIONS' })
    const out = await call(e)
    // The response STATUS is not asserted: the Nuxt transform binds
    // setResponseStatus at import time to something inert in this harness (it
    // does not reach our shim and does not write event.node.res), so 204 is not
    // observable here. Asserting it would be asserting the harness. What matters
    // and IS observable: the preflight is answered, it grants CORS, and it does
    // it WITHOUT a database round trip — so it cannot be used to discover which
    // endpoints exist.
    expect(out.body).toBeNull()
    expect(e.res.headers['access-control-allow-origin']).toBe('*')
    expect(e.res.headers['access-control-allow-methods']).toContain('POST')
    expect(state.rpcCalls).toHaveLength(0)
  })

  it('allows cross-origin reads of an anonymous public GET, never with credentials', async () => {
    const e = ev()
    await call(e)
    expect(e.res.headers['access-control-allow-origin']).toBe('*')
    expect(e.res.headers['access-control-allow-credentials']).toBeUndefined()
    // Cookie and Authorization both change who `caller` is, so a shared cache
    // must not serve one viewer's answer to another.
    expect(String(e.res.headers.vary)).toContain('authorization')
    expect(String(e.res.headers.vary)).toContain('cookie')
  })

  it('grants NO cors header to a user-tier endpoint', async () => {
    state.endpoint!.auth = 'user'
    state.user = { sub: 'bob' }
    const e = ev({ headers: { cookie: 'sb-x-auth-token=1' } })
    await call(e)
    expect(e.res.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('grants NO cors header to a POST, even a public one', async () => {
    state.endpoint!.method = 'POST'
    const e = ev({ method: 'POST', body: '{}' })
    await call(e)
    expect(e.res.headers['access-control-allow-origin']).toBeUndefined()
  })
})

describe('caching', () => {
  it('never marks a response public while a caller is identified', async () => {
    state.endpoint!.ttlSeconds = 300
    state.user = { sub: 'bob' }
    const e = ev({ headers: { cookie: 'sb-x-auth-token=1' } })
    await call(e)
    expect(String(e.res.headers['cache-control'])).toBe('private, no-store')
  })

  it('marks an anonymous public cached GET edge-cacheable', async () => {
    state.endpoint!.ttlSeconds = 300
    const e = ev()
    await call(e)
    expect(String(e.res.headers['cache-control'])).toContain('public, max-age=300')
  })

  it('does NOT cache a caller-dependent endpoint even with a ttl', async () => {
    // The cross-caller leak: keyed on inputs alone, Alice's `mine` rows would be
    // served to Bob. The route refuses the cache path regardless of the ttl.
    state.endpoint!.ttlSeconds = 300
    state.endpoint!.steps = [{ op: 'records.query', as: 'r', collection: 'notes', mine: true }]
    const e = ev()
    await call(e)
    expect(state.rpcCalls.find((c) => c.fn === 'take_widget_api_lease')).toBeUndefined()
    expect(String(e.res.headers['cache-control'])).toBe('private, no-store')
  })
})

describe('the account deny list is re-checked here', () => {
  it('403s a blocked address for an identified caller', async () => {
    // 1.ipblock.ts returns early on any path not starting /api/, so it never
    // sees this route — and this route is a new write surface.
    state.endpoint!.auth = 'user'
    state.user = { sub: 'bob' }
    state.ipBlocks = [{ ip: '203.0.113.9' }]
    const out = await call(ev({ headers: { cookie: 'sb-x-auth-token=1' } }))
    expect(out.error?.statusCode).toBe(403)
    expect(state.executed).toBe(0)
  })

  it('does not apply it to an anonymous public read', async () => {
    state.ipBlocks = [{ ip: '203.0.113.9' }]
    const out = await call(ev())
    expect(out.status).toBe(200)
  })
})

describe('activity log (the widget Stats tab)', () => {
  it('files a served request under the endpoint owner, with latency and the cache state', async () => {
    state.endpoint = { ...state.endpoint!, params: [{ name: 'symbol', in: 'query', type: 'string', required: false, enum: ['BTC'] }] }
    const r = await call(ev({ query: { symbol: 'BTC' } }))
    expect(r.status).toBe(200)
    expect(activity.rows).toHaveLength(1)
    expect(activity.rows[0]).toMatchObject({
      userId: 'alice-id',
      lineageId: 'lin-1',
      category: 'api',
      kind: 'endpoint',
      name: 'quotes/latest',
      status: 'ok',
      httpStatus: 200,
      details: { method: 'GET', cache: 'bypass', tier: 'public', query: { symbol: 'BTC' } }
    })
    expect(typeof activity.rows[0]!.durationMs).toBe('number')
  })

  it('files a refusal once the endpoint is known', async () => {
    state.endpoint = { ...state.endpoint!, auth: 'user' }
    const r = await call(ev())
    expect(r.status).toBe(401)
    expect(activity.rows).toHaveLength(1)
    expect(activity.rows[0]).toMatchObject({ status: 'refused', httpStatus: 401, userId: 'alice-id' })
  })

  it('files nothing for an endpoint that does not exist: there is no owner to file it under', async () => {
    state.endpoint = null
    const r = await call(ev())
    expect(r.status).toBe(404)
    expect(activity.rows).toHaveLength(0)
  })

  it('never puts an IP address or the bearer token in the row', async () => {
    state.token = { ownerId: 'bob-id', username: 'bob' }
    await call(ev({ headers: { authorization: 'Bearer nxw_abcdefghijklmnopqrstuvwx' } }))
    const text = JSON.stringify(activity.rows)
    expect(text).not.toContain('203.0.113.9')
    expect(text).not.toContain('nxw_abcdefghijklmnopqrstuvwx')
    expect(activity.rows[0]).toMatchObject({ caller: { id: 'bob-id', username: 'bob', role: 'token' } })
  })
})
