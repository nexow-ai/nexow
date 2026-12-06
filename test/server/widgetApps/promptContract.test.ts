// @vitest-environment node
//
// THE PROMPT'S BACKEND CONTRACT, RUN. Widget backends are written by a model from
// BACKEND_CONTRACT_PROMPT, so where the prompt and the runtime disagree, generated widgets
// break with no error: the handler signature, an empty req.query, a filter that matches
// nothing. This suite writes a backend exactly the way the prompt documents it and runs it
// through everything real that stands between the model's code and the database:
//
//   deployWidgetApp -> node engine (worker_threads) -> real prelude (index.mjs, ctx.mjs)
//   POST /api/widgets/apps/call -> invokeDeployment -> the fixture's handler
//   ctx.db / ctx.state / ctx.connections -> real `_wa/*` routes, token verified -> rows.ts
//
// If you change a documented spelling, change the fixture with it. The first describe pins
// the fixture to the prompt's text, so a prompt edit that drifts from the runtime fails here.
//
// WHAT THIS CANNOT PROVE. Postgres is a fake: the row RPCs answer what fakeAppDb is told,
// so a `find` here proves the arguments that reach `widget_app_rows_find`, not the rows the
// SQL would pick. Whether `{ op: 'gt', value: 10 }` selects the right rows, whether
// `-created_at` orders correctly, and whether RLS admits a viewer are not tested anywhere
// in this file. The nearest it gets is reading 0166's source for the operators and columns
// the normalizer emits, which catches a name drifting and nothing about behaviour. Nor does
// this run on Workers for Platforms: the node engine has no outbound Worker and no CPU limit.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createError, defineEventHandler } from 'h3'
import { encryptSecret } from '~~/server/utils/secretBox'
import { nodeEngine } from '~~/server/utils/widgetApps/nodeEngine'
import { BACKEND_CONTRACT_PROMPT } from '~/codegen/backendPrompt'
import { lintWidgetBackend } from '~/codegen/backendLint'
import { WIDGET_CONTRACT_PROMPT } from '~/codegen/widgetPrompt'
import { DB_UNSUPPORTED_OP, planDbQuery } from '~/widgets/apps/bridgeReplies'
import { validateManifest } from '~/widgets/apps/manifest'
import { WHERE_OPS } from '~/widgets/apps/queryDsl'
import { makeFakeDb, rowsIn, type FakeDb, type Row } from './fakeAppDb'
import { DEPLOYER, DEPLOYMENT_ID, installSigningKey, makeWaEvent } from './waHarness'

const fake = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  engine: null as unknown,
  record: null as unknown,
  sink: [] as Array<{ table: string; providerId: string; rows: unknown[] }>
}))

vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))
vi.mock('h3', async (original) => ({
  ...(await original<typeof import('h3')>()),
  readRawBody: vi.fn(async (event: { __raw?: string }) => event.__raw ?? '')
}))
vi.mock('~~/server/utils/requestUser', async () => (await import('../requestUserMock')).withRequireUserId({ requestUserId: vi.fn(async () => '11111111-1111-4111-8111-111111111111') }))
// The engine selector, not the engine: nodeEngine below is the real one.
vi.mock('~~/server/utils/widgetApps/engine', async (original) => ({
  ...(await original<typeof import('~~/server/utils/widgetApps/engine')>()),
  widgetAppEngine: () => fake.engine
}))
// Seams with a real outside world: a tree read that drags in the Anthropic SDK, the
// account tier, the deployer's stored credential, and the deployer's own database.
vi.mock('~~/server/utils/widgetBuildJobs', () => ({ readWidgetDoc: vi.fn(async () => fake.record) }))
vi.mock('~~/server/utils/accountTier', () => ({ readAccountTier: vi.fn(async () => 'free') }))
vi.mock('~~/server/utils/widgetApps/ownerConnections', () => ({
  openCloudConnection: vi.fn(async () => ({ providerId: 'postgres', environment: null, accountId: null, credentials: { host: 'h' } }))
}))
vi.mock('~~/server/utils/widgetApps/connectionSink', () => ({
  MAX_SINK_ROWS: 500,
  writeSinkRows: vi.fn(async (o: { table: string; providerId: string; rows: unknown[] }) => {
    fake.sink.push(o)
    return o.rows.length
  })
}))

// ── The widget, written from the prompt ─────────────────────────────────────

