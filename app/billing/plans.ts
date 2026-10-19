// The billing source of truth: plan keys, subscription USD amounts, credit-pack prices,
// and Stripe price env-var names. DOM-free and SDK-free so it's shared by the webhook,
// checkout routes, Plans UI, and scripts/sync-stripe-products.ts.
//
// USD PRICES are the fixed anchors here; CREDIT GRANTS are DERIVED from price ÷ the
// per-credit sale price (cost × margin) via app/billing/pricing.ts. So every plan and
// pack carries the same profit margin, and grants auto-adjust when Anthropic's list price
// (MODEL_RATES in app/codegen/credits.ts) or the margin (NUXT_PUBLIC_CREDIT_MARGIN_PCT)
// changes — no hand-tuned amounts to keep in sync. Callers pass the resolved margin
// (server: resolveMarginPct(runtimeConfig); client: useCreditMargin()).

// Relative, not `~/`-aliased: this module is loaded by scripts/sync-stripe-products.ts
// under jiti, which has no Nuxt alias resolution.
import { creditsForUsd, DEFAULT_CREDIT_MARGIN_PCT } from './pricing'

export type PlanKey = 'free' | 'supporter' | 'sponsor' | 'partner'
export type BillingInterval = 'monthly' | 'yearly'

const PLAN_KEYS: readonly PlanKey[] = ['free', 'supporter', 'sponsor', 'partner']

/** Coerce an unknown plan string (API / IndexedDB) to a valid PlanKey. */
export function normalizePlanKey(value: string | null | undefined): PlanKey {
  if (value && (PLAN_KEYS as readonly string[]).includes(value)) return value as PlanKey
  return 'free'
}

/** One-time signup bonus. MUST match the constant in grant_signup_credits
 *  (0018, raised to 100_000 in 0142, re-denominated in 0165) — this one grant is a
 *  fixed promo, not price-derived, so it stays a hand-set constant mirrored in SQL.
 *  In 50-token credits a widget build is ~600–1,200, so this is about a hundred
 *  builds (≈ $75 of provider cost at the peg — a deliberate welcome, not a rounding). */
export const SIGNUP_BONUS_CREDITS = 100_000

/** Plans purchasable through Stripe Checkout (Partner is contact-sales). */
export const PAID_PLANS = ['supporter', 'sponsor'] as const

export type PaidPlanKey = (typeof PAID_PLANS)[number]

export function isPaidPlan(key: string): key is PaidPlanKey {
  return (PAID_PLANS as readonly string[]).includes(key)
}

/** Months paid on a yearly plan (2 months free vs 12 × monthly). Used by the Plans UI
 *  and by `scripts/sync-stripe-products.ts` when creating yearly Prices. */
export const YEARLY_MONTHS_PAID = 10

/** USD subscription amounts (cents). Single source of truth for Stripe sync + UI. */
export const SUBSCRIPTION_PRICING: Record<PaidPlanKey, { name: string; monthlyCents: number }> = {
  supporter: { name: 'Nexow Lite', monthlyCents: 999 },
  sponsor: { name: 'Nexow Elite', monthlyCents: 6999 }
}

/** Stripe unit_amount for a plan+interval. */
export function subscriptionPriceCents(plan: PaidPlanKey, interval: BillingInterval): number {
  const { monthlyCents } = SUBSCRIPTION_PRICING[plan]
  return interval === 'monthly' ? monthlyCents : monthlyCents * YEARLY_MONTHS_PAID
}

/**
 * Monthly credit allotment for a plan — DERIVED from its monthly USD price at the given
 * margin, so it carries the same margin as every other product and shrinks automatically
 * if provider prices rise. Re-granted (use-it-or-lose-it) on each paid invoice; `free`'s
 * balance comes from the one-time signup grant, and `partner` is a custom contract — both
 * 0 here. The server passes the runtime margin (webhook invoice.paid); the UI passes
 * useCreditMargin() so the advertised amount matches what's granted.
 */
export function planCredits(plan: PlanKey, marginPct: number = DEFAULT_CREDIT_MARGIN_PCT): number {
  if (plan !== 'supporter' && plan !== 'sponsor') return 0
  return creditsForUsd(SUBSCRIPTION_PRICING[plan].monthlyCents, marginPct)
}

/** Monthly USD price for display (Plans tab). */
export function subscriptionMonthlyUsd(plan: PaidPlanKey): number {
  return SUBSCRIPTION_PRICING[plan].monthlyCents / 100
}

/** Stable Stripe Price lookup_key — idempotent sync in scripts/sync-stripe-products.ts. */
export function subscriptionLookupKey(plan: PaidPlanKey, interval: BillingInterval): string {
  return `nexow_${plan}_${interval}`
}

/** Metadata stamped on subscription Products/Prices for dashboard search. */
export const STRIPE_CATALOG_VERSION = '1'

/** The env var holding the Stripe Price ID for a plan+interval, e.g.
 *  STRIPE_PRICE_SPONSOR_MONTHLY. Set via `wrangler secret put` (Workers) or .env. */
export function priceEnvKey(plan: 'supporter' | 'sponsor', interval: BillingInterval): string {
  return `STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`
}

