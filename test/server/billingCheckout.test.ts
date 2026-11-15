// @vitest-environment node
//
// The three Stripe SESSION-CREATION routes — `server/api/billing/checkout.post.ts`,
// `checkout-credits.post.ts` and `portal.post.ts` — run end to end against the house
// harness (Nitro auto-imports on globalThis, `#supabase/server` mocked for auth,
// `serviceRoleClient` replaced with an in-memory PostgREST stand-in, `#app/nuxt` for
// runtimeConfig). Only the `stripe` SDK itself is faked: `getStripe`, `priceIdFor`,
// `stripeEnv`, `authUserId`, `ensureCustomer` and `resolveCustomer` all execute for
// real, so what these tests assert is literally the payload a live deploy would hand
// Stripe.
//
// These are the routes where a mistake costs real money, so what they protect is:
//
//   * nothing is purchasable without a session — all three are 401 first, before a
//     Stripe client is even constructed;
//   * THE CALLER NEVER NAMES A PRICE. The body carries a plan key or a pack id which
//     is resolved against the server-side catalogue (isPaidPlan → priceIdFor env,
//     creditPack → priceCents). A Stripe price id, a raw amount or a credit count in
//     the body is refused or ignored — never forwarded;
//   * the session is bound to the caller (customer + client_reference_id + metadata),
//     because the webhook grants credits from exactly those fields, and the stamped
//     credit amount is the one the user was quoted at the deployment's margin — and it
//     stays stamped at that quote when the margin later moves;
//   * every write is scoped to the caller's own credit_accounts row, and the portal
//     only ever opens for the caller's OWN stored customer id;
//   * a half-configured deploy fails closed with 503 rather than charging wrongly,
//     wherever its secrets live (process.env, the Workers env binding, runtimeConfig);
//   * retries are safe: a dangling pointer (test → live key switch, or a customer
//     deleted in the dashboard) self-heals instead of 500ing forever, a failed attempt
//     never leaves a second Stripe customer behind, and a Stripe OUTAGE is not mistaken
//     for a stale pointer (which would detach a live subscription).

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler, getRequestURL } from 'h3'
import {
  CREDIT_PACKS,
  creditPack,
  creditPackProductName,
  packCredits,
  parseCreditAmount
} from '~/billing/plans'
import { DEFAULT_CREDIT_MARGIN_PCT } from '~/billing/pricing'

// ---- what the routes send to Stripe -------------------------------------------

interface LineItem {
  price?: string
  quantity: number
  price_data?: { currency: string; unit_amount: number; product_data: { name: string } }
}

interface CheckoutParams {
  mode: string
  customer: string
  line_items: LineItem[]
  client_reference_id?: string
  subscription_data?: { metadata?: Record<string, string> }
  payment_intent_data?: { metadata?: Record<string, string> }
  metadata?: Record<string, string>
  allow_promotion_codes?: boolean
  success_url: string
  cancel_url: string
}

interface PortalParams {
  customer: string
  return_url: string
}

interface CustomerParams {
  email?: string
  metadata?: Record<string, string>
}

// ---- in-memory database --------------------------------------------------------

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  credit_accounts: [] as Row[]
}))

const authState = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  /** Verified claims per mobile Bearer token. */
  tokens: {} as Record<string, Record<string, unknown>>
}))

