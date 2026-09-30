// @vitest-environment node
//
// server/api/billing/webhook.post.ts — the Stripe webhook. This is the ONE inbound path
// where money turns into entitlements, and it is unauthenticated by construction: the
// signature IS the authentication. Everything it can get wrong costs someone real money
// in one direction or the other, so these tests hold the four properties that make it
// trustworthy:
//
//   * VERIFICATION. A delivery that isn't signed by this endpoint's secret — absent
//     header, tampered body, foreign secret, replayed outside the tolerance window — is
//     refused with 400 and mutates NOTHING. The signature is checked for real here
//     (SubtleCrypto against an HMAC we compute in the test), not stubbed away.
//   * IDEMPOTENCY. Stripe redelivers. The same event id twice, and two DIFFERENT events
//     that fulfil the same checkout session, must each grant exactly once — asserted on
//     the ledger rows and the balance, not on call counts.
//   * THE MATH AND THE ROWS. The credit grant is derived from the plan's fixed USD price
//     at the deployment's margin, and the billing-history row must carry the amount and
//     currency actually charged. A silent drift here is a silent overcharge.
//   * FAILING IN THE RIGHT DIRECTION. Unconfigured secret → 503, never "process it
//     anyway". A failed ledger write → 500 AND the dedupe claim rolled back, so Stripe's
//     retry re-runs it; a claim left behind would swallow the grant forever.
//
// Harness follows test/server/vault.test.ts + test/server/devices.test.ts: Nitro
// auto-imports on globalThis, an in-memory PostgREST stand-in for the service-role
// client (here it also models the two SECURITY DEFINER ledger functions from
// 0018_credits.sql closely enough that their idempotency is observable as rows and
// balance), and a stubbed global fetch standing in for the Stripe REST API.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createHmac } from 'node:crypto'
import { createError, defineEventHandler, getRequestHeader } from 'h3'
import { planCredits } from '~/billing/plans'

// ---- in-memory database --------------------------------------------------------

type Row = Record<string, any>

/** The four tables this route writes, plus a string index so the query builder can
 *  reach them by name. */
interface Tables extends Record<string, Row[]> {
  stripe_events: Row[]
  credit_accounts: Row[]
  credit_lots: Row[]
  billing_transactions: Row[]
}

