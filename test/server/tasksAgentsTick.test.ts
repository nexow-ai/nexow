// @vitest-environment node
//
// The deployed-agent sweep: server/tasks/agents/tick.ts. It runs unattended once a
// minute and every run it starts is a minutes-long PAID model loop, so the parts
// worth protecting are the ones that decide WHETHER a row runs — not the run itself
// (test/server/agentRunner.test.ts owns that, and it is mocked here at that seam).
//
// What these tests protect:
//
//   * only DUE work is claimed — enabled, next_run_at reached, lease absent or
//     expired — and the oldest slots go first, BATCH-bounded;
//   * the optimistic claim is a real mutual exclusion: a row a racing worker took
//     between the read and the claim is skipped instead of run (and charged) twice,
//     and the claim uses PLAIN filters, because PostgREST rejects an `or=` logic
//     tree on UPDATE with 42703 and would silently claim nothing forever;
//   * one deployment blowing up does not abort the sweep — every other due agent
//     still ticks that minute;
//   * a run that settles out of credits leaves the deployment PAUSED, and the next
//     sweep leaves it alone instead of erroring against an empty balance hourly;
//   * the attempts cap skips a chronically dying slot forward rather than paying
//     for it again, and the wall-clock budget refuses to CLAIM work it cannot
//     finish (an abandoned claim still costs an attempt);
//   * retention prunes run history and signals on their own separate windows.
//
// Harness: the house in-memory PostgREST stand-in (test/server/devices.test.ts),
// with Nitro's `defineTask` added to the auto-import shims.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

// ---- harness types --------------------------------------------------------------

type Row = Record<string, any>

/** Just enough of the fake client for the stand-in runner to write through. */
interface FakeQuery {
  eq(col: string, value: unknown): FakeQuery
  then(resolve: (v: { data: Row[] | null, error: { message: string } | null }) => unknown): unknown
}
interface FakeDb {
  from(table: string): {
    insert(payload: Row): FakeQuery
    update(payload: Row): FakeQuery
  }
}

interface RecordedCall {
  table: string
  op: 'select' | 'insert' | 'update' | 'delete'
  payload?: Row
  filters: { kind: string, col: string, value: unknown }[]
}

// ---- in-memory database ---------------------------------------------------------

