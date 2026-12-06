// @vitest-environment node
//
// POST /api/widgets/apps/migrate — the service-role step of the bots/agents →
// widget apps migration (server/utils/widgetApps/legacyMigration.ts).
//
// What these tests protect:
//
//   * ownership: a source row that is not the caller's reads as `notFound`, with
//     no deploy and no write — the id is a guessable handle;
//   * idempotence: an already-marked source is a no-op; a second pass over a
//     half-done one (deploy succeeded, mark failed) does not double the run history
//     or clobber a credential already in the vault;
//   * the credential move copies the CIPHERTEXT (no plaintext round trip), stamps
//     the key fingerprint only when this server can read the row, and writes the
//     `connection` doc in the exact shape the Connections panel's cloud driver
//     reads — `venueId`, not `providerId`, plus `hasCredentials`;
//   * runs are capped at 50, newest first, in the widget_app_runs line shape;
//     health and a user pause come over; the source is marked last;
//   * a deploy failure leaves the source UNMARKED (the client retries next boot and
//     the legacy sweep keeps the bot alive) while the widget stays;
//   * one item's database error is that item's failure, not the call's.
//
// deployWidgetApp is mocked at the seam (test/server/widgetApps/deployService.test.ts
// owns it); the fake stands in for every table the step touches.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { encryptSecret, keyFingerprint } from '~~/server/utils/secretBox'
import { makeFakeDb, rowsIn, type Row } from './fakeAppDb'

const db = makeFakeDb([
  'bots', 'bot_runs', 'bot_connections', 'agent_deployments', 'agent_runs',
  'user_secrets', 'user_docs', 'widget_app_deployments', 'widget_app_runs'
])

const auth = vi.hoisted(() => ({ user: 'alice' as string | null }))
vi.mock('~~/server/utils/requestUser', async () => (await import('../requestUserMock')).withRequireUserId({
  requestUserId: vi.fn(async () => auth.user),
  requestClient: vi.fn(async () => null)
}))
vi.mock('#supabase/server', () => ({
  serverSupabaseServiceRole: vi.fn(() => db.client),
  serverSupabaseUser: vi.fn(async () => null)
}))

const svc = vi.hoisted(() => ({
  /** What the next deploys answer; `ok` inserts a live row for the widget. */
  answer: null as null | Row,
  deploy: vi.fn(async (_i: Row) => ({ ok: true }) as Row)
}))
vi.mock('~~/server/utils/widgetApps/deployService', () => ({
  deployWidgetApp: svc.deploy
}))

type Handler = (event: unknown) => Promise<any>
let migrate: Handler
let body: unknown = {}
const PREV = process.env.NUXT_SECRETS_KEY

beforeAll(async () => {
  process.env.NUXT_SECRETS_KEY = 'test-secrets-key'
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = async () => body
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  migrate = (await import('~~/server/api/widgets/apps/migrate.post')).default as Handler
})
afterAll(() => {
  if (PREV === undefined) delete process.env.NUXT_SECRETS_KEY
  else process.env.NUXT_SECRETS_KEY = PREV
})

const call = async (b: unknown) => {
  body = b
  try {
    return { body: await migrate({ context: {} }) }
  } catch (err) {
    const e = err as { statusCode?: number; statusMessage?: string }
    return { status: e.statusCode ?? 500, message: e.statusMessage ?? '' }
  }
}

const iso = (deltaMs: number) => new Date(Date.now() + deltaMs).toISOString()
const MINUTE = 60_000

function bot(patch: Row = {}): Row {
  const row: Row = {
    id: 'bot-1', user_id: 'alice', title: 'BTC watch', kind: 'threshold',
    spec: { processor: 'threshold', source: { kind: 'candles', provider: 'binance', symbol: 'BTCUSDT' } },
    db_sink: null, delivery: ['bus'], schedule: '15m', state: {},
    enabled: true, pause_reason: null, migrated_to: null,
    last_run_at: iso(-MINUTE), last_ok_at: iso(-2 * MINUTE), last_status: 'error', last_error: 'venue 503',
    consecutive_failures: 3, next_run_at: iso(MINUTE), lease_until: null, attempts: 0, paused_at: null,
    ...patch
  }
  rowsIn(db, 'bots').push(row)
  return row
}