const cfgState = vi.hoisted(() => ({
  runtimeConfig: {} as { public: { creditMarginPct?: unknown }; stripe?: Record<string, string> }
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

// The subscription route resolves its caller through requestUserClaims (cookie OR
// the mobile app's Bearer token; its own contract is held by requestUser.test.ts).
// This stand-in keeps that contract: a Bearer header is verified on its own and is
// a 401 when unknown, never a fall-through to the cookie.
vi.mock('~~/server/utils/requestUser', () => ({
  requestUserClaims: vi.fn(async (event: { headers?: Headers }) => {
    const authorization = event.headers?.get('authorization')
    if (!authorization) return authState.user
    const claims = authState.tokens[authorization.replace(/^Bearer\s+/i, '')]
    if (!claims) {
      const fail = (globalThis as unknown as { createError: typeof createError }).createError
      throw fail({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
    }
    return claims
  })
}))

// `useRuntimeConfig` is rewritten by the unimport transform into an import from
// `#app/nuxt` (see generate.post.test.ts); the globalThis shim below covers the
// case where it is read off the global instead.
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => cfgState.runtimeConfig }))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { col: string; value: unknown }

  /** A thenable query builder covering the subset of PostgREST these routes use. */
  class Query {
    private filters: Filter[] = []
    private selected = false
    private cols: string[] | null = null
    private one: 'single' | 'maybe' | null = null

    constructor(
      private table: string,
      private op: 'select' | 'insert' | 'update',
      private payload?: Row
    ) {}

    eq(col: string, value: unknown) { this.filters.push({ col, value }); return this }
    select(cols?: string) {
      this.selected = true
      // Honour the projection: a column the caller did not ask for comes back
      // undefined, exactly as PostgREST would, so reading an unselected field is a
      // test failure rather than an accident that works only in-memory.
      if (cols) this.cols = cols.split(',').map((c) => c.trim()).filter(Boolean)
      return this
    }
    single() { this.one = 'single'; this.selected = true; return this }
    maybeSingle() { this.one = 'maybe'; this.selected = true; return this }

    private rows(): Row[] {
      // These routes only ever touch credit_accounts; anything else is a mistake.
      if (this.table !== 'credit_accounts') throw new Error(`unexpected table ${this.table}`)
      return db.credit_accounts
    }

    private matches(row: Row): boolean {
      return this.filters.every((f) => row[f.col] === f.value)
    }

    private project(row: Row): Row {
      if (!this.cols || this.cols.includes('*')) return { ...row }
      return Object.fromEntries(this.cols.map((c) => [c, row[c]]))
    }

    private shape(list: Row[]) {
      const out = list.map((r) => this.project(r))
      if (this.one === 'single') {
        return out.length === 1
          ? { data: out[0], error: null }
          : { data: null, error: { message: 'expected exactly one row' } }
      }
      if (this.one === 'maybe') {
        // PostgREST's maybeSingle is "0 or 1" — more than one row is an error, not
        // a silent first-row pick.
        return out.length > 1
          ? { data: null, error: { message: 'multiple rows returned' } }
          : { data: out[0] ?? null, error: null }
      }
      return { data: out, error: null }
    }

    private run() {
      const rows = this.rows()
      switch (this.op) {
        case 'select':
          return this.shape(rows.filter((r) => this.matches(r)))
        case 'insert': {
          const added = { ...(this.payload as Row) }
          rows.push(added)
          return this.selected ? this.shape([added]) : { data: null, error: null }
        }
        case 'update': {
          const hit = rows.filter((r) => this.matches(r))
          for (const r of hit) Object.assign(r, this.payload)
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
      from: (table: string) => ({
        select: (cols?: string) => new Query(table, 'select').select(cols),
        insert: (payload: Row) => new Query(table, 'insert', payload),
        update: (payload: Row) => new Query(table, 'update', payload)
      })
    })
  }
})

// ---- Stripe SDK fake -----------------------------------------------------------
// Records every call the routes make so the tests can assert the exact request, and
// answers `resource_missing` for a customer id this "account" has never issued —
// the failure mode `resolveCustomer` exists to absorb. `retrieveError` / `sessionErrors`
// inject the OTHER failures (an outage, a declined API call) that must NOT be absorbed.

const stripe = vi.hoisted(() => ({
  keys: [] as string[],
  customers: new Map<string, { id: string; deleted?: boolean }>(),
  created: [] as CustomerParams[],
  checkouts: [] as CheckoutParams[],
  portals: [] as PortalParams[],
  retrieveError: null as unknown,
  sessionErrors: [] as unknown[],
  seq: 0
}))

vi.mock('stripe', () => {
  class FakeStripe {
    static createFetchHttpClient() { return {} }
    static createSubtleCryptoProvider() { return {} }

    customers = {
      retrieve: async (id: string) => {
        if (stripe.retrieveError) throw stripe.retrieveError
        const found = stripe.customers.get(id)
        if (!found) {
          throw Object.assign(new Error(`No such customer: '${id}'`), {
            type: 'StripeInvalidRequestError',
            code: 'resource_missing',
            statusCode: 400
          })
        }
        return found
      },
      create: async (params: CustomerParams) => {
        stripe.created.push(params)
        const row = { id: `cus_made_${++stripe.seq}` }
        stripe.customers.set(row.id, row)
        return row
      }
    }

    checkout = {
      sessions: {
        create: async (params: CheckoutParams) => {
          const boom = stripe.sessionErrors.shift()
          if (boom) throw boom
          stripe.checkouts.push(params)
          return { id: `cs_${++stripe.seq}`, url: `https://checkout.stripe.test/${params.mode}` }
        }
      }
    }

    billingPortal = {
      sessions: {
        create: async (params: PortalParams) => {
          stripe.portals.push(params)
          return { id: `bps_${++stripe.seq}`, url: `https://portal.stripe.test/${params.customer}` }
        }
      }
    }

    constructor(key: string) {
      stripe.keys.push(key)
    }
  }

  return { default: FakeStripe } as unknown as typeof import('stripe')
})

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestURL = getRequestURL
  g.readBody = vi.fn(async () => bodyToReturn)
  g.useRuntimeConfig = () => cfgState.runtimeConfig
})

type Handler = (event: unknown) => Promise<{ url: string | null }>
let checkout: Handler
let checkoutCredits: Handler
let portal: Handler

beforeAll(async () => {
  checkout = (await import('~~/server/api/billing/checkout.post')).default as unknown as Handler
  checkoutCredits = (await import('~~/server/api/billing/checkout-credits.post')).default as unknown as Handler
  portal = (await import('~~/server/api/billing/portal.post')).default as unknown as Handler
})