const MANIFEST = {
  version: 1,
  slug: 'contract',
  name: 'Contract',
  api: {
    quotes: { method: 'GET', auth: 'public' },
    order: { method: 'POST', auth: 'member' },
    'by-equality': { method: 'POST', auth: 'member' },
    'by-op': { method: 'POST', auth: 'member' },
    'by-shorthand': { method: 'POST', auth: 'member' },
    'by-in': { method: 'POST', auth: 'member' },
    'by-object': { method: 'POST', auth: 'member' },
    'bad-operator': { method: 'POST', auth: 'member' },
    tally: { method: 'POST', auth: 'member' },
    remember: { method: 'POST', auth: 'member' },
    'remember-too': { method: 'POST', auth: 'member' },
    'remember-keyed': { method: 'POST', auth: 'member' },
    'sink-positional': { method: 'POST', auth: 'member' },
    'sink-params': { method: 'POST', auth: 'member' },
    keyless: { method: 'POST', auth: 'member' },
    secret: { method: 'POST', auth: 'member' },
    'secret-missing': { method: 'POST', auth: 'member' }
  },
  collections: {
    orders: { read: 'members', schema: { symbol: 'string', qty: 'number' } },
    'user-scores': { read: 'public' }
  },
  permissions: { connections: ['conn-1'] },
  secrets: ['API_KEY']
}

const BACKEND = `
export default {
  api: {
    quotes: async (req, ctx) => ({
      status: 200,
      body: { method: req.method, route: req.route, query: req.query, input: req.body, caller: req.caller, auth: ctx.auth }
    }),
    order: async (req, ctx) => {
      const row = await ctx.db.insert('user-scores', { symbol: req.body.symbol, query: req.query })
      return { id: row.id, symbol: row.symbol, query: row.query }
    },
    'by-equality': async (req, ctx) => ctx.db.find('orders', { where: { symbol: 'BTC' }, sort: '-createdAt', limit: 10 }),
    'by-op': async (req, ctx) => ctx.db.find('orders', { where: { qty: { op: 'gt', value: 10 } }, sort: 'updatedAt' }),
    'by-shorthand': async (req, ctx) => ctx.db.find('orders', { where: { qty: { gt: 10 } }, sort: '-qty' }),
    'by-in': async (req, ctx) => ctx.db.find('orders', { where: { symbol: { in: ['BTC', 'ETH'] } } }),
    'by-object': async (req, ctx) => ctx.db.find('orders', { where: { meta: { venue: 'x' } } }),
    'bad-operator': async (req, ctx) => ctx.db.find('orders', { where: { symbol: { like: 'B%' } } }),
    tally: async (req, ctx) => ctx.db.count('orders', { qty: { gte: 1 } }),
    remember: async (req, ctx) => {
      const first = await ctx.state.get()
      await ctx.state.set({ cursor: 7 })
      return { first, second: await ctx.state.get() }
    },
    'remember-too': async (req, ctx) => ({ own: await ctx.state.get() }),
    'remember-keyed': async (req, ctx) => {
      await ctx.state.set('shared', 42)
      return { shared: await ctx.state.get('shared') }
    },
    'sink-positional': async (req, ctx) => ctx.connections.sinkInsert('conn-1', 'alerts', [{ topic: 'hit', payload: { a: 1 } }]),
    'sink-params': async (req, ctx) => ctx.connections.sinkInsert('conn-1', { table: 'alerts', rows: [{ topic: 'hit', payload: { a: 2 } }], venue: 'postgres' }),
    keyless: async (req, ctx) => ctx.connections.history('binance', { symbol: 'BTCUSDT', interval: '1h', limit: 1 }),
    secret: async (req, ctx) => {
      const value = ctx.secrets.get('API_KEY')
      return { value, isPromise: typeof value?.then === 'function' }
    },
    'secret-missing': async (req, ctx) => {
      try {
        ctx.secrets.get('NOT_DECLARED')
        return { threw: false }
      } catch (err) {
        return { threw: true, message: err.message }
      }
    }
  }
}
`

const FRONTEND = `export async function render(ctx) {
  const quote = await ctx.backend.call('quotes', { symbol: 'BTC' })
  const open = await ctx.db.query('orders', { where: { status: 'open' }, sort: '-createdAt', limit: 50 })
  const scores = await ctx.db.query('user-scores')
  ctx.mount.textContent = JSON.stringify([quote, open, scores])
}
`

const FILES = [
  { path: 'index.js', code: FRONTEND },
  { path: 'app.json', code: JSON.stringify(MANIFEST) },
  { path: 'backend/index.js', code: BACKEND }
]

// ── Plumbing ────────────────────────────────────────────────────────────────

type Route = (event: unknown) => Promise<unknown>
const waRoutes: Record<string, Route> = {}
let callRoute: Route
let server: Server
let root: string
let callBody: unknown = {}

