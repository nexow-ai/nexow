// @vitest-environment node
//
// The three server-side billing primitives that stand between a user's money and the
// operator's AI budget: `billing/stripe.ts` (secret resolution + webhook verification),
// `billing/purchase.ts` (one-time credit-pack fulfillment) and `billing/credits.ts`
// (the reserve → cap → settle gate around every platform generation).
//
// These are the places where a silent arithmetic or wiring slip costs real money in one
// direction or the other, so what is asserted here is the behaviour that makes them
// trustworthy rather than their line shapes:
//
//   * every entry point FAILS CLOSED — an unconfigured deploy 503s instead of quietly
//     accepting unverified money events, and an unreachable ledger throws BEFORE the
//     Anthropic call rather than spending the key un-metered;
//   * webhook verification really verifies, through the Workers-safe SubtleCrypto path
//     (the synchronous one throws on workerd), and rejects a tampered body;
//   * a purchase grants exactly what checkout quoted, is idempotent on the Checkout
//     session id, and records the charge in CENTS with the ledger row shape the
//     transactions panel reads;
//   * the credit hold is a true upper bound on the eventual charge — `cappedMaxTokens`
//     can never buy more output than the hold already paid for;
//   * settle charges the REAL usage, refunds in full when nothing was spent, and is
//     once-only and non-throwing (the HTTP response is already sent by then).
//
// Harness: the house `// @vitest-environment node` shape from test/server/devices.test.ts
// (Nitro auto-imports on globalThis, `#supabase/server` mocked for auth, the service-role
// client replaced by an in-memory ledger) plus the Stripe/Supabase stubbing style of
// test/billing/customer.test.ts for the SDK-shaped arguments.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createError } from 'h3'
import type { H3Event } from 'h3'
import Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { TokenUsage } from '~/codegen/usage'
import { creditPack, packCredits, PURCHASE_CREDIT_TTL_DAYS } from '~/billing/plans'

// ---- Nuxt runtime-config mock ---------------------------------------------------
// `stripeEnv` falls back to runtimeConfig.stripe.*; `useRuntimeConfig` is auto-imported,
// which vitest resolves through `#app/nuxt` (the title.post.test.ts precedent). The
// globalThis shim below points at the same state so either resolution path behaves alike.
const cfgState = vi.hoisted(() => ({
  runtimeConfig: {} as Record<string, unknown>,
  throwOnRead: false
}))

vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => {
    if (cfgState.throwOnRead) throw new Error('runtimeConfig unavailable')
    return cfgState.runtimeConfig
  }
}))

// ---- Auth + service-role (ledger) mocks -----------------------------------------

const authState = vi.hoisted(() => ({
  user: { sub: 'user-1' } as Record<string, unknown> | null
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

const ledger = vi.hoisted(() => ({
  /** Every RPC the gate made, in order — the settle protocol is order-sensitive. */
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  /** What `reserve_credits` answers. PostgREST returns SETOF as an array. */
  reserve: { data: [{ hold_id: 'hold-1', granted: 4450 }] as unknown, error: null as { message: string } | null },
  /** The caller's credit_accounts row, or null when they have none yet. */
  account: null as Record<string, unknown> | null,
  /** Name of an RPC that should reject (a settle-time outage). */
  failRpc: null as string | null
}))

// The widget Stats tab's activity log: asserted on directly, never written.
const activity = vi.hoisted(() => ({ log: vi.fn() }))
vi.mock('~~/server/utils/widgetActivity', () => ({ logWidgetActivity: activity.log }))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      ledger.calls.push({ fn, args })
      if (ledger.failRpc === fn) throw new Error(`${fn} is down`)
      if (fn === 'reserve_credits') return { data: ledger.reserve.data, error: ledger.reserve.error }
      return { data: null, error: null }
    },
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: ledger.account, error: null }) })
      })
    })
  })
}))

// ---- Nitro auto-import shims -----------------------------------------------------

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.createError = createError
  g.useRuntimeConfig = () => {
    if (cfgState.throwOnRead) throw new Error('runtimeConfig unavailable')
    return cfgState.runtimeConfig
  }
})

// Imported after the mocks above are registered (vi.mock is hoisted, so a static import
// is safe — none of these modules touch the shimmed globals at module scope).
import {
  billingConfigured,
  customerId,
  getStripe,
  invoiceSubscriptionId,
  planForPriceId,
  priceIdFor,
  stripeEnv,
  subscriptionPeriodEnd,
  subscriptionPriceId,
  subtleCryptoProvider,
  unixToIso
} from '~~/server/utils/billing/stripe'
import { fulfillCreditPurchase } from '~~/server/utils/billing/purchase'
import { estimateTokens, openCreditGate, openCreditGateForUser } from '~~/server/utils/billing/credits'
import { setModelRates } from '~/codegen/credits'

// The arithmetic below is written against the rate cards the peg was set on (cents/MTok).
setModelRates({
  'test/sonnet-4.6': { input: 300, output: 1500, cacheRead: 30, cacheWrite: 375 },
  'test/opus-4.8': { input: 500, output: 2500, cacheRead: 50, cacheWrite: 625 }
})

// ---- shared helpers ---------------------------------------------------------------

const STRIPE_ENV_KEYS = [
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_SUPPORTER_MONTHLY',
  'STRIPE_PRICE_SUPPORTER_YEARLY',
  'STRIPE_PRICE_SPONSOR_MONTHLY',
  'STRIPE_PRICE_SPONSOR_YEARLY'
]

