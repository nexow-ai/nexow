// Start a Stripe Checkout for a paid plan. Auth-gated: only a signed-in user can buy,
// and the session is tied to them (client_reference_id + subscription metadata) so the
// webhook can grant credits to the right account. Returns { url } for the client to
// redirect to. The actual credit grant happens later, on the invoice.paid webhook.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { getStripe, priceIdFor } from '../../utils/billing/stripe'
import { isPaidPlan, type BillingInterval } from '~/billing/plans'

interface CheckoutBody {
  plan?: string
  interval?: BillingInterval
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to subscribe' })
  const userId = authUserId(user)

  const body = await readBody<CheckoutBody>(event)
  const plan = body?.plan ?? ''
  const interval: BillingInterval = body?.interval === 'yearly' ? 'yearly' : 'monthly'
  if (!isPaidPlan(plan)) {
    throw createError({ statusCode: 400, statusMessage: 'Not a purchasable plan' })
  }

  const stripe = getStripe(event)
  const price = priceIdFor(event, plan, interval)
  if (!price) {
    throw createError({ statusCode: 503, statusMessage: `Price not configured for ${plan}/${interval}` })
  }

  // Ensure a Stripe customer exists for this user and is stored on their account, so
  // every future webhook can map customer → user without relying on metadata.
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

  const origin = getRequestURL(event).origin
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer,
    line_items: [{ price, quantity: 1 }],
    client_reference_id: userId,
    subscription_data: { metadata: { user_id: userId } },
    allow_promotion_codes: true,
    success_url: `${origin}/?billing=success`,
    cancel_url: `${origin}/?billing=cancelled`
  })

  return { url: session.url }
})