const PREV = { secrets: process.env.NUXT_SECRETS_KEY, signing: process.env.NUXT_WIDGET_APPS_SIGNING_KEY }

function installRows(db: FakeDb) {
  const store = rowsIn(db, 'widget_app_rows')
  db.rpc.widget_app_rows_put = (a) => {
    const hit = store.find((r) => r.collection === a.p_collection && r.id === a.p_id && !r.deleted)
    if (hit) hit.data = a.p_data
    else store.push({ deployment_id: a.p_deployment, collection: a.p_collection, id: a.p_id, data: a.p_data, created_by: a.p_created_by, deleted: false })
    return { id: a.p_id, data: a.p_data, createdBy: a.p_created_by, createdAt: 't', updatedAt: 't' }
  }
  db.rpc.widget_app_rows_find = () => []
  db.rpc.widget_app_rows_count = () => 0
  db.rpc.widget_app_role = () => 'owner'
  db.rpc.widget_app_usage_bump = () => null
  db.rpc.hit_rate_limit = (a) => [{ allowed: true, remaining: (a.p_limit as number) - 1, reset_at: new Date(Date.now() + 60_000).toISOString() }]
}

async function backendCall(name: string, input?: unknown): Promise<{ ok: boolean; result?: any; error?: string; reason?: string }> {
  callBody = { lineageId: 'lin-contract', target: 'own', name, ...(input === undefined ? {} : { input }) }
  const { event } = makeWaEvent(null)
  return callRoute(event) as Promise<{ ok: boolean; result?: any; error?: string }>
}

const rpcArgs = (fn: string) => fake.db.rpcCalls.filter((c) => c.fn === fn).map((c) => c.args)

beforeAll(async () => {
  process.env.NUXT_SECRETS_KEY = 'contract-secrets-key'
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = async () => callBody
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  waRoutes.db = (await import('~~/server/routes/_wa/db.post')).default as unknown as Route
  waRoutes.state = (await import('~~/server/routes/_wa/state.post')).default as unknown as Route
  waRoutes.connection = (await import('~~/server/routes/_wa/connection.post')).default as unknown as Route
  callRoute = (await import('~~/server/api/widgets/apps/call.post')).default as unknown as Route

  // Nitro's `_wa/*`, reached over real HTTP from the worker thread, with the token it minted.
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', async () => {
      const route = waRoutes[(req.url ?? '').replace(/^\/_wa\//, '')]
      if (!route) {
        res.statusCode = 404
        res.end(JSON.stringify({ ok: false, error: { message: `no route ${req.url}` } }))
        return
      }
      const made = makeWaEvent((req.headers['x-wa-token'] as string | undefined) ?? null)
      Object.assign(made.event, { __raw: raw })
      const envelope = await route(made.event)
      res.statusCode = made.res.statusCode
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(envelope))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  root = mkdtempSync(join(tmpdir(), 'nexow-prompt-contract-'))
  fake.engine = nodeEngine({ rootDir: root, nexowOrigin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })

  // Deployed the real way: the row, then the upload, then `describe` and the handler lint.
  installSigningKey()
  fake.db = makeFakeDb(['widget_app_deployments', 'widget_app_jobs', 'widget_app_secrets', 'widget_app_members', 'widget_app_runs', 'widget_app_rows', 'profiles'])
  installRows(fake.db)
  rowsIn(fake.db, 'profiles').push({ id: DEPLOYER, username: 'alice_u' })
  rowsIn(fake.db, 'widget_app_deployments').push({
    id: DEPLOYMENT_ID, lineage_id: 'lin-contract', deployer_id: DEPLOYER, status: 'failed', attempts: 0, manifest: {}, lease_until: null, script_name: `w-${DEPLOYMENT_ID}`, plan_key: 'free', limits: null
  })
  rowsIn(fake.db, 'widget_app_secrets').push({ deployment_id: DEPLOYMENT_ID, name: 'API_KEY', ...(await encryptSecret('shh')) })
  fake.record = {
    widgetId: 'w-contract',
    activeVersionId: 'v1',
    lineage: { id: 'lin-contract', createdAt: 1 },
    versions: [{ id: 'v1', prompt: '', code: FRONTEND, files: FILES, createdAt: 1 }]
  }
  const { deployWidgetApp } = await import('~~/server/utils/widgetApps/deployService')
  const deployed = await deployWidgetApp({ supabase: fake.db.client, userId: DEPLOYER, widgetId: 'w-contract' })
  if (!deployed.ok) throw new Error(`the fixture did not deploy: ${deployed.message}`)
}, 30_000)

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
  rmSync(root, { recursive: true, force: true })
  if (PREV.secrets === undefined) delete process.env.NUXT_SECRETS_KEY
  else process.env.NUXT_SECRETS_KEY = PREV.secrets
  if (PREV.signing === undefined) delete process.env.NUXT_WIDGET_APPS_SIGNING_KEY
  else process.env.NUXT_WIDGET_APPS_SIGNING_KEY = PREV.signing
})

