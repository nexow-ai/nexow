// @vitest-environment node
//
// The two cron sweeps that nobody watches: `billing:sweep` (every ~5 min) and
// `bots:tick` (every minute). Both run unattended on a Cloudflare scheduled
// invocation, so a regression here is silent — the failure mode is money quietly
// stuck in `held`, or a fleet of bots that stops firing, and no request ever 500s
// to tell anyone.
//
// Same harness as test/server/vault.test.ts and test/server/devices.test.ts: Nitro
// auto-imports on globalThis (`defineTask` here), and `serviceRoleClient` replaced
// with an in-memory stand-in for PostgREST. The stand-in also implements
// `release_stale_holds` and `expire_lots` the way 0018_credits.sql does (settle from
// pending / refund otherwise; burn lots in priority order), so the sweep can be
// exercised as the reconciler it is instead of as two mock calls.
//
// What these protect:
//
//   * the money-leak closure — a crashed generation that DID complete is collected
//     from pending_actual, one that never completed is refunded, and lapsed lots
//     actually shrink the balance;
//   * idempotence — the sweep fires again five minutes later over the same rows and
//     must move no money the second time;
//   * job isolation — one failing RPC (or one failing read) must not cost the other
//     two jobs, and must never throw out of the scheduled invocation;
//   * the drift check stays a REPORT: it flags a mismatch, refuses to cry wolf on a
//     capped sample, and never writes;
//   * bots:tick selects only enabled + due bots, oldest first, bounded, and isolates
//     a bot that blows up. `runAndPersistBot` is mocked — test/server/botRunner.test.ts
//     owns what one bot run does.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

// ---- in-memory database -------------------------------------------------------

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  tables: {
    credit_accounts: [] as Row[],
    credit_lots: [] as Row[],
    credit_holds: [] as Row[],
    bots: [] as Row[]
  } as Record<string, Row[]>,
  /** Every operation the task issued, as `op:table` / `rpc:name` — the sweep's
   *  invariant job is read-only, and this is how a stray write gets caught. */
  ops: [] as string[],
  /** The logical `now` the stored procedures compare against (they default to now()). */
  now: '',
  /** fn → message: the RPC answers `{ error }` (a PostgREST-level failure). */
  rpcError: {} as Record<string, string>,
  /** table → message: the read answers `{ error }` without throwing. */
  readError: {} as Record<string, string>,
  /** table → message: the read rejects (transport-level failure). */
  readThrow: {} as Record<string, string>
}))

const runBot = vi.hoisted(() =>
  vi.fn(async (_client: unknown, _row: Record<string, unknown>, _now: number) => ({
    outcome: { status: 'ok' }
  }))
)

