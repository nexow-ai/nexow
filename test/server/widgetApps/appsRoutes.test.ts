// @vitest-environment node
//
// The author/viewer surface: server/api/widgets/apps/*.
//
// Every route refuses a signed-out caller with 401 before touching the database.
// `call` keeps the frontend contract — environmental states (nothing deployed, a
// tier the caller is not in) resolve `null` with a reason, a route the manifest
// does not declare is a 404 (a program error), and the backend is invoked with the
// `call` object a handler expects. The deployer-only routes (secrets, pause,
// runJob, data, member ops) are scoped by `loadDeploymentFor(lineage, caller)`, so
// another account's deployment is simply not found.
//
// deployService is mocked for deploy/undeploy/redeployBindings (its own suite
// covers it); the engine is a fake so invokeDeployment runs for real.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { decryptSecret } from '~~/server/utils/secretBox'
import { makeFakeDb, rowsIn, type Row } from './fakeAppDb'

const db = makeFakeDb(['widget_app_deployments', 'widget_app_jobs', 'widget_app_runs', 'widget_app_secrets', 'widget_app_members', 'widget_app_signals', 'profiles'])

const auth = vi.hoisted(() => ({ user: 'alice' as string | null, callerRpc: [] as { fn: string; args: Row }[], joinAnswer: { data: { role: 'member', status: 'active' }, error: null } as Row }))
vi.mock('~~/server/utils/requestUser', async () => (await import('../requestUserMock')).withRequireUserId({
  requestUserId: vi.fn(async () => auth.user),
  requestClient: vi.fn(async () => ({
    rpc: async (fn: string, args: Row) => { auth.callerRpc.push({ fn, args }); return auth.joinAnswer }
  }))
}))
vi.mock('#supabase/server', () => ({
  serverSupabaseServiceRole: vi.fn(() => db.client),
  serverSupabaseUser: vi.fn(async () => null)
}))

const svc = vi.hoisted(() => ({
  deploy: vi.fn(async (_i: Row) => ({ ok: true, deployment: { id: 'dep-1', status: 'active' } }) as Row),
  undeploy: vi.fn(async (_i: Row) => ({ ok: true }) as Row),
  redeploy: vi.fn(async (_i: Row) => ({ ok: true }) as Row)
}))
vi.mock('~~/server/utils/widgetApps/deployService', () => ({
  deployWidgetApp: svc.deploy,
  undeployWidgetApp: svc.undeploy,
  redeployBindings: svc.redeploy
}))

const engine = vi.hoisted(() => ({ requests: [] as Request[], answer: { ok: true, result: { n: 1 }, logs: [], usage: { waCalls: 1, wallMs: 3 } } as Row }))
vi.mock('~~/server/utils/widgetApps/engine', () => ({
  chooseEngine: () => 'node',
  widgetAppEngine: () => ({
    deploy: async () => ({ ok: true }),
    remove: async () => {},
    invoke: async ({ request }: { request: Request }) => { engine.requests.push(request); return new Response(JSON.stringify(engine.answer)) }
  })
}))

type Handler = (event: unknown) => Promise<any>
const routes: Record<string, Handler> = {}
let body: unknown = {}
let query: Record<string, unknown> = {}
const PREV = { secrets: process.env.NUXT_SECRETS_KEY, signing: process.env.NUXT_WIDGET_APPS_SIGNING_KEY }

