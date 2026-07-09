// Workers-safe Stripe wiring. workerd has no Node `crypto` and no Node HTTP stack, so
// the client MUST use the Fetch HTTP client and webhook verification MUST use the
// async, SubtleCrypto path (`constructEventAsync` + `createSubtleCryptoProvider`) — the
// synchronous `constructEvent` throws on Workers. See the Stripe cloudflare-worker
// example. Every entry point fails closed (503) when a required secret is unset, so a
// half-configured deploy can never silently accept unverified money events.

import type { H3Event } from 'h3'
import Stripe from 'stripe'
import { readEventEnv } from '../runtimeEnv'
import { allPriceEnvKeys, type BillingInterval, type PlanKey } from '~/billing/plans'

// Pin to the SDK's own API version so retrieved objects match the TS types. Webhook
// event payloads may still arrive in the endpoint's configured version, so field reads
// below are defensive across the old (top-level) and new (per-item) shapes.
const API_VERSION = '2026-06-24.dahlia'

// runtimeConfig fallback keys (NUXT_STRIPE_* → runtimeConfig.stripe.*), in case an
// operator wires secrets through Nuxt rather than raw `wrangler secret put` names.
const RC_KEYS: Record<string, string> = {
  STRIPE_SECRET_KEY: 'secretKey',
  STRIPE_WEBHOOK_SECRET: 'webhookSecret',
  STRIPE_PRICE_SUPPORTER_MONTHLY: 'priceSupporterMonthly',
  STRIPE_PRICE_SUPPORTER_YEARLY: 'priceSupporterYearly',
  STRIPE_PRICE_SPONSOR_MONTHLY: 'priceSponsorMonthly',
  STRIPE_PRICE_SPONSOR_YEARLY: 'priceSponsorYearly'
}

/** Read a Stripe env var. Prefers the raw CF binding / process.env (matches
 *  `wrangler secret put STRIPE_*` and a plain .env), falling back to NUXT_-prefixed
 *  runtimeConfig. Returns undefined when unset on both. */
export function stripeEnv(event: H3Event, name: string): string | undefined {
  const raw = readEventEnv(event, name)
  if (raw) return raw
  try {
    const rc = useRuntimeConfig(event) as unknown as { stripe?: Record<string, string> }
    const key = RC_KEYS[name]
    const v = key ? rc.stripe?.[key] : undefined
    return v || undefined
  } catch {
    return undefined
  }
}

/** True when the secret key + webhook secret are both present — the client can gate
 *  the checkout UI on this so paid CTAs aren't offered on an unconfigured deploy. */
export function billingConfigured(event: H3Event): boolean {
  return !!stripeEnv(event, 'STRIPE_SECRET_KEY') && !!stripeEnv(event, 'STRIPE_WEBHOOK_SECRET')
}

/** A Workers-safe Stripe client. Throws 503 when the secret key is unset (fail closed). */
export function getStripe(event: H3Event): Stripe {
  const key = stripeEnv(event, 'STRIPE_SECRET_KEY')
  if (!key) throw createError({ statusCode: 503, statusMessage: 'Billing is not configured' })
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
    apiVersion: API_VERSION
  })
}

/** The SubtleCrypto provider for async webhook verification on Workers. */
export function subtleCryptoProvider() {
  return Stripe.createSubtleCryptoProvider()
}

/** The Stripe Price ID for a plan+interval, or undefined if that price isn't configured. */
export function priceIdFor(event: H3Event, plan: 'supporter' | 'sponsor', interval: BillingInterval): string | undefined {
  return stripeEnv(event, `STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`)
}

/** Reverse-map a configured Price ID back to its plan (for the invoice.paid re-grant
 *  and subscription.updated plan sync). null when the id matches no configured price. */
export function planForPriceId(event: H3Event, priceId: string | null | undefined): PlanKey | null {
  if (!priceId) return null
  for (const { key, plan } of allPriceEnvKeys()) {
    if (stripeEnv(event, key) === priceId) return plan
  }
  return null
}

// ───────────────────────── defensive field accessors ─────────────────────────
// Stripe moved these between API versions; read both shapes so a webhook delivered in
// an older version than the SDK still resolves.

/** The subscription's current period end (unix seconds). In current versions it lives
 *  per-item (`items.data[i].current_period_end`); older versions had it top-level. */
export function subscriptionPeriodEnd(sub: Stripe.Subscription): number | null {
  const item = sub.items?.data?.[0] as { current_period_end?: number } | undefined
  const perItem = item?.current_period_end
  const topLevel = (sub as unknown as { current_period_end?: number }).current_period_end
  return perItem ?? topLevel ?? null
}

/** The active price id on a subscription (first item). */
export function subscriptionPriceId(sub: Stripe.Subscription): string | null {
  return sub.items?.data?.[0]?.price?.id ?? null
}

/** The subscription id an invoice was generated for. Current versions expose it at
 *  `parent.subscription_details.subscription`; older ones had `invoice.subscription`. */
export function invoiceSubscriptionId(inv: Stripe.Invoice): string | null {
  const viaParent = (inv as unknown as {
    parent?: { subscription_details?: { subscription?: string | Stripe.Subscription } }
  }).parent?.subscription_details?.subscription
  const viaLegacy = (inv as unknown as { subscription?: string | Stripe.Subscription }).subscription
  const raw = viaParent ?? viaLegacy
  if (!raw) return null
  return typeof raw === 'string' ? raw : raw.id
}

/** Resolve `x.customer` (string | expanded | deleted) to the plain customer id. */
export function customerId(x: { customer?: string | Stripe.Customer | Stripe.DeletedCustomer | null }): string | null {
  const c = x.customer
  if (!c) return null
  return typeof c === 'string' ? c : c.id
}

/** unix seconds → ISO timestamp (for timestamptz columns / reset_plan_credits). */
export function unixToIso(sec: number | null): string | null {
  return sec ? new Date(sec * 1000).toISOString() : null
}