function agentDeployment(patch: Row = {}): Row {
  const row: Row = {
    id: 'agent-1', user_id: 'alice',
    snapshot: { agentId: 'agent-1', name: 'Scout', cadence: '1h', model: 'claude-sonnet-5', tools: { grants: { web: false } } },
    enabled: true, pause_reason: null, migrated_to: null, next_run_at: iso(MINUTE), lease_until: null, attempts: 0,
    manual_requested: false, last_run_at: iso(-MINUTE), last_status: 'ok', last_error: null,
    ...patch
  }
  rowsIn(db, 'agent_deployments').push(row)
  return row
}

async function connection(id: string, patch: Row = {}): Promise<Row> {
  const sealed = await encryptSecret(JSON.stringify({ apiKey: 'k-' + id }))
  const row: Row = {
    id, user_id: 'alice', provider_id: 'oanda', label: 'OANDA demo', environment: 'practice', account_id: '001-001-1',
    meta: {}, secret_ciphertext: sealed.ciphertext, secret_iv: sealed.iv, created_at: '2026-07-31T00:00:00.000Z',
    ...patch
  }
  rowsIn(db, 'bot_connections').push(row)
  return row
}

const item = (patch: Row = {}) => ({ kind: 'bot', id: 'bot-1', widgetId: 'bot-1', lineageId: 'lin-1', ...patch })
const deployments = () => rowsIn(db, 'widget_app_deployments')
const secrets = () => rowsIn(db, 'user_secrets')
const docs = (collection: string) => rowsIn(db, 'user_docs').filter((d) => d.collection === collection)

beforeEach(async () => {
  db.reset()
  const { __resetDeploymentCache } = await import('~~/server/utils/widgetApps/deployments')
  __resetDeploymentCache()
  auth.user = 'alice'
  svc.answer = null
  svc.deploy.mockReset()
  svc.deploy.mockImplementation(async (i: Row) => {
    if (svc.answer) return svc.answer
    const row: Row = {
      id: `dep-${i.widgetId}`, lineage_id: `lin-${i.widgetId}`, deployer_id: i.userId, widget_id: i.widgetId,
      slug: 'app', manifest: { version: 1, slug: 'app', name: 'App' }, script_name: `w-dep-${i.widgetId}`,
      status: 'active', enabled: true, pause_reason: null, consecutive_failures: 0, plan_key: 'free', limits: null,
      last_run_at: null, last_ok_at: null, last_status: null, last_error: null
    }
    deployments().push(row)
    return { ok: true, deployment: row }
  })
  db.rpc.widget_app_rows_put = (a) => ({ id: a.p_id, ...(a.p_data as Row) })
})

describe('request shape', () => {
  it('answers 401 signed out, before any query', async () => {
    auth.user = null
    const r = await call({ items: [item()] })
    expect(r.status).toBe(401)
    expect(db.calls).toHaveLength(0)
  })

  it('refuses a malformed items list', async () => {
    expect((await call({ items: 'nope' })).status).toBe(400)
    expect((await call({ items: [{ kind: 'screen', id: 'x', widgetId: 'x', lineageId: 'l' }] })).status).toBe(400)
    expect((await call({ items: [{ kind: 'bot', id: '', widgetId: 'x', lineageId: 'l' }] })).status).toBe(400)
    expect((await call({ items: Array.from({ length: 51 }, (_, i) => item({ id: `bot-${i}` })) })).status).toBe(400)
    expect(svc.deploy).not.toHaveBeenCalled()
  })

  it('answers an empty list with an empty ledger', async () => {
    expect((await call({ items: [] })).body).toEqual({ results: [] })
  })
})

