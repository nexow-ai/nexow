// @vitest-environment node
//
// The bots sweep: server/tasks/bots/tick.ts. It fires unattended every minute and,
// until the claim landed, it was the one sweep that ran whatever the SELECT handed
// it — so a sweep whose fetches straddled the minute boundary was still running
// when the next cron fired and both invocations ran the same bots. Duplicate
// webhook POSTs, duplicate rows in the user's own database, duplicate pushes, and a
// processor state advanced twice from a single input.
//
// What these tests protect:
//
//   * only DUE work is claimed — enabled, next_run_at reached, lease absent or
//     expired — oldest slot first;
//   * the claim is real mutual exclusion: a bot another worker took between the
//     read and the claim is skipped, not run twice — and the claim uses PLAIN
//     filters, because PostgREST answers an `or=` logic tree on UPDATE with 42703
//     and would silently claim nothing forever (this is exactly how the
//     widgets:build claim died in production);
//   * one bot blowing up does not abort the sweep;
//   * the attempts cap skips a chronically dying slot forward, and the wall-clock
//     budget refuses to CLAIM work it cannot finish;
//   * retention prunes run history and signals on their own windows.
//
// claimBot is NOT mocked — it is the thing under test. Only runAndPersistBot (whose
// effects test/server/botRunner.test.ts owns) is stubbed at the seam.
//
// Harness: the house in-memory PostgREST stand-in, with Nitro's `defineTask` added
// to the auto-import shims.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

type Row = Record<string, any>

interface RecordedCall {
  table: string
  op: 'select' | 'insert' | 'update' | 'delete'
  payload?: Row
  filters: { kind: string, col: string, value: unknown }[]
}

// ---- in-memory database ---------------------------------------------------------

const db = vi.hoisted(() => ({
  tables: {
    bots: [] as Row[],
    bot_runs: [] as Row[],
    bot_signals: [] as Row[]
  } as Record<string, Row[]>,
  calls: [] as RecordedCall[],
  selectError: null as { code?: string, message: string } | null,
  /** Fires once, right before the first bots UPDATE: a racing sweep. */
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
        return { data: null, error: { code: '42703', message: 'column bots.lease_until does not exist' } }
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
          if (this.table === 'bots' && db.raceOnClaim) {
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

// ---- the run engine, mocked at the seam botRunner.test.ts owns -------------------
//
// Everything ELSE in botRunner — claimBot above all — is loaded for real: the claim
// is what these tests exist to check. botRuntime is stubbed because importing it
// for real drags in every keyless venue provider, and nothing here executes a spec.

vi.mock('~~/server/utils/botRuntime', () => ({ executeBot: vi.fn() }))
vi.mock('pg', () => ({ Client: class {}, default: { Client: class {} } }))

const runner = vi.hoisted(() => ({
  calls: [] as Row[],
  /** The logical timestamp each run was given. */
  nowPassed: [] as number[],
  impl: null as ((db: any, row: Row) => Promise<unknown>) | null
}))

vi.mock('~~/server/utils/botRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/botRunner')>()),
  runAndPersistBot: vi.fn(async (client: any, row: Row, now: number) => {
    runner.calls.push(row)
    runner.nowPassed.push(now)
    if (runner.impl) return runner.impl(client, row)
    // Stand-in for a healthy run: the runner settles everything itself — records
    // the run and advances/releases the row it was handed.
    await client.from('bot_runs').insert({ bot_id: row.id, user_id: row.user_id, status: 'ok' })
    await client
      .from('bots')
      .update({
        next_run_at: new Date(Date.now() + 900_000).toISOString(),
        attempts: 0,
        lease_until: null,
        consecutive_failures: 0,
        last_status: 'ok'
      })
      .eq('id', row.id)
    return { outcome: { status: 'ok' }, runId: 'run-1', durationMs: 5, logs: [], consecutiveFailures: 0, autoPaused: false }
  })
}))

// ---- Nitro auto-import shims ----------------------------------------------------

