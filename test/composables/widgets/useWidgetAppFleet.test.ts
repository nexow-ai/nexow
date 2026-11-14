// Monitor → Backends' model: the account's whole fleet of widget backends, read straight
// through PostgREST (RLS is the gate), plus the live-refresh survival kit copied from
// useWidgetApp. What it owes the tab:
//
//   * four reads — non-removed deployments (the deployer's own), their jobs, the last 50
//     runs newest first, and TODAY's usage rows (the UTC day the DB stamps);
//   * the attention count: a flagged deployment counts once (its auto-paused job is not
//     counted again), other deployments contribute their jobs through botHealth judged
//     THROUGH the deployment — a user-paused backend is never "stalled";
//   * notify-then-fetch: a postgres_changes notify refetches, coalesced;
//   * the generation guard: a stale CLOSED from a replaced channel never schedules a
//     resubscribe over (or reloads instead of) its successor.
//
// The Supabase client is a double; no component is mounted, so start()/stop() are
// called by hand.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { computed } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const fetchMock = vi.fn(async (_url: string, _opts?: Record<string, unknown>): Promise<unknown> => ({ ok: true }))
vi.stubGlobal('$fetch', fetchMock)

type Op = [string, unknown[]]
interface Query { table: string; ops: Op[] }
interface FakeChannel {
  topic: string
  handlers: { spec: { table: string; filter: string }; fn: () => void }[]
  cb: ((state: string) => void) | null
  state?: string
  on: (event: string, spec: { table: string; filter: string }, fn: () => void) => FakeChannel
  subscribe: (cb: (state: string) => void) => FakeChannel
}

const db = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  errors: {} as Record<string, { message: string } | null>,
  queries: [] as { table: string; ops: [string, unknown[]][] }[],
  channels: [] as unknown[],
  wakeHooks: new Set<() => void>()
}))

function builder(table: string) {
  const q: Query = { table, ops: [] }
  db.queries.push(q)
  const b: Record<string, unknown> = {}
  for (const op of ['select', 'eq', 'neq', 'in', 'order', 'limit']) {
    b[op] = (...args: unknown[]) => {
      q.ops.push([op, args])
      return b
    }
  }
  b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve({ data: db.tables[table] ?? [], error: db.errors[table] ?? null }).then(resolve, reject)
  return b
}

const client = {
  from: vi.fn((table: string) => builder(table)),
  channel: vi.fn((topic: string) => {
    const ch: FakeChannel = {
      topic,
      handlers: [],
      cb: null,
      on(_event, spec, fn) {
        ch.handlers.push({ spec, fn })
        return ch
      },
      subscribe(cb) {
        ch.cb = cb
        return ch
      }
    }
    db.channels.push(ch)
    return ch
  }),
  removeChannel: vi.fn(async () => 'ok')
}
mockNuxtImport('useSupabaseClient', () => () => client)

const authState = vi.hoisted(() => ({ userId: 'me' as string | null }))
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId: computed(() => authState.userId), isAuthenticated: computed(() => !!authState.userId) })
}))

vi.mock('~/sync/wake', () => ({
  onWake: (fn: () => void) => {
    db.wakeHooks.add(fn)
    return () => db.wakeHooks.delete(fn)
  }
}))

import { useWidgetAppFleet, FLEET_RUNS_LIMIT } from '~/composables/widgets/useWidgetAppFleet'
import { fleetStats, utcDay } from '~/widgets/apps/fleet'

const HOUR = 60 * 60_000
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()

function deployment(id: string, over: Record<string, unknown> = {}) {
  return {
    id, lineage_id: `lin-${id}`, deployer_id: 'me', widget_id: `w-${id}`, slug: `app-${id}`,
    manifest: { version: 1, slug: `app-${id}`, name: `App ${id}` }, version_id: 'v1', tree_hash: null,
    script_name: `s-${id}`, status: 'active', status_error: null, plan_key: 'free', limits: null,
    enabled: true, pause_reason: null, consecutive_failures: 0, lease_until: null, attempts: 0,
    last_run_at: iso(-HOUR), last_ok_at: iso(-HOUR), last_status: 'ok', last_error: null,
    created_at: iso(-48 * HOUR), updated_at: iso(-HOUR), deployed_at: iso(-48 * HOUR),
    ...over
  }
}

function job(deploymentId: string, name: string, over: Record<string, unknown> = {}) {
  return {
    deployment_id: deploymentId, name, schedule: '15m', interval_ms: 15 * 60_000, enabled: true,
    next_run_at: iso(10 * 60_000), lease_until: null, attempts: 0, consecutive_failures: 0,
    pause_reason: null, last_run_at: iso(-5 * 60_000), last_ok_at: iso(-5 * 60_000),
    last_status: 'ok', last_error: null,
    ...over
  }
}

