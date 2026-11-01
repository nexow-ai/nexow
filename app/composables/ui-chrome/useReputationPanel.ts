// The Reputation view — points, level and the badge wall — as it lives inside the
// Account panel (Account → Reputation). It was a top-level side panel from
// 2026-08-30 to 2026-11-01; it folded back into Account to thin the header strip,
// and this composable kept its name and API so every jump to the wall (a badge
// toast, the profile strip, Community → You, the `toggle-reputation` shortcut)
// still makes one call without knowing where the wall is hosted.
//
// The shelf lives here rather than inside the body so outside surfaces can open
// the wall on History — a ref inside the component could not be reached.

export const REPUTATION_TABS = ['badges', 'history'] as const

export type ReputationPanelTab = (typeof REPUTATION_TABS)[number]

export function isReputationTab(value: string): value is ReputationPanelTab {
  return (REPUTATION_TABS as readonly string[]).includes(value)
}

export function useReputationPanel() {
  const { accountOpen, accountTab, openAccountTab } = useAccount()
  const reputationTab = useState<ReputationPanelTab>('nexow-reputation-tab', () => 'badges')

  const showing = () => accountOpen.value && accountTab.value === 'reputation'

  /** True while Account is open ON the Reputation tab. Writable so a toggle reads
   *  naturally: true opens Account there; false closes Account, but only when it
   *  is showing the wall — closing the wall must never close someone's Inbox. */
  const reputationOpen = computed<boolean>({
    get: showing,
    set: (open) => {
      if (open) openAccountTab('reputation')
      else if (showing()) accountOpen.value = false
    }
  })

  /** Open the wall — what a badge toast, the profile strip and the badge modal
   *  all call, so none of them has to know where it is hosted. An unnamed shelf
   *  means "just open it", never "reset where I was". */
  function openReputation(tab?: ReputationPanelTab) {
    if (tab) reputationTab.value = tab
    openAccountTab('reputation')
  }

  return { reputationOpen, reputationTab, openReputation }
}