vi.mock('~~/server/utils/botRunner', () => ({ runAndPersistBot: runBot }))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { kind: 'eq' | 'gt' | 'lte'; col: string; value: unknown }

  /** A thenable query builder covering the subset of PostgREST these tasks use. */
  class Query {
    private filters: Filter[] = []
    private limitN: number | null = null
    private sortBy: { col: string; asc: boolean } | null = null

    constructor(private table: string, private op: string) {}

    eq(col: string, value: unknown) { this.filters.push({ kind: 'eq', col, value }); return this }
    gt(col: string, value: unknown) { this.filters.push({ kind: 'gt', col, value }); return this }
    lte(col: string, value: unknown) { this.filters.push({ kind: 'lte', col, value }); return this }
    limit(n: number) { this.limitN = n; return this }
    order(col: string, opts?: { ascending?: boolean }) {
      this.sortBy = { col, asc: opts?.ascending !== false }
      return this
    }

    private matches(row: Row): boolean {
      return this.filters.every((f) => {
        if (f.kind === 'eq') return row[f.col] === f.value
        if (f.kind === 'gt') return Number(row[f.col]) > Number(f.value)
        return String(row[f.col]) <= String(f.value)
      })
    }

    private run() {
      db.ops.push(`${this.op}:${this.table}`)
      const thrown = db.readThrow[this.table]
      if (thrown) throw new Error(thrown)
      const failed = db.readError[this.table]
      if (failed) return { data: null, error: { message: failed } }
      // Only reads are modelled: these tasks never write through the builder, and a
      // write that appeared would surface in db.ops (see the read-only assertions).
      if (this.op !== 'select') return { data: null, error: null }

      let out = (db.tables[this.table] ?? []).filter((r) => this.matches(r))
      if (this.sortBy) {
        const { col, asc } = this.sortBy
        out = [...out].sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
      }
      if (this.limitN != null) out = out.slice(0, this.limitN)
      return { data: out, error: null }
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

  const accountOf = (userId: string) => db.tables.credit_accounts?.find((a) => a.user_id === userId)
  const lotsOf = (userId: string) => (db.tables.credit_lots ?? []).filter((l) => l.user_id === userId)

  /** _burn_lots: decrement `remaining` across the user's live lots in burn order. */
  const burnLots = (userId: string, amount: number, now: string) => {
    let left = amount
    const live = lotsOf(userId)
      .filter((l) => l.remaining > 0 && (l.expires_at == null || l.expires_at > now))
      .sort((a, b) => a.priority - b.priority)
    for (const lot of live) {
      if (left <= 0) break
      const take = Math.min(left, lot.remaining)
      lot.remaining -= take
      left -= take
    }
  }

  /** release_stale_holds: settle holds that recorded a pending actual, refund the rest. */
  const releaseStaleHolds = (now: string) => {
    let resolved = 0
    for (const hold of db.tables.credit_holds ?? []) {
      if (hold.status !== 'active' || String(hold.expires_at) > now) continue
      const acc = accountOf(hold.user_id)
      if (!acc) continue
      if (hold.pending_actual != null) {
        const charge = Math.min(hold.pending_actual, hold.amount)
        acc.held -= hold.amount
        acc.balance -= charge
        hold.status = 'settled'
        hold.settled_amount = charge
        burnLots(hold.user_id, charge, now)
      } else {
        acc.held -= hold.amount
        hold.status = 'released'
        hold.settled_amount = 0
      }
      resolved++
    }
    return resolved
  }

  /** expire_lots: zero lapsed lots and decrement the balance, up to what is free. */
  const expireLots = (now: string) => {
    const lapsed = (l: Row) => l.remaining > 0 && l.expires_at != null && String(l.expires_at) <= now
    const users = [...new Set((db.tables.credit_lots ?? []).filter(lapsed).map((l) => l.user_id as string))]
    let touched = 0
    for (const userId of users) {
      const acc = accountOf(userId)
      if (!acc) continue
      let free = acc.balance - acc.held
      if (free <= 0) continue
      for (const lot of lotsOf(userId).filter(lapsed).sort((a, b) => String(a.expires_at).localeCompare(String(b.expires_at)))) {
        if (free <= 0) break
        const take = Math.min(lot.remaining, free)
        lot.remaining -= take
        acc.balance -= take
        free -= take
      }
      touched++
    }
    return touched
  }

  return {
    serviceRoleClient: () => ({
      rpc: async (fn: string) => {
        db.ops.push(`rpc:${fn}`)
        const failed = db.rpcError[fn]
        if (failed) return { data: null, error: { message: failed } }
        if (fn === 'release_stale_holds') return { data: releaseStaleHolds(db.now), error: null }
        if (fn === 'expire_lots') return { data: expireLots(db.now), error: null }
        throw new Error(`unexpected rpc ${fn}`)
      },
      from: (table: string) => ({
        select: () => new Query(table, 'select'),
        insert: () => new Query(table, 'insert'),
        update: () => new Query(table, 'update'),
        upsert: () => new Query(table, 'upsert'),
        delete: () => new Query(table, 'delete')
      })
    })
  }
})

