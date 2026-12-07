// @vitest-environment node
//
// The widgets:build sweep (server/tasks/widgets/build.ts) — the cron job that re-runs widget
// build turns whose browser went away.
//
// Nothing else rescues a detached build. If this sweep stops claiming work, or claims work it
// then abandons, the failure is SILENT: no request 500s, no user is watching, the widget just
// never appears and the thread sits on an "interrupted" card. That already happened once for
// real — the claim used `.or()`, PostgREST v14 rejects a logic tree on UPDATE with 42703
// ("column does not exist"), so every claim errored and every detached build was stranded
// until someone read the logs. The in-memory PostgREST stand-in below reproduces that
// asymmetry on purpose (or= parses on GET, returns 42703 on a write), so re-introducing
// `.or()` in the claim breaks these tests instead of production.
//
// What is protected here, in the order it matters:
//
//   * due work IS claimed and run — queued, or running past its lease;
//   * nothing is ever run on a claim we did not win: not a job another worker took, not one
//     whose heartbeat renewed the lease mid-scan, not one the user cancelled in the race
//     window, and not one whose claim UPDATE errored (two workers = one turn charged twice);
//   * each run carries its OWN job's user_id/widget_id/payload/turn_id — the user_id decides
//     whose ledger is charged and whose docs are written, the turn_id is the replay key that
//     stops a second rescue re-appending and re-paying for the same turn;
//   * a job that fails ends up queued or errored, never left 'running' with a dead lease, and
//     one failure does not stop the rest of the batch draining;
//   * attempts mean "we tried", not "we looked": a job we cannot claim inside the sweep's
//     wall budget is deferred UNCLAIMED, and a job past the cap is failed without a re-run;
//   * the batch runs CONCURRENTLY across widgets (one slow build must not starve the rest) —
//     but two rescued turns of the SAME widget never overlap: both append a version and
//     rewrite the same widget head + chat docs, so they replay sequentially in age order,
//     and the same rule holds ACROSS invocations — a widget whose previous run is still
//     live anywhere (an overlapping sweep, the route's attached run, a BYOK browser build)
//     has its due turns deferred unclaimed, never launched alongside;
//   * BYOK markers, cancelled turns and settled rows are never claimed at all;
//   * an empty queue, and a broken due-scan, are both no-ops.
//
// Harness follows test/server/devices.test.ts (thenable in-memory query builder, Nitro
// auto-imports on globalThis) and test/server/widgetBuildJobs.test.ts, which covers the job
// store this sweep drives. executeBuildJob is the only mock: the model call is not under test,
// but every claim/requeue/fail decision around it is, and markJobError runs for real.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { BUILD_LEASE_MS } from '~~/server/utils/widgetBuildJobs'

type Row = Record<string, any>

// ---- in-memory database -------------------------------------------------------

const db = vi.hoisted(() => ({
  jobs: [] as Row[],
  rpcCalls: [] as string[],
  rpcResult: 0 as unknown,
  rpcError: null as { message: string } | null,
  /** Injected failure for the due-scan SELECT. */
  selectError: null as { message: string } | null,
  /** Injected failure for the next UPDATE (consumed once, before it touches any row) —
   *  the production shape of the 42703 claim outage. */
  failNextUpdate: null as { code?: string; message: string } | null,
  /** Every `or=` logic tree the sweep sent on a WRITE. PostgREST answers 42703 to these,
   *  so this must stay empty forever (see the header). */
  writeLogicTrees: [] as string[],
  /** Fires ONCE, immediately before the next UPDATE executes — the seam that lets a test
   *  interleave a competing worker between the sweep's SELECT snapshot and its claim. */
  raceNextUpdate: null as null | (() => void)
}))

const executeBuildJob = vi.hoisted(() => vi.fn(async (_db: unknown, _job: Row) => {}))
/** Reads the user's widget thread in production (user_docs); scripted per test here. */
const turnAlreadySettled = vi.hoisted(() => vi.fn(async (_db: unknown, _job: Row): Promise<{ versionId: string | null } | null> => null))

// The front door has its own suite (widgetPlannedTeam); these script the builder's requests.
process.env.NEXOW_BUILD_PLANNER = 'off'

vi.mock('#imports', () => ({ useRuntimeConfig: () => ({ openrouterApiKey: 'test-key' }) }))

// Partial mock: only the model-calling runner is faked. markJobError and BUILD_LEASE_MS stay
// real, so "a failed job is terminal" is asserted against the update the app actually issues.
vi.mock('~~/server/utils/widgetBuildJobs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetBuildJobs')>()),
  executeBuildJob,
  turnAlreadySettled
}))