/** All price env keys, for building the reverse price-id → {plan,interval} map. */
export function allPriceEnvKeys(): { key: string; plan: 'supporter' | 'sponsor'; interval: BillingInterval }[] {
  const out: { key: string; plan: 'supporter' | 'sponsor'; interval: BillingInterval }[] = []
  for (const plan of ['supporter', 'sponsor'] as const) {
    for (const interval of ['monthly', 'yearly'] as const) {
      out.push({ key: priceEnvKey(plan, interval), plan, interval })
    }
  }
  return out
}

/** Compact display string for a credit amount (10_000 → "10K", 800_000 → "800K"). */
export function creditsLabel(n: number): string {
  if (n >= 1_000_000) return `${n / 1_000_000}M`
  if (n >= 1_000) return `${n / 1_000}K`
  return String(n)
}

// ─────────────────────────── one-time credit top-ups ───────────────────────────
// Buy-more packs: a single Stripe payment (mode:'payment', no subscription) that grants
// credits which persist ~12 months. Each pack has a fixed USD PRICE; its credit grant is
// DERIVED (price ÷ per-credit sale price) at the current margin, then boosted by an
// explicit, deliberate VOLUME BONUS up the tiers (the "X% off" upsell). So the base margin
// is identical across packs and the only variance is the transparent volume curve — no
// accidental per-pack markup drift. The price is charged via inline price_data at checkout
// (no pre-created Stripe Price needed); the grant + billing_transactions row are written
// by the webhook on checkout.session.completed (mode:'payment'), idempotent on session id.

export interface CreditPack {
  id: string
  /** One-time price in USD cents (Stripe unit_amount) — the fixed anchor. */
  priceCents: number
  /** Deliberate extra credits over the base (price-derived) grant, 0–1 (e.g. 0.2 = +20%
   *  = a ~17% volume discount). The only intended per-pack margin variance. */
  volumeBonus: number
  /** Optional "Best value" style highlight on the card. */
  featured?: boolean
}

// The ids are Stripe IDENTITY keys (nexow_pack_id metadata, lookup_keys) from the
// one-token-credit era and no longer describe the grant — a 'cr20k' pack grants ~1,100
// 50-token credits. They must never be renamed: scripts/sync-stripe-products.ts matches
// existing Products on them, and renaming would orphan every pack in Stripe.
export const CREDIT_PACKS: CreditPack[] = [
  { id: 'cr20k', priceCents: 499, volumeBonus: 0 },
  { id: 'cr75k', priceCents: 1699, volumeBonus: 0.05 },
  { id: 'cr250k', priceCents: 4999, volumeBonus: 0.12, featured: true },
  { id: 'cr750k', priceCents: 12999, volumeBonus: 0.2 }
]

/** Purchased credits last ~12 months (vs plan credits, which reset each period). */
export const PURCHASE_CREDIT_TTL_DAYS = 365

export function creditPack(id: string): CreditPack | undefined {
  return CREDIT_PACKS.find((p) => p.id === id)
}

/**
 * Credits a pack grants: base (price ÷ sale-price at the margin) × the volume bonus, then
 * rounded to a clean catalog number. The server passes the runtime margin (checkout stamps
 * the result into Stripe metadata so the grant is locked at purchase time); the UI passes
 * useCreditMargin() so the tile shows what will be granted.
 */
export function packCredits(pack: CreditPack, marginPct: number = DEFAULT_CREDIT_MARGIN_PCT): number {
  return creditsForUsd(pack.priceCents * (1 + pack.volumeBonus), marginPct)
}

/** Display name for a credit pack Product in Stripe (credits computed by the caller). */
export function creditPackProductName(credits: number): string {
  return `${credits.toLocaleString('en-US')} Nexow AI credits`
}

/** Stable Stripe Price lookup_key for a one-time credit pack. */
export function creditPackLookupKey(packId: string): string {
  return `nexow_pack_${packId}`
}

/** The pack's advertised volume discount vs the base per-credit rate, 0–1. Derived purely
 *  from the volume bonus (bonus/(1+bonus)), so it's margin-independent and never drifts. */
export function packDiscount(pack: CreditPack): number {
  return pack.volumeBonus / (1 + pack.volumeBonus)
}

/** Parse a credit amount from Stripe metadata or a numeric string (strips commas). */
export function parseCreditAmount(raw: string | number | null | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.trunc(raw)
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw.replace(/[,_\s]/g, ''))
    if (Number.isFinite(n) && n > 0) return Math.trunc(n)
  }
  return 0
}

/** Resolve how many credits a paid Checkout session should grant. The STAMPED metadata
 *  amount is authoritative — checkout wrote the exact credits quoted+charged at the margin
 *  in force then, so the grant is locked to what the user bought even if the margin later
 *  changes. Falls back to deriving from the pack (at the default margin) for a legacy
 *  session that carried no credits metadata. */
export function resolvePurchaseCredits(packId: string, metadataCredits?: string | null): number {
  const fromMeta = parseCreditAmount(metadataCredits)
  if (fromMeta > 0) return fromMeta
  const pack = creditPack(packId)
  return pack ? packCredits(pack) : 0
}

