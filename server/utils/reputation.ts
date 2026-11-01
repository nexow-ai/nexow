// Server-side reputation: the one place the server recomputes a member's reputation
// from their own data, with the service role.
//
// Two consumers, one computation:
//   * /api/reputation/claim-rewards pays the credits earned badges are worth;
//   * the DAO weight sync (server/utils/dao/members.ts) turns the LEVEL into
//     soulbound on-chain voting power.
// The client computes the same numbers for display, but a client figure is never a
// claim — both consumers call this instead of trusting a request body.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { computeReputation, type ReputationSummary } from '~/utils/reputation'
import { queryReputationStats } from '~/utils/reputationQueries'

type Db = SupabaseClient<Database>

/** The account's creation date, from GoTrue — the same created_at the client reads
 *  off its session. Null when the admin lookup fails: the age badges then read 0
 *  days and simply are not verified this time. */
export async function accountCreatedAt(db: Db, userId: string): Promise<string | null> {
  try {
    const { data, error } = await db.auth.admin.getUserById(userId)
    if (error) return null
    return data.user?.created_at ?? null
  } catch {
    return null
  }
}

/** Built widgets per the replicated library docs (reputation_widgets_built). */
export async function widgetsBuilt(db: Db, userId: string): Promise<number> {
  const { data, error } = await db.rpc('reputation_widgets_built', { p_user_id: userId })
  if (error) return 0
  return Math.max(0, Number(data ?? 0))
}

export interface ServerReputation {
  summary: ReputationSummary
  createdAt: string | null
}

/** Recompute a user's reputation from their data. A stat the server cannot read
 *  floors to 0 — only ever "not verified yet", never an over-count. */
export async function serverReputation(db: Db, userId: string): Promise<ServerReputation> {
  const createdAt = await accountCreatedAt(db, userId)
  const stats = await queryReputationStats(db, userId, createdAt, () => widgetsBuilt(db, userId))
  return { summary: computeReputation(stats), createdAt }
}
