<script setup lang="ts">
import { PROFILE_REACTION_EMOJIS } from '~/composables/account/useProfilePostInteractions'
import { PROFILE_STICKERS } from '~/utils/profile/stickers'

const props = defineProps<{
  viewerCount: number
}>()

const emit = defineEmits<{
  reaction: [emoji: string]
  sticker: [stickerId: string]
}>()

const auth = useAuth()
const { openAuth } = useAuthModal()
const { t } = useI18n({ useScope: 'global' })

const isGuest = computed(() => !auth.userId.value)

const statusLabel = computed(() => {
  if (props.viewerCount > 0) return t('account.profile.liveHere', props.viewerCount)
  if (isGuest.value) return t('account.profile.liveSignIn')
  return t('account.profile.liveReact')
})

function onReaction(emoji: string) {
  if (!auth.userId.value) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  emit('reaction', emoji)
}

function onSticker(stickerId: string) {
  if (!auth.userId.value) {
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  emit('sticker', stickerId)
}

function onStatusClick() {
  if (isGuest.value && !auth.isAuthenticated.value) openAuth('email')
}
</script>

<template>
  <div class="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-3 pb-3 sm:pb-4">
    <div class="pointer-events-auto flex max-w-full items-center gap-2 rounded-2xl border border-default bg-default/95 px-2 py-1.5 shadow-lg ring-1 ring-default/40 backdrop-blur">
      <button
        type="button"
        class="flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors"
        :class="props.viewerCount > 0
          ? 'bg-success/10 text-success'
          : isGuest
            ? 'bg-primary/10 text-primary hover:bg-primary/15'
            : 'bg-elevated text-muted'"
        :aria-label="statusLabel"
        @click="onStatusClick"
      >
        <span
          class="size-1.5 shrink-0 rounded-full"
          :class="props.viewerCount > 0 ? 'animate-pulse bg-success' : isGuest ? 'bg-primary' : 'bg-dimmed'"
        />
        <span class="whitespace-nowrap">{{ statusLabel }}</span>
      </button>
      <div class="flex items-center gap-0.5">
        <button
          v-for="emoji in PROFILE_REACTION_EMOJIS"
          :key="emoji"
          type="button"
          class="flex size-8 items-center justify-center rounded-lg text-lg transition-colors hover:bg-elevated"
          :aria-label="$t('account.profile.reactWith', { emoji })"
          @click="onReaction(emoji)"
        >
          {{ emoji }}
        </button>
      </div>
      <div class="mx-0.5 h-6 w-px bg-border" />
      <div class="flex items-center gap-0.5">
        <button
          v-for="sticker in PROFILE_STICKERS"
          :key="sticker.id"
          type="button"
          class="flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-elevated"
          :aria-label="$t('account.profile.sendSticker', { name: sticker.label })"
          @click="onSticker(sticker.id)"
        >
          <img :src="sticker.src" :alt="sticker.label" class="size-5 object-contain">
        </button>
      </div>
    </div>
  </div>
</template>
