// Start a Stripe Checkout for a paid plan. Auth-gated: only a signed-in user can buy,
// and the session is tied to them (client_reference_id + subscription metadata) so the
// webhook can grant credits to the right account. Returns { url } for the client to
// redirect to. The actual credit grant happens later, on the invoice.paid webhook.
//
// The caller is the web (session cookie) or the mobile app (Bearer token), resolved
// by requestUserClaims like the other billing routes the app already calls.

import { requestUserClaims } from '../../utils/requestUser'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { getStripe, priceIdFor } from '../../utils/billing/stripe'
import { ensureCustomer } from '../../utils/billing/customer'
import { isPaidPlan, type BillingInterval } from '~/billing/plans'

interface CheckoutBody {
  plan?: string
  interval?: BillingInterval
}

export default defineEventHandler(async (event) => {
  const user = await requestUserClaims(event)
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
  const customer = await ensureCustomer(stripe, db, userId, user.email)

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
