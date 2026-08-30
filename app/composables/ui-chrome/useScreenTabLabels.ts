// How the header's screen tabs render their name: the full title, just the
// letter/emoji, or whichever the strip has room for.
//
// The default ('auto') is the shipped behaviour — useHeaderResponsive keeps
// titles while they fit and drops to icons only once the strip would overflow.
// The other two are the user overriding that measurement in either direction,
// from the tab's own right-click menu.
//
// A leaf composable on purpose: both useHeaderResponsive (which fits the strip)
// and ScreenTabs (which paints it and owns the menu) read it, so it can't live
// in either without a cycle.

import { usePersistedStringState } from '~/composables/ui-chrome/usePersistedState'

export type ScreenTabLabelMode = 'auto' | 'names' | 'icons'

const MODES: readonly ScreenTabLabelMode[] = ['auto', 'names', 'icons'] as const

function isMode(s: string): s is ScreenTabLabelMode {
  return (MODES as readonly string[]).includes(s)
}

/** Menu order, which is also widest → narrowest. */
export const SCREEN_TAB_LABEL_MODES: { id: ScreenTabLabelMode, labelKey: string, icon: string }[] = [
  { id: 'auto', labelKey: 'screens.tabLabels.auto', icon: 'i-lucide-move-horizontal' },
  { id: 'names', labelKey: 'screens.tabLabels.names', icon: 'i-lucide-text' },
  { id: 'icons', labelKey: 'screens.tabLabels.icons', icon: 'i-lucide-square' }
]

export function useScreenTabLabels() {
  const mode = usePersistedStringState<ScreenTabLabelMode>('nexow-screen-tab-labels', 'auto', isMode)
  return { mode }
}
