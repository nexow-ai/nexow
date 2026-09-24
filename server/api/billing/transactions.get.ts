// The signed-in user's billing history (subscription invoices + one-time credit
// purchases), for the Account → Plans → Billing tab. Read through the RLS-scoped client
// so a user only ever sees their own rows. Newest first, bounded.

import { serverSupabaseUser, serverSupabaseClient } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import type { Database } from '~/types/database.types'

const LIMIT = 50

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Not signed in' })
  const userId = authUserId(user)

  const client = await serverSupabaseClient<Database>(event)
  const { data, error } = await client
    .from('billing_transactions')
    .select('id, kind, status, amount_cents, currency, credits, description, plan_key, invoice_url, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(LIMIT)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Failed to read billing history' })

  return { transactions: data ?? [] }
})
