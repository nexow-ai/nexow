// A global cap on concurrently-running live widget previews.
//
// Feed surfaces (the Discover mosaic, reels, post cards, boards, marketplace
// cards) fall back to a live sandbox when a shared widget carries no thumbnail.
// Every one of those sandboxes is a `sandbox="allow-scripts"` srcdoc iframe, and
// an opaque-origin srcdoc document runs ON THE HOST PAGE'S renderer thread —
// so a mosaic that boots ten of them (games with rAF loops, chart libraries
// importing from CDNs, widgets polling data) saturates the main thread: the
// boot splash can't finish, scrolling janks, and Chrome eventually shows
// "Page Unresponsive". The widgets themselves render blank/white because their
// own boot never gets scheduled either.
//
// The budget keeps the feed honest: at most MAX_LIVE_PREVIEWS sandboxes run at
// once, acquired when a tile scrolls into view and RELEASED when it scrolls
// away (the tile unmounts its runtime), so the slots rotate with the viewport
// instead of accreting. Tiles that can't get a slot show the captured
// thumbnail, or a static placeholder, instead of a stalled white iframe.
//
// Deliberately NOT applied to eager previews (post modals, listing pages):
// there the widget is the reason the surface opened.
import { computed, ref, type ComputedRef } from 'vue'

/** How many live preview sandboxes may run at once, app-wide. */
export const MAX_LIVE_PREVIEWS = 3

const active = ref(0)

export function useLivePreviewBudget(): {
  /** Claim a slot. True when one was free — the caller now owns it. */
  tryAcquire: () => boolean
  /** Hand a claimed slot back. Only call after a successful tryAcquire. */
  release: () => void
  /** Reactive count of running previews — watch it to re-try a failed acquire
   *  when another tile scrolls away and frees its slot. */
  activeCount: ComputedRef<number>
} {
  return {
    tryAcquire: () => {
      if (active.value >= MAX_LIVE_PREVIEWS) return false
      active.value++
      return true
    },
    release: () => {
      active.value = Math.max(0, active.value - 1)
    },
    activeCount: computed(() => active.value)
  }
}

/** Test hook: drop every claimed slot between cases. */
export function __resetLivePreviewBudget(): void {
  active.value = 0
}