// ---- Nitro auto-import shims ---------------------------------------------------

interface Invariant {
  balance: number
  held: number
  lotRemaining: number
  holdAmount: number
  balanceDrift: number
  heldDrift: number
  capped: boolean
}
interface SweepSummary {
  holdsResolved?: number
  lotsExpired?: number
  invariant?: Invariant
  errors?: string[]
}
interface TickSummary {
  due: number
  ok: number
  failed: number
  error?: string
}
interface Task<T> {
  meta: { name: string }
  run: () => Promise<{ result: T }>
}

let billingSweep: Task<SweepSummary>
let botsTick: Task<TickSummary>

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineTask = (def: unknown) => def
  billingSweep = (await import('~~/server/tasks/billing/sweep')).default as unknown as Task<SweepSummary>
  botsTick = (await import('~~/server/tasks/bots/tick')).default as unknown as Task<TickSummary>
})

// Mirrors INVARIANT_CAP in server/tasks/billing/sweep.ts.
const INVARIANT_CAP = 20_000

const NOW = '2026-07-30T12:00:00.000Z'
const PAST = '2026-07-30T11:00:00.000Z'
const FUTURE = '2026-07-30T13:00:00.000Z'

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  for (const key of Object.keys(db.tables)) db.tables[key] = []
  db.ops = []
  db.now = NOW
  db.rpcError = {}
  db.readError = {}
  db.readThrow = {}
  runBot.mockReset()
  runBot.mockResolvedValue({ outcome: { status: 'ok' } })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  warn.mockRestore()
})

// ---- seeding -------------------------------------------------------------------

function seedAccount(userId: string, balance: number, held: number) {
  db.tables.credit_accounts!.push({ user_id: userId, balance, held })
}

function seedLot(id: string, userId: string, remaining: number, expiresAt: string | null, priority = 10) {
  db.tables.credit_lots!.push({ id, user_id: userId, remaining, expires_at: expiresAt, priority })
}

function seedHold(
  id: string,
  userId: string,
  amount: number,
  opts: { status?: string; expiresAt?: string; pendingActual?: number | null } = {}
) {
  db.tables.credit_holds!.push({
    id,
    user_id: userId,
    amount,
    status: opts.status ?? 'active',
    expires_at: opts.expiresAt ?? FUTURE,
    pending_actual: opts.pendingActual ?? null,
    settled_amount: null
  })
}

const writes = () => db.ops.filter((op) => !op.startsWith('select:') && !op.startsWith('rpc:'))
const lot = (id: string) => db.tables.credit_lots!.find((l) => l.id === id)!
const hold = (id: string) => db.tables.credit_holds!.find((h) => h.id === id)!
const account = (userId: string) => db.tables.credit_accounts!.find((a) => a.user_id === userId)!

// ---------------------------------------------------------------------------