beforeEach(() => {
  fake.db.rpcCalls.length = 0
  rowsIn(fake.db, 'widget_app_rows').length = 0
  fake.sink.length = 0
})

// ── The fixture is what the prompt says ─────────────────────────────────────

describe('the fixture is written the way the prompt documents', () => {
  it.each([
    ['the api handler signature', 'quotes: async (req, ctx) =>'],
    ['req.query on a GET from ctx.backend.call', 'on a GET route an object input is also req.query'],
    ['equality', '{ field: value } for equality'],
    ['the shorthand comparison', '{ field: { gt: 10 } }'],
    ['the op form', "{ field: { op: 'gt', value: 10 } }"],
    ['containment', "{ meta: { venue: 'x' } }"],
    ['sort aliases', "createdAt and updatedAt sort on the row's own timestamps"],
    ['state with no key', 'ctx.state.get() -> value | null / ctx.state.set(value)'],
    ['state with a key', 'ctx.state.get(key) / ctx.state.set(key, value)'],
    ['state on a first run', 'null until the first set'],
    ['sinkInsert, positional', '.sinkInsert(connectionId, table, rows)'],
    ['sinkInsert, params', '.sinkInsert(connectionId, { table, rows, venue })'],
    ['keyless venues are declared', 'including a keyless public venue'],
    ['vault connections name their venue', 'params.venue'],
    ['secrets are synchronous', 'ctx.secrets.get(name) -> string   // SYNCHRONOUS']
  ])('%s', (_label, text) => {
    expect(BACKEND_CONTRACT_PROMPT).toContain(text)
  })

  it('the frontend half of the prompt names the same handler signature', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('api.<name>(req, ctx)')
    expect(WIDGET_CONTRACT_PROMPT).not.toContain('(ctx, input)')
    expect(BACKEND_CONTRACT_PROMPT).not.toContain('(ctx, input)')
  })

  it('the manifest validates and the build lint has nothing to say about the tree', () => {
    expect(validateManifest(MANIFEST).ok).toBe(true)
    expect(lintWidgetBackend(FILES)).toEqual([])
  })
})

// ── Executed for real ───────────────────────────────────────────────────────