const db = vi.hoisted(() => ({
  tables: {
    stripe_events: [],
    credit_accounts: [],
    credit_lots: [],
    billing_transactions: []
  } as Tables,
  /** `${table}:${op}` entries that answer with a PostgREST error instead of writing. */
  failing: new Set<string>(),
  /** RPC names that answer with an error instead of moving the ledger. */
  failingRpc: new Set<string>(),
  rpcCalls: [] as { fn: string; args: Row }[],
  seq: 0
}))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { col: string; value: unknown }

  /** A thenable query builder covering the subset of PostgREST this route uses. */
  class Query {
    private filters: Filter[] = []
    private selected = false
    private one = false

    constructor(
      private table: string,
      private op: 'select' | 'update' | 'upsert' | 'delete',
      private payload?: Row,
      private conflict?: string[],
      private ignoreDuplicates = false
    ) {}

    eq(col: string, value: unknown) { this.filters.push({ col, value }); return this }
    select() { this.selected = true; return this }
    maybeSingle() { this.one = true; this.selected = true; return this }

    private rows(): Row[] { return db.tables[this.table] ?? (db.tables[this.table] = []) }
    private matches(row: Row): boolean { return this.filters.every((f) => row[f.col] === f.value) }
    private shape(list: Row[]) {
      return this.one ? { data: list[0] ?? null, error: null } : { data: [...list], error: null }
    }

    private run() {
      if (db.failing.has(`${this.table}:${this.op}`)) {
        return { data: null, error: { message: `${this.op} on ${this.table} failed` } }
      }
      const rows = this.rows()
      switch (this.op) {
        case 'select':
          return this.shape(rows.filter((r) => this.matches(r)))
        case 'upsert': {
          const row = this.payload as Row
          const found = rows.find((r) => (this.conflict ?? []).every((k) => r[k] === row[k]))
          if (found) {
            // resolution=ignore-duplicates is ON CONFLICT DO NOTHING: nothing is written
            // and RETURNING yields no row at all.
            if (this.ignoreDuplicates) return this.selected ? this.shape([]) : { data: null, error: null }
            Object.assign(found, row)
            return this.selected ? this.shape([found]) : { data: null, error: null }
          }
          const added: Row = { ...row }
          rows.push(added)
          return this.selected ? this.shape([added]) : { data: null, error: null }
        }
        case 'update': {
          const hit = rows.filter((r) => this.matches(r))
          for (const r of hit) Object.assign(r, this.payload)
          return this.selected ? this.shape(hit) : { data: null, error: null }
        }
        case 'delete': {
          const hit = rows.filter((r) => this.matches(r))
          db.tables[this.table] = rows.filter((r) => !hit.includes(r))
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

  /** grant_credits(): replay-safe on idempotency_key — a second call with the same key
   *  writes no lot and moves no balance (0018_credits.sql). */
  function grantCredits(args: Row) {
    const key = args.p_idempotency_key
    const replay = db.tables.credit_lots.find((l) => l.idempotency_key === key)
    if (replay) return { data: replay.id, error: null }
    const lot: Row = {
      id: `lot-${++db.seq}`,
      user_id: args.p_user_id,
      source: args.p_source,
      amount: args.p_amount,
      remaining: args.p_amount,
      priority: args.p_priority,
      expires_at: args.p_expires_at ?? null,
      stripe_ref: args.p_stripe_ref ?? null,
      idempotency_key: key,
      meta: args.p_meta ?? {}
    }
    db.tables.credit_lots.push(lot)
    const acct = db.tables.credit_accounts.find((a) => a.user_id === args.p_user_id)
    if (acct) acct.balance = Number(acct.balance ?? 0) + Number(args.p_amount)
    return { data: lot.id, error: null }
  }

  /** reset_plan_credits(): expire the prior subscription lots (no roll-over), then grant
   *  the new period's allotment. Modelled with held = 0, which every fixture here uses. */
  function resetPlanCredits(args: Row) {
    const replay = db.tables.credit_lots.find((l) => l.idempotency_key === args.p_idempotency_key)
    if (replay) return { data: replay.id, error: null }
    const acct = db.tables.credit_accounts.find((a) => a.user_id === args.p_user_id)
    for (const lot of db.tables.credit_lots) {
      if (lot.user_id !== args.p_user_id || lot.source !== 'subscription' || lot.remaining <= 0) continue
      if (acct) acct.balance = Number(acct.balance ?? 0) - Number(lot.remaining)
      lot.remaining = 0
    }
    return grantCredits({ ...args, p_source: 'subscription', p_priority: 20 })
  }

  return {
    serviceRoleClient: () => ({
      rpc: async (fn: string, args: Row) => {
        db.rpcCalls.push({ fn, args })
        if (db.failingRpc.has(fn)) return { data: null, error: { message: `${fn} exploded` } }
        if (fn === 'grant_credits') return grantCredits(args)
        if (fn === 'reset_plan_credits') return resetPlanCredits(args)
        throw new Error(`unexpected rpc ${fn}`)
      },
      from: (table: string) => ({
        select: (_cols?: string) => new Query(table, 'select').select(),
        update: (payload: Row) => new Query(table, 'update', payload),
        upsert: (payload: Row, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) =>
          new Query(table, 'upsert', payload, opts?.onConflict?.split(','), opts?.ignoreDuplicates === true),
        delete: () => new Query(table, 'delete')
      })
    })
  }
})

// ---- Stripe REST stand-in ------------------------------------------------------
// getStripe() and the signature check run for real; only the network is stubbed.

const stripeApi = {
  subscriptions: new Map<string, Row>(),
  calls: [] as string[]
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'request-id': 'req_test' }
  })
}

const fetchStub = vi.fn(async (url: string | URL): Promise<Response> => {
  const path = new URL(String(url)).pathname
  stripeApi.calls.push(path)
  const match = /^\/v1\/subscriptions\/(.+)$/.exec(path)
  if (match) {
    const sub = stripeApi.subscriptions.get(match[1] as string)
    if (!sub) {
      return jsonResponse(404, {
        error: { type: 'invalid_request_error', message: `No such subscription: ${match[1]}` }
      })
    }
    return jsonResponse(200, sub)
  }
  throw new Error(`unexpected Stripe API call: ${path}`)
})

// ---- Nitro auto-import shims ---------------------------------------------------

/** The deployment's credit margin, read by the route through runtimeConfig. */
const runtime = vi.hoisted(() => ({ creditMarginPct: 480 as number }))

// The bare `useRuntimeConfig()` auto-import resolves to #app/nuxt under vitest, whose
// real implementation needs a Nuxt app instance. Override only that export; nuxt's
// createError (which the route throws) lives in the same graph and must stay real.
vi.mock('#app/nuxt', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRuntimeConfig: () => ({ public: { creditMarginPct: runtime.creditMarginPct }, stripe: {} })
}))

let rawBody: string | null = null

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestHeader = getRequestHeader
  g.readRawBody = vi.fn(async () => rawBody)
  g.fetch = fetchStub
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<any>
let webhook: Handler