beforeAll(async () => {
  process.env.NUXT_SECRETS_KEY = 'test-secrets-key'
  process.env.NUXT_WIDGET_APPS_SIGNING_KEY = 'test-signing-key'
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = async () => body
  g.getQuery = () => query
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  routes.deploy = (await import('~~/server/api/widgets/apps/deploy.post')).default as Handler
  routes.undeploy = (await import('~~/server/api/widgets/apps/undeploy.post')).default as Handler
  routes.call = (await import('~~/server/api/widgets/apps/call.post')).default as Handler
  routes.resolve = (await import('~~/server/api/widgets/apps/resolve.post')).default as Handler
  routes.publicUrl = (await import('~~/server/api/widgets/apps/public-url.post')).default as Handler
  routes.me = (await import('~~/server/api/widgets/apps/me.post')).default as Handler
  routes.join = (await import('~~/server/api/widgets/apps/join.post')).default as Handler
  routes.members = (await import('~~/server/api/widgets/apps/members.post')).default as Handler
  routes.secrets = (await import('~~/server/api/widgets/apps/secrets.post')).default as Handler
  routes.runJob = (await import('~~/server/api/widgets/apps/runJob.post')).default as Handler
  routes.pause = (await import('~~/server/api/widgets/apps/pause.post')).default as Handler
  routes.data = (await import('~~/server/api/widgets/apps/data.post')).default as Handler
  routes.status = (await import('~~/server/api/widgets/apps/status.get')).default as Handler
  routes.agents = (await import('~~/server/api/widgets/apps/agents.post')).default as Handler
  routes.approve = (await import('~~/server/api/widgets/apps/approve.post')).default as Handler
})
afterAll(() => {
  if (PREV.secrets === undefined) delete process.env.NUXT_SECRETS_KEY
  else process.env.NUXT_SECRETS_KEY = PREV.secrets
  if (PREV.signing === undefined) delete process.env.NUXT_WIDGET_APPS_SIGNING_KEY
  else process.env.NUXT_WIDGET_APPS_SIGNING_KEY = PREV.signing
})

