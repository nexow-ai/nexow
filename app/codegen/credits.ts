// Credit accounting for platform-mode codegen — the shared vocabulary for how many
// credits a generation costs. DOM-free and SDK-free so the client composables, the
// server proxy routes and the reconcile task all agree (mirrors config.ts / usage.ts).
//
// A "credit" is COST-NORMALISED: 1 credit ≡ the operator's Anthropic cost of one
// Sonnet-4.6 output token ($15 / 1M tokens). Every model×bucket therefore debits credits
// in exact proportion to what it costs Nexow, so the dollar cost of burning N credits is
// constant regardless of which model the user picks — margin is locked by construction
// (Opus just burns credits faster because it costs more). Update MODEL_RATES whenever
// Anthropic's price list changes; that is the single source of truth for cost.
//
// Rates are held as INTEGER cents per million tokens and the credit cost is
// `ceil(Σ(tokens × cents) / PEG_CENTS)` — pure integer arithmetic in the numerator, so a
// clean-multiple generation costs an exact integer (no floating-point overshoot bumping
// the ceil up by one and over-charging).

import type { TokenUsage } from './usage'
import { CODEGEN_MAX_TOKENS } from './config'

/** Anthropic list price in integer cents per 1M tokens, per bucket. */
export interface ModelRate {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

// $/MTok × 100. Cache-read ≈ 0.1× input, cache-write(5m) ≈ 1.25× input.
export const MODEL_RATES: Record<string, ModelRate> = {
  'claude-fable-5': { input: 1000, output: 5000, cacheRead: 100, cacheWrite: 1250 },
  'claude-opus-4-8': { input: 500, output: 2500, cacheRead: 50, cacheWrite: 625 },
  'claude-sonnet-5': { input: 300, output: 1500, cacheRead: 30, cacheWrite: 375 },
  'claude-sonnet-4-6': { input: 300, output: 1500, cacheRead: 30, cacheWrite: 375 },
  'claude-haiku-4-5': { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 }
}

// Unknown/unlisted model ⇒ price at the most-expensive rate so a model we forgot to add
// can never under-charge (fail-safe).
const FALLBACK_RATE = MODEL_RATES['claude-opus-4-8']!

// The peg: 1 credit == one Sonnet-4.6 output token (cents per MTok). The 1e6 in "per MTok"
// cancels between numerator and peg, so credits = Σ(tokens × cents) / PEG_CENTS.
// Exported as the single anchor for the USD value of a credit (see app/billing/pricing.ts,
// which turns this at-cost peg into the sale price via the operator's profit margin).
export const PEG_CENTS = MODEL_RATES['claude-sonnet-4-6']!.output // 1500

// Optional COST cushion over raw at-cost — NOT the profit margin. 1.0 keeps a burned
// credit denominated in exactly one Sonnet-output-token of Anthropic cost (so the ledger
// records true cost). The profit MARGIN is a buy-side concept and lives entirely in
// app/billing/pricing.ts: we sell each credit at cost × (1 + margin) but still BURN it at
// cost, so the ledger can never overspend a user's paid budget. Bump this only to pad the
// recorded cost for thinking-token drift / provider price moves.
export const CREDIT_MARGIN = 1.0

/** Resolve the rate for a model id, tolerating dated suffixes (e.g. the title model
 *  `claude-haiku-4-5-20251001` maps to the `claude-haiku-4-5` rate). */
export function rateFor(model: string): ModelRate {
  const exact = MODEL_RATES[model]
  if (exact) return exact
  for (const key of Object.keys(MODEL_RATES)) {
    if (model.startsWith(key)) return MODEL_RATES[key]!
  }
  return FALLBACK_RATE
}

/** Σ(tokens × cents/MTok) — the integer numerator of the credit cost. */
function costCents(usage: TokenUsage, model: string): number {
  const r = rateFor(model)
  return (
    usage.inputTokens * r.input +
    usage.outputTokens * r.output +
    usage.cacheReadTokens * r.cacheRead +
    usage.cacheWriteTokens * r.cacheWrite
  )
}

/** Credits a generation costs, from its real TokenUsage. Ceil so we never under-charge. */
export function creditsFor(usage: TokenUsage, model: string): number {
  return Math.ceil((CREDIT_MARGIN * costCents(usage, model)) / PEG_CENTS)
}

/** Continuous credits-per-output-token for a model (used to size reservations / caps). */
function creditsPerOutputToken(model: string): number {
  return (CREDIT_MARGIN * rateFor(model).output) / PEG_CENTS
}

/**
 * Worst-case credits to reserve BEFORE the Anthropic call. The hold must be a true upper
 * bound on the eventual charge (settle can only refund, never top up).
 *
 * `strict` reserves `rounds × maxTokens` of output (the absolute ceiling of the doc
 * tool-loop). The default (soft) reserves a single `maxTokens` of output — only the final
 * code turn emits real output; tool turns are silent per the widget contract — plus
 * `rounds ×` the input cap. settle clamps the charge to the hold either way, so the soft
 * estimate only risks the operator eating overflow in a rare pathological tool-turn, never
 * a user overspend.
 */
export function reserveEstimate(opts: {
  model: string
  maxTokens: number
  inputCap: number
  rounds?: number
  strict?: boolean
}): number {
  const rounds = opts.rounds ?? 1
  const worst: TokenUsage = {
    inputTokens: opts.inputCap * rounds,
    outputTokens: opts.maxTokens * (opts.strict ? rounds : 1),
    cacheWriteTokens: opts.inputCap, // first round primes the contract-prefix cache
    cacheReadTokens: 0
  }
  return creditsFor(worst, opts.model)
}

/** The minimum credits worth starting a generation with — below this the route returns
 *  402 rather than granting a near-empty output budget. ~MIN_OUTPUT_TOKENS of output. */
export const MIN_OUTPUT_TOKENS = 256
export function minReserve(model: string, inputCap: number): number {
  return creditsFor(
    { inputTokens: inputCap, outputTokens: MIN_OUTPUT_TOKENS, cacheReadTokens: 0, cacheWriteTokens: 0 },
    model
  )
}

/**
 * How many output tokens a granted hold can actually pay for, so a low-balance user gets a
 * smaller (never overspending) generation. `reservedInputCredits` is the portion of the
 * hold set aside for input/cache; the remainder buys output tokens.
 */
export function affordableMaxTokens(model: string, grantedCredits: number, reservedInputCredits: number): number {
  const perTok = creditsPerOutputToken(model)
  if (perTok <= 0) return CODEGEN_MAX_TOKENS
  const forOutput = Math.max(0, grantedCredits - reservedInputCredits)
  return Math.max(0, Math.min(CODEGEN_MAX_TOKENS, Math.floor(forOutput / perTok)))
}

/** Thrown by the platform transport when the server returns 402 — the generate composables
 *  catch it to surface the top-up / upgrade prompt. */
export class InsufficientCreditsError extends Error {
  balance: number
  constructor(balance = 0) {
    super('insufficient_credits')
    this.name = 'InsufficientCreditsError'
    this.balance = balance
  }
}

/** Thrown by the platform transport when the server returns 401 — the UI catches it to
 *  surface the sign-in / add-your-own-key prompt instead of raw JSON. */
export class AuthRequiredError extends Error {
  constructor() {
    super('auth_required')
    this.name = 'AuthRequiredError'
  }
}