vi.mock('~~/server/utils/supabaseService', () => {
  type Pred = (row: Row) => boolean

  // ---- PostgREST's `or=` mini-grammar, only the shape the sweep sends:
  // `status.eq.queued,and(status.eq.running,lease_until.lt."<iso>")`. The quoting matters —
  // an unquoted ISO timestamp's colons break the real parser, so a stand-in that ignored
  // quotes would let that regression through.
  function splitTop(expr: string): string[] {
    const out: string[] = []
    let depth = 0
    let start = 0
    for (let i = 0; i < expr.length; i++) {
      const c = expr[i]
      if (c === '(') depth++
      else if (c === ')') depth--
      else if (c === ',' && depth === 0) { out.push(expr.slice(start, i)); start = i + 1 }
    }
    out.push(expr.slice(start))
    return out
  }

  function parseNode(node: string): Pred {
    if (node.startsWith('and(')) {
      const preds = splitTop(node.slice(4, -1)).map(parseNode)
      return (row) => preds.every((p) => p(row))
    }
    const dot1 = node.indexOf('.')
    const dot2 = node.indexOf('.', dot1 + 1)
    const col = node.slice(0, dot1)
    const op = node.slice(dot1 + 1, dot2)
    const raw = node.slice(dot2 + 1)
    if (!raw.startsWith('"') && raw.includes(':')) {
      throw new Error(`or= value must be quoted (colons are reserved): ${node}`)
    }
    const value = raw.replace(/^"|"$/g, '')
    if (op === 'eq') return (row) => String(row[col]) === value
    // NULL never satisfies an ordering comparison, exactly as in SQL.
    if (op === 'lt') return (row) => row[col] != null && String(row[col]) < value
    throw new Error(`or= filter op not modelled: ${op}`)
  }

  /** A thenable query builder covering the subset of PostgREST the sweep uses. */
  class Query {
    private filters: Pred[] = []
    private selected = false
    private limitN: number | null = null
    private sortBy: { col: string; asc: boolean } | null = null
    private logicTreeOnWrite = false

    constructor(private op: 'select' | 'update' | 'delete', private payload?: Row) {}

    eq(col: string, value: unknown) { this.filters.push((r) => r[col] === value); return this }
    is(col: string, value: unknown) { this.filters.push((r) => (r[col] ?? null) === value); return this }
    in(col: string, values: unknown[]) { this.filters.push((r) => values.includes(r[col])); return this }
    lt(col: string, value: unknown) {
      this.filters.push((r) => r[col] != null && String(r[col]) < String(value))
      return this
    }

    gte(col: string, value: unknown) {
      this.filters.push((r) => r[col] != null && String(r[col]) >= String(value))
      return this
    }

    or(expr: string) {
      // THE GOTCHA, modelled: PostgREST accepts a logic tree on GET only. On UPDATE/DELETE it
      // answers 42703 instead of filtering — which is why the claim re-asserts the dueFilter
      // branch with plain .eq/.lt filters.
      if (this.op !== 'select') { db.writeLogicTrees.push(expr); this.logicTreeOnWrite = true; return this }
      const preds = splitTop(expr).map(parseNode)
      this.filters.push((r) => preds.some((p) => p(r)))
      return this
    }

    select(_cols?: string) { this.selected = true; return this }
    limit(n: number) { this.limitN = n; return this }
    order(col: string, opts?: { ascending?: boolean }) {
      this.sortBy = { col, asc: opts?.ascending !== false }
      return this
    }

    private matches(row: Row): boolean { return this.filters.every((f) => f(row)) }

    private shape(list: Row[]) {
      let out = list.map((r) => ({ ...r })) // PostgREST hands back a snapshot, not a live row
      if (this.sortBy) {
        const { col, asc } = this.sortBy
        out.sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
      }
      if (this.limitN != null) out = out.slice(0, this.limitN)
      return { data: out, error: null }
    }

    private run() {
      if (this.logicTreeOnWrite) {
        return { data: null, error: { code: '42703', message: 'column "status" does not exist' } }
      }
      switch (this.op) {
        case 'select':
          if (db.selectError) return { data: null, error: db.selectError }
          return this.shape(db.jobs.filter((r) => this.matches(r)))
        case 'update': {
          const race = db.raceNextUpdate
          if (race) { db.raceNextUpdate = null; race() }
          // A rejected write changes nothing — PostgREST never applied it.
          if (db.failNextUpdate) {
            const err = db.failNextUpdate
            db.failNextUpdate = null
            return { data: null, error: err }
          }
          const hit = db.jobs.filter((r) => this.matches(r))
          for (const r of hit) Object.assign(r, this.payload, { updated_at: new Date().toISOString() })
          return this.selected ? this.shape(hit) : { data: null, error: null }
        }
        case 'delete': {
          const hit = db.jobs.filter((r) => this.matches(r))
          db.jobs = db.jobs.filter((r) => !hit.includes(r))
          return this.selected ? this.shape(hit) : { data: null, error: null }
        }
      }
    }

    // Awaiting the builder is what executes it, exactly like PostgREST.
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      try {
        return Promise.resolve(this.run()).then(resolve, reject)
      } catch (e) {
        return Promise.reject(e).then(resolve, reject)
      }
    }
  }

  return {
    serviceRoleClient: () => ({
      from: (table: string) => {
        if (table !== 'widget_build_jobs') throw new Error(`unexpected table ${table}`)
        return {
          select: (cols?: string) => new Query('select').select(cols),
          update: (payload: Row) => new Query('update', payload),
          delete: () => new Query('delete')
        }
      },
      rpc: async (name: string) => {
        db.rpcCalls.push(name)
        return { data: db.rpcResult, error: db.rpcError }
      }
    })
  }
})

