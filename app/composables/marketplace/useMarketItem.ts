// One listing as its own page: `/?market=<asset-id>`.
//
// A card in a scrolling catalogue and a link someone posted are not the same
// object. The card is a glance among fifty; the link is the ONLY thing its
// recipient will see, often with no Nexow account, and it has to carry the whole
// pitch — what this is, what it looks like, who made it, what it costs, and how to
// get it. That is what this composable feeds.
//
// Three things it is careful about:
//
//   * SIGNED OUT IS THE NORMAL CASE. The detail RPC is public, so the page loads
//     for a stranger. Only the actions (buy, install) need an account, and they say
//     so at the moment they are pressed rather than behind a wall on arrival.
//
//   * THE PAYWALL IS THE SERVER'S. Nothing here decides what to hide: a priced
//     asset the viewer has not bought arrives with a locked preview and
//     `owned: false`, exactly as the catalogue receives it.
//
//   * ENTITLEMENT ARRIVES LIVE. A purchase settled in another tab (or on a phone)
//     announces itself through the shared entitlement stream (useEntitlements), so
//     the page flips from Buy to Install on its own — no poll, no refresh.

import type { AssetDetail } from '~/composables/marketplace/useMarketplaceAssets'

export function useMarketItem() {
  const { userId } = useAuth()
  const { detail } = useMarketplaceAssets()
  const { marketItemId, closeMarketItem } = useMarketplacePanel()
  const entitlements = useEntitlements()

  const item = ref<AssetDetail | null>(null)
  const loading = ref(false)
  /** True when the id resolved to nothing — a deleted asset, or a mangled link. */
  const missing = ref(false)

  // Only the newest load may write `item`: opening a second listing while the
  // first is in flight must not end with the first one on screen.
  let seq = 0

  async function load(assetId: string | null) {
    const ticket = ++seq
    if (!assetId) {
      item.value = null
      missing.value = false
      loading.value = false
      return
    }
    loading.value = true
    missing.value = false
    const found = await detail(assetId)
    if (ticket !== seq) return
    item.value = found
    missing.value = !found
    loading.value = false
  }

  /** Re-read the listing — after a purchase settles, or when another device buys
   *  it. Cheap: one RPC, and it is what flips `owned`. */
  async function refresh() {
    if (item.value) await load(item.value.assetId)
  }

  // The URL is the source of truth for which listing is open: the deep-link engine
  // writes `marketItemId` from `?market=…`, and this follows it.
  watch(marketItemId, (id) => void load(id), { immediate: true })

  // Signing in mid-visit changes what the viewer owns, and re-binds the shared
  // entitlement stream under the new identity.
  watch(userId, () => {
    entitlements.bind()
    void refresh()
  }, { immediate: true })

  // A settlement anywhere — this tab, another tab, another device — that covers
  // THIS lineage flips the page from Buy to Install. Entitlement is per lineage,
  // not per version, so the match is on the root.
  watch(entitlements.rev, () => {
    if (item.value && !item.value.owned && entitlements.owns(item.value.rootId)) void refresh()
  })

  return { item, loading, missing, load, refresh, close: closeMarketItem }
}