const db = vi.hoisted(() => ({
  tables: {
    agent_deployments: [] as Row[],
    agent_runs: [] as Row[],
    agent_signals: [] as Row[]
  } as Record<string, Row[]>,
  calls: [] as RecordedCall[],
  /** Simulates the listing query failing (PostgREST down / bad filter). */
  selectError: null as { message: string } | null,
  /** Fires once, right before the first agent_deployments UPDATE: a racing worker. */
  raceOnClaim: null as ((rows: Row[]) => void) | null,
  seq: 0
}))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { kind: 'eq' | 'lt' | 'lte' | 'is' | 'or', col: string, value: unknown }

  // Every timestamp in play is an ISO string, so lexicographic order IS time order.
  const isBefore = (a: unknown, b: unknown) => typeof a === 'string' && a < String(b)

  /** PostgREST's `or=` grammar — only the two term shapes the sweep builds. */
  const orMatches = (row: Row, expr: string) =>
    expr.split(',').some((term) => {
      // Values are quoted and full of dots ("…:00.000Z"), so split off col/op only.
      const [col, op, ...rest] = term.split('.')
      const raw = rest.join('.').replace(/^"|"$/g, '')
      if (op === 'is') return (row[col!] ?? null) === (raw === 'null' ? null : raw)
      if (op === 'lt') return isBefore(row[col!], raw)
      throw new Error(`unsupported or= term: ${term}`)
    })

  /** A thenable query builder covering the subset of PostgREST the task uses. */
  class Query {
    private filters: Filter[] = []
    private selected = false
    private limitN: number | null = null
    private sortBy: { col: string, asc: boolean } | null = null
    private writeOrRejected = false

    constructor(
      private table: string,
      private op: 'select' | 'insert' | 'update' | 'delete',
      private payload?: Row
    ) {
      db.calls.push({ table, op, payload, filters: this.filters })
    }

    eq(col: string, value: unknown) { this.filters.push({ kind: 'eq', col, value }); return this }
    lt(col: string, value: unknown) { this.filters.push({ kind: 'lt', col, value }); return this }
    lte(col: string, value: unknown) { this.filters.push({ kind: 'lte', col, value }); return this }
    is(col: string, value: unknown) { this.filters.push({ kind: 'is', col, value }); return this }
    or(expr: string) {
      // Verified live: PostgREST v14 answers a logic-tree filter on a write with
      // 42703. Reproduce that instead of quietly honouring it.
      if (this.op !== 'select') this.writeOrRejected = true
      this.filters.push({ kind: 'or', col: '', value: expr })
      return this
    }
    select(_cols?: string) { this.selected = true; return this }
    limit(n: number) { this.limitN = n; return this }
    order(col: string, opts?: { ascending?: boolean }) {
      this.sortBy = { col, asc: opts?.ascending !== false }
      return this
    }

    private rows(): Row[] { return db.tables[this.table] ?? (db.tables[this.table] = []) }

    private matches(row: Row): boolean {
      return this.filters.every((f) => {
        if (f.kind === 'eq') return row[f.col] === f.value
        if (f.kind === 'is') return (row[f.col] ?? null) === f.value
        if (f.kind === 'lt') return isBefore(row[f.col], f.value)
        if (f.kind === 'lte') return row[f.col] === f.value || isBefore(row[f.col], f.value)
        return orMatches(row, String(f.value))
      })
    }

    private run() {
      if (this.writeOrRejected) {
        return { data: null, error: { code: '42703', message: 'column agent_deployments.lease_until does not exist' } }
      }
      const rows = this.rows()
      switch (this.op) {
        case 'select': {
          if (db.selectError) return { data: null, error: db.selectError }
          let out = rows.filter((r) => this.matches(r))
          if (this.sortBy) {
            const { col, asc } = this.sortBy
            out = [...out].sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
          }
          if (this.limitN != null) out = out.slice(0, this.limitN)
          return { data: out, error: null }
        }
        case 'insert': {
          const added = { id: `row-${++db.seq}`, ...(this.payload ?? {}) }
          rows.push(added)
          return { data: this.selected ? [added] : null, error: null }
        }
        case 'update': {
          if (this.table === 'agent_deployments' && db.raceOnClaim) {
            const race = db.raceOnClaim
            db.raceOnClaim = null
            race(rows)
          }
          const hit = rows.filter((r) => this.matches(r))
          for (const r of hit) Object.assign(r, this.payload)
          return { data: this.selected ? hit : null, error: null }
        }
        case 'delete': {
          const hit = rows.filter((r) => this.matches(r))
          db.tables[this.table] = rows.filter((r) => !hit.includes(r))
          return { data: this.selected ? hit : null, error: null }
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
      from: (table: string) => ({
        select: (cols?: string) => new Query(table, 'select').select(cols),
        insert: (payload: Row) => new Query(table, 'insert', payload),
        update: (payload: Row) => new Query(table, 'update', payload),
        delete: () => new Query(table, 'delete')
      })
    })
  }
})

// ---- the run engine, mocked at the seam agentRunner.test.ts owns -----------------

const runner = vi.hoisted(() => ({
  calls: [] as Row[],
  impl: null as ((db: FakeDb, row: Row) => Promise<void>) | null
}))

/** Real value: CODEGEN_TIMEOUT_MS (120s) + 60s. */
const LEASE_MS = 180_000

vi.mock('~~/server/utils/agentRunner', () => ({
  AGENT_LEASE_MS: LEASE_MS,
  executeAgentRun: vi.fn(async (client: FakeDb, row: Row) => {
    runner.calls.push(row)
    if (runner.impl) return runner.impl(client, row)
    // Default stand-in for a happy run: the runner settles everything itself —
    // records the run and advances/releases the row it was handed.
    await client.from('agent_runs').insert({
      agent_id: row.id,
      user_id: row.user_id,
      kind: 'scheduled',
      status: 'ok',
      started_at: new Date().toISOString()
    })
    await client
      .from('agent_deployments')
      .update({
        next_run_at: new Date(Date.now() + 3_600_000).toISOString(),
        attempts: 0,
        manual_requested: false,
        last_status: 'ok',
        lease_until: null
      })
      .eq('id', row.id)
  })
}))

// ---- Nitro auto-import shims -----------------------------------------------------

interface SweepSummary {
  due: number
  ok: number
  failed: number
  skipped: number
  deferred?: number
  error?: string
}