// ---- Nitro auto-import shim + the task under test ------------------------------

interface SweepResult {
  result: {
    due: number
    ok: number
    failed: number
    requeued: number
    reaped?: number
    deferred?: number
    error?: string
  }
}

let sweep: { run: () => Promise<SweepResult> }

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineTask = (definition: unknown) => definition
  sweep = (await import('~~/server/tasks/widgets/build')).default as unknown as { run: () => Promise<SweepResult> }
})

// Constants the task keeps private; mirrored here so an intentional change to either shows up
// as a failing expectation rather than a silently weaker test.
const MAX_ATTEMPTS = 3
const BATCH = 3
const SWEEP_BUDGET_MS = 150_000
const RETENTION_MS = 24 * 60 * 60 * 1000
const FAILED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const NOW = new Date('2026-07-30T12:00:00.000Z')
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString()

let seeded = 0
function seedJob(over: Partial<Row> = {}): Row {
  const job: Row = {
    id: `job-${++seeded}`,
    user_id: 'user-1',
    widget_id: 'w1',
    status: 'queued',
    payload: { messages: [{ role: 'user', content: 'a BTC chart' }] },
    turn_id: `turn-${seeded}`,
    cancelled_at: null,
    byok: false,
    attempts: 0,
    phase: null,
    error: null,
    version_id: null,
    lease_until: null,
    created_at: at(-60_000),
    updated_at: at(-60_000),
    ...over
  }
  db.jobs.push(job)
  return job
}

const ranIds = () => executeBuildJob.mock.calls.map((c) => (c[1] as Row).id)
const jobById = (id: string) => db.jobs.find((j) => j.id === id)!

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  db.jobs = []
  db.rpcCalls = []
  db.rpcResult = 0
  db.rpcError = null
  db.selectError = null
  db.failNextUpdate = null
  db.writeLogicTrees = []
  db.raceNextUpdate = null
  seeded = 0
  executeBuildJob.mockReset()
  executeBuildJob.mockImplementation(async () => {})
  turnAlreadySettled.mockReset()
  turnAlreadySettled.mockImplementation(async () => null)
})

afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------

