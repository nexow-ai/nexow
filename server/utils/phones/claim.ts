// The lease on a phone row: exactly one writer runs its step function at a time.
//
// Three drivers can want the same row in the same second — the phones:tick sweep,
// the owner's browser polling /sync, and the viewer heartbeat — and each step may
// buy a number or start a billed device. Two of them running the same step is the
// widget_build_jobs 0063 incident with a Twilio invoice attached. So every driver
// claims first: an optimistic UPDATE conditioned on the row still being unclaimed.
//
// Same discipline as claimBot (server/utils/botRunner.ts): NO `.or()` on UPDATE
// (PostgREST answers a logic tree on PATCH with 42703 — see
// test/server/tasksBotsTick.test.ts); re-assert the branch the SELECT saw as a
// plain filter.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

export type PhoneRow = Database['public']['Tables']['phones']['Row']
export type PhoneDb = SupabaseClient<Database>

/**
 * How long one claim is good for. A step is one provider call under a 20 s
 * deadline plus a couple of row writes, so a minute is generous — and a lease
 * that is too short re-runs a live step, which is the one thing it must not do.
 */
export const PHONE_LEASE_MS = 60_000

/**
 * The phones tables aren't there yet: the code shipped ahead of migration 0170.
 * PostgREST answers PGRST205 (not in its schema cache); Postgres itself, 42P01.
 */
export function phonesTableMissing(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PGRST205' || error?.code === '42P01'
}

/**
 * Take the lease. Returns the lease timestamp the caller must pass to every write
 * (writes are conditioned on it, so a late holder cannot clobber a new one), or
 * null when another driver got there first.
 */
export async function claimPhone(
  db: PhoneDb,
  row: Pick<PhoneRow, 'id' | 'lease_until' | 'attempts'>,
  opts: { nowIso: string; requireDue?: boolean }
): Promise<string | null> {
  const lease = new Date(Date.now() + PHONE_LEASE_MS).toISOString()
  let query = db.from('phones').update({ lease_until: lease }).eq('id', row.id)
  if (opts.requireDue) query = query.lte('next_run_at', opts.nowIso)
  const { data, error } = await (
    row.lease_until === null ? query.is('lease_until', null) : query.lt('lease_until', opts.nowIso)
  ).select('id')
  if (error || !data?.length) return null
  return lease
}

/** Hand the row back. Only the holder of `lease` may release it. */
export async function releasePhone(db: PhoneDb, id: string, lease: string): Promise<void> {
  await db.from('phones').update({ lease_until: null }).eq('id', id).eq('lease_until', lease)
}