/** An H3 event, optionally carrying the Cloudflare Workers env binding. */
function eventWith(cfEnv?: Record<string, string>): H3Event {
  return { context: cfEnv ? { cloudflare: { env: cfEnv } } : {} } as unknown as H3Event
}

beforeEach(() => {
  for (const key of STRIPE_ENV_KEYS) delete process.env[key]
  delete process.env.NEXOW_STRICT_RESERVE
  cfgState.runtimeConfig = {}
  cfgState.throwOnRead = false
  authState.user = { sub: 'user-1' }
  ledger.calls = []
  ledger.reserve = { data: [{ hold_id: 'hold-1', granted: 4450 }], error: null }
  ledger.account = null
  ledger.failRpc = null
  // Both modules log loudly on the paths under test; keep the report readable.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ═════════════════════════════════ stripe.ts ═════════════════════════════════

describe('stripeEnv — where a secret may legitimately live', () => {
  it('prefers the Cloudflare binding over process.env (process.env reads empty on workerd)', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_from_proc'
    expect(stripeEnv(eventWith({ STRIPE_SECRET_KEY: 'sk_from_cf' }), 'STRIPE_SECRET_KEY')).toBe('sk_from_cf')
  })

  it('falls through an empty binding to process.env rather than reporting "configured"', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_from_proc'
    expect(stripeEnv(eventWith({ STRIPE_SECRET_KEY: '' }), 'STRIPE_SECRET_KEY')).toBe('sk_from_proc')
  })

  it('falls back to the NUXT_-prefixed runtimeConfig mapping when the raw name is unset', () => {
    cfgState.runtimeConfig = { stripe: { secretKey: 'sk_from_rc', priceSponsorYearly: 'price_sy' } }
    expect(stripeEnv(eventWith(), 'STRIPE_SECRET_KEY')).toBe('sk_from_rc')
    expect(stripeEnv(eventWith(), 'STRIPE_PRICE_SPONSOR_YEARLY')).toBe('price_sy')
  })

  it('returns undefined for a name with no runtimeConfig mapping, and for an empty one', () => {
    cfgState.runtimeConfig = { stripe: { secretKey: '' } }
    expect(stripeEnv(eventWith(), 'STRIPE_SECRET_KEY')).toBeUndefined()
    expect(stripeEnv(eventWith(), 'STRIPE_NOT_A_REAL_KEY')).toBeUndefined()
  })

  it('survives a context with no runtimeConfig at all instead of 500ing the route', () => {
    cfgState.throwOnRead = true
    expect(stripeEnv(eventWith(), 'STRIPE_SECRET_KEY')).toBeUndefined()
  })
})

describe('billingConfigured — the gate the client hides paid CTAs behind', () => {
  it('needs BOTH the secret key and the webhook secret', () => {
    expect(billingConfigured(eventWith())).toBe(false)
    expect(billingConfigured(eventWith({ STRIPE_SECRET_KEY: 'sk' }))).toBe(false)
    expect(billingConfigured(eventWith({ STRIPE_WEBHOOK_SECRET: 'whsec' }))).toBe(false)
    expect(billingConfigured(eventWith({ STRIPE_SECRET_KEY: 'sk', STRIPE_WEBHOOK_SECRET: 'whsec' }))).toBe(true)
  })
})

describe('getStripe', () => {
  it('fails closed with a 503 when the secret key is unset', () => {
    expect(() => getStripe(eventWith())).toThrowError(expect.objectContaining({ statusCode: 503 }))
  })

  it('builds a Workers-safe client: fetch transport, pinned API version', () => {
    // workerd has no Node HTTP stack, so the default (Node) http client would fail at
    // the first API call — in production, mid-checkout.
    const client = getStripe(eventWith({ STRIPE_SECRET_KEY: 'sk_test_123' }))
    const api = client as unknown as { getApiField(k: string): { getClientName(): string } & string }
    expect((api.getApiField('httpClient') as unknown as { getClientName(): string }).getClientName()).toBe('fetch')
    expect(api.getApiField('version')).toBe('2026-06-24.dahlia')
  })
})

