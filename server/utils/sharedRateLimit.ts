// The rate limiter for budgets that must hold across every instance.
//
// Two limiters live in this codebase and the split is deliberate:
//
//   * `hitRateLimit` (server/utils/rateLimit.ts) — a Map in one process, used by
//     the Nitro guard for the coarse per-IP budget on every guarded POST. It is on
//     the hot path, it is a blunt instrument against floods, and a round trip per
//     request to sharpen it would cost more than it buys.
//
//   * this one — Postgres-backed, used where the budget is the actual security
//     control: guessing at ONE account. A per-process counter multiplies by the
//     number of instances, so "10 attempts an hour" silently becomes "10 per
//     instance per hour" the day the deployment scales out. Nothing breaks, no
//     alarm fires, and the number in the docs is simply no longer true.
//
// Atomicity is Postgres's job (`hit_rate_limit`, migration 0100) — a single
// INSERT ... ON CONFLICT, so two instances racing on the same bucket cannot both
// read the same count and both write limit.
//
// FAILS OPEN, per call, into the in-process limiter. A database blip must not lock
// everyone out of account recovery — that turns an outage into a support incident
// for people who did nothing wrong. Falling back to the per-process budget keeps a
// real (if multiplied) ceiling in place, which is strictly better than none, and
// the fallback store is shared with nothing so it cannot leak the outage forward.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { hitRateLimit, pruneRateLimit, type RateLimitResult, type RateLimitState } from './rateLimit'

/** Namespaces for the shared buckets, so two features can never collide on a key
 *  that happens to be the same uuid. */
export const RATE_BUCKET = {
  /** Spending a two-factor recovery code, per account. */
  mfaRecover: 'mfa-recover',
  /**
   * Writing through a widget API POST endpoint, per caller.
   *
   * Shared rather than in-process because this budget IS the security control:
   * a public POST endpoint is the only way an anonymous stranger can make us
   * store a row, and a per-isolate counter would multiply that allowance by the
   * number of instances the moment the deployment scales out — silently, with
   * the number in the docs simply no longer true.
   */
  widgetApiWrite: 'widget-api-write',
  /**
   * Executing a widget API endpoint that spends the OWNER'S credential, per
   * endpoint. The cache and its refresh lease already bound cacheable reads;
   * this bounds the uncacheable ones (ttl 0, or a per-caller `mine` query) so a
   * stranger cannot turn an author's broker quota into a denial-of-service
   * against that author.
   */
  widgetApiOwnerRead: 'widget-api-owner-read',
  /**
   * Invoking a widget app backend through its public URL. Two subjects share
   * the bucket name: `caller:<id|ip>` bounds what one stranger may make a
   * deployment do (POSTs only — a GET is bounded by the response cache and the
   * per-deployment budget), `deployment:<id>` bounds how much of the deployer's
   * plan a crowd can burn through one app. Shared for the widgetApiWrite reason:
   * these budgets ARE the control, and a per-isolate count multiplies by the
   * number of instances.
   */
  widgetAppCall: 'widget-app-call',
  /**
   * A widget app backend spending the DEPLOYER's connection credential
   * (`ctx.connections.*`), per deployment. A backend runs unattended and can be
   * driven by a public API route, so without a cluster-wide ceiling a stranger
   * hammering that route turns the author's venue quota into a denial-of-service
   * against the author.
   */
  widgetAppConnection: 'widget-app-connection',
  /**
   * A widget app backend spending the DEPLOYER's own AI provider key
   * (`ctx.ai.chat({ provider })`), per deployment. These calls skip the credit
   * gate — the bill is the deployer's — so this ceiling is what stops a public
   * route turning their OpenAI/Gemini/… account into a stranger's free model.
   */
  widgetAppAiProvider: 'widget-app-ai-provider',
  /**
   * MCP requests from a connected app (Claude), per user and app. Shared because
   * every connected app reaches us from its vendor's egress range — a per-IP or
   * per-isolate count would either lump all users together or multiply by the
   * number of instances.
   */
  mcpCall: 'mcp-call'
} as const

export type RateBucket = (typeof RATE_BUCKET)[keyof typeof RATE_BUCKET]

export function rateBucketKey(bucket: RateBucket, subject: string): string {
  return `${bucket}:${subject}`
}

/** The RPC's row shape. Declared here rather than reached for through the generated
 *  Database types because a freshly-applied migration is in the database before it
 *  is in database.types.ts, and a limiter that stops compiling between those two
 *  moments would be a reason to skip it. */
interface HitRateLimitRow {
  allowed: boolean
  remaining: number
  reset_at: string
}

/**
 * Count one attempt against a cluster-wide bucket.
 *
 * `fallback` is the caller's own in-process Map, used only when the shared store
 * cannot be reached. Callers keep owning it so the fallback budget is scoped the
 * same way the shared one is.
 */
export async function hitSharedRateLimit(
  supabase: SupabaseClient<Database>,
  bucket: RateBucket,
  subject: string,
  limit: number,
  windowMs: number,
  fallback: Map<string, RateLimitState>,
  now: number = Date.now()
): Promise<RateLimitResult> {
  const key = rateBucketKey(bucket, subject)

  try {
    // The generated types don't know this function until they're regenerated; the
    // shape is pinned by HitRateLimitRow and by test/server/sharedRateLimit.test.ts.
    const rpc = supabase.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>
    ) => PromiseLike<{ data: HitRateLimitRow[] | null; error: { message: string } | null }>

    const { data, error } = await rpc('hit_rate_limit', {
      p_bucket: key,
      p_limit: limit,
      p_window_ms: windowMs
    })
    const row = data?.[0]
    if (error || !row) throw new Error(error?.message ?? 'rate limiter returned nothing')

    const resetAt = Date.parse(row.reset_at)
    // An unparseable timestamp would make retryAfter nonsense; treat it as the
    // whole window rather than reporting NaN seconds to a caller.
    const resolvedReset = Number.isFinite(resetAt) ? resetAt : now + windowMs

    // Sweep on the first hit of a fresh window — the only moment a row can have
    // been *added*, and therefore the only moment the table can have grown. Cheap,
    // deterministic, and it cannot become a cron job nobody deploys.
    if (row.remaining === limit - 1) {
      void (supabase.rpc as unknown as (fn: string) => PromiseLike<unknown>)('prune_rate_limits')
    }

    return {
      allowed: row.allowed,
      remaining: Math.max(0, row.remaining),
      resetAt: resolvedReset,
      retryAfter: row.allowed ? 0 : Math.max(1, Math.ceil((resolvedReset - now) / 1000))
    }
  }
  catch (err) {
    console.warn('[rate-limit] shared store unavailable, falling back in-process:', (err as Error)?.message)
    if (fallback.size > 500) pruneRateLimit(fallback, now)
    return hitRateLimit(fallback, key, limit, windowMs, now)
  }
}
