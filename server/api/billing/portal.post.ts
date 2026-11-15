// Open the Stripe Billing Portal so a subscriber can update their card, or cancel /
// change their plan. Auth-gated; requires an existing Stripe customer (created at
// first checkout). Returns { url } to redirect to. Fuller portal configuration is a
// phase-2 concern — this is the minimum needed to let a subscriber self-serve.

import { requestUserClaims } from '../../utils/requestUser'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { getStripe } from '../../utils/billing/stripe'
import { resolveCustomer } from '../../utils/billing/customer'

export default defineEventHandler(async (event) => {
  const user = await requestUserClaims(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to manage billing' })
  const userId = authUserId(user)

  const db = serviceRoleClient()
  const stripe = getStripe(event)

  // Null covers both "never checked out" and "stored customer is stale" — either way
  // there is no portal to open, and the stale pointer has been cleared for next time.
  const customer = await resolveCustomer(stripe, db, userId)
  if (!customer) {
    throw createError({ statusCode: 400, statusMessage: 'No billing account yet' })
  }

  const origin = getRequestURL(event).origin
  const session = await stripe.billingPortal.sessions.create({
    customer,
    return_url: `${origin}/?billing=portal`
  })

  return { url: session.url }
})
