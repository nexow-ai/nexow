// Chrome that stands against the side panels' left border — the toolbar tray on
// the right edge, the bottom dock docked right — is placed from openPanelsWidth
// with `left`/`top`, and used to GLIDE there on a CSS transition of those
// properties. That transition runs on the main thread, and opening a panel keeps the
// main thread busy for the next few hundred ms (the canvas re-lays out, the chrome
// re-measures, a cold panel mounts). So the panel's own slide — a compositor
// transform (see PanelStack) — went smoothly while the tray sat still, then jumped:
// the panel opened first and the toolbar followed it late.
//
// This makes such an element MOVE WITH THE PANEL instead: on a panel open/close its
// new position is applied at once (the left/top transition suppressed for that one
// change), and a `translate` animation — compositor-run, like the panel's slide —
// carries it from where it was, with the panel's duration and easing. It starts on the
// same frame as the slide, so it rides the panel's leading edge in and out.
import type { Ref } from 'vue'
import { onBeforeUnmount, watch } from 'vue'
import { usePanelBehavior } from '~/composables/ui-chrome/usePanelBehavior'
import { useUiZoomFactor } from '~/composables/settings/useUiZoom'

/** The side panels' slide (PanelStack + main.css `nexow-panel-slide-*`). */
export const PANEL_SLIDE_MS = 200

const FOLLOW_ANIMATION_ID = 'nexow-follow-panel-slide'

function reducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * @param el        the positioned element (fixed, placed with left/top)
 * @param canFollow false while the element must not animate (hidden, mid-drag);
 *                  it then moves exactly as before
 */
export function useFollowPanelSlide(
  el: Readonly<Ref<HTMLElement | null>>,
  canFollow: () => boolean = () => true
): void {
  if (!import.meta.client) return
  const { openPanelsWidth, isResizing } = usePanelBehavior()
  // The element sits inside the zoomed root: rects come back in viewport px, a
  // translate is applied in its own (zoomed) px.
  const uiZoom = useUiZoomFactor()

  let from: DOMRect | null = null
  let grew = false
  let unsnap = 0

  function release(node: HTMLElement) {
    // Next frame: the new left/top has been styled with the transition off by then,
    // so turning it back on animates nothing.
    if (unsnap) cancelAnimationFrame(unsnap)
    unsnap = requestAnimationFrame(() => {
      unsnap = 0
      node.style.removeProperty('transition')
    })
  }

  // BEFORE the DOM patch: where it is now (mid-animation included — a toggle during a
  // slide continues from the visible spot), and the transition off for the patch.
  watch(openPanelsWidth, (next, prev) => {
    from = null
    const node = el.value
    // Dragging a panel's edge moves the width every frame: follow the pointer 1:1.
    if (!node || isResizing.value || !canFollow() || reducedMotion() || typeof node.animate !== 'function') return
    from = node.getBoundingClientRect()
    grew = next > prev
    node.style.setProperty('transition', 'none')
  }, { flush: 'pre' })

  // AFTER it: animate from the old spot to the new one.
  watch(openPanelsWidth, () => {
    const node = el.value
    const start = from
    from = null
    if (!node || !start) return
    release(node)
    for (const anim of node.getAnimations()) if (anim.id === FOLLOW_ANIMATION_ID) anim.cancel()
    const end = node.getBoundingClientRect()
    const zoom = uiZoom.value || 1
    const dx = (start.left - end.left) / zoom
    const dy = (start.top - end.top) / zoom
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return
    const anim = node.animate(
      [{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }],
      // The panel's own curve: ease-out sliding in, ease-in sliding out.
      { duration: PANEL_SLIDE_MS, easing: grew ? 'ease-out' : 'ease-in' }
    )
    anim.id = FOLLOW_ANIMATION_ID
  }, { flush: 'post' })

  onBeforeUnmount(() => {
    if (unsnap) cancelAnimationFrame(unsnap)
  })
}