const MANIFEST = {
  version: 1, slug: 'quotes', name: 'Quotes',
  api: { latest: { method: 'GET', auth: 'public' }, mine: { method: 'POST', auth: 'member' }, admin: { method: 'POST', auth: 'owner' } },
  jobs: { poll: { schedule: '5m' } },
  collections: { notes: { read: 'members' } },
  secrets: ['API_KEY']
}
function dep(patch: Row = {}): Row {
  const row = { id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', widget_id: 'w1', version_id: 'v1', slug: 'quotes', manifest: MANIFEST, script_name: 'w-dep-1', status: 'active', enabled: true, pause_reason: null, consecutive_failures: 0, plan_key: 'free', limits: null, lease_until: null, attempts: 0, ...patch }
  rowsIn(db, 'widget_app_deployments').push(row)
  return row
}

const call = async (name: string, b: unknown = {}, q: Record<string, unknown> = {}) => {
  body = b
  query = q
  try {
    return { body: await routes[name]!({ context: {} }) }
  } catch (err) {
    const e = err as { statusCode?: number; statusMessage?: string }
    return { status: e.statusCode ?? 500, message: e.statusMessage ?? '' }
  }
}

beforeEach(async () => {
  db.reset()
  const { __resetDeploymentCache } = await import('~~/server/utils/widgetApps/deployments')
  __resetDeploymentCache()
  auth.user = 'alice'
  auth.callerRpc = []
  auth.joinAnswer = { data: { role: 'member', status: 'active' }, error: null }
  engine.requests = []
  engine.answer = { ok: true, result: { n: 1 }, logs: [], usage: { waCalls: 1, wallMs: 3 } }
  svc.deploy.mockClear()
  svc.undeploy.mockClear()
  svc.redeploy.mockClear()
  db.rpc.widget_app_canonical = (a) => rowsIn(db, 'widget_app_deployments').find((r) => r.lineage_id === a.p_lineage && r.status !== 'removed')?.id ?? null
  db.rpc.widget_app_role = (a) => {
    const d = rowsIn(db, 'widget_app_deployments').find((r) => r.id === a.p_deployment)
    if (!a.p_viewer) return 'anon'
    if (d?.deployer_id === a.p_viewer) return 'owner'
    const m = rowsIn(db, 'widget_app_members').find((r) => r.deployment_id === a.p_deployment && r.user_id === a.p_viewer && r.status === 'active')
    return m ? m.role : 'user'
  }
  db.rpc.widget_app_usage_bump = () => null
  db.rpc.widget_app_rows_put = (a) => ({ id: a.p_id, ...(a.p_data as Row) })
  db.rpc.widget_app_rows_delete = () => true
})

describe('authentication', () => {
  it.each(['deploy', 'undeploy', 'call', 'resolve', 'me', 'join', 'members', 'secrets', 'runJob', 'pause', 'data', 'status', 'agents', 'approve'])('%s answers 401 signed out, before any query', async (name) => {
    auth.user = null
    const r = await call(name, { lineageId: 'lin-1', widgetId: 'w1' }, { lineageId: 'lin-1' })
    expect(r.status).toBe(401)
    expect(db.calls).toHaveLength(0)
  })

  it('rejects a non-object body', async () => {
    const r = await call('call', [1])
    expect(r.status).toBe(400)
  })
})

describe('POST /api/widgets/apps/call', () => {
  it('resolves null with notDeployed when there is no live deployment', async () => {
    expect((await call('call', { lineageId: 'lin-1', name: 'latest' })).body).toEqual({ ok: true, result: null, reason: 'notDeployed' })
    dep({ status: 'paused' })
    expect((await call('call', { lineageId: 'lin-1', name: 'latest' })).body).toEqual({ ok: true, result: null, reason: 'notDeployed' })
    expect(engine.requests).toHaveLength(0)
  })

  it('answers an undeclared route as a program error IN THE CONTRACT SHAPE, never invoking', async () => {
    // Changed from an HTTP 404: the sandbox bridge only reads `{ ok:false, error }` as a
    // backend error; an error page reads as "backend unreachable" and hides the typo.
    dep()
    const r = await call('call', { lineageId: 'lin-1', name: 'nope' })
    expect(r).toMatchObject({ body: { ok: false } })
    expect((r as { body: { error: string } }).body.error).toMatch(/unknown route 'nope'/)
    expect(engine.requests).toHaveLength(0)
  })

  it('resolves null with forbidden when the caller does not meet the tier', async () => {
    dep()
    auth.user = 'bob'
    expect((await call('call', { lineageId: 'lin-1', name: 'mine' })).body).toEqual({ ok: true, result: null, reason: 'forbidden' })
    rowsIn(db, 'widget_app_members').push({ deployment_id: 'dep-1', user_id: 'bob', role: 'member', status: 'active' })
    expect((await call('call', { lineageId: 'lin-1', name: 'mine', input: { q: 1 } })).body).toEqual({ ok: true, result: { n: 1 } })
    // member ≠ owner
    expect((await call('call', { lineageId: 'lin-1', name: 'admin' })).body).toEqual({ ok: true, result: null, reason: 'forbidden' })
  })

  it('invokes /api/<name> with the call object a handler expects', async () => {
    dep()
    rowsIn(db, 'profiles').push({ id: 'alice', username: 'alice_u' })
    const r = await call('call', { lineageId: 'lin-1', name: 'mine', input: { q: 1 } })
    expect(r.body).toEqual({ ok: true, result: { n: 1 } })
    const req = engine.requests[0]!
    expect(req.url).toBe('https://w.internal/api/mine')
    const sent = await req.json()
    expect(sent.call).toEqual({ method: 'POST', route: 'mine', query: {}, body: { q: 1 }, caller: { id: 'alice', username: 'alice_u', role: 'owner' } })
    expect(sent.input).toEqual({ q: 1 })
    expect(rowsIn(db, 'widget_app_runs')).toHaveLength(0)
    expect(db.rpcCalls.some((c) => c.fn === 'widget_app_usage_bump' && c.args.p_trigger === 'api')).toBe(true)
  })

  it('hands object input to a GET route as req.query too, and keeps it as req.body', async () => {
    dep()
    await call('call', { lineageId: 'lin-1', name: 'latest', input: { symbol: 'BTC', depth: 2 } })
    const sent = await engine.requests[0]!.json()
    expect(sent.call).toMatchObject({ method: 'GET', route: 'latest', query: { symbol: 'BTC', depth: 2 }, body: { symbol: 'BTC', depth: 2 } })
  })

  it('a GET with no object input has an empty query, not a scalar or an array', async () => {
    dep()
    for (const input of [undefined, 'BTC', 7, ['a']]) {
      engine.requests = []
      await call('call', { lineageId: 'lin-1', name: 'latest', input })
      expect((await engine.requests[0]!.json()).call.query).toEqual({})
    }
  })

  it('target own vs canonical picks the caller’s own deployment', async () => {
    dep({ id: 'dep-1', deployer_id: 'bob', created_at: '2026-01-01' })
    dep({ id: 'dep-2', deployer_id: 'alice', lineage_id: 'lin-1', status: 'failed' })
    db.rpc.widget_app_canonical = () => 'dep-1'
    expect((await call('call', { lineageId: 'lin-1', name: 'latest', target: 'canonical' })).body).toEqual({ ok: true, result: { n: 1 } })
    expect((await call('call', { lineageId: 'lin-1', name: 'latest', target: 'own' })).body).toEqual({ ok: true, result: null, reason: 'notDeployed' })
  })

  it('reports a backend error as ok:false and records the run (errors only)', async () => {
    dep()
    engine.answer = { ok: false, error: { message: 'boom' }, logs: [{ level: 'error', message: 'x', time: 1 }], usage: { waCalls: 0, wallMs: 1 } }
    const r = await call('call', { lineageId: 'lin-1', name: 'latest' })
    expect(r.body).toEqual({ ok: false, error: 'boom' })
    expect(rowsIn(db, 'widget_app_runs')[0]).toMatchObject({ trigger: 'api', name: 'latest', status: 'error', error: 'boom', caller_id: 'alice', deployer_id: 'alice' })
  })
})

describe('deploy / undeploy / resolve / status', () => {
  it('deploy delegates with the caller and widget, and returns the deployment', async () => {
    const r = await call('deploy', { widgetId: 'w1', versionId: 'v2' })
    expect(r.body).toEqual({ ok: true, deployment: { id: 'dep-1', status: 'active' } })
    expect(svc.deploy).toHaveBeenCalledWith(expect.objectContaining({ userId: 'alice', widgetId: 'w1', versionId: 'v2' }))
    expect((await call('deploy', {})).status).toBe(400)
  })

  it('deploy maps the lock to 409 and author refusals to a 200 result', async () => {
    svc.deploy.mockResolvedValueOnce({ ok: false, reason: 'deployInProgress', status: 409, message: 'busy' })
    expect((await call('deploy', { widgetId: 'w1' })).status).toBe(409)
    svc.deploy.mockResolvedValueOnce({ ok: false, reason: 'invalidManifest', status: 400, message: 'bad', issues: ['slug: x'] })
    expect((await call('deploy', { widgetId: 'w1' })).body).toEqual({ ok: false, reason: 'invalidManifest', message: 'bad', issues: ['slug: x'] })
  })

  it('undeploy delegates to the service', async () => {
    expect((await call('undeploy', { lineageId: 'lin-1' })).body).toEqual({ ok: true })
    expect(svc.undeploy).toHaveBeenCalledWith(expect.objectContaining({ userId: 'alice', lineageId: 'lin-1' }))
  })

  it('resolve answers the canonical deployment and its liveness', async () => {
    expect((await call('resolve', { lineageId: 'lin-1' })).body).toEqual({ deploymentId: null, live: false })
    dep({ status: 'paused' })
    expect((await call('resolve', { lineageId: 'lin-1' })).body).toEqual({ deploymentId: 'dep-1', live: false })
  })

  it('public-url answers the host path of the deployed app, null without a deployment or a username', async () => {
    expect((await call('publicUrl', { lineageId: 'lin-1' })).body).toEqual({ path: null })
    dep()
    expect((await call('publicUrl', { lineageId: 'lin-1' })).body).toEqual({ path: null })
    rowsIn(db, 'profiles').push({ id: 'alice', username: 'alice' })
    expect((await call('publicUrl', { lineageId: 'lin-1' })).body).toEqual({ path: '/alice/apps/quotes' })
  })

  it('public-url with own:true answers the caller’s own deployment, not the canonical one', async () => {
    dep({ id: 'dep-1', deployer_id: 'bob', slug: 'quotes' })
    dep({ id: 'dep-2', deployer_id: 'alice', slug: 'my-quotes' })
    db.rpc.widget_app_canonical = () => 'dep-1'
    rowsIn(db, 'profiles').push({ id: 'alice', username: 'alice' }, { id: 'bob', username: 'bob' })
    expect((await call('publicUrl', { lineageId: 'lin-1' })).body).toEqual({ path: '/bob/apps/quotes' })
    expect((await call('publicUrl', { lineageId: 'lin-1', own: true })).body).toEqual({ path: '/alice/apps/my-quotes' })
  })

  it('status returns the own row with jobs, runs, secret flags (no values) and the canonical summary', async () => {
    dep()
    rowsIn(db, 'widget_app_jobs').push({ deployment_id: 'dep-1', name: 'poll', interval_ms: 300_000 })
    rowsIn(db, 'widget_app_runs').push({ id: 'r1', deployment_id: 'dep-1', started_at: '2026-10-19T00:00:00Z', status: 'ok' })
    rowsIn(db, 'widget_app_secrets').push({ deployment_id: 'dep-1', name: 'API_KEY', ciphertext: 'zzz', iv: 'iv' })
    rowsIn(db, 'widget_app_members').push({ deployment_id: 'dep-1', user_id: 'alice', role: 'owner', status: 'active' }, { deployment_id: 'dep-1', user_id: 'bob', role: 'member', status: 'pending' })
    const r = await call('status', {}, { lineageId: 'lin-1' })
    expect(r.body.own).toMatchObject({ id: 'dep-1', status: 'active', jobs: [expect.objectContaining({ name: 'poll' })], runs: [expect.objectContaining({ id: 'r1' })], secrets: [{ name: 'API_KEY', set: true }], membersCount: 1 })
    expect(JSON.stringify(r.body)).not.toContain('zzz')
    expect(r.body.canonical).toEqual({ id: 'dep-1', deployerId: 'alice', status: 'active', live: true })
    auth.user = 'bob'
    expect((await call('status', {}, { lineageId: 'lin-1' })).body.own).toBeNull()
  })

  // A read that FAILED used to come back as `own: null` — the Backend tab then said
  // "Not deployed" and offered Deploy for a live app. Now it is an error the tab retries.
  it('status answers 503 — not "nothing deployed" — when the deployment read fails', async () => {
    dep()
    const realFrom = db.client.from
    const failing: unknown = new Proxy({}, {
      get: (_t, prop) => prop === 'then'
        ? (resolve: (v: unknown) => void) => resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } })
        : () => failing
    })
    db.client.from = (table: string) => (table === 'widget_app_deployments' ? failing : realFrom.call(db.client, table))
    try {
      const r = await call('status', {}, { lineageId: 'lin-1' })
      expect(r.status).toBe(503)
      expect(r.message).toContain('deployment')
    } finally {
      db.client.from = realFrom
    }
  })
})

