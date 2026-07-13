// Resolve the user's Stripe customer — tolerating a STALE stored id.
//
// `credit_accounts.stripe_customer_id` is a pointer into ONE Stripe account in ONE mode.
// Point the deploy at a different secret key (test → live, or another account), or wipe
// test data in the dashboard, and every stored id becomes a dangling reference: Stripe
// answers `resource_missing` and checkout / portal / reconcile all 500 until someone
// clears the column by hand. So the pointer is verified before use and self-heals — a
// dangling id is dropped and the user simply gets a fresh customer at their next
// checkout. Their credit balance lives in our ledger, not on the Stripe object, so
// re-minting a customer loses nothing.

import type Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

type Db = SupabaseClient<Database>

/** True when Stripe says the object we referenced doesn't exist in this account/mode. */
export function isMissingResource(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'resource_missing'
}

async function writeCustomerId(db: Db, userId: string, id: string | null): Promise<void> {
  const { error } = await db
    .from('credit_accounts')
    .update({ stripe_customer_id: id, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
  if (error) console.warn('[billing] could not write stripe_customer_id', userId, error.message)
}

/**
 * The user's Stripe customer id, or null when they have none *that this Stripe account
 * still recognizes*. A stored id Stripe has never heard of (or has since deleted) is
 * cleared from the row and reported as "no customer", never thrown.
 */
export async function resolveCustomer(stripe: Stripe, db: Db, userId: string): Promise<string | null> {
  const { data } = await db
    .from('credit_accounts')
    .select('stripe_customer_id')
    .eq('user_id', userId)
    .maybeSingle()
  const stored = data?.stripe_customer_id ?? null
  if (!stored) return null

  try {
    const customer = await stripe.customers.retrieve(stored)
    if (!customer.deleted) return stored
  } catch (err) {
    if (!isMissingResource(err)) throw err
  }

  console.warn('[billing] dropping stale stripe_customer_id', { userId, customer: stored })
  await writeCustomerId(db, userId, null)
  return null
}

/** `resolveCustomer`, minting (and persisting) a customer when there is no live one. */
export async function ensureCustomer(
  stripe: Stripe,
  db: Db,
  userId: string,
  email?: string | null
): Promise<string> {
  const existing = await resolveCustomer(stripe, db, userId)
  if (existing) return existing

  const created = await stripe.customers.create({
    email: email ?? undefined,
    metadata: { user_id: userId }
  })
  await writeCustomerId(db, userId, created.id)
  return created.id
}