interface SweepSummary {
  due: number
  ok: number
  failed: number
  raced: number
  stuck: number
  deferred?: number
  paused?: number
  error?: string
}

let sweep: () => Promise<SweepSummary>

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineTask = (def: unknown) => def
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const task = (await import('~~/server/tasks/bots/tick')).default as unknown as {
    run: () => Promise<{ result: SweepSummary }>
  }
  sweep = async () => (await task.run()).result
})

// ---- fixtures -------------------------------------------------------------------

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** BOT_LEASE_MS in server/utils/botRunner.ts. */
const LEASE_MS = 90_000

const iso = (deltaMs: number) => new Date(Date.now() + deltaMs).toISOString()

let botSeq = 0

const rowsIn = (table: string): Row[] => (db.tables[table] ??= [])

/** A bot row; defaults to "due right now, never claimed". */
function bot(patch: Row = {}): Row {
  const row: Row = {
    id: `bot-${++botSeq}`,
    user_id: 'user-1',
    title: 'BTC watch',
    spec: {},
    state: {},
    schedule: '15m',
    delivery: ['notify'],
    enabled: true,
    pause_reason: null,
    next_run_at: iso(-MINUTE),
    lease_until: null,
    attempts: 0,
    consecutive_failures: 0,
    last_status: null,
    last_error: null,
    ...patch
  }
  rowsIn('bots').push(row)
  return row
}

const ranIds = () => runner.calls.map((r) => r.id)

beforeEach(() => {
  db.tables.bots = []
  db.tables.bot_runs = []
  db.tables.bot_signals = []
  db.calls = []
  db.selectError = null
  db.raceOnClaim = null
  db.seq = 0
  runner.calls = []
  runner.nowPassed = []
  runner.impl = null
})

afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------------

