// The signed-in user's credit balance + billing state, for the Account panel /
// Usage tab / prompt UI. Read through the RLS-scoped client (the "own credit account"
// policy) so a user only ever sees their own row — no service role needed for a read.
//
// available = balance − held is what actually gates a new generation (held covers
// in-flight reservations), so we surface it pre-computed.

import { serverSupabaseUser, serverSupabaseClient } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import type { Database } from '~/types/database.types'

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Not signed in' })
  const userId = authUserId(user)

  const client = await serverSupabaseClient<Database>(event)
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
