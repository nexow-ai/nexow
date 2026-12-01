// Server-side credit enforcement for platform-mode AI codegen.
//
// The one guarantee this module exists to make: a platform generation can never spend
// more of the operator's Anthropic budget than the signed-in user has paid for. It
// wires the money-critical lifecycle around each proxy route —
//
//   reserve (hold worst-case credits, atomically, under the account-row lock)
//     → cap max_tokens to what the hold can pay for
//       → run the Anthropic call
//         → settle the REAL usage (two-phase: record_pending then settle_credits,
//            clamped to the hold so actual ≤ reserved); or release on failure.
//
// The authoritative balance + all mutation lives in Postgres
// (supabase/migrations/0018_credits.sql); this is a thin, typed shell over its
// SECURITY DEFINER RPCs, invoked with the service-role client (the only role granted
// execute). If the ledger is unreachable we throw BEFORE the Anthropic call, so a
// billing outage fails closed (no un-metered spend). A crash between the two settle
// phases is reconciled by the sweep (server/tasks/billing/sweep.ts) from the hold's
// pending_* columns — a completed generation is never silently refunded.

import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requestUserId } from '../requestUser'
import { serviceRoleClient } from '../supabaseService'
import type { Database, Json } from '~/types/database.types'
import type { TokenUsage } from '~/codegen/usage'
import { totalTokens } from '~/codegen/usage'
import { reserveBreakdown, minReserve, affordableMaxTokens, creditsFor } from '~/codegen/credits'
import { readBoolEnv, readBoolEnvDefault } from '../runtimeEnv'
import { logWidgetActivity } from '../widgetActivity'
import { refreshPlatformRates } from '../platformAi'

// Hold TTL. Must exceed CODEGEN_TIMEOUT_MS (120s) by a wide margin so the reconcile
// sweep never expires a hold whose generation is still legitimately streaming.
const HOLD_TTL_SECONDS = 300

// Chars→tokens fudge, used to size the input reserve from the payload we send and
// (on an abort before any usage object arrived) to charge a conservative output floor
// so we never under-bill tokens Anthropic already served. ~3.5 chars/token.
const CHARS_PER_TOKEN = 3.5

/** Conservative token count from a character length (round up — never under-bill). */
export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN)
}

export interface CreditGateOptions {
  model: string
  /** The route's own output cap (CODEGEN_MAX_TOKENS / BOT_MAX_TOKENS / 32). */
  maxTokens: number
  /** Realistic input tokens the request sends per round (from the payload length). */
  inputCap: number
  /** Tool-loop rounds; >1 only for the doc-reading widget loop. */
  rounds?: number
  /** Reserve rounds×output (zero operator-leak) vs 1×output (softer, better UX). */
  strict?: boolean
  /** ai_usage_events.kind: 'widget' | 'link' | 'bot' | 'title'. */
  kind: string
  /** Hold.route label / request path. */
  route: string
  /**
   * Refuse (402) rather than open a gate whose output budget lands below this. Without
   * it a barely-affordable hold clamps max_tokens so low that extended thinking eats
   * the whole budget: the model stops on max_tokens with zero text and the UI shows a
   * turn that "thinks" then goes silent. Routes that enable thinking pass their
   * thinking budget + answer floor here so the user gets the honest top-up prompt
   * instead of a garbage turn billed against their last credits.
   */
  minOutputTokens?: number
  /** Output set aside on top of `maxTokens`, which stays the cap of any one request: a turn
   *  that may run a team of agents spends many requests' worth of output in one hold. Handed
   *  back at settlement, like everything else a hold does not spend. */
  extraOutputTokens?: number
  /**
   * How long the hold lives before the reconcile sweep may release it (default
   * HOLD_TTL_SECONDS). A caller whose gate legitimately stays open longer — a durable
   * Copilot run that can chain widget builds and a crew for minutes — must say so, or the
   * sweep releases the hold mid-run and `settle_credits` then charges nothing for it.
   */
  ttlSeconds?: number
  /**
   * The widget this spend belongs to, for the widget's Stats tab (migration 0206). When set,
   * `finish()` logs one `ai` activity row with the tokens and the credits actually charged.
   * Logging rides waitUntil and never touches the money path.
   */
  activity?: CreditGateActivity
}

