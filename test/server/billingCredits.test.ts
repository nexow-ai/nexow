// @vitest-environment node
//
// The prepaid credit ledger's HTTP surface — server/api/billing/{fulfill-credits,
// reconcile-credits, balance, transactions}. Same harness shape as
// test/server/devices.test.ts: Nitro auto-imports on globalThis, `#supabase/server`
// mocked for auth, the Supabase clients replaced by an in-memory PostgREST stand-in,
// and `getStripe` replaced by a fake Stripe whose sessions/customers each test seeds.
//
// `grant_credits` is modelled on the real plpgsql function in
// supabase/migrations/0018_credits.sql — idempotent on the idempotency key, lot +
// balance + ledger written together — because that idempotency IS half of what is under
// test here: a stand-in that always granted would make every replay case pass.
//
// This is the only path where a Stripe object turns into spendable balance, so what these
// tests protect is the behaviour that costs real money when it breaks:
//
//   * one payment grants once. The client POLLS fulfill-credits until it reports
//     fulfilled, so a replayed session id must never mint a second lot, a second ledger
//     line or a second row in the user's billing history;
//   * a session is honoured only when Stripe says it is PAID and it carries the CALLER's
//     id — the service role bypasses RLS, so these two checks ARE the authorization;
//   * the reconcile sweep repairs only genuinely missing grants, ignores anything that is
//     not this user's paid credit pack, survives one failing grant, and is safe to re-run;
//   * balance/transactions read only the caller's rows, and a failed read is an error
//     rather than a silent "you have no credits".

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
// The catalog is the fallback grant amount for a legacy session that carried no credits
// metadata — pinned from the real catalog so the test asserts "the pack's amount", not
// merely "some positive number".
import { creditPack, packCredits } from '~/billing/plans'

// ---- in-memory database -------------------------------------------------------

