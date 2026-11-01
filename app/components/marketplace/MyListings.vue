<script setup lang="ts">
// Marketplace → Store: the seller/buyer ledger for marketplace assets — what you
// have listed, what it has earned, what you have bought, and royalties from remakes.
//
// It exists because publishing without this is a one-way door — you press Share and
// then have no idea whether anyone installed it, whether the price is right, or
// where the money went. Three tabs: listings (reprice / unlist), purchases
// (receipts + stranded payments), and royalties (income from other people's remakes).
import { bpsToPercent, formatUsdc, explorerTxUrl, isSolanaAddress, parsePrice, shortAddress } from '~/marketplace/usdc'
import { ASSET_ICONS } from '~/marketplace/assetTypes'
import type { MyListing, MyPurchase, RoyaltyReceipt } from '~/composables/marketplace/useMarketplaceAssets'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { myListings, myPurchases, myRoyalties, updateListing } = useMarketplaceAssets()
const wallet = useSolanaWallet()
const { openMarketplace, openMarketItem } = useMarketplacePanel()
const { relativeTime } = useRelativeTime(() => t('community.time.now'))

// The shelf lives in useStorePanel, not here, so `?marketplace=purchases` can both
// drive it and read it back — a ref inside this component could do neither.
const { storeTab: tab } = useStorePanel()
const listings = ref<MyListing[]>([])
const purchases = ref<MyPurchase[]>([])
/** Royalty income: sales of OTHER people's remakes of this author's work. */
const royalties = ref<RoyaltyReceipt[]>([])
const royaltyTotal = ref(0)
const loading = ref(true)
const loadError = ref(false)
const query = ref('')
const busyId = ref<string | null>(null)

async function load() {
  loading.value = true
  loadError.value = false
  try {
    const [l, p, r] = await Promise.all([myListings(), myPurchases(), myRoyalties()])
    listings.value = l
    purchases.value = p
    royalties.value = r.rows
    // From its own query, not summed from the (capped) list above.
    royaltyTotal.value = r.total
  } catch {
    loadError.value = true
  } finally {
    loading.value = false
  }
}
onMounted(() => {
  void load()
  void wallet.loadChain()
})

watch(tab, () => { query.value = '' })

const pendingPurchases = computed(() => purchases.value.filter((o) => o.status !== 'paid').length)

const tabItems = computed(() => [
  {
    value: 'listings',
    label: t('marketplace.store.listings'),
    icon: 'i-lucide-tags'
  },
  {
    value: 'purchases',
    label: t('marketplace.store.purchases'),
    icon: 'i-lucide-receipt',
    chip: { show: pendingPurchases.value > 0, color: 'warning' as const }
  },
  {
    value: 'royalties',
    label: t('marketplace.store.royalties'),
    icon: 'i-lucide-percent'
  }
])

/**
 * Lifetime earnings across every listing, the number a seller actually wants.
 *
 * `earned` is what they RECEIVED, not what their listings sold for: a sale of a remake
 * pays its upstream authors out of the same price, and reporting the gross here would
 * overstate someone's income every time.
 */
const totals = computed(() => ({
  earned: listings.value.reduce((n, l) => n + l.earnedUsdc, 0),
  sales: listings.value.reduce((n, l) => n + l.salesCount, 0),
  installs: listings.value.reduce((n, l) => n + l.installCount, 0)
}))

const purchaseTotals = computed(() => ({
  spent: purchases.value
    .filter((o) => o.status === 'paid')
    .reduce((n, o) => n + o.amountUsdc, 0),
  orders: purchases.value.length,
  pending: pendingPurchases.value
}))

function matchesQuery(title: string, kind: string): boolean {
  const q = query.value.trim().toLowerCase()
  if (!q) return true
  return title.toLowerCase().includes(q) || kind.toLowerCase().includes(q)
}

const filteredListings = computed(() =>
  listings.value.filter((l) => matchesQuery(l.title || '', l.kind))
)
const filteredPurchases = computed(() =>
  purchases.value.filter((o) => matchesQuery(o.title || '', o.kind))
)
const filteredRoyalties = computed(() =>
  royalties.value.filter((r) => matchesQuery(r.title || '', r.kind))
)

// ---- Repricing ---------------------------------------------------------------