beforeAll(async () => {
  webhook = (await import('~~/server/api/billing/webhook.post')).default as unknown as Handler
})

// ---- fixtures ------------------------------------------------------------------

const WEBHOOK_SECRET = 'whsec_nexow_test'
const USER = '11111111-1111-4111-8111-111111111111'
const CUSTOMER = 'cus_test_1'
const SPONSOR_MONTHLY = 'price_sponsor_monthly'
const SUPPORTER_MONTHLY = 'price_supporter_monthly'
const PERIOD_END_UNIX = 1_800_000_000
const PERIOD_END_ISO = '2027-01-15T08:00:00.000Z'
const SEED_BALANCE = 10_000
const SEEDED_AT = '2026-01-01T00:00:00.000Z'

function account(): Row {
  const found = db.tables.credit_accounts.find((a) => a.user_id === USER)
  if (!found) throw new Error('credit account row vanished')
  return found
}

/** The user has transacted before, so the customer id is on file — this is what lets a
 *  subscription/invoice event (which carries no user id of its own) find the account. */
function linkCustomer() {
  account().stripe_customer_id = CUSTOMER
}

function subscription(overrides: Row = {}): Row {
  return {
    id: 'sub_1',
    object: 'subscription',
    customer: CUSTOMER,
    status: 'active',
    cancel_at_period_end: false,
    metadata: {},
    items: {
      object: 'list',
      data: [{ id: 'si_1', price: { id: SPONSOR_MONTHLY }, current_period_end: PERIOD_END_UNIX }]
    },
    ...overrides
  }
}

function seedSubscription(overrides: Row = {}): Row {
  const sub = subscription(overrides)
  stripeApi.subscriptions.set(sub.id, sub)
  return sub
}

function stripeEvent(id: string, type: string, object: Row): Row {
  return {
    id,
    object: 'event',
    api_version: '2026-06-24.dahlia',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object }
  }
}

function packSession(overrides: Row = {}): Row {
  return {
    id: 'cs_pack_1',
    object: 'checkout.session',
    mode: 'payment',
    payment_status: 'paid',
    client_reference_id: USER,
    customer: CUSTOMER,
    amount_total: 1699,
    currency: 'usd',
    metadata: { user_id: USER, pack_id: 'cr75k', credits: '75000' },
    ...overrides
  }
}

function invoice(overrides: Row = {}): Row {
  return {
    id: 'in_1',
    object: 'invoice',
    customer: CUSTOMER,
    currency: 'usd',
    amount_paid: 6999,
    hosted_invoice_url: 'https://invoice.stripe.test/in_1',
    parent: { subscription_details: { subscription: 'sub_1' } },
    ...overrides
  }
}

/** The exact header Stripe sends: `t=<unix>,v1=<hex hmac of "t.payload">`. */
function signedHeader(payload: string, secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000)): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')
  return `t=${timestamp},v1=${mac}`
}

function requestEvent(header: string | null): unknown {
  return {
    node: { req: { headers: header === null ? {} : { 'stripe-signature': header } } },
    context: {}
  }
}

interface DeliverOptions {
  /** Sign with this secret instead of the endpoint's. */
  secret?: string
  /** Replace the header entirely (null = no header at all). */
  header?: string | null
  /** Sign this payload but send the event body — i.e. tamper after signing. */
  signedPayload?: string
  timestamp?: number
}

/** Deliver a webhook the way Stripe does: raw JSON body + a matching signature. */
async function deliver(evt: Row, opts: DeliverOptions = {}) {
  const body = JSON.stringify(evt)
  rawBody = body
  const header =
    opts.header !== undefined
      ? opts.header
      : signedHeader(opts.signedPayload ?? body, opts.secret ?? WEBHOOK_SECRET, opts.timestamp)
  return webhook(requestEvent(header))
}

beforeEach(() => {
  for (const key of Object.keys(db.tables)) db.tables[key] = []
  db.failing.clear()
  db.failingRpc.clear()
  db.rpcCalls = []
  db.seq = 0
  db.tables.credit_accounts.push({
    user_id: USER,
    balance: SEED_BALANCE,
    held: 0,
    plan_key: 'free',
    subscription_status: null,
    stripe_customer_id: null,
    current_period_end: null,
    cancel_at_period_end: false,
    updated_at: SEEDED_AT
  })
  stripeApi.subscriptions.clear()
  stripeApi.calls = []
  fetchStub.mockClear()
  rawBody = null
  runtime.creditMarginPct = 480

  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET
  process.env.STRIPE_SECRET_KEY = 'sk_test_nexow'
  process.env.STRIPE_PRICE_SPONSOR_MONTHLY = SPONSOR_MONTHLY
  process.env.STRIPE_PRICE_SUPPORTER_MONTHLY = SUPPORTER_MONTHLY
  delete process.env.STRIPE_PRICE_SPONSOR_YEARLY
  delete process.env.STRIPE_PRICE_SUPPORTER_YEARLY
})

