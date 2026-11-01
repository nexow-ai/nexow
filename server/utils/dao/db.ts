// Database helpers shared by the DAO routes and the sync task.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

export type Db = SupabaseClient<Database>
export type DaoMemberRow = Database['public']['Tables']['dao_members']['Row']
export type DaoProposalRow = Database['public']['Tables']['dao_proposals']['Row']
export type DaoVoteRow = Database['public']['Tables']['dao_votes']['Row']
export type DaoBountyRow = Database['public']['Tables']['dao_bounties']['Row']

/** PostgREST reports a table that does not exist as PGRST205 (not 42P01). The DAO
 *  migrations are applied by hand to a database every environment shares, so code
 *  can run before its tables exist — that must read as "DAO not migrated", never as
 *  a 500. */
export function isMissingTable(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return error.code === 'PGRST205' || error.code === '42P01' || /could not find the table/i.test(error.message ?? '')
}

export function daoNotMigrated(): never {
  throw createError({ statusCode: 503, statusMessage: 'dao_not_migrated' })
}

/** Throw a 503 for a missing table, a 500 for anything else. */
export function failOn(error: { code?: string; message?: string } | null | undefined, what: string): void {
  if (!error) return
  if (isMissingTable(error)) daoNotMigrated()
  console.error(`[dao] ${what}`, error)
  throw createError({ statusCode: 500, statusMessage: `Could not ${what}` })
}

export async function activeMember(db: Db, userId: string): Promise<DaoMemberRow | null> {
  const { data, error } = await db
    .from('dao_members')
    .select('*')
    .eq('user_id', userId)
    .is('unlinked_at', null)
    .maybeSingle()
  failOn(error, 'read DAO membership')
  return data ?? null
}
