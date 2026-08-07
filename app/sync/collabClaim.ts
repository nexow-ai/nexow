// Short, expiring exclusivity on a shared screen.
//
// One use today: serialising AI builds per widget. Two collaborators prompting
// the same widget at once both append a version (fine — append-only) but both
// then set `activeVersionId` on the head, which is last-writer-wins on a single
// field. One build's code silently loses the active pointer AFTER both of them
// spent credits. That is a correctness bug, not a politeness one.
//
// ADVISORY AND SHORT-LIVED, deliberately. A client that dies must not wedge a
// widget forever, so the lease expires quickly and the underlying compare-and-set
// remains the actual correctness backstop. `won: false` comes back with the
// current holder, so the UI can say WHO rather than just no.

import type { Database } from '~/types/database.types'

/** Long enough for a real build, short enough that a crashed tab frees the widget
 *  within a couple of minutes. Refreshed by the holder while it runs. */
const CLAIM_TTL_S = 120

export interface CollabClaim {
  won: boolean
  holderId: string | null
}

function buildKey(widgetId: string): string {
  return `build:${widgetId}`
}

export async function claimCollabBuild(sessionId: string, widgetId: string): Promise<CollabClaim> {
  const supabase = useSupabaseClient<Database>()
  const { data, error } = await supabase.rpc('collab_claim', {
    p_session: sessionId,
    p_key: buildKey(widgetId),
    p_ttl_s: CLAIM_TTL_S
  })
  // Fail OPEN on a network blip. Refusing a build because the claim table was
  // briefly unreachable would make a flaky connection look like a broken feature;
  // the failure mode this guards against is rare and recoverable, and blocking
  // everyone whenever it cannot be checked is worse than the race it prevents.
  if (error || !data) return { won: true, holderId: null }
  const row = data as { won?: boolean; holderId?: string | null }
  return { won: row.won !== false, holderId: row.holderId ?? null }
}

export async function releaseCollabBuild(sessionId: string, widgetId: string): Promise<void> {
  const supabase = useSupabaseClient<Database>()
  await supabase.rpc('collab_release', { p_session: sessionId, p_key: buildKey(widgetId) })
}
