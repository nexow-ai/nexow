<script setup lang="ts">
// "Set up selling" — the one modal between having made something and being able to
// charge for it.
//
// It exists because listing for money is a different act from sharing, and the app
// was treating them as one: a price field in the share dialog and no moment where
// anyone says what selling here means. It means the buyer's wallet pays YOUR wallet
// directly, on chain, with no escrow, no cut, no chargeback and no refund button.
// That is a genuinely good deal and a genuinely sharp edge, and both deserve one
// screen of plain words.
//
// The acceptance is a WALLET SIGNATURE. Phantom signs a short plain-text message
// naming the terms version and the payout address; the signature is what gets
// stored. It costs nothing, touches no chain and moves nothing — but unlike a
// checkbox it proves the holder of the payout key agreed to be paid at it, which is
// exactly the claim being made.
//
// On a phone there is no extension to sign with, so the wallet row hands the session
// over to Phantom's own browser and the terms get signed there. That is a real
// difference from what this screen used to do, which was disable the Sign button and
// offer an install link for software a phone browser could never have talked to.
//
// Mounted ONCE at the app root, not inside whatever asked for it. Two reasons: the
// same setup is reached from more than one surface, and it has to survive the
// dialog that opened it being closed mid-signature (a wallet popup takes as long as
// it takes). The outcome travels back through `lastAccepted` rather than an event,
// so the asking surface never has to be this one's parent.
import { TERMS_VERSION, termsMessage } from '~/composables/marketplace/useSellerSetup'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const wallet = useSolanaWallet()
const seller = useSellerSetup()
const auth = useAuth()

const address = computed(() => wallet.address.value ?? '')
// The account id is part of what gets signed (v2 binds the acceptance to an
// account), so the preview has to show the same text the wallet will be handed —
// a "here is what you are signing" panel that omits a line is worse than none.
const accountId = computed(() => auth.userId.value ?? '')
const showMessage = ref(false)

/** A signer is reachable: a provider in this browser, or the Phantom app a tap away. */
const canSign = computed(() => wallet.installed.value || wallet.canLink.value)

/** The four facts, in the order they matter to someone about to charge money. */
const TERMS = ['direct', 'noCut', 'final', 'public'] as const

// This component is mounted at the app root for the whole session, which makes it the
// right place to catch a signature that was made in the Phantom app: the reply lands
// on a cold page load, long after whatever dialog asked for it has gone.
//
// A success closes this dialog, so it has to say so out loud — someone who has just
// approved a signature in another app and been dropped back on a page that looks
// unchanged has no way to know it worked.
onMounted(async () => {
  // 'connected' reopens this dialog on the step that is now possible and says so
  // there, so it needs no toast of its own.
  if (await seller.resumeFromLink() === 'accepted') {
    notify({ level: 'success', title: t('marketplace.seller.accepted') })
  }
})

async function onAccept() {
  await seller.accept()
}
</script>

<template>
  <UiModal
    :open="seller.open.value"
    :title="t('marketplace.seller.title')"
    :description="t('marketplace.seller.subtitle')"
    :dismissible="!seller.working.value"
    @update:open="(v: boolean) => { if (!v) seller.close() }"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <!-- What the deal is. -->
        <ul class="flex flex-col gap-1.5">
          <li
            v-for="term in TERMS"
            :key="term"
            class="flex items-start gap-2 rounded-lg border border-default p-2.5"
          >
            <UIcon
              :name="term === 'final' ? 'i-lucide-shield-alert' : 'i-lucide-check'"
              class="mt-px size-4 shrink-0"
              :class="term === 'final' ? 'text-warning' : 'text-primary'"
            />
            <div class="min-w-0">
              <p class="text-[12px] font-medium text-highlighted">
                {{ t(`marketplace.seller.terms.${term}.title`) }}
              </p>
              <p class="text-[11px] leading-4 text-muted">
                {{ t(`marketplace.seller.terms.${term}.body`) }}
              </p>
            </div>
          </li>
        </ul>

        <!-- The wallet that will be paid. One control, which knows whether to
             connect, hand off to Phantom's app or offer the extension. -->
        <MarketplaceWalletRow
          :label="t('marketplace.seller.walletLabel')"
          :lead="8"
          :tail="8"
          :disabled="seller.working.value"
          :hint="address ? t('marketplace.seller.walletHint') : undefined"
        />

        <!-- Nothing is signed blind: the exact text is one click away. -->
        <div v-if="address" class="flex flex-col gap-1.5">
          <button
            type="button"
            class="flex items-center gap-1 self-start text-[11px] font-medium text-muted transition-colors hover:text-highlighted"
            @click="showMessage = !showMessage"
          >
            <UIcon
              :name="showMessage ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
              class="size-3"
            />
            {{ t('marketplace.seller.showMessage') }}
          </button>
          <pre
            v-if="showMessage"
            class="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-default bg-elevated/40 p-2.5 font-mono text-[10px] leading-4 text-muted"
          >{{ termsMessage(address, accountId) }}</pre>
        </div>

        <p
          v-if="seller.error.value"
          class="rounded-lg bg-error/10 px-2.5 py-2 text-[11px] leading-4 text-error"
        >
          {{ t(`marketplace.seller.errors.${seller.error.value}`, t('marketplace.seller.errors.failed')) }}
        </p>

        <p class="text-[10px] text-dimmed">{{ t('marketplace.seller.version', { version: TERMS_VERSION }) }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          :label="t('common.cancel')"
          color="neutral"
          variant="soft"
          :disabled="seller.working.value"
          @click="seller.close()"
        />
        <!-- Nothing here can sign and nothing can be reached that would, so the only
             honest primary action is the one that gets a signer: the extension on a
             desktop, the Phantom app on a phone. A disabled Sign button with no way
             to un-disable it is how this screen used to end on mobile. -->
        <MarketplaceWalletButton
          v-if="!canSign"
          size="md"
          variant="solid"
          :allow-change="false"
        />
        <UButton
          v-else
          :label="t('marketplace.seller.sign')"
          icon="i-lucide-pen-line"
          color="primary"
          :loading="seller.working.value"
          @click="onAccept"
        />
      </div>
    </template>
  </UiModal>
</template>