// ---- fixtures ------------------------------------------------------------------

const USER = 'user-1'
const ORIGIN = 'https://app.nexow.ai'

/** The Price IDs this "deploy" has configured — the ONLY prices a caller can reach. */
const PRICES = {
  STRIPE_PRICE_SUPPORTER_MONTHLY: 'price_supporter_monthly',
  STRIPE_PRICE_SUPPORTER_YEARLY: 'price_supporter_yearly',
  STRIPE_PRICE_SPONSOR_MONTHLY: 'price_sponsor_monthly',
  STRIPE_PRICE_SPONSOR_YEARLY: 'price_sponsor_yearly'
}

/** How the request reaches the deploy: which host it was addressed to, and (on the
 *  Workers preset) the request-scoped env binding secrets actually arrive in. */
interface Req {
  host?: string
  proto?: string
  env?: Record<string, string>
  /** The mobile app's `Authorization: Bearer <token>`; the web sends a cookie instead. */
  bearer?: string
}

function eventFor(path: string, req: Req = {}) {
  return {
    path,
    headers: new Headers(req.bearer ? { authorization: `Bearer ${req.bearer}` } : {}),
    node: {
      req: {
        url: path,
        headers: { host: req.host ?? 'app.nexow.ai', 'x-forwarded-proto': req.proto ?? 'https' }
      }
    },
    context: req.env ? { cloudflare: { env: req.env } } : {}
  } as unknown
}

function startCheckout(body: unknown, req?: Req) {
  bodyToReturn = body
  return checkout(eventFor('/api/billing/checkout', req))
}

function startCredits(body: unknown, req?: Req) {
  bodyToReturn = body
  return checkoutCredits(eventFor('/api/billing/checkout-credits', req))
}

function openPortal(body?: unknown, req?: Req) {
  bodyToReturn = body
  return portal(eventFor('/api/billing/portal', req))
}

/** The credit_accounts row the signup trigger creates for every user. */
function account(userId: string): Row {
  return db.credit_accounts.find((r) => r.user_id === userId) as Row
}

/** A live customer belonging to somebody else — the thing a caller tries to steer to. */
function seedOtherAccount() {
  stripe.customers.set('cus_victim', { id: 'cus_victim' })
  const row = { user_id: 'user-2', stripe_customer_id: 'cus_victim' }
  db.credit_accounts.push(row)
  return row
}

beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_deploy'
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test'
  for (const [key, value] of Object.entries(PRICES)) process.env[key] = value

  cfgState.runtimeConfig = { public: { creditMarginPct: DEFAULT_CREDIT_MARGIN_PCT } }
  db.credit_accounts = [{ user_id: USER, stripe_customer_id: null }]
  authState.user = { sub: USER, email: 'buyer@example.com' }
  authState.tokens = {}

  stripe.keys = []
  stripe.customers = new Map()
  stripe.created = []
  stripe.checkouts = []
  stripe.portals = []
  stripe.retrieveError = null
  stripe.sessionErrors = []
  stripe.seq = 0
  bodyToReturn = undefined
})

// ---------------------------------------------------------------------------

