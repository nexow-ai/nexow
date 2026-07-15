// Visibility of the workspace rail (the far-left strip under the header).
//
// Two independent, persisted prefs:
//  - railOpen   — the coarse on/off, toggled from the header toolbar's right-click
//                 menu (checkbox). Off = the rail is gone entirely.
//  - railAutoHide — auto-hide mode, toggled from the rail's own right-click menu.
//                 On = the rail collapses out of the layout and only peeks back as
//                 a glass overlay when the cursor reaches the left edge, exactly
//                 like the header's auto-hide. Only meaningful while railOpen.
//
// Persistence mirrors useToolbar/useHeaderChrome: useState + a module-level guard
// + a storage load on the client + watches that write back. `railOpen` ends in
// `-open`, so backingStore routes it to per-window sessionStorage (each monitor keeps
// its own rail visibility); `railAutoHide` is a synced pref in localStorage.

import { backingStore } from '~/utils/persistence/windowScope'

const OPEN_KEY = 'nexow-workspace-rail-open'
const AUTOHIDE_KEY = 'nexow-workspace-rail-autohide'
let _initialized = false

export function useWorkspaceRail() {
  const railOpen = useState<boolean>(OPEN_KEY, () => true)
  const railAutoHide = useState<boolean>(AUTOHIDE_KEY, () => false)

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const savedOpen = backingStore(OPEN_KEY)?.getItem(OPEN_KEY)
      if (savedOpen != null) railOpen.value = savedOpen === 'true'
      const savedAuto = backingStore(AUTOHIDE_KEY)?.getItem(AUTOHIDE_KEY)
      if (savedAuto != null) railAutoHide.value = savedAuto === 'true'
    }
    catch {}

    watch(railOpen, (v) => {
      try { backingStore(OPEN_KEY)?.setItem(OPEN_KEY, String(v)) }
      catch {}
    })
    watch(railAutoHide, (v) => {
      try { backingStore(AUTOHIDE_KEY)?.setItem(AUTOHIDE_KEY, String(v)) }
      catch {}
    })
  }

  function toggleRail() {
    railOpen.value = !railOpen.value
  }

  function toggleAutoHide() {
    railAutoHide.value = !railAutoHide.value
  }

  return { railOpen, toggleRail, railAutoHide, toggleAutoHide }
}
