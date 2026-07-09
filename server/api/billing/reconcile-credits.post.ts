// Reconcile missed credit-pack grants — scans recent paid Checkout sessions for the
// user's Stripe customer and fulfills any that have no matching credit_lots row. Fixes
// purchases where the webhook was delayed, misconfigured, or the client returned first.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { getStripe } from '../../utils/billing/stripe'
import { fulfillCreditPurchase, resolvePurchaseCredits } from '../../utils/billing/purchase'

const SESSION_LIMIT = 12

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to reconcile purchases' })
  const userId = authUserId(user)

  const db = serviceRoleClient()
  const { data: acct } = await db
    .from('credit_accounts')
    .select('stripe_customer_id')
    .eq('user_id', userId)
    .maybeSingle()

  const customerId = acct?.stripe_customer_id
  if (!customerId) {
    const { balance, available } = await readBalance(db, userId)
    return { fulfilled: [] as { sessionId: string; granted: number }[], balance, available }
  }

  const stripe = getStripe(event)
  const sessions = await stripe.checkout.sessions.list({ customer: customerId, limit: SESSION_LIMIT })

  const fulfilled: { sessionId: string; granted: number }[] = []
  for (const summary of sessions.data) {
    if (summary.mode !== 'payment' || summary.payment_status !== 'paid') continue
    const packId = summary.metadata?.pack_id ?? ''
    if (!resolvePurchaseCredits(packId, summary.metadata?.credits)) continue

    const idemKey = `purchase:${summary.id}`
    const { data: lot } = await db
      .from('credit_lots')
      .select('id')
      .eq('idempotency_key', idemKey)
      .maybeSingle()
    if (lot) continue

    const session = await stripe.checkout.sessions.retrieve(summary.id)
    if (session.client_reference_id !== userId) continue

    try {
      const result = await fulfillCreditPurchase(db, session)
      if (result.granted > 0) {
        fulfilled.push({ sessionId: session.id, granted: result.granted })
      }
    } catch (err) {
      console.error('[billing] reconcile grant failed', summary.id, err)
    }
  }

  const { balance, available } = await readBalance(db, userId)
  return { fulfilled, balance, available }
})

async function readBalance(
  db: ReturnType<typeof serviceRoleClient>,
  userId: string
): Promise<{ balance: number; available: number }> {
  const { data } = await db.from('credit_accounts').select('balance, held').eq('user_id', userId).maybeSingle()
  const balance = Number(data?.balance ?? 0)
  const held = Number(data?.held ?? 0)
  return { balance, available: Math.max(0, balance - held) }
}
