// Counting who OPENED a post.
//
// The line this draws is the same one the marketplace draws (useAssetSocial): a
// catalogue card scrolling past is not a view, opening the listing is. Here that
// means the permalink, the post modal and the focus panel call this — the feed,
// the Explore mosaic and Reels never do. Scrolling a reel would otherwise mint a
// view per flick and a feed page would fire twenty RPCs.
//
// The server (record_post_view, 0135) is the real dedupe: one row per post per
// viewer, forever. The session set below is only there to stop a pointless round
// trip when the same post is opened, closed and reopened in one sitting.
//
// Marketplace-backed posts never arrive here — opening one hands off to the
// listing page, and record_asset_view records the backing post's view itself.
import { viewerKey } from '~/utils/viewerKey'
import type { Database } from '~/types/database.types'

/** Posts already reported this page-load. Module-level, so it is shared by every
 *  surface that can open a post. */
const recorded = new Set<string>()

/** Test seam: the set outlives a component, so specs must be able to clear it. */
export function __resetRecordedPostViews() {
  recorded.clear()
}

export function useRecordPostView() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  /**
   * Report that `postId` was opened. Safe to call repeatedly and safe to call
   * with a null id (the common shape at a watcher's first tick).
   *
   * Returns the post's new total, or null when nothing was recorded.
   */
  async function recordPostView(postId: string | null | undefined): Promise<number | null> {
    if (!import.meta.client || !postId) return null
    if (recorded.has(postId)) return null
    recorded.add(postId)
    try {
      const { data } = await supabase.rpc('record_post_view', {
        p_post_id: postId,
        p_viewer_key: auth.userId.value ? null : viewerKey() || null
      })
      return typeof data === 'number' ? data : null
    } catch {
      // A view that didn't count is not worth surfacing to the reader. Drop the
      // id so a later open can retry.
      recorded.delete(postId)
      return null
    }
  }

  return { recordPostView }
}