/** Nothing was granted, charged, or changed. */
function expectUntouched() {
  expect(db.rpcCalls).toEqual([])
  expect(db.tables.credit_lots).toEqual([])
  expect(db.tables.billing_transactions).toEqual([])
  expect(account().balance).toBe(SEED_BALANCE)
  expect(account().plan_key).toBe('free')
  expect(account().updated_at).toBe(SEEDED_AT)
}

/** Refused before any processing: not even the dedupe claim was written. */
function expectRefused() {
  expect(db.tables.stripe_events).toEqual([])
  expectUntouched()
}

// ---------------------------------------------------------------------------
// The signature is the authentication: this route is public, and any body that
// verifies is taken as Stripe's word on who paid what.
//
// Every case here delivers an event that WOULD have granted 800,000 credits and
// upgraded the account had it been processed — so a verification regression shows up
// as a granted lot, not just a missing 400.

describe('signature verification', () => {
  beforeEach(() => {
    linkCustomer()
    seedSubscription()
  })

  it('refuses an unsigned delivery and processes nothing', async () => {
    await expect(deliver(stripeEvent('evt_1', 'invoice.paid', invoice()), { header: null })).rejects.toMatchObject({
      statusCode: 400
    })
    expectRefused()
  })

  it('refuses a body that was altered after it was signed', async () => {
    // The classic attack: a genuine event's signature pasted onto a richer payload.
    const honest = JSON.stringify(stripeEvent('evt_1', 'invoice.paid', invoice({ amount_paid: 100 })))
    const forged = stripeEvent('evt_1', 'invoice.paid', invoice({ amount_paid: 999_999 }))
    await expect(deliver(forged, { signedPayload: honest })).rejects.toMatchObject({ statusCode: 400 })
    expectRefused()
  })

  it('refuses a signature made with another endpoint secret', async () => {
    await expect(
      deliver(stripeEvent('evt_1', 'invoice.paid', invoice()), { secret: 'whsec_someone_elses' })
    ).rejects.toMatchObject({ statusCode: 400 })
    expectRefused()
  })

  it('refuses a correctly signed event replayed outside the tolerance window', async () => {
    const stale = Math.floor(Date.now() / 1000) - 20 * 60
    await expect(
      deliver(stripeEvent('evt_1', 'invoice.paid', invoice()), { timestamp: stale })
    ).rejects.toMatchObject({ statusCode: 400 })
    expectRefused()
  })

  it('refuses an empty body', async () => {
    const body = JSON.stringify(stripeEvent('evt_1', 'invoice.paid', invoice()))
    rawBody = ''
    await expect(webhook(requestEvent(signedHeader(body)))).rejects.toMatchObject({ statusCode: 400 })
    expectRefused()
  })

  it('fails closed with 503 when the endpoint secret is not configured', async () => {
    // A half-configured deploy must never accept unverified money events.
    delete process.env.STRIPE_WEBHOOK_SECRET
    await expect(deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).rejects.toMatchObject({ statusCode: 503 })
    expectRefused()
  })

  it('fails closed with 503 when the API key is not configured', async () => {
    delete process.env.STRIPE_SECRET_KEY
    await expect(deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).rejects.toMatchObject({ statusCode: 503 })
    expectRefused()
  })
})

// ---------------------------------------------------------------------------

