// Verify a completed Stripe Checkout session and grant purchased credits if the
// webhook hasn't landed yet. Called on the post-checkout return so the user sees the
// correct pack amount immediately. Idempotent — safe to poll until status is fulfilled.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { getStripe } from '../../utils/billing/stripe'
import { fulfillCreditPurchase } from '../../utils/billing/purchase'

interface Body {
  sessionId?: string
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to fulfill purchase' })
  const userId = authUserId(user)

  const body = await readBody<Body>(event)
  const sessionId = body?.sessionId?.trim()
  if (!sessionId) throw createError({ statusCode: 400, statusMessage: 'Missing session id' })

  const stripe = getStripe(event)
  const session = await stripe.checkout.sessions.retrieve(sessionId)

  if (session.mode !== 'payment') {
    throw createError({ statusCode: 400, statusMessage: 'Not a credit purchase session' })
  }
  if (session.client_reference_id !== userId) {
    throw createError({ statusCode: 403, statusMessage: 'Session does not belong to this user' })
  }

  const db = serviceRoleClient()
  if (session.payment_status !== 'paid') {
    const { data } = await db.from('credit_accounts').select('balance, held').eq('user_id', userId).maybeSingle()
    const balance = Number(data?.balance ?? 0)
    const held = Number(data?.held ?? 0)
    return {
      status: 'pending' as const,
      granted: 0,
      alreadyFulfilled: false,
      balance,
      available: Math.max(0, balance - held)
    }
  }

  try {
    const result = await fulfillCreditPurchase(db, session)
    const cust = typeof session.customer === 'string' ? session.customer : session.customer?.id
    if (cust) {
      await db
        .from('credit_accounts')
        .update({ stripe_customer_id: cust, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
    }
    return { status: 'fulfilled' as const, ...result }
  } catch (err) {
    console.error('[billing] fulfill-credits failed', sessionId, err)
    throw createError({ statusCode: 500, statusMessage: 'Could not grant purchased credits' })
  }
})
