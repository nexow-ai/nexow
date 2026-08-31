// Open/close flag + sub-tab for the top-level Store side panel (graduated from
// the account panel's Store tab): the marketplace seller/buyer ledger — what you
// have listed, what it earned, what you bought, and royalties from remakes.
//
// It left Account for the same reason Reputation did: it is a place you work in
// while looking at the catalogue next to it, not a page of your account sheet.
//
// The sub-tab lives here rather than inside MyListings so `?store=purchases` can
// both drive it and read it back — a ref inside the component could do neither.

export const STORE_TABS = ['listings', 'purchases', 'royalties'] as const

export type StoreTab = (typeof STORE_TABS)[number]

export function isStoreTab(value: string): value is StoreTab {
  return (STORE_TABS as readonly string[]).includes(value)
}

export function useStorePanel() {
  const storeOpen = usePersistedBooleanState('nexow-store-open')
  const storeTab = useState<StoreTab>('nexow-store-tab', () => 'listings')

  /** Open the ledger, optionally on one of its shelves. */
  function openStore(tab?: StoreTab) {
    if (tab) storeTab.value = tab
    storeOpen.value = true
  }

  return { storeOpen, storeTab, openStore }
}