describe('every billing session route', () => {
  it('refuses an unauthenticated caller before constructing a Stripe client', async () => {
    authState.user = null
    bodyToReturn = { plan: 'supporter', packId: 'cr20k' }

    for (const route of [checkout, checkoutCredits, portal]) {
      await expect(route(eventFor('/api/billing/x'))).rejects.toMatchObject({ statusCode: 401 })
    }
    expect(stripe.keys).toHaveLength(0)
    expect(stripe.checkouts).toHaveLength(0)
    expect(stripe.portals).toHaveLength(0)
  })

  it('refuses a session whose token carries no subject', async () => {
    // A token we cannot map to an account must never be allowed to buy anything —
    // the webhook would have nobody to grant the credits to.
    authState.user = { email: 'buyer@example.com' }
    bodyToReturn = { plan: 'supporter', packId: 'cr20k' }

    for (const route of [checkout, checkoutCredits, portal]) {
      await expect(route(eventFor('/api/billing/x'))).rejects.toMatchObject({ statusCode: 401 })
    }
    expect(stripe.checkouts).toHaveLength(0)
  })

  it('binds to the `id` claim when the session carries no `sub`', async () => {
    // serverSupabaseUser returns JWT claims on one path and a User row on another; the
    // grant must land on the same account either way, never on the string "undefined".
    authState.user = { id: USER, email: 'buyer@example.com' }

    await startCheckout({ plan: 'supporter' })
    await startCredits({ packId: 'cr20k' })

    expect(stripe.created).toEqual([{ email: 'buyer@example.com', metadata: { user_id: USER } }])
    for (const session of stripe.checkouts) expect(session.client_reference_id).toBe(USER)
    expect(stripe.checkouts[1]!.metadata!.user_id).toBe(USER)
  })

  it('fails closed with 503 when the deploy has no Stripe secret key', async () => {
    delete process.env.STRIPE_SECRET_KEY
    account(USER).stripe_customer_id = 'cus_stored'
    stripe.customers.set('cus_stored', { id: 'cus_stored' })

    await expect(startCheckout({ plan: 'supporter' })).rejects.toMatchObject({ statusCode: 503 })
    await expect(startCredits({ packId: 'cr20k' })).rejects.toMatchObject({ statusCode: 503 })
    await expect(openPortal()).rejects.toMatchObject({ statusCode: 503 })

    expect(stripe.checkouts).toHaveLength(0)
    expect(stripe.portals).toHaveLength(0)
    expect(stripe.created).toHaveLength(0)
  })

  it('reads its secrets from the Workers env binding in preference to process.env', async () => {
    // On the Cloudflare preset the dashboard secrets arrive per-request on
    // event.context.cloudflare.env and are NOT mirrored onto process.env — a deploy
    // that only read process.env would charge against the wrong (or no) account.
    process.env.STRIPE_SECRET_KEY = 'sk_stale_process_env'
    process.env.STRIPE_PRICE_SUPPORTER_MONTHLY = 'price_stale_process_env'

    await startCheckout({ plan: 'supporter' }, {
      env: {
        STRIPE_SECRET_KEY: 'sk_live_binding',
        STRIPE_PRICE_SUPPORTER_MONTHLY: 'price_live_binding'
      }
    })

    expect(stripe.keys).toEqual(['sk_live_binding'])
    expect(stripe.checkouts[0]!.line_items[0]!.price).toBe('price_live_binding')
  })

  it('accepts secrets wired through runtimeConfig.stripe instead of raw env', async () => {
    for (const key of ['STRIPE_SECRET_KEY', ...Object.keys(PRICES)]) delete process.env[key]
    cfgState.runtimeConfig = {
      public: { creditMarginPct: DEFAULT_CREDIT_MARGIN_PCT },
      stripe: { secretKey: 'sk_from_runtime_config', priceSupporterYearly: 'price_rc_yearly' }
    }

    await startCheckout({ plan: 'supporter', interval: 'yearly' })
    expect(stripe.keys).toEqual(['sk_from_runtime_config'])
    expect(stripe.checkouts[0]!.line_items[0]!.price).toBe('price_rc_yearly')

    // Only the key that was wired resolves; the rest of the catalogue is still unsold.
    await expect(startCheckout({ plan: 'sponsor', interval: 'monthly' })).rejects.toMatchObject({
      statusCode: 503
    })
  })

  it('propagates a Stripe outage instead of mistaking it for a stale customer', async () => {
    // resolveCustomer only self-heals on `resource_missing`. If a rate-limit or a 500
    // were also swallowed, a user with a LIVE subscription would silently get a second
    // customer — new card on file, old subscription orphaned, support ticket for life.
    account(USER).stripe_customer_id = 'cus_live'
    stripe.customers.set('cus_live', { id: 'cus_live' })
    stripe.retrieveError = Object.assign(new Error('Too many requests'), {
      type: 'StripeRateLimitError',
      code: 'rate_limit',
      statusCode: 429
    })

    await expect(startCheckout({ plan: 'supporter' })).rejects.toThrow('Too many requests')
    await expect(startCredits({ packId: 'cr20k' })).rejects.toThrow('Too many requests')
    await expect(openPortal()).rejects.toThrow('Too many requests')

    expect(stripe.created).toHaveLength(0)
    expect(stripe.checkouts).toHaveLength(0)
    expect(stripe.portals).toHaveLength(0)
    // …and above all: the pointer to the live customer is still there.
    expect(account(USER).stripe_customer_id).toBe('cus_live')
  })
})

