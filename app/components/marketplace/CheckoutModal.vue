<script setup lang="ts">
// Buying a listing, as four honest states: what it costs → pay → confirming →
// installed. Nothing else fits in this dialog, because a payment dialog that also
// tries to sell you something is a payment dialog people abandon.
//
// The rules it exists to make visible:
//
//   * the money goes straight from your wallet to the author — no escrow, no cut
//   * the amount and the payee come from the server's quote, never from this page
//   * once your wallet signs, the purchase is SAFE: the signature is on disk, and
//     an interrupted confirmation resumes rather than asking for money again
//
// That last one is why the "verifying" state never shows a cancel: there is nothing
// to cancel — the payment already happened, and closing simply parks it.
//
// On a phone, "connect a wallet" cannot mean "install an extension" — no phone
// browser has one. The wallet row and the primary button both know that, and offer
// the hand-off into Phantom's own browser instead, which is a place where the rest
// of this dialog works exactly as written.
import { bpsToPercent, formatUsdc, explorerTxUrl, shortAddress } from '~/marketplace/usdc'
import { ASSET_ICONS, type AssetKind } from '~/marketplace/assetTypes'

const props = defineProps<{
  open: boolean
  /** The listing being bought. */
  assetId: string | null
  kind: AssetKind
  title: string
  /** Author's display name, for "you're paying …". */
  seller: string
  priceUsdc: number
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  /** Payment settled — the caller installs and refreshes its card. */
  purchased: [assetId: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const wallet = useSolanaWallet()
const checkout = useMarketplaceCheckout()

const { step, quote, error, signature, busy, paidButUnverified } = checkout

/** The price to show: the server's quote once we have one, the card's until then. */
const price = computed(() => quote.value?.amountUsdc ?? props.priceUsdc)

/** Upstream authors this sale owes a royalty to. Empty for an original listing — and
 *  the breakdown stays hidden then, because "100% goes to the seller" is exactly what
 *  the line above it already says. */
const royaltyLegs = computed(() => (quote.value?.payouts ?? []).filter((leg) => leg.kind === 'royalty'))

/** The marketplace fee the DAO voted for (0180) — a surcharge to the on-chain
 *  treasury ON TOP of the price; the seller still receives the full listed price. */
const daoLeg = computed(() => (quote.value?.payouts ?? []).find((leg) => leg.kind === 'dao') ?? null)

/** What the buyer actually spends: the price plus the DAO fee, if any. */
const total = computed(() => Math.round((price.value + (daoLeg.value?.amountUsdc ?? 0)) * 100) / 100)

const legRank = (kind: string) => (kind === 'seller' ? 0 : kind === 'royalty' ? 1 : 2)

/** Seller first, then each royalty by how close it is in the lineage, then the DAO
 *  fee — the same order the transaction pays them in. */
const splitRows = computed(() =>
  [...(quote.value?.payouts ?? [])].sort(
    (a, b) => legRank(a.kind) - legRank(b.kind) || a.depth - b.depth
  )
)

watch(
  // The asset id is watched alongside `open` because it can arrive AFTER the dialog
  // does. A phone coming back from the Phantom app reopens the checkout on a cold
  // load, while the listing behind it is still being fetched — waiting only on
  // `open` there means the order is never quoted, and a payment that already
  // happened never gets settled.
  () => [props.open, props.assetId] as const,
  async ([open, assetId], previous) => {
    if (!open) {
      checkout.reset()
      return
    }
    // Reopening with the same asset must not re-quote over a purchase in flight.
    if (previous?.[0] && previous[1] === assetId) return
    void wallet.restore()
    await wallet.loadChain()
    if (assetId) await checkout.start(assetId)
  },
  { immediate: true }
)

// A settled payment ends the dialog: install, then close on the caller's terms.
watch(step, (value) => {
  if (value === 'done' && props.assetId) emit('purchased', props.assetId)
})

const explorer = computed(() =>
  signature.value ? explorerTxUrl(signature.value, wallet.chain.value.cluster) : null
)

/**
 * Can this browser actually move money?
 *
 * True with a provider to call, and true on a phone that can reach the Phantom app —
 * the payment leaves through the address bar there rather than through a function
 * call, but it is a payment either way. Gating on `installed` alone is what used to
 * leave every phone looking at a permanently disabled Pay button.
 */
const canPay = computed(() => wallet.installed.value || wallet.canLink.value)

/** Which line the progress rail highlights. */
const stage = computed<'connect' | 'pay' | 'verify' | 'done'>(() => {
  if (step.value === 'done') return 'done'
  if (step.value === 'verifying' || paidButUnverified.value) return 'verify'
  if (wallet.connected.value) return 'pay'
  return 'connect'
})

const STAGES = [
  { key: 'connect', icon: 'i-lucide-wallet' },
  { key: 'pay', icon: 'i-lucide-coins' },
  { key: 'verify', icon: 'i-lucide-shield-check' },
  { key: 'done', icon: 'i-lucide-check' }
] as const

const stageIndex = computed(() => STAGES.findIndex((s) => s.key === stage.value))

/** Errors that mean "your money is fine, try the last step again". */
const RETRYABLE = new Set(['stillPending', 'verifyFailed', 'notFound'])
/** The server looked at the signed payment and refused it for good (wrong amount, a test
 *  network, a reused signature...). Finishing again can only be refused again, so neither
 *  the "your money is safe, finish the purchase" banner nor the button may show. */
const settleRefused = computed(
  () => !!signature.value && step.value === 'error' && !!error.value && !RETRYABLE.has(error.value)
)
const canRetryVerify = computed(() => !!signature.value && step.value === 'error' && !settleRefused.value)

const errorText = computed(() =>
  error.value ? t(`marketplace.buy.errors.${error.value}`, t('marketplace.buy.errors.failed')) : ''
)
const errorIsSoft = computed(() => !!error.value && RETRYABLE.has(error.value))

function close() {
  emit('update:open', false)
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('marketplace.buy.title')"
    :dismissible="!busy"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <!-- What you are buying, and from whom. -->
        <div class="flex items-center gap-2.5 rounded-lg border border-default bg-elevated/40 p-3">
          <span class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <UIcon :name="ASSET_ICONS[props.kind]" class="size-5 text-primary" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-[13px] font-semibold text-highlighted">{{ props.title }}</p>
            <p class="truncate text-[11px] text-muted">
              {{ t(`marketplace.kinds.${props.kind}`) }}
              <template v-if="props.seller"> · {{ t('marketplace.buy.by', { name: props.seller }) }}</template>
            </p>
          </div>
          <div class="shrink-0 text-right">
            <p class="text-base font-semibold tabular-nums text-highlighted">{{ formatUsdc(price) }}</p>
            <p class="flex items-center justify-end gap-1 text-[10px] uppercase tracking-wide text-dimmed">
              <UiSolanaMark :size="11" />
              {{ wallet.chain.value.cluster === 'devnet' ? 'devnet' : 'solana' }}
            </p>
          </div>
        </div>

        <!-- Progress rail: four steps, so nobody wonders how long this goes on. -->
        <div class="flex items-center gap-1">
          <template v-for="(s, i) in STAGES" :key="s.key">
            <div
              class="flex items-center gap-1.5 rounded-full px-2 py-1 text-[11px] font-medium transition-colors"
              :class="i < stageIndex
                ? 'bg-primary/10 text-primary'
                : i === stageIndex
                  ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
                  : 'text-dimmed'"
            >
              <UIcon
                :name="i < stageIndex ? 'i-lucide-check' : s.icon"
                class="size-3 shrink-0"
                :class="i === stageIndex && busy ? 'animate-pulse' : ''"
              />
              <span class="hidden sm:inline">{{ t(`marketplace.buy.stage.${s.key}`) }}</span>
            </div>
            <span v-if="i < STAGES.length - 1" class="h-px flex-1 bg-default" />
          </template>
        </div>

        <!-- Done. -->
        <div
          v-if="step === 'done'"
          class="flex flex-col items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 p-4 text-center"
        >
          <UIcon name="i-lucide-party-popper" class="size-7 text-primary" />
          <p class="text-[13px] font-semibold text-highlighted">{{ t('marketplace.buy.doneTitle') }}</p>
          <p class="text-[11px] leading-4 text-muted">{{ t('marketplace.buy.doneBody', { title: props.title }) }}</p>
          <UButton
            v-if="explorer"
            :to="explorer"
            target="_blank"
            :label="t('marketplace.buy.viewTx')"
            icon="i-lucide-external-link"
            color="neutral"
            variant="ghost"
            size="3xs"
          />
        </div>

        <template v-else>
          <!-- The wallet, in one row that knows every state a buyer can be in —
               including the one this dialog used to dead-end on: a phone, where
               there is no extension to install and the way forward is Phantom's own
               browser. -->
          <MarketplaceWalletRow
            :label="t('marketplace.buy.payingFrom')"
            :disabled="busy"
            :allow-change="!busy && !paidButUnverified"
          />

          <!-- Where the money goes. Stated plainly, because that is the product
               promise: creator-to-creator, nothing in between. -->
          <div v-if="quote" class="flex items-start gap-2 rounded-lg border border-default bg-elevated/30 p-2.5">
            <UIcon name="i-lucide-arrow-right-left" class="mt-0.5 size-4 shrink-0 text-muted" />
            <div class="min-w-0 flex-1 text-[11px] leading-4 text-muted">
              <p>
                {{ t('marketplace.buy.directPay', {
                  price: formatUsdc(price),
                  address: shortAddress(quote.sellerWallet, 6, 6)
                }) }}
              </p>
              <p class="text-dimmed">{{ t('marketplace.buy.noFees') }}</p>
            </div>
          </div>

          <!-- THE SPLIT. Shown only when this sale actually pays more than one person:
               a remake owes its upstream authors a royalty, and it is paid out of the
               same price in the same transaction. The buyer is not paying extra — they
               are paying the quoted price — but they are signing a transfer to people
               they did not pick, and a payment should never name recipients only in a
               wallet popup. -->
          <div v-if="royaltyLegs.length || daoLeg" class="flex flex-col gap-1.5 rounded-lg border border-default p-2.5">
            <p class="text-[11px] font-medium text-highlighted">{{ t('marketplace.buy.split.title') }}</p>
            <div
              v-for="(leg, i) in splitRows"
              :key="`${leg.wallet}-${i}`"
              class="flex items-baseline justify-between gap-2 text-[11px] leading-4"
            >
              <span class="min-w-0 truncate text-muted">
                {{ leg.kind === 'seller'
                  ? t('marketplace.buy.split.seller', { name: leg.username || shortAddress(leg.wallet, 4, 4) })
                  : leg.kind === 'dao'
                    ? t('marketplace.buy.split.dao', { percent: bpsToPercent(leg.bps) })
                    : t('marketplace.buy.split.royalty', {
                      name: leg.username || shortAddress(leg.wallet, 4, 4),
                      percent: bpsToPercent(leg.bps)
                    }) }}
              </span>
              <span class="shrink-0 tabular-nums text-highlighted">{{ formatUsdc(leg.amountUsdc) }}</span>
            </div>
            <div v-if="daoLeg" class="flex items-baseline justify-between gap-2 border-t border-default pt-1.5 text-[11px] font-medium leading-4">
              <span class="text-highlighted">{{ t('marketplace.buy.split.total') }}</span>
              <span class="shrink-0 tabular-nums text-highlighted">{{ formatUsdc(total) }}</span>
            </div>
            <p class="text-[11px] leading-4 text-dimmed">
              {{ daoLeg ? t('marketplace.buy.split.oneTransactionDao') : t('marketplace.buy.split.oneTransaction') }}
            </p>
          </div>

          <!-- Paid but not settled: reassurance plus the one useful button. -->
          <div
            v-if="paidButUnverified && step !== 'verifying' && !settleRefused"
            class="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5"
          >
            <UIcon name="i-lucide-clock" class="mt-0.5 size-4 shrink-0 text-warning" />
            <div class="min-w-0 flex-1 text-[11px] leading-4 text-warning">
              <p class="font-medium">{{ t('marketplace.buy.paidTitle') }}</p>
              <p>{{ t('marketplace.buy.paidBody') }}</p>
            </div>
          </div>

          <p v-if="step === 'verifying'" class="text-center text-[11px] text-muted">
            {{ t('marketplace.buy.verifying') }}
          </p>

          <p
            v-if="errorText"
            class="rounded-lg px-2.5 py-2 text-[11px] leading-4"
            :class="errorIsSoft ? 'bg-warning/10 text-warning' : 'bg-error/10 text-error'"
          >
            {{ errorText }}
          </p>
        </template>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton
          v-if="step === 'done'"
          :label="t('common.close')"
          color="primary"
          @click="close"
        />
        <template v-else>
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="soft"
            :disabled="busy"
            @click="close"
          />
          <UButton
            v-if="canRetryVerify"
            :label="t('marketplace.buy.finish')"
            icon="i-lucide-refresh-cw"
            color="primary"
            :loading="busy"
            @click="checkout.settle()"
          />
          <!-- Nothing can sign here and nothing can be reached that would, so Pay
               would be permanently disabled. Offer the thing that changes that
               instead: the extension on a desktop, the Phantom app on a phone —
               never an install link a phone browser could not use. -->
          <MarketplaceWalletButton
            v-else-if="!canPay"
            size="md"
            variant="solid"
            :allow-change="false"
          />
          <UButton
            v-else
            :label="t('marketplace.buy.pay', { price: formatUsdc(price) })"
            icon="i-lucide-coins"
            color="primary"
            :loading="busy"
            :disabled="!quote || paidButUnverified"
            @click="checkout.pay()"
          />
        </template>
      </div>
    </template>
  </UiModal>
</template>