describe('idempotency', () => {
  beforeEach(linkCustomer)

  it('grants once when Stripe redelivers the same event id', async () => {
    seedSubscription()
    const evt = stripeEvent('evt_dup', 'invoice.paid', invoice())

    expect(await deliver(evt)).toEqual({ received: true })
    expect(await deliver(evt)).toEqual({ received: true, duplicate: true })

    expect(db.tables.credit_lots).toHaveLength(1)
    expect(account().balance).toBe(SEED_BALANCE + 800_000)
    expect(db.tables.billing_transactions).toHaveLength(1)
    // The second delivery never even reached the ledger.
    expect(db.rpcCalls).toHaveLength(1)
  })

  it('grants a checkout session once even across two different fulfilling events', async () => {
    // completed[paid] and async_payment_succeeded can both arrive for one session; the
    // dedupe table can't catch that (different event ids) — the grant key must.
    const session = packSession()
    await deliver(stripeEvent('evt_a', 'checkout.session.completed', session))
    await deliver(stripeEvent('evt_b', 'checkout.session.async_payment_succeeded', session))

    expect(db.tables.credit_lots).toHaveLength(1)
    expect(db.tables.credit_lots[0]!.idempotency_key).toBe('purchase:cs_pack_1')
    expect(account().balance).toBe(SEED_BALANCE + 75_000)
    expect(db.tables.billing_transactions).toHaveLength(1)
  })

  it('stamps processed_at once the handler has run', async () => {
    seedSubscription()
    await deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))
    const row = db.tables.stripe_events[0]!
    expect(row).toMatchObject({ id: 'evt_1', type: 'invoice.paid' })
    expect(row.processed_at).toBeTruthy()
  })

  it('answers 500 without processing when the dedupe claim cannot be written', async () => {
    // Unable to guarantee we won't double-process → refuse the delivery entirely.
    db.failing.add('stripe_events:upsert')
    seedSubscription()
    await expect(deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).rejects.toMatchObject({ statusCode: 500 })
    expectUntouched()
  })

  it('rolls the claim back when the ledger write fails, so the retry re-runs it', async () => {
    seedSubscription()
    db.failingRpc.add('reset_plan_credits')
    const evt = stripeEvent('evt_retry', 'invoice.paid', invoice())

    await expect(deliver(evt)).rejects.toMatchObject({ statusCode: 500 })
    // A claim left behind would make Stripe's retry a no-op and lose the grant forever.
    expect(db.tables.stripe_events).toEqual([])
    // And the plan must not be applied off the back of a failed grant.
    expect(account().plan_key).toBe('free')

    db.failingRpc.clear()
    expect(await deliver(evt)).toEqual({ received: true })
    expect(account().balance).toBe(SEED_BALANCE + 800_000)
    expect(account().plan_key).toBe('sponsor')
  })

  it('rolls the claim back when the account write fails after a successful grant', async () => {
    seedSubscription()
    db.failing.add('credit_accounts:update')
    await expect(deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).rejects.toMatchObject({ statusCode: 500 })
    expect(db.tables.stripe_events).toEqual([])

    // The retry is safe precisely because the grant itself is keyed on the invoice id:
    // it re-runs without granting a second time.
    db.failing.clear()
    expect(await deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).toEqual({ received: true })
    expect(db.tables.credit_lots).toHaveLength(1)
    expect(account().balance).toBe(SEED_BALANCE + 800_000)
    expect(account().plan_key).toBe('sponsor')
  })
})

// ---------------------------------------------------------------------------

describe('checkout.session.completed — one-time credit pack', () => {
  it('acknowledges a pack purchase for a deleted account without granting', async () => {
    db.tables.credit_accounts = []
    expect(await deliver(stripeEvent('evt_1', 'checkout.session.completed', packSession()))).toEqual({ received: true })
    expect(db.rpcCalls).toEqual([])
    expect(db.tables.credit_lots).toEqual([])
  })

  it('grants the stamped credits, records the purchase and stores the customer id', async () => {
    expect(await deliver(stripeEvent('evt_1', 'checkout.session.completed', packSession()))).toEqual({ received: true })

    expect(db.tables.credit_lots[0]).toMatchObject({
      user_id: USER,
      source: 'purchase',
      amount: 75_000,
      remaining: 75_000,
      priority: 100,
      stripe_ref: 'cs_pack_1',
      idempotency_key: 'purchase:cs_pack_1',
      meta: { pack_id: 'cr75k' }
    })
    expect(account().balance).toBe(SEED_BALANCE + 75_000)

    expect(db.tables.billing_transactions[0]).toEqual({
      id: 'cs_pack_1',
      user_id: USER,
      kind: 'purchase',
      amount_cents: 1699,
      currency: 'usd',
      credits: 75_000,
      description: '75,000 credits',
      status: 'paid'
    })

    // First-ever Stripe interaction: remember the customer so later subscription events
    // (which carry no client_reference_id) can be mapped back to this user.
    expect(account().stripe_customer_id).toBe(CUSTOMER)
    // A pack purchase is NOT a plan.
    expect(account().plan_key).toBe('free')
  })

  it('grants exactly what was quoted at purchase time, even after the margin changes', async () => {
    // The stamped metadata is authoritative: a later margin change must not reprice a
    // pack the user already paid for.
    runtime.creditMarginPct = 1150
    await deliver(stripeEvent('evt_1', 'checkout.session.completed', packSession()))
    expect(db.tables.credit_lots[0]!.amount).toBe(75_000)
  })

  it('derives the grant from the pack when a legacy session carried no credits metadata', async () => {
    const session = packSession({ id: 'cs_legacy', metadata: { pack_id: 'cr20k' }, amount_total: 499 })
    await deliver(stripeEvent('evt_1', 'checkout.session.completed', session))
    expect(db.tables.credit_lots[0]!.amount).toBe(55_000) // $4.99 at the default margin
    expect(db.tables.billing_transactions[0]).toMatchObject({ amount_cents: 499, credits: 55_000 })
  })

  it('does not fulfil a session whose payment has not cleared yet', async () => {
    const pending = packSession({ payment_status: 'unpaid' })
    expect(await deliver(stripeEvent('evt_1', 'checkout.session.completed', pending))).toEqual({ received: true })
    expect(db.tables.credit_lots).toEqual([])
    expect(db.tables.billing_transactions).toEqual([])

    // …and grants it when the bank debit finally settles.
    await deliver(stripeEvent('evt_2', 'checkout.session.async_payment_succeeded', packSession()))
    expect(db.tables.credit_lots).toHaveLength(1)
    expect(account().balance).toBe(SEED_BALANCE + 75_000)
  })

  it('ignores a session it cannot attribute to a user', async () => {
    const orphan = packSession({ client_reference_id: null })
    expect(await deliver(stripeEvent('evt_1', 'checkout.session.completed', orphan))).toEqual({ received: true })
    expectUntouched()
  })

  it('ignores an async settlement for a subscription session (invoice.paid owns that grant)', async () => {
    const subSession = packSession({ id: 'cs_sub', mode: 'subscription', metadata: {} })
    expect(await deliver(stripeEvent('evt_1', 'checkout.session.async_payment_succeeded', subSession))).toEqual({
      received: true
    })
    expectUntouched()
  })

  it('skips a paid session whose metadata resolves to no credits rather than guessing', async () => {
    const broken = packSession({ metadata: { pack_id: 'cr_unknown' } })
    expect(await deliver(stripeEvent('evt_1', 'checkout.session.completed', broken))).toEqual({ received: true })
    expect(db.tables.credit_lots).toEqual([])
    expect(db.tables.billing_transactions).toEqual([])
  })
})

