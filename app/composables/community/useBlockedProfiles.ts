// The viewer's own block list as a set of profile ids, for the places that show
// OTHER people's activity without a query of their own: the `community:live`
// broadcast goes to every viewer of a public post, so it can't leave the viewer's
// blocks out the way the feed RPC does. With this set the live layer still applies
// a blocked person's counts (they are part of the real totals) but never floats
// their emoji, narrates them in the live strip, shows their face in "active now" or
// lists their new post behind the pill.
//
// Only blocks the viewer MADE are visible (RLS on profile_blocks), so someone who
// blocked the viewer is not filtered here — the server already hides their posts.
//
// Module-level so every surface shares one set; loaded once per account and kept in
// step by the block / unblock actions and the Friends tab's own list.

import { shallowRef } from 'vue'
import type { Database } from '~/types/database.types'

const blockedIds = shallowRef<ReadonlySet<string>>(new Set())
/** Which viewer `blockedIds` describes. */
let loadedFor: string | null = null
let inflight: Promise<void> | null = null

/** Whether the viewer blocked this profile (false until the list has loaded). */
export function isBlockedProfile(id: string | null | undefined): boolean {
  return !!id && blockedIds.value.has(id)
}

/** Record a block / unblock the viewer just made. */
export function markProfileBlocked(id: string, blocked: boolean): void {
  if (blockedIds.value.has(id) === blocked) return
  const next = new Set(blockedIds.value)
  if (blocked) next.add(id)
  else next.delete(id)
  blockedIds.value = next
}

/** Replace the set with an authoritative list (the Friends tab loads one). */
export function setBlockedProfiles(viewerId: string | null, ids: readonly string[]): void {
  loadedFor = viewerId
  blockedIds.value = new Set(ids)
}

export function useBlockedProfiles() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  /** Load the viewer's blocks once per account. Never throws. */
  function ensureLoaded(): Promise<void> {
    const uid = auth.userId.value ?? null
    if (uid === loadedFor) return inflight ?? Promise.resolve()
    // Another account's blocks must not linger while this one loads.
    blockedIds.value = new Set()
    loadedFor = uid
    if (!uid) return Promise.resolve()
    const run = load(uid).finally(() => {
      if (inflight === run) inflight = null
    })
    inflight = run
    return run
  }

  async function load(uid: string): Promise<void> {
    try {
      const { data, error } = await supabase
        .from('profile_blocks')
        .select('blocked_id')
        .eq('blocker_id', uid)
        .limit(5000)
      if (error || loadedFor !== uid) return
      blockedIds.value = new Set((data ?? []).map((row) => row.blocked_id))
    } catch {
      // Unfiltered live activity is the fallback, not a broken panel.
    }
  }

  return { blockedIds, ensureLoaded, isBlocked: isBlockedProfile }
}

/** Test seam. */
export function __resetBlockedProfilesForTests(): void {
  blockedIds.value = new Set()
  loadedFor = null
  inflight = null
}