let sweep: () => Promise<SweepSummary>

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  // nitropack's defineTask is identity (it only defaults a missing `run`).
  g.defineTask = (def: unknown) => def
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const task = (await import('~~/server/tasks/agents/tick')).default as unknown as {
    run: () => Promise<{ result: SweepSummary }>
  }
  sweep = async () => (await task.run()).result
})

// ---- fixtures --------------------------------------------------------------------

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const iso = (deltaMs: number) => new Date(Date.now() + deltaMs).toISOString()

let agentSeq = 0

/** The live array for a table — a delete swaps the reference, so always re-read. */
const rowsIn = (table: string): Row[] => (db.tables[table] ??= [])

/** A deployment row; defaults to "due right now, never claimed". */
function deployment(patch: Row = {}): Row {
  const id = `agent-${++agentSeq}`
  const row: Row = {
    id,
    user_id: 'user-1',
    snapshot: { agentId: id, name: 'Scout', cadence: '1h' },
    enabled: true,
    pause_reason: null,
    next_run_at: iso(-MINUTE),
    lease_until: null,
    attempts: 0,
    manual_requested: false,
    last_run_at: null,
    last_status: null,
    last_error: null,
    ...patch
  }
  rowsIn('agent_deployments').push(row)
  return row
}

const ranIds = () => runner.calls.map((r) => r.id)
const claimCalls = () => db.calls.filter((c) => c.table === 'agent_deployments' && c.op === 'update')

beforeEach(() => {
  db.tables.agent_deployments = []
  db.tables.agent_runs = []
  db.tables.agent_signals = []
  db.calls = []
  db.selectError = null
  db.raceOnClaim = null
  db.seq = 0
  runner.calls = []
  runner.impl = null
})

afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------------

describe('agents:tick — what gets claimed', () => {
  it('runs only the deployments that are actually due', async () => {
    // Each excluded row is deliberately OLDER than the two that must run: if its
    // filter went missing it would sort to the front of the batch and displace them.
    deployment({ next_run_at: iso(-5 * MINUTE), lease_until: iso(2 * MINUTE) }) // another worker holds it
    deployment({ next_run_at: iso(-4 * MINUTE), enabled: false }) // paused — never ticks
    const dueNow = deployment({ next_run_at: iso(-2 * MINUTE) })
    const leaseExpired = deployment({ next_run_at: iso(-MINUTE), lease_until: iso(-MINUTE) })

    const summary = await sweep()

    expect(ranIds()).toEqual([dueNow.id, leaseExpired.id])
    expect(summary).toMatchObject({ due: 2, ok: 2, failed: 0, skipped: 0 })
  })

  it('skips a migrated deployment even when it reads as enabled and due', async () => {
    // Migration pauses the source, but `migrated_to` is the durable mark: a widget
    // app runs in this agent's place now, and a legacy run would spend credits on
    // a loop the user no longer sees — whatever a later toggle did to `enabled`.
    const migrated = deployment({ next_run_at: iso(-5 * MINUTE), migrated_to: 'widget-1' })
    const live = deployment({ next_run_at: iso(-MINUTE) })

    const summary = await sweep()

    expect(ranIds()).toEqual([live.id])
    expect(summary).toMatchObject({ due: 1, ok: 1 })
    expect(migrated.attempts).toBe(0)
  })

  it('does not fire a deployment before its slot', async () => {
    const later = deployment({ next_run_at: iso(HOUR) })

    const summary = await sweep()

    expect(summary).toMatchObject({ due: 0, ok: 0 })
    expect(runner.calls).toHaveLength(0)
    expect(later.attempts).toBe(0)
  })

  it('takes the oldest slots first and no more than one batch', async () => {
    // Starvation is the failure mode here: without the ordering a busy account's
    // most overdue agent could be passed over every minute.
    const newest = deployment({ next_run_at: iso(-MINUTE) })
    const oldest = deployment({ next_run_at: iso(-3 * MINUTE) })
    const middle = deployment({ next_run_at: iso(-2 * MINUTE) })

    const summary = await sweep()

    expect(ranIds()).toEqual([oldest.id, middle.id])
    expect(summary.due).toBe(2)
    // The leftover is untouched — still due, unclaimed, for the next minute.
    expect(newest.attempts).toBe(0)
    expect(newest.lease_until).toBeNull()
  })

  it('claims with plain filters and a lease (an or= logic tree on UPDATE is a 42703)', async () => {
    runner.impl = async () => {} // keep the rows in their post-claim state
    const fresh = deployment({ next_run_at: iso(-2 * MINUTE) }) // lease_until null
    const stale = deployment({ next_run_at: iso(-MINUTE), lease_until: iso(-MINUTE) })

    await sweep()

    // The SELECT already told the task which branch of "lease absent or expired"
    // each row satisfied; the claim re-asserts that exact branch as a plain filter.
    expect(claimCalls().map((c) => c.filters.map((f) => `${f.kind}:${f.col}`))).toEqual([
      ['eq:id', 'eq:enabled', 'lte:next_run_at', 'is:lease_until'],
      ['eq:id', 'eq:enabled', 'lte:next_run_at', 'lt:lease_until']
    ])

    for (const row of [fresh, stale]) {
      expect(row.attempts).toBe(1)
      const held = Date.parse(row.lease_until) - Date.now()
      expect(held).toBeGreaterThan(LEASE_MS - 5_000)
      expect(held).toBeLessThanOrEqual(LEASE_MS)
    }
  })

  it('skips a row a racing worker claimed first, instead of paying for it twice', async () => {
    const row = deployment()
    // Between the read and the claim, another sweep takes the lease. The claim's
    // `lease_until is null` filter must then match nothing.
    db.raceOnClaim = (rows) => { rows[0]!.lease_until = iso(LEASE_MS) }

    const summary = await sweep()

    expect(runner.calls).toHaveLength(0)
    expect(summary).toMatchObject({ due: 1, ok: 0, failed: 0, skipped: 0 })
    // A missed claim costs nothing: the winner's attempt is the only one counted.
    expect(row.attempts).toBe(0)
  })

  it('hands the runner the CLAIMED row, so the run is recorded under the right account', async () => {
    const row = deployment({ attempts: 1, user_id: 'user-7' })

    await sweep()

    expect(runner.calls).toHaveLength(1)
    expect(runner.calls[0]).toMatchObject({ id: row.id, user_id: 'user-7' })
    // The attempts value the claim WON, not the stale one read a moment earlier —
    // passing the stale row back would make the attempts cap unreachable.
    expect(runner.calls[0]!.attempts).toBe(2)
    // …and the client it was handed is the live service-role one: the run landed.
    expect(rowsIn('agent_runs')).toHaveLength(1)
    expect(rowsIn('agent_runs')[0]).toMatchObject({ agent_id: row.id, user_id: 'user-7' })
  })
})

