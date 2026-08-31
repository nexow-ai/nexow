// How a tab renders itself: the letter/emoji and the title, either one alone, or
// whichever the strip has room for — plus how long a drawn title may run.
//
// One vocabulary and one menu, worn by both tab strips: the header's screen tabs
// and the workspace rail. Each strip keeps its OWN choice (its own persisted
// key), because they are shaped by opposite constraints — the header strip runs
// out of horizontal room as screens are added, while the rail is 24px of chrome
// that has to GROW to print a name at all. Only the default differs with it:
//
//  - screen tabs: 'auto' is the measured fit — useHeaderResponsive keeps titles
//    while they fit and drops to icons only once the strip would overflow.
//  - workspace rail: 'auto' is the narrow rail it has always been. Its width is
//    chrome rather than content, and every pixel of it is taken off the canvas,
//    so a name appears there only when asked for by name.
//
// A leaf module on purpose: useHeaderResponsive (which fits the strip), ScreenTabs
// and WorkspaceRail (which paint them and own the menu) all read it, so it can't
// live in any of them without a cycle.

import type { ContextMenuItem } from '@nuxt/ui'
import { usePersistedStringState } from '~/composables/ui-chrome/usePersistedState'

/** 'names' is the pair (letter + title); 'titles' is the title alone, 'icons'
 *  the letter alone. The ids of the two original modes are kept as they are so
 *  a persisted choice survives this option being added. */
export type TabLabelMode = 'auto' | 'names' | 'titles' | 'icons'

const MODES: readonly TabLabelMode[] = ['auto', 'names', 'titles', 'icons'] as const

function isMode(s: string): s is TabLabelMode {
  return (MODES as readonly string[]).includes(s)
}

/** Menu order, which is also widest → narrowest. */
export const TAB_LABEL_MODES: { id: TabLabelMode, labelKey: string, icon: string }[] = [
  { id: 'auto', labelKey: 'common.tabLabels.auto', icon: 'i-lucide-move-horizontal' },
  { id: 'names', labelKey: 'common.tabLabels.names', icon: 'i-lucide-case-sensitive' },
  { id: 'titles', labelKey: 'common.tabLabels.titles', icon: 'i-lucide-text' },
  // `case-upper` (AA), not a generic square: what a tab collapses to IS the
  // uppercase letter (or the screen's emoji).
  { id: 'icons', labelKey: 'common.tabLabels.icons', icon: 'i-lucide-case-upper' }
]

/** Where a shortened title may be cut, widest → narrowest. 8 is long enough to
 *  tell two tabs apart; 4 is the narrowest a name can be and still read as one,
 *  and keeps a long strip in an even rhythm. */
export const TAB_NAME_LENGTHS = [8, 4] as const

/** The lengths above as they are persisted, plus 'off' (full names, the default). */
export type TabTrim = 'off' | `${typeof TAB_NAME_LENGTHS[number]}`

const TRIMS: readonly TabTrim[] = ['off', '8', '4'] as const

function isTrim(s: string): s is TabTrim {
  return (TRIMS as readonly string[]).includes(s)
}

/** Cut a title to the chosen length and mark the cut with an ellipsis. Counts
 *  code points, not UTF-16 units, so an emoji in the name costs one character
 *  and can never be split down the middle. */
export function trimTabName(name: string, trim: TabTrim): string {
  if (trim === 'off') return name
  const max = Number(trim)
  const chars = [...name]
  if (chars.length <= max) return name
  return `${chars.slice(0, max).join('').trimEnd()}…`
}

export interface TabLabels {
  mode: Ref<TabLabelMode>
  trim: Ref<TabTrim>
}

function useTabLabelPrefs(key: string): TabLabels {
  const mode = usePersistedStringState<TabLabelMode>(`nexow-${key}-labels`, 'auto', isMode)
  // Orthogonal to the shape above — it applies to whichever of them shows a
  // title — so it is its own pref rather than a fifth mode. The screen strip's
  // pref used to be a boolean; a saved 'true'/'false' is not a length, so it
  // fails the guard and lands on 'off' — the same state that boolean's default
  // meant.
  const trim = usePersistedStringState<TabTrim>(`nexow-${key}-trim`, 'off', isTrim)
  return { mode, trim }
}

export function useScreenTabLabels(): TabLabels {
  return useTabLabelPrefs('screen-tab')
}

export function useWorkspaceTabLabels(): TabLabels {
  return useTabLabelPrefs('workspace-tab')
}

/** The "Tab labels" flyout, built once for both strips so the two menus can't
 *  drift apart. Two groups, ruled apart: the shape a tab takes, then how long its
 *  name may run — the second applies to whichever of the first shows a title, so
 *  it must not read as a fifth exclusive choice.
 *
 *  `titleless` is which modes draw no title at all, and so have nothing to cut:
 *  the letter-only mode everywhere, plus 'auto' on the workspace rail, where it
 *  means the narrow letters-only rail rather than a measured fit. */
export function useTabLabelsMenuItem(
  { mode, trim }: TabLabels,
  titleless: (m: TabLabelMode) => boolean = m => m === 'icons'
): ComputedRef<ContextMenuItem> {
  const { t } = useI18n({ useScope: 'global' })

  return computed(() => ({
    label: t('common.tabLabels.title'),
    icon: 'i-lucide-case-sensitive',
    children: [
      TAB_LABEL_MODES.map(m => ({
        label: t(m.labelKey),
        icon: m.icon,
        // Exclusive, so selecting one leaves it checked and clears the others —
        // `checked` is read from the live pref, which the flyout re-renders on.
        type: 'checkbox' as const,
        checked: mode.value === m.id,
        onSelect: () => { mode.value = m.id }
      })),
      TAB_NAME_LENGTHS.map(n => ({
        label: t('common.tabLabels.trim', { count: n }),
        icon: 'i-lucide-scissors',
        type: 'checkbox' as const,
        checked: trim.value === `${n}`,
        // Nothing to cut when no title is drawn.
        disabled: titleless(mode.value),
        // At most one length at a time, and picking the checked one puts full
        // names back — so the pair works as a toggle with two settings rather
        // than a choice you can't leave.
        onSelect: () => { trim.value = trim.value === `${n}` ? 'off' : `${n}` }
      }))
    ]
  }))
}
