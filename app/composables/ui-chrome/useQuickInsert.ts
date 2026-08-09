// Quick insert: the toolbar button that flashes the empty-screen add
// composition over a LIVE screen for a few seconds, so putting anything on the
// canvas costs two clicks — the toolbar button, then the thing you want — with
// no panel to open and no context menu to hunt for.
//
// This composable owns only the flash's lifetime; the toolbar opens it
// (HeaderToolbar) and the active canvas renders it (DashboardQuickInsert, via
// DashboardCanvas, which is where inserting actually happens).
//
// It fades itself out because it floats over the widgets. Pointer/focus inside
// HOLDS it — reading the options should never race a countdown — and leaving
// restarts the full window rather than resuming a nearly-expired one.

/** How long the palette stays up, untouched. */
export const QUICK_INSERT_MS = 6000

/** How long a click-outside dismissal swallows a re-open. The toolbar button
 *  lives outside the palette, so its own pointerdown dismisses the flash a beat
 *  before its click would toggle it back on — without this, pressing the button
 *  to close would reopen instead. */
const REOPEN_GRACE_MS = 300

// Module-level (not state): timers and a timestamp are not data any renderer
// needs, and only one flash is ever up at a time. Same shape as useToolbar's
// init guard.
let timer: ReturnType<typeof setTimeout> | null = null
let suppressUntil = 0

export function useQuickInsert() {
  const visible = useState('nexow-quick-insert', () => false)
  /** Pointer or focus is inside — the countdown is frozen. */
  const held = useState('nexow-quick-insert-held', () => false)

  function stopTimer() {
    if (timer) clearTimeout(timer)
    timer = null
  }

  function startTimer() {
    stopTimer()
    if (!import.meta.client) return
    timer = setTimeout(() => {
      visible.value = false
      held.value = false
    }, QUICK_INSERT_MS)
  }

  function show() {
    if (Date.now() < suppressUntil) return
    held.value = false
    visible.value = true
    startTimer()
  }

  function hide() {
    stopTimer()
    held.value = false
    visible.value = false
  }

  /** Toolbar click: a second press takes it back down. */
  function toggle() {
    if (visible.value) hide()
    else show()
  }

  /** A pointer went down somewhere else — you are back at work, so the flash
   *  gets out of the way (the click itself is never swallowed). */
  function dismissOutside() {
    if (!visible.value) return
    suppressUntil = Date.now() + REOPEN_GRACE_MS
    hide()
  }

  function hold() {
    if (!visible.value || held.value) return
    held.value = true
    stopTimer()
  }

  function resume() {
    if (!visible.value || !held.value) return
    held.value = false
    startTimer()
  }

  return { visible, held, show, hide, toggle, dismissOutside, hold, resume }
}
