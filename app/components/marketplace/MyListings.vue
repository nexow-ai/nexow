<script setup lang="ts">
// The seller's side of the marketplace: what you have listed, what it has earned,
// and what you have bought.
//
// It exists because publishing without this is a one-way door — you press Share and
// then have no idea whether anyone installed it, whether the price is right, or
// where the money went. Two tabs, both read-only except for the one control that
// matters after publishing: reprice / unlist.
import { bpsToPercent, formatUsdc, explorerTxUrl, isSolanaAddress, parsePrice, shortAddress } from '~/marketplace/usdc'
import { ASSET_ICONS } from '~/marketplace/assetTypes'
import type { MyListing, MyPurchase, RoyaltyReceipt } from '~/composables/marketplace/useMarketplaceAssets'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { myListings, myPurchases, myRoyalties, updateListing } = useMarketplaceAssets()
const wallet = useSolanaWallet()
// The purchases tab's empty state sends people back to a shelf — the catalogue is
// this component's parent, so the request travels through the panel's tab state.
const { openMarketplace } = useMarketplacePanel()

const tab = ref<'listings' | 'purchases'>('listings')
const listings = ref<MyListing[]>([])
const purchases = ref<MyPurchase[]>([])
/** Royalty income: sales of OTHER people's remakes of this author's work. It belongs
 *  on this screen because it is money they earned, but not to any listing they own —
 *  which is exactly why it would otherwise be invisible. */
const royalties = ref<RoyaltyReceipt[]>([])
const royaltyTotal = ref(0)
const loading = ref(true)

async function load() {
  loading.value = true
  try {
    const [l, p, r] = await Promise.all([myListings(), myPurchases(), myRoyalties()])
    listings.value = l
    purchases.value = p
    royalties.value = r.rows
    // From its own query, not summed from the (capped) list above.
    royaltyTotal.value = r.total
  } finally {
    loading.value = false
  }
}
onMounted(() => {
  void load()
  void wallet.loadChain()
})

const tabItems = computed(() => [
  { value: 'listings', label: t('marketplace.mine.listings'), icon: 'i-lucide-store' },
  { value: 'purchases', label: t('marketplace.mine.purchases'), icon: 'i-lucide-receipt' }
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
    notify({ level: 'error', title: t('marketplace.mine.saveFailed') })
    return
  }
  editOpen.value = false
  await load()
  notify({ level: 'success', title: t('marketplace.mine.saved') })
}

async function toggleListed(listing: MyListing) {
  const ok = await updateListing(listing.assetId, { unlisted: !listing.unlisted })
  if (ok) await load()
  else notify({ level: 'error', title: t('marketplace.mine.saveFailed') })
}