describe('widgets:build — claiming due work', () => {
  it('claims a queued job, leases it, and re-runs the turn', async () => {
    const job = seedJob({ id: 'j1' })

    const res = await sweep.run()

    expect(res.result).toEqual({ due: 1, ok: 1, failed: 0, requeued: 0 })
    expect(job.status).toBe('running')
    expect(job.attempts).toBe(1)
    // A real lease, taken now — without it the next sweep would treat this run as dead.
    expect(job.lease_until).toBe(at(BUILD_LEASE_MS))

    // The runner must see the CLAIMED attempt count, not the stale pre-claim snapshot:
    // everything downstream (its own retry accounting) reads it.
    expect(executeBuildJob).toHaveBeenCalledTimes(1)
    expect(executeBuildJob.mock.calls[0]![1]).toMatchObject({ id: 'j1', widget_id: 'w1', attempts: 1 })
  })

  it('settles a lapsed turn the thread already answered, instead of paying for it again', async () => {
    // The build finished and the client persisted its reply, but the ack never landed: the
    // lease ran out with the row still 'running'. Re-running it charged the whole turn twice.
    const answered = seedJob({ id: 'answered', status: 'running', attempts: 0, lease_until: at(-1000) })
    const open = seedJob({ id: 'open', widget_id: 'w2' })
    turnAlreadySettled.mockImplementation(async (_db, job) => (job.id === 'answered' ? { versionId: 'v9' } : null))

    const res = await sweep.run()

    expect(ranIds()).toEqual(['open'])
    expect(res.result).toMatchObject({ due: 2, ok: 1, settled: 1 })
    expect(answered).toMatchObject({ status: 'done', phase: 'done', lease_until: null, version_id: 'v9', attempts: 0 })
    expect(open.status).toBe('running')
  })

  it('rescues a running job past its lease, and leaves a live one alone', async () => {
    // Distinct widgets on purpose: on ONE widget the live run would also defer the
    // abandoned one via the busy-widget guard (covered in the concurrency suite);
    // this test isolates the lease semantics alone.
    seedJob({ id: 'alive', status: 'running', attempts: 1, lease_until: at(60_000), widget_id: 'w-alive' })
    seedJob({ id: 'abandoned', status: 'running', attempts: 1, lease_until: at(-60_000), widget_id: 'w-abandoned' })

    const res = await sweep.run()

    // Claiming the live one would mean two workers on one paid turn.
    expect(res.result).toMatchObject({ due: 1, ok: 1 })
    expect(ranIds()).toEqual(['abandoned'])
    expect(jobById('alive')).toMatchObject({ status: 'running', attempts: 1, lease_until: at(60_000) })
    expect(jobById('abandoned').attempts).toBe(2)
  })

  it('does not claim a running job whose live worker renewed its lease mid-scan', async () => {
    // executeBuildJob heartbeats the lease while it is demonstrably alive, so a long build
    // looks expired in the SELECT snapshot and healthy a moment later. The claim re-asserts
    // BOTH halves of the running branch (status AND an expired lease); asserting only the
    // status would put a second worker on a turn that is running and already charged.
    const job = seedJob({ id: 'renewed', status: 'running', attempts: 1, lease_until: at(-1000) })
    db.raceNextUpdate = () => { job.lease_until = at(BUILD_LEASE_MS) }

    const res = await sweep.run()

    expect(res.result).toEqual({ due: 1, ok: 0, failed: 0, requeued: 0 })
    expect(executeBuildJob).not.toHaveBeenCalled()
    expect(job).toMatchObject({ status: 'running', attempts: 1, lease_until: at(BUILD_LEASE_MS) })
  })

  it('does not re-run a turn the user stopped between the scan and the claim', async () => {
    // cancel_widget_build lands after the due scan snapshotted the row. Re-running it would
    // resurrect a turn the client already retracted from the thread — and charge for it.
    const job = seedJob({ id: 'stopped-late' })
    db.raceNextUpdate = () => {
      job.status = 'cancelled'
      job.cancelled_at = at(0)
      job.lease_until = null
    }

    const res = await sweep.run()

    expect(res.result).toEqual({ due: 1, ok: 0, failed: 0, requeued: 0 })
    expect(executeBuildJob).not.toHaveBeenCalled()
    expect(job).toMatchObject({ status: 'cancelled', attempts: 0, lease_until: null })
  })

  it('leaves settled jobs out of the due scan even with a long-expired lease', async () => {
    // Only 'queued' and expired-'running' are due. A settled row keeps its stale lease
    // forever; treating an expired lease alone as due would re-run finished, paid turns.
    seedJob({ id: 'done', status: 'done', lease_until: at(-600_000), created_at: at(-9000) })
    seedJob({ id: 'errored', status: 'error', lease_until: at(-600_000), created_at: at(-8000) })
    seedJob({ id: 'cancelled', status: 'cancelled', cancelled_at: at(-7000), lease_until: at(-600_000), created_at: at(-7000) })
    seedJob({ id: 'due', created_at: at(-1000) })

    const res = await sweep.run()

    expect(res.result).toMatchObject({ due: 1, ok: 1 })
    expect(ranIds()).toEqual(['due'])
    for (const id of ['done', 'errored', 'cancelled']) expect(jobById(id).attempts).toBe(0)
  })

  it("hands the runner each job's own owner, payload and turn id", async () => {
    // The runner charges job.user_id's credit ledger and writes job.user_id's user_docs, so
    // a row mixed up across the batch would bill one account and mutate another's widget.
    // turn_id is the replay key: strip it and a SECOND rescue of this turn appends a
    // duplicate version + assistant reply and pays for the turn twice.
    seedJob({
      id: 'a', user_id: 'user-a', widget_id: 'wa', turn_id: 'turn-a',
      payload: { messages: [{ role: 'user', content: 'chart A' }] }, created_at: at(-3000)
    })
    seedJob({
      id: 'b', user_id: 'user-b', widget_id: 'wb', turn_id: 'turn-b',
      payload: { messages: [{ role: 'user', content: 'chart B' }] }, created_at: at(-2000)
    })

    await sweep.run()

    expect(executeBuildJob.mock.calls.map((c) => c[1])).toMatchObject([
      {
        id: 'a', user_id: 'user-a', widget_id: 'wa', turn_id: 'turn-a', attempts: 1,
        payload: { messages: [{ role: 'user', content: 'chart A' }] }
      },
      {
        id: 'b', user_id: 'user-b', widget_id: 'wb', turn_id: 'turn-b', attempts: 1,
        payload: { messages: [{ role: 'user', content: 'chart B' }] }
      }
    ])
  })

  it('never sends a logic-tree filter on a write', async () => {
    // The 2026-07-27 outage in one assertion: `.or()` parses on GET and answers 42703 on
    // UPDATE/DELETE, so a claim written that way silently matched nothing and every
    // detached build was stranded. The due SELECT may use or=; no write ever may.
    seedJob({ id: 'due' })
    seedJob({ id: 'settled', status: 'done', updated_at: at(-RETENTION_MS - 60_000) })

    const res = await sweep.run()

    expect(db.writeLogicTrees).toEqual([])
    expect(res.result).toMatchObject({ due: 1, ok: 1 })
  })

  it('leaves a job due when its claim update fails, instead of running it unclaimed', async () => {
    const job = seedJob({ id: 'j1' })
    db.failNextUpdate = { code: '42703', message: 'column "status" does not exist' }

    const res = await sweep.run()

    // Running on a claim we did not win is how two workers end up on one paid turn.
    expect(executeBuildJob).not.toHaveBeenCalled()
    expect(res.result).toEqual({ due: 1, ok: 0, failed: 0, requeued: 0 })
    // No lease, no attempt burned: still due, and the next minute's sweep can retry it.
    expect(job).toMatchObject({ status: 'queued', attempts: 0, lease_until: null })
    // A failed claim must not abort the rest of the sweep.
    expect(db.rpcCalls).toEqual(['reap_expired_byok_builds'])
  })

  it('does not double-claim a job another worker took between the scan and the claim', async () => {
    const job = seedJob({ id: 'contended' })
    // Interleave the competing sweep: it wins the claim, flipping status and taking the lease.
    db.raceNextUpdate = () => {
      job.status = 'running'
      job.attempts = 1
      job.lease_until = at(BUILD_LEASE_MS)
    }

    const res = await sweep.run()

    expect(res.result).toEqual({ due: 1, ok: 0, failed: 0, requeued: 0 })
    expect(executeBuildJob).not.toHaveBeenCalled()
    // Our conditional UPDATE missed: it neither burned a second attempt nor stole the lease.
    expect(job.attempts).toBe(1)
    expect(job.lease_until).toBe(at(BUILD_LEASE_MS))
  })

  it('takes the oldest jobs first, one batch at a time', async () => {
    for (let i = 0; i < 5; i++) seedJob({ id: `j${i}`, created_at: at(-(5 - i) * 60_000) })

    const res = await sweep.run()

    expect(res.result.due).toBe(BATCH)
    expect(ranIds()).toEqual(['j0', 'j1', 'j2'])
    // The leftovers stay exactly as they were — still due for the next minute's sweep.
    expect(jobById('j3')).toMatchObject({ status: 'queued', attempts: 0, lease_until: null })
    expect(jobById('j4')).toMatchObject({ status: 'queued', attempts: 0 })
  })

  it('never claims a BYOK marker — the server has no key to run it with', async () => {
    const marker = seedJob({ id: 'byok', byok: true, status: 'running', lease_until: at(-60_000) })

    const res = await sweep.run()

    // Claiming it would burn attempts on a turn this server cannot run, then mark the user's
    // healthy browser-side build failed. Expiring it is the reap RPC's job, not the claim's.
    expect(res.result.due).toBe(0)
    expect(executeBuildJob).not.toHaveBeenCalled()
    expect(marker).toMatchObject({ status: 'running', attempts: 0 })
    expect(db.rpcCalls).toEqual(['reap_expired_byok_builds'])
  })

  it('never re-runs a turn the user cancelled on purpose', async () => {
    const cancelled = seedJob({ id: 'stopped', status: 'queued', cancelled_at: at(-1000) })

    const res = await sweep.run()

    expect(res.result.due).toBe(0)
    expect(executeBuildJob).not.toHaveBeenCalled()
    expect(cancelled.attempts).toBe(0)
  })
})

