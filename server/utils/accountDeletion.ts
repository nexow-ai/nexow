// The pieces of POST /api/account/delete that are worth reading on their own:
// who may delete (the re-verification rule), what "confirmed" means, and the two
// outside systems the account lives in besides Postgres — Stripe and Storage.
//
// Every step here is IDEMPOTENT, because the route is retried: a network drop
// after Stripe answered, a Storage hiccup halfway through a page. Running it
// twice must do the work once and then report the same success.

import type { H3Event } from 'h3'
import type Stripe from 'stripe'
import type { JwtPayload, SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { getStripe } from './billing/stripe'
import { isMissingResource } from './billing/customer'
import { sessionAal } from './sessionAal'

type Db = SupabaseClient<Database>

// ───────────────────────────── re-verification ──────────────────────────────

/**
 * How recently the person must have proven who they are.
 *
 * A signed-in browser left open is not the same as the person deciding to erase
 * their account; ten minutes is long enough to read the dialog and short enough
 * that a borrowed laptop or a stolen refresh token cannot do it.
 */
export const ACCOUNT_REAUTH_WINDOW_SECONDS = 10 * 60

/**
 * When this session last proved identity, in unix seconds.
 *
 * GoTrue stamps `amr` (authentication methods reference) into every access
 * token: one entry per method the session cleared — password, oauth, otp,
 * totp — each with the moment it happened. The claim is signed and SURVIVES a
 * token refresh with its original timestamps, which is exactly the point: `iat`
 * moves every hour on its own, `amr` only moves when the person does something.
 * A totp step-up adds a fresh `totp` entry, so an MFA challenge counts as a
 * re-verification too.
 */
export function freshestAuthenticationAt(claims: JwtPayload | null | undefined): number | null {
  const amr = (claims as { amr?: unknown } | null | undefined)?.amr
  if (!Array.isArray(amr)) return null
  let latest: number | null = null
  for (const entry of amr) {
    const at = (entry as { timestamp?: unknown } | null)?.timestamp
    if (typeof at === 'number' && Number.isFinite(at) && (latest === null || at > latest)) latest = at
  }
  return latest
}

/** What the caller must do before the account can go, or null when nothing. */
export type ReauthDemand = { stepUp: 'mfa' } | { reauth: true }

/**
 * The rule.
 *
 *   * An account with a verified second factor: the session must be aal2 AND
 *     have cleared a factor within the window. The authenticator is the proof;
 *     a code entered now satisfies both at once.
 *   * Any other account: the session must have signed in within the window
 *     (password or OAuth, read from `amr`). Only when the token carries no `amr`
 *     at all — a custom access-token hook, an older token — does the account's
 *     `last_sign_in_at` stand in for it.
 *
 * Unknown is "no": a token we cannot date is asked to sign in again.
 */
export function accountReauthDemand(
  claims: JwtPayload | null | undefined,
  opts: { hasVerifiedFactor: boolean; lastSignInAt?: string | null; nowSeconds?: number }
): ReauthDemand | null {
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000)
  let proven = freshestAuthenticationAt(claims)
  if (proven === null && opts.lastSignInAt) {
    const parsed = Date.parse(opts.lastSignInAt)
    if (Number.isFinite(parsed)) proven = Math.floor(parsed / 1000)
  }
  const recent = proven !== null && now - proven <= ACCOUNT_REAUTH_WINDOW_SECONDS

  if (opts.hasVerifiedFactor) {
    return sessionAal(claims) === 'aal2' && recent ? null : { stepUp: 'mfa' }
  }
  return recent ? null : { reauth: true }
}

// ─────────────────────────────── confirmation ───────────────────────────────

/** The word typed to confirm, same on web and mobile. `@username` works too. */
export const ACCOUNT_DELETION_WORD = 'DELETE'

/** True when [typed] is `DELETE` or the account's own `@username`. */
export function accountDeletionConfirmed(typed: unknown, username: string | null | undefined): boolean {
  if (typeof typed !== 'string') return false
  const value = typed.trim()
  if (value === ACCOUNT_DELETION_WORD) return true
  const handle = username?.trim().toLowerCase()
  return !!handle && value.toLowerCase() === `@${handle}`
}

// ───────────────────────────────── Stripe ───────────────────────────────────

export interface BillingTeardown {
  subscriptionsCancelled: number
  customerRemoved: boolean
}

/** Statuses that still bill, or could. `canceled` and `incomplete_expired` are final. */
const LIVE_SUBSCRIPTION = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused'])