function explorer(signature: string | null): string | null {
  return signature ? explorerTxUrl(signature, wallet.chain.value.cluster) : null
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2 p-2">
    <UiSegmentedControl v-model="tab" :items="tabItems" fill size="xs" class="shrink-0" />

    <div v-if="loading" class="flex justify-center py-8">
      <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
    </div>

    <!-- Listings ------------------------------------------------------------- -->
    <div v-else-if="tab === 'listings'" class="flex min-h-0 flex-1 flex-col gap-2">
      <!-- Nothing published yet: the same animated empty shelf the catalogue uses,
           wearing the seller's own art and pointing at the library. -->
      <MarketplaceEmptyShelf v-if="!listings.length" kind="listings" />

      <template v-else>
        <!-- Lifetime totals. -->
        <div class="grid shrink-0 gap-1.5" :class="royaltyTotal > 0 ? 'grid-cols-4' : 'grid-cols-3'">
          <div class="rounded-lg border border-default bg-elevated/40 p-2 text-center">
            <p class="flex items-center justify-center gap-1 text-sm font-semibold tabular-nums text-highlighted">
              <UiSolanaMark :size="13" />
              {{ formatUsdc(totals.earned) }}
            </p>
            <p class="text-[10px] uppercase tracking-wide text-dimmed">{{ t('marketplace.mine.earned') }}</p>
          </div>
          <div class="rounded-lg border border-default bg-elevated/40 p-2 text-center">
            <p class="text-sm font-semibold tabular-nums text-highlighted">{{ totals.sales }}</p>
            <p class="text-[10px] uppercase tracking-wide text-dimmed">{{ t('marketplace.mine.sales') }}</p>
          </div>
          <div class="rounded-lg border border-default bg-elevated/40 p-2 text-center">
            <p class="text-sm font-semibold tabular-nums text-highlighted">{{ totals.installs }}</p>
            <p class="text-[10px] uppercase tracking-wide text-dimmed">{{ t('marketplace.mine.installs') }}</p>
          </div>
          <!-- Income from OTHER people's remakes. Shown only once there is some,
               because a permanent 0 next to your sales reads as a failure rather
               than as a feature you have not used yet. -->
          <div v-if="royaltyTotal > 0" class="rounded-lg border border-default bg-elevated/40 p-2 text-center">
            <p class="flex items-center justify-center gap-1 text-sm font-semibold tabular-nums text-highlighted">
              <UIcon name="i-lucide-percent" class="size-3 text-muted" />
              {{ formatUsdc(royaltyTotal) }}
            </p>
            <p class="text-[10px] uppercase tracking-wide text-dimmed">{{ t('marketplace.mine.royalties') }}</p>
          </div>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto">
          <div class="flex flex-col gap-1.5 pb-2">
            <div
              v-for="listing in listings"
              :key="listing.assetId"
              class="rounded-lg border border-default p-2"
              :class="listing.unlisted ? 'opacity-60' : ''"
            >
              <div class="flex items-start gap-2">
                <UIcon :name="ASSET_ICONS[listing.kind]" class="mt-0.5 size-4 shrink-0 text-muted" />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-xs font-semibold text-highlighted">
                    {{ listing.title || t(`marketplace.kinds.${listing.kind}`) }}
                  </p>
                  <p class="truncate text-[10px] text-dimmed">
                    v{{ listing.version }} · {{ t(`marketplace.kinds.${listing.kind}`) }}
                    <template v-if="listing.unlisted"> · {{ t('marketplace.mine.unlisted') }}</template>
                  </p>
                </div>
                <span
                  class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums"
                  :class="listing.priceUsdc > 0 ? 'bg-primary/10 text-primary' : 'bg-elevated text-muted'"
                >
                  {{ listing.priceUsdc > 0 ? formatUsdc(listing.priceUsdc) : t('marketplace.free') }}
                </span>
              </div>

              <div class="mt-1.5 flex items-center gap-2 text-[10px] tabular-nums text-dimmed">
                <span>{{ t('community.artifact.installs', { n: listing.installCount }) }}</span>
                <span v-if="listing.salesCount">
                  · {{ t('marketplace.mine.soldN', { n: listing.salesCount }) }} · {{ formatUsdc(listing.earnedUsdc) }}
                </span>
                <span v-if="listing.royaltyBps > 0">
                  · {{ t('marketplace.mine.royaltyTerm', { percent: bpsToPercent(listing.royaltyBps) }) }}
                </span>
                <span v-if="listing.priceUsdc > 0 && listing.sellerWallet" class="truncate font-mono">
                  · {{ shortAddress(listing.sellerWallet) }}
                </span>
                <div class="ml-auto flex shrink-0 items-center gap-1">
                  <UButton
                    :label="t('marketplace.mine.editPrice')"
                    icon="i-lucide-tag"
                    color="neutral"
                    variant="ghost"
                    size="3xs"
                    @click="openEdit(listing)"
                  />
                  <UButton
                    :label="listing.unlisted ? t('marketplace.mine.relist') : t('marketplace.mine.unlist')"
                    :icon="listing.unlisted ? 'i-lucide-eye' : 'i-lucide-eye-off'"
                    color="neutral"
                    variant="ghost"
                    size="3xs"
                    @click="toggleListed(listing)"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- Purchases ------------------------------------------------------------ -->
    <div v-else class="min-h-0 flex-1 overflow-y-auto">
      <!-- Nothing bought yet. Its one action is the opposite of the listings tab's:
           back to the shelves, since you fill this one by buying. -->
      <MarketplaceEmptyShelf
        v-if="!purchases.length"
        kind="purchases"
        @pick="(next: string) => openMarketplace(next)"
      />
      <div v-else class="flex flex-col gap-1.5 pb-2">
        <div
          v-for="order in purchases"
          :key="order.orderId"
          class="flex items-center gap-2 rounded-lg border border-default p-2"
        >
          <UIcon :name="ASSET_ICONS[order.kind]" class="size-4 shrink-0 text-muted" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-xs font-medium text-highlighted">{{ order.title }}</p>
            <p class="truncate text-[10px] text-dimmed">
              {{ order.sellerName ? t('marketplace.buy.by', { name: order.sellerName }) : '' }}
              <template v-if="order.paidAt"> · {{ new Date(order.paidAt).toLocaleDateString() }}</template>
            </p>
          </div>
          <span
            class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums"
            :class="order.status === 'paid' ? 'bg-primary/10 text-primary' : 'bg-warning/10 text-warning'"
          >
            {{ order.status === 'paid' ? formatUsdc(order.amountUsdc) : t('marketplace.mine.pending') }}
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
          />
        </div>
      </div>
    </div>

    <!-- Reprice / repoint. The only two columns a published asset may change. -->
    <UiModal
      v-model:open="editOpen"
      :title="t('marketplace.mine.editTitle', { name: editing?.title ?? '' })"
      :description="t('marketplace.mine.editBody')"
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
              {{ (nextPrice ?? 0) > 0 ? t('marketplace.mine.willCost', { price: formatUsdc(nextPrice ?? 0) }) : t('marketplace.mine.willBeFree') }}
            </p>
          </div>

          <div v-if="(nextPrice ?? 0) > 0" class="flex flex-col gap-1.5">
            <!-- Same one-click control as the share dialog, so repointing a listing
                 is the same act as pricing one — and works on a phone. -->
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

          <p class="text-[11px] leading-4 text-dimmed">{{ t('marketplace.mine.editNote') }}</p>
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
</template>