describe('widgets:build — failures never strand a job', () => {
  it('puts a failed job back on the queue instead of leaving it claimed', async () => {
    const job = seedJob({ id: 'j1' })
    executeBuildJob.mockRejectedValueOnce(new Error('upstream 529'))

    const res = await sweep.run()

    expect(res.result).toMatchObject({ due: 1, ok: 0, failed: 0, requeued: 1 })
    // Not left on its dying lease (rescued only after it lapsed, "building…" everywhere until
    // then): PARKED for a retry — due for the next sweep at once, invisible to old sweep code.
    expect(job).toMatchObject({ status: 'running', phase: 'retrying' })
    expect(Date.parse(String(job.lease_until)) - NOW.getTime()).toBeGreaterThan(7 * 86_400_000)
    expect(job.attempts).toBe(1)
    expect(job.error).toBeNull() // nothing terminal is shown to the user yet
  })

  it('fails terminally on the last allowed attempt, carrying the reason', async () => {
    const job = seedJob({ id: 'j1', attempts: MAX_ATTEMPTS - 1 })
    executeBuildJob.mockRejectedValueOnce(new Error('model refused'))

    const res = await sweep.run()

    expect(res.result).toMatchObject({ due: 1, ok: 0, failed: 1, requeued: 0 })
    expect(job).toMatchObject({
      status: 'error',
      phase: 'error',
      error: 'model refused',
      lease_until: null,
      attempts: MAX_ATTEMPTS
    })
  })

  // A LONG BUILD is not a failure. A slice that hands over (its clock or its credit hold
  // ran out) goes back to the queue with its checkpoint, and the next claim continues it
  // WITHOUT spending an attempt — a build that needs ten slices has not failed ten times.
  it('counts a slice that handed over as continued, not as a failure', async () => {
    const job = seedJob({ id: 'j1' })
    executeBuildJob.mockImplementationOnce(async () => {
      // What executeBuildJob leaves behind on a hand-over (requeueContinuation: parked).
      Object.assign(job, { status: 'running', phase: 'continuing', lease_until: at(30 * 86_400_000) })
      return { status: 'continued', slice: 2 } as never
    })

    const res = await sweep.run()

    expect(res.result).toMatchObject({ due: 1, ok: 0, failed: 0, requeued: 0, continued: 1 })
    expect(job.phase).toBe('continuing')
    expect(job.error ?? null).toBeNull()
  })

  it('claims a continuation without spending an attempt', async () => {
    const resume = { v: 1, loop: null, files: null, events: [], usage: {}, thinking: '', outChars: 0, startedAt: NOW.getTime() - 600_000, slices: 3, idle: 0, probedUrls: [], probeWarned: false, at: NOW.getTime() }
    // PARKED: 'running' on a far-future lease — due by its phase.
    const job = seedJob({ id: 'j1', attempts: 1, status: 'running', phase: 'continuing', lease_until: at(30 * 86_400_000), payload: { messages: [], resume } })

    await sweep.run()

    expect(executeBuildJob).toHaveBeenCalledTimes(1)
    expect(job.attempts).toBe(1)
    expect(job.phase).toBe('resumed')
  })

  it("a parked row never marks its own widget busy, but a really running one still does", async () => {
    const parked = seedJob({ id: 'p1', widget_id: 'w1', status: 'running', phase: 'continuing', lease_until: at(30 * 86_400_000) })
    seedJob({ id: 'live', widget_id: 'w2', status: 'running', phase: 'writing', lease_until: at(60_000) })
    const behind = seedJob({ id: 'q2', widget_id: 'w2' })

    const res = await sweep.run()

    expect(ranIds()).toEqual(['p1'])
    expect(parked.status).toBe('running')
    expect(behind.status).toBe('queued')
    expect(res.result.deferred).toBe(1)
  })

  it('a failure requeued WITH its checkpoint still spends an attempt on the next claim', async () => {
    const resume = { v: 1, loop: null, files: null, events: [], usage: {}, thinking: '', outChars: 0, startedAt: NOW.getTime() - 600_000, slices: 1, idle: 0, probedUrls: [], probeWarned: false, at: NOW.getTime() }
    const job = seedJob({ id: 'j1', attempts: 1, payload: { messages: [], resume } })
    executeBuildJob.mockRejectedValueOnce(new Error('upstream 529'))

    await sweep.run()

    // Parked as a RETRY, so a slice that always throws cannot loop forever for free.
    expect(job).toMatchObject({ status: 'running', phase: 'retrying', attempts: 2 })
  })

  it('counts a slice that stopped on its own (deleted widget, stuck step) as failed', async () => {
    seedJob({ id: 'j1' })
    executeBuildJob.mockImplementationOnce(async () => ({ status: 'stopped', reason: 'widget deleted' }) as never)

    const res = await sweep.run()

    expect(res.result).toMatchObject({ due: 1, ok: 0, failed: 1, requeued: 0 })
  })

  it('stops paying for a job past the attempt cap instead of re-running it', async () => {
    const job = seedJob({ id: 'j1', attempts: MAX_ATTEMPTS })

    const res = await sweep.run()

    expect(executeBuildJob).not.toHaveBeenCalled()
    expect(res.result).toMatchObject({ due: 1, ok: 0, failed: 1 })
    expect(job.status).toBe('error')
    expect(job.error).toMatch(/kept failing/i)
    expect(job.lease_until).toBeNull()
  })

  it('works through the rest of the batch after a job fails', async () => {
    // One bad job must not strand the ones behind it: hoist the try/catch out of the loop
    // (or `return` instead of `continue`) and the queue stops draining entirely.
    seedJob({ id: 'fine', created_at: at(-3000) })
    seedJob({ id: 'transient', created_at: at(-2000) })
    seedJob({ id: 'terminal', attempts: MAX_ATTEMPTS - 1, created_at: at(-1000) })
    executeBuildJob.mockImplementation(async (_db, job) => {
      if (job.id === 'transient') throw new Error('upstream 529')
      // Not an Error — the reason still has to reach the user's chat card.
      if (job.id === 'terminal') throw 'model refused'
    })

    const res = await sweep.run()

    expect(ranIds()).toEqual(['fine', 'transient', 'terminal'])
    expect(res.result).toMatchObject({ due: 3, ok: 1, requeued: 1, failed: 1 })
    expect(jobById('transient')).toMatchObject({ status: 'running', phase: 'retrying', attempts: 1 })
    expect(jobById('terminal')).toMatchObject({
      status: 'error', phase: 'error', error: 'model refused', lease_until: null
    })
  })

  it('defers work it cannot claim in budget rather than claiming and abandoning it', async () => {
    // Claims all land BEFORE any build starts, so a slow BUILD can no longer starve later
    // claims (see the concurrency tests below) — the budget's one remaining job is a
    // pathologically slow claim loop itself (a hung DB). Model that: the first claim's
    // round-trip eats the whole invocation budget.
    seedJob({ id: 'first', created_at: at(-3000) })
    seedJob({ id: 'b', created_at: at(-2000) })
    seedJob({ id: 'c', created_at: at(-1000) })
    db.raceNextUpdate = () => { vi.advanceTimersByTime(SWEEP_BUDGET_MS + 10_000) }

    const res = await sweep.run()

    expect(res.result).toMatchObject({ due: 3, ok: 1, deferred: 2, failed: 0, requeued: 0 })
    expect(ranIds()).toEqual(['first'])
    // The whole point of the budget: an abandoned claim still costs an attempt, and three of
    // those terminally failed a build the model was never called for.
    for (const id of ['b', 'c']) {
      expect(jobById(id)).toMatchObject({ status: 'queued', attempts: 0, lease_until: null })
    }
    // Running out of budget for CLAIMS does not skip the bookkeeping at the end.
    expect(db.rpcCalls).toEqual(['reap_expired_byok_builds'])
  })
})

