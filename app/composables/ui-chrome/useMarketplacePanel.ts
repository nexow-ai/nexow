// The Marketplace — the community catalogue, the official Templates and your Store —
// as it lives inside the widgets panel (Widgets → Marketplace, the slot the Apps tab
// had). It was a top-level side panel until 2026-12-06; it folded into the widgets
// panel, and this composable kept its name and API so the `toggle-marketplace`
// shortcut, `?marketplace=…` links and every `openMarketplace()` caller don't have to
// know where it is hosted. Browsing is public — the catalogue reads
// `browse_widget_posts`, so signed-out users can open it too.
//
// The tab has three views: Browse (the catalogue), Templates (the official
// ready-made widgets — the phone app's Templates tab) and Store (YOUR side of the
// marketplace — listings, purchases, royalties; see useStorePanel). Store was a
// top-level panel of its own until 2026-11-01.

export const MARKETPLACE_VIEWS = ['browse', 'templates', 'store'] as const

export type MarketplaceView = (typeof MARKETPLACE_VIEWS)[number]

export function useMarketplacePanel() {
  const { libraryOpen, libraryTab, openLibraryTab } = useWidgetLibrary()
  const showing = () => libraryOpen.value && libraryTab.value === 'marketplace'
  /** True while the widgets panel is open on its Marketplace tab. Writable so a
   *  toggle reads naturally: true opens it there; false closes the widgets panel,
   *  but only when it is showing the Marketplace — never someone's Library. */
  const marketplaceOpen = computed<boolean>({
    get: showing,
    set: (open) => {
      if (open) openLibraryTab('marketplace')
      else if (showing()) libraryOpen.value = false
    }
  })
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
  // How the listing should open: `try` puts a widget straight on the full-window
  // "try it" stage (a community post was clicked to USE the widget), `comments`
  // also slides its comments out. A one-shot request, consumed by the page.
  const marketItemOpening = useState<{ try: boolean, comments: boolean, details?: boolean } | null>('nexow-market-item-opening', () => null)

  /** Open the catalogue — always the Browse view: every caller is sending
   *  someone to SHOP (optionally on one shelf), never to their own ledger. */
  function openMarketplace(tab?: string) {
    if (tab) marketplaceTab.value = tab
    marketplaceView.value = 'browse'
    marketplaceOpen.value = true
  }

  /** Open the tab on the Templates view — the official ready-made widgets. */
  function openMarketplaceTemplates() {
    marketplaceView.value = 'templates'
    marketplaceOpen.value = true
  }

  /** Open one listing's page. Does NOT open the catalogue behind it: a
   *  `?market=…` link is about that one thing. */
  function openMarketItem(assetId: string, opts?: { try?: boolean, comments?: boolean, details?: boolean }) {
    marketItemOpening.value = opts?.try || opts?.comments
      ? { try: !!opts.try, comments: !!opts.comments, details: !!opts.details }
      : null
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
    marketItemOpening,
    openMarketplace,
    openMarketplaceTemplates,
    openMarketItem,
    closeMarketItem
  }
}
