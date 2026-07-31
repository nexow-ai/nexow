<script setup lang="ts">
// "You paid for this — finish it."
//
// The marketplace's one unbreakable promise is that nobody pays and gets nothing, and
// the machinery for it was already right: a signature is written to disk the instant
// the wallet returns it, and reopening that listing re-quotes the same order, finds
// the receipt and settles. But NOTHING SURFACED IT. Recovering a stranded payment
// meant knowing to go back to the exact listing you were on — which is a fine plan
// for the person who wrote the code and no plan at all for a buyer.
//
// Mobile is why this stopped being theoretical. A deep-link payment leaves the
// browser for the Phantom app and comes back on a cold load; anything that interrupts
// that — killing the tab, a redirect that lands somewhere unexpected, approving and
// then wandering off — leaves money spent and no thread back to it.
//
// So the marketplace names it, at the top, until it is settled. One tap reopens the
// listing, which reopens the checkout, which finishes the purchase. Receipts expire
// on their own after 30 days (see receipts.ts), so this cannot become permanent
// furniture.
import { shortAddress } from '~/marketplace/usdc'

const { t } = useI18n({ useScope: 'global' })
const checkout = useMarketplaceCheckout()
const { openMarketItem } = useMarketplacePanel()

const pending = ref<ReturnType<typeof checkout.resumable>>([])

/** Re-read on mount and whenever a purchase settles — the row must disappear the
 *  moment its money is accounted for, not on the next reload. */
function refresh() {
  pending.value = checkout.resumable()
}

onMounted(refresh)
watch(checkout.step, (step) => {
  if (step === 'done' || step === 'idle') refresh()
})

function finish(assetId: string) {
  if (!assetId) return
  openMarketItem(assetId)
}
</script>

<template>
  <div v-if="pending.length" class="mb-2 flex shrink-0 flex-col gap-1.5">
    <div
      v-for="receipt in pending"
      :key="receipt.orderId"
      class="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5"
    >
      <UIcon name="i-lucide-clock" class="size-4 shrink-0 text-warning" />
      <div class="min-w-0 flex-1">
        <p class="truncate text-[12px] font-medium text-warning">
          {{ t('marketplace.pending.title', { title: receipt.title || t('marketplace.pending.unnamed') }) }}
        </p>
        <p class="truncate text-[11px] leading-4 text-warning/80">
          {{ t('marketplace.pending.body', { signature: shortAddress(receipt.signature, 6, 6) }) }}
        </p>
      </div>
      <UButton
        :label="t('marketplace.buy.finish')"
        color="warning"
        variant="soft"
        size="xs"
        class="shrink-0"
        :disabled="!receipt.assetId"
        @click="finish(receipt.assetId)"
      />
    </div>
  </div>
</template>