describe('widgets:build — batch concurrency', () => {
  // The run phase launches every claimed job before awaiting any of them (grouped by
  // widget), so entering all three executeBuildJob bodies happens synchronously,
  // before the first microtask yield. A sequential regression caps inFlight at 1.
  it('runs different widgets concurrently — one slow build no longer starves the rest', async () => {
    seedJob({ id: 'a', widget_id: 'wa', created_at: at(-3000) })
    seedJob({ id: 'b', widget_id: 'wb', created_at: at(-2000) })
    seedJob({ id: 'c', widget_id: 'wc', created_at: at(-1000) })
    let inFlight = 0
    let maxInFlight = 0
    executeBuildJob.mockImplementation(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      // Yield so overlap is possible either way — the measurement is whether the
      // OTHER builds entered before this one resumed.
      await Promise.resolve()
      await Promise.resolve()
      inFlight--
    })

    const res = await sweep.run()

    expect(maxInFlight).toBe(3)
    expect(res.result).toMatchObject({ due: 3, ok: 3, failed: 0, requeued: 0 })
    // Concurrency changed nothing about the claims: each job leased + attempted once.
    for (const id of ['a', 'b', 'c']) {
      expect(jobById(id)).toMatchObject({ status: 'running', attempts: 1 })
    }
  })

  it('never overlaps two rescued turns of the SAME widget, and replays them oldest first', async () => {
    // Two turns of one widget can both be due (sent, disconnected, sent again,
    // disconnected). Run concurrently they interleave two tool loops that each
    // append a version and rewrite the same widget head + chat docs — so the group
    // stays sequential while an unrelated widget is free to overlap it.
    seedJob({ id: 's1', widget_id: 'w-same', turn_id: 'turn-1', created_at: at(-3000) })
    seedJob({ id: 's2', widget_id: 'w-same', turn_id: 'turn-2', created_at: at(-2000) })
    seedJob({ id: 'other', widget_id: 'w-other', created_at: at(-1000) })
    const active = new Set<string>()
    const overlapped: string[] = []
    const finished: string[] = []
    executeBuildJob.mockImplementation(async (_db, job: Row) => {
      if (active.has(job.widget_id)) overlapped.push(job.id)
      active.add(job.widget_id)
      await Promise.resolve()
      await Promise.resolve()
      active.delete(job.widget_id)
      finished.push(job.id)
    })

    const res = await sweep.run()

    expect(res.result).toMatchObject({ due: 3, ok: 3, failed: 0, requeued: 0 })
    expect(overlapped).toEqual([])
    // s2 starts only after s1 finished, in the order the turns were sent.
    expect(finished.indexOf('s1')).toBeLessThan(finished.indexOf('s2'))
    expect(ranIds().filter((id) => id.startsWith('s'))).toEqual(['s1', 's2'])
  })

  it('defers a due turn while ANOTHER run of the same widget is live — across invocations', async () => {
    // Sweeps overlap by design: a ~2-minute build straddles the next minute's cron
    // fire. The previous invocation's build (or the route's own attached run) holds
    // a LIVE lease on this widget, so its next turn must wait — claiming it now
    // launches the exact two-loops-on-one-record interleaving the in-batch group
    // serialization prevents. The claim stays unburned: it replays once the live
    // run's job settles or its lease dies.
    seedJob({ id: 'inflight', status: 'running', attempts: 1, lease_until: at(60_000), created_at: at(-5000) })
    const nextTurn = seedJob({ id: 'next-turn', turn_id: 'turn-next', created_at: at(-2000) })
    seedJob({ id: 'free', widget_id: 'w-free', created_at: at(-1000) })

    const res = await sweep.run()

    expect(ranIds()).toEqual(['free'])
    expect(res.result).toMatchObject({ due: 2, ok: 1, deferred: 1, failed: 0, requeued: 0 })
    expect(nextTurn).toMatchObject({ status: 'queued', attempts: 0, lease_until: null })
  })

  it('a live BYOK build blocks a rescued turn of its widget just like a platform one', async () => {
    // The due scan filters byok (the server cannot RUN a browser-keyed turn), which
    // makes it tempting to filter the busy scan symmetrically — but the browser's
    // build is just as live: it is appending versions to this widget RIGHT NOW, and
    // a rescued platform turn launched beside it interleaves all the same.
    seedJob({ id: 'byok-live', byok: true, status: 'running', lease_until: at(60_000), created_at: at(-5000) })
    const rescue = seedJob({ id: 'rescue', turn_id: 'turn-rescue', created_at: at(-2000) })

    const res = await sweep.run()

    expect(executeBuildJob).not.toHaveBeenCalled()
    expect(res.result).toMatchObject({ due: 1, ok: 0, deferred: 1 })
    expect(rescue).toMatchObject({ status: 'queued', attempts: 0, lease_until: null })
  })

  it('a same-widget group keeps draining after its first job fails', async () => {
    // The per-job try/catch lives INSIDE the group loop: a transient failure on turn
    // one must still requeue it AND let turn two run, exactly like the sequential
    // batch always did.
    seedJob({ id: 's1', widget_id: 'w-same', created_at: at(-3000) })
    seedJob({ id: 's2', widget_id: 'w-same', created_at: at(-2000) })
    executeBuildJob.mockImplementation(async (_db, job: Row) => {
      if (job.id === 's1') throw new Error('upstream 529')
    })

    const res = await sweep.run()

    expect(ranIds()).toEqual(['s1', 's2'])
    expect(res.result).toMatchObject({ due: 2, ok: 1, requeued: 1, failed: 0 })
    expect(jobById('s1')).toMatchObject({ status: 'running', phase: 'retrying', attempts: 1 })
    expect(jobById('s2')).toMatchObject({ status: 'running', attempts: 1 })
  })
})

