// Open/close flag for the top-level Marketplace side panel (graduated from the
// widgets panel's Marketplace tab). Mirrors useBotsPanel / useCommunity: the flag
// is shared, persisted state so the header strip button, the dock shortcut and the
// in-flow panel stay in sync. Browsing is public — the catalogue reads
// `browse_widget_posts`, so signed-out users can open it too.
//
// The panel has three views: Browse (the catalogue), Templates (the official
// ready-made widgets — the phone app's Templates tab) and Store (YOUR side of the
// marketplace — listings, purchases, royalties; see useStorePanel). Store was a
// top-level panel of its own until 2026-11-01.

export const MARKETPLACE_VIEWS = ['browse', 'templates', 'store'] as const

export type MarketplaceView = (typeof MARKETPLACE_VIEWS)[number]

export function useMarketplacePanel() {
  const marketplaceOpen = usePersistedBooleanState('nexow-marketplace-open')
  // Browse, Templates or Store. Not persisted, like the account tab: the URL mirrors
  // it (`/?marketplace=templates`, `/?marketplace=store`), which is what brings it
  // back on a reload.
  const marketplaceView = useState<MarketplaceView>('nexow-marketplace-view', () => 'browse')
  // Which tab the catalogue should show. Not persisted — it exists so another
  // surface can send someone to the RIGHT shelf ("browse themes") instead of
  // dropping them on Widgets and making them hunt.
  const marketplaceTab = useState<string | null>('nexow-marketplace-tab', () => null)
  // The shelf the catalogue is ACTUALLY showing, mirrored out of the component so
  // the URL can read it (`/?marketplace=theme`). Distinct from `marketplaceTab`,
  // which is a one-shot request that is consumed and cleared.
  const marketplaceKind = useState<string>('nexow-marketplace-kind', () => 'widget')
  // What the catalogue is searching for, mirrored out so a SEARCH is linkable
  // (`/?marketplace=widget&q=binance`) — how you recommend a shelf rather than one
  // thing.
  const marketplaceQuery = useState<string>('nexow-marketplace-query', () => '')
  // One listing, open as its own page (`/?market=<asset-id>`). Held here rather
  // than in the catalogue because the link has to work with the panel closed —
  // and signed out.
  const marketItemId = useState<string | null>('nexow-market-item', () => null)

  /** Open the catalogue — always the Browse view: every caller is sending
   *  someone to SHOP (optionally on one shelf), never to their own ledger. */
  function openMarketplace(tab?: string) {
    if (tab) marketplaceTab.value = tab
    marketplaceView.value = 'browse'
    marketplaceOpen.value = true
  }

  /** Open one listing's page. Does NOT open the catalogue panel behind it: a
   *  `?market=…` link is about that one thing. */
  /** Open the panel on the Templates tab — the official ready-made widgets. */
  function openMarketplaceTemplates() {
    marketplaceView.value = 'templates'
    marketplaceOpen.value = true
  }

  function openMarketItem(assetId: string) {
    marketItemId.value = assetId || null
  }

  function closeMarketItem() {
    marketItemId.value = null
  }

  return {
    marketplaceOpen,
    marketplaceView,
    marketplaceTab,
    marketplaceKind,
    marketplaceQuery,
    marketItemId,
    openMarketplace,
    openMarketplaceTemplates,
    openMarketItem,
    closeMarketItem
  }
}
