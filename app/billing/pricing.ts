// The credit ⇄ token ⇄ dollar pricing engine — the single, robust expression of what a
// credit is WORTH and what it COSTS, so pricing stays honest and auto-adjusts when the AI
// provider's list prices change. DOM-free and SDK-free: shared by plans.ts, the Stripe
// routes, the Plans/Buy-credits UI, and the pricing tests.
//
// The sticky relationship (per credit):
//
//     1 credit  =  X tokens   =   Y USD (real provider cost)   ×  (1 + Z)  →  sale price
//                  └ model-dep ┘    └ constant by construction ┘   └ margin ┘
//
//   • Y — the REAL cost of a credit. A credit is cost-normalised: burning 1 credit always
//     costs the operator exactly TOKENS_PER_CREDIT (50) Sonnet-4.6 output tokens =
//     PEG_CENTS/1e6 cents = $0.00075, WHATEVER model produced it (Opus just burns credits
//     ~1.67× faster because it costs more). So Y is a single constant, `CREDIT_COST_CENTS`.
//     This is what the ledger charges (app/codegen/credits.ts) — never marked up, so we
//     can never overspend a user's paid budget. A widget build is ~600–1,200 credits.
//   • X — how many tokens a credit buys, per model+bucket. `PEG_CENTS / rate` (e.g. 50
//     Sonnet output tokens, 30 Opus output tokens, 150 Haiku output tokens). Model- and
//     bucket-dependent — the "depends on model and provider" term.
//   • Z — the operator's profit margin, a percentage from the env (buy-side): we SELL a
//     credit for cost × (1 + Z/100). All plan/pack credit grants derive from their fixed
//     USD price ÷ this sale price, so every product carries the SAME margin and the grant
//     shrinks automatically if the provider raises prices. Update Z via
//     NUXT_PUBLIC_CREDIT_MARGIN_PCT — no code change.
//
// To re-price when Anthropic's list changes: edit MODEL_RATES in app/codegen/credits.ts
// (the single cost source). PEG_CENTS, Y, X and every derived grant follow from it.

import { PEG_CENTS, rateFor, type ModelRate } from '../codegen/credits'

/**
 * Z (default). The operator's profit margin over real provider cost, as a percentage:
 * we sell a credit for cost × (1 + pct/100). Overridden per-deploy by
 * NUXT_PUBLIC_CREDIT_MARGIN_PCT (see nuxt.config runtimeConfig.public.creditMarginPct).
 *
 * 480 % (≈ 5.8× cost) is the shipped default: it re-aligns every plan/pack to ONE
 * per-credit rate while preserving the featured Sponsor plan's headline grant and never
 * REDUCING any existing advertised amount (entry tiers become more generous). Raise it to
 * protect entry-tier revenue (e.g. 1150 ≈ the historical blended markup) — grants shrink
 * proportionally. See the pricing review artifact for the full trade-off table.
 */
export const DEFAULT_CREDIT_MARGIN_PCT = 480

/** Y — the real provider cost of one credit, in USD cents. Constant by construction
 *  (a credit is TOKENS_PER_CREDIT Sonnet-4.6 output tokens of cost). PEG_CENTS is cents
 *  per 1M tokens at that peg, so one credit costs PEG_CENTS / 1e6 cents. */
export const CREDIT_COST_CENTS = PEG_CENTS / 1_000_000 // 0.075 ¢ = $0.00075

/** Y in whole USD, for display ("a credit costs us $X"). */
export function creditCostUsd(): number {
  return CREDIT_COST_CENTS / 100
}

/**
 * Coerce a raw margin value (env string / runtimeConfig number / undefined) to a usable
 * percentage. Non-finite, negative, or absurd (> 100_000 %) inputs fall back to the
 * default, so a misconfigured env can never make credits free or nonsensically dear.
 */
export function resolveMarginPct(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN
  if (!Number.isFinite(n) || n < 0 || n > 100_000) return DEFAULT_CREDIT_MARGIN_PCT
  return n
}

/** The SALE price of one credit in USD cents, at a given margin: cost × (1 + Z). */
export function creditSaleCents(marginPct: number = DEFAULT_CREDIT_MARGIN_PCT): number {
  return CREDIT_COST_CENTS * (1 + resolveMarginPct(marginPct) / 100)
}

/** The sale price of one credit in whole USD (for "≈ $X / 1M credits" style copy). */
export function creditSaleUsd(marginPct: number = DEFAULT_CREDIT_MARGIN_PCT): number {
  return creditSaleCents(marginPct) / 100
}

/**
 * X — how many tokens of `model` one credit buys for a given bucket (default output).
 * PEG_CENTS / rate, at the OpenRouter rates in MODEL_RATES (e.g. 75 Sonnet 5.5 output
 * tokens). The "1 credit = X AI tokens (depends on model and provider)" term.
 */
export function tokensPerCredit(model: string, bucket: keyof ModelRate = 'output'): number {
  const rate = rateFor(model)[bucket]
  return rate > 0 ? PEG_CENTS / rate : 0
}

/**
 * Round a raw credit amount to a clean catalog number. Marketing likes round grants; the
 * step scales with magnitude so small packs stay precise and large ones stay tidy. Pure
 * and deterministic (no Math.random / Date). The steps are sized for the 50-token credit,
 * where a plan grants thousands, not hundreds of thousands (a 1,000 step on a 2,300-credit
 * grant would be a 13 % rounding error).
 */
export function niceRound(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0
  const step = n < 400 ? 10 : n < 4_000 ? 100 : n < 20_000 ? 500 : 1_000
  return Math.round(n / step) * step
}

/**
 * The robust derivation: how many credits a fixed USD price buys at a given margin.
 * grants = round(priceCents / saleCentsPerCredit). This is what makes a plan/pack grant
 * auto-adjust — raise MODEL_RATES (provider price up) or the margin and the same $ buys
 * fewer credits, holding the margin constant. Pass round:false for exact (audit/tests).
 */
export function creditsForUsd(
  priceCents: number,
  marginPct: number = DEFAULT_CREDIT_MARGIN_PCT,
  round = true
): number {
  if (priceCents <= 0) return 0
  const raw = priceCents / creditSaleCents(marginPct)
  return round ? niceRound(raw) : Math.floor(raw)
}

/** Inverse: the USD-cents price to charge for `credits` at a given margin (ceil so a
 *  rounding crack never sells below cost + margin). */
export function usdCentsForCredits(credits: number, marginPct: number = DEFAULT_CREDIT_MARGIN_PCT): number {
  return Math.ceil(Math.max(0, credits) * creditSaleCents(marginPct))
}

/**
 * Audit: the effective profit margin (%) a product actually carries, from its fixed price
 * and granted credits. margin = price / (credits × cost) − 1. Lets a test/dashboard flag
 * any product priced below the target floor (selling near or under cost).
 */
export function impliedMarginPct(priceCents: number, credits: number): number {
  if (credits <= 0) return 0
  const cost = credits * CREDIT_COST_CENTS
  return cost > 0 ? (priceCents / cost - 1) * 100 : 0
}
