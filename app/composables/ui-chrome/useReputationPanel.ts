// Open/close flag + shelf for the top-level Reputation side panel (graduated from
// the account panel's Reputation tab). Mirrors useMarketplacePanel / useThemesPanel:
// the flag is shared, persisted state so the header strip button, the dock
// shortcut, the deep link and the panel itself all read one source of truth.
//
// Reputation left Account because it is a DESTINATION, not a setting: badges,
// level and the unlock timeline are what someone opens next to their canvas and
// keeps open, and burying it three tabs deep in the account sheet made every
// jump to it (a badge toast, the profile strip, Community → You) close whatever
// account tab they were actually using.
//
// The shelf lives here rather than inside the panel body so `?reputation=history`
// can both drive it and read it back — a ref inside the component could do neither.

export const REPUTATION_TABS = ['badges', 'history'] as const

export type ReputationPanelTab = (typeof REPUTATION_TABS)[number]

export function isReputationTab(value: string): value is ReputationPanelTab {
  return (REPUTATION_TABS as readonly string[]).includes(value)
}

export function useReputationPanel() {
  const reputationOpen = usePersistedBooleanState('nexow-reputation-open')
  const reputationTab = useState<ReputationPanelTab>('nexow-reputation-tab', () => 'badges')

  /** Open the wall — what a badge toast, the profile strip and the badge modal
   *  all call, so none of them has to know the flag's name. An unnamed shelf
   *  means "just open it", never "reset where I was". */
  function openReputation(tab?: ReputationPanelTab) {
    if (tab) reputationTab.value = tab
    reputationOpen.value = true
  }

  return { reputationOpen, reputationTab, openReputation }
}