describe('bots:tick — what gets claimed', () => {
  it('runs only the bots that are actually due', async () => {
    // Each excluded row is deliberately OLDER than the two that must run: if its
    // filter went missing it would sort to the front of the batch.
    bot({ next_run_at: iso(-5 * MINUTE), lease_until: iso(2 * MINUTE) }) // another worker holds it
    bot({ next_run_at: iso(-4 * MINUTE), enabled: false }) // paused — never ticks
    const dueNow = bot({ next_run_at: iso(-2 * MINUTE) })
    const leaseExpired = bot({ next_run_at: iso(-MINUTE), lease_until: iso(-MINUTE) })

    const summary = await sweep()

    expect(ranIds()).toEqual([dueNow.id, leaseExpired.id])
    expect(summary).toMatchObject({ due: 2, ok: 2, failed: 0, raced: 0, stuck: 0 })
  })

  it('leaves an auto-paused bot alone until the user resumes it', async () => {
    // The whole point of the auto-pause is that the sweep stops spending on it.
    const paused = bot({ enabled: false, pause_reason: 'failing', consecutive_failures: 10 })

    const summary = await sweep()

    expect(runner.calls).toHaveLength(0)
    expect(summary.due).toBe(0)
    expect(paused.attempts).toBe(0)
  })

  it('skips a migrated bot even when it reads as enabled and due', async () => {
    // Migration pauses the source, but `migrated_to` is the durable mark: a widget
    // app now runs in this bot's place, and ticking the legacy row too would
    // deliver every signal twice — whatever a later toggle did to `enabled`.
    const migrated = bot({ next_run_at: iso(-5 * MINUTE), migrated_to: 'widget-1' })
    const live = bot({ next_run_at: iso(-MINUTE) })

    const summary = await sweep()

    expect(ranIds()).toEqual([live.id])
    expect(summary).toMatchObject({ due: 1, ok: 1 })
    expect(migrated.attempts).toBe(0)
  })

  it('does not fire a bot before its slot', async () => {
    const later = bot({ next_run_at: iso(HOUR) })

    const summary = await sweep()

    expect(summary).toMatchObject({ due: 0, ok: 0 })
    expect(runner.calls).toHaveLength(0)
    expect(later.attempts).toBe(0)
  })

  it('takes the oldest slots first', async () => {
    // Starvation is the failure mode: without the ordering, a busy account's most
    // overdue bot could be passed over every minute.
    bot({ next_run_at: iso(-MINUTE) })
    const oldest = bot({ next_run_at: iso(-3 * MINUTE) })
    const middle = bot({ next_run_at: iso(-2 * MINUTE) })

    await sweep()

    expect(ranIds().slice(0, 2)).toEqual([oldest.id, middle.id])
  })

  it('bounds one sweep, leaving the overflow due for the next minute', async () => {
    // A backlog must not blow the scheduled invocation's budget. Oldest first, so
    // the overflow is the least overdue — nothing starves.
    for (let i = 0; i < 60; i++) bot({ next_run_at: iso(-(60 - i) * MINUTE) })

    const summary = await sweep()

    expect(summary).toMatchObject({ due: 50, ok: 50, failed: 0 })
    expect(ranIds()).toHaveLength(50)
  })

  it('runs each bot at the wall clock, not at some fixed instant', async () => {
    // The logical `now` reaches every processor's edge-trigger comparison and the
    // schedule pointer it writes back; a frozen one makes both meaningless.
    bot()
    await sweep()
    expect(runner.nowPassed).toHaveLength(1)
    expect(Math.abs(runner.nowPassed[0]! - Date.now())).toBeLessThan(10_000)
  })

  it('claims with plain filters and a lease (an or= logic tree on UPDATE is a 42703)', async () => {
    runner.impl = async () => ({ outcome: { status: 'ok' }, autoPaused: false }) // keep the post-claim state
    const fresh = bot({ next_run_at: iso(-2 * MINUTE) }) // lease_until null
    const stale = bot({ next_run_at: iso(-MINUTE), lease_until: iso(-MINUTE) })

    await sweep()

    // If the claim built an `or=` tree, the harness would answer 42703 and NOTHING
    // would ever run — the exact production failure this mirrors.
    expect(ranIds()).toEqual([fresh.id, stale.id])
    for (const row of [fresh, stale]) {
      expect(row.attempts).toBe(1)
      const held = Date.parse(row.lease_until) - Date.now()
      expect(held).toBeGreaterThan(LEASE_MS - 5_000)
      expect(held).toBeLessThanOrEqual(LEASE_MS)
    }
  })

  it('skips a bot a racing sweep claimed first, instead of running it twice', async () => {
    const row = bot()
    // Between the read and the claim, the previous minute's sweep takes the lease.
    // The claim's `lease_until is null` filter must then match nothing.
    db.raceOnClaim = (rows) => { rows[0]!.lease_until = iso(LEASE_MS) }

    const summary = await sweep()

    expect(runner.calls).toHaveLength(0)
    expect(summary).toMatchObject({ due: 1, ok: 0, raced: 1 })
    // The winner's claim is the only one counted.
    expect(row.attempts).toBe(0)
  })

  it('keeps sweeping when one bot blows up', async () => {
    const first = bot({ next_run_at: iso(-2 * MINUTE) })
    const second = bot({ next_run_at: iso(-MINUTE) })
    runner.impl = async (_client, row) => {
      if (row.id === first.id) throw new Error('state write failed')
      return { outcome: { status: 'ok' }, autoPaused: false }
    }

    const summary = await sweep()

    expect(ranIds()).toEqual([first.id, second.id])
    expect(summary).toMatchObject({ due: 2, ok: 1, failed: 1 })
    // The dead claim stays leased — the lease expiring is what schedules the retry.
    expect(first.lease_until).not.toBeNull()
  })

  it('counts an auto-pause the runner performed', async () => {
    bot()
    runner.impl = async () => ({ outcome: { status: 'error' }, autoPaused: true })

    expect(await sweep()).toMatchObject({ failed: 1, paused: 1 })
  })

  it('reports a listing failure instead of pretending the fleet was idle', async () => {
    bot()
    db.selectError = { message: 'PostgREST down' }

    expect(await sweep()).toMatchObject({ due: 0, error: 'PostgREST down' })
    expect(runner.calls).toHaveLength(0)
  })

  it('stops rather than running bots it cannot settle when the schema is behind', async () => {
    // Deploy-order hazard: the code ships, migration 0112 hasn't been applied, and
    // the lease filter 42703s. Running anyway would be worse than stopping — every
    // settle write would fail on the same missing columns, so next_run_at would
    // never advance and each due bot would re-run, and RE-DELIVER, every minute.
    bot()
    db.selectError = { code: '42703', message: 'column bots.lease_until does not exist' }

    const summary = await sweep()

    expect(runner.calls).toHaveLength(0)
    expect(summary.error).toContain('lease_until')
  })
})

