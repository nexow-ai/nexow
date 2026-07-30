<script setup lang="ts">
// The wallet, as one row: whose it is, what it is for, and the single control that
// changes that.
//
// Four surfaces need exactly this — the checkout ("paying from"), the seller terms
// ("payout wallet"), the share dialog ("paid to") and the reprice dialog — and each
// had grown its own copy. They had drifted in the way copies do, and every copy had
// inherited the same two faults: a wallet that had gone away in Phantom still showed
// as connected, and on a phone they all offered an install link that leads nowhere.
// Fixing that in four places is how it breaks again in six months.
//
// The row states its own consequence rather than leaving the caller to caption it:
// what the address does here (`label`), why connecting is safe (nothing but a public
// key is read), and — when there is no provider — what the button is about to do.
import { explorerAddressUrl, shortAddress } from '~/marketplace/usdc'

const props = withDefaults(defineProps<{
  /** What this wallet is FOR, in the caller's words: "Paying from", "Paid to". */
  label: string
  /**
   * The address to SHOW, when that isn't simply the connected one.
   *
   * A payout address can outlive a session — a previous listing recorded one, or the
   * author typed a different one on purpose — and the row has to name the address
   * that will actually be paid rather than whichever wallet happens to be open.
   * Omitted (the checkout, the terms) it is the connected wallet.
   */
  address?: string | null
  /** A line under the row. Defaults to the state-appropriate explanation. */
  hint?: string
  /** How much of the address to keep either side of the ellipsis. */
  lead?: number
  tail?: number
  allowChange?: boolean
  /** Suppress the default hint entirely, for a dense host. */
  quiet?: boolean
  disabled?: boolean
}>(), {
  address: undefined,
  hint: undefined,
  lead: 6,
  tail: 6,
  allowChange: true,
  quiet: false,
  disabled: false
})

const emit = defineEmits<{ connected: [address: string] }>()

const { t } = useI18n({ useScope: 'global' })
const wallet = useSolanaWallet()

// Silent — never opens Phantom's popup for someone who only came to read. Also
// settles `installed`, which on a phone in Phantom's own browser can be false for a
// beat after the page paints.
//
// The error is cleared first because it is app-wide: a popup someone dismissed while
// buying has nothing to say to them an hour later when they open the share dialog.
onMounted(() => {
  wallet.error.value = null
  void wallet.restore()
})

/** What the row names: the caller's address when it has one, else the connected
 *  wallet. Empty means nothing is set up yet, whichever way it got there. */
const shown = computed(() => (props.address ?? wallet.address.value ?? '').trim())

/**
 * The line under the row. Each state has exactly one useful thing to say, and the
 * mobile one is load-bearing: "Open in Phantom" is a surprising button, and someone
 * about to be moved into a different browser deserves to be told that is what
 * happens before it does.
 */
const hint = computed(() => {
  if (props.hint) return props.hint
  if (props.quiet || shown.value) return ''
  if (wallet.installed.value) return t('marketplace.wallet.connectHint')
  return wallet.canLink.value
    ? t('marketplace.wallet.linkHint')
    : t('marketplace.wallet.installHint')
})

const explorer = computed(() =>
  shown.value ? explorerAddressUrl(shown.value, wallet.chain.value.cluster) : null
)

/**
 * Where the connect control goes.
 *
 * With an address to name, the row is INFORMATION and the control is a quiet
 * "Change" beside it. With no address, the row is a REQUEST — nothing below it can
 * be completed until a wallet is attached — so the button becomes the row's own
 * full-width line instead of a 90px chip squeezed against the right edge, where it
 * competed with the label for the last of the space and lost on a narrow panel.
 */
const asksForWallet = computed(() => !shown.value && !wallet.connected.value)

/** Connect failures that are worth a line. A cancelled popup is a normal outcome and
 *  the button is right there, so it says so quietly rather than in red. */
const errorText = computed(() =>
  wallet.error.value
    ? t(`marketplace.wallet.errors.${wallet.error.value}`, t('marketplace.wallet.errors.failed'))
    : ''
)
</script>

<template>
  <div
    class="flex flex-col gap-2 rounded-xl border p-3 transition-colors"
    :class="asksForWallet ? 'border-primary/25 bg-primary/5' : 'border-default bg-elevated/30'"
  >
    <div class="flex items-center gap-2.5">
      <!-- The mark carries the state: lit once there is an address, greyed out only
           where no wallet can be reached at all. -->
      <span
        class="flex size-8 shrink-0 items-center justify-center rounded-lg"
        :class="shown ? 'bg-primary/10' : 'bg-elevated/60'"
      >
        <UiPhantomMark :size="17" :mono="!shown && !wallet.installed.value && !wallet.canLink.value" />
      </span>
      <div class="min-w-0 flex-1">
        <p class="text-[11px] font-medium text-muted">{{ props.label }}</p>
        <p v-if="shown" class="flex items-center gap-1 truncate font-mono text-[12px] text-highlighted">
          {{ shortAddress(shown, props.lead, props.tail) }}
          <a
            v-if="explorer"
            :href="explorer"
            target="_blank"
            rel="noopener"
            class="text-dimmed transition-colors hover:text-highlighted"
            :aria-label="t('marketplace.wallet.viewOnExplorer')"
          ><UIcon name="i-lucide-external-link" class="size-3" /></a>
        </p>
        <p v-else class="truncate text-[12px] text-dimmed">{{ t('marketplace.wallet.notConnected') }}</p>
      </div>
      <MarketplaceWalletButton
        v-if="!asksForWallet"
        class="shrink-0"
        :allow-change="props.allowChange"
        :disabled="props.disabled"
        @connected="(address: string) => emit('connected', address)"
      />
    </div>

    <!-- Nothing attached yet: the way forward gets the whole width, and reads the
         same on a phone as on a desktop. -->
    <MarketplaceWalletButton
      v-if="asksForWallet"
      block
      size="sm"
      variant="solid"
      :allow-change="props.allowChange"
      :disabled="props.disabled"
      @connected="(address: string) => emit('connected', address)"
    />

    <p v-if="hint" class="text-[11px] leading-4 text-dimmed">{{ hint }}</p>

    <!-- The other way in on a phone. The deep link above is the better default —
         the session, the sign-in and the tabs all stay where they are — but some
         people would simply rather browse from inside the wallet, and this is the
         only route for anyone whose Nexow sign-in already lives there. Offered as a
         quiet second option rather than a rival to the primary button. -->
    <template v-if="!wallet.connected.value && wallet.canHandOff.value">
      <a
        :href="wallet.handOffUrl.value"
        class="flex items-center gap-1 self-start text-[11px] font-medium text-muted transition-colors hover:text-highlighted"
      >
        <UIcon name="i-lucide-external-link" class="size-3" />
        {{ t('marketplace.wallet.openInPhantom') }}
      </a>
      <!-- Its one cost, said before it is paid: Phantom's browser has its own
           storage, so the Nexow session over there is a different session. -->
      <p class="text-[11px] leading-4 text-dimmed">{{ t('marketplace.wallet.openInPhantomHint') }}</p>
    </template>

    <p v-if="errorText" class="text-[11px] leading-4 text-warning">{{ errorText }}</p>
  </div>
</template>
