// Open/close flag for the top-level Reputation side panel (graduated from the
// account panel's Reputation tab). Mirrors useMarketplacePanel / useThemesPanel:
// the flag is shared, persisted state so the header strip button, the dock
// shortcut, the deep link and the panel itself all read one source of truth.
//
// Reputation left Account because it is a DESTINATION, not a setting: badges,
// level and the unlock timeline are what someone opens next to their canvas and
// keeps open, and burying it three tabs deep in the account sheet made every
// jump to it (a badge toast, the profile strip, Community → You) close whatever
// account tab they were actually using.
export function useReputationPanel() {
  const reputationOpen = usePersistedBooleanState('nexow-reputation-open')

  /** Open the wall — what a badge toast, the profile strip and the badge modal
   *  all call, so none of them has to know the flag's name. */
  function openReputation() {
    reputationOpen.value = true
  }

  return { reputationOpen, openReputation }
}