describe('ownership and idempotence', () => {
  it('reads another account’s bot as not found — no deploy, no write', async () => {
    const theirs = bot({ user_id: 'bob' })
    const r = await call({ items: [item()] })
    expect(r.body.results).toEqual([{ id: 'bot-1', kind: 'bot', ok: false, deployed: false, reason: 'notFound' }])
    expect(svc.deploy).not.toHaveBeenCalled()
    expect(theirs.migrated_to).toBeNull()
    expect(db.calls.filter((c) => c.op !== 'select')).toHaveLength(0)
  })

  it('reads another account’s agent deployment as not found', async () => {
    agentDeployment({ user_id: 'bob' })
    const r = await call({ items: [item({ kind: 'agent', id: 'agent-1', widgetId: 'agent-1' })] })
    expect(r.body.results[0]).toMatchObject({ kind: 'agent', ok: false, reason: 'notFound' })
    expect(svc.deploy).not.toHaveBeenCalled()
  })

  it('skips a source that is already marked, without touching it', async () => {
    const done = bot({ migrated_to: 'bot-1', enabled: false, pause_reason: 'migrated' })
    const r = await call({ items: [item()] })
    expect(r.body.results).toEqual([{ id: 'bot-1', kind: 'bot', ok: true, deployed: false, skipped: 'alreadyMigrated' }])
    expect(svc.deploy).not.toHaveBeenCalled()
    expect(done).toMatchObject({ enabled: false, pause_reason: 'migrated' })
  })

  it('collapses a source listed twice in one call', async () => {
    bot()
    const r = await call({ items: [item(), item()] })
    expect(r.body.results).toHaveLength(1)
    expect(svc.deploy).toHaveBeenCalledTimes(1)
  })
})

describe('a bot', () => {
  it('deploys the widget under the caller and marks the source last', async () => {
    const row = bot()
    const r = await call({ items: [item()] })

    expect(r.body.results).toEqual([{ id: 'bot-1', kind: 'bot', ok: true, deployed: true, deploymentId: 'dep-bot-1' }])
    expect(svc.deploy).toHaveBeenCalledWith(expect.objectContaining({ userId: 'alice', widgetId: 'bot-1' }))
    expect(row).toMatchObject({ migrated_to: 'bot-1', enabled: false, pause_reason: 'migrated', lease_until: null })
    expect(row.paused_at).toBeTruthy()
  })

  it('carries health onto the deployment, and a user pause with it', async () => {
    const row = bot({ enabled: false, pause_reason: 'user' })
    await call({ items: [item()] })
    const dep = deployments()[0]!
    expect(dep).toMatchObject({
      consecutive_failures: 3,
      last_run_at: row.last_run_at,
      last_ok_at: row.last_ok_at,
      last_status: 'error',
      last_error: 'venue 503',
      status: 'paused',
      pause_reason: 'user'
    })
  })

  it('leaves a running bot’s deployment active', async () => {
    bot()
    await call({ items: [item()] })
    expect(deployments()[0]).toMatchObject({ status: 'active', consecutive_failures: 3 })
  })

  it('carries an auto-pause as the same reason, never as a fresh start', async () => {
    bot({ enabled: false, pause_reason: 'failing' })
    await call({ items: [item()] })
    expect(deployments()[0]).toMatchObject({ status: 'paused', pause_reason: 'failing' })
  })

  it('copies the last 50 runs, newest first, in the Logs tab line shape', async () => {
    bot()
    for (let i = 0; i < 60; i++) {
      rowsIn(db, 'bot_runs').push({
        id: `run-${i}`, bot_id: 'bot-1', user_id: 'alice',
        started_at: iso(-(60 - i) * MINUTE), finished_at: iso(-(60 - i) * MINUTE + 500),
        status: i === 59 ? 'error' : i === 58 ? 'skipped' : 'ok', duration_ms: 500,
        logs: [{ level: 'log', message: `tick ${i}`, time: 1 }, { message: 'untyped' }, 'junk'],
        error: i === 59 ? 'boom' : null
      })
    }
    rowsIn(db, 'bot_runs').push({ id: 'run-other', bot_id: 'bot-2', user_id: 'alice', started_at: iso(0), status: 'ok', logs: [] })

    await call({ items: [item()] })

    const runs = rowsIn(db, 'widget_app_runs')
    expect(runs).toHaveLength(50)
    expect(runs[0]).toMatchObject({
      deployment_id: 'dep-bot-1', deployer_id: 'alice', trigger: 'job', name: 'tick',
      status: 'error', error: 'boom', duration_ms: 500, wa_calls: 0, caller_id: null,
      summary: null, events: null, usage: null, model: null
    })
    // Malformed log entries are shaped, not dropped silently into a 500.
    expect(runs[0]!.logs).toEqual([
      { level: 'log', message: 'tick 59', time: 1 },
      { level: 'log', message: 'untyped', time: expect.any(Number) }
    ])
    // 'skipped' (nothing to do) is not a failure in the new vocabulary.
    expect(runs[1]).toMatchObject({ status: 'ok' })
    // The oldest ten fell off the cap; another bot's runs never came along.
    expect(runs.map((r) => r.error)).not.toContain('other')
    expect(Date.parse(runs[49]!.started_at)).toBeGreaterThan(Date.parse(runs[0]!.started_at) - 51 * MINUTE)
  })

  it('does not double the history on a second pass', async () => {
    const row = bot()
    rowsIn(db, 'bot_runs').push({ id: 'run-1', bot_id: 'bot-1', user_id: 'alice', started_at: iso(-MINUTE), status: 'ok', logs: [] })
    await call({ items: [item()] })
    expect(rowsIn(db, 'widget_app_runs')).toHaveLength(1)
    // Simulate the mark having failed: the client sends the item again.
    row.migrated_to = null
    await call({ items: [item()] })
    expect(rowsIn(db, 'widget_app_runs')).toHaveLength(1)
  })
})

