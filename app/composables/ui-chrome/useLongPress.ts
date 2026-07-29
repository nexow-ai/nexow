// Touch's stand-in for right-click.
//
// Almost everything a canvas box can do beyond its header buttons — lock, link,
// group, join, move to another screen, hide, zoom, reset a phone height — lives
// behind `@contextmenu`, and so does the entire canvas menu (add widget, lock the
// screen, allow scrolling, clear it). A mouse fires that event on right-click. A
// finger does not: Android Chrome synthesises one after a long press, iOS Safari
// never does — it shows its own selection callout instead. On an iPhone those
// menus were therefore unreachable, which is most of the app's editing surface.
//
// This turns a stationary press into the same menu, at the same coordinates, so
// there is one menu implementation rather than a phone fork. Deliberately
// coarse-pointer only: where right-click already exists, claiming long presses
// would only fight text selection and drag-hold gestures.
//
// Movement cancels it, so it never competes with the gestures that start from the
// same pointerdown — dragging a box, arranging the phone stack, scrolling the
// list. Those all move; a menu request doesn't.
import { onBeforeUnmount, ref, type Ref } from 'vue'
// The dependency-free haptics core, NOT useHaptics: this module stays importable
// with nothing but `vue` (see the note above its test), and playHaptic still
// respects the Settings → Device switch through a module-level flag.
import { playHaptic } from '~/native/haptics'

/** How long a finger must stay put. Matches the platform convention closely
 *  enough to feel native without making a deliberate press feel slow. */
const DEFAULT_DELAY_MS = 480
/** Slack for the wobble of a resting finger, in px. Beyond it, it's a drag. */
const DEFAULT_MOVE_TOLERANCE = 10

export function useLongPress(
  open: (clientX: number, clientY: number) => void,
  opts: {
    delayMs?: number
    moveTolerance?: number
    /** Called just before `open`, to stand down whatever the same pointerdown
     *  armed (e.g. useCanvasBox's cancelGesture). */
    onTakeOver?: () => void
    /** Skip entirely — e.g. a locked box with nothing to offer. */
    disabled?: () => boolean
  } = {}
): {
  /** Arm from a pointerdown handler. Non-touch pointers are ignored. */
  start: (e: PointerEvent) => void
  /** Disarm (also runs on unmount). */
  cancel: () => void
  /** True while a press is being timed — for a "holding" affordance. */
  pressing: Ref<boolean>
} {
  const delayMs = opts.delayMs ?? DEFAULT_DELAY_MS
  const tolerance = opts.moveTolerance ?? DEFAULT_MOVE_TOLERANCE
  const pressing = ref(false)

  let timer: ReturnType<typeof setTimeout> | null = null
  let startX = 0
  let startY = 0

  function cancel() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pressing.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', cancel)
    window.removeEventListener('pointercancel', cancel)
    // Capture phase: a scroll starting anywhere under the finger means this was a
    // pan, not a press — and a scrolling list must never sprout a menu.
    window.removeEventListener('scroll', cancel, true)
  }

  function onMove(e: PointerEvent) {
    if (Math.abs(e.clientX - startX) > tolerance || Math.abs(e.clientY - startY) > tolerance) cancel()
  }

  function start(e: PointerEvent) {
    // A mouse has a right button; a pen has a barrel button. Only touch is missing
    // a way in.
    if (e.pointerType !== 'touch') return
    if (opts.disabled?.()) return
    cancel()
    startX = e.clientX
    startY = e.clientY
    pressing.value = true
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cancel)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('scroll', cancel, true)
    timer = setTimeout(() => {
      const x = startX
      const y = startY
      cancel()
      opts.onTakeOver?.()
      // A short tick where the platform has one, so a menu doesn't simply appear
      // under a finger that hasn't moved. Absent on iOS; never worth failing over.
      playHaptic('pick')
      open(x, y)
    }, delayMs)
  }

  onBeforeUnmount(cancel)

  return { start, cancel, pressing }
}
