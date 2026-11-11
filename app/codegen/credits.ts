// Credit accounting for platform-mode codegen — the shared vocabulary for how many
// credits a generation costs. DOM-free and SDK-free so the client composables, the
// server proxy routes and the reconcile task all agree (mirrors config.ts / usage.ts).
//
// A "credit" is COST-NORMALISED: 1 credit ≡ the operator's Anthropic cost of FIFTY
// Sonnet-4.6 output tokens ($15 / 1M tokens → $0.00075 per credit). Every model×bucket
// therefore debits credits in exact proportion to what it costs Nexow, so the dollar cost
// of burning N credits is constant regardless of which model the user picks — margin is
// locked by construction (Opus just burns credits faster because it costs more). Update
// MODEL_RATES whenever Anthropic's price list changes; that is the single source of truth
// for cost.
//
// WHY 50 TOKENS AND NOT 1: a credit is a product unit, not a token. A widget turn re-sends
// ~100k prompt tokens (contract, capability cards, the current module) and writes several
// thousand, so at one token per credit a single build cost 40–60k credits and the 100k
// welcome grant was gone after two conversations. At fifty tokens per credit a build lands
// around 600–1,200 credits — "1k credits ≈ one build, 100k ≈ a hundred" — which is the
// scale the grant, the plans and the balance chip are all written against. Changing
// TOKENS_PER_CREDIT re-denominates EVERY stored amount; see 0165_credit_repeg_50x.sql for
// the one-off rescale that went with the 1 → 50 move.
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

// $/MTok × 100. Cache-read ≈ 0.1× input, cache-write(5m) ≈ 1.25× input — except Opus 5.5,
// whose cache hits are 0.05× input.
export const MODEL_RATES: Record<string, ModelRate> = {
  'claude-fable-5': { input: 1000, output: 5000, cacheRead: 100, cacheWrite: 1250 },
  'claude-opus-5-5': { input: 400, output: 2000, cacheRead: 20, cacheWrite: 500 },
  // Turbo: Opus 5.5 at fast speed — 2× the standard rate, cache multipliers on top. A
  // billing id only (FAST_BILLING_MODEL); the API is sent claude-opus-5-5 + speed:"fast".
  'claude-opus-5-5-fast': { input: 800, output: 4000, cacheRead: 40, cacheWrite: 1000 },
  'claude-opus-4-8': { input: 500, output: 2500, cacheRead: 50, cacheWrite: 625 },
  // Listed BEFORE 'claude-sonnet-5': rateFor's prefix fallback would otherwise match a dated
  // Sonnet 5.5 id to Sonnet 5. Cache hits are 0.05× input here too (live pricing, 2026-11-06).
  'claude-sonnet-5-5': { input: 200, output: 1000, cacheRead: 10, cacheWrite: 250 },
  // $2 / $10 is its standard price: the rise to $3 / $15 planned for 2026-09-01 was called
  // off (live pricing, 2026-11-09). Cache hits are the usual 0.1× input.
  'claude-sonnet-5': { input: 200, output: 1000, cacheRead: 20, cacheWrite: 250 },
  'claude-sonnet-4-6': { input: 300, output: 1500, cacheRead: 30, cacheWrite: 375 },
  // Prompts up to 100k tokens, which every use here is. Write rounded up from $0.125.
  'claude-haiku-5-5': { input: 10, output: 50, cacheRead: 1, cacheWrite: 13 },
  'claude-haiku-4-5': { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 }
}

// Unknown/unlisted model ⇒ price at the most-expensive rate so a model we forgot to add
// can never under-charge (fail-safe).
const FALLBACK_RATE = MODEL_RATES['claude-opus-4-8']!

/** How many Sonnet-4.6 output tokens one credit buys — the coarseness of the unit. */
export const TOKENS_PER_CREDIT = 50