describe('POST /api/billing/checkout', () => {
  it('creates a subscription session bound to the caller and the request origin', async () => {
    const res = await startCheckout({ plan: 'supporter', interval: 'monthly' })

    // The client is built from the deploy's own secret, never anything in the body.
    expect(stripe.keys).toEqual(['sk_test_deploy'])
    // The customer carries the mapping the webhook falls back on.
    expect(stripe.created).toEqual([{ email: 'buyer@example.com', metadata: { user_id: USER } }])

    const customer = account(USER).stripe_customer_id as string
    expect(customer).toMatch(/^cus_made_/)

    expect(stripe.checkouts).toHaveLength(1)
    expect(stripe.checkouts[0]).toMatchObject({
      mode: 'subscription',
      customer,
      line_items: [{ price: PRICES.STRIPE_PRICE_SUPPORTER_MONTHLY, quantity: 1 }],
      client_reference_id: USER,
      subscription_data: { metadata: { user_id: USER } },
      allow_promotion_codes: true,
      success_url: `${ORIGIN}/?billing=success`,
      cancel_url: `${ORIGIN}/?billing=cancelled`
    })
    expect(res.url).toBe('https://checkout.stripe.test/subscription')
  })

  // The whole point of the plan/interval indirection: a caller who can name a price
  // can name a $0.01 one and subscribe to Sponsor for a cent.
  it('never lets the caller name the price — the catalogue does', async () => {
    await startCheckout({
      plan: 'supporter',
      interval: 'monthly',
      price: 'price_one_cent',
      priceId: 'price_one_cent',
      line_items: [{ price: 'price_one_cent', quantity: 1 }],
      amount: 1,
      customer: 'cus_somebody_else'
    })

    const session = stripe.checkouts[0] as CheckoutParams
    expect(session.line_items).toEqual([{ price: PRICES.STRIPE_PRICE_SUPPORTER_MONTHLY, quantity: 1 }])
    expect(session.customer).toBe(account(USER).stripe_customer_id)
    expect(JSON.stringify(session)).not.toContain('price_one_cent')
    expect(JSON.stringify(session)).not.toContain('cus_somebody_else')
  })

  it('refuses anything that is not a purchasable plan key', async () => {
    // 'free' and 'partner' are real plans but not sellable here; the rest are the
    // shapes an attacker reaches for once they notice the field is a lookup key.
    for (const plan of ['free', 'partner', 'Supporter', 'price_one_cent', '', undefined]) {
      await expect(startCheckout({ plan, interval: 'monthly' })).rejects.toMatchObject({ statusCode: 400 })
    }
    for (const plan of [['supporter'], { toString: () => 'supporter' }, 0, true]) {
      await expect(startCheckout({ plan, interval: 'monthly' })).rejects.toMatchObject({ statusCode: 400 })
    }
    await expect(startCheckout(null)).rejects.toMatchObject({ statusCode: 400 })

    // Validation happens before Stripe is touched at all — no client, no customer.
    expect(stripe.keys).toHaveLength(0)
    expect(stripe.created).toHaveLength(0)
    expect(stripe.checkouts).toHaveLength(0)
  })

  it('uses the yearly price only for interval "yearly", and monthly for anything else', async () => {
    await startCheckout({ plan: 'sponsor', interval: 'yearly' })
    expect((stripe.checkouts[0] as CheckoutParams).line_items[0]!.price).toBe(PRICES.STRIPE_PRICE_SPONSOR_YEARLY)

    // An unrecognised interval must collapse to a REAL configured price rather than
    // being pasted into the env lookup (STRIPE_PRICE_SPONSOR_QUARTERLY → 503).
    await startCheckout({ plan: 'sponsor', interval: 'quarterly' })
    expect((stripe.checkouts[1] as CheckoutParams).line_items[0]!.price).toBe(PRICES.STRIPE_PRICE_SPONSOR_MONTHLY)
  })

  it('fails closed when this deploy has no price configured for that plan/interval', async () => {
    delete process.env.STRIPE_PRICE_SPONSOR_YEARLY
    await expect(startCheckout({ plan: 'sponsor', interval: 'yearly' })).rejects.toMatchObject({ statusCode: 503 })

    // A blank var is the likelier misconfiguration than an absent one, and Stripe would
    // reject `price: ''` only AFTER we minted a customer — treat it as unconfigured.
    process.env.STRIPE_PRICE_SPONSOR_YEARLY = ''
    await expect(startCheckout({ plan: 'sponsor', interval: 'yearly' })).rejects.toMatchObject({ statusCode: 503 })

    // A checkout that cannot happen must not leave a half-made Stripe customer behind.
    expect(stripe.created).toHaveLength(0)
    expect(stripe.checkouts).toHaveLength(0)

    // …and the other interval still sells.
    await expect(startCheckout({ plan: 'sponsor', interval: 'monthly' })).resolves.toMatchObject({
      url: expect.any(String)
    })
  })

  it('reuses the customer already on the account instead of minting a second', async () => {
    stripe.customers.set('cus_stored', { id: 'cus_stored' })
    account(USER).stripe_customer_id = 'cus_stored'

    await startCheckout({ plan: 'supporter' })
    expect(stripe.created).toHaveLength(0)
    expect((stripe.checkouts[0] as CheckoutParams).customer).toBe('cus_stored')
  })

  it('recovers from a stored customer this Stripe account has never issued', async () => {
    // A test-mode id left behind by a key switch used to 500 every purchase. Checkout
    // must still complete, on a fresh customer, with the dangling pointer replaced.
    account(USER).stripe_customer_id = 'cus_from_test_mode'

    await startCheckout({ plan: 'supporter' })
    const used = (stripe.checkouts[0] as CheckoutParams).customer
    expect(used).not.toBe('cus_from_test_mode')
    expect(account(USER).stripe_customer_id).toBe(used)
  })

  it('replaces a customer that was deleted in the Stripe dashboard', async () => {
    // Stripe answers a deleted customer with `{ deleted: true }` and HTTP 200, not
    // resource_missing — a different branch, same required outcome. Passing a deleted
    // customer to Checkout is an API error, so the sale would fail on every retry.
    account(USER).stripe_customer_id = 'cus_deleted'
    stripe.customers.set('cus_deleted', { id: 'cus_deleted', deleted: true })

    await startCheckout({ plan: 'supporter' })
    const used = (stripe.checkouts[0] as CheckoutParams).customer
    expect(used).toMatch(/^cus_made_/)
    expect(account(USER).stripe_customer_id).toBe(used)
    expect(stripe.created).toHaveLength(1)
  })

  it('writes the new customer onto the caller\'s row and no one else\'s', async () => {
    const other = seedOtherAccount()

    await startCheckout({ plan: 'supporter' })

    expect(account(USER).stripe_customer_id).toBe((stripe.checkouts[0] as CheckoutParams).customer)
    // Not even an updated_at may land on a row that isn't the caller's: an unscoped
    // update would repoint every account in the table at one Stripe customer.
    expect(other).toEqual({ user_id: 'user-2', stripe_customer_id: 'cus_victim' })
  })

  it('reuses the customer it already minted when a failed checkout is retried', async () => {
    // The customer is persisted BEFORE the session call, so a Stripe hiccup (or the
    // user double-clicking through it) must not accumulate duplicate customers.
    stripe.sessionErrors = [Object.assign(new Error('api_error'), { statusCode: 500 })]

    await expect(startCheckout({ plan: 'supporter' })).rejects.toThrow('api_error')
    const minted = account(USER).stripe_customer_id as string
    expect(minted).toMatch(/^cus_made_/)
    expect(stripe.checkouts).toHaveLength(0)

    await expect(startCheckout({ plan: 'supporter' })).resolves.toMatchObject({ url: expect.any(String) })
    expect(stripe.created).toHaveLength(1)
    expect((stripe.checkouts[0] as CheckoutParams).customer).toBe(minted)
    expect(account(USER).stripe_customer_id).toBe(minted)
  })

  it('sends Stripe back to the origin the request actually arrived on', async () => {
    // Return URLs are derived per-request (the proxy-set Host), not baked in, so a
    // preview deploy or a localhost dev server returns to itself after paying.
    await startCheckout({ plan: 'supporter' }, { host: 'localhost:3000', proto: 'http' })

    expect(stripe.checkouts[0]).toMatchObject({
      success_url: 'http://localhost:3000/?billing=success',
      cancel_url: 'http://localhost:3000/?billing=cancelled'
    })
  })

  it('accepts the mobile app, which signs in with a Bearer token and no cookie', async () => {
    authState.user = null
    authState.tokens = { 'mobile-token': { sub: USER, email: 'buyer@example.com' } }

    const res = await startCheckout({ plan: 'supporter' }, { bearer: 'mobile-token' })

    expect(stripe.checkouts).toHaveLength(1)
    expect(stripe.checkouts[0]).toMatchObject({
      client_reference_id: USER,
      subscription_data: { metadata: { user_id: USER } }
    })
    expect(res.url).toBe('https://checkout.stripe.test/subscription')
  })

  it('refuses an invalid Bearer token even when a cookie session is present', async () => {
    authState.tokens = {}

    await expect(startCheckout({ plan: 'supporter' }, { bearer: 'forged' })).rejects.toMatchObject({
      statusCode: 401
    })
    expect(stripe.checkouts).toHaveLength(0)
  })
})

