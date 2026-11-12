<script setup lang="ts">
// The money half of publishing: what one install costs, where the money lands, and
// the cut taken when someone sells a remake. Lifted out of ShareAssetModal so the
// widget Sell modal and the multi-kind form show the SAME fields. A price that
// reads one way in one dialog and another way in the other would be worse than none.
//
// It owns presentation only. Validity (can this be published?) stays with the
// dialog that publishes, because only it knows whether a price is being asked for
// at all.
import {
  formatUsdc,
  isSolanaAddress,
  parsePrice,
  shortAddress
} from '~/marketplace/usdc'

const props = defineProps<{
  /** Show the price + payout block. The royalty block shows either way: giving
   *  something away and asking for a share of what is built on it and SOLD is a
   *  coherent position. */
  paid: boolean
}>()

/** Raw text of the price field (parsed by the publishing dialog). */
const priceText = defineModel<string>('price', { required: true })
/** The payout address, connected or typed. */
const walletText = defineModel<string>('wallet', { required: true })
/** Remake royalty, as a whole percentage. */
const royaltyPercent = defineModel<number>('royalty', { required: true })

const { t } = useI18n({ useScope: 'global' })
const seller = useSellerSetup()

/** One-tap prices: most listings are one of these. */
const PRICE_PRESETS = [5, 10, 20, 50]
const ROYALTY_PRESETS = [0, 5, 10, 20, 30] as const

/** Typing an address is the ESCAPE HATCH, not the path. Connecting is one click and
 *  cannot produce a typo that sends every future sale into the void, so the field
 *  stays folded away until someone says they want a different wallet. Local: the
 *  host remounts this per dialog session, which is what resets it. */
const manualWallet = ref(false)

const price = computed(() => parsePrice(priceText.value))
const priceValid = computed(() => price.value !== null && price.value > 0)
const payoutValid = computed(() => isSolanaAddress(walletText.value))
const needsSellerSetup = computed(() => props.paid && !seller.accepted.value)

const priceHint = computed(() =>
  price.value && price.value > 0
    ? t('marketplace.publish.priceHint', { price: formatUsdc(price.value) })
    : t('marketplace.publish.pricePlaceholderHint')
)

/** A wallet was just connected from the row: adopt it outright. The author asked
 *  for THIS wallet by connecting it, so it wins over whatever was prefilled, and
 *  the hand-typed field folds away again, having been made unnecessary. */
