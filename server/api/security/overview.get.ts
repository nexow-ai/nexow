// Everything Settings → Security needs in one round trip: the stored policy, the
// activity log, the recovery-code bookkeeping and the server's own view of the
// account's tier.
//
// The tier is returned rather than assumed because the client and the server gate
// on different things: the client dims a control it can't afford, the server
// decides whether a guard actually runs. Shipping the server's answer lets the
// panel say "this is dormant because your plan lapsed" instead of showing a
// trusted-country list that silently stopped being enforced.
//
// Reads go through the service role because the recovery-code and policy tables are
// service-role-written; every query is scoped by `userId` from the verified JWT, so
// the filter IS the authorization (the deviceRows.ts rule).

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import {
  readPolicyState,
  readSecurityEvents,
  entitledTo
} from '../../utils/securityRows'
import { RECOVERY_CODE_COUNT, type SecurityOverviewResponse } from '~/utils/security/securityContract'

export default defineEventHandler(async (event): Promise<SecurityOverviewResponse> => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const supabase = serviceRoleClient()
  const { tier, stored } = await readPolicyState(supabase, userId)

  // The log is only read for accounts that can have one — skipping the query for a
  // free account is both cheaper and clearer than returning an empty array that
  // looks like "nothing happened".
  const events = entitledTo(tier, 'alerts') ? await readSecurityEvents(supabase, userId) : []

  const { data: codes } = await supabase
    .from('user_mfa_recovery_codes')
    .select('used_at, created_at, batch_id')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })

  // Only the NEWEST batch counts: generating a new set retires the old one, and a
  // stale batch's rows are deleted, so this is belt-and-braces for a partial write.
  const newestBatch = codes?.[0]?.batch_id ?? null
  const batch = (codes ?? []).filter((c) => c.batch_id === newestBatch)

  return {
    policy: stored,
    events,
    recovery: {
      remaining: batch.filter((c) => !c.used_at).length,
      total: batch.length || RECOVERY_CODE_COUNT,
      createdAt: batch[0]?.created_at ?? null
    },
    tier
  }
})
