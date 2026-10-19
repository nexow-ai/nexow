// Header chrome visibility. The app header can be put into an "auto-hide" mode
// from its right-click menu: the bar drops out of the layout (the canvas reclaims
// its height) and only slides back into view when the cursor reaches the very top
// edge of the screen — then hides again when the cursor leaves it.
//
// This composable owns only the persisted preference; the reveal-on-hover wiring
// lives in HeaderBar where the DOM is. Persistence mirrors useToolbar: useState +
// a module-level guard + localStorage load on the client + a watch that writes
// back.

const STORAGE_KEY = 'nexow-header-autohide'
const RECOVERY_KEY = 'nexow-reset-header-autohide'
const STUCK_RECOVERY_KEY = 'nexow-header-chrome-recovery-v1'
let _initialized = false

export function useHeaderChrome() {
  // false = header always visible (default); true = auto-hide mode.
  const autoHide = useState<boolean>(STORAGE_KEY, () => false)
  // Whether the bar is actually on screen right now. Auto-hide keeps the element
  // mounted and slides it off; the accent rule is a separate overlay, so it has to
  // be told the bar has left or the stroke stays behind on the edge.
  const shown = useState<boolean>('nexow-header-shown', () => true)

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved != null) autoHide.value = saved === 'true'
      // Recover users stuck in autohide after the mistaken Ctrl+H fullscreen binding.
      if (localStorage.getItem(RECOVERY_KEY) === '1') {
        autoHide.value = false
        localStorage.removeItem(RECOVERY_KEY)
      }
      // One-time: undo autohide left on by the old fullscreen control.
      else if (!localStorage.getItem(STUCK_RECOVERY_KEY) && autoHide.value) {
        autoHide.value = false
      }
      if (!localStorage.getItem(STUCK_RECOVERY_KEY)) {
        localStorage.setItem(STUCK_RECOVERY_KEY, '1')
      }
    }
    catch {}

    watch(autoHide, (v) => {
      try { localStorage.setItem(STORAGE_KEY, String(v)) }
      catch {}
    })
  }

  function toggleAutoHide() {
    autoHide.value = !autoHide.value
  }

  function setAutoHide(value: boolean) {
    autoHide.value = value
  }

  /** HeaderBar reports this as the bar slides in and out (hover reveal included). */
  function reportShown(value: boolean) {
    shown.value = value
  }

  return { autoHide, toggleAutoHide, setAutoHide, shown, reportShown }
}