/** Which widget an AI spend is filed under. Needs a widget id or a lineage id. */
export interface CreditGateActivity {
  widgetId?: string | null
  lineageId?: string | null
  deploymentId?: string | null
  /** The backend invocation that asked (`ctx.ai.*` inside a job, route or tool). */
  invocationId?: string | null
  /** The activity kind (app/widgets/stats/activityKinds.ts, category ai). */
  kind: string
  /** The request, so the write rides its waitUntil. */
  event?: H3Event | null
}

/** What a settled gate spent. `credits` is what the ledger charges (clamped to the hold). */
export interface CreditGateSpend {
  usage: TokenUsage
  credits: number
}

/** Bounds on a requested hold lifetime: never shorter than the default, never > 1 h. */
const HOLD_TTL_MAX_SECONDS = 3600

export interface CreditGate {
  userId: string
  holdId: string
  granted: number
  /** max_tokens clamped to what the granted hold can pay for (never overspends). */
  cappedMaxTokens: number
  /**
   * Terminal, once-only. Settles the real usage (or, if the stream was cut before any
   * usage object arrived, a conservative floor from `outChars`); releases the hold for
   * a full refund when nothing was spent. Never throws — a settle failure is logged and
   * left for the sweep to reconcile, so it can't crash an already-sent response.
   */
  finish(result: CreditGateFinish): Promise<CreditGateSpend | null>
}

export interface CreditGateFinish {
  usage: TokenUsage
  outChars?: number
  label?: string
  /** Extra detail for the activity row (agent rounds, tool names…). Never prompt text. */
  details?: Record<string, unknown>
  /** The activity status when the call did not complete cleanly. Default 'ok'. */
  status?: 'ok' | 'error' | 'timeout'
}

/** Log the activity row for a finished gate. No-op without `activity`. */
function logGateActivity(
  userId: string,
  opts: Pick<CreditGateOptions, 'activity' | 'model'>,
  result: CreditGateFinish,
  spend: CreditGateSpend
): void {
  const a = opts.activity
  if (!a) return
  logWidgetActivity(
    {
      userId,
      widgetId: a.widgetId,
      lineageId: a.lineageId,
      deploymentId: a.deploymentId,
      invocationId: a.invocationId,
      category: 'ai',
      kind: a.kind,
      status: result.status ?? 'ok',
      model: opts.model,
      tokens: spend.usage,
      credits: spend.credits,
      mode: 'platform',
      summary: result.label,
      details: result.details
    },
    { event: a.event }
  )
}

/**
 * Open a credit gate for a platform-mode request: authenticate, reserve worst-case
 * credits, and compute the capped output budget. Throws 401 (no session), 402
 * (insufficient credits, current balance in `data`) or 503 (ledger unreachable —
 * fail closed). Call `finish()` exactly once on every terminal path (success, error,
 * abort); the gate is idempotent, but if you never reach it the hold lingers until the
 * sweep releases it.
 */
export async function openCreditGate(event: H3Event, opts: CreditGateOptions): Promise<CreditGate> {
  const userId = await requestUserId(event)
  if (!userId) {
    throw createError({ statusCode: 401, statusMessage: 'Sign in to use platform AI' })
  }
  // Metering off-switch for dev / self-hosted single-user deployments where the
  // operator is spending their own key on themselves: NEXOW_CREDIT_GATE=0 skips the
  // reserve/settle lifecycle entirely (full maxTokens, nothing billed). Defaults ON;
  // never set it on a deployment with real users — it disables the one guarantee this
  // module exists for. Auth is still required either way.
  if (!readBoolEnvDefault(event, 'NEXOW_CREDIT_GATE', true)) {
    return ungatedCreditGate(userId, opts)
  }
  return openCreditGateForUser(userId, {
    ...opts,
    strict: opts.strict ?? readBoolEnv(event, 'NEXOW_STRICT_RESERVE')
  })
}

/** The NEXOW_CREDIT_GATE=0 gate: full output budget, no hold, settle is a no-op. */
function ungatedCreditGate(userId: string, opts: CreditGateOptions): CreditGate {
  let finalized = false
  return {
    userId,
    holdId: 'ungated',
    granted: 0,
    cappedMaxTokens: opts.maxTokens,
    async finish(result) {
      if (finalized) return null
      finalized = true
      // Nothing is billed, but the widget's Stats tab still counts the tokens.
      if (!result?.usage || totalTokens(result.usage) === 0) return null
      const spend = { usage: result.usage, credits: 0 }
      logGateActivity(userId, opts, result, spend)
      return spend
    }
  }
}