describe('cloud connections → the vault', () => {
  it('moves the account source and the db sink into user_secrets + a connection doc', async () => {
    const acct = await connection('conn-a')
    const sink = await connection('conn-db', { provider_id: 'clickhouse', environment: null, account_id: null, label: '' })
    bot({
      spec: { processor: 'drawdown', source: { kind: 'account', provider: 'oanda', connectionId: 'conn-a' } },
      db_sink: { connectionId: 'conn-db', table: 'signals' },
      delivery: ['db']
    })

    const r = await call({ items: [item()] })
    expect(r.body.results[0]).toMatchObject({ ok: true, deployed: true })
    expect(r.body.results[0].warnings).toBeUndefined()

    const fp = await keyFingerprint()
    expect(secrets()).toHaveLength(2)
    const sa = secrets().find((s) => s.name === 'connection:conn-a')!
    // The SAME ciphertext and iv — no plaintext ever existed on this path.
    expect(sa).toMatchObject({ user_id: 'alice', ciphertext: acct.secret_ciphertext, iv: acct.secret_iv, key_version: 1, key_fingerprint: fp })
    expect(secrets().find((s) => s.name === 'connection:conn-db')).toMatchObject({ ciphertext: sink.secret_ciphertext, iv: sink.secret_iv })

    const connDocs = docs('connection')
    expect(connDocs).toHaveLength(2)
    const a = connDocs.find((d) => d.doc_id === 'conn-a')!
    expect(a).toMatchObject({ user_id: 'alice', deleted: false, origin: 'server:migration' })
    expect(a.data).toEqual({
      id: 'conn-a',
      venueId: 'oanda',
      label: 'OANDA demo',
      environment: 'demo',
      scope: 'both',
      accounts: [{ id: '001-001-1' }],
      defaultAccountId: '001-001-1',
      status: 'active',
      connectedAt: Date.parse('2026-07-31T00:00:00.000Z'),
      cloud: true,
      hasCredentials: true
    })
    const d = connDocs.find((x) => x.doc_id === 'conn-db')!.data
    expect(d).toMatchObject({ venueId: 'clickhouse', environment: null, scope: 'data', accounts: [], label: 'Clickhouse' })
    expect(d.defaultAccountId).toBeUndefined()
  })

  it('leaves a credential the vault already holds alone', async () => {
    await connection('conn-a')
    secrets().push({ user_id: 'alice', name: 'connection:conn-a', ciphertext: 'theirs', iv: 'iv', key_fingerprint: 'x' })
    bot({ spec: { processor: 'drawdown', source: { kind: 'account', provider: 'oanda', connectionId: 'conn-a' } } })
    await call({ items: [item()] })
    expect(secrets()).toHaveLength(1)
    expect(secrets()[0]!.ciphertext).toBe('theirs')
    expect(docs('connection')).toHaveLength(1)
  })

  it('respects a connection doc the user deleted after an earlier pass', async () => {
    await connection('conn-a')
    rowsIn(db, 'user_docs').push({ user_id: 'alice', collection: 'connection', doc_id: 'conn-a', data: null, deleted: true })
    bot({ spec: { processor: 'drawdown', source: { kind: 'account', provider: 'oanda', connectionId: 'conn-a' } } })
    await call({ items: [item()] })
    expect(secrets()).toHaveLength(0)
    expect(docs('connection')[0]!.deleted).toBe(true)
  })

  it('stamps no fingerprint for a row this server cannot read, and still copies it', async () => {
    await connection('conn-a', { secret_ciphertext: 'c2VhbGVkLWVsc2V3aGVyZQ==', secret_iv: 'AAAAAAAAAAAAAAAA' })
    bot({ spec: { processor: 'drawdown', source: { kind: 'account', provider: 'oanda', connectionId: 'conn-a' } } })
    await call({ items: [item()] })
    expect(secrets()[0]).toMatchObject({ ciphertext: 'c2VhbGVkLWVsc2V3aGVyZQ==', key_fingerprint: null })
  })

  it('warns about a referenced connection that no longer exists, and migrates anyway', async () => {
    const row = bot({ spec: { processor: 'drawdown', source: { kind: 'account', provider: 'oanda', connectionId: 'conn-gone' } } })
    const r = await call({ items: [item()] })
    expect(r.body.results[0]).toMatchObject({ ok: true, deployed: true, warnings: [expect.stringContaining('conn-gone')] })
    expect(row.migrated_to).toBe('bot-1')
    expect(secrets()).toHaveLength(0)
  })

  it('never reads a connection that belongs to someone else', async () => {
    await connection('conn-a', { user_id: 'bob' })
    bot({ spec: { processor: 'drawdown', source: { kind: 'account', provider: 'oanda', connectionId: 'conn-a' } } })
    const r = await call({ items: [item()] })
    expect(r.body.results[0].warnings).toEqual([expect.stringContaining('not found')])
    expect(secrets()).toHaveLength(0)
  })
})

