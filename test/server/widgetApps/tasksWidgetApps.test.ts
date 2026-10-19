// @vitest-environment node
//
// The widget apps sweep: server/tasks/widgets/apps.ts.
//
//   * only DUE jobs of ACTIVE, enabled deployments are claimed — oldest slot
//     first — and the claim is real mutual exclusion (claimAppJob is not mocked);
//   * one job blowing up does not abort the sweep; the attempts cap skips a
//     chronically dying slot forward;
//   * deployments stuck in `deploying` past their lease are re-driven through
//     deployWidgetApp up to MAX_ATTEMPTS, then marked failed;
//   * `removed` rows older than a day have their script deleted, then the row;
//   * retention prunes runs, signals and row tombstones on their windows;
//   * plan floors pause the newest extras of an account over its quota.
//
// runJobNow is stubbed at the seam jobRunner.test.ts owns; deployWidgetApp and the
// engine are stubbed because the sweep's job is to CALL them, not to deploy.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn, type Row } from './fakeAppDb'

const db = makeFakeDb(['widget_app_jobs', 'widget_app_deployments', 'widget_app_runs', 'widget_app_signals', 'widget_app_rows'])

vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => db.client }))

const tiers = vi.hoisted(() => ({ byUser: {} as Record<string, string> }))
vi.mock('~~/server/utils/accountTier', () => ({ readAccountTier: vi.fn(async (_db: unknown, userId: string) => tiers.byUser[userId] ?? 'free') }))

const deploys = vi.hoisted(() => ({ calls: [] as Row[] }))
vi.mock('~~/server/utils/widgetApps/deployService', () => ({
  deployWidgetApp: vi.fn(async (i: Row) => { deploys.calls.push(i); return { ok: true } })
}))

const engine = vi.hoisted(() => ({ removed: [] as string[], fail: false }))
vi.mock('~~/server/utils/widgetApps/engine', () => ({
  widgetAppEngine: () => ({
    deploy: async () => ({ ok: true }),
    invoke: async () => new Response('{}'),
    remove: async (d: { id: string }) => { if (engine.fail) throw new Error('cf down'); engine.removed.push(d.id) }
  })
}))

const runs = vi.hoisted(() => ({ calls: [] as Row[], impl: null as ((i: Row) => Promise<Row>) | null }))
vi.mock('~~/server/utils/widgetApps/jobRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetApps/jobRunner')>()),
  runJobNow: vi.fn(async (i: Row) => {
    runs.calls.push(i)
    if (runs.impl) return runs.impl(i)
    await i.supabase.from('widget_app_jobs').update({ attempts: 0, lease_until: null, next_run_at: new Date(Date.now() + 900_000).toISOString() })
      .eq('deployment_id', i.job.deployment_id).eq('name', i.job.name)
    return { status: 'ok', durationMs: 1, logs: [], error: null, consecutiveFailures: 0, autoPaused: false }
  })
}))

interface Summary { due: number; ok: number; failed: number; raced: number; stuck: number; deferred?: number; paused?: number; redriven?: number; reaped?: number; planPaused?: number; error?: string }
let sweep: () => Promise<Summary>
let resetPlanCheck: () => void

beforeAll(async () => {
  ;(globalThis as Record<string, unknown>).defineTask = (def: unknown) => def
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const mod = await import('~~/server/tasks/widgets/apps')
  const task = mod.default as unknown as { run: () => Promise<{ result: Summary }> }
  sweep = async () => (await task.run()).result
  resetPlanCheck = mod.__resetPlanCheck
})

const MIN = 60_000
const DAY = 24 * 60 * MIN
const iso = (delta: number) => new Date(Date.now() + delta).toISOString()
let seq = 0

function dep(patch: Row = {}): Row {
  const id = patch.id ?? `dep-${++seq}`
  const row = { id, lineage_id: `lin-${id}`, deployer_id: 'alice', status: 'active', enabled: true, attempts: 0, lease_until: null, widget_id: 'w1', version_id: 'v1', manifest: { name: id }, plan_key: 'free', limits: { minScheduleMs: 15 * MIN }, created_at: iso(-DAY), updated_at: iso(-DAY), slug: id, ...patch }
  rowsIn(db, 'widget_app_deployments').push(row)
  return row
}
function job(patch: Row = {}): Row {
  const row = { deployment_id: 'dep-1', name: 'poll', schedule: '15m', interval_ms: 15 * MIN, enabled: true, next_run_at: iso(-1000), lease_until: null, attempts: 0, consecutive_failures: 0, ...patch }
  rowsIn(db, 'widget_app_jobs').push(row)
  return row
}