describe('POST /api/billing/checkout-credits', () => {
  it('charges the catalogue price and stamps the grant it quoted', async () => {
    const pack = creditPack('cr250k')!
    const credits = packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT)
    const meta = { user_id: USER, pack_id: 'cr250k', credits: String(credits) }

    const res = await startCredits({ packId: 'cr250k' })
    const session = stripe.checkouts[0] as CheckoutParams

    // A single charge, not a subscription — the webhook branches on this.
    expect(session.mode).toBe('payment')
    expect(session.line_items).toEqual([
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: pack.priceCents,
          product_data: { name: creditPackProductName(credits) }
        }
      }
    ])
    // Both copies of the metadata: fulfillment reads the session, a lone
    // payment_intent.succeeded reads the intent.
    expect(session.metadata).toEqual(meta)
    expect(session.payment_intent_data).toEqual({ metadata: meta })
    expect(session.client_reference_id).toBe(USER)
    // The literal placeholder is what lets the return page self-fulfil the grant.
    expect(session.success_url).toBe(`${ORIGIN}/?billing=credits&pack=cr250k&session_id={CHECKOUT_SESSION_ID}`)
    expect(session.cancel_url).toBe(`${ORIGIN}/?billing=cancelled`)
    expect(res.url).toBe('https://checkout.stripe.test/payment')
  })

  it('needs no pre-created Stripe Price — packs are priced inline', async () => {
    for (const key of Object.keys(PRICES)) delete process.env[key]

    await expect(startCredits({ packId: 'cr20k' })).resolves.toMatchObject({ url: expect.any(String) })
    const item = (stripe.checkouts[0] as CheckoutParams).line_items[0]!
    expect(item.price).toBeUndefined()
    expect(item.price_data!.unit_amount).toBe(creditPack('cr20k')!.priceCents)
  })

  it('prices and stamps every pack in the catalogue from the pack itself', async () => {
    // A constant folded in anywhere here (one price, one grant) sells the big packs at
    // the small pack's price, and a grant the webhook cannot parse grants NOTHING.
    for (const pack of CREDIT_PACKS) {
      db.credit_accounts = [{ user_id: USER, stripe_customer_id: 'cus_stored' }]
      stripe.customers.set('cus_stored', { id: 'cus_stored' })
      stripe.checkouts = []

      await startCredits({ packId: pack.id })
      const session = stripe.checkouts[0] as CheckoutParams
      const credits = packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT)

      expect(session.line_items[0]!.price_data!.unit_amount).toBe(pack.priceCents)
      expect(session.metadata!.pack_id).toBe(pack.id)
      expect(session.line_items[0]!.price_data!.product_data.name).toBe(creditPackProductName(credits))
      expect(session.success_url).toContain(`pack=${pack.id}`)
      // parseCreditAmount is exactly what fulfillment runs on this string.
      expect(parseCreditAmount(session.metadata!.credits)).toBe(credits)
      expect(credits).toBeGreaterThan(0)
    }
  })

  it('refuses an unknown pack id before touching Stripe', async () => {
    for (const packId of ['cr1m', 'CR20K', 'cr20k ', '', undefined]) {
      await expect(startCredits({ packId })).rejects.toMatchObject({ statusCode: 400 })
    }
    await expect(startCredits(null)).rejects.toMatchObject({ statusCode: 400 })

    expect(stripe.keys).toHaveLength(0)
    expect(stripe.created).toHaveLength(0)
    expect(stripe.checkouts).toHaveLength(0)
  })

  it('ignores an amount or credit count named by the caller', async () => {
    const pack = creditPack('cr20k')!

    await startCredits({
      packId: 'cr20k',
      priceCents: 1,
      unit_amount: 1,
      credits: 99000000,
      metadata: { credits: '99000000', user_id: 'user-2' }
    })

    const session = stripe.checkouts[0] as CheckoutParams
    expect(session.line_items[0]!.price_data!.unit_amount).toBe(pack.priceCents)
    expect(session.metadata).toEqual({
      user_id: USER,
      pack_id: 'cr20k',
      credits: String(packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT))
    })
    expect(JSON.stringify(session)).not.toContain('99000000')
    expect(JSON.stringify(session)).not.toContain('user-2')
  })

  it('locks the grant to the margin this deploy is running, not the built-in default', async () => {
    const pack = creditPack('cr250k')!
    cfgState.runtimeConfig = { public: { creditMarginPct: 900 } }

    await startCredits({ packId: 'cr250k' })
    const session = stripe.checkouts[0] as CheckoutParams

    expect(session.metadata!.credits).toBe(String(packCredits(pack, 900)))
    expect(session.metadata!.credits).not.toBe(String(packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT)))
    // The name on the receipt has to agree with the number that will be granted.
    expect(session.line_items[0]!.price_data!.product_data.name).toBe(
      creditPackProductName(packCredits(pack, 900))
    )
    // Only what the money buys moves — the price the user is charged does not.
    expect(session.line_items[0]!.price_data!.unit_amount).toBe(pack.priceCents)
  })

  it('reads the margin the env delivers it — a string', async () => {
    // NUXT_PUBLIC_CREDIT_MARGIN_PCT arrives as a string; a numeric-only read would
    // silently fall back to the default and quote the wrong grant on every deploy.
    const pack = creditPack('cr250k')!
    cfgState.runtimeConfig = { public: { creditMarginPct: '900' } }

    await startCredits({ packId: 'cr250k' })
    expect((stripe.checkouts[0] as CheckoutParams).metadata!.credits).toBe(String(packCredits(pack, 900)))
  })

  it('falls back to the default margin when the deploy sets a nonsensical one', async () => {
    // A typo'd NUXT_PUBLIC_CREDIT_MARGIN_PCT must never mint free credits.
    const pack = creditPack('cr75k')!
    for (const bad of [-1, 'not-a-number', undefined, Number.POSITIVE_INFINITY]) {
      stripe.checkouts = []
      cfgState.runtimeConfig = { public: { creditMarginPct: bad } }

      await startCredits({ packId: 'cr75k' })
      expect((stripe.checkouts[0] as CheckoutParams).metadata!.credits).toBe(
        String(packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT))
      )
    }
  })

  it('re-quotes each purchase independently and never re-stamps an earlier one', async () => {
    // Buying the same pack twice is a normal top-up, not a replay to suppress: each
    // session is its own charge, fulfilled once by the webhook on its own session id.
    // What must NOT happen is a second purchase (or a margin change) mutating the
    // stamp on the first — the grant is locked to what that buyer was quoted.
    const pack = creditPack('cr20k')!
    const quoted = String(packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT))

    await startCredits({ packId: 'cr20k' })
    await startCredits({ packId: 'cr20k' })
    // One session per request — never a cached/reused session, which the webhook
    // would fulfil once and leave the second charge ungranted.
    expect(stripe.checkouts).toHaveLength(2)
    expect(stripe.checkouts[0]!.metadata).toEqual(stripe.checkouts[1]!.metadata)
    expect(stripe.checkouts[0]!.metadata!.credits).toBe(quoted)
    // One customer for all of it — a retrying buyer must not fan out into many.
    expect(stripe.created).toHaveLength(1)

    cfgState.runtimeConfig = { public: { creditMarginPct: 900 } }
    await startCredits({ packId: 'cr20k' })
    expect(stripe.checkouts[2]!.metadata!.credits).toBe(String(packCredits(pack, 900)))
    expect(stripe.checkouts[0]!.metadata!.credits).toBe(quoted)
    expect(stripe.checkouts[0]!.payment_intent_data!.metadata!.credits).toBe(quoted)
  })

  it('shares one Stripe customer with the subscription route', async () => {
    // Two customers for one user means the plan and the top-ups bill to different
    // objects, and the webhook's customer → user map depends on which one arrives.
    await startCheckout({ plan: 'supporter' })
    await startCredits({ packId: 'cr20k' })

    expect(stripe.created).toHaveLength(1)
    expect(stripe.checkouts[1]!.customer).toBe(stripe.checkouts[0]!.customer)
    expect(account(USER).stripe_customer_id).toBe(stripe.checkouts[0]!.customer)
  })
})