/**
 * The event-free core of openCreditGate, for contexts that already know the user —
 * the widgets:build sweep re-running a detached job under the job's owner. Same
 * lifecycle contract; throws 402/503 exactly like the request variant.
 */
export async function openCreditGateForUser(userId: string, opts: CreditGateOptions): Promise<CreditGate> {
  // Same off-switch as openCreditGate, read from process.env because this variant has
  // no event (the widgets:build sweep). On Workers the event variant catches it first.
  if (['0', 'false', 'no'].includes((process.env.NEXOW_CREDIT_GATE || '').trim().toLowerCase())) {
    return ungatedCreditGate(userId, opts)
  }
  // The hold is priced at OpenRouter's current rates (hourly refresh, cheap when warm).
  await refreshPlatformRates()
  const rounds = opts.rounds ?? 1
  const strict =
    opts.strict ?? ['1', 'true', 'yes'].includes((process.env.NEXOW_STRICT_RESERVE || '').trim().toLowerCase())
  const reserve = reserveBreakdown({ model: opts.model, maxTokens: opts.maxTokens + (opts.extraOutputTokens ?? 0), inputCap: opts.inputCap, rounds, strict })
  const estimate = reserve.total
  const min = minReserve(opts.model, opts.inputCap)

  const db = serviceRoleClient()
  const idem = crypto.randomUUID()
  const { data, error } = await db.rpc('reserve_credits', {
    p_user_id: userId,
    p_estimate: estimate,
    p_min: min,
    p_idempotency_key: idem,
    p_route: opts.route,
    p_ttl_seconds: Math.min(HOLD_TTL_MAX_SECONDS, Math.max(HOLD_TTL_SECONDS, Math.ceil(opts.ttlSeconds ?? HOLD_TTL_SECONDS)))
  })
  if (error) {
    // Ledger unreachable → fail closed (never spend the key un-metered).
    console.error('[credits] reserve failed', error)
    throw createError({ statusCode: 503, statusMessage: 'Billing temporarily unavailable' })
  }
  const row = Array.isArray(data) ? data[0] : undefined
  const granted = Number(row?.granted ?? 0)
  const holdId = row?.hold_id ?? null
  if (!holdId || granted <= 0) {
    const balance = await currentBalance(db, userId)
    throw createError({
      statusCode: 402,
      statusMessage: 'insufficient_credits',
      data: { error: 'insufficient_credits', balance }
    })
  }

  // Credits set aside for input/cache; the remainder buys output tokens. Taken from the
  // same breakdown the hold was opened for, so the two can never drift — this used to
  // re-derive the input half by hand, and priced every tool-loop round at the full input
  // rate. On a real account that subtrahend (101,115 credits for a 36,769-token Opus
  // turn) exceeded the entire hold reserve_credits had granted (97,419, the user's whole
  // balance), leaving nothing for output: max_tokens clamped to 1, which the routes
  // refuse as a 402 "insufficient credits" against an account with credit to spare, and
  // which the build sweep used to run anyway and persist as a one-token reply.
  const affordable = affordableMaxTokens(opts.model, granted, reserve.input)
  const cappedMaxTokens = Math.max(1, Math.min(opts.maxTokens, affordable))

  // A hold that can't buy a usable turn is refused up front (full refund) — see
  // CreditGateOptions.minOutputTokens for why letting it through produces silence.
  if (opts.minOutputTokens && cappedMaxTokens < opts.minOutputTokens) {
    await db.rpc('release_hold', { p_hold_id: holdId as string })
    const balance = await currentBalance(db, userId)
    throw createError({
      statusCode: 402,
      statusMessage: 'insufficient_credits',
      data: { error: 'insufficient_credits', balance }
    })
  }

  let finalized = false
  async function finish(result: CreditGateFinish): Promise<CreditGateSpend | null> {
    if (finalized) return null
    finalized = true
    let spend: CreditGateSpend | null = null
    try {
      let usage = result.usage
      const outChars = result.outChars ?? 0
      if (totalTokens(usage) === 0 && outChars > 0) {
        // Cut before any usage object arrived — charge a conservative floor (output from
        // streamed chars + a single round of input). Deliberately NOT × rounds: on the
        // multi-round docs loop the stream is almost always cut in the FIRST round (only
        // then is output text streaming), so × rounds would over-bill a barely-started,
        // cancelled generation ~4×. Charge the one round we know was sent; a rare late
        // abort under-bills the operator slightly — the right side to err (never the user).
        usage = {
          inputTokens: opts.inputCap,
          outputTokens: estimateTokens(outChars),
          cacheReadTokens: 0,
          cacheWriteTokens: 0
        }
      }
      if (totalTokens(usage) === 0) {
        await db.rpc('release_hold', { p_hold_id: holdId as string }) // full refund
        return null
      }
      const actual = creditsFor(usage, opts.model)
      const pending = await db.rpc('record_pending', {
        p_hold_id: holdId as string,
        p_actual: actual,
        p_usage: usage as unknown as Json, // camelCase TokenUsage stored verbatim
        p_model: opts.model,
        p_kind: opts.kind,
        p_label: (result.label ?? '').slice(0, 200)
      })
      // Once pending_* landed the charge stands (settle now, or the sweep settles it later).
      // settle_credits charges least(pending, reserved): report the same number. A failed
      // record_pending means the sweep REFUNDS the hold, so nothing is reported as spent.
      if (!pending?.error) spend = { usage, credits: Math.min(actual, granted) }
      await db.rpc('settle_credits', { p_hold_id: holdId as string })
    } catch (err) {
      // The response is already sent; a settle failure here can't be surfaced. If
      // record_pending landed, the hold carries pending_* and the sweep settles it;
      // otherwise the sweep releases it. Either way, log loudly.
      console.error('[credits] settle failed; sweep will reconcile hold', holdId, err)
    }
    if (spend) logGateActivity(userId, opts, result, spend)
    return spend
  }

  return { userId, holdId, granted, cappedMaxTokens, finish }
}