describe('secrets / pause / runJob', () => {
  it('stores a declared secret sealed, never the plaintext, and re-binds a live deployment', async () => {
    dep()
    const r = await call('secrets', { lineageId: 'lin-1', name: 'API_KEY', value: 'sk-123' })
    expect(r.body).toEqual({ ok: true, redeployed: true })
    const row = rowsIn(db, 'widget_app_secrets')[0]!
    expect(row.ciphertext).not.toContain('sk-123')
    expect(await decryptSecret(row.ciphertext, row.iv)).toBe('sk-123')
    expect(row.key_fingerprint).toMatch(/^[0-9a-f]{8}$/)
    expect(svc.redeploy).toHaveBeenCalledWith(expect.objectContaining({ deployment: expect.objectContaining({ id: 'dep-1' }) }))
    expect((await call('secrets', { lineageId: 'lin-1', name: 'API_KEY', value: null })).body).toMatchObject({ ok: true })
    expect(rowsIn(db, 'widget_app_secrets')).toHaveLength(0)
  })

  it('refuses an undeclared name, a non-deployer, and a failed deployment is stored without re-binding', async () => {
    dep()
    expect((await call('secrets', { lineageId: 'lin-1', name: 'OTHER', value: 'x' })).status).toBe(400)
    auth.user = 'bob'
    expect((await call('secrets', { lineageId: 'lin-1', name: 'API_KEY', value: 'x' })).status).toBe(404)
    auth.user = 'alice'
    rowsIn(db, 'widget_app_deployments')[0]!.status = 'failed'
    expect((await call('secrets', { lineageId: 'lin-1', name: 'API_KEY', value: 'x' })).body).toEqual({ ok: true, redeployed: false })
    expect(svc.redeploy).not.toHaveBeenCalled()
  })

  it('pause flips the row; resume clears the streak and re-enables auto-paused jobs', async () => {
    dep({ consecutive_failures: 4 })
    rowsIn(db, 'widget_app_jobs').push({ deployment_id: 'dep-1', name: 'poll', enabled: false, pause_reason: 'failing', consecutive_failures: 10 })
    expect((await call('pause', { lineageId: 'lin-1', paused: true })).body).toEqual({ ok: true, status: 'paused' })
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ status: 'paused', pause_reason: 'user' })
    expect((await call('pause', { lineageId: 'lin-1', paused: false })).body).toEqual({ ok: true, status: 'active' })
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ status: 'active', pause_reason: null, consecutive_failures: 0 })
    expect(rowsIn(db, 'widget_app_jobs')[0]).toMatchObject({ enabled: true, pause_reason: null, consecutive_failures: 0 })
    expect((await call('pause', { lineageId: 'lin-1', paused: 'yes' })).status).toBe(400)
  })

  it('runJob claims, runs through the job runner and answers the run', async () => {
    dep()
    rowsIn(db, 'widget_app_jobs').push({ deployment_id: 'dep-1', name: 'poll', interval_ms: 300_000, enabled: false, lease_until: null, attempts: 0, consecutive_failures: 0 })
    const r = await call('runJob', { lineageId: 'lin-1', name: 'poll' })
    expect(r.body).toMatchObject({ ok: true, status: 'ok', error: null })
    expect(engine.requests[0]!.url).toBe('https://w.internal/job/poll')
    expect(rowsIn(db, 'widget_app_runs')[0]).toMatchObject({ trigger: 'job', status: 'ok' })
    expect(rowsIn(db, 'widget_app_jobs')[0]).toMatchObject({ lease_until: null, attempts: 0 })
    expect((await call('runJob', { lineageId: 'lin-1', name: 'nope' })).status).toBe(404)
  })

  it('runJob answers 409 while the sweep holds the lease', async () => {
    dep()
    rowsIn(db, 'widget_app_jobs').push({ deployment_id: 'dep-1', name: 'poll', lease_until: new Date(Date.now() + 60_000).toISOString(), attempts: 1 })
    expect((await call('runJob', { lineageId: 'lin-1', name: 'poll' })).status).toBe(409)
    expect(engine.requests).toHaveLength(0)
  })
})