// ---------------------------------------------------------------------------

describe('checkout.session.completed — subscription', () => {
  it('records the customer and plan state but leaves the grant to invoice.paid', async () => {
    seedSubscription()
    const session = {
      id: 'cs_sub_1',
      object: 'checkout.session',
      mode: 'subscription',
      payment_status: 'paid',
      client_reference_id: USER,
      customer: CUSTOMER,
      subscription: 'sub_1',
      metadata: {}
    }
    expect(await deliver(stripeEvent('evt_1', 'checkout.session.completed', session))).toEqual({ received: true })

    expect(account()).toMatchObject({
      stripe_customer_id: CUSTOMER,
      plan_key: 'sponsor',
      subscription_status: 'active',
      current_period_end: PERIOD_END_ISO,
      cancel_at_period_end: false
    })
    expect(account().updated_at).not.toBe(SEEDED_AT)
    // Credits arrive with the invoice, never twice.
    expect(db.rpcCalls).toEqual([])
    expect(account().balance).toBe(SEED_BALANCE)
  })
})

// ---------------------------------------------------------------------------
// The recurring grant. Everything about the money is decided here.

describe('invoice.paid', () => {
  beforeEach(linkCustomer)

  it('grants the plan allotment, syncs the plan and writes the billing-history row', async () => {
    seedSubscription()
    expect(await deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).toEqual({ received: true })

    // $69.99/mo at the deployment's 480 % margin.
    expect(planCredits('sponsor', 480)).toBe(800_000)
    expect(db.tables.credit_lots[0]).toMatchObject({
      user_id: USER,
      source: 'subscription',
      amount: 800_000,
      priority: 20,
      // Use-it-or-lose-it: the lot dies with the billing period.
      expires_at: PERIOD_END_ISO,
      idempotency_key: 'in_1',
      stripe_ref: 'in_1'
    })
    expect(account().balance).toBe(SEED_BALANCE + 800_000)

    expect(account()).toMatchObject({
      plan_key: 'sponsor',
      subscription_status: 'active',
      current_period_end: PERIOD_END_ISO,
      cancel_at_period_end: false
    })

    expect(db.tables.billing_transactions[0]).toEqual({
      id: 'in_1',
      user_id: USER,
      kind: 'subscription',
      amount_cents: 6999,
      currency: 'usd',
      credits: 800_000,
      description: 'sponsor plan',
      plan_key: 'sponsor',
      invoice_url: 'https://invoice.stripe.test/in_1',
      stripe_ref: 'sub_1',
      status: 'paid'
    })
  })

  it('prices the grant from the deployment margin, not a hard-coded amount', async () => {
    // The whole point of deriving credits from the fixed USD price: raise the margin (or
    // the provider's list price) and the same $69.99 buys fewer credits, no code change.
    runtime.creditMarginPct = 1150
    seedSubscription()
    await deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))
    expect(db.tables.credit_lots[0]!.amount).toBe(planCredits('sponsor', 1150))
    expect(db.tables.credit_lots[0]!.amount).toBe(370_000)
  })

  it('grants the supporter allotment for the supporter price', async () => {
    seedSubscription({
      items: { object: 'list', data: [{ id: 'si_1', price: { id: SUPPORTER_MONTHLY }, current_period_end: PERIOD_END_UNIX }] }
    })
    await deliver(stripeEvent('evt_1', 'invoice.paid', invoice({ amount_paid: 999 })))
    expect(db.tables.credit_lots[0]!.amount).toBe(115_000)
    expect(account().plan_key).toBe('supporter')
    expect(db.tables.billing_transactions[0]).toMatchObject({ amount_cents: 999, description: 'supporter plan' })
  })

  it('replaces last period\'s plan credits on renewal instead of stacking them', async () => {
    seedSubscription()
    await deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))
    await deliver(stripeEvent('evt_2', 'invoice.paid', invoice({ id: 'in_2' })))

    expect(db.tables.credit_lots).toHaveLength(2)
    expect(db.tables.credit_lots[0]!.remaining).toBe(0)
    expect(db.tables.credit_lots[1]!.remaining).toBe(800_000)
    expect(account().balance).toBe(SEED_BALANCE + 800_000)
  })

  it('reads the period end from the legacy top-level field too', async () => {
    // Webhooks arrive in the endpoint's configured API version, which may predate the
    // move of current_period_end onto the subscription item.
    seedSubscription({
      current_period_end: PERIOD_END_UNIX,
      items: { object: 'list', data: [{ id: 'si_1', price: { id: SPONSOR_MONTHLY } }] }
    })
    await deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))
    expect(db.tables.credit_lots[0]!.expires_at).toBe(PERIOD_END_ISO)
    expect(account().current_period_end).toBe(PERIOD_END_ISO)
  })

  it('ignores an invoice that belongs to no subscription', async () => {
    const oneOff = invoice({ parent: null })
    expect(await deliver(stripeEvent('evt_1', 'invoice.paid', oneOff))).toEqual({ received: true })
    expectUntouched()
    expect(stripeApi.calls).toEqual([])
  })

  it('grants nothing for a price this deployment does not sell', async () => {
    // A price from another environment must never be mapped to a plan by guesswork.
    seedSubscription({
      items: { object: 'list', data: [{ id: 'si_1', price: { id: 'price_from_another_account' }, current_period_end: PERIOD_END_UNIX }] }
    })
    expect(await deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).toEqual({ received: true })
    expectUntouched()
  })

  it('grants nothing for an invoice it cannot map to a user', async () => {
    seedSubscription({ customer: 'cus_stranger' })
    expect(await deliver(stripeEvent('evt_1', 'invoice.paid', invoice({ customer: 'cus_stranger' })))).toEqual({
      received: true
    })
    expectUntouched()
  })

  it('maps the invoice through the subscription metadata when the customer is unknown here', async () => {
    // Checkout stamps user_id on the subscription; that survives a customer id we never
    // stored (e.g. the account row was restored from a backup).
    seedSubscription({ customer: 'cus_never_seen', metadata: { user_id: USER } })
    await deliver(stripeEvent('evt_1', 'invoice.paid', invoice({ customer: 'cus_never_seen' })))
    expect(account().balance).toBe(SEED_BALANCE + 800_000)
    expect(account().plan_key).toBe('sponsor')
  })

  it('acknowledges a renewal for a deleted account without touching the ledger', async () => {
    // /api/account/delete cancels first, but an invoice paid a moment before can
    // still arrive after the account (and its credit row) is gone. A 500 here
    // would have Stripe retry for days against a foreign key that can never hold.
    seedSubscription({ metadata: { user_id: USER } })
    db.tables.credit_accounts = []
    expect(await deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).toEqual({ received: true })
    expect(db.rpcCalls).toEqual([])
    expect(db.tables.credit_lots).toEqual([])
    expect(db.tables.billing_transactions).toEqual([])
  })

  it('leaves the event unacknowledged when Stripe cannot return the subscription', async () => {
    // No subscription → no plan → we must NOT ack, or the grant is lost.
    await expect(deliver(stripeEvent('evt_1', 'invoice.paid', invoice()))).rejects.toMatchObject({ statusCode: 500 })
    expect(db.tables.stripe_events).toEqual([])
    expectUntouched()
  })
})

