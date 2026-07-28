// Open/close flag for the top-level Marketplace side panel (graduated from the
// widgets panel's Marketplace tab). Mirrors useBotsPanel / useCommunity: the flag
// is shared, persisted state so the header strip button, the dock shortcut and the
// in-flow panel stay in sync. Browsing is public — the catalogue reads
// `browse_widget_posts`, so signed-out users can open it too.
export function useMarketplacePanel() {
  const marketplaceOpen = usePersistedBooleanState('nexow-marketplace-open')
  // Which tab the catalogue should show. Not persisted — it exists so another
  // surface can send someone to the RIGHT shelf ("browse themes", "see my sales")
  // instead of dropping them on Widgets and making them hunt.
  const marketplaceTab = useState<string | null>('nexow-marketplace-tab', () => null)

  function openMarketplace(tab?: string) {
    if (tab) marketplaceTab.value = tab
    marketplaceOpen.value = true
  }

  return { marketplaceOpen, marketplaceTab, openMarketplace }
}