const editing = ref<MyListing | null>(null)
const editOpen = ref(false)
const priceText = ref('')
const walletText = ref('')
/** Hand-typing an address is the escape hatch here too — see ShareAssetModal. */
const manualWallet = ref(false)
const saving = ref(false)

function openEdit(listing: MyListing) {
  editing.value = listing
  priceText.value = listing.priceUsdc > 0 ? String(listing.priceUsdc) : ''
  walletText.value = listing.sellerWallet || wallet.address.value || ''
  manualWallet.value = false
  editOpen.value = true
}

const nextPrice = computed(() => (priceText.value.trim() ? parsePrice(priceText.value) : 0))
const editValid = computed(() => {
  const price = nextPrice.value
  if (price === null) return false
  return price === 0 || isSolanaAddress(walletText.value)
})

async function saveEdit() {
  const listing = editing.value
  if (!listing || !editValid.value) return
  saving.value = true
  const price = nextPrice.value ?? 0
  const ok = await updateListing(listing.assetId, {
    priceUsdc: price,
    sellerWallet: price > 0 ? walletText.value.trim() : listing.sellerWallet
  })
  saving.value = false
  if (!ok) {
    notify({ level: 'error', title: t('marketplace.store.saveFailed') })
    return
  }
  editOpen.value = false
  await load()
  notify({ level: 'success', title: t('marketplace.store.saved') })
}

async function toggleListed(listing: MyListing) {
  if (busyId.value) return
  busyId.value = listing.assetId
  const ok = await updateListing(listing.assetId, { unlisted: !listing.unlisted })
  busyId.value = null
  if (ok) await load()
  else notify({ level: 'error', title: t('marketplace.store.saveFailed') })
}

function explorer(signature: string | null): string | null {
  return signature ? explorerTxUrl(signature, wallet.chain.value.cluster) : null
}

function openItem(assetId: string) {
  if (!assetId) return
  openMarketItem(assetId)
}

// Refresh is chrome, not content: StorePanel's title bar drives it, so it stays
// reachable from every shelf instead of scrolling away with the rows.
defineExpose({ refresh: () => { void load() }, loading })
</script>