// The peg: 1 credit == TOKENS_PER_CREDIT Sonnet-4.6 output tokens, expressed in cents per
// MTok so the 1e6 in "per MTok" cancels between numerator and peg:
// credits = Σ(tokens × cents) / PEG_CENTS. Exported as the single anchor for the USD value
// of a credit (see app/billing/pricing.ts, which turns this at-cost peg into the sale
// price via the operator's profit margin).
export const PEG_CENTS = MODEL_RATES['claude-sonnet-4-6']!.output * TOKENS_PER_CREDIT // 75_000

// Optional COST cushion over raw at-cost — NOT the profit margin. 1.0 keeps a burned
// credit denominated in exactly one Sonnet-output-token of Anthropic cost (so the ledger
// records true cost). The profit MARGIN is a buy-side concept and lives entirely in
// app/billing/pricing.ts: we sell each credit at cost × (1 + margin) but still BURN it at
// cost, so the ledger can never overspend a user's paid budget. Bump this only to pad the
// recorded cost for thinking-token drift / provider price moves.
export const CREDIT_MARGIN = 1.0

/** Rough credit cost of one widget build turn (first prompt on a fresh widget, Opus-class
 *  model, ~100k prompt tokens cached + a few thousand written). A display heuristic for
 *  "how many builds is this balance" copy — never used to charge anything. */
export const CREDITS_PER_WIDGET_BUILD = 1_000

// ── Virtual machine (Insert PC) time-metered pricing ──
// VMs are billed by wall-clock time, not tokens. A credit is still worth PEG_CENTS/1e6
// cents, so credits = costCents * 1e6 / PEG_CENTS (= costCents / 0.075 cents). Burned AT
// COST like every credit; the optional markup is a VM-only surcharge
// (NUXT_PUBLIC_VM_MARKUP_PCT) that rides on top for margin — pass 0 to bill at cost.

/** Credits for `minutes` of running VM at a provider rate (integer-ish cents/hour, compute
 *  + OS license). Ceil once over the whole interval — callers pass cumulative minutes and
 *  debit only the delta past what a session already paid, so a cheap hourly rate is never
 *  inflated by per-minute rounding. */
export function creditsForVmMinutes(priceCentsPerHour: number, minutes: number, markupPct = 0): number {
  if (!(priceCentsPerHour > 0) || !(minutes > 0)) return 0
  const costCents = (priceCentsPerHour * minutes) / 60
  const markup = 1 + Math.max(0, markupPct) / 100
  return Math.ceil((costCents * markup * 1_000_000) / PEG_CENTS)
}

/** Credits per hour at a provider rate — the picker's "~ N credits/hr" estimate. */
export function creditsPerHourForVm(priceCentsPerHour: number, markupPct = 0): number {
  return creditsForVmMinutes(priceCentsPerHour, 60, markupPct)
}

// ── Kwami voice (OpenAI Realtime) time-metered pricing ──
// A voice session is a WebRTC call to OpenAI: the browser streams straight to it on a
// short-lived key the server mints, so the server can't count tokens — it bills
// CONNECTED MINUTES, at a rate that covers a minute of non-stop speech either way:
// gpt-realtime-2.1-mini audio out $20/1M tokens (~1,200 tokens per spoken minute ≈ 2.4¢)
// plus gpt-4o-mini-transcribe on the mic (~0.3¢/min). Silence is billed like speech —
// simple, and never under the provider cost. Prices: developers.openai.com/api/docs/pricing
// (checked 2026-11-10).
export const VOICE_CENTS_PER_MINUTE = 3
/** Minutes charged up front when a session's key is minted (covers the first stretch). */
export const VOICE_PREPAID_MINUTES = 2
/** A Realtime session lasts at most 60 minutes; ticks past that are refused. */
export const VOICE_MAX_SESSION_MINUTES = 60

/** Credits for `minutes` of a voice session (ceil once over the interval). */
export function creditsForVoiceMinutes(minutes: number): number {
  if (!(minutes > 0)) return 0
  return Math.ceil((VOICE_CENTS_PER_MINUTE * minutes * 1_000_000) / PEG_CENTS)
}