describe('widgets:build — housekeeping', () => {
  it('is a no-op on an empty queue', async () => {
    const res = await sweep.run()

    expect(res.result).toEqual({ due: 0, ok: 0, failed: 0, requeued: 0 })
    expect(executeBuildJob).not.toHaveBeenCalled()
    // The reap and the retention sweep still run — they are not gated on there being work.
    expect(db.rpcCalls).toEqual(['reap_expired_byok_builds'])
  })

  it('sweeps out settled jobs past retention and nothing else', async () => {
    seedJob({ id: 'settled-old', status: 'done', updated_at: at(-RETENTION_MS - 60_000) })
    seedJob({ id: 'settled-recent', status: 'error', updated_at: at(-60_000) })
    // A long build that simply has not been touched in a day must survive: deleting it would
    // strand the user's turn with no job row to explain it.
    seedJob({ id: 'long-running', status: 'running', lease_until: at(300_000), updated_at: at(-RETENTION_MS - 60_000) })

    await sweep.run()

    expect(db.jobs.map((j) => j.id).sort()).toEqual(['long-running', 'settled-recent'])
  })

  // A FAILED job's row holds the checkpoint — conversation, files — the chat's Retry continues
  // from. Swept after a day like a finished one, a failed build's work was gone by morning.
  it('keeps a failed job (and the work its checkpoint holds) for a month, not a day', async () => {
    seedJob({ id: 'failed-yesterday', status: 'error', updated_at: at(-RETENTION_MS - 60_000) })
    seedJob({ id: 'failed-last-week', status: 'error', updated_at: at(-7 * RETENTION_MS) })
    seedJob({ id: 'failed-long-ago', status: 'error', updated_at: at(-FAILED_RETENTION_MS - 60_000) })
    seedJob({ id: 'done-yesterday', status: 'done', updated_at: at(-RETENTION_MS - 60_000) })

    await sweep.run()

    expect(db.jobs.map((j) => j.id).sort()).toEqual(['failed-last-week', 'failed-yesterday'])
  })

  it('reports how many expired BYOK markers were reaped', async () => {
    db.rpcResult = 2
    const res = await sweep.run()
    expect(res.result.reaped).toBe(2)
  })

  it('survives a failed reap and still finishes the sweep', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    db.rpcError = { message: 'permission denied for function reap_expired_byok_builds' }
    seedJob({ id: 'settled-old', status: 'done', updated_at: at(-RETENTION_MS - 60_000) })
    seedJob({ id: 'j1' })

    const res = await sweep.run()

    // The reap is best-effort bookkeeping; the builds people are waiting on are not.
    expect(res.result).toMatchObject({ due: 1, ok: 1 })
    expect(res.result.reaped).toBeUndefined()
    expect(db.jobs.map((j) => j.id)).toEqual(['j1'])
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('byok reap failed'),
      expect.stringContaining('permission denied')
    )
    warn.mockRestore()
  })

  it('bails out on a broken due-scan instead of pretending the queue is empty', async () => {
    seedJob({ id: 'j1' })
    db.selectError = { message: 'could not connect to PostgREST' }

    const res = await sweep.run()

    expect(res.result.error).toBe('could not connect to PostgREST')
    expect(res.result.due).toBe(0)
    expect(executeBuildJob).not.toHaveBeenCalled()
    // Nothing else runs either — a sweep that cannot read the queue must not start deleting.
    expect(db.rpcCalls).toEqual([])
    expect(db.jobs).toHaveLength(1)
  })
})