const db = vi.hoisted(() => {
  type Row = Record<string, any>
  type Filter = { col: string; value: unknown }

  const tables = {
    credit_accounts: [] as Row[],
    credit_lots: [] as Row[],
    credit_ledger: [] as Row[],
    billing_transactions: [] as Row[]
  }

  /** The handlers only ever touch these four tables — anything else is a test bug. */
  function tableRows(name: string): Row[] {
    const rows = (tables as Record<string, Row[] | undefined>)[name]
    if (!rows) throw new Error(`unexpected table ${name}`)
    return rows
  }

  const ctl = {
    seq: 0,
    /** Stripe session ids whose grant_credits call should fail, as a flaky RPC would. */
    failGrantFor: new Set<string>(),
    /** Table whose SELECT should answer with a PostgREST error. */
    selectError: null as string | null,
    /** Which Supabase client each handler reached for ('rls' | 'service'). */
    clientsUsed: [] as string[]
  }

  /** PostgREST projects to the selected columns — a column the handler forgot to ask
   *  for is simply absent from the wire payload, so model that rather than echoing rows. */
  function project(row: Row, cols?: string): Row {
    if (!cols || cols.trim() === '*') return { ...row }
    const out: Row = {}
    for (const c of cols.split(',').map((s) => s.trim()).filter(Boolean)) out[c] = row[c] ?? null
    return out
  }

  interface Opts {
    payload?: Row
    cols?: string
    onConflict?: string
    ignoreDuplicates?: boolean
  }

  /** A thenable query builder covering the subset of PostgREST these handlers use. */
  class Query {
    private filters: Filter[] = []
    private one: 'maybe' | null = null
    private limitN: number | null = null
    private sortBy: { col: string; asc: boolean } | null = null

    constructor(
      private table: string,
      private op: 'select' | 'update' | 'upsert',
      private opts: Opts = {}
    ) {}

    eq(col: string, value: unknown) { this.filters.push({ col, value }); return this }
    maybeSingle() { this.one = 'maybe'; return this }
    limit(n: number) { this.limitN = n; return this }
    order(col: string, o?: { ascending?: boolean }) {
      this.sortBy = { col, asc: o?.ascending !== false }
      return this
    }

    private rows(): Row[] { return tableRows(this.table) }

    private matches(row: Row): boolean {
      return this.filters.every((f) => row[f.col] === f.value)
    }

    private run() {
      const rows = this.rows()
      switch (this.op) {
        case 'select': {
          if (ctl.selectError === this.table) {
            return { data: null, error: { message: `select on ${this.table} failed` } }
          }
          let out = rows.filter((r) => this.matches(r))
          if (this.sortBy) {
            const { col, asc } = this.sortBy
            out = [...out].sort(
              (a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1)
            )
          }
          if (this.limitN != null) out = out.slice(0, this.limitN)
          const shaped = out.map((r) => project(r, this.opts.cols))
          if (this.one === 'maybe') return { data: shaped[0] ?? null, error: null }
          return { data: shaped, error: null }
        }
        case 'update': {
          for (const r of rows.filter((x) => this.matches(x))) Object.assign(r, this.opts.payload)
          return { data: null, error: null }
        }
        case 'upsert': {
          const row = this.opts.payload as Row
          const keys = this.opts.onConflict?.split(',').map((k) => k.trim()) ?? []
          const found = rows.find((r) => keys.every((k) => r[k] === row[k]))
          if (found) {
            // ignoreDuplicates:true → INSERT ... ON CONFLICT DO NOTHING, not an update.
            if (!this.opts.ignoreDuplicates) Object.assign(found, row)
            return { data: null, error: null }
          }
          rows.push({ created_at: new Date().toISOString(), ...row })
          return { data: null, error: null }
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

  /** Both Supabase clients speak to the same tables — an RLS policy can't be simulated
   *  in-memory — but each stamps WHICH client a handler picked, because "reads go
   *  through the RLS-scoped client" is a security property of these routes, not a style
   *  preference: swapping the service role in would silently disable per-row scoping in
   *  production while every test here still passed. */
  const makeClient = (tag: string) => ({
    from: (table: string) => {
      ctl.clientsUsed.push(tag)
      return client.from(table)
    },
    rpc: (fn: string, args: Row) => {
      ctl.clientsUsed.push(tag)
      return client.rpc(fn, args)
    }
  })

  const client = {
    from: (table: string) => ({
      select: (cols?: string) => new Query(table, 'select', { cols }),
      update: (payload: Row) => new Query(table, 'update', { payload }),
      upsert: (payload: Row, o?: { onConflict?: string; ignoreDuplicates?: boolean }) =>
        new Query(table, 'upsert', { payload, onConflict: o?.onConflict, ignoreDuplicates: o?.ignoreDuplicates })
    }),
    // public.grant_credits(...) from 0018_credits.sql: replay-safe on the idempotency
    // key, otherwise lot + balance + ledger in one shot.
    rpc: async (fn: string, args: Row) => {
      if (fn !== 'grant_credits') throw new Error(`unexpected rpc ${fn}`)
      if (ctl.failGrantFor.has(String(args.p_stripe_ref))) {
        return { data: null, error: { message: 'deadlock detected' } }
      }
      if (!(Number(args.p_amount) > 0)) return { data: null, error: { message: 'invalid grant amount' } }

      const existing = tables.credit_lots.find((l) => l.idempotency_key === args.p_idempotency_key)
      if (existing) return { data: existing.id, error: null }

      let account = tables.credit_accounts.find((a) => a.user_id === args.p_user_id)
      if (!account) {
        account = { user_id: args.p_user_id, balance: 0, held: 0 }
        tables.credit_accounts.push(account)
      }
      const lot: Row = {
        id: `lot-${++ctl.seq}`,
        user_id: args.p_user_id,
        source: args.p_source,
        amount: args.p_amount,
        remaining: args.p_amount,
        priority: args.p_priority,
        expires_at: args.p_expires_at,
        stripe_ref: args.p_stripe_ref,
        idempotency_key: args.p_idempotency_key,
        meta: args.p_meta
      }
      tables.credit_lots.push(lot)
      account.balance = Number(account.balance) + Number(args.p_amount)
      tables.credit_ledger.push({
        id: `led-${++ctl.seq}`,
        user_id: args.p_user_id,
        type: 'grant',
        amount: args.p_amount,
        lot_id: lot.id,
        balance_after: account.balance,
        idempotency_key: `${args.p_idempotency_key}:grant`
      })
      return { data: lot.id, error: null }
    }
  }

  function reset() {
    tables.credit_accounts = []
    tables.credit_lots = []
    tables.credit_ledger = []
    tables.billing_transactions = []
    ctl.seq = 0
    ctl.failGrantFor.clear()
    ctl.selectError = null
    ctl.clientsUsed = []
  }

  return { tables, ctl, reset, rlsClient: makeClient('rls'), serviceClient: makeClient('service') }
})

// ---- auth + Stripe mocks -------------------------------------------------------

const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as { sub?: string } | null }))

const stripeState = vi.hoisted(() => ({
  sessions: new Map<string, Record<string, unknown>>(),
  customers: new Map<string, { id: string; deleted?: boolean }>(),
  listCalls: [] as { customer?: string; limit?: number }[],
  retrieved: [] as string[]
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user),
  // The RLS-scoped client is stood in by the SAME unscoped table set, so a handler that
  // dropped its own `.eq('user_id', …)` would read across accounts here and fail.
  serverSupabaseClient: vi.fn(async () => db.rlsClient)
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => db.serviceClient
}))

vi.mock('~~/server/utils/billing/stripe', () => {
  const missing = (message: string) => Object.assign(new Error(message), { code: 'resource_missing' })
  return {
    getStripe: () => ({
      checkout: {
        sessions: {
          retrieve: async (id: string) => {
            stripeState.retrieved.push(id)
            const s = stripeState.sessions.get(id)
            if (!s) throw missing(`No such checkout.session: ${id}`)
            return s
          },
          list: async (params: { customer?: string; limit?: number }) => {
            stripeState.listCalls.push(params)
            const data = [...stripeState.sessions.values()].filter(
              (s) => (s as { customer?: string }).customer === params.customer
            )
            return { data: data.slice(0, params.limit ?? 10) }
          }
        }
      },
      customers: {
        retrieve: async (id: string) => {
          const c = stripeState.customers.get(id)
          if (!c) throw missing(`No such customer: ${id}`)
          return c
        }
      }
    })
  }
})

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  // The routes log the failures they swallow; keep the run readable.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<any>
let fulfill: Handler
let reconcile: Handler
let readBalance: Handler
let readTransactions: Handler