// ---------------------------------------------------------------------------

describe('customer.subscription.updated', () => {
  beforeEach(() => {
    account().stripe_customer_id = CUSTOMER
    account().plan_key = 'sponsor'
    account().subscription_status = 'active'
  })

  it('syncs plan, status, period end and the cancel-at-period-end flag', async () => {
    const sub = subscription({
      status: 'past_due',
      cancel_at_period_end: true,
      items: { object: 'list', data: [{ id: 'si_1', price: { id: SUPPORTER_MONTHLY }, current_period_end: PERIOD_END_UNIX }] }
    })
    expect(await deliver(stripeEvent('evt_1', 'customer.subscription.updated', sub))).toEqual({ received: true })

    expect(account()).toMatchObject({
      plan_key: 'supporter',
      subscription_status: 'past_due',
      current_period_end: PERIOD_END_ISO,
      cancel_at_period_end: true
    })
    // State only — a plan change never moves the balance.
    expect(account().balance).toBe(SEED_BALANCE)
    expect(db.rpcCalls).toEqual([])
  })

  it('never nulls the live plan when the price is unrecognised', async () => {
    // Dropping the undefined key is what stops a partial patch from silently
    // downgrading a paying customer to free.
    const sub = subscription({
      status: 'unpaid',
      items: { object: 'list', data: [{ id: 'si_1', price: { id: 'price_unknown' }, current_period_end: PERIOD_END_UNIX }] }
    })
    await deliver(stripeEvent('evt_1', 'customer.subscription.updated', sub))
    expect(account().plan_key).toBe('sponsor')
    expect(account().subscription_status).toBe('unpaid')
  })

  it('ignores a subscription for a customer this deployment does not know', async () => {
    const sub = subscription({ customer: 'cus_stranger', status: 'canceled' })
    expect(await deliver(stripeEvent('evt_1', 'customer.subscription.updated', sub))).toEqual({ received: true })
    expect(account().plan_key).toBe('sponsor')
    expect(account().subscription_status).toBe('active')
    expect(account().updated_at).toBe(SEEDED_AT)
  })
})