function run(id: string, deploymentId: string, over: Record<string, unknown> = {}) {
  return {
    id, deployment_id: deploymentId, trigger: 'job', name: 'tick', status: 'ok',
    started_at: iso(-60_000), finished_at: iso(-59_000), duration_ms: 120, wa_calls: 2,
    logs: [{ level: 'info', message: 'hello', time: 1 }], error: null, caller_id: null,
    ...over
  }
}

function queriesOf(table: string) {
  return db.queries.filter((q) => q.table === table)
}

function op(q: Query | undefined, name: string) {
  return q?.ops.filter(([n]) => n === name).map(([, args]) => args) ?? []
}

const channels = () => db.channels as FakeChannel[]

beforeEach(() => {
  db.tables = {}
  db.errors = {}
  db.queries = []
  db.channels = []
  db.wakeHooks.clear()
  client.from.mockClear()
  client.channel.mockClear()
  client.removeChannel.mockClear()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => ({ ok: true }))
  authState.userId = 'me'
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useWidgetAppFleet — reads', () => {
  it('reads the deployer’s non-removed deployments, their jobs, the last 50 runs and today’s usage', async () => {
    db.tables.widget_app_deployments = [deployment('a'), deployment('b')]
    db.tables.widget_app_jobs = [job('a', 'tock'), job('a', 'tick'), job('b', 'sync')]
    db.tables.widget_app_runs = [run('r1', 'a'), run('r2', 'b', { logs: 'not-an-array', name: null })]
    db.tables.widget_app_usage = [{ deployment_id: 'a', day: utcDay(), trigger: 'job', invocations: 7, errors: 1, wall_ms: 10, wa_calls: 3, ai_tokens: 40 }]

    const fleet = useWidgetAppFleet()
    await fleet.refresh()

    const dep = queriesOf('widget_app_deployments')[0]
    expect(op(dep, 'eq')).toContainEqual(['deployer_id', 'me'])
    expect(op(dep, 'neq')).toContainEqual(['status', 'removed'])

    expect(op(queriesOf('widget_app_jobs')[0], 'in')).toContainEqual(['deployment_id', ['a', 'b']])

    const runs = queriesOf('widget_app_runs')[0]
    expect(op(runs, 'eq')).toContainEqual(['deployer_id', 'me'])
    expect(op(runs, 'in')).toContainEqual(['deployment_id', ['a', 'b']])
    expect(op(runs, 'order')).toContainEqual(['started_at', { ascending: false }])
    expect(op(runs, 'limit')).toContainEqual([FLEET_RUNS_LIMIT])
    expect(FLEET_RUNS_LIMIT).toBe(50)

    const usage = queriesOf('widget_app_usage')[0]
    expect(op(usage, 'in')).toContainEqual(['deployment_id', ['a', 'b']])
    expect(op(usage, 'eq')).toContainEqual(['day', utcDay()])

    expect(fleet.deployments.value.map((d) => d.id)).toEqual(['a', 'b'])
    // Grouped per deployment, by name.
    expect(fleet.jobsByDeployment.value.a!.map((j) => j.name)).toEqual(['tick', 'tock'])
    expect(fleet.jobsByDeployment.value.b!.map((j) => j.name)).toEqual(['sync'])
    // Runs keep their deployment and come back in the AppRunsList shape.
    expect(fleet.runs.value[0]).toMatchObject({ id: 'r1', deployment_id: 'a', logs: [{ message: 'hello' }] })
    expect(fleet.runs.value[1]).toMatchObject({ id: 'r2', name: null, logs: [] })
    expect(fleet.usageToday.value).toHaveLength(1)
    expect(fleet.loaded.value).toBe(true)
    expect(fleet.error.value).toBeNull()
  })

  it('skips the dependent reads when nothing is deployed', async () => {
    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    expect(queriesOf('widget_app_deployments')).toHaveLength(1)
    expect(queriesOf('widget_app_jobs')).toHaveLength(0)
    expect(queriesOf('widget_app_runs')).toHaveLength(0)
    expect(queriesOf('widget_app_usage')).toHaveLength(0)
    expect(fleet.deployments.value).toEqual([])
    expect(fleet.needsAttention.value).toBe(0)
    expect(fleet.loaded.value).toBe(true)
  })

  it('reads nothing signed out', async () => {
    authState.userId = null
    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    expect(client.from).not.toHaveBeenCalled()
    expect(fleet.loaded.value).toBe(true)
  })

  it('surfaces a refused read as an error and keeps what it had', async () => {
    db.tables.widget_app_deployments = [deployment('a')]
    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    db.errors.widget_app_runs = { message: 'permission denied' }
    await fleet.refresh()
    expect(fleet.error.value).toBe('permission denied')
    expect(fleet.deployments.value.map((d) => d.id)).toEqual(['a'])
    expect(fleet.loading.value).toBe(false)
  })
})