describe('data', () => {
  it('put goes through the rows RPC with the plan cap; delete through its RPC', async () => {
    dep({ plan_key: 'supporter' })
    const r = await call('data', { lineageId: 'lin-1', op: 'put', collection: 'notes', id: 'n1', data: { text: 'hi', id: 'ignored' } })
    expect(r.body).toEqual({ ok: true, row: { id: 'n1', text: 'hi' } })
    expect(db.rpcCalls.at(-1)).toEqual({ fn: 'widget_app_rows_put', args: { p_deployment: 'dep-1', p_collection: 'notes', p_id: 'n1', p_data: { text: 'hi' }, p_created_by: 'alice', p_row_cap: 10_000 } })
    expect((await call('data', { lineageId: 'lin-1', op: 'delete', collection: 'notes', id: 'n1' })).body).toEqual({ ok: true })
    expect(db.rpcCalls.at(-1)).toEqual({ fn: 'widget_app_rows_delete', args: { p_deployment: 'dep-1', p_collection: 'notes', p_id: 'n1' } })
  })

  it('reports the row cap, refuses undeclared and reserved collections, and non-deployers', async () => {
    dep()
    db.rpc.widget_app_rows_put = () => null
    expect((await call('data', { lineageId: 'lin-1', op: 'put', collection: 'notes', id: 'n1', data: {} })).body).toEqual({ ok: false, error: 'rowCap' })
    expect((await call('data', { lineageId: 'lin-1', op: 'put', collection: 'other', id: 'n1', data: {} })).status).toBe(404)
    expect((await call('data', { lineageId: 'lin-1', op: 'put', collection: '_state', id: 'n1', data: {} })).status).toBe(400)
    expect((await call('data', { lineageId: 'lin-1', op: 'put', collection: 'notes', id: 'n1', data: [1] })).status).toBe(400)
    auth.user = 'bob'
    expect((await call('data', { lineageId: 'lin-1', op: 'put', collection: 'notes', id: 'n1', data: {} })).status).toBe(404)
  })
})

