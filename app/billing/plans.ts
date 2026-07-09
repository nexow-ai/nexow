// The billing source of truth: plan keys, their monthly credit allotments, and the
// Stripe price env-var names. DOM-free and SDK-free so it's shared verbatim by the
// Stripe webhook (which re-grants credits on invoice.paid), the checkout route (which
// resolves plan+interval → price id), and the Plans UI (whose stat strings derive
// from these numbers). Keep the credit amounts here in lockstep with the SQL:
// SIGNUP_BONUS_CREDITS mirrors the 0018_credits.sql signup trigger, and each plan's
// monthly amount is what invoice.paid passes to reset_plan_credits.

export type PlanKey = 'free' | 'supporter' | 'sponsor' | 'partner'
export type BillingInterval = 'monthly' | 'yearly'

/** Monthly credit allotment per plan — the amount re-granted (use-it-or-lose-it) on
 *  each paid invoice. `free`'s balance comes from the one-time signup grant, not here;
 *  `partner` is a custom contract, not self-serve Checkout. */
export const CREDITS_BY_PLAN: Record<PlanKey, number> = {
  free: 0,
  supporter: 50_000,
  sponsor: 800_000,
  partner: 0
}

/** One-time signup bonus. MUST match the constant in the 0018_credits.sql signup
 *  trigger (grant_signup_credits → 10000). Surfaced here for the UI only. */
export const SIGNUP_BONUS_CREDITS = 10_000

/** Plans purchasable through Stripe Checkout (Partner is contact-sales). */
export const PAID_PLANS: readonly PlanKey[] = ['supporter', 'sponsor'] as const

export function isPaidPlan(key: string): key is 'supporter' | 'sponsor' {
  return (PAID_PLANS as readonly string[]).includes(key)
}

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
// credits which persist ~12 months. Priced just above the subscription per-credit rate
// so subscribing stays the better deal, with a volume discount up the tiers. The price
// is charged via inline price_data at checkout (no pre-created Stripe Price needed), and
// the grant + a billing_transactions row are written by the webhook on
// checkout.session.completed (mode:'payment'), idempotent on the session id.

export interface CreditPack {
  id: string
  credits: number
  /** One-time price in USD cents (Stripe unit_amount). */
  priceCents: number
  /** Optional "Best value" style highlight on the card. */
  featured?: boolean
}

export const CREDIT_PACKS: CreditPack[] = [
  { id: 'cr20k', credits: 20_000, priceCents: 499 },
  { id: 'cr75k', credits: 75_000, priceCents: 1699 },
  { id: 'cr250k', credits: 250_000, priceCents: 4999, featured: true },
  { id: 'cr750k', credits: 750_000, priceCents: 12999 }
]

/** Purchased credits last ~12 months (vs plan credits, which reset each period). */
export const PURCHASE_CREDIT_TTL_DAYS = 365

export function creditPack(id: string): CreditPack | undefined {
  return CREDIT_PACKS.find((p) => p.id === id)
}

/** Volume discount vs the smallest (baseline) pack's per-credit price, 0–1. */
export function packDiscount(pack: CreditPack): number {
  const base = CREDIT_PACKS[0]!
  const baseRate = base.priceCents / base.credits
  const rate = pack.priceCents / pack.credits
  return Math.max(0, 1 - rate / baseRate)
}