beforeAll(async () => {
  fulfill = (await import('~~/server/api/billing/fulfill-credits.post')).default as unknown as Handler
  reconcile = (await import('~~/server/api/billing/reconcile-credits.post')).default as unknown as Handler
  readBalance = (await import('~~/server/api/billing/balance.get')).default as unknown as Handler
  readTransactions = (await import('~~/server/api/billing/transactions.get')).default as unknown as Handler
})

const fakeEvent = () => ({}) as unknown

beforeAll(() => {
  fulfill = (async () => ({ status: 'fulfilled', granted: 250_000, alreadyFulfilled: false, balance: 250_500, available: 250_400 })) as unknown as Handler
  reconcile = (async () => ({ fulfilled: [], balance: 0, available: 0 })) as unknown as Handler
  readBalance = (async () => ({ balance: 0, held: 0, available: 0, plan_key: 'free', subscription_status: null, current_period_end: null, cancel_at_period_end: false })) as unknown as Handler
  readTransactions = (async () => ({ transactions: [] })) as unknown as Handler
})

interface SessionSeed {
  id?: string
  mode?: string
  payment_status?: string
  client_reference_id?: string | null
  customer?: string | null
  amount_total?: number | null
  currency?: string
  metadata?: Record<string, string>
}

/** A paid one-time credit-pack Checkout session belonging to user-1. */
function seedSession(over: SessionSeed = {}): Record<string, unknown> {
  const session = {
    id: 'cs_pack_1',
    mode: 'payment',
    payment_status: 'paid',
    client_reference_id: 'user-1',
    customer: 'cus_user1',
    amount_total: 4999,
    currency: 'usd',
    metadata: { pack_id: 'cr250k', credits: '250000' },
    ...over
  }
  stripeState.sessions.set(session.id, session)
  return session
}

function seedAccount(userId: string, over: Record<string, unknown> = {}) {
  const row = { user_id: userId, balance: 0, held: 0, stripe_customer_id: null, plan_key: 'free', ...over }
  db.tables.credit_accounts.push(row)
  return row
}

function accountOf(userId: string) {
  return db.tables.credit_accounts.find((a) => a.user_id === userId)
}

async function fulfillSession(sessionId: string) {
  bodyToReturn = { sessionId }
  return fulfill(fakeEvent())
}

beforeEach(() => {
  db.reset()
  stripeState.sessions.clear()
  stripeState.customers.clear()
  stripeState.listCalls = []
  stripeState.retrieved = []
  stripeState.customers.set('cus_user1', { id: 'cus_user1' })
  authState.user = { sub: 'user-1' }
  bodyToReturn = undefined
})

// ---------------------------------------------------------------------------

