// Repairing an old widget post's missing thumbnail, from the author's own tab.
//
// A widget post with no thumbnail makes every reader's feed boot a live sandbox
// just to fill the tile — the cost that took the Discover mosaic to "Page
// Unresponsive". Captures at publish time fixed new posts; the ones already out
// there can only be repaired where a widget can actually be rendered and
// photographed, which is a browser.
//
// So: when the AUTHOR happens to have their own thumbnail-less post running in
// their feed, we photograph it once and hand the picture to the server. Everyone
// who loads that post afterwards gets the cheap static tile.
//
// Constraints that make this safe and quiet:
//  - only the author's own posts (the server checks ownership from the JWT too —
//    a thumbnail is content under someone's byline, not an open slot);
//  - once per post per session, and never retried after a failure, so a widget
//    that can't be captured doesn't re-cost a capture on every scroll;
//  - fire-and-forget: a failed repair is invisible, because nothing the reader
//    asked for depends on it.
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'

/** Posts this tab has already tried — success or failure, we try once. */
const _attempted = new Set<string>()

export function useThumbnailBackfill(): {
  backfill: (postId: string, widgetId: string) => void
} {
  const supabase = useSupabaseClient()
  const { captureThumbnailFor, removeThumbnail } = useWidgetThumbnails()

  function backfill(postId: string, widgetId: string): void {
    if (!import.meta.client || !postId || _attempted.has(postId)) return
    _attempted.add(postId)
    void (async () => {
      try {
        // Generous settle: a feed tile is small and the widget may still be
        // fetching. A null here just means "not capturable" — no repair, no noise.
        const dataUrl = await captureThumbnailFor(widgetId, { settleMs: 1500, maxWaitMs: 8000 })
        if (!dataUrl) return
        await supabase.rpc('community_backfill_widget_thumbnail', {
          p_post_id: postId,
          p_thumbnail: dataUrl
        })
      } catch {
        // Best effort by design — see the header.
      } finally {
        // The capture is stored under the synthetic preview id purely as a side
        // effect of the pipeline; it isn't a widget the user owns, so don't leave
        // it in their thumbnail store.
        void removeThumbnail(widgetId)
      }
    })()
  }

  return { backfill }
}

/** Test hook. */
export function __resetThumbnailBackfill(): void {
  _attempted.clear()
}
