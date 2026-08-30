// How the header's screen tabs render themselves: the letter/emoji and the
// title, either one alone, or whichever the strip has room for.
//
// The default ('auto') is the shipped behaviour — useHeaderResponsive keeps
// titles while they fit and drops to icons only once the strip would overflow.
// The other three are the user picking one of the fixed shapes a tab can take,
// from the tab's own right-click menu.
//
// A leaf composable on purpose: both useHeaderResponsive (which fits the strip)
// and ScreenTabs (which paints it and owns the menu) read it, so it can't live
// in either without a cycle.

import { usePersistedStringState } from '~/composables/ui-chrome/usePersistedState'

/** 'names' is the pair (letter + title); 'titles' is the title alone, 'icons'
 *  the letter alone. The ids of the two original modes are kept as they are so
 *  a persisted choice survives this option being added. */
export type ScreenTabLabelMode = 'auto' | 'names' | 'titles' | 'icons'

const MODES: readonly ScreenTabLabelMode[] = ['auto', 'names', 'titles', 'icons'] as const

function isMode(s: string): s is ScreenTabLabelMode {
  return (MODES as readonly string[]).includes(s)
}

/** Menu order, which is also widest → narrowest. */
export const SCREEN_TAB_LABEL_MODES: { id: ScreenTabLabelMode, labelKey: string, icon: string }[] = [
  { id: 'auto', labelKey: 'screens.tabLabels.auto', icon: 'i-lucide-move-horizontal' },
  { id: 'names', labelKey: 'screens.tabLabels.names', icon: 'i-lucide-case-sensitive' },
  { id: 'titles', labelKey: 'screens.tabLabels.titles', icon: 'i-lucide-text' },
  // `case-upper` (AA), not a generic square: what a tab collapses to IS the
  // uppercase letter (or the screen's emoji).
  { id: 'icons', labelKey: 'screens.tabLabels.icons', icon: 'i-lucide-case-upper' }
]

export function useScreenTabLabels() {
  const mode = usePersistedStringState<ScreenTabLabelMode>('nexow-screen-tab-labels', 'auto', isMode)
  return { mode }
}