describe('a backend written from the prompt, on the real prelude', () => {
  it('calls an api handler as (req, ctx), and a GET gets object input as req.query AND req.body', async () => {
    const r = await backendCall('quotes', { symbol: 'BTC', depth: 2 })
    expect(r.ok, r.error).toBe(true)
    expect(r.result).toEqual({
      method: 'GET',
      route: 'quotes',
      query: { symbol: 'BTC', depth: 2 },
      input: { symbol: 'BTC', depth: 2 },
      caller: { id: DEPLOYER, username: 'alice_u', role: 'owner' },
      auth: { id: DEPLOYER, username: 'alice_u', role: 'owner' }
    })
  })

  it('a POST reads req.body, with an empty req.query, and ctx.db reaches a hyphenated collection', async () => {
    const r = await backendCall('order', { symbol: 'ETH' })
    expect(r.ok, r.error).toBe(true)
    expect(r.result).toMatchObject({ symbol: 'ETH', query: {} })
    const put = rpcArgs('widget_app_rows_put')[0]!
    expect(put).toMatchObject({ p_deployment: DEPLOYMENT_ID, p_collection: 'user-scores', p_created_by: DEPLOYER })
    expect(put.p_id).toBe(r.result.id)
  })

  // The asserted value is the argument the SQL function receives. See the header for what
  // that does not prove.
  it.each([
    ['by-equality', { symbol: 'BTC' }, '-created_at', 10],
    ['by-op', { qty: { op: 'gt', value: 10 } }, 'updated_at', 50],
    ['by-shorthand', { qty: { op: 'gt', value: 10 } }, '-qty', 50],
    ['by-in', { symbol: { op: 'in', value: ['BTC', 'ETH'] } }, null, 50],
    ['by-object', { meta: { venue: 'x' } }, null, 50]
  ])('%s reaches widget_app_rows_find in the normalized form', async (route, where, sort, limit) => {
    const r = await backendCall(route)
    expect(r.ok, r.error).toBe(true)
    expect(rpcArgs('widget_app_rows_find')).toEqual([
      { p_deployment: DEPLOYMENT_ID, p_collection: 'orders', p_where: where, p_sort: sort, p_limit: limit, p_offset: 0 }
    ])
  })

  it('count is normalized too', async () => {
    const r = await backendCall('tally')
    expect(r).toEqual({ ok: true, result: 0 })
    expect(rpcArgs('widget_app_rows_count')[0]!.p_where).toEqual({ qty: { op: 'gte', value: 1 } })
  })

  it('an operator the SQL cannot run rejects the handler by name, instead of an empty page', async () => {
    const r = await backendCall('bad-operator')
    expect(r.ok).toBe(false)
    expect(r.error).toContain("unknown operator 'like'")
    expect(r.error).toContain('supported: eq, ne, gt, gte, lt, lte, in, contains')
    expect(rpcArgs('widget_app_rows_find')).toEqual([])
  })

  it('ctx.state.get() is null on a first run, then what was set, under the handler\'s own key', async () => {
    const r = await backendCall('remember')
    expect(r.ok, r.error).toBe(true)
    expect(r.result).toEqual({ first: null, second: { cursor: 7 } })
    expect(rpcArgs('widget_app_rows_put')[0]).toMatchObject({ p_collection: '_state', p_id: 'remember', p_data: { value: { cursor: 7 } } })
    // Another handler has its own blob.
    expect((await backendCall('remember-too')).result).toEqual({ own: null })
  })

  it('ctx.state.get(key) / .set(key, value) share a value by name', async () => {
    const r = await backendCall('remember-keyed')
    expect(r.result).toEqual({ shared: 42 })
    expect(rpcArgs('widget_app_rows_put')[0]).toMatchObject({ p_collection: '_state', p_id: 'shared' })
  })

  it('sinkInsert writes in both documented forms', async () => {
    expect((await backendCall('sink-positional')).result).toEqual({ inserted: 1 })
    expect((await backendCall('sink-params')).result).toEqual({ inserted: 1 })
    expect(fake.sink.map((s) => [s.table, s.providerId, (s.rows[0] as Row).payload])).toEqual([
      ['alerts', 'postgres', '{"a":1}'],
      ['alerts', 'postgres', '{"a":2}']
    ])
  })

  it('a keyless venue not listed in permissions.connections is refused, as the prompt now says', async () => {
    const r = await backendCall('keyless')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('permissions.connections')
  })

  it('ctx.secrets.get is synchronous: a value with no await, and a throw a try/catch sees', async () => {
    expect((await backendCall('secret')).result).toEqual({ value: 'shh', isPromise: false })
    const r = await backendCall('secret-missing')
    expect(r.result).toMatchObject({ threw: true })
    expect(r.result.message).toContain('NOT_DECLARED')
  })
}, 30_000)

describe('the same spellings on the frontend', () => {
  it('runs equality in every spelling, and refuses the rest with the documented line', () => {
    const eq = (where: unknown) => {
      const r = planDbQuery('user-scores', { where })
      return r.ok ? r.plan.eq : r.error
    }
    expect(eq({ status: 'open' })).toEqual([['status', 'open']])
    expect(eq({ status: { eq: 'open' } })).toEqual([['status', 'open']])
    expect(eq({ status: { op: 'eq', value: 'open' } })).toEqual([['status', 'open']])
    expect(eq({ qty: { gt: 10 } })).toBe(DB_UNSUPPORTED_OP)
    expect(eq({ qty: { op: 'gt', value: 10 } })).toBe(DB_UNSUPPORTED_OP)
    expect(WIDGET_CONTRACT_PROMPT).toContain(DB_UNSUPPORTED_OP)
  })

  it('sorts on the row timestamps', () => {
    const r = planDbQuery('orders', { sort: '-createdAt' })
    expect(r).toMatchObject({ ok: true, plan: { sort: { column: 'created_at', ascending: false } } })
  })
})

describe('the names the normalizer emits exist in the SQL (source text only, see the header)', () => {
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/0166_widget_apps.sql'), 'utf8')
  const fn = (name: string) => {
    const start = sql.indexOf(`create or replace function private.${name}(`)
    expect(start, name).toBeGreaterThan(-1)
    return sql.slice(start, sql.indexOf('$$;', start))
  }

  it('widget_app_rows_where has a branch for every WHERE_OPS entry', () => {
    const body = fn('widget_app_rows_where')
    for (const op of WHERE_OPS) expect(body, op).toContain(`when '${op}' then`)
  })

  it('widget_app_rows_order takes the columns sort maps to', () => {
    expect(fn('widget_app_rows_order')).toContain("v_name in ('created_at', 'updated_at', 'id')")
  })
})
