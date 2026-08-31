<script setup lang="ts">
// The smile-plus control the DM composer already uses. Every other compose
// row mounts this so the catalogue, recents, search, stickers, and GIFs
// cannot drift.
import type { EmojiPickKind, EmojiPickMeta } from '~/utils/community/emojiPick'

withDefaults(defineProps<{
  stickers?: boolean
  gifs?: boolean
  side?: 'top' | 'bottom'
  align?: 'start' | 'center' | 'end'
  size?: '3xs' | 'xs' | 'sm'
  disabled?: boolean
}>(), { stickers: true, gifs: true, side: 'top', align: 'start', size: 'xs' })

const emit = defineEmits<{
  select: [value: string, kind: EmojiPickKind, meta?: EmojiPickMeta]
}>()

const open = defineModel<boolean>('open', { default: false })
const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <AccountMessagesEmojiPicker
    v-model:open="open"
    :stickers="stickers"
    :gifs="gifs"
    :side="side"
    :align="align"
    @select="(value, kind, meta) => emit('select', value, kind, meta)"
  >
    <UButton
      icon="i-lucide-smile-plus"
      color="neutral"
      variant="ghost"
      :size="size"
      square
      :disabled="disabled"
      :aria-label="t('account.messages.emoji.open')"
    />
  </AccountMessagesEmojiPicker>
</template>