beforeEach(async () => {
  db.reset()
  seq = 0
  tiers.byUser = {}
  vi.mocked((await import('~~/server/utils/accountTier')).readAccountTier).mockClear()
  deploys.calls = []
  engine.removed = []
  engine.fail = false
  runs.calls = []
  runs.impl = null
})

describe('due jobs', () => {
  it('claims and runs due jobs of active deployments, oldest slot first, and skips the rest', async () => {
    dep({ id: 'dep-1' })
    dep({ id: 'dep-2', status: 'paused' })
    job({ name: 'b', next_run_at: iso(-1000) })
    job({ name: 'a', next_run_at: iso(-5000) })
    job({ name: 'future', next_run_at: iso(60_000) })
    job({ name: 'off', enabled: false })
    job({ name: 'leased', lease_until: iso(30_000) })
    job({ deployment_id: 'dep-2', name: 'paused-dep' })
    const s = await sweep()
    expect(runs.calls.map((c) => c.job.name)).toEqual(['a', 'b'])
    expect(s).toMatchObject({ ok: 2, failed: 0, raced: 0 })
    expect(runs.calls[0]!.deployment.id).toBe('dep-1')
    expect(runs.calls[0]!.job.attempts).toBe(1)
  })

  it('re-claims a job whose lease expired, with a plain lt filter', async () => {
    dep({ id: 'dep-1' })
    job({ lease_until: iso(-1000), attempts: 1 })
    const s = await sweep()
    expect(s.ok).toBe(1)
    const claim = db.calls.find((c) => c.table === 'widget_app_jobs' && c.op === 'update')!
    expect(claim.filters.map((f) => f.kind)).not.toContain('or')
    expect(claim.filters).toContainEqual(expect.objectContaining({ kind: 'lt', col: 'lease_until' }))
  })

  it('loses a claim race without running the job', async () => {
    dep({ id: 'dep-1' })
    job()
    db.beforeUpdate.widget_app_jobs = (rows) => { rows[0]!.lease_until = iso(60_000) }
    const s = await sweep()
    expect(s.raced).toBe(1)
    expect(runs.calls).toHaveLength(0)
  })

  it('skips a chronically dying slot forward instead of re-claiming it every minute', async () => {
    dep({ id: 'dep-1' })
    job({ attempts: 3, lease_until: iso(-1000) })
    const s = await sweep()
    expect(s.stuck).toBe(1)
    expect(runs.calls).toHaveLength(0)
    const j = rowsIn(db, 'widget_app_jobs')[0]!
    expect(j).toMatchObject({ attempts: 0, lease_until: null, last_status: 'error' })
    expect(Date.parse(j.next_run_at)).toBeGreaterThan(Date.now() + 14 * MIN)
  })

  it('one job throwing does not abort the sweep', async () => {
    dep({ id: 'dep-1' })
    job({ name: 'a', next_run_at: iso(-5000) })
    job({ name: 'b' })
    runs.impl = async (i) => { if (i.job.name === 'a') throw new Error('db down'); return { status: 'ok', durationMs: 1, logs: [], error: null, consecutiveFailures: 0, autoPaused: false } }
    const s = await sweep()
    expect(s).toMatchObject({ failed: 1, ok: 1 })
    expect(runs.calls.map((c) => c.job.name)).toEqual(['a', 'b'])
  })

  it('counts auto-pauses', async () => {
    dep({ id: 'dep-1' })
    job()
    runs.impl = async () => ({ status: 'error', durationMs: 1, logs: [], error: 'x', consecutiveFailures: 10, autoPaused: true })
    const s = await sweep()
    expect(s).toMatchObject({ failed: 1, paused: 1 })
  })
})

describe('stuck deploys', () => {
  it('re-drives a deployment left in deploying past its lease', async () => {
    dep({ id: 'dep-1', status: 'deploying', lease_until: iso(-1000), attempts: 1, deployer_id: 'alice', widget_id: 'w9', version_id: 'v3' })
    dep({ id: 'dep-2', status: 'deploying', lease_until: iso(60_000), attempts: 1 })
    const s = await sweep()
    expect(s.redriven).toBe(1)
    expect(deploys.calls).toEqual([expect.objectContaining({ userId: 'alice', widgetId: 'w9', versionId: 'v3' })])
  })

  it('marks a deployment failed past MAX_ATTEMPTS', async () => {
    dep({ id: 'dep-1', status: 'deploying', lease_until: iso(-1000), attempts: 4 })
    await sweep()
    expect(deploys.calls).toHaveLength(0)
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ status: 'failed', status_error: expect.stringMatching(/interrupted/), lease_until: null })
  })
})

