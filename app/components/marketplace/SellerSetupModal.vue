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
// Mounted ONCE at the app root, not inside whatever asked for it. Two reasons: the
// same setup is reached from more than one surface, and it has to survive the
// dialog that opened it being closed mid-signature (a wallet popup takes as long as
// it takes). The outcome travels back through `lastAccepted` rather than an event,
// so the asking surface never has to be this one's parent.
import { TERMS_VERSION, termsMessage } from '~/composables/marketplace/useSellerSetup'
import { shortAddress } from '~/marketplace/usdc'

const { t } = useI18n({ useScope: 'global' })
const wallet = useSolanaWallet()
const seller = useSellerSetup()

const address = computed(() => wallet.address.value ?? '')
const showMessage = ref(false)

/** The four facts, in the order they matter to someone about to charge money. */
const TERMS = ['direct', 'noCut', 'final', 'public'] as const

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

        <!-- The wallet that will be paid. -->
        <div class="flex flex-col gap-2 rounded-lg border border-default bg-elevated/30 p-2.5">
          <div class="flex items-center gap-2">
            <UIcon name="i-lucide-wallet" class="size-4 shrink-0 text-muted" />
            <div class="min-w-0 flex-1">
              <p class="text-[11px] font-medium text-muted">{{ t('marketplace.seller.walletLabel') }}</p>
              <p class="truncate font-mono text-[12px] text-highlighted">
                {{ address ? shortAddress(address, 8, 8) : t('marketplace.buy.notConnected') }}
              </p>
            </div>
            <UButton
              v-if="!wallet.installed.value"
              :to="wallet.installUrl"
              target="_blank"
              :label="t('marketplace.buy.getPhantom')"
              icon="i-lucide-external-link"
              color="primary"
              variant="soft"
              size="xs"
            />
            <UButton
              v-else-if="!address"
              :label="t('marketplace.buy.connect')"
              icon="i-lucide-link"
              color="primary"
              variant="soft"
              size="xs"
              :loading="wallet.connecting.value"
              @click="wallet.connect()"
            />
            <UButton
              v-else
              :label="t('marketplace.buy.change')"
              color="neutral"
              variant="ghost"
              size="3xs"
              :disabled="seller.working.value"
              @click="wallet.disconnect()"
            />
          </div>
          <p class="text-[11px] leading-4 text-dimmed">{{ t('marketplace.seller.walletHint') }}</p>
        </div>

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
          >{{ termsMessage(address) }}</pre>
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
        <UButton
          :label="t('marketplace.seller.sign')"
          icon="i-lucide-pen-line"
          color="primary"
          :loading="seller.working.value"
          :disabled="!wallet.installed.value"
          @click="onAccept"
        />
      </div>
    </template>
  </UiModal>
</template>