describe('agents:tick — failure isolation', () => {
  it('one deployment blowing up does not abort the sweep', async () => {
    const broken = deployment({ next_run_at: iso(-2 * MINUTE) })
    const healthy = deployment({ next_run_at: iso(-MINUTE) })
    runner.impl = async (client, row) => {
      if (row.id === broken.id) throw new Error('worker evicted mid-run')
      await client.from('agent_deployments').update({ attempts: 0, lease_until: null, last_status: 'ok' }).eq('id', row.id)
    }

    const summary = await sweep()

    expect(ranIds()).toEqual([broken.id, healthy.id])
    expect(summary).toMatchObject({ due: 2, ok: 1, failed: 1 })
    // The healthy one settled; the broken one stays LEASED so nothing re-claims it
    // until the lease expires — the attempts cap bounds the retries from there.
    expect(healthy.lease_until).toBeNull()
    expect(Date.parse(broken.lease_until)).toBeGreaterThan(Date.now())
    expect(broken.attempts).toBe(1)
  })

  it('still ages out history after a failed run', async () => {
    deployment()
    rowsIn('agent_runs').push({ id: 'r-old', started_at: iso(-40 * DAY) })
    runner.impl = async () => { throw new Error('boom') }

    await sweep()

    expect(rowsIn('agent_runs')).toHaveLength(0)
  })

  it('reports a listing failure and touches nothing', async () => {
    deployment()
    rowsIn('agent_runs').push({ id: 'r-old', started_at: iso(-40 * DAY) })
    db.selectError = { message: 'PostgREST unreachable' }

    const summary = await sweep()

    expect(summary).toMatchObject({ due: 0, ok: 0, error: 'PostgREST unreachable' })
    expect(runner.calls).toHaveLength(0)
    // Bailing early means no destructive retention pass on a database it can't read.
    expect(rowsIn('agent_runs')).toHaveLength(1)
  })
})

