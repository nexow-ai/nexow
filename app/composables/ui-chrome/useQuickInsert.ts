// Quick insert: the toolbar button that flashes the empty-screen add
// composition over a LIVE screen for a few seconds, so putting anything on the
// canvas costs two clicks — the toolbar button, then the thing you want — with
// no panel to open and no context menu to hunt for.
//
// This composable owns only the flash's lifetime; the toolbar opens it
// (HeaderToolbar) and the active canvas renders it (DashboardQuickInsert, via
// DashboardCanvas, which is where inserting actually happens).
//
// It fades itself out because it covers the widgets: an overlay you have to
// dismiss would be worse than the menu it replaces. Pointer/focus inside HOLDS
// it — reading the options should never race a countdown — and leaving restarts
// the full window rather than resuming a nearly-expired one.

/** How long the palette stays up, untouched. */
export const QUICK_INSERT_MS = 6000

// Module-level (not state): a timer id is not data any renderer needs, and only
// one flash is ever up at a time. Same shape as useToolbar's init guard.
let timer: ReturnType<typeof setTimeout> | null = null

export function useQuickInsert() {
  const visible = useState('nexow-quick-insert', () => false)
  /** Pointer or focus is inside — the countdown (and its bar) is frozen. */
  const held = useState('nexow-quick-insert-held', () => false)
  /** Bumped on every (re)start so the countdown bar can restart its animation. */
  const cycle = useState('nexow-quick-insert-cycle', () => 0)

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
    held.value = false
    cycle.value++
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

  function hold() {
    if (!visible.value || held.value) return
    held.value = true
    stopTimer()
  }

  function resume() {
    if (!visible.value || !held.value) return
    held.value = false
    cycle.value++
    startTimer()
  }

  return { visible, held, cycle, show, hide, toggle, hold, resume }
}
