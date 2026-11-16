<script setup lang="ts">
// One participant's tile in a call: their camera (or screen) when on, else their avatar.
// The MediaStreamTrack is attached to a <video>; audio plays through hidden elements that
// useCall manages, so these videos are always muted.
import type { CallTile } from '~/composables/community/useCall'

const props = defineProps<{ tile: CallTile, name: string, avatarUrl?: string | null }>()
const { t } = useI18n({ useScope: 'global' })

const videoEl = ref<HTMLVideoElement | null>(null)
const track = computed(() => props.tile.screen ?? props.tile.video)

watchEffect(() => {
  const el = videoEl.value
  if (!el) return
  const tr = track.value
  el.srcObject = tr ? new MediaStream([tr]) : null
})
</script>

<template>
  <div
    class="relative aspect-video overflow-hidden rounded-lg bg-elevated"
    :class="tile.speaking ? 'ring-2 ring-primary' : 'ring-1 ring-default'"
  >
    <video v-if="track" ref="videoEl" class="size-full object-cover" autoplay playsinline muted />
    <div v-else class="flex size-full items-center justify-center">
      <UIcon v-if="tile.kwami" name="i-lucide-bot" class="size-8 text-primary" />
      <UAvatar v-else :src="avatarUrl ?? undefined" :alt="name" size="xl" />
    </div>
    <div class="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/60 to-transparent px-2 py-1 text-[11px] text-white">
      <UIcon v-if="!tile.micOn" name="i-lucide-mic-off" class="size-3" />
      <span class="truncate">{{ tile.kwami ? t('account.messages.calls.kwami') : name }}</span>
    </div>
  </div>
</template>