describe('agents:tick — not paying twice for work that cannot succeed', () => {
  it('pauses on credit exhaustion and leaves the paused row alone next minute', async () => {
    const row = deployment()
    // What executeAgentRun does on a 402: record the error run, disable the
    // deployment with pause_reason 'credits', release the lease.
    runner.impl = async (client, target) => {
      await client.from('agent_runs').insert({
        agent_id: target.id,
        user_id: target.user_id,
        status: 'error',
        error: 'insufficient-credits',
        started_at: new Date().toISOString()
      })
      await client
        .from('agent_deployments')
        .update({
          enabled: false,
          pause_reason: 'credits',
          attempts: 0,
          manual_requested: false,
          last_status: 'error',
          last_error: 'insufficient-credits',
          lease_until: null,
          next_run_at: iso(HOUR)
        })
        .eq('id', target.id)
    }

    const first = await sweep()
    expect(first).toMatchObject({ due: 1, ok: 1 })
    expect(row).toMatchObject({ enabled: false, pause_reason: 'credits' })

    // The point of pausing: the sweep must not keep re-running an agent against an
    // empty balance every single minute.
    const second = await sweep()
    expect(second).toMatchObject({ due: 0, ok: 0 })
    expect(runner.calls).toHaveLength(1)
    expect(rowsIn('agent_runs')).toHaveLength(1)
  })

  it('skips a slot forward once the claim keeps dying, without calling the model', async () => {
    const doomed = deployment({ attempts: 2, next_run_at: iso(-2 * MINUTE) })
    const lastChance = deployment({ attempts: 1, next_run_at: iso(-MINUTE) })

    const summary = await sweep()

    // attempts 2 → claim 3 > MAX_ATTEMPTS: give up on this slot rather than burn
    // credits on a minute that has been dying repeatedly.
    expect(ranIds()).toEqual([lastChance.id])
    expect(summary).toMatchObject({ due: 2, ok: 1, skipped: 1, failed: 0 })
    expect(doomed).toMatchObject({ attempts: 0, manual_requested: false, lease_until: null, last_status: 'error' })
    expect(String(doomed.last_error)).toMatch(/interrupted/i)
    const pushedTo = Date.parse(doomed.next_run_at) - Date.now()
    expect(pushedTo).toBeGreaterThan(55 * MINUTE)
    expect(pushedTo).toBeLessThan(65 * MINUTE)
  })

  it('defers work it cannot finish rather than claiming it', async () => {
    const first = deployment({ next_run_at: iso(-2 * MINUTE) })
    const second = deployment({ next_run_at: iso(-MINUTE) })
    vi.useFakeTimers()
    // The first run eats the whole sweep budget (SWEEP_BUDGET_MS = 150s).
    runner.impl = async () => { vi.setSystemTime(new Date(Date.now() + 151_000)) }

    const summary = await sweep()

    expect(ranIds()).toEqual([first.id])
    expect(summary).toMatchObject({ due: 2, ok: 1, deferred: 1 })
    // Deferred means NOT CLAIMED: an abandoned claim still costs an attempt, and
    // MAX_ATTEMPTS of those would skip a slot the model was never called for.
    expect(second.attempts).toBe(0)
    expect(second.lease_until).toBeNull()
  })
})

describe('agents:tick — retention', () => {
  it('ages out run history and signals on their own windows', async () => {
    rowsIn('agent_runs').push(
      { id: 'r-ancient', started_at: iso(-40 * DAY) },
      { id: 'r-old', started_at: iso(-10 * DAY) },
      { id: 'r-fresh', started_at: iso(-DAY) }
    )
    rowsIn('agent_signals').push(
      { id: 's-old', created_at: iso(-10 * DAY) },
      { id: 's-fresh', created_at: iso(-DAY) }
    )

    // Retention is best-effort work every sweep does, due rows or not.
    const summary = await sweep()
    expect(summary.due).toBe(0)

    // Runs keep 30 days, signals only 7 — a 10-day-old row belongs to exactly one
    // of those answers, which is what makes swapped windows visible here.
    expect(rowsIn('agent_runs').map((r) => r.id)).toEqual(['r-old', 'r-fresh'])
    expect(rowsIn('agent_signals').map((r) => r.id)).toEqual(['s-fresh'])
  })
})