describe('bots:tick — bots that keep dying', () => {
  it('skips a chronically interrupted slot forward instead of re-claiming it forever', async () => {
    // Three claims already died without settling (Worker evictions). The fourth
    // must not run: it pushes the slot forward and resets, so the bot stops eating
    // a place in every single sweep.
    const row = bot({ attempts: 3 })

    const summary = await sweep()

    expect(runner.calls).toHaveLength(0)
    expect(summary).toMatchObject({ due: 1, stuck: 1 })
    expect(row.attempts).toBe(0)
    expect(row.lease_until).toBeNull()
    expect(row.last_error).toContain('interrupted')
    // Skipped by its own cadence, floored at 10m — a 15m bot waits 15m.
    const skipped = Date.parse(row.next_run_at) - Date.now()
    expect(skipped).toBeGreaterThan(14 * MINUTE)
    expect(skipped).toBeLessThanOrEqual(15 * MINUTE + 1_000)
  })

  it('floors the skip for a fast bot so it is not evicted again a minute later', async () => {
    const row = bot({ attempts: 3, schedule: '1m' })

    await sweep()

    const skipped = Date.parse(row.next_run_at) - Date.now()
    expect(skipped).toBeGreaterThan(9 * MINUTE)
  })

  it('defers work it cannot finish rather than claiming it', async () => {
    const first = bot({ next_run_at: iso(-2 * MINUTE) })
    const second = bot({ next_run_at: iso(-MINUTE) })
    vi.useFakeTimers()
    // The first run eats the whole sweep budget (SWEEP_BUDGET_MS = 150s).
    runner.impl = async () => {
      vi.setSystemTime(new Date(Date.now() + 151_000))
      return { outcome: { status: 'ok' }, autoPaused: false }
    }

    const summary = await sweep()

    expect(ranIds()).toEqual([first.id])
    expect(summary).toMatchObject({ due: 2, ok: 1, deferred: 1 })
    // Deferred means NOT CLAIMED: an abandoned claim still costs an attempt.
    expect(second.attempts).toBe(0)
    expect(second.lease_until).toBeNull()
  })
})

describe('bots:tick — retention', () => {
  it('ages out run history and signals on their own windows', async () => {
    // bot_runs grows at (bots × runs/day) forever and nothing ever pruned it.
    rowsIn('bot_runs').push(
      { id: 'r-ancient', started_at: iso(-40 * DAY) },
      { id: 'r-old', started_at: iso(-10 * DAY) },
      { id: 'r-fresh', started_at: iso(-DAY) }
    )
    rowsIn('bot_signals').push(
      { id: 's-old', created_at: iso(-10 * DAY) },
      { id: 's-fresh', created_at: iso(-DAY) }
    )

    // Retention is best-effort work every sweep does, due rows or not.
    const summary = await sweep()
    expect(summary.due).toBe(0)

    // Runs keep 30 days, signals only 7 — a 10-day-old row belongs to exactly one
    // of those answers, which is what makes swapped windows visible here.
    expect(rowsIn('bot_runs').map((r) => r.id)).toEqual(['r-old', 'r-fresh'])
    expect(rowsIn('bot_signals').map((r) => r.id)).toEqual(['s-fresh'])
  })
})
