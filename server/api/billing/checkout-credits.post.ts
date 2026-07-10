// Start a Stripe Checkout for a one-time credit top-up pack. Auth-gated. Unlike the
// subscription checkout this is mode:'payment' (a single charge, no recurring plan),
// priced inline via price_data so no pre-created Stripe Price is needed per pack. The
// credit grant + billing_transactions row happen on the checkout.session.completed
// webhook (mode:'payment' branch), idempotent on the session id.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { getStripe } from '../../utils/billing/stripe'
import { creditPack, packCredits, creditPackProductName } from '~/billing/plans'
import { resolveMarginPct } from '~/billing/pricing'

interface Body {
  packId?: string
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to buy credits' })
  const userId = authUserId(user)

  const body = await readBody<Body>(event)
  const pack = creditPack(body?.packId ?? '')
  if (!pack) throw createError({ statusCode: 400, statusMessage: 'Unknown credit pack' })

  const stripe = getStripe(event)

  // Reuse (or create) the user's Stripe customer, shared with subscription checkout.
  const db = serviceRoleClient()
  const { data: acct } = await db
    .from('credit_accounts')
    .select('stripe_customer_id')
    .eq('user_id', userId)
    .maybeSingle()
  let customer = acct?.stripe_customer_id ?? null
  if (!customer) {
    const created = await stripe.customers.create({
      email: user.email ?? undefined,
      metadata: { user_id: userId }
    })
    customer = created.id
    await db
      .from('credit_accounts')
      .update({ stripe_customer_id: customer, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
  }

  // Derive the credit grant from the fixed price at the deployment's margin, and STAMP it
  // into the session metadata — fulfillment (webhook/fulfill/reconcile) grants exactly this
  // number, so the amount is locked to what the user was quoted even if the margin changes.
  const margin = resolveMarginPct(useRuntimeConfig(event).public.creditMarginPct)
  const credits = packCredits(pack, margin)
  const meta = { user_id: userId, pack_id: pack.id, credits: String(credits) }
  const origin = getRequestURL(event).origin
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer,
    client_reference_id: userId,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: pack.priceCents,
          product_data: { name: creditPackProductName(credits) }
        }
      }
    ],
    // Mirror the metadata onto the PaymentIntent too, so a payment_intent.succeeded
    // consumer (or a manual reconciliation) can also resolve the grant.
    payment_intent_data: { metadata: meta },
    metadata: meta,
    success_url: `${origin}/?billing=credits&pack=${pack.id}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/?billing=cancelled`
  })

  return { url: session.url }
})