describe('me / join / members', () => {
  it('me joins the membership to the profile, null when not a member', async () => {
    dep()
    auth.user = 'bob'
    expect((await call('me', { lineageId: 'lin-1' })).body).toEqual({ member: null })
    rowsIn(db, 'widget_app_members').push({ deployment_id: 'dep-1', user_id: 'bob', role: 'member', status: 'pending', joined_at: 't0' })
    rowsIn(db, 'profiles').push({ id: 'bob', username: 'bobby', display_name: 'Bob', avatar_url: 'a.png' })
    expect((await call('me', { lineageId: 'lin-1' })).body).toEqual({ member: { id: 'bob', username: 'bobby', name: 'Bob', avatarUrl: 'a.png', role: 'member', status: 'pending', joinedAt: 't0' } })
  })

  it('join runs the RPC AS THE CALLER and maps its answer / exact error strings', async () => {
    dep()
    auth.user = 'bob'
    expect((await call('join', { lineageId: 'lin-1' })).body).toEqual({ ok: true, role: 'member', status: 'active' })
    expect(auth.callerRpc).toEqual([{ fn: 'widget_app_join', args: { p_deployment: 'dep-1' } }])
    auth.joinAnswer = { data: null, error: { message: 'joinClosed' } }
    expect((await call('join', { lineageId: 'lin-1' })).body).toEqual({ ok: false, reason: 'joinClosed' })
    rowsIn(db, 'widget_app_deployments')[0]!.status = 'paused'
    expect((await call('join', { lineageId: 'lin-1' })).body).toEqual({ ok: false, reason: 'notDeployed' })
  })

  it('members lists active members in the public shape', async () => {
    dep()
    rowsIn(db, 'widget_app_members').push(
      { deployment_id: 'dep-1', user_id: 'alice', role: 'owner', status: 'active', joined_at: '1' },
      { deployment_id: 'dep-1', user_id: 'bob', role: 'member', status: 'active', joined_at: '2' },
      { deployment_id: 'dep-1', user_id: 'eve', role: 'member', status: 'banned', joined_at: '3' }
    )
    rowsIn(db, 'profiles').push({ id: 'bob', username: 'bobby', display_name: 'Bob', avatar_url: null })
    const r = await call('members', { lineageId: 'lin-1', limit: 10 })
    expect(r.body.members).toEqual([
      { id: 'alice', username: null, name: null, avatarUrl: null, role: 'owner', joinedAt: '1' },
      { id: 'bob', username: 'bobby', name: 'Bob', avatarUrl: null, role: 'member', joinedAt: '2' }
    ])
  })

  it('setRole / setStatus are deployer-only, never on the deployer, never on the owner row', async () => {
    dep()
    rowsIn(db, 'widget_app_members').push(
      { deployment_id: 'dep-1', user_id: 'alice', role: 'owner', status: 'active' },
      { deployment_id: 'dep-1', user_id: 'bob', role: 'member', status: 'active' }
    )
    expect((await call('members', { lineageId: 'lin-1', op: 'setRole', userId: 'bob', role: 'admin' })).body).toEqual({ ok: true, member: { id: 'bob', role: 'admin', status: 'active' } })
    expect((await call('members', { lineageId: 'lin-1', op: 'setStatus', userId: 'bob', status: 'banned' })).body).toEqual({ ok: true, member: { id: 'bob', role: 'admin', status: 'banned' } })
    expect((await call('members', { lineageId: 'lin-1', op: 'setRole', userId: 'bob', role: 'owner' })).status).toBe(400)
    expect((await call('members', { lineageId: 'lin-1', op: 'setRole', userId: 'alice', role: 'member' })).status).toBe(400)
    expect((await call('members', { lineageId: 'lin-1', op: 'setStatus', userId: 'nobody', status: 'banned' })).status).toBe(404)
    auth.user = 'bob'
    expect((await call('members', { lineageId: 'lin-1', op: 'setRole', userId: 'alice', role: 'member' })).status).toBe(403)
    expect(rowsIn(db, 'widget_app_members')[0]).toMatchObject({ user_id: 'alice', role: 'owner', status: 'active' })
  })
})

