<script setup lang="ts">
// Standalone share trigger: one button opening the full share menu (OS sheet /
// WhatsApp / Telegram / X / Facebook / LinkedIn / Reddit / email / copy link)
// for any public URL. Surfaces that already own a dropdown (post overflow,
// profile context menu) embed useShareMenu's items directly instead.
import type { ButtonProps } from '@nuxt/ui'
import type { ShareMenuItem } from '~/composables/community/useShareMenu'

const props = withDefaults(defineProps<{
  url: string
  /** Message that rides along on targets that support one. */
  text?: string
  /** Subject-style title (email subject, native sheet). */
  title?: string
  /** Toast shown by the copy-link row (defaults to the generic one). */
  copiedTitle?: string
  /** Button label; icon-only square button when omitted. */
  label?: string
  size?: ButtonProps['size']
  color?: ButtonProps['color']
  variant?: ButtonProps['variant']
  /** Extra rows prepended before the external share targets — e.g. a caller-
   *  specific "Post to Community" action. Empty by default. */
  extraItems?: ShareMenuItem[]
}>(), {
  text: undefined,
  title: undefined,
  copiedTitle: undefined,
  label: undefined,
  size: 'sm',
  color: 'neutral',
  variant: 'ghost',
  extraItems: () => []
})

const { t } = useI18n({ useScope: 'global' })
const { shareMenuItems } = useShareMenu()

const items = computed(() => [
  ...props.extraItems,
  ...shareMenuItems(
    () => ({ url: props.url, text: props.text, title: props.title }),
    { copiedTitle: props.copiedTitle }
  )
])
</script>

<template>
  <UDropdownMenu :items="items" :content="{ align: 'end' }">
    <slot>
      <UButton
        icon="i-lucide-share-2"
        :label="label"
        :color="color"
        :variant="variant"
        :size="size"
        :square="!label"
        :aria-label="label ?? t('community.share.share')"
      />
    </slot>
  </UDropdownMenu>
</template>