/** Credits for `minutes` of hibernated snapshot storage: a per-GB-month rate prorated to
 *  the minute (30-day month). Cheap by design — a stopped PC should cost cents/day, not
 *  the compute rate. Ceil once over the interval, same contract as creditsForVmMinutes. */
export function creditsForVmStorageMinutes(centsPerGbMonth: number, gb: number, minutes: number, markupPct = 0): number {
  if (!(centsPerGbMonth > 0) || !(gb > 0) || !(minutes > 0)) return 0
  const minutesPerMonth = 60 * 24 * 30
  const costCents = (centsPerGbMonth * gb * minutes) / minutesPerMonth
  const markup = 1 + Math.max(0, markupPct) / 100
  return Math.ceil((costCents * markup * 1_000_000) / PEG_CENTS)
}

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
export function costCents(usage: TokenUsage, model: string): number {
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
export function creditsPerOutputToken(model: string): number {
  return (CREDIT_MARGIN * rateFor(model).output) / PEG_CENTS
}

export interface ReserveOptions {
  model: string
  maxTokens: number
  inputCap: number
  rounds?: number
  strict?: boolean
}

/** A reserve, split into the part that pays for INPUT and the part that pays for OUTPUT. */
export interface ReserveBreakdown {
  input: number
  output: number
  total: number
}

/**
 * Credits to reserve BEFORE the Anthropic call, split into its input and output halves.
 *
 * SPLIT, not one number, because the gate subtracts the input half from the hold to size
 * max_tokens (see openCreditGateForUser) — and it used to re-derive that subtrahend by
 * hand, with input maths of its own that could drift from the estimate's. It did drift,
 * and the two halves are only meaningful together, so they are computed together.
 *
 * The input model tracks how the tool loop ACTUALLY bills. Every round re-sends the same
 * prefix and that prefix is cached (see cachedSystem), so round 1 pays the cache-WRITE
 * rate and each later round pays the cache-READ rate — roughly a tenth of the input rate.
 * Charging `rounds ×` the full input rate, as this used to, over-reserved a real Opus
 * widget turn by ~3.4× (207,782 credits held against 61,724 actually spent), which is how
 * a healthy balance ran out of output budget. One full-rate `inputCap` is kept on top as
 * the allowance for the uncached tail that grows each round: tool results and the
 * assistant transcript.
 *
 * `strict` reserves `rounds × maxTokens` of output (the absolute ceiling of the tool
 * loop). The default (soft) reserves a single `maxTokens` — only the final code turn
 * emits real output; tool turns are silent per the widget contract. settle clamps the
 * charge to the hold either way, so a soft estimate only ever risks the operator eating
 * overflow, never a user overspend.
 */
export function reserveBreakdown(opts: ReserveOptions): ReserveBreakdown {
  const rounds = Math.max(1, opts.rounds ?? 1)
  const input = creditsFor(
    {
      inputTokens: opts.inputCap,
      outputTokens: 0,
      cacheWriteTokens: opts.inputCap, // first round primes the contract-prefix cache
      cacheReadTokens: opts.inputCap * (rounds - 1) // every later round re-reads it
    },
    opts.model
  )
  const output = creditsFor(
    {
      inputTokens: 0,
      outputTokens: opts.maxTokens * (opts.strict ? rounds : 1),
      cacheWriteTokens: 0,
      cacheReadTokens: 0
    },
    opts.model
  )
  return { input, output, total: input + output }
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

/**
 * Thrown when the AI PROVIDER is unavailable to the platform — the operator's Anthropic
 * account is out of funds, its key was rejected, or Anthropic is down/rate-limiting.
 * Distinct from InsufficientCreditsError on purpose: that one means the USER is out of
 * Nexow credits, this one means the user did nothing wrong and was charged nothing.
 * Conflating them is what made an operator billing outage read as "your credits are
 * gone" (see server/utils/aiProviderError.ts).
 */
export class AiUnavailableError extends Error {
  /** True when the provider was rate-limiting rather than failing outright. */
  rateLimited: boolean
  constructor(rateLimited = false) {
    super('ai_unavailable')
    this.name = 'AiUnavailableError'
    this.rateLimited = rateLimited
  }
}

/**
 * Thrown when a platform AI stream ended before the model had said anything — the
 * response body was truncated (or empty) with no terminal frame.
 *
 * This is the failure that used to be INVISIBLE. A streaming route answers 200 the
 * instant it opens its stream, so an upstream failure a few hundred ms later could
 * no longer be reported as a status: the browser just saw a clean, empty 200 and
 * every consumer read that as a successful empty answer — a blank chat bubble, no
 * error, no Retry, the panel simply dead. Nothing is charged for a turn that
 * produced nothing (the server releases the credit hold in full), so this is always
 * safe to retry.
 */
export class AiStreamInterruptedError extends Error {
  constructor() {
    super('ai_stream_interrupted')
    this.name = 'AiStreamInterruptedError'
  }
}

/**
 * Thrown by the platform transport when a build's stream ended with a `continue` record:
 * this SLICE of a long build is over and the turn goes on server-side from its checkpoint
 * (see server/utils/widgetBuildJobs.ts). Not a failure and not an answer — whatever text
 * or code the slice streamed is NOT the turn's result, so nothing may be committed from
 * it. The caller follows the job instead (useWidgetBuildJobs drives the next slice).
 */
export class BuildContinuesError extends Error {
  jobId: string
  constructor(jobId: string) {
    super('build_continues')
    this.name = 'BuildContinuesError'
    this.jobId = jobId
  }
}

/**
 * Thrown when the model hit its OUTPUT CAP mid-answer and what it had produced was
 * code we would otherwise have persisted.
 *
 * This is a silent-corruption guard, not a nicety. The SDK accumulates a tool's
 * input with a TOLERANT partial-JSON parser, so a turn that stops on `max_tokens`
 * part-way through `write_widget` still hands the loop a perfectly well-formed
 * `{ code: string }` — just with the module cut off mid-statement. Nothing
 * downstream can tell: it lints (a truncated module usually still parses as far as
 * the linter looks), it commits, and the user gets a version that never worked.
 *
 * It reproduces exactly, which is what makes it so confusing in the wild:
 * `affordableMaxTokens` clamps max_tokens to what the balance affords, so a
 * low-balance account truncates at the same character on every retry.
 *
 * `partial` is true when some output did arrive — the turn is billable and the
 * remedy is a smaller request, not a retry of the same one.
 */
export class CodegenOutputTruncatedError extends Error {
  partial: boolean
  constructor(partial = true) {
    super('codegen_output_truncated')
    this.name = 'CodegenOutputTruncatedError'
    this.partial = partial
  }
}

/**
 * Re-type a terminal error frame that arrived INSIDE a stream body (the only channel
 * left once the route has answered 200) into the same typed errors a pre-stream HTTP
 * failure would have produced — so both UIs keep exactly one set of error branches.
 */
export function aiErrorFromFrame(
  frame: { status?: number, code?: string, message?: string, balance?: number },
  fallback: string
): Error {
  const code = frame.code ?? ''
  const status = Number(frame.status ?? 0)
  if (status === 402 || code === 'insufficient_credits') return new InsufficientCreditsError(Number(frame.balance ?? 0))
  if (status === 401) return new AuthRequiredError()
  if (status === 503 || code === 'ai_provider_unavailable') return new AiUnavailableError()
  if (status === 429 || code === 'ai_provider_rate_limited') return new AiUnavailableError(true)
  if (code === 'codegen_output_truncated') return new CodegenOutputTruncatedError()
  return new Error(frame.message || code || fallback)
}

/**
 * True when Anthropic rejected the call because the ACCOUNT BEHIND THE KEY has no funds.
 *
 * Only meaningful in private/BYOK mode, where the key is the USER's — so the message is
 * both true and actionable ("top up your own Anthropic account"). In platform mode the
 * same failure is the operator's and never reaches the browser: the server maps it to a
 * 503 first (server/utils/aiProviderError.ts).
 */
export function isProviderOutOfFunds(err: unknown): boolean {
  const e = (err ?? {}) as { status?: number, message?: string }
  return e.status === 400 && /credit balance is too low/i.test(e.message ?? '')
}

/**
 * Turn a failed platform-route Response into a typed, presentable error. Handles the
 * cases both AI transports share; 402/401 stay with the callers, which differ (codegen
 * also refreshes the displayed balance).
 *
 * Never returns the raw body: Nitro's error payload is a JSON blob (url, statusCode,
 * stack) that used to land in the chat verbatim as "Something went wrong: {…}".
 */
export async function aiTransportError(res: Response, fallback: string): Promise<Error> {
  const payload = await res.json().catch(() => null) as { statusMessage?: string, message?: string } | null
  const code = payload?.statusMessage ?? ''
  const detail = payload?.message || code

  // Provider outage ONLY. Other 503s from this family (durable-run insert failed,
  // billing ledger down, platform mode disabled) used to be remapped to the same
  // "AI service is temporarily unavailable" card — which hid the real reason and
  // told the user to switch keys for a database / config problem.
  if (code === 'ai_provider_unavailable') return new AiUnavailableError()
  if (res.status === 429 || code === 'ai_provider_rate_limited') return new AiUnavailableError(true)
  // A body-less 503 (Cloudflare HTML, an empty worker crash) has no code to tell
  // apart from a provider outage — treat it as one so the user still gets Retry.
  if (res.status === 503 && !code && !payload?.message) return new AiUnavailableError()

  // A real bug on our side (e.g. a request shape the API rejects) — keep the detail,
  // which is what makes it diagnosable, but not the surrounding Nitro envelope.
  return new Error(detail || `${fallback} (${res.status})`)
}

// What a request that never got an answer looks like, per runtime: Chrome's "Failed to
// fetch", Firefox's "NetworkError when attempting to fetch resource.", Safari's "Load
// failed" / "The network connection was lost.", Node's "fetch failed", and the
// Anthropic SDK's "Connection error." / "Request timed out.".
const NETWORK_FAILURE = /failed to fetch|networkerror|load failed|network connection was lost|fetch failed|^connection error\.?$|^request timed out\.?$/i
const FAILURE_DETAIL_MAX = 280

/**
 * What a failed AI turn should SAY once every typed error above has had its chance —
 * or '' when the honest answer is "the request never got through", which the UI words
 * itself ("Couldn't reach the AI — check your connection").
 *
 * The widget builder used to show that connection copy for EVERY untyped failure, so a
 * server 400/413/500 whose message named the actual problem (aiErrorFrame keeps it on
 * purpose) read as the user's Wi-Fi. Only a request that reached nothing earns the
 * connection wording now; anything else says what it was.
 */
export function aiFailureDetail(err: unknown): string {
  const e = (err ?? {}) as { name?: unknown, message?: unknown, error?: { error?: { message?: unknown } } }
  if (e.name === 'AbortError') return ''
  const message = typeof e.message === 'string' ? e.message : typeof err === 'string' ? err : ''
  if (!message.trim() || NETWORK_FAILURE.test(message.trim())) return ''
  // The Anthropic SDK (private mode) prefixes the status and JSON-stringifies the whole
  // response body into `message`; the provider's own sentence is nested inside it.
  const nested = e.error?.error?.message
  const text = (typeof nested === 'string' && nested.trim() ? nested : message).replace(/\s+/g, ' ').trim()
  return text.length > FAILURE_DETAIL_MAX ? `${text.slice(0, FAILURE_DETAIL_MAX - 1)}…` : text
}