describe('customer.subscription.deleted', () => {
  it('returns the account to free without touching credits already paid for', async () => {
    account().stripe_customer_id = CUSTOMER
    account().plan_key = 'sponsor'
    account().cancel_at_period_end = true
    db.tables.credit_lots.push({
      id: 'lot-purchased',
      user_id: USER,
      source: 'purchase',
      amount: 75_000,
      remaining: 75_000,
      idempotency_key: 'purchase:cs_old'
    })

    expect(await deliver(stripeEvent('evt_1', 'customer.subscription.deleted', subscription()))).toEqual({
      received: true
    })
    expect(account()).toMatchObject({
      plan_key: 'free',
      subscription_status: 'canceled',
      cancel_at_period_end: false
    })
    // Purchased lots survive a cancellation — they were paid for separately.
    expect(account().balance).toBe(SEED_BALANCE)
    expect(db.tables.credit_lots[0]!.remaining).toBe(75_000)
  })
})

describe('invoice.payment_failed', () => {
  it('marks the account past_due and changes nothing else', async () => {
    account().stripe_customer_id = CUSTOMER
    account().plan_key = 'sponsor'
    account().current_period_end = PERIOD_END_ISO

    expect(await deliver(stripeEvent('evt_1', 'invoice.payment_failed', invoice()))).toEqual({ received: true })

    expect(account().subscription_status).toBe('past_due')
    // Credits already granted stand until they expire; the plan is not revoked here.
    expect(account().plan_key).toBe('sponsor')
    expect(account().current_period_end).toBe(PERIOD_END_ISO)
    expect(account().balance).toBe(SEED_BALANCE)
    expect(stripeApi.calls).toEqual([])
  })

  it('ignores a failure for a customer this deployment does not know', async () => {
    expect(await deliver(stripeEvent('evt_1', 'invoice.payment_failed', invoice({ customer: 'cus_stranger' })))).toEqual({
      received: true
    })
    expect(account().subscription_status).toBeNull()
    expect(account().updated_at).toBe(SEEDED_AT)
  })
})

describe('event types this endpoint does not act on', () => {
  it('acknowledges and records them without touching any account', async () => {
    // Stripe delivers whatever the endpoint is subscribed to; anything unrecognised must
    // be a clean 200 (an error here would put the endpoint into retry/disable).
    const res = await deliver(
      stripeEvent('evt_pi', 'payment_intent.succeeded', { id: 'pi_1', object: 'payment_intent', amount: 6999 })
    )
    expect(res).toEqual({ received: true })
    expect(db.tables.stripe_events[0]).toMatchObject({ id: 'evt_pi', type: 'payment_intent.succeeded' })
    expect(db.tables.stripe_events[0]!.processed_at).toBeTruthy()
    expectUntouched()
  })
})
