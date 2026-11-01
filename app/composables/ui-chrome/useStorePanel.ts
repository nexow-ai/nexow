// The Store view — your marketplace ledger: what you have listed, what it earned,
// what you bought, and royalties from remakes — as it lives inside the Marketplace
// panel (Marketplace → Store). It was a top-level side panel from 2026-08-30 to
// 2026-11-01; it folded into the catalogue it is about to thin the header strip,
// and kept its name and API so `openStore()` callers and the `toggle-store`
// shortcut don't have to know where it is hosted.
//
// The shelf lives here rather than inside MyListings so `?marketplace=purchases`
// can both drive it and read it back — a ref inside the component could do neither.

export const STORE_TABS = ['listings', 'purchases', 'royalties'] as const

export type StoreTab = (typeof STORE_TABS)[number]

export function isStoreTab(value: string): value is StoreTab {
  return (STORE_TABS as readonly string[]).includes(value)
}

export function useStorePanel() {
  const { marketplaceOpen, marketplaceView } = useMarketplacePanel()
  const storeTab = useState<StoreTab>('nexow-store-tab', () => 'listings')

  const showing = () => marketplaceOpen.value && marketplaceView.value === 'store'

  /** True while the Marketplace is open on its Store view. Writable so a toggle
   *  reads naturally: true opens it there; false closes the Marketplace, but only
   *  when it is showing the Store — never someone's browsing. */
  const storeOpen = computed<boolean>({
    get: showing,
    set: (open) => {
      if (open) openStore()
      else if (showing()) marketplaceOpen.value = false
    }
  })

  /** Open the ledger, optionally on one of its shelves. */
  function openStore(tab?: StoreTab) {
    if (tab) storeTab.value = tab
    marketplaceView.value = 'store'
    marketplaceOpen.value = true
  }

  return { storeOpen, storeTab, openStore }
}