describe('subtleCryptoProvider — webhook verification really verifies', () => {
  const SECRET = 'whsec_test_secret'

  async function signedHeader(payload: string, secret: string, timestamp: number): Promise<string> {
    const enc = new TextEncoder()
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign'
    ])
    const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${payload}`))
    const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')
    return `t=${timestamp},v1=${hex}`
  }

  it('accepts a genuinely signed event through the async SubtleCrypto path', async () => {
    const stripe = getStripe(eventWith({ STRIPE_SECRET_KEY: 'sk_test_123' }))
    const payload = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' })
    const header = await signedHeader(payload, SECRET, Math.floor(Date.now() / 1000))

    const event = await stripe.webhooks.constructEventAsync(payload, header, SECRET, undefined, subtleCryptoProvider())
    expect(event.id).toBe('evt_1')
    expect(event.type).toBe('checkout.session.completed')
  })

  it('rejects a body that was altered after signing', async () => {
    const stripe = getStripe(eventWith({ STRIPE_SECRET_KEY: 'sk_test_123' }))
    const payload = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' })
    const header = await signedHeader(payload, SECRET, Math.floor(Date.now() / 1000))

    const forged = JSON.stringify({ id: 'evt_1', type: 'invoice.paid' })
    await expect(
      stripe.webhooks.constructEventAsync(forged, header, SECRET, undefined, subtleCryptoProvider())
    ).rejects.toThrow(/signature/i)
  })

  it('rejects an event signed with the wrong endpoint secret', async () => {
    const stripe = getStripe(eventWith({ STRIPE_SECRET_KEY: 'sk_test_123' }))
    const payload = JSON.stringify({ id: 'evt_1', type: 'invoice.paid' })
    const header = await signedHeader(payload, 'whsec_someone_elses', Math.floor(Date.now() / 1000))

    await expect(
      stripe.webhooks.constructEventAsync(payload, header, SECRET, undefined, subtleCryptoProvider())
    ).rejects.toThrow(/signature/i)
  })
})

describe('priceIdFor / planForPriceId — the price ⇄ plan round trip', () => {
  const prices = {
    STRIPE_PRICE_SUPPORTER_MONTHLY: 'price_sup_m',
    STRIPE_PRICE_SUPPORTER_YEARLY: 'price_sup_y',
    STRIPE_PRICE_SPONSOR_MONTHLY: 'price_spo_m',
    STRIPE_PRICE_SPONSOR_YEARLY: 'price_spo_y'
  }

  it('resolves each plan+interval to its configured price id', () => {
    const event = eventWith(prices)
    expect(priceIdFor(event, 'supporter', 'monthly')).toBe('price_sup_m')
    expect(priceIdFor(event, 'supporter', 'yearly')).toBe('price_sup_y')
    expect(priceIdFor(event, 'sponsor', 'monthly')).toBe('price_spo_m')
    expect(priceIdFor(event, 'sponsor', 'yearly')).toBe('price_spo_y')
    expect(priceIdFor(eventWith(), 'sponsor', 'monthly')).toBeUndefined()
  })

  it('maps every configured price id back to the plan it grants', () => {
    const event = eventWith(prices)
    expect(planForPriceId(event, 'price_sup_m')).toBe('supporter')
    expect(planForPriceId(event, 'price_sup_y')).toBe('supporter')
    expect(planForPriceId(event, 'price_spo_m')).toBe('sponsor')
    expect(planForPriceId(event, 'price_spo_y')).toBe('sponsor')
  })

  it('returns null for an unknown or absent price rather than guessing a plan', () => {
    // A price from another Stripe account must never silently upgrade someone.
    const event = eventWith(prices)
    expect(planForPriceId(event, 'price_from_another_account')).toBeNull()
    expect(planForPriceId(event, null)).toBeNull()
    expect(planForPriceId(event, undefined)).toBeNull()
    expect(planForPriceId(event, '')).toBeNull()
    expect(planForPriceId(eventWith(), 'price_sup_m')).toBeNull()
  })
})

describe('defensive Stripe field accessors (webhook may arrive in an older API version)', () => {
  const sub = (shape: Record<string, unknown>) => shape as unknown as Stripe.Subscription
  const inv = (shape: Record<string, unknown>) => shape as unknown as Stripe.Invoice

  it('reads the period end per-item, then top-level, then gives up', () => {
    expect(subscriptionPeriodEnd(sub({ items: { data: [{ current_period_end: 1800000000 }] } }))).toBe(1800000000)
    expect(subscriptionPeriodEnd(sub({ items: { data: [{}] }, current_period_end: 1700000000 }))).toBe(1700000000)
    expect(subscriptionPeriodEnd(sub({ items: { data: [] } }))).toBeNull()
    expect(subscriptionPeriodEnd(sub({}))).toBeNull()
  })

  it('prefers the per-item period end when both shapes are present', () => {
    const both = sub({ items: { data: [{ current_period_end: 1800000000 }] }, current_period_end: 1 })
    expect(subscriptionPeriodEnd(both)).toBe(1800000000)
  })

  it('reads the active price from the first subscription item', () => {
    expect(subscriptionPriceId(sub({ items: { data: [{ price: { id: 'price_x' } }] } }))).toBe('price_x')
    expect(subscriptionPriceId(sub({ items: { data: [] } }))).toBeNull()
    expect(subscriptionPriceId(sub({}))).toBeNull()
  })

  it('finds the invoice subscription under both the new parent shape and the legacy field', () => {
    expect(invoiceSubscriptionId(inv({ parent: { subscription_details: { subscription: 'sub_new' } } }))).toBe('sub_new')
    expect(invoiceSubscriptionId(inv({ parent: { subscription_details: { subscription: { id: 'sub_exp' } } } }))).toBe(
      'sub_exp'
    )
    expect(invoiceSubscriptionId(inv({ subscription: 'sub_legacy' }))).toBe('sub_legacy')
    expect(invoiceSubscriptionId(inv({ subscription: { id: 'sub_legacy_exp' } }))).toBe('sub_legacy_exp')
    expect(invoiceSubscriptionId(inv({}))).toBeNull()
  })

  it('prefers the new parent shape over a stale legacy field', () => {
    const both = inv({ parent: { subscription_details: { subscription: 'sub_new' } }, subscription: 'sub_old' })
    expect(invoiceSubscriptionId(both)).toBe('sub_new')
  })

  it('flattens a customer that may arrive as an id, an expansion or a deletion', () => {
    expect(customerId({ customer: 'cus_1' })).toBe('cus_1')
    expect(customerId({ customer: { id: 'cus_2' } as Stripe.Customer })).toBe('cus_2')
    expect(customerId({ customer: { id: 'cus_3', deleted: true } as Stripe.DeletedCustomer })).toBe('cus_3')
    expect(customerId({ customer: null })).toBeNull()
    expect(customerId({})).toBeNull()
  })

  it('converts unix seconds to the ISO stamp timestamptz columns take', () => {
    expect(unixToIso(1800000000)).toBe('2027-01-15T08:00:00.000Z')
    expect(unixToIso(null)).toBeNull()
    expect(unixToIso(0)).toBeNull() // epoch is never a real period end — treated as absent
  })
})

// ═══════════════════════════════ purchase.ts ═══════════════════════════════

type SessionOverrides = {
  id?: string
  client_reference_id?: string | null
  amount_total?: number | null
  currency?: string | null
  metadata?: Record<string, string> | null
}

function checkoutSession(over: SessionOverrides = {}): Stripe.Checkout.Session {
  return {
    id: 'cs_test_1',
    client_reference_id: 'user-1',
    amount_total: 4999,
    currency: 'usd',
    mode: 'payment',
    metadata: { pack_id: 'cr250k', credits: '250000' },
    ...over
  } as unknown as Stripe.Checkout.Session
}

interface PurchaseDbOptions {
  /** An existing credit_lots row for this idempotency key (⇒ already fulfilled). */
  lot?: Record<string, unknown> | null
  /** The credit_accounts row read back after the grant. */
  account?: Record<string, unknown> | null
  grantError?: string
  upsertError?: string
}

function purchaseDb(opts: PurchaseDbOptions = {}) {
  const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({
    data: null,
    error: opts.grantError ? { message: opts.grantError } : null
  }))
  const upsert = vi.fn(
    async (_row: Record<string, unknown>, _options: { onConflict?: string; ignoreDuplicates?: boolean }) => ({
      error: opts.upsertError ? { message: opts.upsertError } : null
    })
  )
  const db = {
    rpc,
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: table === 'credit_lots' ? (opts.lot ?? null) : (opts.account ?? null),
            error: null
          })
        })
      }),
      upsert
    })
  }
  return { db: db as unknown as SupabaseClient<Database>, rpc, upsert }
}

describe('fulfillCreditPurchase — guards', () => {
  it('refuses a session with no user and never touches the ledger', async () => {
    const { db, rpc } = purchaseDb()
    await expect(fulfillCreditPurchase(db, checkoutSession({ client_reference_id: null }))).rejects.toThrow(
      'missing client_reference_id'
    )
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a session whose credits cannot be resolved', async () => {
    // Unknown (legacy) pack with no usable metadata — granting a guess would be worse.
    const { db, rpc } = purchaseDb()
    const session = checkoutSession({ metadata: { pack_id: 'no_such_pack' } })
    await expect(fulfillCreditPurchase(db, session)).rejects.toThrow('unknown purchase credits')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a session with no metadata at all', async () => {
    const { db, rpc } = purchaseDb()
    await expect(fulfillCreditPurchase(db, checkoutSession({ metadata: null }))).rejects.toThrow(
      'unknown purchase credits'
    )
    expect(rpc).not.toHaveBeenCalled()
  })

  it('propagates a grant failure and does NOT record a charge that was never granted', async () => {
    const { db, upsert } = purchaseDb({ grantError: 'deadlock detected' })
    await expect(fulfillCreditPurchase(db, checkoutSession())).rejects.toThrow('grant_credits: deadlock detected')
    expect(upsert).not.toHaveBeenCalled()
  })
})

describe('fulfillCreditPurchase — the grant', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-30T12:00:00.000Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('grants the stamped amount, keyed to the session so a replay cannot double-grant', async () => {
    const { db, rpc } = purchaseDb({ account: { balance: 250_000, held: 0 } })
    const res = await fulfillCreditPurchase(db, checkoutSession({ id: 'cs_abc' }))

    expect(rpc).toHaveBeenCalledWith('grant_credits', {
      p_user_id: 'user-1',
      p_amount: 250_000,
      p_source: 'purchase',
      p_priority: 100,
      p_expires_at: '2027-07-30T12:00:00.000Z', // PURCHASE_CREDIT_TTL_DAYS out
      p_idempotency_key: 'purchase:cs_abc',
      p_stripe_ref: 'cs_abc',
      p_meta: { pack_id: 'cr250k' }
    })
    expect(PURCHASE_CREDIT_TTL_DAYS).toBe(365)
    expect(res).toMatchObject({ granted: 250_000, alreadyFulfilled: false })
  })

  it('honours the stamped metadata over the pack default — the grant is locked at purchase', async () => {
    // A margin change after the sale must not retroactively alter what was bought.
    const { db, rpc } = purchaseDb()
    await fulfillCreditPurchase(db, checkoutSession({ metadata: { pack_id: 'cr250k', credits: '123,456' } }))
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({ p_amount: 123_456 })
  })

  it('derives from the catalog for a legacy session that carried no credits metadata', async () => {
    const pack = creditPack('cr750k')!
    const { db, rpc } = purchaseDb()
    await fulfillCreditPurchase(db, checkoutSession({ metadata: { pack_id: 'cr750k' } }))
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({ p_amount: packCredits(pack) })
  })
})

describe('fulfillCreditPurchase — the billing_transactions row', () => {
  it('records the charge in CENTS with the wire shape, ignoring duplicates', async () => {
    const { db, upsert } = purchaseDb({ account: { balance: 250_000, held: 0 } })
    await fulfillCreditPurchase(db, checkoutSession({ id: 'cs_row', amount_total: 4999, currency: 'usd' }))

    expect(upsert).toHaveBeenCalledWith(
      {
        id: 'cs_row',
        user_id: 'user-1',
        kind: 'purchase',
        amount_cents: 4999, // cents, straight from Stripe — never dollars
        currency: 'usd',
        credits: 250_000,
        description: '250,000 credits',
        status: 'paid'
      },
      { onConflict: 'id', ignoreDuplicates: true }
    )
  })

  it('keeps a non-USD charge in its own currency and minor units', async () => {
    const { db, upsert } = purchaseDb()
    await fulfillCreditPurchase(db, checkoutSession({ amount_total: 4599, currency: 'eur' }))
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({ amount_cents: 4599, currency: 'eur' })
  })

  it('falls back to the catalog price (cents) when Stripe sent no total', async () => {
    const { db, upsert } = purchaseDb()
    await fulfillCreditPurchase(db, checkoutSession({ amount_total: null, currency: null }))
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({
      amount_cents: creditPack('cr250k')!.priceCents,
      currency: 'usd'
    })
  })

  it('records a fully discounted checkout as 0, not as the list price', async () => {
    // `?? pack.priceCents` must only cover a MISSING total; a real 0 is a 100% coupon.
    const { db, upsert } = purchaseDb()
    await fulfillCreditPurchase(db, checkoutSession({ amount_total: 0 }))
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({ amount_cents: 0 })
  })

  it('records 0 for an unknown pack with no total rather than inventing an amount', async () => {
    const { db, upsert } = purchaseDb()
    await fulfillCreditPurchase(
      db,
      checkoutSession({ amount_total: null, metadata: { pack_id: 'legacy', credits: '5000' } })
    )
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({ amount_cents: 0, credits: 5000, description: '5,000 credits' })
  })

  it('still reports the grant when the bookkeeping row fails — the credits are already in', async () => {
    const { db } = purchaseDb({ upsertError: 'unique violation', account: { balance: 250_000, held: 0 } })
    await expect(fulfillCreditPurchase(db, checkoutSession())).resolves.toMatchObject({ granted: 250_000 })
    expect(console.warn).toHaveBeenCalled()
  })
})

describe('fulfillCreditPurchase — idempotency and the returned balance', () => {
  it('reports the ORIGINAL grant on a replay, not a re-resolved amount', async () => {
    // The webhook and the post-checkout fulfill route both run. The second one must
    // answer with what was actually granted the first time.
    const { db } = purchaseDb({ lot: { amount: 250_000 }, account: { balance: 250_000, held: 0 } })
    const res = await fulfillCreditPurchase(db, checkoutSession({ metadata: { pack_id: 'cr250k', credits: '999' } }))
    expect(res.alreadyFulfilled).toBe(true)
    expect(res.granted).toBe(250_000)
  })

  it('coerces a numeric column returned as a string', async () => {
    const { db } = purchaseDb({ lot: { amount: '750000' }, account: { balance: 750_000, held: 0 } })
    const res = await fulfillCreditPurchase(db, checkoutSession())
    expect(res.granted).toBe(750_000)
  })

  it('subtracts holds from the balance to report what is actually spendable', async () => {
    const { db } = purchaseDb({ account: { balance: 250_000, held: 40_000 } })
    const res = await fulfillCreditPurchase(db, checkoutSession())
    expect(res.balance).toBe(250_000)
    expect(res.available).toBe(210_000)
  })

  it('never reports a negative available balance', async () => {
    // A settle that overshot, or a stale hold, must not render as "-3,000 credits".
    const { db } = purchaseDb({ account: { balance: 1000, held: 4000 } })
    const res = await fulfillCreditPurchase(db, checkoutSession())
    expect(res.available).toBe(0)
    expect(res.balance).toBe(1000)
  })

  it('reads a missing or empty account row as zero', async () => {
    const { db } = purchaseDb({ account: null })
    await expect(fulfillCreditPurchase(db, checkoutSession())).resolves.toMatchObject({ balance: 0, available: 0 })
  })

  it('handles a very large pack without losing precision in the ledger row', async () => {
    const { db, rpc, upsert } = purchaseDb({ account: { balance: 12_500_000, held: 0 } })
    const session = checkoutSession({ amount_total: 249_900, metadata: { pack_id: 'ent', credits: '12500000' } })
    const res = await fulfillCreditPurchase(db, session)
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({ p_amount: 12_500_000 })
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({ credits: 12_500_000, description: '12,500,000 credits' })
    expect(res.available).toBe(12_500_000)
  })
})

// ════════════════════════════════ credits.ts ════════════════════════════════

describe('estimateTokens — the conservative chars→tokens floor', () => {
  it('rounds UP so a partial token is never given away', () => {
    expect(estimateTokens(1)).toBe(1)
    expect(estimateTokens(3.5)).toBe(1)
    expect(estimateTokens(4)).toBe(2)
    expect(estimateTokens(7)).toBe(2)
    expect(estimateTokens(8)).toBe(3)
  })

  it('is zero for zero, and clamps nonsense to zero rather than crediting the user', () => {
    expect(estimateTokens(0)).toBe(0)
    expect(estimateTokens(-5000)).toBe(0)
  })

  it('scales linearly at generation size', () => {
    expect(estimateTokens(35_000)).toBe(10_000)
    expect(estimateTokens(1_000_000)).toBe(285_715)
  })
})

const GATE_OPTS = {
  model: 'test/sonnet-4.6',
  maxTokens: 4000,
  inputCap: 1000,
  kind: 'widget',
  route: '/api/widgets/generate'
}

/** Every RPC of a given name the gate issued, in order. */
function callsTo(fn: string): Record<string, unknown>[] {
  return ledger.calls.filter((c) => c.fn === fn).map((c) => c.args)
}

const usage = (p: Partial<TokenUsage>): TokenUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...p
})

describe('openCreditGate — authentication', () => {
  it('refuses an anonymous request with 401 before reserving anything', async () => {
    authState.user = null
    await expect(openCreditGate(eventWith(), GATE_OPTS)).rejects.toMatchObject({ statusCode: 401 })
    expect(ledger.calls).toHaveLength(0)
  })

  it('reserves against the signed-in user id from the JWT', async () => {
    authState.user = { sub: 'user-from-jwt' }
    const gate = await openCreditGate(eventWith(), GATE_OPTS)
    expect(gate.userId).toBe('user-from-jwt')
    expect(callsTo('reserve_credits')[0]).toMatchObject({ p_user_id: 'user-from-jwt' })
  })
})

describe('openCreditGateForUser — the hold', () => {
  it('reserves the worst case and a floor, under a TTL that outlives a streaming generation', async () => {
    await openCreditGateForUser('user-1', GATE_OPTS)
    // ceil((1000 input×300 + 1000 cacheWrite×375) / 75000) = 9, + 4000 output×1500/75000 = 80.
    // min: ceil((1000 input×300 + 256 output×1500) / 75000) = 10.
    expect(callsTo('reserve_credits')[0]).toMatchObject({
      p_user_id: 'user-1',
      p_estimate: 89,
      p_min: 10,
      p_route: '/api/widgets/generate',
      p_ttl_seconds: 300
    })
  })

  it('lets a long-lived caller ask for a longer hold, never shorter than the default nor past an hour', async () => {
    await openCreditGateForUser('user-1', { ...GATE_OPTS, ttlSeconds: 900 })
    await openCreditGateForUser('user-1', { ...GATE_OPTS, ttlSeconds: 60 })
    await openCreditGateForUser('user-1', { ...GATE_OPTS, ttlSeconds: 99_999 })
    expect(callsTo('reserve_credits').map((c) => c.p_ttl_seconds)).toEqual([900, 300, 3600])
  })

  it('reserves every round of input, and only one output turn by default', async () => {
    await openCreditGateForUser('user-1', { ...GATE_OPTS, rounds: 4 })
    // Round 1 primes the prefix cache, rounds 2-4 re-read it — that is how the tool loop
    // actually bills, and pricing all four at the full input rate over-reserved a real
    // turn ~3.4x (see reserveBreakdown).
    // ceil((1000 input×300 + 1000 cacheWrite×375 + 3000 cacheRead×30) / 75000) = 11, + 80 output.
    expect(callsTo('reserve_credits')[0]).toMatchObject({ p_estimate: 91 })
  })

  it('reserves every round of output in strict mode (zero operator leak)', async () => {
    const soft = await openCreditGateForUser('user-1', { ...GATE_OPTS, rounds: 4, strict: false })
    const softEstimate = callsTo('reserve_credits')[0]?.p_estimate as number
    ledger.calls = []
    await openCreditGateForUser('user-1', { ...GATE_OPTS, rounds: 4, strict: true })
    const strictEstimate = callsTo('reserve_credits')[0]?.p_estimate as number
    expect(strictEstimate).toBeGreaterThan(softEstimate)
    expect(soft.holdId).toBe('hold-1')
  })

  it('takes strict mode from the operator env when the caller did not decide', async () => {
    process.env.NEXOW_STRICT_RESERVE = 'true'
    await openCreditGateForUser('user-1', { ...GATE_OPTS, rounds: 4 })
    expect(callsTo('reserve_credits')[0]).toMatchObject({ p_estimate: 11 + 4 * 80 })
  })

  it('uses a distinct idempotency key per gate so two generations never share a hold', async () => {
    await openCreditGateForUser('user-1', GATE_OPTS)
    await openCreditGateForUser('user-1', GATE_OPTS)
    const keys = callsTo('reserve_credits').map((a) => a.p_idempotency_key)
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })
})

describe('openCreditGateForUser — failing closed', () => {
  it('throws 503 (never runs the generation) when the ledger is unreachable', async () => {
    ledger.reserve = { data: null, error: { message: 'connection refused' } }
    await expect(openCreditGateForUser('user-1', GATE_OPTS)).rejects.toMatchObject({ statusCode: 503 })
  })

  it('throws 402 with the current balance when the reserve was refused', async () => {
    ledger.reserve = { data: [{ hold_id: null, granted: 0 }], error: null }
    ledger.account = { balance: 137 }
    await expect(openCreditGateForUser('user-1', GATE_OPTS)).rejects.toMatchObject({
      statusCode: 402,
      statusMessage: 'insufficient_credits',
      data: { error: 'insufficient_credits', balance: 137 }
    })
  })

  it('treats a granted hold of zero credits as insufficient', async () => {
    ledger.reserve = { data: [{ hold_id: 'hold-9', granted: 0 }], error: null }
    await expect(openCreditGateForUser('user-1', GATE_OPTS)).rejects.toMatchObject({ statusCode: 402 })
  })

  it('treats an empty or malformed reserve answer as insufficient, not as an open gate', async () => {
    ledger.reserve = { data: [], error: null }
    await expect(openCreditGateForUser('user-1', GATE_OPTS)).rejects.toMatchObject({ statusCode: 402 })
    ledger.reserve = { data: { hold_id: 'x', granted: 100 }, error: null }
    await expect(openCreditGateForUser('user-1', GATE_OPTS)).rejects.toMatchObject({ statusCode: 402 })
  })

  it('reports a zero balance for a user with no ledger row', async () => {
    ledger.reserve = { data: [{ hold_id: null, granted: 0 }], error: null }
    ledger.account = null
    await expect(openCreditGateForUser('user-1', GATE_OPTS)).rejects.toMatchObject({ data: { balance: 0 } })
  })
})

describe('openCreditGateForUser — capping output to what the hold paid for', () => {
  it('leaves the route cap alone when the hold covers the whole worst case', async () => {
    ledger.reserve = { data: [{ hold_id: 'hold-1', granted: 89 }], error: null }
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    expect(gate.granted).toBe(89)
    expect(gate.cappedMaxTokens).toBe(4000)
  })

  it('shrinks the generation for a low balance — and the worst case still fits the hold', async () => {
    // 20 credits: 9 go to input, the other 11 buy 11 × 50 = 550 Sonnet output tokens.
    ledger.reserve = { data: [{ hold_id: 'hold-1', granted: 20 }], error: null }
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    expect(gate.cappedMaxTokens).toBe(550)

    // The invariant that matters: settle can only refund, so the absolute worst-case
    // charge for a generation of this size must be ≤ what was reserved.
    const worstCaseCredits =
      (GATE_OPTS.inputCap * 300 + gate.cappedMaxTokens * 1500 + GATE_OPTS.inputCap * 375) / 75_000
    expect(worstCaseCredits).toBeLessThanOrEqual(gate.granted)
  })

  it('never hands back a zero-token budget', async () => {
    // Exactly the input half of the reserve: nothing left for output.
    ledger.reserve = { data: [{ hold_id: 'hold-1', granted: 9 }], error: null }
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    expect(gate.cappedMaxTokens).toBe(1)
  })

  it('accounts for the extra input a multi-round tool loop will send', async () => {
    ledger.reserve = { data: [{ hold_id: 'hold-1', granted: 100 }], error: null }
    const single = await openCreditGateForUser('user-1', GATE_OPTS)
    const looped = await openCreditGateForUser('user-1', { ...GATE_OPTS, rounds: 4 })
    expect(single.cappedMaxTokens).toBe(4000)
    expect(looped.cappedMaxTokens).toBe(4000)
    // With a hold that only just covers one round, the looped gate must buy less output.
    ledger.reserve = { data: [{ hold_id: 'hold-1', granted: 40 }], error: null }
    const tight = await openCreditGateForUser('user-1', GATE_OPTS)
    const tightLooped = await openCreditGateForUser('user-1', { ...GATE_OPTS, rounds: 4 })
    expect(tightLooped.cappedMaxTokens).toBeLessThan(tight.cappedMaxTokens)
  })
})

describe('CreditGate.finish — the widget activity row (Stats tab)', () => {
  beforeEach(() => activity.log.mockClear())

  it('reports what was charged and files it under the widget, once', async () => {
    const gate = await openCreditGateForUser('user-1', { ...GATE_OPTS, activity: { widgetId: 'w-1', kind: 'build' } })
    const spend = await gate.finish({ usage: usage({ inputTokens: 1000, outputTokens: 500 }), label: 'BTC candles', details: { rounds: 2 } })
    expect(spend).toEqual({ usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 }, credits: 14 })
    await gate.finish({ usage: usage({ inputTokens: 1000, outputTokens: 500 }) })
    expect(activity.log).toHaveBeenCalledTimes(1)
    expect(activity.log.mock.calls[0]![0]).toMatchObject({
      userId: 'user-1',
      widgetId: 'w-1',
      category: 'ai',
      kind: 'build',
      status: 'ok',
      model: 'test/sonnet-4.6',
      credits: 14,
      mode: 'platform',
      summary: 'BTC candles',
      details: { rounds: 2 }
    })
  })

  it('reports the charge clamped to the hold, as settle_credits charges it', async () => {
    ledger.reserve = { data: [{ hold_id: 'hold-1', granted: 10 }], error: null }
    const gate = await openCreditGateForUser('user-1', { ...GATE_OPTS, activity: { widgetId: 'w-1', kind: 'build' } })
    const spend = await gate.finish({ usage: usage({ inputTokens: 1000, outputTokens: 500 }) })
    expect(callsTo('record_pending')[0]).toMatchObject({ p_actual: 14 })
    expect(spend?.credits).toBe(10)
    expect(activity.log.mock.calls[0]![0]).toMatchObject({ credits: 10 })
  })

  it('logs nothing without a widget, and nothing for a refunded hold', async () => {
    const plain = await openCreditGateForUser('user-1', GATE_OPTS)
    await plain.finish({ usage: usage({ outputTokens: 10 }) })
    const refunded = await openCreditGateForUser('user-1', { ...GATE_OPTS, activity: { widgetId: 'w-1', kind: 'build' } })
    await refunded.finish({ usage: usage({}) })
    expect(activity.log).not.toHaveBeenCalled()
  })

  it('carries a failed run\'s status', async () => {
    const gate = await openCreditGateForUser('user-1', { ...GATE_OPTS, activity: { lineageId: 'lin', deploymentId: 'd', kind: 'backend-agent' } })
    await gate.finish({ usage: usage({ outputTokens: 10 }), status: 'timeout' })
    expect(activity.log.mock.calls[0]![0]).toMatchObject({ lineageId: 'lin', kind: 'backend-agent', status: 'timeout' })
  })

  it('with metering off, opens no hold and bills nothing but still counts the tokens', async () => {
    process.env.NEXOW_CREDIT_GATE = '0'
    try {
      const gate = await openCreditGateForUser('user-1', { ...GATE_OPTS, activity: { widgetId: 'w-1', kind: 'build' } })
      expect(gate).toMatchObject({ holdId: 'ungated', granted: 0, cappedMaxTokens: 4000 })
      const spend = await gate.finish({ usage: usage({ outputTokens: 10 }) })
      expect(spend).toMatchObject({ credits: 0 })
      expect(await gate.finish({ usage: usage({ outputTokens: 10 }) })).toBeNull()
      expect(await (await openCreditGateForUser('user-1', GATE_OPTS)).finish({ usage: usage({}) })).toBeNull()
      expect(ledger.calls).toEqual([])
      expect(activity.log).toHaveBeenCalledTimes(1)
      expect(activity.log.mock.calls[0]![0]).toMatchObject({ widgetId: 'w-1', credits: 0 })
    }
    finally {
      delete process.env.NEXOW_CREDIT_GATE
    }
  })
})

describe('CreditGate.finish — settling the real usage', () => {
  it('records the real cost then settles, in that order', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    await gate.finish({ usage: usage({ inputTokens: 1000, outputTokens: 500 }), label: 'BTC candles' })

    // (1000×300 + 500×1500) / 75000 = 14 credits — well under the 89 held.
    expect(callsTo('record_pending')[0]).toEqual({
      p_hold_id: 'hold-1',
      p_actual: 14,
      p_usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 },
      p_model: 'test/sonnet-4.6',
      p_kind: 'widget',
      p_label: 'BTC candles'
    })
    expect(ledger.calls.map((c) => c.fn)).toEqual(['reserve_credits', 'record_pending', 'settle_credits'])
  })

  it('prices cache reads and writes at their own rates', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    await gate.finish({ usage: usage({ cacheReadTokens: 10_000, cacheWriteTokens: 4000 }) })
    // (10000×30 + 4000×375) / 75000 = (300k + 1.5M) / 75k = 24.
    expect(callsTo('record_pending')[0]).toMatchObject({ p_actual: 24 })
  })

  it('refunds the whole hold when the generation spent nothing', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    await gate.finish({ usage: usage({}) })
    expect(callsTo('release_hold')[0]).toEqual({ p_hold_id: 'hold-1' })
    expect(callsTo('record_pending')).toHaveLength(0)
    expect(callsTo('settle_credits')).toHaveLength(0)
  })

  it('charges a conservative floor when the stream was cut before any usage arrived', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    await gate.finish({ usage: usage({}), outChars: 700 })
    // (1000 input×300 + ceil(700/3.5)=200 output×1500) / 75000 = 8 credits — not a free generation.
    expect(callsTo('record_pending')[0]).toMatchObject({
      p_actual: 8,
      p_usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }
    })
  })

  it('charges the cut-off floor for ONE round, never rounds× (a 4× over-bill on a cancel)', async () => {
    const gate = await openCreditGateForUser('user-1', { ...GATE_OPTS, rounds: 4 })
    await gate.finish({ usage: usage({}), outChars: 700 })
    expect(callsTo('record_pending')[0]).toMatchObject({
      p_usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }
    })
  })

  it('keeps the real usage when one arrived, even with streamed chars to fall back on', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    await gate.finish({ usage: usage({ inputTokens: 1000, outputTokens: 500 }), outChars: 999_999 })
    expect(callsTo('record_pending')[0]).toMatchObject({ p_actual: 14 })
  })

  it('truncates the label so a runaway prompt cannot bloat the ledger row', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    await gate.finish({ usage: usage({ outputTokens: 10 }), label: 'x'.repeat(500) })
    expect((callsTo('record_pending')[0]?.p_label as string).length).toBe(200)
  })

  it('writes an empty label rather than "undefined" when none was given', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    await gate.finish({ usage: usage({ outputTokens: 10 }) })
    expect(callsTo('record_pending')[0]?.p_label).toBe('')
  })

  it('is once-only — a double finish cannot charge twice', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    await gate.finish({ usage: usage({ inputTokens: 1000, outputTokens: 500 }) })
    await gate.finish({ usage: usage({ inputTokens: 9999, outputTokens: 9999 }) })
    expect(callsTo('record_pending')).toHaveLength(1)
    expect(callsTo('settle_credits')).toHaveLength(1)
  })

  it('never throws on a settle outage — the response is already sent, the sweep reconciles', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    ledger.failRpc = 'record_pending'
    // Nothing is reported as spent: a hold with no pending_* is refunded by the sweep.
    await expect(gate.finish({ usage: usage({ outputTokens: 100 }) })).resolves.toBeNull()
    expect(callsTo('settle_credits')).toHaveLength(0)
    expect(console.error).toHaveBeenCalled()
  })

  it('still swallows a failure in the refund path', async () => {
    const gate = await openCreditGateForUser('user-1', GATE_OPTS)
    ledger.failRpc = 'release_hold'
    await expect(gate.finish({ usage: usage({}) })).resolves.toBeNull()
  })

  it('bills a full-size Opus generation at its own (higher) cost-normalised rate', async () => {
    ledger.reserve = { data: [{ hold_id: 'hold-1', granted: 999_999 }], error: null }
    const gate = await openCreditGateForUser('user-1', { ...GATE_OPTS, model: 'test/opus-4.8' })
    await gate.finish({ usage: usage({ inputTokens: 200_000, outputTokens: 64_000 }) })
    // (200000×500 + 64000×2500) / 75000 = 1333.33 + 2133.33 → ceil = 3467.
    expect(callsTo('record_pending')[0]).toMatchObject({ p_actual: 3_467, p_model: 'test/opus-4.8' })
  })
})