/**
 * Stop billing the account and delete its Stripe customer.
 *
 * Subscriptions are cancelled NOW, without a proration invoice — the person is
 * leaving, not downgrading, and nothing they could still use is left to bill
 * for. Deleting the customer would cancel them too; doing it explicitly first
 * means a failure is reported against the subscription that is still charging,
 * not discovered later on a statement.
 *
 * Invoices and charges stay in Stripe (it keeps them after a customer is
 * deleted), which is the financial record the law asks for. The stored id is
 * cleared once Stripe has confirmed, so a retry does not try again.
 *
 * Throws on any Stripe error other than "already gone" — the caller must stop
 * before erasing anything else, or it would erase an account it is still
 * charging.
 */
export async function cancelAccountBilling(event: H3Event, db: Db, userId: string): Promise<BillingTeardown> {
  const { data, error } = await db
    .from('credit_accounts')
    .select('stripe_customer_id')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(`credit account read: ${error.message}`)
  const customer = data?.stripe_customer_id ?? null
  // Never paid through Stripe: nothing to stop, and no reason to need Stripe
  // configured at all.
  if (!customer) return { subscriptionsCancelled: 0, customerRemoved: false }

  const stripe: Stripe = getStripe(event)
  let subscriptionsCancelled = 0
  let customerRemoved = false
  try {
    const subs = await stripe.subscriptions.list({ customer, status: 'all', limit: 100 })
    for (const sub of subs.data) {
      if (!LIVE_SUBSCRIPTION.has(sub.status)) continue
      try {
        await stripe.subscriptions.cancel(sub.id, { invoice_now: false, prorate: false })
        subscriptionsCancelled++
      } catch (err) {
        if (!isMissingResource(err)) throw err
      }
    }
    await stripe.customers.del(customer)
    customerRemoved = true
  } catch (err) {
    // The customer was already deleted (a retry, or someone in the dashboard):
    // the goal state holds.
    if (!isMissingResource(err)) throw err
  }

  const { error: clearError } = await db
    .from('credit_accounts')
    .update({ stripe_customer_id: null, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
  if (clearError) console.warn('[account] could not clear stripe_customer_id', clearError.message)

  return { subscriptionsCancelled, customerRemoved }
}

// ──────────────────────────────── Storage ───────────────────────────────────

/** Objects asked for per round (the SQL function caps it at 1000). */
const STORAGE_PAGE = 500
/** A safety stop: 50 × 500 objects is far past any real account. */
const STORAGE_MAX_ROUNDS = 50

/**
 * Remove every Storage object the account leaves behind.
 *
 * `account_storage_objects` (0157) knows every bucket's path convention, so
 * this side only removes what it is told, page by page, through the Storage
 * API — the only path that deletes the file and not just its row. Because a
 * removed object drops out of the next answer, "ask until empty" is both the
 * pagination and the idempotency.
 */
export async function purgeAccountStorage(db: Db, userId: string): Promise<number> {
  let removed = 0
  let previousFirst: string | null = null
  for (let round = 0; round < STORAGE_MAX_ROUNDS; round++) {
    const { data, error } = await db.rpc('account_storage_objects', { p_user: userId, p_limit: STORAGE_PAGE })
    if (error) throw new Error(`storage listing: ${error.message}`)
    const rows = (data ?? []) as { bucket_id: string; name: string }[]
    if (!rows.length) return removed

    // The same first object twice means the last removal did not take: stop
    // rather than spin.
    const first = `${rows[0]!.bucket_id}/${rows[0]!.name}`
    if (first === previousFirst) throw new Error('storage removal made no progress')
    previousFirst = first

    const byBucket = new Map<string, string[]>()
    for (const row of rows) {
      const list = byBucket.get(row.bucket_id) ?? []
      list.push(row.name)
      byBucket.set(row.bucket_id, list)
    }
    for (const [bucket, paths] of byBucket) {
      const { error: removeError } = await db.storage.from(bucket).remove(paths)
      if (removeError) throw new Error(`storage removal in ${bucket}: ${removeError.message}`)
    }
    removed += rows.length
  }
  throw new Error('storage removal did not finish')
}

// ──────────────────────────────── auth user ─────────────────────────────────

/** GoTrue's "no such user" — the idempotent end state of a deletion. */
export function isAuthUserMissing(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { status?: unknown; code?: unknown }
  return e.status === 404 || e.code === 'user_not_found'
}