describe('useWidgetAppFleet — needsAttention', () => {
  it('counts flagged deployments once and other deployments’ jobs through botHealth', async () => {
    db.tables.widget_app_deployments = [
      // retrying job on an active backend → 1
      deployment('retry'),
      // executor auto-paused the backend AND its job → 1, not 2
      deployment('auto', { status: 'paused', pause_reason: 'failing', enabled: false, consecutive_failures: 10 }),
      // the owner paused it; its job is still `enabled` with an hours-old next_run_at → 0 (not "stalled")
      deployment('mine', { status: 'paused', pause_reason: 'user', enabled: false }),
      // deploy failed → 1
      deployment('broken', { status: 'failed', status_error: 'bundle too large' }),
      // out of credits → 1
      deployment('broke', { status: 'paused', pause_reason: 'credits', enabled: false }),
      // healthy → 0
      deployment('fine')
    ]
    db.tables.widget_app_jobs = [
      job('retry', 'tick', { consecutive_failures: 2, last_status: 'error', last_error: 'HTTP 502' }),
      job('auto', 'tick', { enabled: false, pause_reason: 'failing', consecutive_failures: 10, last_status: 'error' }),
      job('mine', 'tick', { next_run_at: iso(-6 * HOUR) }),
      job('fine', 'tick')
    ]
    db.tables.widget_app_usage = [
      { deployment_id: 'retry', day: utcDay(), trigger: 'job', invocations: 12, errors: 2, wall_ms: 1, wa_calls: 1, ai_tokens: 0 },
      { deployment_id: 'fine', day: utcDay(), trigger: 'job', invocations: 30, errors: 0, wall_ms: 1, wa_calls: 1, ai_tokens: 900 },
      { deployment_id: 'fine', day: utcDay(), trigger: 'api', invocations: 5, errors: 1, wall_ms: 1, wa_calls: 1, ai_tokens: 100 }
    ]

    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    expect(fleet.needsAttention.value).toBe(4)

    // The stat bar's three deployment counts are disjoint; the totals are today's.
    const stats = fleetStats(fleet.deployments.value, fleet.jobsByDeployment.value, fleet.usageToday.value)
    expect(stats).toMatchObject({ live: 1, paused: 2, failing: 3, jobsToday: 42, errorsToday: 3, aiTokensToday: 1000 })
  })

  it('a job overdue on an ACTIVE backend is stalled — and needs attention', async () => {
    db.tables.widget_app_deployments = [deployment('a')]
    db.tables.widget_app_jobs = [job('a', 'tick', { next_run_at: iso(-HOUR) })]
    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    expect(fleet.needsAttention.value).toBe(1)
  })
})

