// Shared one-time credit purchase fulfillment — used by the Stripe webhook and the
// post-checkout fulfill route so a paid pack always grants the catalog amount, even
// when the webhook is delayed or the client returns before it runs. Idempotent on the
// Checkout session id (same key as grant_credits).

import type Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { creditPack, PURCHASE_CREDIT_TTL_DAYS, resolvePurchaseCredits } from '~/billing/plans'

type Db = SupabaseClient<Database>
type TxInsert = Database['public']['Tables']['billing_transactions']['Insert']

export { parseCreditAmount, resolvePurchaseCredits } from '~/billing/plans'

export interface PurchaseFulfillment {
  granted: number
  alreadyFulfilled: boolean
  balance: number
  available: number
}

async function readBalance(db: Db, userId: string): Promise<{ balance: number; available: number }> {
  const { data } = await db.from('credit_accounts').select('balance, held').eq('user_id', userId).maybeSingle()
  const balance = Number(data?.balance ?? 0)
  const held = Number(data?.held ?? 0)
  return { balance, available: Math.max(0, balance - held) }
}

async function recordPurchaseTransaction(
  db: Db,
  session: Stripe.Checkout.Session,
  userId: string,
  packId: string,
  credits: number
): Promise<void> {
  const pack = creditPack(packId)
  const row: Omit<TxInsert, 'status' | 'created_at'> = {
    id: session.id,
    user_id: userId,
    kind: 'purchase',
    amount_cents: session.amount_total ?? pack?.priceCents ?? 0,
    currency: session.currency ?? 'usd',
    credits,
    description: `${credits.toLocaleString('en-US')} credits`
  }
  const { error } = await db
    .from('billing_transactions')
    .upsert({ ...row, status: 'paid' }, { onConflict: 'id', ignoreDuplicates: true })
  if (error) console.warn('[billing] billing_transactions insert failed', session.id, error.message)
}

/** Grant credits for a paid Checkout session (mode:'payment'). No-op when already
 *  fulfilled. Throws when the session is missing user/credits or grant_credits fails. */
export async function fulfillCreditPurchase(
  db: Db,
  session: Stripe.Checkout.Session
): Promise<PurchaseFulfillment> {
  const userId = session.client_reference_id
  if (!userId) throw new Error('missing client_reference_id')

  const packId = session.metadata?.pack_id ?? ''
  const credits = resolvePurchaseCredits(packId, session.metadata?.credits)
  if (!credits) throw new Error('unknown purchase credits')

  const idemKey = `purchase:${session.id}`
  const { data: existing } = await db
    .from('credit_lots')
    .select('amount')
    .eq('idempotency_key', idemKey)
    .maybeSingle()
  const alreadyFulfilled = !!existing

  const expiresAt = new Date(Date.now() + PURCHASE_CREDIT_TTL_DAYS * 86_400_000).toISOString()
  const { error } = await db.rpc('grant_credits', {
    p_user_id: userId,
    p_amount: credits,
    p_source: 'purchase',
    p_priority: 100,
    p_expires_at: expiresAt,
    p_idempotency_key: idemKey,
    p_stripe_ref: session.id,
    p_meta: { pack_id: packId }
  })
  if (error) throw new Error(`grant_credits: ${error.message}`)

  await recordPurchaseTransaction(db, session, userId, packId, credits)

  const { balance, available } = await readBalance(db, userId)
  return {
    granted: Number(existing?.amount ?? credits),
    alreadyFulfilled,
    balance,
    available
  }
}