// ---- flat (non-token) charges ---------------------------------------------------------
//
// Phones spend money that is not Anthropic tokens: device minutes and number rent.
// They ride the same ledger so the balance means one thing, but the shape is a
// flat charge — reserve N, record N, settle — with an idempotency key the CALLER
// derives from its own state (the metering cursor, the rent period) so a crash
// between the charge and the caller's row write charges once, not twice.

export interface FlatChargeInput {
  /** What the charge is worth. */
  credits: number
  /** Least acceptable grant; equal to `credits` makes the charge all-or-nothing. */
  min: number
  /** ai_usage_events.kind — must be in the DB check (0170 added 'phone'). */
  kind: string
  model: string
  label: string
  route: string
  /** Replay-safe: the same key reserves the same hold. */
  idempotencyKey: string
  /** Stored verbatim as the usage record (token fields zero, provider detail nested). */
  usage: Json
}

export interface FlatChargeResult {
  /** Credits actually taken (≤ `credits`). */
  charged: number
  granted: number
  /** The account could not pay the full amount. `charged` is what it could. */
  insufficient: boolean
}

/**
 * Charge a flat amount of credits NOW. Throws only when the ledger is unreachable
 * (fail closed, like openCreditGate); an account that cannot pay gets
 * `insufficient: true` and whatever it could pay is taken (nothing, when
 * `min === credits`). Honours NEXOW_CREDIT_GATE=0 like the token gate.
 */
export async function chargeFlatCredits(
  db: SupabaseClient<Database>,
  userId: string,
  input: FlatChargeInput
): Promise<FlatChargeResult> {
  if (input.credits <= 0) return { charged: 0, granted: 0, insufficient: false }
  if (creditGateOff()) return { charged: 0, granted: input.credits, insufficient: false }
  const hold = await reserveFlat(db, userId, input, HOLD_TTL_SECONDS)
  if (!hold) return { charged: 0, granted: 0, insufficient: true }
  await settleFlat(db, hold.holdId, hold.granted, input)
  return { charged: hold.granted, granted: hold.granted, insufficient: hold.granted < input.credits }
}

/** A flat hold whose real price is known only later (a video renders for minutes). */
export interface FlatHold {
  holdId: string
  granted: number
}

/**
 * Reserve `input.credits` (all-or-nothing at `input.min`) for up to `ttlSeconds`, to be
 * settled with settleFlatHold at the real price, or released. null = the account cannot
 * pay. With metering off (NEXOW_CREDIT_GATE=0) the hold is a no-op placeholder.
 */
