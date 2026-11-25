// "Something that can move a badge just happened" — the signal that lets badges unlock
// while the app is open instead of at the next sign-in.
//
// The reputation snapshot (useReputation) used to run at boot, after incoming
// engagement (a like or a comment ON your work) and when a badge surface opened. The
// user's OWN actions — a post, a comment, a like given, a follow, a board, a publish, a
// report, a friend tag — moved the stats behind half the badges and announced nothing
// until the next session: the collection seemed to fill up only on sign-in.
//
// Rather than threading a call through every composable that writes one of those rows
// (a dozen of them, and the next one would forget), the Supabase client's REST fetch is
// observed in one place (plugins/reputation-activity.client.ts): a successful write to a
// table the reputation stats count fires this signal, and the Dock schedules one
// debounced snapshot for it.

/** The tables utils/reputationQueries.ts counts, written by the user's own actions. */
const REPUTATION_TABLES = new Set([
  'profile_posts',
  'profile_post_comments',
  'profile_post_likes',
  'profile_post_reactions',
  'profile_follows',
  'profile_friends',
  'profile_friend_tags',
  'profile_boards',
  'marketplace_assets',
  'widget_app_deployments',
  'community_reports',
  'widget_build_likes',
  'widget_build_reports',
  'dm_conversations'
])

/** RPCs that create one of those rows server-side. */
const REPUTATION_RPCS = new Set(['publish_marketplace_asset'])

/** Whether a PostgREST request (URL + method) is a write that can move a badge stat. */
export function isReputationWrite(url: string, method: string | undefined): boolean {
  const verb = (method ?? 'GET').toUpperCase()
  if (verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS') return false
  let path: string
  try {
    path = new URL(url).pathname
  } catch {
    return false
  }
  const match = /\/rest\/v1\/(rpc\/)?([a-z0-9_]+)\/?$/.exec(path)
  if (!match) return false
  return match[1] ? REPUTATION_RPCS.has(match[2]!) : REPUTATION_TABLES.has(match[2]!)
}

const listeners = new Set<() => void>()

/** Subscribe; returns the unsubscribe. */
export function onReputationActivity(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitReputationActivity(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // A listener's failure must not break the write that triggered it.
    }
  }
}
