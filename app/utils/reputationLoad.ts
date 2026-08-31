// Owner-scoped reputation snapshot loader shared by useReputation and the
// account-switcher card stats. The queries themselves live in
// reputationQueries.ts (DOM-free, shared with the server-side reward check);
// this is the client wrapper: it supplies the local library count and
// collapses a boot-time stampede into one burst.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { ReputationStats } from '~/utils/reputation'
import { queryReputationStats } from '~/utils/reputationQueries'
import { getLibrary, isDraftEntry } from '~/widgets/db'

/** Snapshots in flight, keyed by what they measure. `createdAt` is in the key
 *  because it feeds accountAgeDays — two callers asking about the same user with
 *  a different creation date are asking two different questions. */
const inFlight = new Map<string, Promise<ReputationStats>>()

/** Widgets with at least one built version — a chat-only draft is resumable, not built. */
async function countBuiltWidgets(): Promise<number> {
  const library = await getLibrary()
  return library.filter((entry) => !isDraftEntry(entry)).length
}

/**
 * The owner's reputation snapshot.
 *
 * Concurrent callers asking the same question share one burst: useReputation and
 * the account-switcher card both want it the moment the app opens, and firing the
 * dozen counts twice is what pushed the pool over. The entry is dropped as soon
 * as it settles — this collapses a stampede, it does not cache a stale snapshot.
 */
export function loadReputationStats(
  client: SupabaseClient,
  userId: string,
  createdAt?: string | null
): Promise<ReputationStats> {
  const key = `${userId}:${createdAt ?? ''}`
  const running = inFlight.get(key)
  if (running) return running

  const snapshot = queryReputationStats(client, userId, createdAt, countBuiltWidgets)
    .finally(() => inFlight.delete(key))
  inFlight.set(key, snapshot)
  return snapshot
}
