// DashboardCanvas: which free widget boxes are mounted yet. The canvas renders
// `renderedFreeWidgets`, a growing prefix of its visible free widgets.
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { whenIdle } from '~/utils/idle'
import type { Widget } from '~/composables/widgets/useDashboards'

// BOXES IN BATCHES. A box is a header, a menu, a body and a hundred-odd nodes of chrome,
// and a screen that mounts for the first time (a cold screen switch, a boot) built every
// one of them in the same task — measured, 24 boxes were one 800ms freeze landing on
// the frame the slide started on. The first batch mounts at once; each idle slice adds
// the next, so the whole screen is up within a few frames with the browser free in
// between. A widget added into a slot the window already covers shows at once; the
// one that would extend the window waits for the next idle slice, same as the tail
// of a cold mount. The mount queue keeps ordering the runtimes themselves.
const BOX_BATCH = 8

/** `active` = the canvas's `active` prop (this screen is the one on display). */
export function useCanvasBoxReveal(active: () => boolean, visibleFreeWidgets: Ref<Widget[]>) {
  // Only the screen on display opens with a batch in its first render. A live screen
  // that is NOT on display (a neighbour kept warm by the budget, the other workspace's
  // active screen) starts with no boxes and takes them one batch per idle slice —
  // measured, every live canvas opening with eight boxes put ~30 boxes into the boot's
  // first task (one 1.4s task, most of a cold boot's blocking time) for screens nobody
  // was looking at. Becoming active promotes the opening batch at once.
  const revealedBoxes = ref(!import.meta.client ? Number.POSITIVE_INFINITY : active() ? BOX_BATCH : 0)
  watch(active, (on) => {
    if (on && revealedBoxes.value < BOX_BATCH) {
      revealedBoxes.value = BOX_BATCH
      revealBoxes()
    }
  })
  const renderedFreeWidgets = computed(() =>
    revealedBoxes.value >= visibleFreeWidgets.value.length
      ? visibleFreeWidgets.value
      : visibleFreeWidgets.value.slice(0, revealedBoxes.value)
  )
  let stopReveal: (() => void) | null = null
  function revealBoxes() {
    stopReveal?.()
    stopReveal = null
    if (revealedBoxes.value >= visibleFreeWidgets.value.length) return
    stopReveal = whenIdle(() => {
      stopReveal = null
      revealedBoxes.value = Math.min(visibleFreeWidgets.value.length, revealedBoxes.value + BOX_BATCH)
      revealBoxes()
    }, 80)
  }
  watch(() => visibleFreeWidgets.value.length, (n, prev) => {
    // A single widget added inside the already-open window shows at once. The
    // immediate run has no previous length — that is the opening batch, which
    // starts at BOX_BATCH and must not grow until an idle slice.
    // `revealed >= prev` is one past that window: with 8 shown, prev is 8 too, so
    // the 9th box mounted in this same task, ahead of the idle callback the
    // batching exists to wait for. Strictly greater means the new index is
    // already inside the slice, so the bump does not extend the window.
    if (prev !== undefined && n === prev + 1 && revealedBoxes.value > prev) {
      revealedBoxes.value = Math.max(revealedBoxes.value, n)
    }
    revealBoxes()
  }, { immediate: true })
  onBeforeUnmount(() => { stopReveal?.(); stopReveal = null })

  return { renderedFreeWidgets }
}