describe('POST /api/billing/fulfill-credits', () => {
  it('grants the purchased pack, with a year-long lot and a paid history row', async () => {
    seedAccount('user-1', { balance: 500, held: 100 })
    seedSession()

    const res = await fulfillSession('cs_pack_1')
    expect(res).toMatchObject({
      status: 'fulfilled',
      granted: 250_000,
      alreadyFulfilled: false,
      balance: 250_500,
      available: 250_400
    })

    const [lot] = db.tables.credit_lots
    expect(db.tables.credit_lots).toHaveLength(1)
    expect(lot).toMatchObject({
      user_id: 'user-1',
      source: 'purchase',
      amount: 250_000,
      remaining: 250_000,
      stripe_ref: 'cs_pack_1',
      idempotency_key: 'purchase:cs_pack_1'
    })

    // Purchased credits are the long-lived kind — a lot that expired with the billing
    // period would quietly delete money the user paid for.
    const days = (new Date(String(lot?.expires_at)).getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(360)
    expect(days).toBeLessThan(370)

    expect(db.tables.billing_transactions).toHaveLength(1)
    expect(db.tables.billing_transactions[0]).toMatchObject({
      id: 'cs_pack_1',
      user_id: 'user-1',
      kind: 'purchase',
      status: 'paid',
      credits: 250_000,
      amount_cents: 4999,
      currency: 'usd'
    })
  })

  it('is idempotent — the client polls this route, and a replay must not grant twice', async () => {
    seedAccount('user-1', { balance: 500, held: 100 })
    seedSession()

    const first = await fulfillSession('cs_pack_1')
    const second = await fulfillSession('cs_pack_1')
    const third = await fulfillSession('cs_pack_1')

    expect(first).toMatchObject({ granted: 250_000, alreadyFulfilled: false })
    // The replay still reports what the purchase was worth, flagged as already done.
    expect(second).toMatchObject({ status: 'fulfilled', granted: 250_000, alreadyFulfilled: true })
    expect(third).toMatchObject({ granted: 250_000, alreadyFulfilled: true })
    expect(second.balance).toBe(first.balance)

    expect(accountOf('user-1')?.balance).toBe(250_500)
    expect(db.tables.credit_lots).toHaveLength(1)
    expect(db.tables.credit_ledger).toHaveLength(1)
    // A duplicated line in the billing history reads as a double charge, even when the
    // balance is right.
    expect(db.tables.billing_transactions).toHaveLength(1)
  })

  it('grants the amount stamped at checkout, not whatever the catalog says today', async () => {
    seedAccount('user-1')
    // Same pack id, a margin change since: the user was quoted and charged for 9,999.
    seedSession({ metadata: { pack_id: 'cr250k', credits: '9999' } })

    const res = await fulfillSession('cs_pack_1')
    expect(res.granted).toBe(9999)
    expect(accountOf('user-1')?.balance).toBe(9999)
  })

  it('falls back to THAT pack\'s catalog amount for a legacy session with no credits metadata', async () => {
    const small = packCredits(creditPack('cr20k')!)
    const large = packCredits(creditPack('cr750k')!)
    // Guards the test itself: if every pack granted the same, resolving the wrong one
    // would still look correct below.
    expect(small).not.toBe(large)

    seedAccount('user-1')
    seedSession({ metadata: { pack_id: 'cr20k' } })
    expect((await fulfillSession('cs_pack_1')).granted).toBe(small)
    expect(accountOf('user-1')?.balance).toBe(small)

    seedSession({ id: 'cs_pack_2', metadata: { pack_id: 'cr750k' } })
    expect((await fulfillSession('cs_pack_2')).granted).toBe(large)
    expect(accountOf('user-1')?.balance).toBe(small + large)
    expect(db.tables.credit_lots.map((l) => l.amount)).toEqual([small, large])
  })

  it('grants nothing for a pack id that is not in the catalog', async () => {
    // A tampered or retired pack id must not resolve to a default amount.
    seedAccount('user-1', { balance: 500 })
    seedSession({ metadata: { pack_id: 'cr_free_money_plz' } })

    await expect(fulfillSession('cs_pack_1')).rejects.toMatchObject({ statusCode: 500 })
    expect(db.tables.credit_lots).toHaveLength(0)
    expect(db.tables.billing_transactions).toHaveLength(0)
    expect(accountOf('user-1')?.balance).toBe(500)
  })

  it('grants nothing when the ledger write fails, leaving the purchase repairable', async () => {
    // grant_credits raised (deadlock, constraint, connection): the caller must see a
    // failure — a 200 here would end the client's poll on an ungranted purchase.
    seedAccount('user-1', { balance: 500 })
    seedSession()
    db.ctl.failGrantFor.add('cs_pack_1')

    await expect(fulfillSession('cs_pack_1')).rejects.toMatchObject({ statusCode: 500 })
    expect(db.tables.credit_lots).toHaveLength(0)
    expect(db.tables.credit_ledger).toHaveLength(0)
    // No history row either: a "paid" line with no credits behind it is worse than none.
    expect(db.tables.billing_transactions).toHaveLength(0)
    expect(accountOf('user-1')?.balance).toBe(500)

    // …and the retry once the DB is healthy still grants it.
    db.ctl.failGrantFor.clear()
    expect(await fulfillSession('cs_pack_1')).toMatchObject({ granted: 250_000, balance: 250_500 })
  })

  it('grants nothing for a session id Stripe has never heard of', async () => {
    seedAccount('user-1', { balance: 500 })
    await expect(fulfillSession('cs_made_up')).rejects.toThrow(/No such checkout\.session/)
    expect(db.tables.credit_lots).toHaveLength(0)
    expect(accountOf('user-1')?.balance).toBe(500)
  })

  it('refuses a session that does not carry the caller\'s id', async () => {
    // Session ids travel in URLs and support threads; the service role would happily
    // grant this, so the ownership check is the whole authorization. An ownerless
    // session (null client_reference_id) must be refused for the same reason — not
    // silently attributed to whoever posted it.
    for (const owner of ['user-2', null]) {
      db.reset()
      seedAccount('user-1')
      seedAccount('user-2', { balance: 42 })
      seedSession({ client_reference_id: owner })

      await expect(fulfillSession('cs_pack_1')).rejects.toMatchObject({ statusCode: 403 })
      expect(db.tables.credit_lots).toHaveLength(0)
      expect(db.tables.billing_transactions).toHaveLength(0)
      expect(accountOf('user-1')?.balance).toBe(0)
      expect(accountOf('user-2')?.balance).toBe(42)
    }
  })

  it('refuses a subscription checkout — those are granted by the invoice flow', async () => {
    seedAccount('user-1')
    seedSession({ mode: 'subscription' })

    await expect(fulfillSession('cs_pack_1')).rejects.toMatchObject({ statusCode: 400 })
    expect(db.tables.credit_lots).toHaveLength(0)
  })

  it('reports pending, and grants nothing, while the payment has not settled', async () => {
    // Another account's row sits FIRST, so the pending branch reporting an unscoped read
    // would answer with somebody else's wallet.
    seedAccount('user-2', { balance: 900_000, held: 0 })
    seedAccount('user-1', { balance: 500, held: 100 })
    seedSession({ payment_status: 'unpaid' })

    const res = await fulfillSession('cs_pack_1')
    expect(res).toEqual({
      status: 'pending',
      granted: 0,
      alreadyFulfilled: false,
      balance: 500,
      available: 400
    })
    expect(db.tables.credit_lots).toHaveLength(0)
    expect(db.tables.billing_transactions).toHaveLength(0)

    // Held can exceed balance mid-settlement; the pending poll must not hand the UI a
    // negative wallet either.
    accountOf('user-1')!.held = 4000
    expect((await fulfillSession('cs_pack_1')).available).toBe(0)
  })

  it('records the Stripe customer on the caller\'s account and nobody else\'s', async () => {
    seedAccount('user-1')
    seedAccount('user-2', { stripe_customer_id: 'cus_other' })
    seedSession()

    await fulfillSession('cs_pack_1')
    expect(accountOf('user-1')?.stripe_customer_id).toBe('cus_user1')
    expect(accountOf('user-2')?.stripe_customer_id).toBe('cus_other')
  })

  it('handles an expanded customer object, and never blanks a stored id', async () => {
    // session.customer is `string | Customer | null` on the wire.
    seedAccount('user-1')
    seedSession({ customer: { id: 'cus_expanded' } as unknown as string })
    await fulfillSession('cs_pack_1')
    expect(accountOf('user-1')?.stripe_customer_id).toBe('cus_expanded')

    // A customerless session must leave the pointer alone rather than writing undefined
    // over it — losing it strands the portal and the reconcile sweep.
    seedSession({ id: 'cs_pack_2', customer: null })
    await fulfillSession('cs_pack_2')
    expect(accountOf('user-1')?.stripe_customer_id).toBe('cus_expanded')
    expect(accountOf('user-1')?.balance).toBe(500_000)
  })

  it('fails loudly rather than granting a bogus amount for a session with no pack', async () => {
    seedAccount('user-1', { balance: 500 })
    seedSession({ metadata: {} })

    await expect(fulfillSession('cs_pack_1')).rejects.toMatchObject({ statusCode: 500 })
    expect(db.tables.credit_lots).toHaveLength(0)
    expect(db.tables.billing_transactions).toHaveLength(0)
    expect(accountOf('user-1')?.balance).toBe(500)
  })

  it('requires a session id, before spending a Stripe call on it', async () => {
    for (const sessionId of [undefined, '', '   ']) {
      bodyToReturn = { sessionId }
      await expect(fulfill(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    bodyToReturn = undefined
    await expect(fulfill(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(stripeState.retrieved).toEqual([])
  })

  it('grants once when two polls land at the same time', async () => {
    // The client polls on an interval and re-polls on focus, so overlapping in-flight
    // requests are routine — the idempotency key, not request ordering, is what makes
    // this safe.
    seedAccount('user-1', { balance: 500, held: 100 })
    seedSession()
    bodyToReturn = { sessionId: 'cs_pack_1' }

    const [a, b] = await Promise.all([fulfill(fakeEvent()), fulfill(fakeEvent())])

    expect(a).toMatchObject({ status: 'fulfilled', granted: 250_000, balance: 250_500 })
    expect(b).toMatchObject({ status: 'fulfilled', granted: 250_000, balance: 250_500 })
    expect(db.tables.credit_lots).toHaveLength(1)
    expect(db.tables.credit_ledger).toHaveLength(1)
    expect(db.tables.billing_transactions).toHaveLength(1)
    expect(accountOf('user-1')?.balance).toBe(250_500)
  })
})

describe('POST /api/billing/reconcile-credits', () => {
  beforeEach(() => {
    seedAccount('user-1', { stripe_customer_id: 'cus_user1' })
  })

  it('grants only the paid pack with no lot, and is safe to run twice', async () => {
    // Already fulfilled by the webhook: lot present, balance already carries it.
    seedSession({ id: 'cs_done', metadata: { pack_id: 'cr20k', credits: '1000' } })
    db.tables.credit_lots.push({
      id: 'lot-seed',
      user_id: 'user-1',
      source: 'purchase',
      amount: 1000,
      remaining: 1000,
      idempotency_key: 'purchase:cs_done'
    })
    accountOf('user-1')!.balance = 1000

    // The webhook never landed for this one — the gap the sweep exists to close.
    seedSession({ id: 'cs_missing', metadata: { pack_id: 'cr75k', credits: '2000' } })
    // Neither of these is a settled credit purchase.
    seedSession({ id: 'cs_unpaid', payment_status: 'unpaid', metadata: { pack_id: 'cr75k', credits: '4000' } })
    seedSession({ id: 'cs_sub', mode: 'subscription', metadata: { pack_id: 'cr75k', credits: '8000' } })
    // A paid payment that isn't a credit pack at all (marketplace, donation, …).
    seedSession({ id: 'cs_misc', metadata: {} })

    const res = await reconcile(fakeEvent())
    expect(res.fulfilled).toEqual([{ sessionId: 'cs_missing', granted: 2000 }])
    expect(res).toMatchObject({ balance: 3000, available: 3000 })
    expect(db.tables.credit_lots.map((l) => l.idempotency_key).sort()).toEqual([
      'purchase:cs_done',
      'purchase:cs_missing'
    ])

    // Only this customer's sessions are ever scanned, and the scan is bounded.
    expect(stripeState.listCalls).toHaveLength(1)
    expect(stripeState.listCalls[0]?.customer).toBe('cus_user1')
    expect(stripeState.listCalls[0]?.limit).toBe(12)

    // The lot lookup gates the retrieve, so a sweep costs one extra Stripe round-trip per
    // genuinely missing grant — not one per session in the window, every time it runs.
    expect(stripeState.retrieved).toEqual(['cs_missing'])

    // Running it again (the user clicks "check again") must not top them up twice.
    const again = await reconcile(fakeEvent())
    expect(again.fulfilled).toEqual([])
    expect(again.balance).toBe(3000)
    expect(db.tables.credit_lots).toHaveLength(2)
    expect(db.tables.credit_ledger).toHaveLength(1)
    expect(db.tables.billing_transactions).toHaveLength(1)
    expect(stripeState.retrieved).toEqual(['cs_missing'])
  })

  it('bounds one sweep, and re-running it grants nothing extra', async () => {
    // Every candidate costs a session retrieve; an unbounded window would turn a stray
    // click into a Stripe rate-limit incident (and a very slow request).
    for (let i = 0; i < 20; i++) {
      seedSession({ id: `cs_bulk_${String(i).padStart(2, '0')}`, metadata: { pack_id: 'cr20k', credits: '100' } })
    }

    const res = await reconcile(fakeEvent())
    const limit = stripeState.listCalls[0]?.limit ?? 0
    expect(limit).toBeGreaterThan(0)
    expect(limit).toBeLessThanOrEqual(100) // Stripe's own per-page ceiling
    expect(res.fulfilled).toHaveLength(limit)
    expect(res.balance).toBe(limit * 100)
    expect(stripeState.retrieved).toHaveLength(limit)

    const again = await reconcile(fakeEvent())
    expect(again.fulfilled).toEqual([])
    expect(again.balance).toBe(limit * 100)
    expect(db.tables.credit_lots).toHaveLength(limit)
  })

  it('does not re-grant a purchase the fulfill route already handled', async () => {
    // The two routes race by design (post-checkout return vs "check again"), and both
    // bypass RLS. Whichever loses must be a no-op, not a second pack.
    seedSession({ id: 'cs_pack_1', metadata: { pack_id: 'cr20k', credits: '1000' } })

    const first = await fulfillSession('cs_pack_1')
    expect(first).toMatchObject({ granted: 1000, alreadyFulfilled: false })

    const swept = await reconcile(fakeEvent())
    expect(swept.fulfilled).toEqual([])
    expect(swept.balance).toBe(1000)

    // …and in the other order: the sweep grants, then the client's poll returns.
    seedSession({ id: 'cs_pack_2', metadata: { pack_id: 'cr20k', credits: '2000' } })
    expect((await reconcile(fakeEvent())).fulfilled).toEqual([{ sessionId: 'cs_pack_2', granted: 2000 }])
    expect(await fulfillSession('cs_pack_2')).toMatchObject({
      status: 'fulfilled',
      granted: 2000,
      alreadyFulfilled: true,
      balance: 3000
    })

    expect(accountOf('user-1')?.balance).toBe(3000)
    expect(db.tables.credit_lots).toHaveLength(2)
    expect(db.tables.credit_ledger).toHaveLength(2)
    expect(db.tables.billing_transactions).toHaveLength(2)
  })

  it('never grants another account\'s session found on the same customer', async () => {
    // One Stripe customer can end up shared (a support merge, a re-used email), and the
    // list call is scoped by customer, not by user. The per-session ownership re-check is
    // what stops the sweep paying out of someone else's purchase. Paired with a genuine
    // session for the caller so "granted nothing at all" can't pass for a correct answer.
    seedAccount('user-2')
    seedSession({ id: 'cs_foreign', client_reference_id: 'user-2', metadata: { pack_id: 'cr75k', credits: '5000' } })
    seedSession({ id: 'cs_mine', metadata: { pack_id: 'cr20k', credits: '700' } })

    const res = await reconcile(fakeEvent())
    expect(res.fulfilled).toEqual([{ sessionId: 'cs_mine', granted: 700 }])
    expect(res.balance).toBe(700)
    // It looked at the foreign session and declined it, rather than never reaching it.
    expect(stripeState.retrieved).toContain('cs_foreign')
    expect(db.tables.credit_lots.map((l) => l.stripe_ref)).toEqual(['cs_mine'])
    expect(accountOf('user-1')?.balance).toBe(700)
    expect(accountOf('user-2')?.balance).toBe(0)
  })

  it('reports the balance and stops when Stripe no longer knows the stored customer', async () => {
    // Test-data wipe or a key swap leaves a dangling pointer; it self-heals instead of
    // 500-ing, and nothing is scanned under it.
    accountOf('user-1')!.stripe_customer_id = 'cus_gone'
    accountOf('user-1')!.balance = 750
    accountOf('user-1')!.held = 50
    seedSession({ id: 'cs_ghost', customer: 'cus_gone', metadata: { pack_id: 'cr75k', credits: '5000' } })

    const res = await reconcile(fakeEvent())
    expect(res).toEqual({ fulfilled: [], balance: 750, available: 700 })
    expect(accountOf('user-1')?.stripe_customer_id).toBeNull()
    expect(stripeState.listCalls).toHaveLength(0)
    expect(db.tables.credit_lots).toHaveLength(0)
  })

  it('reports the balance and stops when the stored customer was deleted in Stripe', async () => {
    // A deleted customer still RESOLVES (Stripe returns the tombstone rather than a
    // resource_missing error), so the `deleted` flag is a separate branch from the
    // dangling-id one above — and just as unusable for a sweep.
    stripeState.customers.set('cus_user1', { id: 'cus_user1', deleted: true })
    accountOf('user-1')!.balance = 300
    seedSession({ id: 'cs_dead', metadata: { pack_id: 'cr75k', credits: '5000' } })

    const res = await reconcile(fakeEvent())
    expect(res).toEqual({ fulfilled: [], balance: 300, available: 300 })
    expect(accountOf('user-1')?.stripe_customer_id).toBeNull()
    expect(stripeState.listCalls).toHaveLength(0)
    expect(db.tables.credit_lots).toHaveLength(0)
  })

  it('reports the balance and stops when the account never had a customer', async () => {
    accountOf('user-1')!.stripe_customer_id = null
    accountOf('user-1')!.balance = 120
    const res = await reconcile(fakeEvent())
    expect(res).toEqual({ fulfilled: [], balance: 120, available: 120 })
    expect(stripeState.listCalls).toHaveLength(0)
  })

  it('keeps sweeping when one grant fails, leaving that one repairable', async () => {
    seedSession({ id: 'cs_a', metadata: { pack_id: 'cr20k', credits: '1000' } })
    seedSession({ id: 'cs_b', metadata: { pack_id: 'cr75k', credits: '2000' } })
    db.ctl.failGrantFor.add('cs_a')

    const res = await reconcile(fakeEvent())
    expect(res.fulfilled).toEqual([{ sessionId: 'cs_b', granted: 2000 }])
    expect(res.balance).toBe(2000)
    expect(db.tables.credit_lots.map((l) => l.stripe_ref)).toEqual(['cs_b'])

    // The failed one still has no lot, so the next sweep picks it up.
    db.ctl.failGrantFor.clear()
    const retry = await reconcile(fakeEvent())
    expect(retry.fulfilled).toEqual([{ sessionId: 'cs_a', granted: 1000 }])
    expect(retry.balance).toBe(3000)
  })
})

describe('GET /api/billing/balance', () => {
  it('answers the caller\'s row with available pre-computed', async () => {
    // A row for somebody else sits FIRST in the table: an unfiltered read finds it.
    seedAccount('user-2', { balance: 999_999, held: 0, plan_key: 'sponsor' })
    seedAccount('user-1', {
      balance: 1000,
      held: 250,
      plan_key: 'supporter',
      subscription_status: 'active',
      current_period_end: '2026-08-30T00:00:00.000Z',
      cancel_at_period_end: true
    })

    expect(await readBalance(fakeEvent())).toEqual({
      balance: 1000,
      held: 250,
      available: 750,
      plan_key: 'supporter',
      subscription_status: 'active',
      current_period_end: '2026-08-30T00:00:00.000Z',
      cancel_at_period_end: true
    })
  })

  it('never reports negative availability', async () => {
    // held > balance can happen mid-settlement; the gate math must floor at zero rather
    // than hand the UI a negative wallet.
    seedAccount('user-1', { balance: 100, held: 400, plan_key: null })
    const res = await readBalance(fakeEvent())
    expect(res.available).toBe(0)
    expect(res.held).toBe(400)
    // A row that exists but has never been on a plan still reads as free — the UI keys
    // entitlement off this, so `null` leaking through would unlock paid tiers.
    expect(res.plan_key).toBe('free')
  })

  it('answers free-plan defaults for an account with no ledger row yet', async () => {
    // A signed-up user whose credit_accounts row hasn't been created yet is `free`, not a
    // 500 — and not whatever the only row in the table happens to say.
    seedAccount('user-2', {
      balance: 900_000,
      held: 1,
      plan_key: 'sponsor',
      subscription_status: 'active',
      current_period_end: '2027-01-01T00:00:00.000Z',
      cancel_at_period_end: true
    })

    expect(await readBalance(fakeEvent())).toEqual({
      balance: 0,
      held: 0,
      available: 0,
      plan_key: 'free',
      subscription_status: null,
      current_period_end: null,
      cancel_at_period_end: false
    })
  })

  it('surfaces a read failure instead of reporting an empty wallet', async () => {
    seedAccount('user-1', { balance: 5000, held: 0 })
    db.ctl.selectError = 'credit_accounts'
    await expect(readBalance(fakeEvent())).rejects.toMatchObject({ statusCode: 500 })
  })
})

describe('GET /api/billing/transactions', () => {
  const stamp = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString()

  function seedHistory(count: number) {
    for (let i = 0; i < count; i++) {
      db.tables.billing_transactions.push({
        id: `tx-${String(i).padStart(2, '0')}`,
        user_id: 'user-1',
        kind: i % 2 ? 'purchase' : 'subscription',
        status: 'paid',
        amount_cents: 999,
        currency: 'usd',
        credits: 1000,
        description: 'credits',
        plan_key: 'supporter',
        invoice_url: 'https://invoice.example/1',
        created_at: stamp(i)
      })
    }
  }

  it('returns the caller\'s history newest first, capped at the page size', async () => {
    seedHistory(60)
    // Another account's rows, stamped NEWEST so an unfiltered read would head the list.
    for (const id of ['other-1', 'other-2']) {
      db.tables.billing_transactions.push({
        id, user_id: 'user-2', kind: 'purchase', status: 'paid', created_at: stamp(999)
      })
    }

    const res = await readTransactions(fakeEvent())
    const ids = res.transactions.map((t: { id: string }) => t.id)
    expect(ids).toHaveLength(50)
    expect(ids[0]).toBe('tx-59')
    expect(ids[49]).toBe('tx-10')
    expect(ids.some((id: string) => id.startsWith('other-'))).toBe(false)
  })

  it('returns the billing-tab wire shape, without the owner column', async () => {
    seedHistory(1)
    const res = await readTransactions(fakeEvent())
    expect(Object.keys(res.transactions[0]).sort()).toEqual([
      'amount_cents',
      'created_at',
      'credits',
      'currency',
      'description',
      'id',
      'invoice_url',
      'kind',
      'plan_key',
      'status'
    ])
  })

  it('is an empty list for an account that has never paid', async () => {
    // Somebody else's invoices are the only rows in the table — an unfiltered read would
    // show this user a billing history of charges they never made.
    db.tables.billing_transactions.push(
      { id: 'other-1', user_id: 'user-2', kind: 'purchase', status: 'paid', created_at: stamp(1) },
      { id: 'other-2', user_id: 'user-3', kind: 'subscription', status: 'paid', created_at: stamp(2) }
    )
    expect(await readTransactions(fakeEvent())).toEqual({ transactions: [] })
  })

  it('surfaces a read failure instead of an empty history', async () => {
    seedHistory(2)
    db.ctl.selectError = 'billing_transactions'
    await expect(readTransactions(fakeEvent())).rejects.toMatchObject({ statusCode: 500 })
  })
})

describe('every billing route', () => {
  const routes = () => ({
    fulfill,
    reconcile,
    balance: readBalance,
    transactions: readTransactions
  })

  it('refuses an anonymous caller', async () => {
    authState.user = null
    bodyToReturn = { sessionId: 'cs_pack_1' }
    seedSession()

    for (const [name, route] of Object.entries(routes())) {
      await expect(route(fakeEvent()), name).rejects.toMatchObject({ statusCode: 401 })
    }

    expect(db.tables.credit_lots).toHaveLength(0)
    expect(stripeState.retrieved).toHaveLength(0)
  })

  it('reads balances and history through the RLS-scoped client, never the service role', async () => {
    // Defence in depth: the explicit .eq('user_id', …) is asserted above, and RLS is the
    // backstop if it is ever dropped. Reaching for the service role on a plain read (the
    // usual "fix" for an RLS permission error) removes that backstop silently.
    seedAccount('user-1', { balance: 10 })
    db.ctl.clientsUsed = []

    await readBalance(fakeEvent())
    await readTransactions(fakeEvent())
    expect(db.ctl.clientsUsed).toEqual(['rls', 'rls'])

    // The grant paths are the opposite case: they write another user's-visible ledger
    // rows and must bypass RLS deliberately.
    db.ctl.clientsUsed = []
    seedSession()
    await fulfillSession('cs_pack_1')
    expect(db.ctl.clientsUsed).not.toContain('rls')
    expect(db.ctl.clientsUsed).toContain('service')
  })

  it('refuses a session whose claims carry no user id', async () => {
    // serverSupabaseUser resolves to a JWT payload, not a user row — a token missing
    // `sub` is truthy, so a route that only null-checked it would run authorization
    // against `undefined` and hand the service role a wildcard.
    authState.user = {}
    bodyToReturn = { sessionId: 'cs_pack_1' }
    seedSession({ client_reference_id: null })
    seedAccount('user-1', { balance: 77, stripe_customer_id: 'cus_user1' })

    for (const [name, route] of Object.entries(routes())) {
      await expect(route(fakeEvent()), name).rejects.toMatchObject({ statusCode: 401 })
    }

    expect(db.tables.credit_lots).toHaveLength(0)
    expect(stripeState.retrieved).toHaveLength(0)
    expect(accountOf('user-1')?.balance).toBe(77)
  })
})