export async function holdFlatCredits(
  db: SupabaseClient<Database>,
  userId: string,
  input: Omit<FlatChargeInput, 'usage'>,
  ttlSeconds = HOLD_TTL_SECONDS
): Promise<FlatHold | null> {
  if (creditGateOff()) return { holdId: 'ungated', granted: input.credits }
  return reserveFlat(db, userId, input, Math.min(HOLD_TTL_MAX_SECONDS, Math.max(HOLD_TTL_SECONDS, ttlSeconds)))
}

/** Charge `actual` (clamped to the hold) and settle; a zero charge releases it. */
export async function settleFlatHold(
  db: SupabaseClient<Database>,
  hold: FlatHold,
  actual: number,
  input: Pick<FlatChargeInput, 'model' | 'kind' | 'label' | 'usage'>
): Promise<void> {
  if (hold.holdId === 'ungated') return
  if (actual <= 0) {
    await db.rpc('release_hold', { p_hold_id: hold.holdId })
    return
  }
  await settleFlat(db, hold.holdId, Math.min(actual, hold.granted), input)
}

function creditGateOff(): boolean {
  return ['0', 'false', 'no'].includes((process.env.NEXOW_CREDIT_GATE || '').trim().toLowerCase())
}

async function reserveFlat(
  db: SupabaseClient<Database>,
  userId: string,
  input: Pick<FlatChargeInput, 'credits' | 'min' | 'idempotencyKey' | 'route'>,
  ttlSeconds: number
): Promise<FlatHold | null> {
  const { data, error } = await db.rpc('reserve_credits', {
    p_user_id: userId,
    p_estimate: input.credits,
    p_min: Math.max(1, Math.min(input.min, input.credits)),
    p_idempotency_key: input.idempotencyKey,
    p_route: input.route,
    p_ttl_seconds: ttlSeconds
  })
  if (error) {
    console.error('[credits] flat reserve failed', error)
    throw new Error('Billing temporarily unavailable')
  }
  const row = Array.isArray(data) ? data[0] : undefined
  const granted = Number(row?.granted ?? 0)
  const holdId = row?.hold_id ?? null
  return holdId && granted > 0 ? { holdId: holdId as string, granted } : null
}

async function settleFlat(
  db: SupabaseClient<Database>,
  holdId: string,
  actual: number,
  input: Pick<FlatChargeInput, 'model' | 'kind' | 'label' | 'usage'>
): Promise<void> {
  try {
    await db.rpc('record_pending', {
      p_hold_id: holdId,
      p_actual: actual,
      p_usage: input.usage,
      p_model: input.model,
      p_kind: input.kind,
      p_label: input.label.slice(0, 200)
    })
    await db.rpc('settle_credits', { p_hold_id: holdId })
  } catch (err) {
    // A replayed key lands on an already-settled hold; a genuine failure leaves
    // pending_* for the sweep. Neither should fail the caller's step.
    console.error('[credits] flat settle failed; sweep will reconcile hold', holdId, err)
  }
}

/** Give credits back (a purchase that failed after its rent was taken). Idempotent
 *  on `idempotencyKey`. A ledger failure is logged, never thrown: a refund that is
 *  late is better than a step that cannot finish. */
export async function refundFlatCredits(
  db: SupabaseClient<Database>,
  userId: string,
  input: { credits: number; idempotencyKey: string; label: string }
): Promise<void> {
  if (input.credits <= 0) return
  if (['0', 'false', 'no'].includes((process.env.NEXOW_CREDIT_GATE || '').trim().toLowerCase())) return
  const { error } = await db.rpc('grant_credits', {
    p_user_id: userId,
    p_amount: input.credits,
    p_source: 'refund',
    p_priority: 100,
    p_expires_at: null,
    p_idempotency_key: input.idempotencyKey,
    p_meta: { label: input.label.slice(0, 200) }
  })
  if (error) console.error('[credits] refund failed', input.idempotencyKey, error)
}

async function currentBalance(db: SupabaseClient<Database>, userId: string): Promise<number> {
  const { data } = await db.from('credit_accounts').select('balance').eq('user_id', userId).maybeSingle()
  return Number(data?.balance ?? 0)
}
