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
// Eager previews (listing pages, focused post modals) sit OUTSIDE the numeric
// budget — the widget is the reason that surface opened — but they take a
// DETAIL HOLD so every feed tile drops its sandbox while the detail is up.
// Without that, opening a marketplace listing for a 3D game left the catalogue
// mosaics + the canvas widgets fighting it for the main thread, and the close
// button never got a turn.

import { computed, ref, type ComputedRef } from 'vue'

/** How many live preview sandboxes may run at once, app-wide. */
export const MAX_LIVE_PREVIEWS = 3

const active = ref(0)
/** Eager detail surfaces currently open (AssetPage, focused post stage, …). */
const detailHolders = ref(0)

export function useLivePreviewBudget(): {
  /** Claim a slot. True when one was free — the caller now owns it. */
  tryAcquire: () => boolean
  /** Hand a claimed slot back. Only call after a successful tryAcquire. */
  release: () => void
  /** Reactive count of running previews — watch it to re-try a failed acquire
   *  when another tile scrolls away and frees its slot. */
  activeCount: ComputedRef<number>
  /** An eager detail surface is open — feed tiles must not run live. */
  detailHeld: ComputedRef<boolean>
  /** Eager preview mounts: park every feed sandbox for the duration. */
  holdDetail: () => void
  /** Eager preview unmounts. */
  releaseDetail: () => void
} {
  return {
    tryAcquire: () => {
      if (detailHolders.value > 0) return false
      if (active.value >= MAX_LIVE_PREVIEWS) return false
      active.value++
      return true
    },
    release: () => {
      active.value = Math.max(0, active.value - 1)
    },
    activeCount: computed(() => active.value),
    detailHeld: computed(() => detailHolders.value > 0),
    holdDetail: () => {
      detailHolders.value++
    },
    releaseDetail: () => {
      detailHolders.value = Math.max(0, detailHolders.value - 1)
    }
  }
}

/** Test hook: drop every claimed slot between cases. */
export function __resetLivePreviewBudget(): void {
  active.value = 0
  detailHolders.value = 0
}