function onWalletConnected(address: string) {
  walletText.value = address
  manualWallet.value = false
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div v-if="props.paid" class="flex flex-col gap-2.5 rounded-lg border border-default p-2.5">
      <!-- Selling is a signed agreement, once. Until it is, the price controls
           stay visible but publishing is held. -->
      <div
        v-if="needsSellerSetup"
        class="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5"
      >
        <UIcon name="i-lucide-pen-line" class="mt-0.5 size-4 shrink-0 text-primary" />
        <div class="min-w-0 flex-1">
          <p class="text-[12px] font-medium text-highlighted">{{ t('marketplace.seller.needed') }}</p>
          <p class="text-[11px] leading-4 text-muted">{{ t('marketplace.seller.neededHint') }}</p>
        </div>
        <UButton
          :label="t('marketplace.seller.setUp')"
          color="primary"
          variant="soft"
          size="3xs"
          class="shrink-0"
          @click="seller.openSetup()"
        />
      </div>

      <!-- Which money, on which chain. Named in words everywhere else; the mark is
           what makes it register before it is read. -->
      <div class="flex items-center gap-1.5 text-[11px] font-medium text-dimmed">
        <UiSolanaMark :size="13" />
        <span>{{ t('marketplace.wallet.network') }}</span>
      </div>

      <div class="flex items-center gap-1.5">
        <UInput
          v-model="priceText"
          size="sm"
          type="text"
          inputmode="decimal"
          class="w-28 shrink-0"
          :placeholder="'20'"
          :color="priceText && !priceValid ? 'error' : undefined"
          :aria-label="t('marketplace.publish.priceLabel')"
        >
          <template #trailing>
            <span class="text-[11px] font-medium text-dimmed">USDC</span>
          </template>
        </UInput>
        <button
          v-for="preset in PRICE_PRESETS"
          :key="preset"
          type="button"
          class="h-7 rounded-full px-2.5 text-[11px] font-medium tabular-nums transition-colors"
          :class="price === preset
            ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
            : 'bg-elevated/50 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'"
          @click="priceText = String(preset)"
        >{{ preset }}</button>
      </div>
      <p class="text-[11px] leading-4 text-muted">{{ priceHint }}</p>
      <!-- The DAO fee (0180) is a surcharge the BUYER pays to the treasury, never a
           cut of this price. Said here so "no platform cut" above stays true and
           the checkout total is not a surprise to the seller either. -->
      <p class="flex items-start gap-1.5 text-[11px] leading-4 text-dimmed">
        <UIcon name="i-lucide-landmark" class="mt-px size-3.5 shrink-0" />
        {{ t('marketplace.publish.sell.daoFee') }}
      </p>

      <!-- Where the money lands. A price without this is refused server-side, so it
           is part of setting a price rather than a separate errand, and it is one
           click, because an address nobody has to retype is an address nobody can
           mistype. -->
      <div class="flex flex-col gap-1.5 border-t border-default pt-2.5">
        <MarketplaceWalletRow
          :label="t('marketplace.publish.payoutLabel')"
          :address="payoutValid ? walletText : ''"
          @connected="onWalletConnected"
        />

        <!-- The escape hatch, folded away: a wallet that should be paid but can't be
             connected from this browser (a hardware wallet, someone else's, a
             treasury). -->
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
        <template v-if="manualWallet">
          <UInput
            v-model="walletText"
            size="sm"
            class="font-mono"
            :placeholder="t('marketplace.publish.payoutPlaceholder')"
            :color="walletText && !payoutValid ? 'error' : undefined"
            :aria-label="t('marketplace.publish.payoutLabel')"
          />
          <p class="text-[11px] leading-4 text-dimmed">{{ t('marketplace.wallet.manualHint') }}</p>
        </template>

        <p
          v-if="walletText && !payoutValid"
          class="text-[11px] leading-4 text-error"
        >{{ t('marketplace.publish.payoutInvalid') }}</p>
        <p v-else-if="payoutValid" class="text-[11px] leading-4 text-dimmed">
          {{ t('marketplace.publish.payoutReady', { address: shortAddress(walletText) }) }}
        </p>
      </div>
    </div>

    <!-- The cut you take when someone SELLS a remake of this. Not conditional on
         charging for this one (see `paid`). -->
    <div class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
      <div class="flex items-center justify-between gap-2">
        <p class="text-[12px] font-medium text-highlighted">{{ t('marketplace.publish.royalty.title') }}</p>
        <span class="text-[12px] font-semibold tabular-nums text-highlighted">{{ royaltyPercent }}%</span>
      </div>
      <div class="flex items-center gap-1.5">
        <button
          v-for="preset in ROYALTY_PRESETS"
          :key="preset"
          type="button"
          class="h-7 flex-1 rounded-full px-2 text-[11px] font-medium tabular-nums transition-colors"
          :class="royaltyPercent === preset
            ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
            : 'bg-elevated/50 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'"
          :aria-label="t('marketplace.publish.royalty.preset', { percent: preset })"
          @click="royaltyPercent = preset"
        >{{ preset }}%</button>
      </div>
      <p class="text-[11px] leading-4 text-muted">
        {{ royaltyPercent > 0
          ? t('marketplace.publish.royalty.hint', { percent: royaltyPercent })
          : t('marketplace.publish.royalty.noneHint') }}
      </p>
      <p v-if="royaltyPercent > 0" class="flex items-start gap-1.5 text-[11px] leading-4 text-dimmed">
        <UIcon name="i-lucide-lock" class="mt-px size-3.5 shrink-0" />
        {{ t('marketplace.publish.royalty.frozen') }}
      </p>
    </div>
  </div>
</template>
