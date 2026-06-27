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
let _initialized = false

export function useHeaderChrome() {
  // false = header always visible (default); true = auto-hide mode.
  const autoHide = useState<boolean>(STORAGE_KEY, () => false)

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved != null) autoHide.value = saved === 'true'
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

  return { autoHide, toggleAutoHide }
}
