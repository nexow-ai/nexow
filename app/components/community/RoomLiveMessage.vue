<script setup lang="ts">
// A `live` message in a room's thread (written by start_room_live, 0205): while its session
// is the room's open one, "Live now · Watch"; once it ended, how long it ran — and the
// recording, when the host made one (end_room_live stamps it on the message).
import { formatElapsed } from '~/capture/recorderLimits'

const props = defineProps<{
  meta: unknown
  authorName?: string | null
  /** The room is live and this message is from that session. */
  current: boolean
}>()
const emit = defineEmits<{ watch: []; 'media-load': [] }>()

const { t } = useI18n({ useScope: 'global' })

const info = computed(() => {
  const m = (props.meta && typeof props.meta === 'object' ? props.meta : {}) as Record<string, unknown>
  return {
    durationMs: typeof m.durationMs === 'number' ? m.durationMs : null,
    recordingUrl: typeof m.recordingUrl === 'string' && /^https:\/\//.test(m.recordingUrl) ? m.recordingUrl : null,
    ended: typeof m.endedAt === 'string'
  }
})
const live = computed(() => props.current && !info.value.ended)
</script>

<template>
  <div class="dm-bubble flex min-w-52 flex-col gap-1.5" data-testid="room-live-message">
    <p class="flex items-center gap-1.5 text-xs">
      <span v-if="live" class="inline-flex items-center gap-1 rounded-full bg-red-600 px-1.5 text-[10px] font-bold tracking-wide text-white">
        <span class="size-1.5 rounded-full bg-white" />{{ t('community.chat.live.badge') }}
      </span>
      <UIcon v-else name="i-lucide-radio" class="size-3.5 text-dimmed" />
      <span class="font-semibold text-highlighted">{{ authorName }}</span>
      <span class="text-muted">{{ t('community.chat.live.message.wentLive') }}</span>
    </p>
    <UButton v-if="live" size="xs" color="error" icon="i-lucide-play" class="self-start" @click="emit('watch')">
      {{ t('community.chat.live.message.watch') }}
    </UButton>
    <p v-else-if="info.durationMs !== null" class="text-[11px] tabular-nums text-muted">
      {{ t('community.chat.live.message.ended', { duration: formatElapsed(info.durationMs) }) }}
    </p>
    <video
      v-if="!live && info.recordingUrl"
      :src="info.recordingUrl"
      controls
      preload="metadata"
      class="max-h-64 w-full rounded-lg border border-current/10 bg-black"
      :aria-label="t('community.chat.live.message.recording')"
      @loadedmetadata="emit('media-load')"
    />
  </div>
</template>