describe('approve / agents', () => {
  const HELD = { ...MANIFEST, api: { ...MANIFEST.api, admin: { method: 'POST', auth: 'owner' } }, heldRoutes: { admin: 'public' }, agents: { scout: {} } }

  it('approve is deployer-only: another account changes nothing', async () => {
    dep({ manifest: HELD })
    rowsIn(db, 'widget_app_jobs').push({ deployment_id: 'dep-1', name: 'poll', enabled: false, pause_reason: 'approval' })
    auth.user = 'bob'
    expect((await call('approve', { lineageId: 'lin-1' })).status).toBe(404)
    expect(rowsIn(db, 'widget_app_deployments')[0]!.manifest).toEqual(HELD)
    expect(rowsIn(db, 'widget_app_jobs')[0]).toMatchObject({ enabled: false, pause_reason: 'approval' })

    auth.user = 'alice'
    expect((await call('approve', { lineageId: 'lin-1' })).body).toEqual({ ok: true })
    expect(rowsIn(db, 'widget_app_deployments')[0]!.manifest).toMatchObject({ api: { admin: { auth: 'public' } } })
    expect(rowsIn(db, 'widget_app_deployments')[0]!.manifest).not.toHaveProperty('heldRoutes')
    expect(rowsIn(db, 'widget_app_jobs')[0]).toMatchObject({ enabled: true, pause_reason: null })
  })

  it('agents refuses a non-deployer, a bad or undeclared agent and an unknown op', async () => {
    dep({ manifest: HELD })
    auth.user = 'bob'
    expect((await call('agents', { lineageId: 'lin-1', agent: 'scout', op: 'run' })).status).toBe(404)
    auth.user = 'alice'
    expect((await call('agents', { lineageId: 'lin-1', agent: '../scout', op: 'run' })).status).toBe(400)
    expect((await call('agents', { lineageId: 'lin-1', agent: 'ghost', op: 'run' })).status).toBe(404)
    expect((await call('agents', { lineageId: 'lin-1', agent: 'scout', op: 'drop' })).status).toBe(400)
    expect(engine.requests).toHaveLength(0)
  })
})