describe('useWidgetAppFleet — live refresh', () => {
  it('opens ONE seq’d channel on deployments + runs filtered to the deployer, and stop() removes it', async () => {
    vi.useFakeTimers()
    const fleet = useWidgetAppFleet()
    fleet.start()
    expect(client.channel).toHaveBeenCalledTimes(1)
    const [ch] = channels()
    expect(ch!.topic).toMatch(/^widget-app-fleet:me:\d+$/)
    expect(ch!.handlers.map((h) => h.spec)).toEqual([
      expect.objectContaining({ table: 'widget_app_deployments', filter: 'deployer_id=eq.me' }),
      expect.objectContaining({ table: 'widget_app_runs', filter: 'deployer_id=eq.me' })
    ])
    // A second start() for the same user is a no-op.
    fleet.start()
    expect(client.channel).toHaveBeenCalledTimes(1)
    expect(db.wakeHooks.size).toBe(1)

    fleet.stop()
    expect(client.removeChannel).toHaveBeenCalledWith(ch)
    expect(db.wakeHooks.size).toBe(0)
  })

  it('refetches on a notify, coalescing a burst into one load', async () => {
    vi.useFakeTimers()
    db.tables.widget_app_deployments = [deployment('a')]
    const fleet = useWidgetAppFleet()
    fleet.start()
    await vi.advanceTimersByTimeAsync(0)
    const before = queriesOf('widget_app_deployments').length

    db.tables.widget_app_deployments = [deployment('a'), deployment('b')]
    const [ch] = channels()
    // A job run writes its run row AND the deployment row in the same tick.
    ch!.handlers[0]!.fn()
    ch!.handlers[1]!.fn()
    ch!.handlers[1]!.fn()
    await vi.advanceTimersByTimeAsync(199)
    expect(queriesOf('widget_app_deployments')).toHaveLength(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(queriesOf('widget_app_deployments')).toHaveLength(before + 1)
    expect(fleet.deployments.value.map((d) => d.id)).toEqual(['a', 'b'])
    fleet.stop()
  })

  it('reloads when the channel joins and on wake', async () => {
    vi.useFakeTimers()
    const fleet = useWidgetAppFleet()
    fleet.start()
    const base = queriesOf('widget_app_deployments').length
    channels()[0]!.cb!('SUBSCRIBED')
    expect(queriesOf('widget_app_deployments')).toHaveLength(base + 1)
    // A wake with a joined channel refetches without rebinding it.
    channels()[0]!.state = 'joined'
    for (const hook of db.wakeHooks) hook()
    expect(queriesOf('widget_app_deployments')).toHaveLength(base + 2)
    expect(client.channel).toHaveBeenCalledTimes(1)
    fleet.stop()
  })

  it('a stale CLOSED from a replaced channel cannot resubscribe over its successor', async () => {
    vi.useFakeTimers()
    const fleet = useWidgetAppFleet()
    fleet.start()
    const first = channels()[0]!
    first.cb!('CLOSED')
    // Backoff ladder: first retry after 2 s.
    await vi.advanceTimersByTimeAsync(1_999)
    expect(client.channel).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(client.channel).toHaveBeenCalledTimes(2)
    expect(client.removeChannel).toHaveBeenCalledWith(first)
    const second = channels()[1]!
    expect(second.topic).not.toBe(first.topic)

    // The torn-down channel's late callbacks are ignored: no new resubscribe, no reload.
    const loads = queriesOf('widget_app_deployments').length
    first.cb!('CLOSED')
    first.cb!('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(client.channel).toHaveBeenCalledTimes(2)
    expect(queriesOf('widget_app_deployments')).toHaveLength(loads)

    // The live one still works.
    second.cb!('SUBSCRIBED')
    expect(queriesOf('widget_app_deployments')).toHaveLength(loads + 1)
    fleet.stop()
  })

  it('backs off 2 / 5 / 15 / 30 s and stays at 30 s', async () => {
    vi.useFakeTimers()
    const fleet = useWidgetAppFleet()
    fleet.start()
    const expectRetryAfter = async (ms: number) => {
      const n = client.channel.mock.calls.length
      channels().at(-1)!.cb!('CHANNEL_ERROR')
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(client.channel).toHaveBeenCalledTimes(n)
      await vi.advanceTimersByTimeAsync(1)
      expect(client.channel).toHaveBeenCalledTimes(n + 1)
    }
    await expectRetryAfter(2_000)
    await expectRetryAfter(5_000)
    await expectRetryAfter(15_000)
    await expectRetryAfter(30_000)
    await expectRetryAfter(30_000)
    fleet.stop()
  })
})

describe('useWidgetAppFleet — resume', () => {
  it('posts the deployment’s lineage to the pause route and refetches', async () => {
    db.tables.widget_app_deployments = [deployment('auto', { status: 'paused', pause_reason: 'failing' })]
    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    const loads = queriesOf('widget_app_deployments').length

    expect(await fleet.resume('auto')).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith('/api/widgets/apps/pause', {
      method: 'POST',
      body: { lineageId: 'lin-auto', paused: false }
    })
    expect(queriesOf('widget_app_deployments')).toHaveLength(loads + 1)
    expect(fleet.busy.value).toBeNull()
  })

  it('reports a refused resume and leaves the fleet alone', async () => {
    db.tables.widget_app_deployments = [deployment('auto', { status: 'paused', pause_reason: 'failing' })]
    fetchMock.mockImplementation(async () => ({ ok: false, error: 'over plan limit' }))
    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    expect(await fleet.resume('auto')).toBe(false)
    expect(fleet.error.value).toBe('over plan limit')
    expect(await fleet.resume('nope')).toBe(false)
  })
})

describe('useWidgetAppFleet — undeploy', () => {
  it('posts the deployment’s lineage to the undeploy route and refetches', async () => {
    db.tables.widget_app_deployments = [deployment('gone')]
    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    const loads = queriesOf('widget_app_deployments').length

    expect(await fleet.undeploy('gone')).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith('/api/widgets/apps/undeploy', {
      method: 'POST',
      body: { lineageId: 'lin-gone' }
    })
    expect(queriesOf('widget_app_deployments')).toHaveLength(loads + 1)
    expect(fleet.busy.value).toBeNull()
  })

  it('treats "already undeployed" as done, and reports any other refusal', async () => {
    db.tables.widget_app_deployments = [deployment('gone')]
    const fleet = useWidgetAppFleet()
    await fleet.refresh()
    fetchMock.mockImplementation(async () => ({ ok: false, reason: 'notDeployed' }))
    expect(await fleet.undeploy('gone')).toBe(true)
    expect(fleet.error.value).toBeNull()
    fetchMock.mockImplementation(async () => ({ ok: false, reason: 'nope' }))
    expect(await fleet.undeploy('gone')).toBe(false)
    expect(fleet.error.value).toBe('nope')
    expect(await fleet.undeploy('unknown')).toBe(false)
  })
})
