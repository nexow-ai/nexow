// The signed-in user's credit balance + billing state, for the Account panel /
// Usage tab / prompt UI. Read through the caller-scoped client (the "own credit
// account" policy) so a user only ever sees their own row — no service role needed
// for a read.
//
// Cookie OR Bearer: the mobile app shows this balance in its widget builder, and
// against the cookie-only resolver it read 401 forever — a credit count that was
// simply never displayed, and a 402 discovered only after a build had been spent.
//
// available = balance − held is what actually gates a new generation (held covers
// in-flight reservations), so we surface it pre-computed.

import { requestClient, requestUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Not signed in' })

  const client = await requestClient(event)
  const { data, error } = await client
    .from('credit_accounts')
    .select('balance, held, plan_key, subscription_status, current_period_end, cancel_at_period_end')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Failed to read balance' })

  const balance = Number(data?.balance ?? 0)
  const held = Number(data?.held ?? 0)
  return {
    balance,
    held,
    available: Math.max(0, balance - held),
    plan_key: data?.plan_key ?? 'free',
    subscription_status: data?.subscription_status ?? null,
    current_period_end: data?.current_period_end ?? null,
    cancel_at_period_end: data?.cancel_at_period_end ?? false
  }
})
