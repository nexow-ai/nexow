// @vitest-environment node
//
// The job runner: server/utils/widgetApps/jobRunner.ts — the claim and the settle
// behind both the sweep and "Run now".
//
//   * the claim is real mutual exclusion with PLAIN filters (an `or=` on an UPDATE
//     is 42703 in PostgREST v14 and would silently claim nothing forever);
//   * every job run is recorded — ok or not — and the job's slot advances with
//     jitter on success and backoff on failure;
//   * the tenth consecutive failure pauses the job AND its deployment and leaves a
//     notify signal for the inbox; a manual run of an already-disabled job never
//     re-pauses or re-announces;
//   * usage is bumped best-effort through the RPC.
//
// invokeDeployment runs for real against a fake engine, so the token and the
// internal Request shape are exercised too.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import type { WidgetAppEngine } from '~~/server/utils/widgetApps/engine'
import type { DeploymentRow, JobRow } from '~~/server/utils/widgetApps/deployments'
import { makeFakeDb, rowsIn, type Row } from './fakeAppDb'

const db = makeFakeDb(['widget_app_jobs', 'widget_app_deployments', 'widget_app_runs', 'widget_app_signals', 'user_docs'])
// A pause also reaches the owner as a push; no real push service in a unit test.
const push = vi.hoisted(() => ({ calls: [] as unknown[][] }))
vi.mock('~~/server/utils/pushSender', () => ({ pushToUser: vi.fn(async (...args: unknown[]) => { push.calls.push(args); return { sent: 1 } }) }))
const PREV = process.env.NUXT_WIDGET_APPS_SIGNING_KEY

type Runner = typeof import('~~/server/utils/widgetApps/jobRunner')
let runner: Runner

beforeAll(async () => {
  process.env.NUXT_WIDGET_APPS_SIGNING_KEY = 'test-signing-key'
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  runner = await import('~~/server/utils/widgetApps/jobRunner')
})
afterAll(() => {
  if (PREV === undefined) delete process.env.NUXT_WIDGET_APPS_SIGNING_KEY
  else process.env.NUXT_WIDGET_APPS_SIGNING_KEY = PREV
})

const NOW = Date.parse('2026-10-19T10:00:00.000Z')
const iso = (delta: number) => new Date(NOW + delta).toISOString()

function deployment(over: Partial<DeploymentRow> = {}): DeploymentRow {
  return {
    id: 'dep-1', lineage_id: 'lin-1', deployer_id: 'alice', widget_id: 'w1', slug: 'quotes',
    manifest: { version: 1, slug: 'quotes', name: 'Quotes', jobs: { poll: { schedule: '5m', timeoutMs: 5000 } } },
    version_id: 'v1', tree_hash: null, script_name: 'w-dep-1', status: 'active', status_error: null,
    plan_key: 'free', limits: null, enabled: true, pause_reason: null, consecutive_failures: 0,
    lease_until: null, attempts: 0, last_run_at: null, last_ok_at: null, last_status: null, last_error: null,
    created_at: iso(-86_400_000), updated_at: iso(-86_400_000), deployed_at: iso(-86_400_000),
    ...over
  }
}

function job(over: Partial<JobRow> = {}): JobRow {
  return {
    deployment_id: 'dep-1', name: 'poll', schedule: '5m', interval_ms: 300_000, enabled: true,
    next_run_at: iso(-1000), lease_until: null, attempts: 0, consecutive_failures: 0, pause_reason: null,
    last_run_at: null, last_ok_at: null, last_status: null, last_error: null,
    ...over
  }
}

function engineAnswering(body: unknown): WidgetAppEngine & { requests: Request[] } {
  const requests: Request[] = []
  return {
    requests,
    deploy: vi.fn(async () => ({ ok: true as const })),
    remove: vi.fn(async () => {}),
    invoke: vi.fn(async ({ request }) => {
      requests.push(request)
      return new Response(JSON.stringify(body))
    })
  }
}

const OK = { ok: true, result: 3, logs: [{ level: 'log', message: 'polled', time: 1 }], usage: { waCalls: 2, wallMs: 40 } }
const FAIL = { ok: false, error: { message: 'venue 502' }, logs: [], usage: { waCalls: 1, wallMs: 10 } }

beforeEach(() => {
  db.reset()
  db.rpc.widget_app_usage_bump = () => null
})

