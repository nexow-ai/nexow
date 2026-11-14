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
// Plus one measurement, `railWidth` (see below) — the rail is no longer a fixed
// 24px once its squares can print a workspace name.
//
// Persistence mirrors useToolbar/useHeaderChrome: useState + a module-level guard
// + a storage load on the client + watches that write back. `railOpen` ends in
// `-open`, so backingStore routes it to per-window sessionStorage (each monitor keeps
// its own rail visibility); `railAutoHide` is a synced pref in localStorage.

import { backingStore } from '~/utils/persistence/windowScope'

const OPEN_KEY = 'nexow-workspace-rail-open'
const AUTOHIDE_KEY = 'nexow-workspace-rail-autohide'
const WIDTH_KEY = 'nexow-workspace-rail-width'
let _initialized = false

/** The rail with letter-only squares at the default density: `--nexow-chrome-bar-size`
 *  (1.5rem), the same token as the header's height, so the chrome corner reads square.
 *  Only a stand-in until the rail has measured itself — the token is in rem, so the
 *  Compact density (14px root) makes it 21px and Spacious 27px. */
export const RAIL_BASE_W = 24

export function useWorkspaceRail() {
  const railOpen = useState<boolean>(OPEN_KEY, () => true)
  const railAutoHide = useState<boolean>(AUTOHIDE_KEY, () => false)
  // Whether the rail is actually on screen. Same contract as the header: auto-hide
  // slides the aside off without unmounting it, and the accent overlay would
  // otherwise keep stroking the edge it left behind.
  const shown = useState<boolean>('nexow-workspace-rail-shown', () => true)
  // What the rail actually turned out to be. Not a pref and not persisted: the
  // rail shrink-wraps its squares, which grow to fit a name when its tab-labels
  // mode asks for one (see useWorkspaceTabLabels) — so the width is a measurement
  // the rail reports, and the in-flow spacer, the header's brand column and the
  // panel-layout math all follow it rather than the constant it used to be.
  const railWidth = useState<number>(WIDTH_KEY, () => RAIL_BASE_W)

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

  /** Reported by the rail as it mounts and on every resize; back to the bare
   *  chrome width when it unmounts (a viewport crossing into phone layout drops
   *  the rail entirely, and a stale wide value would leave the header's brand
   *  column holding a column no rail stands in).
   *
   *  A measured width is taken as-is, never floored at RAIL_BASE_W: under the
   *  Compact density the rail is 21px, and a 24px floor made the spacer, the brand
   *  column and the panel math hold 3px the rail never covers — so the accent rule,
   *  drawn on the rail's real edge, ran that far left of where the canvas began. */
  function reportRailWidth(px: number | null) {
    railWidth.value = px != null && px > 0 ? Math.round(px) : RAIL_BASE_W
  }

  /** WorkspaceRail reports this as the aside slides in and out. */
  function reportShown(value: boolean) {
    shown.value = value
  }

  return { railOpen, toggleRail, railAutoHide, toggleAutoHide, railWidth, reportRailWidth, shown, reportShown }
}