describe('reaper + retention', () => {
  it('deletes the script and the row of a removed deployment older than a day, keeps a fresh one', async () => {
    dep({ id: 'old', status: 'removed', updated_at: iso(-2 * DAY) })
    dep({ id: 'fresh', status: 'removed', updated_at: iso(-60_000) })
    const s = await sweep()
    expect(s.reaped).toBe(1)
    expect(engine.removed).toEqual(['old'])
    expect(rowsIn(db, 'widget_app_deployments').map((r) => r.id)).toEqual(['fresh'])
  })

  it('keeps the row when the script DELETE fails, so the next sweep retries', async () => {
    dep({ id: 'old', status: 'removed', updated_at: iso(-2 * DAY) })
    engine.fail = true
    const s = await sweep()
    expect(s.reaped).toBeUndefined()
    expect(rowsIn(db, 'widget_app_deployments')).toHaveLength(1)
  })

  it('prunes runs past 30 d, signals past 7 d and row tombstones past 7 d', async () => {
    rowsIn(db, 'widget_app_runs').push({ id: 'r-old', started_at: iso(-31 * DAY) }, { id: 'r-new', started_at: iso(-29 * DAY) })
    rowsIn(db, 'widget_app_signals').push({ id: 's-old', created_at: iso(-8 * DAY) }, { id: 's-new', created_at: iso(-6 * DAY) })
    rowsIn(db, 'widget_app_rows').push(
      { id: 'dead-old', deleted: true, updated_at: iso(-8 * DAY) },
      { id: 'dead-new', deleted: true, updated_at: iso(-6 * DAY) },
      { id: 'live-old', deleted: false, updated_at: iso(-8 * DAY) }
    )
    await sweep()
    expect(rowsIn(db, 'widget_app_runs').map((r) => r.id)).toEqual(['r-new'])
    expect(rowsIn(db, 'widget_app_signals').map((r) => r.id)).toEqual(['s-new'])
    expect(rowsIn(db, 'widget_app_rows').map((r) => r.id).sort()).toEqual(['dead-new', 'live-old'])
  })
})

describe('plan floors', () => {
  it('pauses the newest extras of an account whose plan no longer covers its deployments, once per check window', async () => {
    resetPlanCheck()
    tiers.byUser.bob = 'free'
    for (let i = 0; i < 12; i++) dep({ id: `b-${i}`, deployer_id: 'bob', plan_key: 'supporter', created_at: iso(-DAY + i * MIN) })
    const s = await sweep()
    expect(s.planPaused).toBe(2)
    const paused = rowsIn(db, 'widget_app_deployments').filter((r) => r.status === 'paused')
    expect(paused.map((r) => r.id).sort()).toEqual(['b-10', 'b-11'])
    expect(paused[0]).toMatchObject({ pause_reason: 'plan' })
    expect(rowsIn(db, 'widget_app_signals').filter((r) => r.topic === 'app.paused')).toHaveLength(2)
    // The second sweep inside the window does not re-check.
    db.calls = []
    await sweep()
    expect(db.calls.some((c) => c.table === 'widget_app_deployments' && c.filters.some((f) => f.kind === 'in' && f.col === 'status'))).toBe(false)
  })

  it('clamps job cadences and re-snapshots the limits after a downgrade', async () => {
    resetPlanCheck()
    tiers.byUser.bob = 'free'
    dep({ id: 'b-1', deployer_id: 'bob', plan_key: 'sponsor', limits: { minScheduleMs: MIN } })
    job({ deployment_id: 'b-1', name: 'fast', interval_ms: MIN, next_run_at: iso(60_000) })
    await sweep()
    expect(rowsIn(db, 'widget_app_jobs')[0]!.interval_ms).toBe(15 * MIN)
    expect(rowsIn(db, 'widget_app_deployments')[0]).toMatchObject({ plan_key: 'free', limits: expect.objectContaining({ minScheduleMs: 15 * MIN }) })
  })

  it('leaves an account within its plan alone without reading its tier', async () => {
    resetPlanCheck()
    dep({ id: 'a-1' })
    await sweep()
    const { readAccountTier } = await import('~~/server/utils/accountTier')
    expect(readAccountTier).not.toHaveBeenCalled()
  })
})