describe('billing:sweep — reconciliation', () => {
  /** A user whose routes crashed twice: once after the generation completed (a
   *  pending actual was recorded), once before it did. Plus a lot past its period. */
  function seedCrashedUser() {
    seedAccount('u1', 1000, 200)
    seedLot('live', 'u1', 700, FUTURE, 10)
    seedLot('lapsed', 'u1', 300, PAST, 20)
    seedHold('completed', 'u1', 120, { expiresAt: PAST, pendingActual: 50 })
    seedHold('crashed', 'u1', 80, { expiresAt: PAST })
  }

  it('collects the completed generation, refunds the crashed one and expires the lapsed lot', async () => {
    seedCrashedUser()
    const { result } = await billingSweep.run()

    expect(result.holdsResolved).toBe(2)
    expect(result.lotsExpired).toBe(1)
    expect(result.errors).toBeUndefined()

    // A generation that finished is charged for — never silently refunded…
    expect(hold('completed')).toMatchObject({ status: 'settled', settled_amount: 50 })
    // …and one that never finished doesn't hold the user's credits forever.
    expect(hold('crashed')).toMatchObject({ status: 'released', settled_amount: 0 })
    expect(account('u1').held).toBe(0)

    // 1000 − 50 charged − 300 expired.
    expect(account('u1').balance).toBe(650)
    expect(lot('live').remaining).toBe(650)
    expect(lot('lapsed').remaining).toBe(0)

    // And the ledger it just repaired reconciles — reported from AFTER the two jobs.
    expect(result.invariant).toEqual({
      balance: 650,
      held: 0,
      lotRemaining: 650,
      holdAmount: 0,
      balanceDrift: 0,
      heldDrift: 0,
      capped: false
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it('moves no money on the next run five minutes later', async () => {
    seedCrashedUser()
    const first = await billingSweep.run()
    const settled = { ...account('u1') }

    db.ops = []
    const second = await billingSweep.run()

    // Nothing left to reconcile — and crucially no second refund or second charge.
    expect(second.result.holdsResolved).toBe(0)
    expect(second.result.lotsExpired).toBe(0)
    expect(account('u1')).toEqual(settled)
    expect(hold('completed').settled_amount).toBe(50)
    expect(second.result.invariant).toEqual(first.result.invariant)
    expect(writes()).toEqual([])
  })

  it('finishes the other two jobs when one fails, and reports every failure', async () => {
    seedAccount('u1', 100, 0)
    seedLot('lapsed', 'u1', 100, PAST)
    db.rpcError.release_stale_holds = 'deadlock detected'
    db.readThrow.credit_lots = 'fetch failed'

    // A scheduled invocation that throws is a sweep that silently stopped running.
    const { result } = await billingSweep.run()

    expect(result.holdsResolved).toBeUndefined()
    expect(result.lotsExpired).toBe(1) // job 2 still did its work
    expect(result.invariant).toBeUndefined()
    expect(result.errors).toEqual([
      'release_stale_holds: deadlock detected',
      'invariant: fetch failed'
    ])
  })
})

describe('billing:sweep — drift check', () => {
  it('flags denormalisation drift loudly and refuses to correct it', async () => {
    // balance says 1000, the lots only account for 900: a partial write somewhere.
    seedAccount('u1', 1000, 300)
    seedLot('l1', 'u1', 900, FUTURE)
    seedHold('h1', 'u1', 300)

    const { result } = await billingSweep.run()

    expect(result.invariant).toMatchObject({ balance: 1000, lotRemaining: 900, balanceDrift: 100, heldDrift: 0, capped: false })
    expect(warn).toHaveBeenCalledWith(
      '[billing:sweep] INVARIANT DRIFT',
      expect.objectContaining({ balance: 1000, lotRemaining: 900, balanceDrift: 100, heldDrift: 0 })
    )

    // Corrective action is a human decision: the sweep only ever reads here.
    expect(writes()).toEqual([])
    expect(account('u1')).toEqual({ user_id: 'u1', balance: 1000, held: 300 })
    expect(lot('l1').remaining).toBe(900)
  })

  it('counts only live rows — a settled hold is not drift', async () => {
    seedAccount('u1', 500, 200)
    seedLot('l1', 'u1', 500, FUTURE)
    seedHold('open', 'u1', 200)
    // Money already collected / refunded: still on the books, must not be re-counted.
    seedHold('done', 'u1', 900, { status: 'settled' })
    seedHold('refunded', 'u1', 400, { status: 'released' })

    const { result } = await billingSweep.run()

    expect(result.invariant).toMatchObject({ held: 200, holdAmount: 200, heldDrift: 0, balanceDrift: 0 })
    expect(warn).not.toHaveBeenCalled()
  })

  it('does not cry wolf when the sample hit its cap', async () => {
    // A partial sum is not evidence of drift — flag the sample instead.
    seedAccount('u1', 0, 0)
    for (let i = 0; i < INVARIANT_CAP; i++) seedHold(`h${i}`, 'u1', 1)

    const { result } = await billingSweep.run()

    expect(result.invariant?.capped).toBe(true)
    expect(result.invariant?.heldDrift).toBe(-INVARIANT_CAP)
    expect(warn).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------

describe('bots:tick', () => {
  const NOW_MS = Date.parse(NOW)
  const at = (offsetMs: number) => new Date(NOW_MS + offsetMs).toISOString()

  function seedBot(id: string, nextRunAt: string, enabled = true) {
    db.tables.bots!.push({
      id,
      user_id: 'user-1',
      enabled,
      next_run_at: nextRunAt,
      schedule: '15m',
      spec: {},
      state: {},
      delivery: ['bus']
    })
  }

  const ranIds = () => runBot.mock.calls.map((call) => call[1].id as string)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW_MS)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs the due, enabled bots — oldest first — and nothing else', async () => {
    seedBot('recent', at(-60_000))
    seedBot('overdue', at(-15 * 60_000))
    seedBot('exactly-now', at(0))
    seedBot('not-yet', at(60_000))
    seedBot('paused', at(-60 * 60_000), false)

    const { result } = await botsTick.run()

    // A 15m bot only fires every 15m because of next_run_at; a paused one never does.
    expect(ranIds()).toEqual(['overdue', 'recent', 'exactly-now'])
    expect(result).toEqual({ due: 3, ok: 3, failed: 0 })
    // Each bot is run with the sweep's logical timestamp.
    expect(runBot).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'overdue' }), NOW_MS)
  })

  it('does nothing at all when no bot is due', async () => {
    seedBot('not-yet', at(60_000))
    seedBot('paused', at(-60_000), false)

    const { result } = await botsTick.run()

    expect(runBot).not.toHaveBeenCalled()
    expect(result).toEqual({ due: 0, ok: 0, failed: 0 })
  })

  it('isolates a bot that throws — the rest of the fleet still runs', async () => {
    seedBot('a', at(-3 * 60_000))
    seedBot('boom', at(-2 * 60_000))
    seedBot('c', at(-60_000))
    runBot.mockImplementation(async (_client, row) => {
      if (row.id === 'boom') throw new Error('insert into bot_runs failed')
      return { outcome: { status: 'ok' } }
    })

    const { result } = await botsTick.run()

    expect(ranIds()).toEqual(['a', 'boom', 'c'])
    expect(result).toEqual({ due: 3, ok: 2, failed: 1 })
  })

  it('counts a bot whose processor errored as failed, not as a sweep failure', async () => {
    seedBot('broken', at(-60_000))
    seedBot('healthy', at(-30_000))
    runBot.mockImplementation(async (_client, row) => ({
      outcome: { status: row.id === 'broken' ? 'error' : 'ok' }
    }))

    const { result } = await botsTick.run()

    expect(result).toEqual({ due: 2, ok: 1, failed: 1 })
  })

  it('bounds one sweep, leaving the overflow due for the next minute', async () => {
    // 60 due bots, oldest first: the batch cap must hold or a backlog blows the
    // scheduled invocation's CPU budget.
    for (let i = 0; i < 60; i++) seedBot(`bot-${String(i).padStart(2, '0')}`, at(-(60 - i) * 60_000))

    const { result } = await botsTick.run()

    expect(result).toEqual({ due: 50, ok: 50, failed: 0 })
    expect(ranIds()).toHaveLength(50)
    expect(ranIds()[0]).toBe('bot-00')
    expect(ranIds()).not.toContain('bot-50')
  })

  it('reports a failed read instead of throwing out of the scheduled invocation', async () => {
    seedBot('a', at(-60_000))
    db.readError.bots = 'statement timeout'

    const { result } = await botsTick.run()

    expect(result).toEqual({ due: 0, ok: 0, failed: 0, error: 'statement timeout' })
    expect(runBot).not.toHaveBeenCalled()
  })
})
