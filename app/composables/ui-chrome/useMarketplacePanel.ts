// Open/close flag for the top-level Marketplace side panel (graduated from the
// widgets panel's Marketplace tab). Mirrors useBotsPanel / useCommunity: the flag
// is shared, persisted state so the header strip button, the dock shortcut and the
// in-flow panel stay in sync. Browsing is public — the catalogue reads
// `browse_widget_posts`, so signed-out users can open it too.
export function useMarketplacePanel() {
  const marketplaceOpen = usePersistedBooleanState('nexow-marketplace-open')

  function openMarketplace() {
    marketplaceOpen.value = true
  }

  return { marketplaceOpen, openMarketplace }
}
