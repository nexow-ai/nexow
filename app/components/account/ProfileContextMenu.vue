<script setup lang="ts">
// Right-click context menu for the public /<username> page. Wraps the shared
// UiContextMenu (cursor anchoring, viewport clamp, backdrop/escape dismiss) and
// adds a reaction + sticker palette in its #top slot: picking one drops it at the
// exact spot the visitor right-clicked (the page passes those coords on to the
// live room), instead of the random placement the bottom bar uses.
import type { ContextMenuItem } from '@nuxt/ui'
import { PROFILE_REACTION_EMOJIS } from '~/composables/account/useProfilePostInteractions'
import { PROFILE_STICKERS } from '~/utils/profile/stickers'

const props = defineProps<{
  open: boolean
  x: number
  y: number
  viewerCount?: number
  /** Public profile URL — when present, a share-to-platforms flyout joins copy link. */
  shareUrl?: string
  shareText?: string
}>()

const emit = defineEmits<{
  close: []
  reaction: [emoji: string]
  sticker: [stickerId: string]
  copyLink: []
}>()

const { t } = useI18n({ useScope: 'global' })
const { shareMenuItems } = useShareMenu()

const items = computed<ContextMenuItem[][]>(() => [
  [
    {
      label: t('account.profile.contextMenu.copyLink'),
      icon: 'i-lucide-link',
      onSelect: () => emit('copyLink')
    },
    ...(props.shareUrl
      ? [{
          label: t('community.share.share'),
          icon: 'i-lucide-share-2',
          children: shareMenuItems(
            () => ({ url: props.shareUrl!, text: props.shareText, title: props.shareText }),
            { copyLink: false }
          )
        }]
      : [])
  ]
])

function pickReaction(emoji: string) {
  emit('reaction', emoji)
  emit('close')
}

function pickSticker(stickerId: string) {
  emit('sticker', stickerId)
  emit('close')
}
</script>

<template>
  <UiContextMenu :open="props.open" :x="props.x" :y="props.y" :items="items" @close="emit('close')">
    <template #top>
      <div class="flex flex-col gap-2 p-2">
        <div class="flex items-center justify-between gap-3">
          <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('account.profile.contextMenu.title') }}
          </span>
          <span
            v-if="props.viewerCount"
            class="flex shrink-0 items-center gap-1 text-[10px] font-medium text-success"
          >
            <span class="size-1.5 rounded-full bg-success animate-pulse" />
            {{ t('account.profile.viewersOnline', { count: props.viewerCount }) }}
          </span>
        </div>
        <div class="flex items-center gap-0.5">
          <button
            v-for="emoji in PROFILE_REACTION_EMOJIS"
            :key="emoji"
            type="button"
            class="flex size-8 items-center justify-center rounded-lg text-lg transition-colors hover:bg-elevated"
            :aria-label="t('account.profile.reactWith', { emoji })"
            @click="pickReaction(emoji)"
          >
            {{ emoji }}
          </button>
        </div>
        <div class="flex items-center gap-0.5">
          <button
            v-for="sticker in PROFILE_STICKERS"
            :key="sticker.id"
            type="button"
            class="flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-elevated"
            :aria-label="t('account.profile.sendSticker', { name: sticker.label })"
            @click="pickSticker(sticker.id)"
          >
            <img :src="sticker.src" :alt="sticker.label" class="size-5 object-contain">
          </button>
        </div>
      </div>
    </template>
  </UiContextMenu>
</template>