<template>
  <div class="store flex h-full min-h-0 flex-col">
    <!-- The shelves hang straight off the panel's title bar. There used to be a
         heading card here too — "Your store" under a title bar already saying
         Store, plus its own refresh and browse buttons — which cost a quarter of
         a 380px column to say nothing new. The title bar owns those actions now. -->
    <UiPanelTabs v-model="tab" :items="tabItems" />

    <div class="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <!-- Stranded payments surface here so a buyer never has to remember which listing. -->
      <MarketplacePendingPayments />

      <!-- A refresh that failed on top of a ledger we already have: the rows stay
           (they are still the last true reading) and the failure says so here,
           rather than throwing the whole ledger away for an error page. -->
      <p
        v-if="loadError && (listings.length || purchases.length || royalties.length)"
        class="shrink-0 rounded-lg bg-warning/10 px-2 py-1 text-[11px] leading-snug text-warning"
      >
        {{ t('marketplace.store.loadFailed') }}
      </p>

      <!-- Loading -->
      <div v-if="loading && !listings.length && !purchases.length && !royalties.length" class="flex flex-col gap-2">
        <USkeleton class="h-20 w-full rounded-xl" />
        <USkeleton v-for="n in 3" :key="n" class="h-16 w-full rounded-xl" />
      </div>

      <!-- Error -->
      <div
        v-else-if="loadError && !listings.length && !purchases.length"
        class="flex flex-col items-center gap-2 px-4 py-10 text-center"
      >
        <UIcon name="i-lucide-cloud-alert" class="size-7 text-dimmed" />
        <p class="text-sm text-muted">{{ t('marketplace.store.loadFailed') }}</p>
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          :label="t('marketplace.store.retry')"
          @click="load()"
        />
      </div>

      <!-- Listings ------------------------------------------------------------- -->
      <div v-else-if="tab === 'listings'" class="flex min-h-0 flex-1 flex-col gap-2">
        <MarketplaceEmptyShelf v-if="!listings.length" kind="listings" />

        <template v-else>
          <!-- Earnings hero -->
          <div class="earnings-card shrink-0 rounded-xl border p-3">
            <div class="flex items-center gap-2.5">
              <span class="earnings-ico flex size-9 shrink-0 items-center justify-center rounded-lg">
                <UiSolanaMark :size="16" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-lg font-bold leading-none tabular-nums text-highlighted">
                  {{ formatUsdc(totals.earned) }}
                </p>
                <p class="mt-0.5 text-[10px] text-dimmed">{{ t('marketplace.store.lifetimeEarned') }}</p>
              </div>
              <span
                v-if="royaltyTotal > 0"
                class="shrink-0 rounded-full bg-elevated px-2 py-0.5 text-[10px] font-semibold tabular-nums text-muted ring-1 ring-inset ring-default"
              >
                +{{ formatUsdc(royaltyTotal) }} {{ t('marketplace.store.royalties').toLowerCase() }}
              </span>
            </div>
            <div class="mt-2.5 grid grid-cols-3 gap-2 text-center">
              <div>
                <p class="text-sm font-semibold tabular-nums text-highlighted">{{ totals.sales }}</p>
                <p class="text-[10px] text-dimmed">{{ t('marketplace.store.sales') }}</p>
              </div>
              <div>
                <p class="text-sm font-semibold tabular-nums text-highlighted">{{ totals.installs }}</p>
                <p class="text-[10px] text-dimmed">{{ t('marketplace.store.installs') }}</p>
              </div>
              <div>
                <p class="text-sm font-semibold tabular-nums text-highlighted">{{ listings.length }}</p>
                <p class="text-[10px] text-dimmed">{{ t('marketplace.store.listings') }}</p>
              </div>
            </div>
          </div>

          <UInput
            v-if="listings.length > 4"
            v-model="query"
            :placeholder="t('marketplace.store.searchListings')"
            icon="i-lucide-search"
            size="xs"
            class="shrink-0"
            :ui="{ base: 'bg-elevated/40' }"
          />

          <div class="min-h-0 flex-1 overflow-y-auto">
            <p v-if="!filteredListings.length" class="px-2 py-8 text-center text-[11px] text-dimmed">
              {{ t('marketplace.store.noMatches') }}
            </p>
            <div class="flex flex-col gap-1.5 pb-2">
              <article
                v-for="(listing, i) in filteredListings"
                :key="listing.assetId"
                class="store-row group cursor-pointer rounded-xl border p-2.5 transition-colors"
                :class="listing.unlisted ? 'store-row--hidden' : ''"
                :style="{ animationDelay: `${Math.min(i, 8) * 40}ms` }"
                role="button"
                tabindex="0"
                :aria-label="t('marketplace.store.openListing')"
                @click="openItem(listing.assetId)"
                @keydown.enter.prevent="openItem(listing.assetId)"
              >
                <div class="flex items-start gap-2.5">
                  <span class="row-ico flex size-8 shrink-0 items-center justify-center rounded-lg">
                    <UIcon :name="ASSET_ICONS[listing.kind]" class="size-3.5" />
                  </span>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <p class="truncate text-xs font-semibold text-highlighted">
                        {{ listing.title || t(`marketplace.kinds.${listing.kind}`) }}
                      </p>
                      <span
                        class="shrink-0 rounded-full px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide"
                        :class="listing.unlisted
                          ? 'bg-warning/10 text-warning'
                          : 'bg-primary/10 text-primary'"
                      >
                        {{ listing.unlisted ? t('marketplace.store.unlisted') : t('marketplace.store.listed') }}
                      </span>
                    </div>
                    <p class="mt-0.5 truncate text-[10px] text-dimmed">
                      v{{ listing.version }} · {{ t(`marketplace.kinds.${listing.kind}`) }}
                      · {{ t('marketplace.store.published', { time: relativeTime(listing.publishedAt) }) }}
                    </p>
                  </div>
                  <span
                    class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums"
                    :class="listing.priceUsdc > 0 ? 'bg-primary/10 text-primary' : 'bg-elevated text-muted'"
                  >
                    {{ listing.priceUsdc > 0 ? formatUsdc(listing.priceUsdc) : t('marketplace.free') }}
                  </span>
                </div>

                <div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] tabular-nums text-dimmed">
                  <span class="inline-flex items-center gap-0.5">
                    <UIcon name="i-lucide-download" class="size-2.5" />
                    {{ t('community.artifact.installs', { n: listing.installCount }) }}
                  </span>
                  <span v-if="listing.salesCount" class="inline-flex items-center gap-0.5">
                    <UIcon name="i-lucide-shopping-bag" class="size-2.5" />
                    {{ t('marketplace.store.soldN', { n: listing.salesCount }) }}
                    · {{ formatUsdc(listing.earnedUsdc) }}
                  </span>
                  <span v-if="listing.royaltyBps > 0" class="inline-flex items-center gap-0.5">
                    <UIcon name="i-lucide-percent" class="size-2.5" />
                    {{ t('marketplace.store.royaltyTerm', { percent: bpsToPercent(listing.royaltyBps) }) }}
                  </span>
                  <span
                    v-if="listing.priceUsdc > 0 && listing.sellerWallet"
                    class="truncate font-mono"
                    :title="listing.sellerWallet"
                  >
                    {{ shortAddress(listing.sellerWallet) }}
                  </span>
                </div>

                <p v-if="listing.unlisted" class="mt-1.5 text-[10px] leading-snug text-warning/80">
                  {{ t('marketplace.store.hiddenHint') }}
                </p>

                <div class="mt-2 flex items-center justify-end gap-1 border-t border-default/60 pt-1.5">
                  <UButton
                    :label="t('marketplace.store.editPrice')"
                    icon="i-lucide-tag"
                    color="neutral"
                    variant="ghost"
                    size="3xs"
                    @click.stop="openEdit(listing)"
                  />
                  <UButton
                    :label="listing.unlisted ? t('marketplace.store.relist') : t('marketplace.store.unlist')"
                    :icon="listing.unlisted ? 'i-lucide-eye' : 'i-lucide-eye-off'"
                    color="neutral"
                    variant="ghost"
                    size="3xs"
                    :loading="busyId === listing.assetId"
                    @click.stop="toggleListed(listing)"
                  />
                </div>
              </article>
            </div>
          </div>
        </template>
      </div>

      <!-- Purchases ------------------------------------------------------------ -->
      <div v-else-if="tab === 'purchases'" class="flex min-h-0 flex-1 flex-col gap-2">
        <MarketplaceEmptyShelf
          v-if="!purchases.length"
          kind="purchases"
          @pick="(next: string) => openMarketplace(next)"
        />

        <template v-else>
          <div class="spent-card shrink-0 rounded-xl border p-3">
            <div class="grid grid-cols-3 gap-2 text-center">
              <div>
                <p class="flex items-center justify-center gap-1 text-sm font-semibold tabular-nums text-highlighted">
                  <UiSolanaMark :size="12" />
                  {{ formatUsdc(purchaseTotals.spent) }}
                </p>
                <p class="text-[10px] text-dimmed">{{ t('marketplace.store.spent') }}</p>
              </div>
              <div>
                <p class="text-sm font-semibold tabular-nums text-highlighted">{{ purchaseTotals.orders }}</p>
                <p class="text-[10px] text-dimmed">{{ t('marketplace.store.orders') }}</p>
              </div>
              <div>
                <p
                  class="text-sm font-semibold tabular-nums"
                  :class="purchaseTotals.pending ? 'text-warning' : 'text-highlighted'"
                >
                  {{ purchaseTotals.pending }}
                </p>
                <p class="text-[10px] text-dimmed">{{ t('marketplace.store.pending') }}</p>
              </div>
            </div>
          </div>

          <UInput
            v-if="purchases.length > 4"
            v-model="query"
            :placeholder="t('marketplace.store.searchPurchases')"
            icon="i-lucide-search"
            size="xs"
            class="shrink-0"
            :ui="{ base: 'bg-elevated/40' }"
          />

          <div class="min-h-0 flex-1 overflow-y-auto">
            <p v-if="!filteredPurchases.length" class="px-2 py-8 text-center text-[11px] text-dimmed">
              {{ t('marketplace.store.noMatches') }}
            </p>
            <div class="flex flex-col gap-1.5 pb-2">
              <article
                v-for="(order, i) in filteredPurchases"
                :key="order.orderId"
                class="store-row group cursor-pointer rounded-xl border p-2.5 transition-colors"
                :style="{ animationDelay: `${Math.min(i, 8) * 40}ms` }"
                role="button"
                tabindex="0"
                :aria-label="t('marketplace.store.openListing')"
                @click="openItem(order.assetId)"
                @keydown.enter.prevent="openItem(order.assetId)"
              >
                <div class="flex items-center gap-2.5">
                  <span class="row-ico flex size-8 shrink-0 items-center justify-center rounded-lg">
                    <UIcon :name="ASSET_ICONS[order.kind]" class="size-3.5" />
                  </span>
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-xs font-semibold text-highlighted">{{ order.title }}</p>
                    <p class="mt-0.5 truncate text-[10px] text-dimmed">
                      <template v-if="order.sellerName">{{ t('marketplace.buy.by', { name: order.sellerName }) }} · </template>
                      {{ t('marketplace.store.bought', {
                        time: relativeTime(order.paidAt || order.createdAt)
                      }) }}
                    </p>
                  </div>
                  <span
                    class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums"
                    :class="order.status === 'paid' ? 'bg-primary/10 text-primary' : 'bg-warning/10 text-warning'"
                  >
                    {{ order.status === 'paid' ? formatUsdc(order.amountUsdc) : t('marketplace.store.pending') }}
                  </span>
                  <UButton
                    v-if="explorer(order.txSignature)"
                    :to="explorer(order.txSignature)!"
                    target="_blank"
                    icon="i-lucide-external-link"
                    color="neutral"
                    variant="ghost"
                    size="3xs"
                    square
                    :aria-label="t('marketplace.buy.viewTx')"
                    @click.stop
                  />
                </div>
              </article>
            </div>
          </div>
        </template>
      </div>

      <!-- Royalties ------------------------------------------------------------ -->
      <div v-else class="flex min-h-0 flex-1 flex-col gap-2">
        <div
          v-if="!royalties.length"
          class="flex flex-col items-center gap-2 px-5 py-10 text-center"
        >
          <span class="row-ico flex size-10 items-center justify-center rounded-xl">
            <UIcon name="i-lucide-percent" class="size-5" />
          </span>
          <h3 class="text-sm font-semibold text-highlighted">{{ t('marketplace.store.royaltiesEmptyTitle') }}</h3>
          <p class="max-w-[18rem] text-[11px] leading-4 text-muted">
            {{ t('marketplace.store.royaltiesEmptyBody') }}
          </p>
        </div>

        <template v-else>
          <div class="earnings-card shrink-0 rounded-xl border p-3">
            <div class="flex items-center gap-2.5">
              <span class="earnings-ico flex size-9 shrink-0 items-center justify-center rounded-lg">
                <UIcon name="i-lucide-percent" class="size-4" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-lg font-bold leading-none tabular-nums text-highlighted">
                  {{ formatUsdc(royaltyTotal) }}
                </p>
                <p class="mt-0.5 text-[10px] text-dimmed">{{ t('marketplace.store.royalties') }}</p>
              </div>
              <span class="text-xs font-semibold tabular-nums text-muted">
                {{ royalties.length }}
              </span>
            </div>
          </div>

          <UInput
            v-if="royalties.length > 4"
            v-model="query"
            :placeholder="t('marketplace.store.searchRoyalties')"
            icon="i-lucide-search"
            size="xs"
            class="shrink-0"
            :ui="{ base: 'bg-elevated/40' }"
          />

          <div class="min-h-0 flex-1 overflow-y-auto">
            <p v-if="!filteredRoyalties.length" class="px-2 py-8 text-center text-[11px] text-dimmed">
              {{ t('marketplace.store.noMatches') }}
            </p>
            <div class="flex flex-col gap-1.5 pb-2">
              <article
                v-for="(row, i) in filteredRoyalties"
                :key="row.orderId"
                class="store-row group cursor-pointer rounded-xl border p-2.5 transition-colors"
                :style="{ animationDelay: `${Math.min(i, 8) * 40}ms` }"
                role="button"
                tabindex="0"
                :aria-label="t('marketplace.store.openListing')"
                @click="openItem(row.assetId)"
                @keydown.enter.prevent="openItem(row.assetId)"
              >
                <div class="flex items-center gap-2.5">
                  <span class="row-ico flex size-8 shrink-0 items-center justify-center rounded-lg">
                    <UIcon :name="ASSET_ICONS[row.kind]" class="size-3.5" />
                  </span>
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-xs font-semibold text-highlighted">{{ row.title }}</p>
                    <p class="mt-0.5 truncate text-[10px] text-dimmed">
                      <template v-if="row.sellerUsername">
                        {{ t('marketplace.store.soldBy', { name: row.sellerUsername }) }} ·
                      </template>
                      {{ bpsToPercent(row.bps) }}%
                      <template v-if="row.depth > 1">
                        · {{ t('marketplace.store.depth', { n: row.depth }) }}
                      </template>
                      <template v-if="row.paidAt">
                        · {{ relativeTime(row.paidAt) }}
                      </template>
                    </p>
                  </div>
                  <span class="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-primary">
                    {{ formatUsdc(row.amountUsdc) }}
                  </span>
                  <UButton
                    v-if="explorer(row.txSignature)"
                    :to="explorer(row.txSignature)!"
                    target="_blank"
                    icon="i-lucide-external-link"
                    color="neutral"
                    variant="ghost"
                    size="3xs"
                    square
                    :aria-label="t('marketplace.buy.viewTx')"
                    @click.stop
                  />
                </div>
              </article>
            </div>
          </div>
        </template>
      </div>

      <!-- Reprice / repoint. The only two columns a published asset may change. -->
      <UiModal
        v-model:open="editOpen"
        :title="t('marketplace.store.editTitle', { name: editing?.title ?? '' })"
        :description="t('marketplace.store.editBody')"
      >
        <template #body>
          <div class="flex flex-col gap-3">
            <div class="flex items-center gap-1.5">
              <UInput
                v-model="priceText"
                size="sm"
                inputmode="decimal"
                class="w-28 shrink-0"
                placeholder="0"
                :color="priceText && nextPrice === null ? 'error' : undefined"
                :aria-label="t('marketplace.publish.priceLabel')"
              >
                <template #trailing>
                  <span class="text-[11px] font-medium text-dimmed">USDC</span>
                </template>
              </UInput>
              <p class="min-w-0 flex-1 text-[11px] leading-4 text-muted">
                {{ (nextPrice ?? 0) > 0 ? t('marketplace.store.willCost', { price: formatUsdc(nextPrice ?? 0) }) : t('marketplace.store.willBeFree') }}
              </p>
            </div>

            <div v-if="(nextPrice ?? 0) > 0" class="flex flex-col gap-1.5">
              <MarketplaceWalletRow
                :label="t('marketplace.publish.payoutLabel')"
                :address="isSolanaAddress(walletText) ? walletText : ''"
                @connected="(address: string) => { walletText = address; manualWallet = false }"
              />
              <button
                type="button"
                class="flex items-center gap-1 self-start text-[11px] font-medium text-muted transition-colors hover:text-highlighted"
                @click="manualWallet = !manualWallet"
              >
                <UIcon
                  :name="manualWallet ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                  class="size-3"
                />
                {{ t('marketplace.wallet.manual') }}
              </button>
              <UInput
                v-if="manualWallet"
                v-model="walletText"
                size="sm"
                class="font-mono"
                :placeholder="t('marketplace.publish.payoutPlaceholder')"
                :color="walletText && !isSolanaAddress(walletText) ? 'error' : undefined"
                :aria-label="t('marketplace.publish.payoutLabel')"
              />
            </div>

            <p class="text-[11px] leading-4 text-dimmed">{{ t('marketplace.store.editNote') }}</p>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton :label="t('common.cancel')" color="neutral" variant="soft" @click="editOpen = false" />
            <UButton
              :label="t('common.save')"
              color="primary"
              :loading="saving"
              :disabled="!editValid"
              @click="saveEdit"
            />
          </div>
        </template>
      </UiModal>
    </div>
  </div>
</template>

<style scoped>
.row-ico,
.earnings-ico {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 24%, transparent);
}

.earnings-card,
.spent-card {
  border-color: color-mix(in oklch, var(--ui-border) 88%, transparent);
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--ui-primary) 8%, transparent), transparent 60%),
    color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
}

.store-row {
  border-color: color-mix(in oklch, var(--ui-border) 88%, transparent);
  background: color-mix(in oklch, var(--ui-bg-elevated) 45%, transparent);
  animation: store-rise 0.4s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.store-row:hover {
  border-color: color-mix(in oklch, var(--ui-primary) 35%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
}

.store-row--hidden {
  opacity: 0.72;
}

@keyframes store-rise {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .store-row {
    animation: none;
  }
}
</style>
