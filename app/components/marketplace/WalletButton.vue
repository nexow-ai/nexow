<script setup lang="ts">
// THE control that gets a wallet attached, wherever one is needed.
//
// There are four situations and they were being answered independently by four
// dialogs, which meant the answers disagreed — and on a phone, three of them were
// wrong. This is the one place that knows what to offer:
//
//   connected            → Change (hand it back, pick another account)
//   provider injected    → Connect Phantom, one click, no typing
//   phone, no provider   → Open in Phantom — the hand-off, NOT an install link. A
//                          phone browser can never inject a provider, so "install
//                          Phantom" is advice that leads nowhere: the app installs
//                          and the page still cannot talk to it. Phantom's own
//                          browser can, and this reopens the page inside it.
//   desktop, no provider → Get Phantom, which here really is the answer
//
// The hand-off is a real <a> rather than a scripted navigation: iOS honours
// universal links most reliably when a link is tapped, and a new tab would be eaten
// by the pop-up blocker on both platforms.
import type { ButtonProps } from '@nuxt/ui'

const props = withDefaults(defineProps<{
  size?: ButtonProps['size']
  variant?: ButtonProps['variant']
  color?: ButtonProps['color']
  block?: boolean
  disabled?: boolean
  /** Render a Change control once connected. Off where the host surface already
   *  offers one, or where swapping account mid-flow would be a trap. */
  allowChange?: boolean
}>(), {
  size: 'xs',
  variant: 'soft',
  color: 'primary',
  block: false,
  disabled: false,
  allowChange: true
})

const emit = defineEmits<{ connected: [address: string] }>()

const { t } = useI18n({ useScope: 'global' })
const wallet = useSolanaWallet()

/** Which of the four the viewer is in. `none` renders nothing — a connected wallet
 *  on a surface that offers its own Change control needs no button at all. */
const mode = computed<'change' | 'connect' | 'handOff' | 'install' | 'none'>(() => {
  if (wallet.connected.value) return props.allowChange ? 'change' : 'none'
  if (wallet.installed.value) return 'connect'
  return wallet.canHandOff.value ? 'handOff' : 'install'
})

async function onConnect() {
  const address = await wallet.connect()
  if (address) emit('connected', address)
}
</script>

<template>
  <UButton
    v-if="mode === 'change'"
    :label="t('marketplace.wallet.change')"
    color="neutral"
    variant="ghost"
    size="3xs"
    :disabled="props.disabled"
    @click="wallet.disconnect()"
  />

  <!-- A wallet is right here. One click, no address to copy from anywhere. -->
  <UButton
    v-else-if="mode === 'connect'"
    :color="props.color"
    :variant="props.variant"
    :size="props.size"
    :block="props.block"
    :loading="wallet.connecting.value"
    :disabled="props.disabled"
    @click="onConnect"
  >
    <template #leading>
      <UiPhantomMark v-if="!wallet.connecting.value" :size="14" />
    </template>
    {{ t('marketplace.wallet.connect') }}
  </UButton>

  <!-- Phone: hand the session to Phantom's browser, where a provider exists. -->
  <UButton
    v-else-if="mode === 'handOff'"
    :to="wallet.handOffUrl.value"
    :color="props.color"
    :variant="props.variant"
    :size="props.size"
    :block="props.block"
    :disabled="props.disabled"
  >
    <template #leading>
      <UiPhantomMark :size="14" />
    </template>
    {{ t('marketplace.wallet.openInPhantom') }}
  </UButton>

  <!-- Desktop with no extension — the one case where installing is the answer. -->
  <UButton
    v-else-if="mode === 'install'"
    :to="wallet.installUrl"
    target="_blank"
    trailing-icon="i-lucide-external-link"
    :color="props.color"
    :variant="props.variant"
    :size="props.size"
    :block="props.block"
    :disabled="props.disabled"
  >
    <template #leading>
      <UiPhantomMark :size="14" />
    </template>
    {{ t('marketplace.wallet.getPhantom') }}
  </UButton>
</template>