describe('claimAppJob', () => {
  it('claims with plain filters, bumps attempts and takes a lease', async () => {
    rowsIn(db, 'widget_app_jobs').push(job())
    const attempts = await runner.claimAppJob(db.client, job(), { nowIso: iso(0), requireDue: true })
    expect(attempts).toBe(1)
    const update = db.calls.find((c) => c.table === 'widget_app_jobs' && c.op === 'update')!
    expect(update.filters.map((f) => f.kind)).not.toContain('or')
    expect(update.filters).toEqual(expect.arrayContaining([
      { kind: 'eq', col: 'deployment_id', value: 'dep-1' },
      { kind: 'eq', col: 'name', value: 'poll' },
      { kind: 'eq', col: 'enabled', value: true },
      { kind: 'is', col: 'lease_until', value: null }
    ]))
    expect(rowsIn(db, 'widget_app_jobs')[0]!.lease_until).toBeTruthy()
  })

  it('re-asserts the expired-lease branch as a plain lt filter', async () => {
    rowsIn(db, 'widget_app_jobs').push(job({ lease_until: iso(-5000), attempts: 2 }))
    const attempts = await runner.claimAppJob(db.client, job({ lease_until: iso(-5000), attempts: 2 }), { nowIso: iso(0) })
    expect(attempts).toBe(3)
    const update = db.calls.find((c) => c.table === 'widget_app_jobs' && c.op === 'update')!
    expect(update.filters).toContainEqual({ kind: 'lt', col: 'lease_until', value: iso(0) })
  })

  it('loses the race when another runner claimed between the read and the write', async () => {
    rowsIn(db, 'widget_app_jobs').push(job())
    db.beforeUpdate.widget_app_jobs = (rows) => { rows[0]!.lease_until = iso(60_000) }
    expect(await runner.claimAppJob(db.client, job(), { nowIso: iso(0), requireDue: true })).toBeNull()
  })

  it('does not claim a job that was disabled or rescheduled since the read (requireDue)', async () => {
    rowsIn(db, 'widget_app_jobs').push(job({ enabled: false }))
    expect(await runner.claimAppJob(db.client, job(), { nowIso: iso(0), requireDue: true })).toBeNull()
    // "Run now" ignores both: a paused job is exactly what the author wants to test.
    expect(await runner.claimAppJob(db.client, job(), { nowIso: iso(0) })).toBe(1)
  })
})

