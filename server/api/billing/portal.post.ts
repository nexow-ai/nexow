// Open the Stripe Billing Portal so a subscriber can update their card, or cancel /
// change their plan. Auth-gated; requires an existing Stripe customer (created at
// first checkout). Returns { url } to redirect to. Fuller portal configuration is a
// phase-2 concern — this is the minimum needed to let a subscriber self-serve.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { getStripe } from '../../utils/billing/stripe'

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to manage billing' })
  const userId = authUserId(user)

  const db = serviceRoleClient()
  const { data: acct } = await db
    .from('credit_accounts')
    .select('stripe_customer_id')
    .eq('user_id', userId)
    .maybeSingle()
  const customer = acct?.stripe_customer_id
  if (!customer) {
    throw createError({ statusCode: 400, statusMessage: 'No billing account yet' })
  }

  const stripe = getStripe(event)
  const origin = getRequestURL(event).origin
  const session = await stripe.billingPortal.sessions.create({
    customer,
    return_url: `${origin}/?billing=portal`
  })

  return { url: session.url }
})