describe('deploy failure', () => {
  it('leaves the source unmarked and ticking, keeps the widget, reports why', async () => {
    svc.answer = { ok: false, reason: 'invalidManifest', status: 400, message: 'app.json: jobs.tick.schedule is required' }
    const row = bot()
    const r = await call({ items: [item()] })
    expect(r.body.results).toEqual([{ id: 'bot-1', kind: 'bot', ok: false, deployed: false, reason: 'invalidManifest: app.json: jobs.tick.schedule is required' }])
    expect(row).toMatchObject({ migrated_to: null, enabled: true, pause_reason: null })
    expect(rowsIn(db, 'widget_app_runs')).toHaveLength(0)
  })

  it('names the failed row when the deploy left one behind', async () => {
    svc.answer = { ok: false, reason: 'deployFailed', status: 422, message: 'upload failed', deployment: { id: 'dep-x', status: 'failed' } }
    bot()
    const r = await call({ items: [item()] })
    expect(r.body.results[0]).toMatchObject({ ok: false, reason: 'deployFailed: upload failed', deploymentId: 'dep-x' })
  })

  it('keeps the credentials it moved — the same secret under a second name is not a leak', async () => {
    svc.answer = { ok: false, reason: 'quota', status: 403, message: 'Your plan allows 10 deployed apps' }
    await connection('conn-a')
    bot({ spec: { processor: 'drawdown', source: { kind: 'account', provider: 'oanda', connectionId: 'conn-a' } } })
    await call({ items: [item()] })
    expect(secrets()).toHaveLength(1)
  })
})

