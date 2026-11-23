// Giving a widget card that has no picture one, from the first live render.
//
// A widget post with no thumbnail makes every reader's feed boot a live sandbox
// just to fill the tile — the cost that took the Discover mosaic to "Page
// Unresponsive". Captures at publish time fixed new posts; the ones already out
// there can only be repaired where a widget can actually be rendered and
// photographed, which is a browser.
//
// So the first time a card without a picture has rendered live on this device, we
// photograph it once, and:
//  - keep the picture on THIS device (widgetPictures' cache), so the next time the
//    card shows, its picture is on screen at once instead of a booting sandbox;
//  - when the post is the VIEWER'S OWN, also hand the picture to the server, so
//    every reader gets the cheap static tile from then on.
//
// Constraints that make this safe and quiet:
//  - only the author's own posts reach the server (the server checks ownership
//    from the JWT too — a thumbnail is content under someone's byline, not an open
//    slot); a reader's capture never leaves their browser;
//  - once per post per session, and never retried after a failure, so a widget
//    that can't be captured doesn't re-cost a capture on every scroll;
//  - fire-and-forget: a failed capture is invisible, because nothing the reader
//    asked for depends on it.
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { storeCachedWidgetPicture } from '~/composables/community/widgetPictures'

/** Posts this tab has already tried — success or failure, we try once. */
const _attempted = new Set<string>()

export interface PictureCaptureRequest {
  postId: string
  /** The sandbox to photograph (the preview's synthetic widget id). */
  widgetId: string
  /** Where this device keeps the picture (widgetPictureKey), or null for none. */
  cacheKey: string | null
  /** The viewer is the author and the post has no thumbnail: repair it server-side. */
  backfill: boolean
}

export function useThumbnailBackfill(): {
  capture: (request: PictureCaptureRequest) => void
  /** The author-only repair, kept for callers that only ever wanted that. */
  backfill: (postId: string, widgetId: string) => void
} {
  const supabase = useSupabaseClient()
  const { captureThumbnailFor, removeThumbnail } = useWidgetThumbnails()

  function capture({ postId, widgetId, cacheKey, backfill }: PictureCaptureRequest): void {
    if (!import.meta.client || !postId || _attempted.has(postId)) return
    if (!cacheKey && !backfill) return
    _attempted.add(postId)
    void (async () => {
      try {
        // Generous settle: a feed tile is small and the widget may still be
        // fetching. A null here just means "not capturable" — no picture, no noise.
        const dataUrl = await captureThumbnailFor(widgetId, { settleMs: 1500, maxWaitMs: 8000 })
        if (!dataUrl) return
        if (cacheKey) await storeCachedWidgetPicture(cacheKey, dataUrl)
        if (backfill) {
          await supabase.rpc('community_backfill_widget_thumbnail', {
            p_post_id: postId,
            p_thumbnail: dataUrl
          })
        }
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

  return {
    capture,
    backfill: (postId, widgetId) => capture({ postId, widgetId, cacheKey: null, backfill: true })
  }
}

/** Test hook. */
export function __resetThumbnailBackfill(): void {
  _attempted.clear()
}