describe('runJobNow', () => {
  it('invokes /job/<name> as the owner, records the run and advances the slot with jitter', async () => {
    rowsIn(db, 'widget_app_jobs').push(job({ attempts: 1, lease_until: iso(90_000) }))
    rowsIn(db, 'widget_app_deployments').push(deployment())
    const engine = engineAnswering(OK)
    const r = await runner.runJobNow({ supabase: db.client, deployment: deployment(), job: job({ attempts: 1 }), now: NOW, engine, rand: () => 0.5 })
    expect(r).toMatchObject({ status: 'ok', error: null, consecutiveFailures: 0, autoPaused: false })
    expect(r.logs).toEqual(OK.logs)
    expect(engine.requests[0]!.url).toBe('https://w.internal/job/poll')
    const sent = await engine.requests[0]!.json()
    expect(sent.call.caller).toBeNull()

    const run = rowsIn(db, 'widget_app_runs')[0]!
    expect(run).toMatchObject({ deployment_id: 'dep-1', deployer_id: 'alice', trigger: 'job', name: 'poll', status: 'ok', wa_calls: 2, error: null, caller_id: null })

    const j = rowsIn(db, 'widget_app_jobs')[0]!
    // 5m + jitter(rand 0.5 → floor(0.5 × min(30 s, 20 s)) = 10 s)
    expect(j.next_run_at).toBe(iso(300_000 + 10_000))
    expect(j).toMatchObject({ attempts: 0, lease_until: null, consecutive_failures: 0, last_status: 'ok', last_run_at: iso(0) })
    expect(j.last_ok_at).toBeTruthy()
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ last_status: 'ok', consecutive_failures: 0 })
    expect(db.rpcCalls).toContainEqual({ fn: 'widget_app_usage_bump', args: expect.objectContaining({ p_deployment: 'dep-1', p_trigger: 'job', p_invocations: 1, p_errors: 0, p_wa_calls: 2 }) })
  })

  it('backs a failing job off and records the error run', async () => {
    rowsIn(db, 'widget_app_jobs').push(job({ consecutive_failures: 2 }))
    rowsIn(db, 'widget_app_deployments').push(deployment())
    const r = await runner.runJobNow({ supabase: db.client, deployment: deployment(), job: job({ consecutive_failures: 2 }), now: NOW, engine: engineAnswering(FAIL) })
    expect(r).toMatchObject({ status: 'error', error: 'venue 502', consecutiveFailures: 3, autoPaused: false })
    const j = rowsIn(db, 'widget_app_jobs')[0]!
    // backoffMs(5m, 3 failures) = 5m × 2² = 20m
    expect(j.next_run_at).toBe(iso(20 * 60_000))
    expect(j).toMatchObject({ consecutive_failures: 3, last_status: 'error', last_error: 'venue 502', enabled: true })
    expect(rowsIn(db, 'widget_app_runs')[0]).toMatchObject({ status: 'error', error: 'venue 502' })
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ status: 'active', consecutive_failures: 3, last_error: 'venue 502' })
  })

  it('pauses the job AND the deployment on the tenth failure, and leaves a notify signal', async () => {
    rowsIn(db, 'widget_app_jobs').push(job({ consecutive_failures: 9 }))
    rowsIn(db, 'widget_app_deployments').push(deployment())
    const r = await runner.runJobNow({ supabase: db.client, deployment: deployment(), job: job({ consecutive_failures: 9 }), now: NOW, engine: engineAnswering(FAIL) })
    expect(r.autoPaused).toBe(true)
    expect(r.logs.at(-1)!.message).toMatch(/paused after 10/)
    expect(rowsIn(db, 'widget_app_jobs')[0]).toMatchObject({ enabled: false, pause_reason: 'failing', consecutive_failures: 10 })
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ status: 'paused', pause_reason: 'failing' })
    expect(rowsIn(db, 'widget_app_signals')).toEqual([
      expect.objectContaining({
        deployment_id: 'dep-1', user_id: 'alice', topic: 'app.paused', delivery: 'notify',
        payload: expect.objectContaining({ reason: 'failing', job: 'poll', failures: 10, error: 'venue 502' })
      })
    ])
  })

  it('never re-pauses or re-announces for a manual run of an already-disabled job', async () => {
    rowsIn(db, 'widget_app_jobs').push(job({ consecutive_failures: 12, enabled: false, pause_reason: 'failing' }))
    rowsIn(db, 'widget_app_deployments').push(deployment({ status: 'paused', pause_reason: 'failing' }))
    const r = await runner.runJobNow({ supabase: db.client, deployment: deployment({ status: 'paused' }), job: job({ consecutive_failures: 12, enabled: false }), now: NOW, engine: engineAnswering(FAIL) })
    expect(r.autoPaused).toBe(false)
    expect(rowsIn(db, 'widget_app_signals')).toHaveLength(0)
  })

  it('a timeout is its own run status', async () => {
    rowsIn(db, 'widget_app_jobs').push(job())
    rowsIn(db, 'widget_app_deployments').push(deployment())
    const r = await runner.runJobNow({ supabase: db.client, deployment: deployment(), job: job(), now: NOW, engine: engineAnswering({ ok: false, error: { message: 'timeout' }, logs: [], usage: { waCalls: 0, wallMs: 5000 } }) })
    expect(r.status).toBe('timeout')
    expect(rowsIn(db, 'widget_app_runs')[0]!.status).toBe('timeout')
  })

  it('a failed usage bump never fails the run', async () => {
    rowsIn(db, 'widget_app_jobs').push(job())
    rowsIn(db, 'widget_app_deployments').push(deployment())
    db.rpc.widget_app_usage_bump = () => { throw new Error('rpc down') }
    const r = await runner.runJobNow({ supabase: db.client, deployment: deployment(), job: job(), now: NOW, engine: engineAnswering(OK) })
    expect(r.status).toBe('ok')
  })
})

describe('announceAppPause', () => {
  it('writes a notify signal to the deployer and swallows insert errors', async () => {
    await runner.announceAppPause(db.client, deployment(), { reason: 'plan' })
    expect(rowsIn(db, 'widget_app_signals')[0]).toMatchObject({ topic: 'app.paused', delivery: 'notify', payload: expect.objectContaining({ reason: 'plan', app: 'Quotes', slug: 'quotes' }) })
    const broken = { ...db.client, from: () => { throw new Error('boom') } }
    await expect(runner.announceAppPause(broken as never, deployment(), {})).resolves.toBeUndefined()
  })

  // The signal row alone reached nobody: the owner hears it in Notices (and a push),
  // even with the app closed — "my agents stopped" is not something to find out later.
  it('puts the pause in the owner\'s Notices and pushes it, naming the agent that kept failing', async () => {
    push.calls = []
    await runner.announceAppPause(db.client, deployment(), { reason: 'failing', job: 'agent:trader', failures: 10, error: 'venue down' })
    const notice = rowsIn(db, 'user_docs').find((d) => d.collection === 'notice')!
    expect(notice).toMatchObject({ user_id: 'alice', origin: 'server:widget-app' })
    expect(notice.data).toMatchObject({ kind: 'alert', level: 'warn', source: 'widget-app', title: 'Quotes paused' })
    expect(notice.data.description).toMatch(/^Agent trader failed 10 times in a row: venue down/)
    expect(push.calls[0]![2]).toMatchObject({ title: 'Quotes paused', topic: 'alerts', url: '/?widget=w1' })
  })
})

// Keep the fixture helper's type honest: a Row from the fake db is what the
// runner reads back, and it must carry the columns the settle wrote.
const _rowType: Row = {}
void _rowType