describe('an agent', () => {
  const agentItem = (patch: Row = {}) => item({ kind: 'agent', id: 'agent-1', widgetId: 'agent-1', lineageId: 'lin-a', ...patch })

  it('deploys, copies runs with the AI columns, seeds memory, marks the deployment row', async () => {
    const row = agentDeployment({ snapshot: { agentId: 'agent-1', cadence: '1h', tools: { dbConnectionId: 'conn-db', grants: {} } } })
    await connection('conn-db', { provider_id: 'postgres', environment: null, account_id: null })
    rowsIn(db, 'agent_runs').push({
      id: 'ar-1', agent_id: 'agent-1', user_id: 'alice', kind: 'scheduled', status: 'ok',
      started_at: iso(-MINUTE), finished_at: iso(-MINUTE + 9000), duration_ms: 9000, model: 'claude-sonnet-5',
      summary: 'BTC above 60k', events: [{ type: 'tool', name: 'market' }], usage: { input: 10, output: 5 }, error: null
    })
    rowsIn(db, 'user_docs').push({ user_id: 'alice', collection: 'agent-memory', doc_id: 'agent-1', data: { id: 'agent-1', text: 'remember: BTC', updatedAt: 1234 }, deleted: false })

    const r = await call({ items: [agentItem()] })

    expect(r.body.results).toEqual([{ id: 'agent-1', kind: 'agent', ok: true, deployed: true, deploymentId: 'dep-agent-1' }])
    expect(rowsIn(db, 'widget_app_runs')[0]).toMatchObject({
      name: 'run', trigger: 'job', status: 'ok', duration_ms: 9000, logs: [],
      summary: 'BTC above 60k', events: [{ type: 'tool', name: 'market' }], usage: { input: 10, output: 5 }, model: 'claude-sonnet-5'
    })
    expect(db.rpcCalls).toContainEqual({
      fn: 'widget_app_rows_put',
      args: expect.objectContaining({ p_deployment: 'dep-agent-1', p_collection: 'memory', p_id: 'main', p_data: { text: 'remember: BTC', updatedAt: 1234 }, p_created_by: 'alice' })
    })
    expect(secrets().map((s) => s.name)).toEqual(['connection:conn-db'])
    expect(deployments()[0]).toMatchObject({ status: 'active', last_status: 'ok', last_ok_at: row.last_run_at, consecutive_failures: 0 })
    expect(row).toMatchObject({ migrated_to: 'agent-1', enabled: false, pause_reason: 'migrated', manual_requested: false, lease_until: null })
  })

  it('carries a credits pause', async () => {
    agentDeployment({ enabled: false, pause_reason: 'credits', last_status: 'error', last_error: 'out of credits' })
    await call({ items: [agentItem()] })
    expect(deployments()[0]).toMatchObject({ status: 'paused', pause_reason: 'credits', last_ok_at: null, last_error: 'out of credits' })
  })

  it('seeds no memory row when the agent never wrote one', async () => {
    agentDeployment()
    await call({ items: [agentItem()] })
    expect(db.rpcCalls.filter((c) => c.fn === 'widget_app_rows_put')).toHaveLength(0)
  })

  it('converts a never-deployed agent WITHOUT deploying it — it never ran, so it must not start spending credits', async () => {
    rowsIn(db, 'user_docs').push({ user_id: 'alice', collection: 'agent', doc_id: 'agent-1', data: { id: 'agent-1' }, deleted: false })
    const r = await call({ items: [agentItem()] })
    expect(r.body.results[0]).toEqual({ id: 'agent-1', kind: 'agent', ok: true, deployed: false })
    expect(svc.deploy).not.toHaveBeenCalled()
    expect(rowsIn(db, 'agent_deployments')).toHaveLength(0)
  })

  it('reads an agent that exists nowhere for this account as not found', async () => {
    rowsIn(db, 'user_docs').push({ user_id: 'bob', collection: 'agent', doc_id: 'agent-1', data: {}, deleted: false })
    const r = await call({ items: [agentItem()] })
    expect(r.body.results[0]).toMatchObject({ ok: false, reason: 'notFound' })
    expect(svc.deploy).not.toHaveBeenCalled()
  })
})

describe('failure isolation', () => {
  it('one item’s database error is that item’s failure; the rest still migrate', async () => {
    bot({ id: 'bot-1' })
    bot({ id: 'bot-2' })
    svc.deploy.mockImplementationOnce(async () => { throw new Error('deployments read failed: timeout') })
    const r = await call({ items: [item({ id: 'bot-1', widgetId: 'bot-1' }), item({ id: 'bot-2', widgetId: 'bot-2' })] })
    expect(r.body.results).toEqual([
      { id: 'bot-1', kind: 'bot', ok: false, deployed: false, reason: 'error: deployments read failed: timeout' },
      { id: 'bot-2', kind: 'bot', ok: true, deployed: true, deploymentId: 'dep-bot-2' }
    ])
    expect(rowsIn(db, 'bots').find((b) => b.id === 'bot-1')!.migrated_to).toBeNull()
    expect(rowsIn(db, 'bots').find((b) => b.id === 'bot-2')!.migrated_to).toBe('bot-2')
  })
})