describe('POST /api/billing/portal', () => {
  it('accepts a mobile Bearer session without a browser cookie', async () => {
    authState.user = null
    authState.tokens = { 'mobile-token': { sub: USER } }
    stripe.customers.set('cus_mine', { id: 'cus_mine' })
    account(USER).stripe_customer_id = 'cus_mine'
    await expect(openPortal(undefined, { bearer: 'mobile-token' })).resolves.toMatchObject({ url: 'https://portal.stripe.test/cus_mine' })
    expect(stripe.portals[0]?.customer).toBe('cus_mine')
  })
  it('does not fall through to a cookie when a mobile Bearer is invalid', async () => {
    await expect(openPortal(undefined, { bearer: 'forged' })).rejects.toMatchObject({ statusCode: 401 })
    expect(stripe.portals).toHaveLength(0)
  })

  it('opens the portal only for the caller\'s own stored customer', async () => {
    stripe.customers.set('cus_mine', { id: 'cus_mine' })
    account(USER).stripe_customer_id = 'cus_mine'
    seedOtherAccount()

    // The body is the only thing the caller controls; it must not steer the portal.
    const res = await openPortal({ customer: 'cus_victim', user_id: 'user-2' })

    expect(stripe.portals).toEqual([{ customer: 'cus_mine', return_url: `${ORIGIN}/?billing=portal` }])
    expect(res.url).toBe('https://portal.stripe.test/cus_mine')
  })

  it('refuses when the account has never checked out, whatever the body claims', async () => {
    const other = seedOtherAccount()

    // cus_victim is a LIVE customer — the only thing stopping this from opening
    // somebody else's card details is that the id comes from the caller's own row.
    await expect(openPortal({ customer: 'cus_victim', user_id: 'user-2' })).rejects.toMatchObject({
      statusCode: 400
    })
    expect(stripe.portals).toHaveLength(0)
    expect(other.stripe_customer_id).toBe('cus_victim')
  })

  it('refuses when the caller has no credit_accounts row at all', async () => {
    db.credit_accounts = []
    await expect(openPortal()).rejects.toMatchObject({ statusCode: 400 })
    expect(stripe.portals).toHaveLength(0)
  })

  it('clears a stale pointer and refuses cleanly, rather than 500ing forever', async () => {
    account(USER).stripe_customer_id = 'cus_from_test_mode'
    const other = seedOtherAccount()

    await expect(openPortal()).rejects.toMatchObject({ statusCode: 400 })
    expect(account(USER).stripe_customer_id).toBeNull()
    expect(stripe.portals).toHaveLength(0)
    // The self-heal is a scoped write: nobody else loses their customer pointer.
    expect(other).toEqual({ user_id: 'user-2', stripe_customer_id: 'cus_victim' })

    // Self-healed: the next checkout mints a live customer, and the portal opens.
    await startCheckout({ plan: 'supporter' })
    await expect(openPortal()).resolves.toMatchObject({ url: expect.any(String) })
    expect(stripe.portals[0]!.customer).toBe(account(USER).stripe_customer_id)
  })
})
