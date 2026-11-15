<script setup lang="ts">
// The wallet picker: every Solana wallet installed in this browser (Wallet Standard
// discovery — Solflare, Phantom, MetaMask, Backpack…), with its own name and icon,
// the recommended one (Solflare) first. Picking one connects it and answers whoever
// asked (useSolanaWallet().connect()). With none installed it says where to get one —
// or, on a phone, opens this page inside a wallet's own app.
//
// Mounting it is what makes connect() ask: it registers itself as a host.
import { RECOMMENDED_WALLET, WALLET_INSTALL_LINKS, walletAppLinks } from '~/wallet/standard'
import { registerWalletPickerHost } from '~/composables/wallet/useWalletPicker'
import { isMobileBrowser } from '~/marketplace/solana'

const { t } = useI18n({ useScope: 'global' })
const picker = useWalletPicker()
const route = useRoute()

let unregister: (() => void) | null = null
onMounted(() => { unregister = registerWalletPickerHost() })
onBeforeUnmount(() => unregister?.())

const open = computed({
  get: () => picker.open.value,
  set: (v: boolean) => { if (!v) picker.close() }
})

/** Of the wallets we name (Solflare, Phantom, MetaMask), the ones this browser lacks. */
const missing = computed(() => {
  const have = new Set(picker.wallets.value.map(w => w.name))
  return WALLET_INSTALL_LINKS.filter(l => !have.has(l.name))
})

const phone = computed(() => import.meta.client && isMobileBrowser())
const apps = computed(() => {
  void route.fullPath
  return import.meta.client ? walletAppLinks(window.location.href, window.location.origin) : []
})
</script>

<template>
  <UiModal v-model:open="open" :title="t('dao.wallet.title')" :description="t('dao.wallet.description')" :ui="{ content: 'sm:max-w-sm' }">
    <template #body>
      <div v-if="picker.wallets.value.length" class="flex flex-col gap-2" data-testid="wallet-picker-list">
        <button
          v-for="w in picker.wallets.value"
          :key="w.name"
          type="button"
          class="wallet-option flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors"
          :class="picker.connecting.value === w.name ? 'wallet-option--busy' : ''"
          :data-testid="`wallet-option-${w.name}`"
          @click="picker.choose(w)"
        >
          <img :src="w.icon" alt="" class="size-8 shrink-0 rounded-lg">
          <span class="min-w-0 flex-1 truncate text-[14px] font-semibold text-highlighted">{{ w.name }}</span>
          <UIcon v-if="picker.connecting.value === w.name" name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin text-primary" />
          <UBadge v-else-if="picker.mainnetOnly(w)" color="neutral" variant="outline" size="sm" class="shrink-0" :title="t('dao.wallet.mainnetOnlyTip')">{{ t('dao.wallet.mainnetOnly') }}</UBadge>
          <UBadge v-else-if="w.name === RECOMMENDED_WALLET" color="primary" variant="subtle" size="sm" class="shrink-0">{{ t('dao.wallet.recommended') }}</UBadge>
        </button>

        <a
          v-for="l in missing"
          :key="l.name"
          :href="l.url"
          target="_blank"
          rel="noopener"
          class="wallet-option wallet-option--missing flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left"
          :data-testid="`wallet-get-${l.name}`"
        >
          <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-elevated text-[13px] font-bold text-muted">{{ l.name[0] }}</span>
          <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-muted">{{ l.name }}</span>
          <span class="flex shrink-0 items-center gap-1 text-[11px] text-dimmed">{{ t('dao.wallet.install') }}<UIcon name="i-lucide-external-link" class="size-3" /></span>
        </a>

        <p v-if="picker.error.value" class="mt-1 flex items-start gap-1.5 rounded-lg bg-error/8 px-2.5 py-2 text-[11.5px] leading-snug text-error" role="alert">
          <UIcon name="i-lucide-circle-alert" class="mt-px size-3.5 shrink-0" />
          <span>
            {{ picker.error.value.code === 'no_account'
              ? t('dao.wallet.noAccount', { wallet: picker.error.value.wallet })
              : t('dao.wallet.failed', { wallet: picker.error.value.wallet }) }}
            <span v-if="picker.error.value.detail" class="block text-[10.5px] opacity-80">{{ picker.error.value.detail }}</span>
          </span>
        </p>
        <p class="mt-1 text-[11px] leading-snug text-dimmed">{{ t('dao.wallet.free') }}</p>
      </div>

      <div v-else-if="phone" class="flex flex-col gap-2 text-[12.5px] text-muted">
        <p>{{ t('dao.wallet.phone') }}</p>
        <UButton
          v-for="a in apps"
          :key="a.name"
          :to="a.url"
          color="neutral"
          variant="outline"
          size="lg"
          block
          icon="i-lucide-smartphone"
          class="justify-start"
        >
          {{ t('dao.wallet.openIn', { wallet: a.name }) }}
          <UBadge v-if="a.name === RECOMMENDED_WALLET" color="primary" variant="subtle" size="sm" class="ms-auto">{{ t('dao.wallet.recommended') }}</UBadge>
        </UButton>
      </div>

      <div v-else class="flex flex-col gap-2 text-[12.5px] text-muted" data-testid="wallet-picker-install">
        <p>{{ t('dao.wallet.none') }}</p>
        <UButton
          v-for="l in WALLET_INSTALL_LINKS"
          :key="l.name"
          :to="l.url"
          target="_blank"
          color="neutral"
          variant="outline"
          block
          trailing-icon="i-lucide-external-link"
          class="justify-start"
        >
          {{ t('dao.wallet.get', { wallet: l.name }) }}
          <UBadge v-if="l.name === RECOMMENDED_WALLET" color="primary" variant="subtle" size="sm" class="ms-auto">{{ t('dao.wallet.recommended') }}</UBadge>
        </UButton>
        <p class="text-[11px] text-dimmed">{{ t('dao.wallet.installedReload') }}</p>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.wallet-option {
  background: color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.wallet-option:hover,
.wallet-option:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-primary) 6%, var(--ui-bg));
}

.wallet-option--missing {
  background: transparent;
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-border) 60%, transparent);
}

.wallet-option--busy {
  box-shadow: inset 0 0 0 1.5px var(--ui-primary);
}
</style>
